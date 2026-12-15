import { typst2tex } from 'tex2typst';
import { loadKatex } from '../../katex.js';

export type MathSyntax = 'latex' | 'typst';

type Katex = {
  render(tex: string, element: HTMLElement, options: { displayMode: boolean; throwOnError: boolean }): void;
};

// Draws a formula read-only. The raw source shows until KaTeX is there; a
// formula KaTeX cannot draw keeps its source.
export function drawMath(value: string, displayMode = false, syntax: MathSyntax = 'latex', onDraw?: () => void): HTMLElement {
  const span = document.createElement('span');
  span.className = 'cm-lv-math-placeholder';
  span.textContent = value;

  const draw = (katex: Katex): boolean => {
    let tex: string;
    try {
      tex = syntax === 'typst' ? typst2tex(value, { blockMathMode: displayMode }) : value;
    } catch {
      return false;
    }
    try {
      katex.render(tex, span, { displayMode, throwOnError: true });
      span.classList.remove('cm-lv-math-placeholder');
      return true;
    } catch {
      span.textContent = value;
      return false;
    }
  };

  const loaded = (window as unknown as { katex?: Katex }).katex;
  if (loaded) {
    draw(loaded);
    return span;
  }

  loadKatex().then(katex => {
    if (draw(katex)) onDraw?.();
  }).catch(() => {});
  return span;
}
