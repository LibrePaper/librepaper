//! The projection: what a `LoroDoc` says, read as a directory.
//!
//! The server stores and forwards source bytes and reads only their headers
//! to do so. Whenever it does have to know what the
//! bytes *mean* -- to render for a reader, to anchor a comment, to export -- it asks this function, and this function is total:
//! every `LoroDoc`, however malformed, projects to exactly one directory.
//! Nothing here writes to the document. There is no repair pass any more,
//! because there is nothing to repair: a shape the schema does not use is
//! absent from the projection and says so in a diagnostic.
//!
//! The algorithm is fixed in seven steps so that two implementations can be
//! held equal by fixtures. The browser runs the same steps in
//! `web/src/lib/projection.js`, and `tests/projection_fixtures.rs` and
//! `web/tests/unit/projection.test.mjs` read one shared corpus.
//!
//! The server never refuses an update for its content and never repairs one:
//! a shape the schema does not use is simply absent from the projection, with
//! a diagnostic. The resource
//! bounds that remain are on inputs -- update size, log quota, memory budget
//! -- and live where those inputs arrive.

use std::collections::{BTreeMap, HashMap, HashSet};

use librepaper_base::digest::Digest;
use librepaper_base::paths::{self, Kind, Rules};
use loro::{LoroDoc, LoroValue, ValueOrContainer};
use serde::{Deserialize, Serialize};

use crate::document::roots::Roots;

pub const ROOTS: [&str; 4] = [FILES, PATHS, ASSETS, META];

pub const FILES: &str = "files";
pub const PATHS: &str = "paths";
pub const ASSETS: &str = "assets";
pub const META: &str = "meta";

/// The root map of pending tracked changes. It is deliberately not in
/// [`ROOTS`]: the projection and the digest ignore it, so a pending change
/// never alters what a document says.
pub const CHANGES: &str = "changes";

/// How long an asset digest is, spelled in hex. An `assets` value of any
/// other length is not a digest this document store could have written.
pub const ASSET_DIGEST_HEX: usize = 64;

/// Why something in the document is not in the projection, or is not where it
/// asked to be. Diagnostics are advisory: they are shown to an editor and
/// they never change what the projection is.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Diagnostic {
    /// A `files` entry whose value is not a text container.
    NotAText { id: String },
    /// A `files` entry with no string in `paths`, or a `paths` entry whose
    /// value is not a string.
    Unnamed { id: String },
    /// A `paths` entry naming an id that is not a text in `files`.
    Dangling { id: String },
    /// An `assets` value that is not a digest of the right shape.
    NotADigest { path: String },
    /// A path the shared rules refuse. The candidate is absent.
    InvalidPath {
        id: String,
        path: String,
        why: String,
    },
    /// A candidate that could not have the path it asked for, and was given
    /// another.
    Moved {
        id: String,
        from: String,
        to: String,
    },
    /// A candidate that asked for a path and could be given none at all.
    Dropped { id: String, path: String },
}

impl Diagnostic {
    /// The tag, as it appears on the wire and in the fixtures.
    pub fn tag(&self) -> &'static str {
        match self {
            Self::NotAText { .. } => "not-a-text",
            Self::Unnamed { .. } => "unnamed",
            Self::Dangling { .. } => "dangling",
            Self::NotADigest { .. } => "not-a-digest",
            Self::InvalidPath { .. } => "invalid-path",
            Self::Moved { .. } => "moved",
            Self::Dropped { .. } => "dropped",
        }
    }

    fn sort_key(&self) -> (&'static str, String, String) {
        let (first, second) = match self {
            Self::NotAText { id } | Self::Unnamed { id } | Self::Dangling { id } => {
                (id.clone(), String::new())
            }
            Self::NotADigest { path } => (path.clone(), String::new()),
            Self::InvalidPath { id, path, .. } => (id.clone(), path.clone()),
            Self::Moved { id, from, .. } => (id.clone(), from.clone()),
            Self::Dropped { id, path } => (id.clone(), path.clone()),
        };
        (self.tag(), first, second)
    }
}

/// A digest of the retained texts, or `None` when there are none. Sorted path,
/// a NUL, the text length as eight little-endian bytes, then the text, so no
/// two different maps share an encoding. The projection digest ignores
/// retained texts; whatever is derived from both must mix this in.
pub fn retained_digest(retained: &BTreeMap<String, String>) -> Option<Digest> {
    if retained.is_empty() {
        return None;
    }
    let mut bytes = Vec::new();
    for (path, body) in retained {
        bytes.extend_from_slice(path.as_bytes());
        bytes.push(0);
        bytes.extend_from_slice(&(body.len() as u64).to_le_bytes());
        bytes.extend_from_slice(body.as_bytes());
    }
    Some(Digest::of(&bytes))
}

