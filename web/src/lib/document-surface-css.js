// Insert these declarations wherever the paper, ink or code tint can change.
// Custom properties resolve their dependencies on the element that defines them.
export default `
  --lp-muted: color-mix(in srgb, var(--lp-ink) 68%, var(--lp-paper));
  --lp-rule: color-mix(in srgb, var(--lp-ink) 14%, var(--lp-paper));
  --lp-code-bg: color-mix(in srgb, var(--lp-ink) var(--lp-code-tint, 4%), var(--lp-paper));
  --lp-code-ink: var(--lp-ink);
`;
