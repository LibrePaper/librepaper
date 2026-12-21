//! Per-conversion lexical and expansion state. Token starts stay in the compiler arena.
use latexml_core::{
  observer::{self, Hooks},
  state,
  token::{Token, append_origin, raw_origin},
  tokens::Tokens,
};

use crate::{OriginKind, SourceRange};

#[derive(Clone, Copy)]
struct TextOrigin {
  kind:          OriginKind,
  // The source start remains in TOKEN_ORIGINS. Zero means there is no source range.
  end:           u32,
  invocation:    u32,
  html_location: bool,
}

impl TextOrigin {
  const UNKNOWN: Self = Self {
    kind:          OriginKind::Unknown,
    end:           0,
    invocation:    0,
    html_location: true,
  };
}

thread_local! {
  static TEXT_ORIGINS: std::cell::RefCell<Vec<TextOrigin>> =
    const { std::cell::RefCell::new(Vec::new()) };
}

fn get_text_origin(handle: u32) -> TextOrigin {
  let Some(index) = handle.checked_sub(1) else {
    return TextOrigin::UNKNOWN;
  };
  TEXT_ORIGINS.with(|origins| {
    origins
      .borrow()
      .get(index as usize)
      .copied()
      .unwrap_or(TextOrigin::UNKNOWN)
  })
}

fn set_text_origin(handle: u32, origin: TextOrigin) {
  TEXT_ORIGINS.with(|origins| {
    let mut origins = origins.borrow_mut();
    let index = (handle - 1) as usize;
    if index >= origins.len() {
      origins.resize(index + 1, TextOrigin::UNKNOWN);
    }
    origins[index] = origin;
  });
}

/// Record a lexical range without changing the location used by the HTML source map.
fn set_literal_text_origin(handle: u32, end: u32) {
  set_text_origin(handle, TextOrigin {
    kind: OriginKind::Literal,
    end,
    ..TextOrigin::UNKNOWN
  });
}

fn text_range(handle: u32, end: u32) -> Option<SourceRange> {
  if end == 0 {
    return None;
  }
  let start = raw_origin(handle)?;
  Some(SourceRange {
    file: start.source,
    line: start.line,
    start: start.col,
    end,
  })
}

/// Return the text origin associated with a token when it reaches digestion.
pub(crate) fn text_origin(
  token: &Token,
  text: &str,
) -> (OriginKind, Option<SourceRange>, Option<SourceRange>) {
  let origin = get_text_origin(token.loc);
  let source = text_range(token.loc, origin.end);
  let invocation = text_range(origin.invocation, get_text_origin(origin.invocation).end);
  if matches!(
    origin.kind,
    OriginKind::Literal | OriginKind::MacroArgument | OriginKind::MacroDefinition
  ) && (!token.with_str(|spelling| spelling == text)
    || source.is_some_and(|range| range.end - range.start != text.chars().count() as u32))
  {
    return (OriginKind::Unknown, None, invocation);
  }
  (origin.kind, source, invocation)
}

fn invocation_handle(handle: u32, origin: TextOrigin) -> u32 {
  if origin.invocation != 0 {
    origin.invocation
  } else if origin.end != 0 {
    handle
  } else {
    0
  }
}

fn expansion_text_origin(mut token: Token, invocation: u32, kind: OriginKind) -> Token {
  let mut origin = get_text_origin(token.loc);
  match (origin.kind, kind) {
    (OriginKind::Literal, _) | (OriginKind::MacroArgument, OriginKind::MacroDefinition) => {},
    _ => return token,
  }
  let call = invocation_handle(invocation, get_text_origin(invocation));
  origin.kind = kind;
  if call != 0 {
    origin.invocation = call;
  }
  if let Some(start) = raw_origin(token.loc) {
    token.loc = append_origin(start);
    set_text_origin(token.loc, origin);
  }
  token
}

fn inherit_expansion_text_origin(invocation: u32, tokens: &mut Tokens) {
  let call = invocation_handle(invocation, get_text_origin(invocation));
  let Some(call_start) = raw_origin(call) else {
    return;
  };
  let generated = TextOrigin {
    kind:          OriginKind::Generated,
    end:           0,
    invocation:    call,
    html_location: false,
  };
  let mut shared = None;
  for token in tokens.unlist_mut() {
    if !matches!(get_text_origin(token.loc).kind, OriginKind::Unknown) {
      continue;
    }
    token.loc = if let Some(start) = raw_origin(token.loc) {
      let handle = append_origin(start);
      set_text_origin(handle, TextOrigin {
        html_location: true,
        ..generated
      });
      handle
    } else {
      *shared.get_or_insert_with(|| {
        let handle = append_origin(call_start);
        set_text_origin(handle, generated);
        handle
      })
    };
  }
}

fn transform(mut replacement: Token, original: Token) -> Token {
  let call = state::get_current_token().map_or(0, |token| {
    invocation_handle(token.loc, get_text_origin(token.loc))
  });
  if let Some(start) = raw_origin(original.loc) {
    let origin = get_text_origin(original.loc);
    replacement.loc = append_origin(start);
    set_text_origin(replacement.loc, TextOrigin {
      kind:          OriginKind::Transformed,
      end:           origin.end,
      invocation:    if call == 0 { origin.invocation } else { call },
      html_location: false,
    });
  }
  replacement
}

static HOOKS: Hooks = Hooks {
  xml: &crate::xml::Recorder,
  xslt: Some(crate::html::observe),
  reset: || TEXT_ORIGINS.with_borrow_mut(Vec::clear),
  lexical: set_literal_text_origin,
  inherit: |handle, inherited| {
    let origin = get_text_origin(handle);
    set_text_origin(inherited, TextOrigin {
      kind:          OriginKind::Generated,
      end:           0,
      invocation:    invocation_handle(handle, origin),
      html_location: origin.html_location,
    });
  },
  visible: |handle| get_text_origin(handle).html_location,
  substitute: |tokens, invocation, argument| {
    let kind = if argument {
      OriginKind::MacroArgument
    } else {
      OriginKind::MacroDefinition
    };
    for token in tokens {
      *token = expansion_text_origin(*token, invocation, kind);
    }
  },
  expanded: inherit_expansion_text_origin,
  transform,
};

pub(crate) fn observe<T>(f: impl FnOnce() -> T) -> T {
  struct Restore(Vec<TextOrigin>);
  impl Drop for Restore {
    fn drop(&mut self) { TEXT_ORIGINS.set(std::mem::take(&mut self.0)); }
  }
  let _restore = Restore(TEXT_ORIGINS.take());
  observer::scoped(&HOOKS, f)
}