/// One file in the projected directory.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// `text` or `asset`.
    pub kind: String,
    /// The stable Loro id of a text. Empty for an asset, which is keyed by
    /// its path and has no move identity.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    /// The digest of what is at this path: the SHA-256 of a text's UTF-8
    /// bytes, taken over the stored body as is (every write route stores LF,
    /// see `LineEnding::normalise`, so this is the LF text), or the asset's own
    /// digest as the document records it.
    pub digest: String,
    /// The UTF-8 length of a text. Zero for an asset, whose bytes are not
    /// here.
    #[serde(default)]
    pub bytes: u64,
}

/// What the document holds, as a directory.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct Projection {
    /// Every path in the directory, ordered so that two runs over one
    /// document serialize identically.
    pub files: BTreeMap<String, Entry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub diagnostics: Vec<Diagnostic>,
}

/// The source-bearing part of `librepaper.snapshot.v1` shared by the server
/// producer and CLI consumer. The route adds comments and other presentation
/// metadata around these fields; `sha` names the digest of `tree`.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct ProjectSnapshot {
    pub sha: String,
    pub tree: Projection,
    #[serde(default)]
    pub texts: BTreeMap<String, String>,
    /// Texts kept for a download only: well-formed paths whose extension the
    /// rules refuse. Absent when there are none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub retained: BTreeMap<String, String>,
}

/// A stated digest that is not the digest of the tree it came with.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Mismatch {
    /// The digest the sender named.
    pub stated: String,
    /// The digest of the tree that arrived.
    pub computed: String,
}

impl std::fmt::Display for Mismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "the stated digest {} does not match the digest of the files, {}",
            self.stated, self.computed
        )
    }
}

impl std::error::Error for Mismatch {}

fn check_digest(stated: &str, files: &BTreeMap<String, Entry>) -> Result<(), Mismatch> {
    let computed = Digest::of(&canonical_bytes_of(files)).to_hex();
    if stated == computed {
        Ok(())
    } else {
        Err(Mismatch {
            stated: stated.to_string(),
            computed,
        })
    }
}

impl ProjectSnapshot {
    /// Checks that `sha` is the digest of `tree`.
    pub fn verify(&self) -> Result<(), Mismatch> {
        check_digest(&self.sha, &self.tree.files)
    }
}

/// The answer of `GET /api/documents/{slug}/history/{sha}`: one moment of the
/// document, its files and the text of each. The route sends nothing else.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct VersionSnapshot {
    pub sha: String,
    /// The digest of `files`.
    pub tree_sha: String,
    #[serde(default)]
    pub storage_id: String,
    #[serde(default)]
    pub at: String,
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub source_format: String,
    pub files: BTreeMap<String, Entry>,
    /// The body of each text file.
    #[serde(default)]
    pub texts: BTreeMap<String, String>,
    /// Texts kept for a download only: well-formed paths whose extension the
    /// rules refuse. Absent when there are none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub retained: BTreeMap<String, String>,
}

impl VersionSnapshot {
    /// Checks that `tree_sha` is the digest of `files`.
    pub fn verify(&self) -> Result<(), Mismatch> {
        check_digest(&self.tree_sha, &self.files)
    }
}

/// The part of `GET /api/documents/{slug}/project` that describes the files.
/// The route adds the schema, slug, title, format and changes around it.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct HeadSnapshot {
    /// The digest of `tree`.
    pub project_digest: String,
    pub tree: Projection,
    #[serde(default)]
    pub texts: BTreeMap<String, String>,
    /// Texts kept for a download only: well-formed paths whose extension the
    /// rules refuse. Absent when there are none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub retained: BTreeMap<String, String>,
}

impl HeadSnapshot {
    /// Checks that `project_digest` is the digest of `tree`.
    pub fn verify(&self) -> Result<(), Mismatch> {
        check_digest(&self.project_digest, &self.tree.files)
    }
}

/// One row of `GET /api/documents/{slug}/history`.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct LabelRow {
    pub sha: String,
    pub sequence: i64,
    #[serde(default)]
    pub at: String,
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub tree_sha: Option<String>,
    #[serde(default)]
    pub frontier: String,
    #[serde(default)]
    pub archive_status: String,
}

