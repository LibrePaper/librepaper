import { Range } from './tokens';

function lineStart(source: string, pos: number): number {
  const start = source.lastIndexOf('\n', pos - 1);
  return start + 1;
}

export function atLineStart(source: string, pos: number): boolean {
  return /^[ \t]*$/.test(source.slice(lineStart(source, pos), pos));
}

export function inner(range: Range, openLength: number, closeLength: number): Range {
  return { from: range.from + openLength, to: Math.max(range.from + openLength, range.to - closeLength) };
}
