import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importClipboard } from '../../src/lib/clipboard-import.js';

function clipboard(html, plain = '', rtf = '') {
  const values = { 'text/html': html, 'text/plain': plain, 'text/rtf': rtf };
  return { getData: (format) => values[format] || '' };
}

test('reads semantic and inline formatting and strips active or hidden content', () => {
  const input = '<b style="font-weight:normal" id="docs-internal-guid-x"><p>' +
    '<span style="font-weight:700; font-style:italic">Both</span> ' +
    '<a href="https://example.org">link</a><sub>2</sub><sup>3</sup>' +
    '<span hidden>hidden</span><span style="display:none!important">absent</span>' +
    '<script>unsafe()</script><iframe src="https://example.org"></iframe>' +
    '<a href="java&#x09;script:unsafe()">x</a><img src="https://example.org/image"></p></b>';
  assert.deepEqual(importClipboard(clipboard(input)), {
    plain: 'Both link23x',
    blocks: [{
      kind: 'p',
      runs: [
        { text: 'Both', marks: ['strong', 'em'] },
        { text: ' ', marks: [] },
        { text: 'link', marks: [], href: 'https://example.org' },
        { text: '2', marks: ['subscript'] },
        { text: '3', marks: ['superscript'] },
        { text: 'x', marks: [] },
      ],
    }],
  });
});

test('reads headings, nested lists, quotes, preformatted text and tables', () => {
  const input = '<h3>Title</h3><ul><li>First<ol><li>Nested</li></ol></li></ul>' +
    '<blockquote><p>Quote</p></blockquote><pre>  x\n  y</pre>' +
    '<table><tr><td><strong>Cell</strong></td><td>Other</td></tr></table>';
  const result = importClipboard(clipboard(input));
  assert.equal(result.plain, 'Title\nFirst\nNested\nQuote\n  x\n  y\nCell\tOther');
  assert.deepEqual(result.blocks.map(({ kind, level }) => [kind, level]), [
    ['heading', 3], ['bullet', 1], ['ordered', 2], ['quote', undefined],
    ['code', undefined], ['row', undefined],
  ]);
  assert.deepEqual(result.blocks.at(-1).cells[0], [{ text: 'Cell', marks: ['strong'] }]);
});

test('compares visible text before choosing formatting, preserving the plain payload', () => {
  assert.equal(importClipboard(clipboard('', 'Plain')), null);
  assert.deepEqual(importClipboard(clipboard('<p>Different</p>', 'Plain')), {
    blocks: null,
    plain: 'Plain',
  });
  const result = importClipboard(clipboard('<b>One</b><p>Two</p>', 'One\r\nTwo\r\n'));
  assert.equal(result.plain, 'One\r\nTwo\r\n');
  assert.deepEqual(result.blocks[0].runs, [{ text: 'One', marks: ['strong'] }]);
});

test('matches table cells against tab-separated clipboard text', () => {
  const result = importClipboard(clipboard(
    '<table><tr><td>Left</td><td>Right</td></tr><tr><td></td><td>End</td></tr></table>',
    'Left\tRight\r\n\tEnd',
  ));
  assert.deepEqual(result.blocks.map(({ kind }) => kind), ['row', 'row']);
  assert.equal(result.plain, 'Left\tRight\r\n\tEnd');
  assert.equal(importClipboard(clipboard('<template>Hidden</template>')), null);
});

for (const capture of ['google-docs-chrome', 'libreoffice-writer', 'web-page-chrome', 'web-page-firefox']) {
  test(`keeps formatting for the ${capture} clipboard capture`, () => {
    const folder = new URL('../fixtures/paste/captured/', import.meta.url);
    const html = readFileSync(new URL(`${capture}.html`, folder), 'utf8');
    const plain = readFileSync(new URL(`${capture}.txt`, folder), 'utf8');
    const result = importClipboard(clipboard(html, plain));
    assert.equal(result.plain, plain);
    assert.ok(result.blocks);
    assert.equal(result.blocks.filter(({ kind }) => kind === 'row').length, 3);
    assert.ok(result.blocks.some(({ kind }) => kind === 'bullet'));
    assert.ok(result.blocks.some(({ kind }) => kind === 'ordered'));
  });
}

test('imports rectangular plain TSV and preserves the original data', () => {
  const plain = 'Name\tValue\r\nSample\t\r\n';
  assert.deepEqual(importClipboard(clipboard('', plain)), {
    plain,
    blocks: [
      { kind: 'row', runs: [], cells: [[{ text: 'Name', marks: [] }], [{ text: 'Value', marks: [] }]] },
      { kind: 'row', runs: [], cells: [[{ text: 'Sample', marks: [] }], []] },
    ],
  });
  assert.equal(importClipboard(clipboard('', 'Name\tValue\nSample')), null);
  assert.equal(importClipboard(clipboard('', 'Name\tValue')), null);
});

test('retains spaces between styled spans and honors plain-only surrounding spaces', () => {
  const html = '<span style="font-weight:700">One </span><i> two</i>';
  const result = importClipboard(clipboard(html, 'One two'));
  assert.deepEqual(result.blocks[0].runs, [
    { text: 'One ', marks: ['strong'] },
    { text: 'two', marks: ['em'] },
  ]);
  assert.deepEqual(importClipboard(clipboard(html, ' One two ')), {
    blocks: null,
    plain: ' One two ',
  });
});

test('reads RTF under the application media type', () => {
  const result = importClipboard({
    getData: (type) => type === 'application/rtf' ? String.raw`{\rtf1\ansi \b Bold\b0}` : '',
  });
  assert.equal(result.plain, 'Bold');
  assert.deepEqual(result.blocks[0].runs, [{ text: 'Bold', marks: ['strong'] }]);
});

test('preserves boundaries between adjacent HTML tables', () => {
  const result = importClipboard(clipboard(
    '<table><tr><td>A</td></tr><tr><td>B</td></tr></table>' +
    '<table><tr><td>C</td></tr></table>',
  ));
  const [first, second, third] = result.blocks;
  assert.equal(typeof first.table, 'number');
  assert.equal(first.table, second.table);
  assert.notEqual(first.table, third.table);
});
