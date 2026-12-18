//! Which PDF format a Quarto document asks for.
//!
//! The built-in command is `quarto render {input} --to pdf`, which forces
//! Quarto's standard LaTeX PDF. A document that names a Typst or extension
//! format in its YAML should get that format instead, as a plain
//! `quarto render` would give it. Any failure here keeps `pdf`.

use std::path::Path;

/// The PDF-producing format the entry file names, else the project file's.
pub fn document_pdf_format(root: &Path, entrypoint: &str) -> Option<String> {
    let doc = std::fs::read_to_string(root.join(entrypoint)).ok()?;
    let project = ["_quarto.yml", "_quarto.yaml"]
        .iter()
        .find_map(|name| std::fs::read_to_string(root.join(name)).ok());
    quarto_pdf_format(&doc, project.as_deref())
}

/// Replaces the argument after `--to` when it is `pdf`.
pub fn replace_pdf_target(command: &mut [String], name: &str) {
    for i in 0..command.len().saturating_sub(1) {
        if command[i] == "--to" && command[i + 1] == "pdf" {
            command[i + 1] = name.to_string();
            return;
        }
    }
}

/// The first PDF-producing format named by the document's front matter, or
/// by `project_yaml` when the front matter has no `format`. `doc` is the
/// whole file text.
pub fn quarto_pdf_format(doc: &str, project_yaml: Option<&str>) -> Option<String> {
    let from_doc = front_matter(doc).and_then(|yaml| format_names(yaml));
    let names = match from_doc {
        Some(names) => names,
        None => format_names(project_yaml?)?,
    };
    names
        .into_iter()
        .find(|name| makes_pdf(name))
        .filter(|name| valid_name(name))
}

/// The text between a leading `---` line and the next `---` or `...` line.
fn front_matter(doc: &str) -> Option<&str> {
    let doc = doc.strip_prefix('\u{feff}').unwrap_or(doc);
    let rest = doc
        .strip_prefix("---\n")
        .or_else(|| doc.strip_prefix("---\r\n"))?;
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if matches!(line.trim_end(), "---" | "...") {
            return Some(&rest[..offset]);
        }
        offset += line.len();
    }
    None
}

/// The names under a top-level `format`, in order. `None` when there is no
/// usable `format` (so the caller may fall back).
fn format_names(yaml: &str) -> Option<Vec<String>> {
    let value: serde_yaml::Value = serde_yaml::from_str(yaml).ok()?;
    match value.as_mapping()?.get("format")? {
        serde_yaml::Value::String(name) => Some(vec![name.clone()]),
        serde_yaml::Value::Mapping(map) => Some(
            map.keys()
                .filter_map(|key| key.as_str().map(str::to_string))
                .collect(),
        ),
        _ => None,
    }
}

fn makes_pdf(name: &str) -> bool {
    ["pdf", "typst", "beamer"]
        .iter()
        .any(|base| name == *base || name.ends_with(&format!("-{base}")))
}

/// The name becomes one argument with no shell, but only plain names pass.
fn valid_name(name: &str) -> bool {
    name.len() <= 100
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pick(doc: &str, project: Option<&str>) -> Option<String> {
        quarto_pdf_format(doc, project)
    }

    #[test]
    fn string_form() {
        assert_eq!(
            pick("---\nformat: typst\n---\nbody", None).as_deref(),
            Some("typst")
        );
    }

    #[test]
    fn mapping_form_skips_html() {
        let doc = "---\nformat:\n  html: default\n  myext-typst:\n    toc: true\n---\n";
        assert_eq!(pick(doc, None).as_deref(), Some("myext-typst"));
    }

    #[test]
    fn beamer() {
        assert_eq!(
            pick("---\nformat: beamer\n---\n", None).as_deref(),
            Some("beamer")
        );
    }

    #[test]
    fn no_front_matter() {
        assert_eq!(pick("# Title\n", None), None);
    }

    #[test]
    fn falls_back_to_project_file() {
        let project = "project:\n  type: default\nformat:\n  acm-pdf: default\n";
        assert_eq!(
            pick("---\ntitle: x\n---\n", Some(project)).as_deref(),
            Some("acm-pdf")
        );
    }

    #[test]
    fn html_only_is_none() {
        assert_eq!(pick("---\nformat: html\n---\n", None), None);
    }

    #[test]
    fn invalid_yaml_is_none() {
        assert_eq!(pick("---\nformat: [unclosed\n---\n", None), None);
    }

    #[test]
    fn illegal_characters_are_none() {
        assert_eq!(pick("---\nformat: \"a;b-typst\"\n---\n", None), None);
    }

    #[test]
    fn dashes_in_body_are_not_front_matter() {
        let doc = "Intro\n---\nformat: typst\n---\n";
        assert_eq!(pick(doc, None), None);
    }

    #[test]
    fn replaces_only_the_pdf_target() {
        let mut command: Vec<String> = ["quarto", "render", "a.qmd", "--to", "pdf"]
            .map(String::from)
            .into();
        replace_pdf_target(&mut command, "typst");
        assert_eq!(command[4], "typst");
    }
}
