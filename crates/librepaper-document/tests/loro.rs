//! Run with `cargo test -p librepaper-document --test loro -- --ignored`
//! after installing the web dependencies.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use librepaper_document::document::anchors::{create_anchor, resolve_anchors, status_of, Status};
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
    let result = run_javascript(&histories, None);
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

fn run_javascript(input: &impl Serialize, mode: Option<&str>) -> std::process::Output {
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/tests/helpers/loro-history.mjs");
    let mut child = Command::new("node")
        .arg(fixture)
        .args(mode)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("start the JavaScript Loro fixture");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&serde_json::to_vec(input).unwrap())
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(
        result.status.success(),
        "JavaScript fixture exited with {}",
        result.status
    );
    result
}

fn observe(doc: &LoroDoc) -> serde_json::Value {
    let anchors =
        FILES.map(|(id, _, _)| {
            let mut anchors = resolve_anchors(doc, id);
            anchors.sort_by(|a, b| a.id.cmp(&b.id));
            anchors.into_iter().map(|anchor| {
            let status = match status_of(doc, &anchor) {
                Status::Exact => "exact",
                Status::Modified => "modified",
                Status::PendingDeletion => "pending_deletion",
                Status::Deleted => "deleted",
                Status::Unresolved => "unresolved",
            };
            serde_json::json!({
                "id": anchor.id, "file": anchor.file,
                "from": anchor.from, "to": anchor.to, "exact": anchor.exact,
                "prefix": anchor.prefix, "suffix": anchor.suffix,
                "fragment": anchor.fragment, "offset": anchor.offset, "length": anchor.length,
                "detached": anchor.detached, "collapsed": anchor.collapsed,
                "unresolved": anchor.unresolved, "status": status,
            })
        }).collect::<Vec<_>>()
        });
    serde_json::json!({ "files": files(doc), "anchors": anchors })
}

fn concurrent_history(seed: u32) -> serde_json::Value {
    let doc = new_doc();
    doc.set_peer_id(1).unwrap();
    for (id, path, text) in FILES {
        assert!(put_text_with_id(&doc, id, path, text));
    }
    doc.commit();
    for (id, _, text) in FILES {
        assert!(create_anchor(
            &doc,
            id,
            &format!("initial-{id}"),
            0,
            text.encode_utf16().count(),
            text,
            "",
            "",
        ));
    }
    doc.commit();
    for (id, _, _) in FILES {
        let anchors = resolve_anchors(&doc, id);
        assert_eq!(anchors.len(), 1, "initial anchor for {id}");
        assert_eq!(status_of(&doc, &anchors[0]), Status::Exact);
    }
    let initial = observe(&doc);
    let mut random = seed;
    let mut pick = |limit: usize| {
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (random >> 16) as usize % limit
    };
    let mut rounds = Vec::new();
    let mut cuts = vec![doc.oplog_frontiers()];
    for step in 0..24 {
        let before = doc.oplog_frontiers();
        let version = doc.oplog_vv();
        let (id, path, _) = FILES[pick(FILES.len())];
        let texts = texts_of(&doc);
        let body = &texts[path];
        let boundaries: Vec<_> = body
            .char_indices()
            .map(|(i, _)| i)
            .chain(std::iter::once(body.len()))
            .collect();
        let start = pick(boundaries.len());
        let mut edits = Vec::new();
        let mut updates = Vec::new();
        for peer in [2, 3] {
            // Both peers target the same position from the same cut.
            let branch = doc.fork_at(&before).unwrap();
            branch.set_peer_id(peer).unwrap();
            let end = start + pick((boundaries.len() - start).min(4));
            let from = boundaries[start];
            let to = boundaries[end];
            let at = body[..from].encode_utf16().count();
            let delete = body[from..to].encode_utf16().count();
            let insert = ["", "🌌", "β", "e\u{301}", "\n字"][pick(5)];
            let insert = if delete == 0 && insert.is_empty() {
                "😀"
            } else {
                insert
            };
            if delete > 0 {
                assert!(
                    create_anchor(
                        &branch,
                        id,
                        &format!("{step}-{peer}"),
                        at,
                        at + delete,
                        &body[from..to],
                        &body[..from],
                        &body[to..],
                    ),
                    "anchor for seed {seed} step {step} peer {peer}"
                );
                branch.commit();
            }
            assert!(
                apply_edits_at(
                    &branch,
                    path,
                    &[Edit {
                        at,
                        delete,
                        insert: insert.into()
                    }]
                ),
                "edit for seed {seed} step {step} peer {peer}"
            );
            branch.commit();
            cuts.push(branch.oplog_frontiers());
            updates.push(branch.export(ExportMode::updates(&version)).unwrap());
            edits.push(
                serde_json::json!({ "peer": peer, "at": at, "delete": delete, "insert": insert }),
            );
        }
        for update in updates {
            apply_update(&doc, &update).unwrap();
        }
        cuts.push(doc.oplog_frontiers());
        let cut = pick(cuts.len());
        let historical = doc.fork_at(&cuts[cut]).unwrap_or_else(|error| {
            panic!("historical fork for seed {seed} step {step} cut {cut}: {error}")
        });
        rounds.push(serde_json::json!({
            "id": id, "edits": edits, "cut": cut,
            "expected": observe(&doc), "historical": observe(&historical),
        }));
    }
    serde_json::json!({
        "seed": seed, "initial": initial, "rounds": rounds,
        "snapshot": doc.export(ExportMode::Snapshot).unwrap(),
    })
}

#[test]
#[ignore = "requires Node and the installed web dependencies"]
fn concurrent_loro_edits_and_historical_anchors_match() {
    let seeds = std::env::var("LIBREPAPER_LORO_SEED").map_or_else(
        |_| vec![1, 42, 0x5eed, 0xdecafbad],
        |seed| {
            vec![seed
                .parse()
                .expect("LIBREPAPER_LORO_SEED must be a decimal u32")]
        },
    );
    let histories: Vec<_> = seeds.into_iter().map(concurrent_history).collect();
    run_javascript(&histories, Some("--concurrent"));
}