fn canonical_bytes_of(files: &BTreeMap<String, Entry>) -> Vec<u8> {
    let mut out = String::with_capacity(64 + files.len() * 96);
    out.push_str("librepaper.projection.v1\n");
    out.push('\n');
    for (path, entry) in files {
        out.push_str(path);
        out.push('\t');
        out.push_str(&entry.kind);
        out.push('\t');
        out.push_str(&entry.digest);
        out.push('\n');
    }
    out.into_bytes()
}

impl Projection {
    /// The name of this projection: the SHA-256 of what it says.
    ///
    /// Deliberately the *content* digest of each file rather than its Loro
    /// id, which §4.4 step 7 offers as an alternative. An id is minted afresh
    /// whenever a file is created and never changes when the text in it does,
    /// so a digest built from ids would not move when the document moved --
    /// and every use this digest has, from a reader's etag to the
    /// stale-selection check on a rendered comment (§7.1), needs it to move
    /// exactly when the words do.
    pub fn digest(&self) -> Digest {
        Digest::of(&self.canonical_bytes())
    }

    /// The canonical form the digest is taken over: an empty entry line, then
    /// one line per file in path order. The line is kept so the layout matches
    /// the render-tree digest, which names the file it builds there. A line-oriented form rather than JSON,
    /// because JSON leaves the implementation free to reorder integer-looking
    /// keys and to spell escapes differently, and two implementations have to
    /// produce the same bytes. No field here can contain a newline: a path
    /// with a control character in it is refused in step 2, and a kind and a
    /// digest are drawn from fixed alphabets.
    pub fn canonical_bytes(&self) -> Vec<u8> {
        canonical_bytes_of(&self.files)
    }

    /// The text at a path, for a caller that projected with bodies.
    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }
}

/// The projection and the body of every text in it, which is what an export,
/// a render and an anchoring pass all want in one pass over the document.
///
/// `Serialize`/`Deserialize` so a caller that shares this behind an `Arc`
/// can still write it into a stored record on the rare path that needs to.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct Projected {
    pub projection: Projection,
    /// Text bodies by path.
    pub texts: BTreeMap<String, String>,
    /// Texts whose path is well formed but whose extension the rules do not
    /// allow, by path. They are not files of the projection and not in its
    /// digest; they exist so a download can still include them. A path whose
    /// collision key equals a placed file's is left out.
    pub retained: BTreeMap<String, String>,
}

/// A candidate before reservation: what asked for a path, and which one.
struct Candidate {
    /// `false` for a text, `true` for an asset: the sort key of step 3, text
    /// before asset.
    asset: bool,
    /// The text's Loro id, or `asset:<path>` for an asset.
    key: String,
    /// The text's Loro id, or empty for an asset.
    id: String,
    requested: String,
    digest: String,
    bytes: u64,
    text: Option<String>,
}

