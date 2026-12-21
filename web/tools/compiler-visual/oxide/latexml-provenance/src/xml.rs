//! Run-level source provenance for live XML text nodes.

use std::cell::RefCell;

use latexml_core::{
  common::arena::SymStr,
  digested::{Digested, DigestedData},
  observer::XmlObserver,
};
use libxml::tree::{Node, NodeType};
use rustc_hash::FxHashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OriginKind {
  Literal,
  MacroArgument,
  MacroDefinition,
  Generated,
  Transformed,
  Unknown,
}

/// One-based source line and half-open, one-based Unicode scalar columns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SourceRange {
  pub file:  SymStr,
  pub line:  u32,
  pub start: u32,
  pub end:   u32,
}

/// Half-open UTF-8 byte range within one XML text node.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Run {
  pub start:      usize,
  pub end:        usize,
  pub origin:     OriginKind,
  pub source:     Option<SourceRange>,
  pub invocation: Option<SourceRange>,
}

impl Run {
  /// A complete node or segment without source coordinates.
  pub fn unmapped(start: usize, end: usize, origin: OriginKind) -> Self {
    Self {
      start,
      end,
      origin,
      source: None,
      invocation: None,
    }
  }
}

struct Entry {
  node: Node,
  text: String,
  runs: Vec<Run>,
}

/// Captured runs, usable while the corresponding XML document is alive.
#[derive(Default)]
struct Table {
  entries: FxHashMap<usize, Entry>,
  copies:  Vec<(String, Vec<Run>)>,
}

impl Table {
  fn runs(&self, node: &Node) -> Vec<Run> {
    if node.get_type() != Some(NodeType::TextNode) {
      return Vec::new();
    }
    let Some(entry) = self
      .entries
      .get(&node.to_hashable())
      .filter(|entry| entry.node == *node)
    else {
      return Vec::new();
    };
    node.as_readonly().with_content(|text| {
      if text == entry.text {
        entry.runs.clone()
      } else if text.is_empty() {
        Vec::new()
      } else if entry
        .text
        .strip_prefix(text)
        .is_some_and(|suffix| suffix.chars().all(char::is_whitespace))
      {
        // Paragraph and cell cleanup can trim the final text node after capture.
        entry
          .runs
          .iter()
          .take_while(|run| run.start < text.len())
          .map(|run| {
            let mut run = run.clone();
            if run.end > text.len() {
              if let Some(source) = &mut run.source {
                let removed = entry.text[text.len()..run.end].chars().count() as u32;
                source.end -= removed;
              }
              run.end = text.len();
            }
            run
          })
          .collect()
      } else {
        vec![Run::unmapped(0, text.len(), OriginKind::Transformed)]
      }
    })
  }
}

thread_local! {
  static ACTIVE: RefCell<Option<Table>> = const { RefCell::new(None) };
}

/// Capture provenance during a synchronous conversion on the current thread.
pub(crate) fn capture<T>(f: impl FnOnce() -> T) -> T {
  struct Restore(Option<Table>);
  impl Drop for Restore {
    fn drop(&mut self) { ACTIVE.with(|active| *active.borrow_mut() = self.0.take()); }
  }
  let _restore = Restore(ACTIVE.with(|active| active.replace(Some(Table::default()))));
  crate::origin::observe(f)
}

/// Return the current capture's runs for a live XML text node.
pub fn runs(node: &Node) -> Vec<Run> {
  ACTIVE.with(|active| {
    active
      .borrow()
      .as_ref()
      .map_or_else(Vec::new, |table| table.runs(node))
  })
}

/// Save runs for an exact copy destined for a new XML text node.
fn save_copy(node: &Node, text: &str) -> Option<usize> {
  if !is_active() || !node.as_readonly().with_content(|original| original == text) {
    return None;
  }
  let runs = runs(node);
  if runs.is_empty() {
    return None;
  }
  ACTIVE.with(|active| {
    let mut active = active.borrow_mut();
    let table = active.as_mut()?;
    let index = table.copies.len();
    table.copies.push((text.to_owned(), runs));
    Some(index)
  })
}

