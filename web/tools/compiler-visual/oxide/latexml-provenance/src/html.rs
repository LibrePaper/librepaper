//! Capture text provenance in the result tree of the post-processing XSLT.

use std::cell::RefCell;

use latexml_core::observer::TransformResult;
use libxml::tree::{Document, Node, NodeType};

use crate::xml::{self as core, OriginKind, Run};

#[derive(Clone, Debug)]
pub struct HtmlText {
  /// Anchor element name: HTML head or body, or the document element otherwise.
  pub root: String,
  /// Child indices from the anchor element, counting every child node.
  pub path: Vec<usize>,
  pub text: String,
  /// Half-open UTF-8 byte ranges in `text`.
  pub runs: Vec<Run>,
}

thread_local! {
  static OUTPUT: RefCell<Option<Vec<HtmlText>>> = const { RefCell::new(None) };
}

/// Collect XSLT result text nodes in transform order within this operation.
pub fn capture<T>(f: impl FnOnce() -> T) -> (T, Vec<HtmlText>) {
  struct Restore(Option<Vec<HtmlText>>);
  impl Drop for Restore {
    fn drop(&mut self) { OUTPUT.with(|output| output.replace(self.0.take())); }
  }

  let _restore = Restore(OUTPUT.with(|output| output.replace(Some(Vec::new()))));
  let value = core::capture(f);
  let texts = OUTPUT.with(|output| output.take().unwrap_or_default());
  (value, texts)
}

pub(crate) fn observe(name: Option<&str>, doc: &Document) -> (Option<Document>, TransformResult) {
  let diagnostic = match name {
    Some(
      "LaTeXML-html4.xsl" | "LaTeXML-html5.xsl" | "LaTeXML-xhtml.xsl" | "LaTeXML-xhtml5.xsl",
    ) => shadow(doc),
    _ => None,
  };
  let (copy, markers) = diagnostic.unzip();
  (
    copy,
    Box::new(move |output, result| record(output, result.zip(markers))),
  )
}

const OPEN: char = '\u{e000}';
const CLOSE: char = '\u{e001}';

struct Marker {
  text: String,
  run:  Run,
}

fn is_text(node: &Node) -> bool {
  matches!(
    node.get_type(),
    Some(NodeType::TextNode | NodeType::CDataSectionNode)
  )
}

fn shadow(doc: &Document) -> Option<(Document, Vec<Marker>)> {
  if !OUTPUT.with(|output| output.borrow().is_some()) {
    return None;
  }
  let original = doc.get_root_element()?;
  if original.get_content().contains([OPEN, CLOSE]) {
    return None;
  }
  let copy = Document::dup_node_into_new_doc(&original).ok()?;
  let mut markers = Vec::new();
  mark(&original, copy.get_root_element()?, &mut markers)?;
  (!markers.is_empty()).then_some((copy, markers))
}

fn mark(original: &Node, mut copy: Node, markers: &mut Vec<Marker>) -> Option<()> {
  if is_text(original) {
    let runs = core::runs(original);
    if runs.is_empty() {
      return Some(());
    }
    let content = original.get_content();
    let mut marked = String::new();
    let mut cursor = 0;
    for run in runs {
      let text = content.get(run.start..run.end)?;
      marked.push_str(content.get(cursor..run.start)?);
      let id = markers.len();
      marked.push_str(&format!("{OPEN}{id}{CLOSE}{text}{OPEN}/{id}{CLOSE}"));
      cursor = run.end;
      markers.push(Marker { text: text.to_owned(), run });
    }
    marked.push_str(&content[cursor..]);
    copy.set_content(&marked).ok()?;
  } else {
    let children = original.get_child_nodes();
    let copies = copy.get_child_nodes();
    if children.len() != copies.len() {
      return None;
    }
    for (original, copy) in children.iter().zip(copies) {
      mark(original, copy, markers)?;
    }
  }
  Some(())
}

fn generated(runs: &mut Vec<Run>, start: usize, end: usize) {
  if start < end {
    runs.push(Run::unmapped(start, end, OriginKind::Generated));
  }
}

fn decode(mut input: &str, markers: &[Marker]) -> Option<(String, Vec<Run>)> {
  let mut text = String::new();
  let mut runs = Vec::new();
  while let Some((prefix, after_open)) = input.split_once(OPEN) {
    generated(&mut runs, text.len(), text.len() + prefix.len());
    text.push_str(prefix);
    let (id, after_id) = after_open.split_once(CLOSE)?;
    let marker = markers.get(id.parse::<usize>().ok()?)?;
    let (payload, after_payload) = after_id.split_once(OPEN)?;
    let (closing_id, remainder) = after_payload.strip_prefix('/')?.split_once(CLOSE)?;
    if closing_id != id || payload != marker.text {
      return None;
    }
    let mut run = marker.run.clone();
    run.start = text.len();
    text.push_str(payload);
    run.end = text.len();
    runs.push(run);
    input = remainder;
  }
  generated(&mut runs, text.len(), text.len() + input.len());
  text.push_str(input);
  Some((text, runs))
}

