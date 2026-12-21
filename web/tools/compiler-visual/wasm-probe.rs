// Appended to each probe driver. The native JSON-lines loop and this export
// use the same request, renderer and reply. The host times WASM calls.

/// A source/rendered piece in a punctuation-aligned event.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct PunctuationPiece {
    pub raw: std::ops::Range<usize>,
    pub text: std::ops::Range<usize>,
    pub transformed: bool,
}

/// Align unchanged text around known formatter substitutions. Unknown gaps
/// refuse the split, so a source range is never claimed for the wrong text.
/// Returning byte offsets keeps non-ASCII source ranges safe for slicing.
pub(crate) fn align_punctuation(raw: &str, text: &str) -> Option<Vec<PunctuationPiece>> {
    if raw == text {
        return None;
    }

    let substitutions = [
        ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"),
        ("&quot;", "\""), ("&#39;", "'"),
        ("&", "&"), ("<", "<"), (">", ">"),
        ("---", "—"), ("--", "–"), ("...", "…"),
        ("'", "’"), ("'", "‘"), ("\"", "“"), ("\"", "”"),
    ];
    let mut pieces = Vec::new();
    let (mut raw_at, mut text_at) = (0, 0);
    while raw_at < raw.len() || text_at < text.len() {
        if let (Some(r), Some(t)) = (raw[raw_at..].chars().next(), text[text_at..].chars().next()) {
            if literal_edge_char(r, t) {
                let (raw_start, text_start) = (raw_at, text_at);
                raw_at += r.len_utf8();
                text_at += t.len_utf8();
                while raw_at < raw.len() && text_at < text.len() {
                    let r = raw[raw_at..].chars().next()?;
                    let t = text[text_at..].chars().next()?;
                    if !literal_edge_char(r, t) { break; }
                    raw_at += r.len_utf8();
                    text_at += t.len_utf8();
                }
                pieces.push(PunctuationPiece { raw: raw_start..raw_at, text: text_start..text_at, transformed: false });
                continue;
            }
        }
        if raw[raw_at..].starts_with('\\') {
            if let Some(escaped) = raw[raw_at + 1..].chars().next() {
                let escaped_len = escaped.len_utf8();
                if text[text_at..].starts_with(escaped) {
                    pieces.push(PunctuationPiece { raw: raw_at..raw_at + 1 + escaped_len, text: text_at..text_at + escaped_len, transformed: true });
                    raw_at += 1 + escaped_len;
                    text_at += escaped_len;
                    continue;
                }
            }
        }
        let (from, to) = substitutions.iter().find(|(from, to)| {
            raw[raw_at..].starts_with(from) && text[text_at..].starts_with(to)
        })?;
        pieces.push(PunctuationPiece { raw: raw_at..raw_at + from.len(), text: text_at..text_at + to.len(), transformed: true });
        raw_at += from.len();
        text_at += to.len();
    }
    pieces.iter().any(|piece| piece.transformed).then_some(pieces)
}

fn literal_edge_char(raw: char, text: char) -> bool {
    raw == text
        && (raw.is_alphanumeric()
            || raw == ' '
            // Equal sentence punctuation is safe to anchor. Delimiters,
            // escapes and entity markers remain deliberately excluded.
            || matches!(raw, '.' | ',' | ';' | ':' | '!' | '?' | '(' | ')' | '[' | ']'))
}

#[cfg(test)]
mod punctuation_tests {
    use super::{align_punctuation, PunctuationPiece};

    #[test]
    fn aligns_only_the_changed_apostrophe() {
        assert_eq!(
            align_punctuation("doesn't", "doesn’t"),
            Some(vec![PunctuationPiece { raw: 0..5, text: 0..5, transformed: false }, PunctuationPiece { raw: 5..6, text: 5..8, transformed: true }, PunctuationPiece { raw: 6..7, text: 8..9, transformed: false }])
        );
    }

    #[test]
    fn keeps_an_unchanged_sentence_tail_literal() {
        assert_eq!(
            align_punctuation("doesn't like rain.", "doesn’t like rain."),
            Some(vec![PunctuationPiece { raw: 0..5, text: 0..5, transformed: false }, PunctuationPiece { raw: 5..6, text: 5..8, transformed: true }, PunctuationPiece { raw: 6..18, text: 8..20, transformed: false }])
        );
    }

    #[test]
    fn returns_utf8_byte_offsets() {
        assert_eq!(
            align_punctuation("café -- tea", "café – tea"),
            Some(vec![PunctuationPiece { raw: 0..6, text: 0..6, transformed: false }, PunctuationPiece { raw: 6..8, text: 6..9, transformed: true }, PunctuationPiece { raw: 8..12, text: 9..13, transformed: false }])
        );
    }

    #[test]
    fn refuses_a_wholly_unrelated_change() {
        assert_eq!(align_punctuation("one", "two"), None);
    }
}
//
/// # Safety
/// `pointer` and `len` describe a live input buffer allocated by this module.
/// The caller frees that input and copies the reply before the next call.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn provenance_probe(pointer: *const u8, len: usize) -> usize {
    use wasm_helpers::abi;

    let input = unsafe { abi::text_at(pointer, len) };
    let reply = serde_json::from_str(input)
        .map_err(|_| "invalid JSON".to_owned())
        .and_then(|request| run(&request).map_err(|error| error.to_string()))
        .unwrap_or_else(|error| serde_json::json!({ "error": error }));
    unsafe { abi::answer(Ok(reply.to_string())) }
}
