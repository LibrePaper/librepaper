//! The activity log of a connection: what its transfers did, newest last in
//! `activity.jsonl` inside the connection's own folder, so Disconnect drops it.
//!
//! A route records one entry from its final result, with the commands it ran.
//! The log keeps the newest `KEPT` entries. A failure to write it never fails
//! the transfer.

use super::*;

use super::connection::{open_connection, with_steps, Connection};
use super::sync::{answer, Failure};

use std::io::Write;
use std::path::Path;

pub(super) const FILE: &str = "activity.jsonl";
/// The most entries the log keeps.
const KEPT: usize = 20;
/// The fields of an answer worth keeping in an entry. `pushed` is a status for
/// the origin routes and `{"files": n}` or `{"nothing": true}` for the project
/// routes, and is kept as it is.
const SUMMARY: [&str; 7] = [
    "merged",
    "merged_project",
    "pushed",
    "origin",
    "compare_url",
    "stopped",
    "target",
];

/// Runs `work` collecting the commands it ran, records the entry for `action`
/// when the connection has a folder, and answers the result with its steps.
pub(super) async fn recorded(
    inner: &Inner,
    origin: Option<&str>,
    project: &str,
    action: &str,
    work: impl std::future::Future<Output = Result<Value, Failure>>,
) -> Result<Value, Failure> {
    let result = with_steps(work).await;
    if let Ok(connection) = open_connection(inner, origin, project) {
        record(&connection, action, &result);
    }
    result
}

/// Appends the entry of `result` to the connection's log. Nothing is written
/// when the connection has no folder (a failed connect removes it), for a
/// connect that was refused because the project is already connected, for a
/// cancelled folder chooser, or for an "ask" (the shell's question about a new
/// remote, not a failed connect).
pub(super) fn record(connection: &Connection, action: &str, result: &Result<Value, Failure>) {
    if !connection.dir.is_dir() {
        return;
    }
    match result {
        Err((_, body)) if action == "connect" && body["reason"] == "connected" => return,
        Err((_, body)) if body["reason"] == "ask" => return,
        Ok(body) if action == "connect" && body["connected"] != true => return,
        _ => {}
    }
    append(&connection.dir, &entry(action, result, &now()));
}

/// The entry for one transfer's final result.
fn entry(action: &str, result: &Result<Value, Failure>, at: &str) -> Value {
    let (ok, body) = match result {
        Ok(body) => (true, body),
        Err((_, body)) => (false, body),
    };
    let summary: serde_json::Map<String, Value> = SUMMARY
        .iter()
        .filter_map(|key| {
            let value = &body[*key];
            (!value.is_null()).then(|| ((*key).to_owned(), value.clone()))
        })
        .collect();
    let mut entry = json!({
        "action": action,
        "ok": ok,
        "at": at,
        "summary": summary,
        "steps": if body["steps"].is_array() { body["steps"].clone() } else { json!([]) },
    });
    if let (false, Some(error)) = (ok, body["error"].as_str()) {
        entry["error"] = json!(error);
    }
    entry
}

/// Adds `entry` to the log in `dir`, rewriting the file when it would hold
/// more than `KEPT`.
fn append(dir: &Path, entry: &Value) {
    let path = dir.join(FILE);
    let mut lines: Vec<String> = std::fs::read_to_string(&path)
        .unwrap_or_default()
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(str::to_owned)
        .collect();
    lines.push(entry.to_string());
    if lines.len() > KEPT {
        lines.drain(..lines.len() - KEPT);
        let mut text = lines.join("\n");
        text.push('\n');
        let _ = std::fs::write(&path, text);
        return;
    }
    let _ = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .and_then(|mut file| writeln!(file, "{entry}"));
}

/// The entries in the log of `dir`, newest first. A line that does not parse
/// is skipped.
pub(super) fn entries(dir: &Path) -> Vec<Value> {
    let text = std::fs::read_to_string(dir.join(FILE)).unwrap_or_default();
    let mut entries: Vec<Value> = text
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect();
    entries.reverse();
    entries
}

/// The current time as RFC 3339 in UTC, to the second.
fn now() -> String {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    rfc3339(seconds)
}

fn rfc3339(seconds: u64) -> String {
    let (days, rest) = ((seconds / 86_400) as i64, seconds % 86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

#[derive(serde::Deserialize)]
struct ActivityBody {
    project: String,
}

/// Answers the connection's recent activity, newest first.
pub(super) async fn handle_activity(
    inner: &Arc<Inner>,
    headers: &HeaderMap,
    origin: Option<&str>,
    request: Request<Body>,
) -> Reply {
    if let Err(response) = authenticate(inner, headers, origin) {
        return response;
    }
    let body = match read_json_body::<ActivityBody>(request).await {
        Ok(body) => body,
        Err(response) => return response,
    };
    answer(
        open_connection(inner, origin, &body.project)
            .map(|connection| json!({"entries": entries(&connection.dir)})),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pulled(merged: &str) -> Result<Value, Failure> {
        Ok(json!({
            "status": {"connected": true},
            "merged": merged,
            "steps": [{"command": "git merge", "ok": true}],
        }))
    }

    #[test]
    fn the_log_keeps_the_newest_twenty_and_lists_them_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        for number in 0..25 {
            let result = pulled(&format!("merge-{number}"));
            append(
                dir.path(),
                &entry("pull-project", &result, "2026-01-01T00:00:00Z"),
            );
        }
        let listed = entries(dir.path());
        assert_eq!(listed.len(), KEPT);
        assert_eq!(listed[0]["summary"]["merged"], json!("merge-24"));
        assert_eq!(listed[KEPT - 1]["summary"]["merged"], json!("merge-5"));
        let file = std::fs::read_to_string(dir.path().join(FILE)).unwrap();
        assert_eq!(file.lines().count(), KEPT);
    }

    #[test]
    fn an_entry_keeps_the_small_fields_the_steps_and_the_error_but_not_the_status() {
        let ok = entry("pull-project", &pulled("merged"), "2026-01-01T00:00:00Z");
        assert_eq!(ok["ok"], json!(true));
        assert_eq!(ok["summary"], json!({"merged": "merged"}));
        assert_eq!(ok["steps"][0]["command"], json!("git merge"));
        assert!(ok.get("error").is_none());

        let failed = entry(
            "commit",
            &Err((409, json!({"error": "refused", "reason": "conflicts"}))),
            "2026-01-01T00:00:00Z",
        );
        assert_eq!(failed["ok"], json!(false));
        assert_eq!(failed["error"], json!("refused"));
        assert_eq!(failed["steps"], json!([]));
    }

    #[test]
    fn an_ask_is_a_question_and_writes_no_entry() {
        let state = tempfile::tempdir().unwrap();
        let connection = Connection {
            key: "key".to_owned(),
            link: librepaper_sync::Link::parse("https://paper.example/docs/abc123").unwrap(),
            dir: state.path().to_path_buf(),
        };
        let asked: Result<Value, Failure> = Err((
            403,
            json!({"reason": "ask", "ask": "id", "question": "q", "error": "e"}),
        ));
        record(&connection, "connect", &asked);
        assert!(entries(&connection.dir).is_empty());
    }

    #[test]
    fn the_time_is_rfc_3339_in_utc() {
        assert_eq!(rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339(1_709_164_800), "2024-02-29T00:00:00Z");
        assert_eq!(rfc3339(1_767_225_599), "2025-12-31T23:59:59Z");
    }
}
