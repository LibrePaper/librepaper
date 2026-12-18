//! Local renders: write the project's files to a folder, run one command
//! there, read one result file.
//!
//! The sidecar knows nothing about any particular tool. The page names a
//! format and an output, `tool` turns that pair into a command and a result
//! path, and this module runs the pipeline:
//!
//! 1. Write the job's files into the persistent workspace (`workspace`).
//! 2. Run the expanded command there through the confined runner, which owns
//!    cancellation, the deadline and the captured log.
//! 3. Read the result file, for a PDF the SyncTeX file beside it, and for
//!    Typst the Calepin results in `.calepin/` beside the entry file.
//!
//! Exit status 0 with no result file is a failure that names the path the
//! command was expected to write. After exit status 0 the result counts
//! whatever its modification time, because a command with nothing to rebuild
//! leaves it as it was. After a failure only a result this run wrote counts,
//! so a stale one is never shown as the output of a failed run, and a command
//! that fails after writing its result still returns it beside the error.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use librepaper_base::process::{supervise_live, Ending, Keep, Limits, LiveOutput};
use librepaper_base::tasks::Shutdown;
use tokio::process::Command;
use tokio::sync::mpsc;

/// How much of the combined output a Running status carries.
const LIVE_LOG_BYTES: usize = 64 * 1024;
/// How often a Running status with the output so far is sent.
const LIVE_LOG_INTERVAL: Duration = Duration::from_millis(500);

use crate::local::bindings::BindingStore;
use crate::local::native;
use crate::local::protocol::{
    self, Capabilities, JobOutcome, JobRequest, JobState, JobStatus, Provenance, RendererReport,
    Tool, MAX_RESULT_BYTES,
};

mod calepin;
pub mod discovery;
pub mod records;
mod quarto_format;
mod run_figures;
pub mod tool;
pub mod workspace;

/// Whether `path` is a figure the Run directory `folder` holds, for
/// `POST run-directory/has`.
pub fn run_figure_present(folder: &Path, path: &str) -> bool {
    run_figures::has(folder, path)
}

pub use tool::{Format, Key, Output, Record};

/// `GET capabilities` and `POST capabilities/rescan`: the platform, Zotero,
/// and every render command with whether its program was found.
pub async fn capabilities(refresh: bool) -> Capabilities {
    let zotero_client = crate::local::zotero::Client::local();
    let (renderers, zotero) = tokio::join!(reports(refresh), zotero_client.probe());
    Capabilities {
        platform: std::env::consts::OS.to_string(),
        zotero: match zotero {
            Ok(()) => Tool {
                available: true,
                version: Some("api-v3".into()),
                note: String::new(),
            },
            Err(error) => Tool {
                available: false,
                version: None,
                note: error.to_string(),
            },
        },
        renderers,
    }
}

/// Every render command in use, keyed `<format>.<output>`, with what the
/// program it starts resolves to.
pub async fn reports(refresh: bool) -> BTreeMap<String, RendererReport> {
    let resolved = records::all();
    let programs: Vec<String> = resolved
        .values()
        .filter_map(|resolved| resolved.record.command.first().cloned())
        .collect();
    let found = discovery::report(&programs, refresh).await;
    resolved
        .into_iter()
        .map(|(key, resolved)| {
            let program = resolved
                .record
                .command
                .first()
                .and_then(|program| found.get(program))
                .cloned()
                .unwrap_or_default();
            (
                key.to_string(),
                RendererReport {
                    found: program.found(),
                    version: program.version,
                    edited: resolved.edited,
                    command: resolved.record.command,
                    result: resolved.record.result,
                },
            )
        })
        .collect()
}

/// The SyncTeX files a TeX run leaves beside its PDF, in the order they are
/// tried: compressed when the engine wrote it so, else plain.
const SYNCTEX_EXTENSIONS: [&str; 2] = ["synctex.gz", "synctex"];

/// Runs one admitted job. `staged` holds the uploaded files, which are
/// written into the workspace the binding names before the command starts.
/// A job already running in that workspace has been canceled by admission,
/// and the queue runs one job at a time, so two commands never share a folder.
pub async fn run(
    request: JobRequest,
    staged: PathBuf,
    bindings: &BindingStore,
    cancel: Shutdown,
    progress: mpsc::UnboundedSender<JobStatus>,
) -> JobOutcome {
    run_with(request, staged, bindings, cancel, progress, None).await
}

