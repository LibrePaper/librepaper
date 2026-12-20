use loro::{Container, ExportMode, LoroDoc, LoroText, ValueOrContainer};

fn text_by_id(doc: &LoroDoc, id: &str) -> Option<LoroText> {
    match doc.get_map("files").get(id)? {
        ValueOrContainer::Container(Container::Text(text)) => Some(text),
        _ => None,
    }
}

fn next_random(state: &mut u64) -> u64 {
    *state ^= *state << 13;
    *state ^= *state >> 7;
    *state ^= *state << 17;
    *state
}

/// Runs a bounded, deterministic three-editor campaign on forks of `doc`.
pub fn exercise(doc: &LoroDoc, seed: u64) -> Result<(usize, String), &'static str> {
    let clients = [doc.fork(), doc.fork(), doc.fork()];
    let files = clients[0].get_map("files");
    let mut ids: Vec<_> = files
        .keys()
        .map(|key| key.to_string())
        .filter(|id| text_by_id(&clients[0], id).is_some())
        .collect();
    if ids.is_empty() {
        return Ok((0, String::new()));
    };
    ids.sort_unstable();
    let id = ids.swap_remove((seed % ids.len() as u64) as usize);
    let existing_peers = doc.oplog_vv();
    let mut available_peers = (0..u64::MAX).filter(|peer| !existing_peers.contains_key(peer));
    for client in &clients {
        let peer = available_peers.next().ok_or("no available peer ID")?;
        client.set_peer_id(peer).map_err(|_| "set peer ID failed")?;
    }

    let initial = text_by_id(&clients[0], &id)
        .ok_or("text disappeared")?
        .to_string();
    let mut marker_prefix = String::from("⟦migration:");
    while initial.contains(&marker_prefix) {
        marker_prefix.push(':');
    }
    let markers = [0, 1, 2].map(|client| format!("{marker_prefix}{client}⟧"));
    let mut rng = if seed == 0 { 1 } else { seed };
    let mut updates = Vec::with_capacity(6);
    let mut edits = 0;

    for (client, marker) in clients.iter().zip(&markers) {
        let text = text_by_id(client, &id).ok_or("text disappeared")?;
        let mut oracle: Vec<char> = initial.chars().collect();
        let mut since = client.oplog_vv();
        for batch in 0..2 {
            for edit in 0..6 {
                let random = next_random(&mut rng);
                let (start, end, replacement) = if batch == 1 && edit == 5 {
                    (oracle.len(), oracle.len(), marker.as_str())
                } else {
                    // Every client edits the same initial range before diverging.
                    let (start, end) = if batch == 0 && edit == 0 {
                        (0, oracle.len().min(1))
                    } else {
                        let start = (random % (oracle.len() as u64 + 1)) as usize;
                        let count = ((random >> 19) % 3) as usize;
                        (start, (start + count).min(oracle.len()))
                    };
                    let replacement = ["λ", "🙂", "e\u{301}", "漢"][((random >> 31) % 4) as usize];
                    (start, end, replacement)
                };

                if start != end {
                    text.delete(start, end - start)
                        .map_err(|_| "delete failed")?;
                }
                text.insert(start, replacement)
                    .map_err(|_| "insert failed")?;
                oracle.splice(start..end, replacement.chars());
                if !text.to_string().chars().eq(oracle.iter().copied()) {
                    return Err("local text differs from oracle");
                }
                edits += 1;
            }
            client.commit();
            updates.push(
                client
                    .export(ExportMode::updates(&since))
                    .map_err(|_| "incremental export failed")?,
            );
            since = client.oplog_vv();
        }
    }

    // Each recipient gets its peers' second batches before their prerequisites.
    for (recipient, client) in clients.iter().enumerate() {
        for (peer, batch) in [(2, 1), (1, 1), (2, 1), (2, 0), (1, 0), (1, 1), (1, 0)] {
            let source = (recipient + peer) % clients.len();
            client
                .import(&updates[source * 2 + batch])
                .map_err(|_| "incremental import failed")?;
        }
    }

    let expected = text_by_id(&clients[0], &id)
        .ok_or("text disappeared")?
        .to_string();
    let oplog = clients[0].oplog_vv();
    let state = clients[0].state_vv();
    if state != oplog {
        return Err("incremental updates are pending");
    }
    for client in &clients {
        if text_by_id(client, &id)
            .ok_or("text disappeared")?
            .to_string()
            != expected
            || client.oplog_vv() != oplog
            || client.state_vv() != state
        {
            return Err("editors did not converge");
        }
    }
    if markers
        .iter()
        .any(|marker| expected.matches(marker.as_str()).count() != 1)
    {
        return Err("editor marker missing or duplicated");
    }

    let snapshot = clients[0]
        .export(ExportMode::Snapshot)
        .map_err(|_| "snapshot export failed")?;
    let reload = LoroDoc::new();
    reload
        .import(&snapshot)
        .map_err(|_| "snapshot import failed")?;
    if text_by_id(&reload, &id)
        .ok_or("text disappeared")?
        .to_string()
        != expected
        || reload.oplog_vv() != oplog
        || reload.state_vv() != state
    {
        return Err("reloaded editor differs");
    }
    Ok((edits, expected))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_text_documents_run_campaign() {
        for (seed, initial) in [(0, ""), (17, "Aλ🙂 ⟦migration:0⟧")] {
            let doc = LoroDoc::new();
            doc.set_peer_id(0).unwrap();
            let files = doc.get_map("files");
            let text = files
                .insert_container("synthetic", LoroText::new())
                .unwrap();
            text.insert(0, initial).unwrap();
            doc.commit();
            let baseline = doc.oplog_vv();
            let outcome = exercise(&doc, seed).unwrap();
            assert_eq!(outcome.0, 36);
            assert_eq!(exercise(&doc, seed), Ok(outcome));
            assert_eq!(text.to_string(), initial);
            assert_eq!(doc.oplog_vv(), baseline);
        }
    }

    #[test]
    fn document_without_text_has_no_edits() {
        assert_eq!(exercise(&LoroDoc::new(), 17), Ok((0, String::new())));
    }
}
