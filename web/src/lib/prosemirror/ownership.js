/** PM inline content offsets: text uses UTF-16 units; leaves occupy one unit. */
export function inlineSize(content, start = 0) {
  let size = 0;
  for (let index = start; index < content.length; index++) size += content[index].type === "text" ? content[index].text.length : 1;
  return size;
}
export const shiftOwnership = (runs, sourceOffset, visualOffset) => runs.map(run => ({ ...run,
  sourceFrom: run.sourceFrom + sourceOffset, sourceTo: run.sourceTo + sourceOffset,
  visualFrom: run.visualFrom + visualOffset, visualTo: run.visualTo + visualOffset,
}));

/** Append one native owner, optionally partitioned by proven inner runs. */
export function recordOwnership(runs, { sourceFrom, sourceTo, visualFrom, visualTo, kind, bodyFrom = sourceFrom, bodyTo = sourceTo, children = null }) {
  if (children) {
    if (bodyFrom > sourceFrom) runs.push({ kind: "hidden", sourceFrom, sourceTo: bodyFrom, visualFrom, visualTo: visualFrom });
    for (const run of shiftOwnership(children, bodyFrom, visualFrom)) runs.push(run);
    if (bodyTo < sourceTo) runs.push({ kind: "hidden", sourceFrom: bodyTo, sourceTo, visualFrom: visualTo, visualTo });
  } else runs.push({ kind, sourceFrom, sourceTo, visualFrom, visualTo });
}
