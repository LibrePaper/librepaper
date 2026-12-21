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

fn split_punctuation(
    event: &citations::Emission,
    main: &str,
    source: &str,
    starts: &[usize],
    page_html: &str,
) -> Option<Vec<Value>> {
    if event.origin != "literal" || event.text.is_empty() {
        return None;
    }
    let pos = event.pos;
    if pos.start.line == 0 || pos.start.line != pos.end.line || pos.start.column == 0 {
        return None;
    }
    let base = *starts.get(pos.start.line - 1)?;
    let lo = base.checked_add(pos.start.column - 1)?;
    let hi = base.checked_add(pos.end.column)?;
    let raw = source.get(lo..hi)?.strip_suffix('\r').unwrap_or(source.get(lo..hi)?);
    let pieces = crate::align_punctuation(raw, &event.text)?;
    let rendered = page_html.get(event.html[0]..event.html[1])?;
    let mut output = Vec::with_capacity(pieces.len());
    let mut html_at = event.html[0];
    let mut reconstructed_html = String::new();
    for piece in pieces {
        let text = &event.text[piece.text];
        let mut html_piece = String::new();
        comrak::html::escape(&mut html_piece, text).ok()?;
        reconstructed_html.push_str(&html_piece);
        let html_end = html_at + html_piece.len();
        output.push(json!({
            "html": [html_at, html_end], "text": text, "file": main,
            "range": [lo + piece.raw.start, lo + piece.raw.end],
            "origin": if piece.transformed { "transformed" } else { "literal" }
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
            if let Some(parts) = split_punctuation(&event, main, source, &starts, &html) {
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
