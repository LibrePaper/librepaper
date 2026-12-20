//! Rebuild a document from its operation history up to a version vector.
//!
//! This is intentionally a forward-only rebuild: it never exports a snapshot
//! from the source document, so it can be used to rehearse migration behavior.

use librepaper::{
    config::Configuration,
    projection::{project, Projected, Projection},
};
use librepaper_document::document::{paths::rules, projection::META};
use loro::{ExportMode, Frontiers, LoroDoc, LoroValue, ValueOrContainer, VersionVector};
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LegacyDigest {
    OldMain,
    OldExtensions,
    Both,
    Unknown,
}

pub fn legacy_extension_config() -> Configuration {
    let mut config = Configuration::default();
    config
        .text_extensions
        .extend([".r", ".py", ".jl"].map(str::to_owned));
    config
}

pub fn classify_legacy_digest(
    doc: &LoroDoc,
    current: &Projected,
    expected: &[u8],
    legacy_config: &Configuration,
) -> LegacyDigest {
    if matches_legacy_main(doc, &current.projection, expected) {
        return LegacyDigest::OldMain;
    }
    if current.retained.is_empty() {
        return LegacyDigest::Unknown;
    }

    let expanded = project(doc, &rules(legacy_config));
    let preserves_files = current
        .projection
        .files
        .iter()
        .all(|(path, entry)| expanded.projection.files.get(path) == Some(entry));
    let preserves_texts = current
        .texts
        .iter()
        .all(|(path, body)| expanded.texts.get(path) == Some(body));
    let added_scripts = expanded.projection.files.iter().all(|(path, entry)| {
        current.projection.files.contains_key(path)
            || (entry.kind == "text"
                && current
                    .retained
                    .get(path)
                    .is_some_and(|body| expanded.texts.get(path) == Some(body)))
    });
    let preserves_retained = current.retained.iter().all(|(path, body)| {
        expanded
            .texts
            .get(path)
            .or_else(|| expanded.retained.get(path))
            == Some(body)
    }) && expanded
        .retained
        .iter()
        .all(|(path, body)| current.retained.get(path) == Some(body));

    if !preserves_files
        || !preserves_texts
        || !added_scripts
        || !preserves_retained
        || expanded.projection.files.len() == current.projection.files.len()
    {
        return LegacyDigest::Unknown;
    }

    if expanded.projection.digest().as_bytes() == expected {
        LegacyDigest::OldExtensions
    } else if matches_legacy_main(doc, &expanded.projection, expected) {
        LegacyDigest::Both
    } else {
        LegacyDigest::Unknown
    }
}

/// Before 1b50587fd a missing main fell back to the first placed text by file ID.
fn matches_legacy_main(doc: &LoroDoc, projection: &Projection, expected: &[u8]) -> bool {
    let declared = match doc.get_map(META).get("main") {
        Some(ValueOrContainer::Value(LoroValue::String(id))) => id.to_string(),
        _ => String::new(),
    };
    let Some((path, _)) = projection
        .files
        .iter()
        .filter(|(_, entry)| entry.kind == "text")
        .min_by_key(|(_, entry)| (entry.id != declared, &entry.id))
    else {
        return false;
    };
    let bytes = projection.canonical_bytes();
    let Some(entry_line) = bytes.iter().position(|&byte| byte == b'\n').map(|i| i + 1) else {
        return false;
    };
    if bytes.get(entry_line) != Some(&b'\n') {
        return false;
    }
    let mut digest = Sha256::new();
    digest.update(&bytes[..entry_line]);
    digest.update(path.as_bytes());
    digest.update(&bytes[entry_line..]);
    let actual: [u8; 32] = digest.finalize().into();
    expected == actual
}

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
    fn recognizes_declared_and_fallback_main_digests() {
        use librepaper_document::document::projection::{Entry, Projection};

        let doc = LoroDoc::new();
        doc.get_map(META).insert("main", "source-id").unwrap();
        let projection = Projection {
            files: [(
                "source.md".into(),
                Entry {
                    kind: "text".into(),
                    id: "source-id".into(),
                    digest: "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"
                        .into(),
                    bytes: 1,
                },
            )]
            .into(),
            ..Projection::default()
        };
        let expected: [u8; 32] = Sha256::digest(concat!(
            "librepaper.projection.v1\nsource.md\n",
            "source.md\ttext\tca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb\n",
        ))
        .into();

        assert!(matches_legacy_main(&doc, &projection, &expected));
        assert!(!matches_legacy_main(&doc, &projection, &[0; 32]));
        doc.get_map(META).insert("main", "missing-id").unwrap();
        assert!(matches_legacy_main(&doc, &projection, &expected));
        doc.get_map(META).delete("main").unwrap();
        assert!(matches_legacy_main(&doc, &projection, &expected));
    }

    #[test]
    fn matches_a_legacy_retained_script_and_its_declared_main() {
        use librepaper_document::document::projection::{FILES, PATHS};
        use loro::LoroText;

        let doc = librepaper_document::document::session::new_doc();
        doc.get_map(FILES)
            .insert_container("script-id", LoroText::new())
            .unwrap()
            .insert(0, "a")
            .unwrap();
        doc.get_map(PATHS).insert("script-id", "script.R").unwrap();
        doc.get_map(META).insert("main", "script-id").unwrap();

        let current = project(&doc, &rules(&Configuration::default()));
        assert_eq!(
            current.retained.get("script.R").map(String::as_str),
            Some("a")
        );
        let legacy = legacy_extension_config();
        let expanded = project(&doc, &rules(&legacy));
        assert_eq!(
            classify_legacy_digest(
                &doc,
                &current,
                expanded.projection.digest().as_bytes(),
                &legacy
            ),
            LegacyDigest::OldExtensions,
        );

        let expected = Sha256::digest(concat!(
            "librepaper.projection.v1\nscript.R\n",
            "script.R\ttext\tca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb\n",
        ));
        assert_eq!(
            classify_legacy_digest(&doc, &current, &expected, &legacy),
            LegacyDigest::Both,
        );

        let mut changed = current;
        changed.retained.insert("script.R".into(), "b".into());
        assert_eq!(
            classify_legacy_digest(&doc, &changed, &expected, &legacy),
            LegacyDigest::Unknown,
        );
    }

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
