//! Generate valid transactions, checking the live document, rejoining peer,
//! and historical forks against a plain-text model.
#![no_main]

use std::collections::BTreeMap;

use libfuzzer_sys::fuzz_target;
use librepaper_document::document::session::{self, Edit};
use loro::{Frontiers, LoroDoc};

const PATHS: [&str; 3] = ["main.typ", "chapters/draft.typ", "chapters/final.typ"];
const TOKEN: [&str; 8] = ["", "a", "😀", "界", "e\u{301}", "\n", "👩‍💻", "𝄞"];

#[derive(Clone, Debug)]
struct File {
    id: String,
    body: String,
}

type Model = BTreeMap<&'static str, File>;

fn assert_model(doc: &LoroDoc, model: &Model) {
    let texts: BTreeMap<_, _> = model
        .iter()
        .map(|(&path, file)| (path.to_owned(), file.body.clone()))
        .collect();
    let ids: BTreeMap<_, _> = model
        .iter()
        .map(|(&path, file)| (path.to_owned(), file.id.clone()))
        .collect();
    assert_eq!(session::texts_of(doc), texts);
    assert_eq!(session::text_ids_of(doc), ids);
    assert_eq!(session::paths_of(doc).len(), ids.len());
    assert_eq!(doc.get_map(session::FILES).len(), model.len());
}

fn apply_batch(doc: &LoroDoc, path: &str, body: &str, args: &[u8]) -> String {
    // Generate sorted, non-overlapping ranges using scalar indexes. Convert
    // only the outgoing edit offsets to UTF-16. Build the expected result
    // left to right from untouched spans of the original text.
    let chars: Vec<char> = body.chars().collect();
    let mut expected = String::new();
    let mut edits = Vec::new();
    let mut cursor = 0;
    for part in args.chunks_exact(3) {
        let start = cursor + usize::from(part[0]) % (chars.len() - cursor + 1);
        let end = start + usize::from(part[1]) % (chars.len() - start + 1);
        let insert = TOKEN[usize::from(part[2]) % TOKEN.len()];
        expected.extend(chars[cursor..start].iter().copied());
        expected.push_str(insert);
        edits.push(Edit {
            at: chars[..start].iter().map(|c| c.len_utf16()).sum(),
            delete: chars[start..end].iter().map(|c| c.len_utf16()).sum(),
            insert: insert.to_owned(),
        });
        cursor = end;
    }
    expected.extend(chars[cursor..].iter().copied());
    assert!(session::apply_edits_at(doc, path, &edits), "{edits:?}");
    expected
}

fuzz_target!(|data: &[u8]| {
    let live = session::new_doc();
    live.set_peer_id(1).unwrap();
    let peer = session::new_doc();
    let mut model = Model::new();
    let initial = "a😀e\u{301}界\n";
    assert!(session::put_text_with_id(
        &live, "initial", PATHS[0], initial
    ));
    model.insert(
        PATHS[0],
        File {
            id: "initial".into(),
            body: initial.into(),
        },
    );
    live.commit();
    session::apply_update(&peer, &session::encode_state(&live)).unwrap();
    assert_model(&peer, &model);
    let mut history = vec![(live.oplog_frontiers().encode(), model.clone())];

    // Eight bytes per action. Every complete chunk drives a transaction.
    for (step, action) in data.chunks_exact(8).take(16).enumerate() {
        let path_index = usize::from(action[1]) % PATHS.len();
        let path = PATHS[path_index];
        let fresh_body: String = action[2..]
            .iter()
            .map(|&value| TOKEN[usize::from(value) % TOKEN.len()])
            .collect();
        match (action[0] % 4, model.contains_key(path)) {
            (0, true) => {
                let file = model.get_mut(path).unwrap();
                file.body = apply_batch(&live, path, &file.body, &action[2..]);
            }
            (1, true) => {
                let dest = PATHS[(path_index + 1 + usize::from(action[2] % 2)) % PATHS.len()];
                if !model.contains_key(dest) {
                    assert!(session::rename_path(&live, path, dest));
                    let file = model.remove(path).unwrap();
                    model.insert(dest, file);
                }
            }
            (2, true) => {
                assert!(session::remove_path(&live, path));
                model.remove(path);
            }
            (_, true) => {
                session::replace_text(&live, &fresh_body, path);
                model.get_mut(path).unwrap().body = fresh_body;
            }
            (_, false) => {
                let id = format!("file-{step}");
                assert!(session::put_text_with_id(&live, &id, path, &fresh_body));
                model.insert(
                    path,
                    File {
                        id,
                        body: fresh_body,
                    },
                );
            }
        }
        live.commit();
        assert_model(&live, &model);

        let update = session::encode_diff(&live, &session::encode_vector(&peer)).unwrap();
        // A resumed client can receive the same batch twice.
        session::apply_update(&peer, &update).unwrap();
        session::apply_update(&peer, &update).unwrap();
        assert_eq!(live.oplog_vv(), peer.oplog_vv());
        assert_model(&peer, &model);
        history.push((live.oplog_frontiers().encode(), model.clone()));
    }

    let joined = session::new_doc();
    session::apply_update(&joined, &session::encode_state(&live)).unwrap();
    assert_eq!(joined.oplog_vv(), live.oplog_vv());
    assert_model(&joined, &model);
    for (index, (encoded, expected)) in history.into_iter().enumerate() {
        let frontier = Frontiers::decode(&encoded).unwrap();
        for replayed in [&peer, &joined] {
            let past = replayed
                .fork_at(&frontier)
                .unwrap_or_else(|err| panic!("cannot replay revision {index}: {err:?}"));
            assert_model(&past, &expected);
        }
    }
});
