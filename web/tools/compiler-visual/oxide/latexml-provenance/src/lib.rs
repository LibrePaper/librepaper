//! Capture the origins of rendered text with LaTeXML compiler observers.
mod html;
mod origin;
mod xml;

pub use html::{HtmlText, capture};
pub use xml::{OriginKind, Run, SourceRange};
