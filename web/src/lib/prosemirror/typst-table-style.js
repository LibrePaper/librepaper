// Recognize source shapes only. No predicate or style expression is evaluated.
export function literalTypstRowStyle(value) {
  const fn = /^(stroke|fill)\s*:\s*\(\s*([A-Za-z_]\w*)\s*,\s*([A-Za-z_]\w*)\s*\)\s*=>\s*if\s+(.+?)\s*\{\s*([^{}]+)\s*\}$/.exec(value);
  if (!fn || fn[2] === fn[3]) return false;
  const [, kind, , row, condition, output] = fn;
  const comparison = new RegExp(`^${row}\\s*(?:==|!=|<=|>=|<|>)\\s*\\d+$`);
  const stripe = new RegExp(`^(?:${row}\\s*(?:==|!=|<=|>=|<|>)\\s*\\d+\\s+and\\s+)?calc\\.rem\\(\\s*${row}\\s*,\\s*([1-9]\\d*)\\s*\\)\\s*==\\s*(\\d+)$`).exec(condition.trim());
  const validStripe = stripe && Number.isSafeInteger(Number(stripe[1])) && Number(stripe[2]) < Number(stripe[1]);
  if (!comparison.test(condition.trim()) && !validStripe) return false;
  const color = '(?:[A-Za-z_][\\w-]*|rgb\\("#[0-9a-fA-F]{6}"\\)|luma\\(\\s*\\d{1,3}\\s*\\))';
  if (kind === 'fill') return new RegExp(`^${color}$`).test(output.trim());
  return new RegExp(`^\\(\\s*(?:top|bottom|left|right)\\s*:\\s*(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:pt|pc|mm|cm|in|em|rem|px)(?:\\s*\\+\\s*${color})?\\s*\\)$`).test(output.trim());
}