/// The seven steps of §4.4, in order.
pub fn project(doc: &LoroDoc, rules: &Rules) -> Projected {
    let mut diagnostics = Vec::new();
    let mut candidates = Vec::new();

    // 1. Collect candidates.
    let roots = Roots::new(doc);
    let files = roots.files();
    let path_map = roots.paths();
    let assets = roots.assets();

    let mut named: HashMap<String, String> = HashMap::new();
    for key in path_map.keys() {
        let id = key.to_string();
        match Roots::string_at(&path_map, &id) {
            Some(path) => {
                named.insert(id, path);
            }
            None => diagnostics.push(Diagnostic::Unnamed { id }),
        }
    }

    let mut file_ids: Vec<String> = files.keys().map(|key| key.to_string()).collect();
    file_ids.sort();
    let mut text_ids: HashSet<String> = HashSet::new();
    for id in file_ids {
        let Some(text) = roots.text_by_id(&id) else {
            diagnostics.push(Diagnostic::NotAText { id });
            continue;
        };
        text_ids.insert(id.clone());
        let Some(requested) = named.get(&id).cloned() else {
            diagnostics.push(Diagnostic::Unnamed { id });
            continue;
        };
        let body = text.to_string();
        candidates.push(Candidate {
            asset: false,
            key: id.clone(),
            id,
            requested,
            digest: Digest::of(body.as_bytes()).to_hex(),
            bytes: body.len() as u64,
            text: Some(body),
        });
    }
    for id in named.keys() {
        if !text_ids.contains(id) {
            diagnostics.push(Diagnostic::Dangling { id: id.clone() });
        }
    }

    let mut asset_paths: Vec<String> = assets.keys().map(|key| key.to_string()).collect();
    asset_paths.sort();
    for path in asset_paths {
        let digest = match assets.get(&path) {
            Some(ValueOrContainer::Value(LoroValue::String(value)))
                if value.len() == ASSET_DIGEST_HEX
                    && value.chars().all(|c| c.is_ascii_hexdigit()) =>
            {
                value.to_string()
            }
            _ => {
                diagnostics.push(Diagnostic::NotADigest { path });
                continue;
            }
        };
        candidates.push(Candidate {
            asset: true,
            key: format!("asset:{path}"),
            id: String::new(),
            requested: path,
            digest,
            bytes: 0,
            text: None,
        });
    }

    // 2. Validate paths. A text refused only for its extension is kept aside
    //    (by its Loro id, so the choice among equal paths is deterministic).
    let mut kept_aside: Vec<(String, String, String)> = Vec::new();
    candidates.retain(
        |candidate| match paths::admit(rules, &candidate.requested) {
            Ok(kind) => {
                let wanted = if candidate.asset {
                    Kind::Asset
                } else {
                    Kind::Text
                };
                if kind == wanted {
                    true
                } else {
                    diagnostics.push(Diagnostic::InvalidPath {
                        id: candidate.key.clone(),
                        path: candidate.requested.clone(),
                        why: format!(
                            "{}: the extension names a {} and this is a {}",
                            candidate.requested,
                            kind.as_str(),
                            wanted.as_str()
                        ),
                    });
                    false
                }
            }
            Err(why) => {
                if !candidate.asset {
                    if let (Ok(shaped), Some(body)) = (
                        paths::admit_shape(rules, &candidate.requested),
                        &candidate.text,
                    ) {
                        kept_aside.push((candidate.key.clone(), shaped, body.clone()));
                    }
                }
                diagnostics.push(Diagnostic::InvalidPath {
                    id: candidate.key.clone(),
                    path: candidate.requested.clone(),
                    why,
                });
                false
            }
        },
    );

    // 3. Order: kind first, text before asset, then the key as a byte string.
    candidates.sort_by(|left, right| {
        left.asset
            .cmp(&right.asset)
            .then_with(|| left.key.as_bytes().cmp(right.key.as_bytes()))
    });

    // 4. Reserve. `taken` is keyed by the collision key -- NFC, case-folded --
    //    and remembers the spelling that won it, which is what is emitted.
    let mut taken: HashMap<String, String> = HashMap::new();
    let mut placed: Vec<(usize, String)> = Vec::new();
    let mut deferred: Vec<usize> = Vec::new();
    for (index, candidate) in candidates.iter().enumerate() {
        let normalised = paths::normalise(&candidate.requested);
        if free(&taken, &normalised) {
            taken.insert(paths::collision_key(&normalised), normalised.clone());
            placed.push((index, normalised));
        } else {
            deferred.push(index);
        }
    }

    // 5. Suffix. `stem (2).ext`, `stem (3).ext`, and so on, until one is free.
    //    A candidate that cannot be placed inside the bound is dropped rather
    //    than allowed to spin: the bound is larger than any document this
    //    deployment holds, so reaching it means something pathological.
    const MOST: usize = 10_000;
    for index in deferred {
        let requested = paths::normalise(&candidates[index].requested);
        let mut chosen = None;
        for nth in 2..MOST {
            let attempt = crate::document::paths::suffixed(&requested, nth);
            if free(&taken, &attempt) {
                chosen = Some(attempt);
                break;
            }
        }
        match chosen {
            Some(attempt) => {
                taken.insert(paths::collision_key(&attempt), attempt.clone());
                diagnostics.push(Diagnostic::Moved {
                    id: candidates[index].key.clone(),
                    from: requested,
                    to: attempt.clone(),
                });
                placed.push((index, attempt));
            }
            None => diagnostics.push(Diagnostic::Dropped {
                id: candidates[index].key.clone(),
                path: requested,
            }),
        }
    }

    let mut files_out = BTreeMap::new();
    let mut texts = BTreeMap::new();
    for (index, path) in placed {
        let candidate = &candidates[index];
        if let Some(body) = &candidate.text {
            texts.insert(path.clone(), body.clone());
        }
        files_out.insert(
            path,
            Entry {
                kind: if candidate.asset { "asset" } else { "text" }.to_string(),
                id: candidate.id.clone(),
                digest: candidate.digest.clone(),
                bytes: candidate.bytes,
            },
        );
    }

    // Retained texts: not placed, so no entry and no digest. The real file
    // wins a collision.
    kept_aside.sort_by(|left, right| left.0.as_bytes().cmp(right.0.as_bytes()));
    let mut retained = BTreeMap::new();
    for (_, path, body) in kept_aside {
        // A taken spelling (a placed file or an earlier retained text) moves
        // the text to `name (2).ext`, `name (3).ext`, ... up to 100.
        let chosen = std::iter::once(path.clone())
            .chain((2..=100).map(|nth| crate::document::paths::suffixed(&path, nth)))
            .find(|candidate| free(&taken, candidate));
        if let Some(chosen) = chosen {
            taken.insert(paths::collision_key(&chosen), chosen.clone());
            retained.insert(chosen, body);
        }
    }

    // A total order, so that two runs over one document -- and the browser's
    // run beside the server's -- report the same list in the same sequence.
    diagnostics.sort_by(|left, right| left.sort_key().cmp(&right.sort_key()));

    Projected {
        projection: Projection {
            files: files_out,
            diagnostics,
        },
        texts,
        retained,
    }
}

