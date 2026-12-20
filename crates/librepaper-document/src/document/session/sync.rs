//! The shared document, as the server holds it.
//!
//! One Loro document per open document, held in Rust so the server and the
//! command line can hold it without a JavaScript runtime beside them. The
//! browser holds the same document with Loro compiled to WebAssembly, which
//! makes every function here a compatibility surface: what is exported here
//! is imported there, and the interoperability tests in `tests/loro.rs`
//! exercise both sides.
//!
//! ## A document is a directory
//!
//! What the document holds is four maps rather than one text, because a paper
//! is `main.tex`, a `chapters/`, a `refs.bib` and a `fig/`, and a document
//! that is one text renders on one laptop and nowhere else.
//!
//! | map | keys | values |
//! | --- | --- | --- |
//! | `files` | an id | the `LoroText` at it |
//! | `paths` | an id | the path that text is known by |
//! | `assets` | a path | the digest of the bytes at it |
//! | `meta` | `main` | the id of the main file |
//!
//! A text is keyed by an id and named separately because that is what makes a
//! rename free: renaming moves a string in `paths` and leaves the `LoroText`
//! where it is, so a keystroke somebody makes into the file at the moment it
//! is renamed lands in the text it was always going to land in. Keying texts
//! by path instead would make a rename a delete and an insert, and would lose
//! that keystroke into a text no key reaches.
//!
//! Assets are keyed by path, because their bytes are not here: an asset is
//! kept in the store under its digest, and what the document holds is the
//! name somebody gave it.

use std::borrow::Cow;

use loro::{ExportMode, LoroDoc, VersionVector};

use super::shape::new_doc;

/// Applies one update. A malformed update is refused rather than panicking:
/// it arrives from a socket, and a socket is not to be trusted with the
/// process.
pub fn apply_update(doc: &LoroDoc, update: &[u8]) -> Result<(), String> {
    apply_decoded_update(doc, decode_update(update)?)
}

/// Decodes an update. Loro's `import` returns `LoroResult` instead of panicking
/// on malformed input, so this is straightforward error handling rather than
/// unwinding a panic. It has touched no document yet, so there is nothing
/// half-done to be left behind if it fails.
pub fn decode_update(update: &[u8]) -> Result<Vec<u8>, String> {
    // Loro's import expects &[u8]. We validate here by attempting a minimal
    // import on a fresh document. The update bytes are then returned for use
    // by the caller.
    let test_doc = new_doc();
    test_doc
        .import(update)
        .map_err(|err| format!("not a valid update: {}", err))?;
    Ok(update.to_vec())
}

/// Applies a decoded update. Keeping this separate from [`apply_update`]
/// lets a socket validate and apply one parsed update on the ordinary path.
pub fn apply_decoded_update(doc: &LoroDoc, update: Vec<u8>) -> Result<(), String> {
    doc.import(&update)
        .map_err(|err| format!("failed to apply update: {}", err))?;
    Ok(())
}

/// Everything the document holds, as one update: what a recovery base stores
/// and what a cold join is answered with. This exports the full operation
/// history from an empty version vector, which is the smallest full-history
/// representation Loro offers.
pub fn encode_state(doc: &LoroDoc) -> Vec<u8> {
    doc.export(ExportMode::Updates {
        from: Cow::Owned(Default::default()),
    })
    .unwrap_or_default()
}

/// Only what a peer holding `vector` is missing.
pub fn encode_diff(doc: &LoroDoc, vector: &[u8]) -> Result<Vec<u8>, String> {
    let vv =
        VersionVector::decode(vector).map_err(|err| format!("invalid version vector: {}", err))?;
    doc.export(ExportMode::Updates {
        from: Cow::Owned(vv),
    })
    .map_err(|err| format!("export failed: {}", err))
}

/// What this document already has, for the other side to answer.
pub fn encode_vector(doc: &LoroDoc) -> Vec<u8> {
    doc.oplog_vv().encode()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::session::{
        apply_edits_at, assets_of, paths_of, put_asset, put_text_with_id, rename_path, text_of,
        Edit,
    };

    #[test]
    fn malformed_updates_leave_the_live_document_unchanged() {
        let doc = new_doc();
        put_text_with_id(&doc, "id", "main.tex", "original");
        let before = encode_vector(&doc);
        let invalid = b"too short";
        assert!(decode_update(invalid)
            .unwrap_err()
            .starts_with("not a valid update:"));
        assert!(apply_update(&doc, invalid).is_err());
        assert!(apply_decoded_update(&doc, invalid.to_vec())
            .unwrap_err()
            .starts_with("failed to apply update:"));
        assert_eq!(encode_vector(&doc), before);
        assert_eq!(text_of(&doc, "main.tex").as_deref(), Some("original"));
    }

    #[test]
    fn malformed_version_vector_is_rejected() {
        assert!(encode_diff(&new_doc(), &[0xff; 16])
            .unwrap_err()
            .starts_with("invalid version vector:"));
    }

    #[test]
    fn diff_exports_only_operations_after_the_requested_vector() {
        let doc = new_doc();
        assert!(put_text_with_id(&doc, "stable", "draft.tex", "baseline"));
        let baseline = encode_vector(&doc);
        let empty = encode_diff(&doc, &baseline).unwrap();
        assert_eq!(
            LoroDoc::decode_import_blob_meta(&empty, true)
                .unwrap()
                .change_num,
            0
        );

        assert!(rename_path(&doc, "draft.tex", "main.tex"));
        let diff = encode_diff(&doc, &baseline).unwrap();
        let metadata = LoroDoc::decode_import_blob_meta(&diff, true).unwrap();
        assert_eq!(
            metadata.partial_start_vv,
            VersionVector::decode(&baseline).unwrap()
        );
        assert_eq!(metadata.partial_end_vv, doc.oplog_vv());
    }

    #[test]
    fn incremental_updates_merge_a_rename_and_a_concurrent_edit() {
        let left = new_doc();
        let right = new_doc();
        assert!(put_text_with_id(&left, "stable", "draft.tex", "😀 cat"));
        put_asset(&left, "fig.png", "digest");
        let state = encode_state(&left);
        let decoded = decode_update(&state).unwrap();
        assert_eq!(decoded, state);
        apply_decoded_update(&right, decoded).unwrap();
        assert_eq!(
            assets_of(&right),
            std::collections::BTreeMap::from([("fig.png".into(), "digest".into())])
        );
        assert_eq!(left.oplog_vv(), right.oplog_vv());

        assert!(rename_path(&left, "draft.tex", "main.tex"));
        assert!(apply_edits_at(
            &right,
            "draft.tex",
            &[Edit {
                at: 3,
                delete: 3,
                insert: "dog".into(),
            }]
        ));

        let rename = encode_diff(&left, &encode_vector(&right)).unwrap();
        let edit = encode_diff(&right, &encode_vector(&left)).unwrap();
        apply_update(&right, &rename).unwrap();
        apply_update(&left, &edit).unwrap();
        apply_update(&left, &edit).unwrap();

        for doc in [&left, &right] {
            assert_eq!(text_of(doc, "draft.tex"), None);
            assert_eq!(text_of(doc, "main.tex").as_deref(), Some("😀 dog"));
            assert_eq!(
                paths_of(doc),
                std::collections::HashMap::from([("stable".into(), "main.tex".into())])
            );
        }
        assert_eq!(left.oplog_vv(), right.oplog_vv());
    }
}
