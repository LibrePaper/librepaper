//! Convert a TeX file to HTML and write its text provenance as a JSON sidecar.

use std::{fs, path::Path, rc::Rc, time::Instant};

use latexml::{
  converter::Converter,
  post::{PostOptions, default_stylesheet, run_post_processing_native_logged},
};
use latexml_core::common::{Config, OutputFormat};
use latexml_provenance::{HtmlText, SourceRange, capture};
use serde_json::{Value, json};

fn convert_html(path: &Path) -> String {
  let source = path.to_str().expect("source path must be UTF-8");
  let content = fs::read_to_string(path).expect("could not read TeX source");
  let mut converter = Converter::from_config(Config {
    verbosity: -1,
    format: OutputFormat::HTML5,
    bindings_dispatch: Some(Rc::new(latexml_package::dispatch)),
    extra_bindings_dispatch: Some(Rc::new(latexml_contrib::dispatch)),
    include_styles: Some(true),
    if_limit: Some(latexml_core::common::RUNAWAY_IF_LIMIT),
    absorb_limit: Some(latexml_core::common::RUNAWAY_ABSORB_LIMIT),
    ..Config::default()
  });
  converter.note_main_source(source);
  let document = converter
    .convert_content_to_native_document(source, content)
    .expect("could not build core document");
  let result = run_post_processing_native_logged(&document, source, &PostOptions {
    pmml: true,
    stylesheet: default_stylesheet(Some("html5")),
    is_html: Some(true),
    default_resources: true,
    graphicimages: false,
    ..PostOptions::default()
  });
  assert!(
    !result.html.is_empty(),
    "post-processing produced no HTML\n{}",
    result.log
  );
  result.html
}

/// Convert a TeX file and collect the final HTML text nodes and their source runs.
pub fn convert(path: &Path) -> (String, Vec<HtmlText>) { capture(|| convert_html(path)) }

#[cfg_attr(test, allow(dead_code))]
fn provenance_json(nodes: &[HtmlText]) -> Value {
  use latexml_core::common::arena;

  fn range_json(range: &SourceRange) -> Value {
    json!({
      "file": arena::to_string(range.file),
      "line": range.line,
      "start": range.start,
      "end": range.end,
    })
  }

  Value::Array(
    nodes
      .iter()
      .map(|node| {
        let runs: Vec<_> = node
          .runs
          .iter()
          .map(|run| {
            json!({
              "start": run.start,
              "end": run.end,
              "origin": format!("{:?}", run.origin),
              "source": run.source.as_ref().map(range_json),
              "invocation": run.invocation.as_ref().map(range_json),
            })
          })
          .collect();
        json!({"root": node.root, "path": node.path, "text": node.text, "runs": runs})
      })
      .collect(),
  )
}

#[cfg_attr(test, allow(dead_code))]
fn main() -> std::io::Result<()> {
  let mut args = std::env::args_os().skip(1);
  let input = args
    .next()
    .filter(|_| args.next().is_none())
    .expect("usage: text_provenance FILE.tex");
  std::thread::Builder::new()
    .stack_size(256 * 1024 * 1024)
    .spawn(move || {
      let path = Path::new(&input);
      let started = Instant::now();
      latexml_core::init_thread_engine();
      let (html, provenance) = convert(path);
      eprintln!("elapsed_ms={:.3}", started.elapsed().as_secs_f64() * 1000.0);
      if let Ok(status) = fs::read_to_string("/proc/self/status") {
        for line in status
          .lines()
          .filter(|line| line.starts_with("VmRSS:") || line.starts_with("VmHWM:"))
        {
          eprintln!("{line}");
        }
      }

      let sidecar = provenance_json(&provenance);
      fs::write("output.html", html)?;
      serde_json::to_writer_pretty(fs::File::create("provenance.json")?, &sidecar)?;
      Ok(())
    })?
    .join()
    .expect("conversion thread panicked")
}