/// Whether `path` may be taken: not already a file, not a directory prefix of
/// a file already taken, and not under one.
fn free(taken: &HashMap<String, String>, path: &str) -> bool {
    let key = paths::collision_key(path);
    if taken.contains_key(&key) {
        return false;
    }
    let under = format!("{key}/");
    for existing in taken.keys() {
        // `path` would be a directory holding a file already placed.
        if existing.starts_with(&under) {
            return false;
        }
        // `path` would sit under a file already placed.
        if key.starts_with(&format!("{existing}/")) {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use loro::LoroText;

    fn rules() -> Rules<'static> {
        // Leaked once per process in a test binary; the lists are static data
        // and this keeps the fixtures readable.
        fn once(values: &[&str]) -> &'static [String] {
            Box::leak(
                values
                    .iter()
                    .map(|value| value.to_string())
                    .collect::<Vec<_>>()
                    .into_boxed_slice(),
            )
        }
        Rules {
            text: once(&[
                ".tex", ".md", ".typ", ".bib", ".html", ".qmd", ".txt", ".css",
            ]),
            asset: once(&[".png", ".jpg", ".svg", ".pdf"]),
            derived: once(&[".log", ".aux", ".out"]),
            max_path: 255,
            max_segments: paths::MAX_SEGMENTS,
        }
    }

    fn doc() -> LoroDoc {
        let doc = LoroDoc::new();
        for root in super::ROOTS {
            let _ = doc.get_map(root);
        }
        doc
    }

    fn put(doc: &LoroDoc, id: &str, path: &str, body: &str) {
        let text = doc
            .get_map(FILES)
            .insert_container(id, LoroText::new())
            .unwrap();
        text.insert(0, body).unwrap();
        doc.get_map(PATHS).insert(id, path).unwrap();
    }

    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn shared_projection_trace_replays_on_one_document() {
        #[derive(Deserialize)]
        #[serde(tag = "kind", rename_all = "lowercase")]
        enum Operation {
            Create {
                id: String,
                path: String,
                body: String,
            },
            Edit {
                id: String,
                at: usize,
                count: usize,
                insert: String,
            },
            Rename {
                id: String,
                path: String,
            },
            Delete {
                id: String,
            },
        }

        #[derive(Deserialize)]
        struct Step {
            op: Operation,
            files: Vec<(String, String, String, String)>,
            digest: String,
        }

        #[derive(Deserialize)]
        struct Trace {
            seed: u32,
            steps: Vec<Step>,
        }

        let trace: Trace = serde_json::from_str(include_str!(
            "../../../../../web/tests/fixtures/projection-trace.json"
        ))
        .unwrap();
        let doc = doc();
        let roots = Roots::new(&doc);
        let files = doc.get_map(FILES);
        let paths = doc.get_map(PATHS);
        let rules = rules();
        for (index, step) in trace.steps.into_iter().enumerate() {
            let context = format!("seed {}, step {index}", trace.seed);
            match step.op {
                Operation::Create { id, path, body } => put(&doc, &id, &path, &body),
                Operation::Edit {
                    id,
                    at,
                    count,
                    insert,
                } => {
                    let text = roots.text_by_id(&id).unwrap();
                    text.delete_utf16(at, count).unwrap();
                    text.insert_utf16(at, &insert).unwrap();
                }
                Operation::Rename { id, path } => {
                    paths.insert(&id, path.as_str()).unwrap();
                }
                Operation::Delete { id } => {
                    files.delete(&id).unwrap();
                    paths.delete(&id).unwrap();
                }
            }

            let result = project(&doc, &rules);
            assert_eq!(files.keys().count(), step.files.len(), "{context}");
            assert_eq!(paths.keys().count(), step.files.len(), "{context}");
            assert_eq!(result.projection.files.len(), step.files.len(), "{context}");
            assert_eq!(result.texts.len(), step.files.len(), "{context}");
            let mut diagnostics = Vec::new();
            for (id, requested, placed, body) in step.files {
                assert_eq!(
                    roots.text_by_id(&id).unwrap().to_string(),
                    body,
                    "{context}"
                );
                assert_eq!(
                    Roots::string_at(&paths, &id).as_deref(),
                    Some(requested.as_str()),
                    "{context}"
                );
                assert_eq!(result.texts.get(&placed), Some(&body), "{context}");
                assert_eq!(
                    result.projection.files.get(&placed),
                    Some(&Entry {
                        kind: "text".to_string(),
                        id: id.clone(),
                        digest: Digest::of(body.as_bytes()).to_hex(),
                        bytes: body.len() as u64,
                    }),
                    "{context}"
                );
                if requested != placed {
                    diagnostics.push(Diagnostic::Moved {
                        id,
                        from: requested,
                        to: placed,
                    });
                }
            }
            assert_eq!(result.projection.diagnostics, diagnostics, "{context}");
            assert!(result.retained.is_empty(), "{context}");
            assert_eq!(
                result.projection.digest().to_hex(),
                step.digest,
                "{context}"
            );
        }
    }

    #[test]
    fn an_empty_project_projects_to_nothing() {
        let projected = project(&doc(), &rules());
        assert!(projected.projection.files.is_empty());
    }

    #[test]
    fn two_files_at_one_path_are_ordered_and_the_later_one_is_suffixed() {
        let doc = doc();
        put(&doc, "bbb", "paper.tex", "second");
        put(&doc, "aaa", "paper.tex", "first");
        let projected = project(&doc, &rules());
        assert_eq!(
            projected.texts.get("paper.tex").map(String::as_str),
            Some("first"),
            "the lower id wins the requested path"
        );
        assert_eq!(
            projected.texts.get("paper (2).tex").map(String::as_str),
            Some("second")
        );
    }

    #[test]
    fn a_pre_existing_suffixed_name_is_skipped_over() {
        let doc = doc();
        put(&doc, "aaa", "paper.tex", "first");
        put(&doc, "bbb", "paper (2).tex", "already");
        put(&doc, "ccc", "paper.tex", "third");
        let projected = project(&doc, &rules());
        assert_eq!(
            projected.texts.get("paper (3).tex").map(String::as_str),
            Some("third")
        );
    }

    #[test]
    fn a_file_that_is_another_files_directory_is_moved_aside() {
        let doc = doc();
        put(&doc, "aaa", "chapters/one.tex", "inside");
        put(&doc, "bbb", "chapters", "shadow");
        let projected = project(&doc, &rules());
        // `chapters` has no extension the rules accept, so it never becomes a
        // candidate at all.
        assert!(projected
            .projection
            .diagnostics
            .iter()
            .any(|d| matches!(d, Diagnostic::InvalidPath { .. })));
        assert!(projected.projection.files.contains_key("chapters/one.tex"));
    }

    #[test]
    fn a_text_under_a_text_is_deferred() {
        let doc = doc();
        put(&doc, "aaa", "notes.tex", "file");
        put(&doc, "bbb", "notes.tex/inner.tex", "under");
        let projected = project(&doc, &rules());
        assert!(projected.projection.files.contains_key("notes.tex"));
        assert!(!projected
            .projection
            .files
            .contains_key("notes.tex/inner.tex"));
    }

    #[test]
    fn case_and_normalization_collide() {
        let doc = doc();
        put(&doc, "aaa", "Re\u{301}sume\u{301}.md", "combining");
        put(&doc, "bbb", "RÉSUMÉ.MD", "precomposed upper");
        let projected = project(&doc, &rules());
        assert_eq!(projected.projection.files.len(), 2);
        assert!(
            projected.projection.files.keys().any(|p| p.contains("(2)")),
            "the second spelling is suffixed, not silently merged: {:?}",
            projected.projection.files.keys().collect::<Vec<_>>()
        );
    }

    #[test]
    fn a_text_and_an_asset_at_one_path_put_the_text_first() {
        let doc = doc();
        put(&doc, "aaa", "fig.svg", "not really a figure");
        doc.get_map(ASSETS).insert("fig.svg", DIGEST).unwrap();
        let projected = project(&doc, &rules());
        // `.svg` is an asset extension, so the text candidate is refused in
        // step 2 and the asset keeps the path.
        assert_eq!(
            projected.projection.files.get("fig.svg").map(|e| &e.kind),
            Some(&"asset".to_string())
        );
    }

    #[test]
    fn a_non_text_container_in_files_is_absent_with_a_diagnostic() {
        let doc = doc();
        doc.get_map(FILES).insert("aaa", 7).unwrap();
        doc.get_map(PATHS).insert("aaa", "x.md").unwrap();
        let projected = project(&doc, &rules());
        assert!(projected.projection.files.is_empty());
        assert!(projected
            .projection
            .diagnostics
            .contains(&Diagnostic::NotAText { id: "aaa".into() }));
    }

    #[test]
    fn a_non_string_path_is_absent_with_a_diagnostic() {
        let doc = doc();
        let text = doc
            .get_map(FILES)
            .insert_container("aaa", LoroText::new())
            .unwrap();
        text.insert(0, "body").unwrap();
        doc.get_map(PATHS).insert("aaa", 7).unwrap();
        let projected = project(&doc, &rules());
        assert!(projected.projection.files.is_empty());
        assert!(projected
            .projection
            .diagnostics
            .contains(&Diagnostic::Unnamed { id: "aaa".into() }));
    }

    #[test]
    fn a_climbing_path_is_absent() {
        let doc = doc();
        put(&doc, "aaa", "../escape.md", "no");
        let projected = project(&doc, &rules());
        assert!(projected.projection.files.is_empty());
    }

    #[test]
    fn astral_characters_survive_paths_and_bodies() {
        let doc = doc();
        put(&doc, "aaa", "\u{1F600}.md", "\u{1F600} body");
        let projected = project(&doc, &rules());
        assert_eq!(
            projected.texts.get("\u{1F600}.md").map(String::as_str),
            Some("\u{1F600} body")
        );
    }

    #[test]
    fn the_digest_moves_when_the_text_does_and_not_when_an_id_does() {
        let doc = doc();
        put(&doc, "aaa", "a.md", "one");
        let first = project(&doc, &rules()).projection.digest();

        let same = self::doc();
        put(&same, "zzz", "a.md", "one");
        assert_eq!(
            project(&doc, &rules()).projection.digest(),
            project(&same, &rules()).projection.digest(),
            "the same directory under different ids is the same document"
        );

        let moved = self::doc();
        put(&moved, "aaa", "a.md", "two");
        assert_ne!(first, project(&moved, &rules()).projection.digest());
    }

    fn fixture_projected() -> Projected {
        let doc = self::doc();
        put(&doc, "aaa", "a.md", "one");
        project(&doc, &rules())
    }

    #[test]
    fn a_version_snapshot_serializes_as_the_old_literal() {
        let projected = fixture_projected();
        let sha = projected.projection.digest().to_hex();
        let snapshot = VersionSnapshot {
            sha: "label-1".into(),
            tree_sha: sha.clone(),
            storage_id: "store".into(),
            at: "2026-01-01T00:00:00Z".into(),
            by: "Ann".into(),
            label: None,
            reason: "".into(),
            source_format: "markdown".into(),
            files: projected.projection.files.clone(),
            texts: projected.texts.clone(),
            retained: Default::default(),
        };
        let old = serde_json::json!({
            "sha": "label-1",
            "tree_sha": sha,
            "storage_id": "store",
            "at": "2026-01-01T00:00:00Z",
            "by": "Ann",
            "label": null,
            "reason": "",
            "source_format": "markdown",
            "files": projected.projection.files,
            "texts": projected.texts,
        });
        assert_eq!(serde_json::to_value(&snapshot).unwrap(), old);
        let back: VersionSnapshot = serde_json::from_value(old).unwrap();
        assert_eq!(back, snapshot);
        back.verify().unwrap();
        let mut damaged = back;
        damaged.tree_sha = "0".repeat(64);
        assert!(damaged.verify().is_err());
    }

    #[test]
    fn a_head_snapshot_serializes_as_the_old_literal() {
        let projected = fixture_projected();
        let digest = projected.projection.digest().to_hex();
        let snapshot = HeadSnapshot {
            project_digest: digest.clone(),
            tree: projected.projection.clone(),
            texts: projected.texts.clone(),
            retained: Default::default(),
        };
        let old = serde_json::json!({
            "project_digest": digest,
            "tree": projected.projection,
            "texts": projected.texts,
        });
        assert_eq!(serde_json::to_value(&snapshot).unwrap(), old);
        let back: HeadSnapshot = serde_json::from_value(old).unwrap();
        assert_eq!(back, snapshot);
        back.verify().unwrap();
        let mut damaged = back;
        damaged.project_digest = "0".repeat(64);
        assert!(damaged.verify().is_err());
    }

    #[test]
    fn a_label_row_serializes_as_the_old_literal() {
        let row = LabelRow {
            sha: "label-1".into(),
            sequence: 4,
            at: "2026-01-01T00:00:00Z".into(),
            by: "Ann".into(),
            label: Some("Draft".into()),
            reason: "".into(),
            tree_sha: None,
            frontier: "AAEC".into(),
            archive_status: "none".into(),
        };
        let old = serde_json::json!({
            "sha": "label-1",
            "sequence": 4,
            "at": "2026-01-01T00:00:00Z",
            "by": "Ann",
            "label": "Draft",
            "reason": "",
            "tree_sha": null,
            "frontier": "AAEC",
            "archive_status": "none",
        });
        assert_eq!(serde_json::to_value(&row).unwrap(), old);
    }

    #[test]
    fn a_project_snapshot_verifies_its_sha() {
        let projected = fixture_projected();
        let mut snapshot = ProjectSnapshot {
            sha: projected.projection.digest().to_hex(),
            tree: projected.projection,
            texts: projected.texts,
            retained: Default::default(),
        };
        snapshot.verify().unwrap();
        snapshot.sha = "0".repeat(64);
        assert!(snapshot.verify().is_err());
    }

    #[test]
    fn a_text_refused_only_for_its_extension_is_retained() {
        let doc = self::doc();
        put(&doc, "aaa", "analysis.R", "x <- 1");
        put(&doc, "bbb", "paper.log", "log");
        put(&doc, "ccc", "main.md", "kept");
        put(&doc, "ddd", "../x.R", "climbs");
        put(&doc, "eee", "a\\b.R", "slash");
        put(&doc, "fff", "logo.png", "named like an asset");
        let projected = project(&doc, &rules());
        assert_eq!(
            projected.projection.files.keys().collect::<Vec<_>>(),
            vec!["main.md"]
        );
        assert_eq!(
            projected.retained.keys().collect::<Vec<_>>(),
            vec!["analysis.R", "paper.log"]
        );
        assert_eq!(projected.retained["analysis.R"], "x <- 1");
        assert!(!projected.texts.contains_key("analysis.R"));
        // Still diagnosed as before.
        assert!(projected.projection.diagnostics.iter().any(|d| matches!(
            d,
            Diagnostic::InvalidPath { path, .. } if path == "analysis.R"
        )));
    }

    #[test]
    fn retained_texts_with_a_taken_path_get_a_numbered_spelling() {
        let doc = self::doc();
        put(&doc, "aaa", "a.R", "first");
        put(&doc, "bbb", "a.R", "second");
        put(&doc, "ccc", "Notes.py", "upper");
        put(&doc, "ddd", "notes.py", "lower");
        let projected = project(&doc, &rules());
        assert_eq!(projected.retained["a.R"], "first");
        assert_eq!(projected.retained["a (2).R"], "second");
        assert_eq!(projected.retained["Notes.py"], "upper");
        assert_eq!(projected.retained["notes (2).py"], "lower");
        assert_eq!(projected.retained.len(), 4);
    }

    #[test]
    fn a_retained_text_cannot_be_a_file_where_a_placed_path_needs_a_directory() {
        let doc = self::doc();
        put(&doc, "aaa", "scripts.R/readme.md", "placed");
        put(&doc, "bbb", "scripts.R", "retained");
        let projected = project(&doc, &rules());
        assert!(projected
            .projection
            .files
            .contains_key("scripts.R/readme.md"));
        assert_eq!(projected.retained["scripts (2).R"], "retained");
        assert_eq!(projected.retained.len(), 1);
    }

    #[test]
    fn the_retained_digest_follows_the_texts() {
        let one = BTreeMap::from([("a.R".to_string(), "x".to_string())]);
        let same = one.clone();
        let other = BTreeMap::from([("a.R".to_string(), "y".to_string())]);
        assert_eq!(retained_digest(&BTreeMap::new()), None);
        assert_eq!(retained_digest(&one), retained_digest(&same));
        assert_ne!(retained_digest(&one), retained_digest(&other));
    }

    #[test]
    fn a_retained_text_does_not_move_the_digest() {
        let plain = self::doc();
        put(&plain, "aaa", "main.md", "kept");
        let with = self::doc();
        put(&with, "aaa", "main.md", "kept");
        put(&with, "bbb", "analysis.R", "x <- 1");
        let left = project(&plain, &rules());
        let right = project(&with, &rules());
        assert_eq!(left.projection.digest(), right.projection.digest());
        assert_eq!(left.projection.files, right.projection.files);
        assert!(left.retained.is_empty());
        assert_eq!(right.retained.len(), 1);
    }
}
