// The metadata of a LaTeX document: the commands that set its title block, and
// the plain text of title and author arguments. Nothing here imports CodeMirror, so the
// rules can be read and reasoned about on their own.

/// The pieces of an author list, split at each top-level \and. Each piece is
/// { from, to } with the whitespace around it left out, and empty pieces are dropped.
export function authorSegments(source, argFrom, argTo) {
  const pieces = [];
  const add = (start, end) => {
    let from = start;
    let to = end;
    while (from < to && /\s/.test(source[from])) from++;
    while (to > from && /\s/.test(source[to - 1])) to--;
    if (to > from) pieces.push({ from, to });
  };

  let depth = 0;
  let start = argFrom;
  for (let i = argFrom; i < argTo; i++) {
    const character = source[i];
    if (character === "\\") {
      // A \and in the list's own braces splits it; a \and inside a group does not.
      if (depth === 0 && source.startsWith("\\and", i) && !/[a-zA-Z]/.test(source[i + 4] ?? "")) {
        add(start, i);
        start = i + 4;
        i += 3;
      } else {
        // The escaped character is skipped, so \{ and \} do not move the depth.
        i++;
      }
    } else if (character === "{") {
      depth++;
    } else if (character === "}") {
      depth--;
    }
  }
  add(start, argTo);
  return pieces;
}

// The index of the brace that closes one opened just before `from`, or -1.
function closingBrace(source, from) {
  let depth = 1;
  for (let i = from; i < source.length; i++) {
    const character = source[i];
    if (character === "\\") i++;
    else if (character === "{") depth++;
    else if (character === "}" && --depth === 0) return i;
  }
  return -1;
}

/// The text without every \command{...} of this name, braces and contents included.
function withoutCommand(text, command) {
  const pattern = new RegExp(`\\\\${command}\\s*\\{`, "g");
  let out = "";
  let kept = 0;
  let match;
  while ((match = pattern.exec(text))) {
    const close = closingBrace(text, match.index + match[0].length);
    if (close === -1) break;
    out += text.slice(kept, match.index);
    kept = close + 1;
    pattern.lastIndex = kept;
  }
  return out + text.slice(kept);
}

/// Today's date in the reader's locale, in long form.
function longToday() {
  return new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

/// Turns LaTeX source into plain text: formatting is unwrapped, commands and braces
/// are dropped, and ~ is a space. Titles, notes and quotations all read this way.
export function cleanTitle(text) {
  let out = withoutCommand(text, "thanks");
  out = out.replace(/\\\\\*?(?:\[[^\]]*\])?/g, "\n");
  out = out.replace(/\\and(?![a-zA-Z])/g, ", ");
  out = out.replace(/\\today(?![a-zA-Z])/g, longToday());

  // Formatting wrappers can nest, so they are unwrapped until none is left.
  const formatting = /\\(?:textbf|textit|emph|textsc|textrm|textsf|texttt|textsl|underline|mbox)\s*\{([^{}]*)\}/g;
  let previous;
  do {
    previous = out;
    out = out.replace(formatting, "$1");
  } while (out !== previous);

  out = out.replace(/\\([&%$#_{}])/g, "$1");
  out = out.replace(/\\[a-zA-Z]+\*?/g, "");
  out = out.replace(/[{}]/g, "");
  out = out.replace(/~/g, " ");
  return out
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .trim();
}
