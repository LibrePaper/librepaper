function escaped(source, at) {
  let count = 0;
  for (let i = at - 1; i >= 0 && source[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

/** Find a balanced LaTeX environment, including nested environments and comments. */
export function latexEnvironment(source, start = 0) {
  const open = /^\\begin\{([^{}]+)\}/.exec(source.slice(start));
  if (!open) return null;
  const stack = [open[1]];
  const openEnd = start + open[0].length;
  // Code ends at its first own \end, whatever commands it shows.
  if (latexCodeEnvironmentPattern.test(open[0])) {
    const closeStart = source.indexOf(`\\end{${open[1]}}`, openEnd);
    return closeStart < 0 ? null : { environment: open[1], start, openEnd, closeStart, end: closeStart + open[1].length + 6 };
  }
  let at = openEnd;
  while (at < source.length) {
    if (source[at] === "%" && !escaped(source, at)) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source[at] !== "\\") { at++; continue; }
    const token = /^\\(begin|end)\{([^{}]+)\}/.exec(source.slice(at));
    if (!token) { at += 2; continue; }
    const [, direction, environment] = token;
    if (direction === "begin") stack.push(environment);
    else {
      if (stack.at(-1) !== environment) return null;
      stack.pop();
      if (!stack.length) return { environment: open[1], start, openEnd, closeStart: at, end: at + token[0].length };
    }
    at += token[0].length;
  }
  return null;
}

/** Literal code environments: their lines must stay source, never editable prose. */
export const latexCodeEnvironmentPattern = /\\begin\{(?:verbatim\*?|lstlisting\*?|minted|comment|tcblisting|Verbatim\*?|filecontents\*?)\}/;
