/** UTF-8/UTF-16 and small text-diff helpers shared by the file provider. */

export interface TextChange {
  start: number;
  end: number;
  text: string;
}

export function utf8Length(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

export const bytes = utf8Length;

export function utf16ToUtf8(text: string, offset: number): number {
  const units = Math.max(0, Math.min(text.length, Math.trunc(offset)));
  // VS Code offsets may be supplied at a surrogate boundary.  Never produce
  // an invalid UTF-8 edit range from half of an astral character.
  const safe =
    units > 0 &&
    units < text.length &&
    /[\uDC00-\uDFFF]/.test(text[units]) &&
    /[\uD800-\uDBFF]/.test(text[units - 1])
      ? units - 1
      : units;
  return utf8Length(text.slice(0, safe));
}

export function utf8ToUtf16(text: string, offset: number, right = false): number {
  const bytes = Buffer.from(text, "utf8");
  let target = Math.max(0, Math.min(bytes.length, Math.trunc(offset)));
  const continuation = (value: number) => (value & 0xc0) === 0x80;
  if (target > 0 && target < bytes.length && continuation(bytes[target])) {
    if (right) while (target < bytes.length && continuation(bytes[target])) target++;
    else while (target > 0 && continuation(bytes[target])) target--;
  }
  return bytes.subarray(0, target).toString("utf8").length;
}

export const byteToUnits = utf8ToUtf16;

export function unitsToByte(text: string, offset: number): number {
  return utf16ToUtf8(text, offset);
}

export function normaliseLf(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Return one replacement which changes before into after. */
export function replacement(before: string, after: string): TextChange {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
  if (
    prefix > 0 &&
    prefix < before.length &&
    prefix < after.length &&
    /[\uDC00-\uDFFF]/.test(before[prefix]) &&
    /[\uD800-\uDBFF]/.test(before[prefix - 1])
  )
    prefix--;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix++;
  while (
    suffix > 0 &&
    before.length - suffix > 0 &&
    after.length - suffix > 0 &&
    /[\uDC00-\uDFFF]/.test(before[before.length - suffix]) &&
    /[\uD800-\uDBFF]/.test(before[before.length - suffix - 1])
  )
    suffix--;
  return {
    start: utf16ToUtf8(before, prefix),
    end: utf16ToUtf8(before, before.length - suffix),
    text: after.slice(prefix, after.length - suffix),
  };
}

export function applyChange(text: string, change: TextChange): string {
  const start = utf8ToUtf16(text, change.start);
  const end = utf8ToUtf16(text, change.end, true);
  return `${text.slice(0, start)}${change.text}${text.slice(end)}`;
}

/** Rebase text typed after an acknowledged edit onto its merged RPC result. */
export function rebaseQueued(sent: string, queued: string, merged: string): string {
  const local = replacement(sent, queued);
  if (local.start === local.end && !local.text) return merged;
  const remote = replacement(sent, merged);
  if (remote.start === remote.end && !remote.text) return applyChange(merged, local);
  const localInsertion = local.start === local.end;
  const remoteInsertion = remote.start === remote.end;
  const overlap = remoteInsertion
    ? remote.start > local.start && remote.start < local.end
    : localInsertion
      ? local.start > remote.start && local.start < remote.end
      : remote.start < local.end && local.start < remote.end;
  if (overlap) throw new Error("Sync conflict: local typing overlaps a remote edit");
  const delta = Buffer.byteLength(remote.text, "utf8") - (remote.end - remote.start);
  const shift = remote.end <= local.start ? delta : 0;
  const start = local.start + shift;
  const end = local.end + shift;
  return applyChange(merged, { start, end, text: local.text });
}