fn same_shape(real: &Node, shadow: &Node) -> bool {
  real.get_type() == shadow.get_type()
    && real.get_name() == shadow.get_name()
    && real.get_namespace().map(|ns| ns.get_href())
      == shadow.get_namespace().map(|ns| ns.get_href())
}

fn same_attributes(real: &Node, shadow: &Node, markers: &[Marker]) -> bool {
  let real_attrs = real.get_properties();
  let shadow_attrs = shadow.get_properties();
  real_attrs.len() == shadow_attrs.len()
    && shadow_attrs.iter().all(|(name, value)| {
      decode(value, markers).is_some_and(|(stripped, _)| real_attrs.get(name) == Some(&stripped))
    })
}

fn collect(
  real: &Node,
  shadow: Option<&Node>,
  markers: &[Marker],
  anchor: &str,
  path: &mut Vec<usize>,
  output: &mut Vec<HtmlText>,
  inside_mathml: bool,
) {
  // The HTML stylesheet emits unprefixed math without an explicit namespace.
  let inside_mathml = inside_mathml || real.get_name() == "math";
  let shadow = shadow.filter(|shadow| same_shape(real, shadow));
  if is_text(real) {
    let text = real.get_content();
    // HTML5 parsing can discard, move, or merge structural whitespace at these anchors.
    if text.is_empty()
      || matches!(anchor, "html" | "head" | "body")
        && path.len() == 1
        && text
          .bytes()
          .all(|b| matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0c))
    {
      return;
    }
    let mut runs = shadow
      .and_then(|shadow| decode(&shadow.get_content(), markers))
      .filter(|(decoded, _)| decoded == &text)
      .map(|(_, runs)| runs)
      .unwrap_or_else(|| vec![Run::unmapped(0, text.len(), OriginKind::Unknown)]);
    // Post-processing can construct MathML text from source tokens without
    // propagating their runs. Its source is unknown even when XSLT preserves it.
    if inside_mathml {
      for run in &mut runs {
        if run.origin == OriginKind::Generated {
          run.origin = OriginKind::Unknown;
        }
      }
    }
    output.push(HtmlText {
      root: anchor.to_owned(),
      path: path.clone(),
      text,
      runs,
    });
    return;
  }

  let children = real.get_child_nodes();
  let shadow_children = shadow
    .filter(|shadow| {
      real.get_type() != Some(NodeType::ElementNode) || same_attributes(real, shadow, markers)
    })
    .map(Node::get_child_nodes)
    .filter(|shadow_children| {
      shadow_children.len() == children.len()
        && children
          .iter()
          .zip(shadow_children)
          .all(|(real, shadow)| same_shape(real, shadow))
    })
    .unwrap_or_default();
  for (index, child) in children.iter().enumerate() {
    let shadow_child = shadow_children.get(index);
    if anchor == "html" && path.is_empty() && child.get_type() == Some(NodeType::ElementNode) {
      let child_name = child.get_name();
      if matches!(child_name.as_str(), "head" | "body") {
        collect(
          child,
          shadow_child,
          markers,
          &child_name,
          path,
          output,
          inside_mathml,
        );
        continue;
      }
    }
    path.push(index);
    collect(
      child,
      shadow_child,
      markers,
      anchor,
      path,
      output,
      inside_mathml,
    );
    path.pop();
  }
}

fn record(doc: &Document, shadow: Option<(Document, Vec<Marker>)>) {
  OUTPUT.with(|slot| {
    let mut slot = slot.borrow_mut();
    let Some(output) = slot.as_mut() else { return };
    let Some(root) = doc.get_root_element() else {
      return;
    };

    // Reconcile independently below matching child lists. A branch that
    // changes shape cannot lend its paths to the real result tree.
    let shadow_root = shadow.as_ref().and_then(|(doc, _)| doc.get_root_element());
    let markers = shadow
      .as_ref()
      .map_or(&[][..], |(_, markers)| markers.as_slice());
    collect(
      &root,
      shadow_root.as_ref(),
      markers,
      &root.get_name(),
      &mut Vec::new(),
      output,
      false,
    );
  });
}