/// Attach saved runs to the destination if its visible text still matches.
fn apply_copy(node: &Node, index: usize) {
  if node.get_type() != Some(NodeType::TextNode) {
    return;
  }
  ACTIVE.with(|active| {
    let mut active = active.borrow_mut();
    let Some(table) = active.as_mut() else { return };
    let Some((text, runs)) = table.copies.get(index) else {
      return;
    };
    if node
      .as_readonly()
      .with_content(|actual| actual == text.as_str())
    {
      table.entries.insert(node.to_hashable(), Entry {
        node: node.clone(),
        text: text.clone(),
        runs: runs.clone(),
      });
    }
  });
}

fn is_active() -> bool { ACTIVE.with(|active| active.borrow().is_some()) }

fn forget(node: &Node) {
  ACTIVE.with(|active| {
    if let Some(table) = active.borrow_mut().as_mut() {
      table.entries.remove(&node.to_hashable());
    }
  });
}

fn append(
  node: &Node,
  text: &str,
  (origin, source, invocation): (OriginKind, Option<SourceRange>, Option<SourceRange>),
) {
  if text.is_empty() {
    return;
  }
  ACTIVE.with(|active| {
    let mut active = active.borrow_mut();
    let Some(table) = active.as_mut() else { return };
    let key = node.to_hashable();
    let Some((start, end)) = node.as_readonly().with_content(|whole| {
      let prefix = whole.strip_suffix(text)?;
      table.entries.entry(key).or_insert_with(|| Entry {
        node: node.clone(),
        text: prefix.to_owned(),
        runs: if prefix.is_empty() {
          Vec::new()
        } else {
          vec![Run::unmapped(0, prefix.len(), OriginKind::Unknown)]
        },
      });
      Some((prefix.len(), whole.len()))
    }) else {
      return;
    };
    let entry = table
      .entries
      .get_mut(&key)
      .expect("entry recorded for appended text");
    // Do not claim a source position after an intervening rewrite or merge.
    if entry.text.len() != start {
      return;
    }
    entry.text.push_str(text);
    if let Some(last) = entry.runs.last_mut()
      && last.end == start
      && last.origin == origin
      && last.invocation == invocation
    {
      match (&mut last.source, &source) {
        (Some(a), Some(b)) if a.file == b.file && a.line == b.line && a.end == b.start => {
          a.end = b.end;
          last.end = end;
          return;
        },
        (None, None) => {
          last.end = end;
          return;
        },
        _ => {},
      }
    }
    entry.runs.push(Run {
      start,
      end,
      origin,
      source,
      invocation,
    });
  });
}

fn transformed(node: &Node) {
  if !is_active() {
    return;
  }
  forget(node);
  let text = node.get_content();
  append(node, &text, (OriginKind::Transformed, None, None));
}

pub(crate) struct Recorder;

impl XmlObserver for Recorder {
  fn append(&self, node: &Node, text: &str, object: Option<&Digested>) {
    let origin = match object.map(Digested::data) {
      Some(DigestedData::TBox(tbox)) => match tbox.borrow().tokens.unlist_ref().as_slice() {
        [token] => crate::origin::text_origin(token, text),
        [] => (OriginKind::Generated, None, None),
        _ => (OriginKind::Unknown, None, None),
      },
      _ => (OriginKind::Generated, None, None),
    };
    append(node, text, origin);
  }

  fn rewrite(&self, node: &Node) { transformed(node); }
  fn forget(&self, node: &Node) { forget(node); }
  fn save_copy(&self, node: &Node, text: &str) -> Option<usize> { save_copy(node, text) }
  fn apply_copy(&self, node: &Node, key: usize) { apply_copy(node, key); }
}