/// `run`, with the Run directory optionally given instead of read from the
/// binding. Only tests pass one.
async fn run_with(
    request: JobRequest,
    staged: PathBuf,
    bindings: &BindingStore,
    cancel: Shutdown,
    progress: mpsc::UnboundedSender<JobStatus>,
    run_dir_override: Option<PathBuf>,
) -> JobOutcome {
    let key = match Key::parse_parts(&request.format, &request.output) {
        Ok(key) => key,
        Err(error) => return failed(&request, &error),
    };
    let resolved = records::get(key);
    let record_edited = resolved.edited;
    let mut expanded = match resolved.record.expand(&request.entrypoint) {
        Ok(expanded) => expanded,
        Err(error) => return failed(&request, &error),
    };
    let program = &expanded.command[0];
    let Some(executable) = discovery::resolve(program) else {
        return failed(
            &request,
            &format!(
                "{program} was not found. Install it, or change the command in Settings > Rendering."
            ),
        );
    };
    // The binding is checked again here rather than only at admission: the
    // queue delay between the two is long enough for the workspace to be
    // moved or replaced, and what runs is what is on disk now. The entry
    // file itself need not be on disk yet; the uploads below put it there.
    let binding = match bindings.validate_scoped_entrypoint(
        &request.binding_id,
        &request.origin,
        &request.project,
        &request.entrypoint,
    ) {
        Ok(binding) => binding,
        Err(error) => return failed(&request, &error),
    };
    if !request
        .manifest
        .iter()
        .any(|entry| entry.path == request.entrypoint)
    {
        return failed(&request, "the input inventory must include the entry file");
    }
    let root = match std::fs::canonicalize(&binding.root) {
        Ok(root) if root == binding.root && root.is_dir() => root,
        _ => {
            return failed(
                &request,
                "the project folder changed or is no longer canonical",
            )
        }
    };
    // Quarto and Typst (through Calepin) run code from the document, so both
    // need the Run directory and its links.
    let runs_code = matches!(key.format, Format::Quarto | Format::Typst);
    let run_dir = run_dir_override.or_else(|| binding.run_dir.clone());
    if runs_code && run_dir.is_none() {
        return failed(&request, "Choose a Run directory before running code.");
    }
    // Links from an earlier render go first, so no project file is written
    // under one.
    if let Err(error) = workspace::unlink_run_directory(&root) {
        return failed(&request, &error);
    }
    // The editor is the source of truth for the files the manifest names.
    if let Err(error) = workspace::sync_hosted_workspace(&staged, &root, &request.manifest) {
        return failed(&request, &error);
    }
    let mut notices = Vec::new();
    if let (true, Some(run_dir)) = (runs_code, run_dir.as_ref()) {
        let manifest_paths = request.manifest.iter().map(|e| e.path.clone()).collect();
        match workspace::link_run_directory(
            &root,
            run_dir,
            &manifest_paths,
            &request.entrypoint,
            &expanded.result,
        ) {
            Ok(found) => notices = found,
            Err(error) => return failed(&request, &error),
        }
        // Calepin has no such option: its chunks run in the document's folder
        // inside the workspace, where the links above are.
        if key.format == Format::Quarto {
            expanded.command.push("--execute-dir".into());
            expanded
                .command
                .push(run_dir.to_string_lossy().into_owned());
            if request.options.refresh_cache {
                expanded.command.push("--cache-refresh".into());
            }
        }
    }
    // The check that the entry file exists comes after the uploads are in place.
    if let Err(error) = BindingStore::require_entrypoint_file(&root, &request.entrypoint) {
        return failed(&request, &error);
    }
    // The built-in command says `--to pdf`, which would override the format
    // the document asks for. An edited command runs as the user wrote it.
    if key.format == Format::Quarto && key.output == Output::Pdf && !record_edited {
        if let Some(name) = quarto_format::document_pdf_format(&root, &request.entrypoint) {
            quarto_format::replace_pdf_target(&mut expanded.command, &name);
        }
    }

    let _ = progress.send(JobStatus {
        status: JobState::Running,
        stage: "build".into(),
        snapshot: request.snapshot.clone(),
        generation: request.generation,
        provenance: provenance(&request),
        ..Default::default()
    });

    let mut command = Command::new(&executable);
    command
        .args(&expanded.command[1..])
        .current_dir(&root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let deadline =
        Instant::now() + Duration::from_secs(request.options.deadline_seconds.clamp(1, 3600));
    // File times come from a coarse kernel clock that can trail this one by
    // a tick, so a result written at once could read as older than the start.
    // Only a failed command is held to it.
    let started = SystemTime::now() - Duration::from_secs(1);
    // While the command runs, the output so far goes out in a Running status,
    // so the page can show what the build is doing.
    let live = LiveOutput::new(LIVE_LOG_BYTES);
    let running = supervise_live(
        command,
        None,
        Limits {
            timeout: Some(deadline.saturating_duration_since(Instant::now())),
            cancel: Some(cancel.clone()),
            keep: Keep::Tail(protocol::MAX_LOG_BYTES),
            stderr_keep: None,
            kill_group: true,
        },
        Some(live.clone()),
    );
    tokio::pin!(running);
    let mut ticker = tokio::time::interval(LIVE_LOG_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_sent: Vec<u8> = Vec::new();
    let run = loop {
        tokio::select! {
            run = &mut running => break run,
            _ = ticker.tick() => {
                let snapshot = live.snapshot();
                if !snapshot.is_empty() && snapshot != last_sent {
                    let _ = progress.send(JobStatus {
                        status: JobState::Running,
                        stage: "build".into(),
                        snapshot: request.snapshot.clone(),
                        generation: request.generation,
                        log_tail: String::from_utf8_lossy(&snapshot).into_owned(),
                        provenance: provenance(&request),
                        ..Default::default()
                    });
                    last_sent = snapshot;
                }
            }
        }
    };
    let output = native::log_of(&run);
    let outcome = run.ending;

    let mut status = JobStatus {
        stage: "finished".into(),
        snapshot: request.snapshot.clone(),
        generation: request.generation,
        log_tail: String::from_utf8_lossy(&output).into_owned(),
        provenance: provenance(&request),
        notices,
        ..Default::default()
    };
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    match outcome {
        // A command that finds nothing to rebuild exits 0 without rewriting
        // its result, so after a success the file counts whatever its time.
        Ending::Exited(0) => match read_result(&root, &expanded.result, None) {
            Ok(Some(bytes)) if !bytes.is_empty() => {
                attach_result(
                    &mut files,
                    &root,
                    key.output == Output::Pdf,
                    &expanded.stem,
                    None,
                    bytes,
                );
                // The stored results let the browser draw Calepin's chunks
                // with its own Typst compiler. Only a successful run sends them.
                let calepin = if key.format == Format::Typst {
                    calepin::results(&root, &request.entrypoint)
                } else {
                    None
                };
                let room =
                    MAX_RESULT_BYTES - calepin.as_ref().map_or(0, Vec::len).min(MAX_RESULT_BYTES);
                let figures = match (runs_code, run_dir.as_ref()) {
                    (true, Some(run_dir)) if !request.wanted.is_empty() => {
                        run_figures::collect(run_dir, &request.wanted, room)
                    }
                    _ => Vec::new(),
                };
                let results = match calepin {
                    Some(bytes) => Some(run_figures::append(bytes, &figures)),
                    None => run_figures::results(&figures),
                };
                if let Some(bytes) = within_result_bound(results) {
                    files.insert("results".into(), bytes);
                }
                status.status = JobState::Done;
            }
            Ok(Some(_)) => {
                status.status = JobState::Failed;
                status.error = Some(format!(
                    "the command exited with status 0 but {} is empty",
                    expanded.result
                ));
            }
            Ok(None) => {
                status.status = JobState::Failed;
                status.error = Some(format!(
                    "the command exited with status 0 but wrote no {}",
                    expanded.result
                ));
            }
            Err(error) => {
                status.status = JobState::Failed;
                status.error = Some(error);
            }
        },
        Ending::Exited(code) => {
            status.exit = code;
            status.status = JobState::Failed;
            status.error = Some(format!("the command exited with status {code}"));
            // LaTeX in nonstop mode can exit nonzero and still write a usable
            // PDF, so a fresh result is shown beside the error. One left by an
            // earlier run is not, or it would pass for this run's output.
            let result = read_result(&root, &expanded.result, Some(started))
                .ok()
                .flatten()
                .filter(|bytes| !bytes.is_empty());
            if let Some(bytes) = result {
                attach_result(
                    &mut files,
                    &root,
                    key.output == Output::Pdf,
                    &expanded.stem,
                    Some(started),
                    bytes,
                );
            }
        }
        Ending::Canceled => status.status = JobState::Canceled,
        Ending::TimedOut => {
            status.status = JobState::Failed;
            status.error = Some("the render deadline was exceeded".into());
        }
        Ending::SpawnFailed(error) => {
            status.status = JobState::Failed;
            status.error = Some(error.to_string());
        }
    }
    files.insert("log".into(), output);
    status.outputs = files
        .iter()
        .map(|(name, bytes)| (name.clone(), protocol::OutputEntry::from_bytes(bytes)))
        .collect();
    JobOutcome { status, files }
}

/// The results file, unless it is past the transport bound: the client would
/// reject the whole output, so an oversize one is dropped and the artifact is
/// still delivered.
fn within_result_bound(results: Option<Vec<u8>>) -> Option<Vec<u8>> {
    results.filter(|bytes| {
        let fits = bytes.len() <= MAX_RESULT_BYTES;
        if !fits {
            eprintln!(
                "librepaper: dropping the run results ({} bytes, over the {} byte limit)",
                bytes.len(),
                MAX_RESULT_BYTES
            );
        }
        fits
    })
}

fn provenance(request: &JobRequest) -> Provenance {
    Provenance {
        backend: "local".into(),
        format: request.format.clone(),
        output: request.output.clone(),
    }
}

/// A job that failed before its command started: no log, only the reason.
fn failed(request: &JobRequest, error: &str) -> JobOutcome {
    JobOutcome {
        status: JobStatus {
            status: JobState::Failed,
            stage: "finished".into(),
            error: Some(error.into()),
            snapshot: request.snapshot.clone(),
            generation: request.generation,
            provenance: provenance(request),
            ..Default::default()
        },
        files: BTreeMap::new(),
    }
}

/// The bytes of `relative` under `root`. After a command that exited 0, pass
/// no `fresh_since`: such a command may find nothing to rebuild and leave its
/// result as it was, so the file counts whatever its time. After a failed
/// command, pass the start of the run: a file last modified before it was left
/// by an earlier run and counts as absent, so a stale result is never shown as
/// the output of a run that failed.
fn read_result(
    root: &Path,
    relative: &str,
    fresh_since: Option<SystemTime>,
) -> Result<Option<Vec<u8>>, String> {
    let Some(started) = fresh_since else {
        return read_inside(root, relative);
    };
    match std::fs::metadata(root.join(relative)).and_then(|metadata| metadata.modified()) {
        Ok(modified) if modified < started => Ok(None),
        Ok(_) => read_inside(root, relative),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("could not read {relative}: {error}")),
    }
}

/// The bytes of `relative` under `root`, or none when nothing is there. A
/// path that resolves outside the workspace, or to something that is not a
/// regular file, is an error rather than an absent result.
fn read_inside(root: &Path, relative: &str) -> Result<Option<Vec<u8>>, String> {
    let path = match std::fs::canonicalize(root.join(relative)) {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("could not read {relative}: {error}")),
    };
    if !path.starts_with(root) {
        return Err(format!("{relative} is outside the workspace"));
    }
    if !path.is_file() {
        return Err(format!("{relative} is not a file"));
    }
    crate::local::service::read_bounded_public(&path, MAX_RESULT_BYTES)
        .map(Some)
        .map_err(|error| format!("could not read {relative}: {error}"))
}

/// Adds the result to `files`, and for a PDF the SyncTeX file beside it.
fn attach_result(
    files: &mut BTreeMap<String, Vec<u8>>,
    root: &Path,
    pdf: bool,
    stem: &str,
    fresh_since: Option<SystemTime>,
    bytes: Vec<u8>,
) {
    files.insert("artifact".into(), bytes);
    if pdf {
        if let Some(bytes) = read_synctex(root, stem, fresh_since) {
            files.insert("synctex".into(), bytes);
        }
    }
}

/// The SyncTeX file a TeX run leaves beside its PDF: compressed when the
/// engine wrote it so, else plain. Each candidate needs the same freshness as
/// the result it sits beside.
fn read_synctex(root: &Path, stem: &str, fresh_since: Option<SystemTime>) -> Option<Vec<u8>> {
    SYNCTEX_EXTENSIONS.iter().find_map(|extension| {
        read_result(root, &format!("{stem}.{extension}"), fresh_since)
            .ok()
            .flatten()
    })
}

#[cfg(all(test, unix))]
mod tests;
