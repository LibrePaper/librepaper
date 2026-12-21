// Native JSON-lines probe for wasm-markdown. All offsets are UTF-8 bytes.
use serde_json::{json, Value};
use std::{collections::HashMap, io::BufRead, time::Instant};
use wasm_markdown::{diagnostic::RenderedDocument, markdown, quarto};

#[derive(Clone, Copy)]
struct Line<'a> {
    file: &'a str,
    start: usize,
    body: &'a str,
}

fn lines<'a>(file: &'a str, source: &'a str) -> Vec<Line<'a>> {
    let mut offset = 0;
    source
        .split('\n')
        .map(|s| {
            let start = offset;
            offset += s.len() + 1;
            Line {
                file,
                start,
                body: s.strip_suffix('\r').unwrap_or(s),
            }
        })
        .collect()
}

// Comrak coalesces adjacent text (including smart punctuation, escapes
// and entities). Keep only unchanged words anchored at a compiler boundary.
// Stop at punctuation on either side, even when it happens to match, e.g.
// the leading "&" of "&amp;" or a backslash-escaped suffix character.
fn edge(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> usize {
    a.zip(b)
        .take_while(|(x, y)| x == y && (x.is_alphanumeric() || *x == ' '))
        .map(|(c, _)| c.len_utf8())
        .sum()
}

fn emission(event: markdown::Emission, map: &[Option<Line<'_>>], out: &mut Vec<Value>) {
    let pos = event.pos;
    let [start, end] = event.html;
    let text = event.text.as_str();
    let unplaced = |origin: &str| json!({"html":event.html,"text":text,"origin":origin});
    if pos.start.line == 0 || pos.start.line != pos.end.line || pos.start.column == 0 {
        return out.push(unplaced("unknown"));
    }
    let Some(line) = map.get(pos.start.line - 1) else {
        return out.push(unplaced("unknown"));
    };
    let Some(line) = line else {
        return out.push(unplaced("generated"));
    };
    // Comrak reports one-based byte columns with an inclusive end. Custom
    // task promotion removes a prefix without updating the AST coordinates.
    let (lo, hi) = (pos.start.column - 1, pos.end.column);
    let removed = event.removed.as_deref().unwrap_or("");
    let Some(raw) = line.body.get(lo..hi).and_then(|s| s.strip_prefix(removed)) else {
        return out.push(unplaced("unknown"));
    };
    let from = line.start + lo + removed.len();
    let to = line.start + hi;
    let mut emit = |html: [usize; 2], range: [usize; 2], value: &str, origin: &str| {
        out.push(json!({"html":html,"text":value,"origin":origin,"file":line.file,"range":range}));
    };
    if event.code {
        // The parser includes the delimiters in the position. Keep padded
        // or newline-normalized spans locked even when their contents recur.
        let inner = raw.strip_prefix('`').and_then(|s| s.strip_suffix('`'));
        return if inner == Some(text) {
            emit(event.html, [from + 1, to - 1], text, "inline-code")
        } else {
            emit(event.html, [from, to], text, "transformed")
        };
    }
    if raw == text {
        return emit(event.html, [from, to], text, "literal");
    }
    // Both edges contain only characters the formatter writes verbatim.
    // Leave the entire differing middle intact, including any HTML escapes.
    let left = edge(raw.chars(), text.chars());
    let right = edge(raw.chars().rev(), text.chars().rev());
    if left + right >= raw.len().min(text.len()).min(end - start) {
        return emit(event.html, [from, to], text, "transformed");
    }
    if left > 0 {
        emit(
            [start, start + left],
            [from, from + left],
            &text[..left],
            "literal",
        );
    }
    emit(
        [start + left, end - right],
        [from + left, to - right],
        &text[left..text.len() - right],
        "transformed",
    );
    if right > 0 {
        emit(
            [end - right, end],
            [to - right, to],
            &text[text.len() - right..],
            "literal",
        );
    }
}

fn run(request: &Value) -> Result<Value, &'static str> {
    let main = request["main"].as_str().ok_or("missing main")?;
    let texts = request["texts"].as_object().ok_or("missing texts")?;
    let get = |path: &str| texts.get(path)?.as_str();
    let files = |path: &str| get(path).map(str::to_owned);
    let source = get(main).ok_or("missing main source")?;
    let start = (!cfg!(target_arch = "wasm32")).then(Instant::now);
    let title = request["title"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| markdown::title_of(source));
    let (html, emissions) = if request["capture"] == false && request["draftOnly"] != true {
        let compiled = markdown::compile_for(source, &title, main, &files, &markdown::no_assets);
        let Some(RenderedDocument::Html(page)) = compiled.output else {
            return Err("no page");
        };
        (page, Vec::new())
    } else {
        let mut origins = HashMap::new();
        let draft = quarto::is_quarto(main).then(|| {
            quarto::observed_draft(
                source,
                main,
                &files,
                &quarto::Extras::load(&files),
                false,
                |i, file, line| {
                    origins.insert(i, (file.to_owned(), line));
                },
            )
        });
        let input = draft.as_ref().map_or(source, |d| d.markdown.as_str());
        let map: Vec<_> = if draft.is_some() {
            // Validate each whole line once, including lines from block includes.
            let mut index = HashMap::new();
            input
                .split('\n')
                .enumerate()
                .map(|(i, body)| {
                    let (file, line) = origins.get(&i)?;
                    let source = get(file)?;
                    let original = index
                        .entry(file)
                        .or_insert_with(|| lines(file, source))
                        .get(*line)?;
                    (original.body == body).then_some(*original)
                })
                .collect()
        } else {
            lines(main, source).into_iter().map(Some).collect()
        };
        if request["draftOnly"] == true {
            let lines: Vec<_> = map
                .into_iter()
                .map(|line| {
                    line.map(|l| json!({"file":l.file,"start":l.start,"bytes":l.body.len()}))
                })
                .collect();
            let ms = start.map_or(0., |t| t.elapsed().as_secs_f64() * 1000.);
            let line_map = draft.as_ref().map(|d| &d.line_map);
            return Ok(json!({
                "markdown": input, "lines": lines, "line_map": line_map,
                "title": title, "ms": ms
            }));
        }
        let (page, events) = markdown::observe(input, &title, draft.as_ref());
        let mut rows = Vec::with_capacity(events.len());
        for event in events {
            emission(event, &map, &mut rows);
        }
        (page, rows)
    };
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
