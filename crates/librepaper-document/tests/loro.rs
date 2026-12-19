//! Run with `cargo test -p librepaper-document --test loro -- --ignored`
//! after installing the web dependencies.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use librepaper_document::document::session::{
    apply_edits_at, apply_update, encode_diff, encode_vector, new_doc, put_text_with_id,
    rename_path, text_ids_of, texts_of, Edit,
};
use loro::{ExportMode, LoroDoc};
use serde::{Deserialize, Serialize};

const FILES: [(&str, &str, &str); 2] = [
    ("000000000001", "draft.tex", "😀 café\n日本語"),
    ("000000000002", "notes.tex", "🦊 e\u{301}\nनमस्ते"),
];

#[derive(Clone, Debug, PartialEq, Serialize)]
struct File {
    path: String,
    text: String,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Operation {
    Create {
        id: String,
        path: String,
        text: String,
    },
    Rename {
        id: String,
        path: String,
    },
    Edit {
        id: String,
        at: usize,
        delete: usize,
        insert: String,
    },
}

#[derive(Serialize)]
struct Step {
    operation: Operation,
    update: Vec<u8>,
    expected: BTreeMap<String, File>,
}

#[derive(Serialize)]
struct History {
    seed: u32,
    steps: Vec<Step>,
    snapshot: Vec<u8>,
}

#[derive(Deserialize)]
struct JavaScriptHistory {
    seed: u32,
    updates: Vec<Vec<u8>>,
    snapshot: Vec<u8>,
}

fn files(doc: &LoroDoc) -> BTreeMap<String, File> {
    let texts = texts_of(doc);
    let ids = text_ids_of(doc);
    assert_eq!(doc.get_map("files").len(), ids.len());
    assert_eq!(doc.get_map("paths").len(), ids.len());
    ids.into_iter()
        .map(|(path, id)| {
            let text = texts[&path].clone();
            (id, File { path, text })
        })
        .collect()
}

fn push_step(
    doc: &LoroDoc,
    steps: &mut Vec<Step>,
    expected: &mut BTreeMap<String, File>,
    operation: Operation,
) {
    let prior = encode_vector(doc);
    match &operation {
        Operation::Create { id, path, text } => {
            assert!(put_text_with_id(doc, id, path, text));
            expected.insert(
                id.clone(),
                File {
                    path: path.clone(),
                    text: text.clone(),
                },
            );
        }
        Operation::Rename { id, path } => {
            let file = expected.get_mut(id).unwrap();
            assert!(rename_path(doc, &file.path, path));
            file.path.clone_from(path);
        }
        Operation::Edit {
            id,
            at,
            delete,
            insert,
        } => {
            let file = expected.get(id).unwrap();
            assert!(apply_edits_at(
                doc,
                &file.path,
                &[Edit {
                    at: *at,
                    delete: *delete,
                    insert: insert.clone(),
                }],
            ));
        }
    }
    assert_eq!(files(doc), *expected, "Rust operation {}", steps.len());
    steps.push(Step {
        operation,
        update: encode_diff(doc, &prior).unwrap(),
        expected: expected.clone(),
    });
}

fn history(seed: u32) -> History {
    let doc = new_doc();
    let mut steps = Vec::new();
    let mut expected = BTreeMap::new();
    let mut random = seed;
    let mut next = |limit: usize| {
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (random >> 16) as usize % limit
    };
    for (id, path, text) in FILES {
        push_step(
            &doc,
            &mut steps,
            &mut expected,
            Operation::Create {
                id: id.into(),
                path: path.into(),
                text: text.into(),
            },
        );
    }

    let inserts = ["", "🌌", "β", "e\u{301}", "\n字", "🧑‍💻", "a"];
    for index in 0..32 {
        let (id, _, _) = FILES[next(FILES.len())];
        if index % 5 == 0 {
            push_step(
                &doc,
                &mut steps,
                &mut expected,
                Operation::Rename {
                    id: id.into(),
                    path: format!("chapters/{index}-é.tex"),
                },
            );
        }

        // The oracle edits a plain string at byte boundaries. Compute UTF-16
        // offsets separately for the two native CRDT APIs under test.
        let file = expected.get_mut(id).unwrap();
        let boundaries: Vec<_> = file
            .text
            .char_indices()
            .map(|(i, _)| i)
            .chain(std::iter::once(file.text.len()))
            .collect();
        let start = next(boundaries.len());
        let limit = (boundaries.len() - start).min(4);
        let end = start + next(limit);
        let from = boundaries[start];
        let to = boundaries[end];
        let mut insert = inserts[next(inserts.len())];
        if from == to && insert.is_empty() {
            insert = "😀";
        }
        let at = file.text[..from].encode_utf16().count();
        let delete = file.text[from..to].encode_utf16().count();
        file.text.replace_range(from..to, insert);
        push_step(
            &doc,
            &mut steps,
            &mut expected,
            Operation::Edit {
                id: id.into(),
                at,
                delete,
                insert: insert.into(),
            },
        );
    }

    History {
        seed,
        steps,
        snapshot: doc.export(ExportMode::Snapshot).unwrap(),
    }
}

#[test]
#[ignore = "requires Node and the installed web dependencies"]
fn seeded_rust_and_javascript_loro_histories_round_trip() {
    let histories: Vec<_> = [1, 42, 0x5eed, 0xdecafbad]
        .into_iter()
        .map(history)
        .collect();
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/tests/helpers/loro-history.mjs");
    let mut child = Command::new("node")
        .arg(fixture)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("start the JavaScript Loro fixture");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(&histories).unwrap())
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(
        result.status.success(),
        "JavaScript fixture exited with {}",
        result.status
    );
    let outputs: Vec<JavaScriptHistory> = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(outputs.len(), histories.len());

    for (input, output) in histories.iter().zip(outputs) {
        assert_eq!(input.seed, output.seed);
        assert_eq!(
            input.steps.len(),
            output.updates.len(),
            "seed {}",
            input.seed
        );
        let replay = new_doc();
        for (index, (step, update)) in input.steps.iter().zip(output.updates).enumerate() {
            apply_update(&replay, &update).unwrap();
            assert_eq!(
                files(&replay),
                step.expected,
                "JS update for seed {} step {index}",
                input.seed
            );
        }

        let snapshot = new_doc();
        apply_update(&snapshot, &output.snapshot).unwrap();
        assert_eq!(
            files(&snapshot),
            input.steps.last().unwrap().expected,
            "JS snapshot for seed {}",
            input.seed
        );
        assert_eq!(
            snapshot.oplog_vv(),
            replay.oplog_vv(),
            "JS version for seed {}",
            input.seed
        );
    }
}
