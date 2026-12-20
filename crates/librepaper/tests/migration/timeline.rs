//! Rebuild a document from its operation history up to a version vector.
//!
//! This is intentionally a forward-only rebuild: it never exports a snapshot
//! from the source document, so it can be used to rehearse migration behavior.

use loro::{ExportMode, Frontiers, LoroDoc, VersionVector};

/// Rebuild `doc` through `vv`, and verify the requested causal frontier.
pub fn rebuild(
    doc: &LoroDoc,
    vv: &VersionVector,
    frontier: &Frontiers,
) -> Result<LoroDoc, &'static str> {
    if doc.is_shallow() {
        return Err("cannot rebuild from a shallow document");
    }

    let spans = vv
        .iter()
        .filter(|(_, c)| **c > 0)
        .map(|(&peer, &n)| loro::IdSpan::new(peer, 0, n))
        .collect::<Vec<_>>();
    let updates = doc
        .export(ExportMode::updates_in_range(spans))
        .map_err(|_| "failed to export operation history")?;
    let rebuilt = librepaper_document::document::session::new_doc();
    rebuilt
        .import(&updates)
        .map_err(|_| "failed to import operation history")?;

    if rebuilt.oplog_vv() != *vv {
        return Err("rebuilt version vector does not match");
    }
    if rebuilt.state_frontiers() != *frontier {
        return Err("rebuilt frontiers do not match");
    }
    Ok(rebuilt)
}

#[cfg(test)]
mod tests {
    use std::borrow::Cow;

    use super::*;

    #[test]
    fn rebuilds_an_old_frontier_with_concurrent_unicode_edits() {
        let doc = LoroDoc::new();
        doc.set_peer_id(1).unwrap();
        let text = doc.get_text("body");
        text.insert(0, "middle").unwrap();
        doc.commit();

        let other = LoroDoc::new();
        other.set_peer_id(2).unwrap();
        let baseline = doc.export(ExportMode::all_updates()).unwrap();
        other.import(&baseline).unwrap();

        text.insert(0, "é").unwrap();
        other.get_text("body").insert(6, "🦀").unwrap();
        doc.commit();
        other.commit();
        let concurrent_edits = other.export(ExportMode::all_updates()).unwrap();
        doc.import(&concurrent_edits).unwrap();
        let old_vector = doc.oplog_vv();
        let old_frontier = doc.state_frontiers();
        assert_eq!(text.to_string(), "émiddle🦀");

        text.delete(1, 6).unwrap();
        doc.commit();
        assert_eq!(text.to_string(), "é🦀");

        let rebuilt = rebuild(&doc, &old_vector, &old_frontier).unwrap();
        assert_eq!(rebuilt.get_text("body").to_string(), "émiddle🦀");
    }

    #[test]
    fn rejects_a_frontier_from_a_different_version() {
        let doc = LoroDoc::new();
        let text = doc.get_text("body");
        text.insert(0, "first").unwrap();
        doc.commit();
        let old_frontier = doc.state_frontiers();

        text.insert(5, " second").unwrap();
        doc.commit();

        assert_eq!(
            rebuild(&doc, &doc.oplog_vv(), &old_frontier).err(),
            Some("rebuilt frontiers do not match")
        );
    }

    #[test]
    fn rejects_a_version_vector_with_missing_history() {
        let doc = LoroDoc::new();
        doc.set_peer_id(1).unwrap();
        doc.get_text("body").insert(0, "first").unwrap();
        doc.commit();

        let other = LoroDoc::new();
        other.set_peer_id(2).unwrap();
        other.get_text("body").insert(0, "second").unwrap();
        other.commit();

        assert!(rebuild(&doc, &other.oplog_vv(), &other.state_frontiers()).is_err());
    }

    #[test]
    fn rejects_a_shallow_document() {
        let doc = LoroDoc::new();
        doc.get_text("body").insert(0, "history").unwrap();
        doc.commit();
        let snapshot = doc
            .export(ExportMode::ShallowSnapshot(Cow::Owned(
                doc.oplog_frontiers(),
            )))
            .unwrap();
        let shallow = LoroDoc::new();
        shallow.import(&snapshot).unwrap();

        assert_eq!(
            rebuild(&shallow, &shallow.oplog_vv(), &shallow.state_frontiers()).err(),
            Some("cannot rebuild from a shallow document")
        );
    }
}
