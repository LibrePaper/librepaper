// JSON-lines probe for wasm-bibliography with citation rendering enabled.
use serde_json::{json, Value};
use std::{cell::RefCell, collections::BTreeMap, io::BufRead, time::Instant};
use wasm_bibliography::{bib, citations, diagnostic::RenderedDocument, markdown};

thread_local! {
    static LIBRARY: RefCell<Option<(u64, citations::PreparedLibrary)>> = const { RefCell::new(None) };
}

fn emission(event: citations::Emission, main: &str, source: &str, starts: &[usize]) -> Value {
    let mut row = json!({"html":event.html,"text":event.text,"origin":event.origin});
    let pos = event.pos;
    if pos.start.line == 0 || pos.start.line != pos.end.line || pos.start.column == 0 {
        return row;
    }
    let Some(&base) = starts.get(pos.start.line - 1) else {
        return row;
    };
    // Comrak reports one-based byte columns with an inclusive end.
    let (lo, hi) = (base + pos.start.column - 1, base + pos.end.column);
    if let Some(raw) = source.get(lo..hi).filter(|raw| !raw.contains('\n')) {
        row["file"] = json!(main);
        if event.origin == "inline-code" {
            if raw.strip_prefix('`').and_then(|s| s.strip_suffix('`')) == Some(event.text.as_str()) {
                row["range"] = json!([lo + 1, hi - 1]);
            }
        } else {
            row["range"] = json!([lo, hi]);
            row["origin"] = json!(if raw == event.text { "literal" } else { "transformed" });
        }
    }
    row
}

fn split_escaped_punctuation(
    event: &citations::Emission,
    main: &str,
    source: &str,
    starts: &[usize],
    page_html: &str,
) -> Option<Vec<Value>> {
    let pos = event.pos;
    if pos.start.line == 0
        || pos.start.line != pos.end.line
        || pos.start.column == 0
        || pos.end.column < pos.start.column
    {
        return None;
    }
    let base = *starts.get(pos.start.line - 1)?;
    let lo = base.checked_add(pos.start.column - 1)?;
    let hi = base.checked_add(pos.end.column)?;
    let raw = source.get(lo..hi)?;
    if event.origin != "literal" || raw == event.text || !raw.contains('\\') || raw.contains('\n') {
        return None;
    }
    let rendered = page_html.get(event.html[0]..event.html[1])?;

    let bytes = raw.as_bytes();
    let mut decoded = String::with_capacity(raw.len());
    let mut pieces = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_punctuation() {
            let from = i;
            i += 1;
            let end = i + 1;
            decoded.push_str(&raw[i..end]);
            pieces.push((from, end, &raw[i..end], true));
            i = end;
        } else {
            let from = i;
            while i < bytes.len()
                && !(bytes[i] == b'\\'
                    && i + 1 < bytes.len()
                    && bytes[i + 1].is_ascii_punctuation())
            {
                i += 1;
            }
            let text = raw.get(from..i)?;
            // A missing bibliography entry can leave an actual citation
            // unchanged in the output. Never recover that key as prose.
            if text.contains('@') {
                return None;
            }
            decoded.push_str(text);
            pieces.push((from, i, text, false));
        }
    }
    if decoded != event.text {
        return None;
    }

    let mut output = Vec::with_capacity(pieces.len());
    let mut html_at = event.html[0];
    let mut reconstructed_html = String::new();
    for (from, to, text, escaped) in pieces {
        comrak::html::escape(&mut reconstructed_html, text).ok()?;
        let html_end = event.html[0] + reconstructed_html.len();
        output.push(json!({
            "html": [html_at, html_end],
            "text": text,
            "file": main,
            "range": [lo + from, lo + to],
            "origin": if escaped { "transformed" } else { "literal" }
        }));
        html_at = html_end;
    }
    (html_at == event.html[1] && reconstructed_html == rendered).then_some(output)
}

fn run(request: &Value) -> Result<Value, &'static str> {
    let main = request["main"].as_str().ok_or("missing main")?;
    let texts = request["texts"].as_object().ok_or("missing texts")?;
    let get = |path: &str| texts.get(path)?.as_str();
    let source = get(main).ok_or("missing main source")?;
    let start = (!cfg!(target_arch = "wasm32")).then(Instant::now);
    let title = request["title"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| markdown::title_of(source));
    let text_map: BTreeMap<String, String> = texts
        .iter()
        .filter_map(|(path, text)| text.as_str().map(|text| (path.clone(), text.to_owned())))
        .collect();
    let key = bib::cache_key(main, "markdown", source, &text_map);
    let (compiled, events) = LIBRARY.with(|slot| {
        let mut cache = slot.borrow_mut();
        if cache.as_ref().is_none_or(|(previous, _)| *previous != key) {
            let library = bib::library(main, "markdown", source, &text_map);
            *cache = Some((key, citations::prepare(&library)));
        }
        let prepared = &cache.as_ref().unwrap().1;
        if request["capture"] == false {
            (
                citations::compile_prepared(main, source, &title, prepared, &markdown::no_assets),
                Vec::new(),
            )
        } else {
            citations::observe_prepared(main, source, &title, prepared, &markdown::no_assets)
        }
    });
    let Some(RenderedDocument::Html(html)) = compiled.output else {
        return Err("no page");
    };
    let mut emissions = Vec::new();
    if !events.is_empty() {
        let starts: Vec<_> = std::iter::once(0)
            .chain(source.match_indices('\n').map(|(i, _)| i + 1))
            .collect();
        for event in events {
            if let Some(parts) = split_escaped_punctuation(&event, main, source, &starts, &html) {
                emissions.extend(parts);
            } else {
                emissions.push(emission(event, main, source, &starts));
            }
        }
    }
    let ms = start.map_or(0., |t| t.elapsed().as_secs_f64() * 1000.);
    Ok(json!({"html":html,"emissions":emissions,"ms":ms}))
}

fn main() {
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let result = std::panic::catch_unwind(|| {
            let request = serde_json::from_str(&line).map_err(|_| "invalid JSON")?;
            run(&request)
        })
        .unwrap_or(Err("renderer panicked"));
        println!("{}", result.unwrap_or_else(|error| json!({"error":error})));
    }
}
