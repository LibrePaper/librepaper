//! Standalone generator for `deleted-text.loro`. Build with `loro = "=1.16.0"`.
//! See README.md in this directory for the command.

use loro::{ExportMode, LoroDoc, LoroText};

fn main() {
    let output = std::env::args_os().nth(1).expect("snapshot output path");
    let doc = LoroDoc::new();
    doc.set_peer_id(60).unwrap();
    let files = doc.get_map("files");
    let paths = doc.get_map("paths");

    let a = files
        .insert_container("00000000000a", LoroText::new())
        .unwrap();
    paths.insert("00000000000a", "chapters/a.md").unwrap();
    a.insert(0, "alpha").unwrap();
    let b = files
        .insert_container("00000000000b", LoroText::new())
        .unwrap();
    paths.insert("00000000000b", "chapters/b.md").unwrap();
    b.insert(0, "beta").unwrap();
    doc.set_next_commit_message("save");
    doc.commit();

    a.delete(0, 1).unwrap();
    a.insert(4, " plus").unwrap();
    doc.set_next_commit_message("edit A");
    doc.commit();

    paths.delete("00000000000a").unwrap();
    files.delete("00000000000a").unwrap();
    doc.set_next_commit_message("delete A");
    doc.commit();

    let head = doc.oplog_frontiers();
    // Loro 1.16.0's full SnapshotAt writes only live container state.
    let snapshot = doc.export(ExportMode::snapshot_at(&head)).unwrap();
    std::fs::write(output, snapshot).unwrap();
}
