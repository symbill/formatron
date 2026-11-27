import test from 'node:test';
import assert from 'node:assert/strict';
import { processCapture, buildCopyPayload } from '../src/core/pipeline.js';
import { parseHtmlNode } from './fixtures.js';

const RICH_MD = {
  types: ['text/plain'],
  html: '',
  plain: `# Project Plan

Summary with **bold**, *italic*, ~~strike~~, \`code()\`, and [Docs](https://docs.example.com).

- Parent bullet
  - Nested bullet A
  - Nested bullet B

> Keep it simple.

\`\`\`js
function hi() {
  return 'hello';
}
\`\`\`

| App | Support |
| :--- | :--- |
| Slack | Native Delta |
| Gmail | Inline CSS |`,
};

test('Slack target generates valid slack/texty Delta JSON with nested indent, bold headings & code-block table', () => {
  const { doc } = processCapture(RICH_MD);
  const payload = buildCopyPayload(doc, 'slack');

  assert.ok(payload.slackTexty, 'must include slack/texty payload');
  assert.ok(payload.html, 'must include HTML fallback');
  assert.ok(payload.plain, 'must include mrkdwn fallback');

  const delta = JSON.parse(payload.slackTexty);
  assert.ok(Array.isArray(delta.ops));

  // Heading converted to bold text in Slack Delta
  assert.equal(delta.ops[0].insert, 'Project Plan');
  assert.equal(delta.ops[0].attributes.bold, true);

  // Nested list items carry `list: "bullet"` and `indent: 1`
  const hasRootBullet = delta.ops.some((op) => op.insert === '\n' && op.attributes?.list === 'bullet' && !op.attributes?.indent);
  const hasNestedBullet = delta.ops.some((op) => op.insert === '\n' && op.attributes?.list === 'bullet' && op.attributes?.indent === 1);
  assert.equal(hasRootBullet, true);
  assert.equal(hasNestedBullet, true);

  // Blockquote and code-block present
  assert.equal(delta.ops.some((op) => op.attributes?.blockquote === true), true);
  assert.equal(delta.ops.some((op) => op.attributes?.['code-block'] === true), true);

  // Slack HTML fallback converts <h1> to <p><b> and <table> to <pre>
  assert.equal(payload.html.includes('<h1'), false);
  assert.equal(payload.html.includes('<p><b>Project Plan</b></p>'), true);
  assert.equal(payload.html.includes('<table'), false);
  assert.equal(payload.html.includes('<pre>App'), true);

  // Transparent adaptation notes reported
  assert.equal(payload.adaptations.some((n) => n.includes('heading')), true);
  assert.equal(payload.adaptations.some((n) => n.includes('table')), true);
});

test('Google Docs target emits bordered tables, 1x1 shaded monospace code box, and clean pt margins', () => {
  const { doc } = processCapture(RICH_MD);
  const payload = buildCopyPayload(doc, 'google-docs');

  assert.equal(payload.html.includes('background-color:#f6f8fa'), true);
  assert.equal(payload.html.includes('&nbsp;&nbsp;return'), true);
  assert.equal(payload.html.includes('border:1px solid #cbd5e1'), true);
  assert.equal(payload.html.includes('margin-bottom:8pt'), true);
  assert.equal(/<li[^>]*>\s*<p\b/i.test(payload.html), false);
});

test('Gmail target uses 100% inline styles and is dark-mode safe (never hardcodes black text or white bg on paragraphs)', () => {
  const { doc } = processCapture(RICH_MD);
  const payload = buildCopyPayload(doc, 'gmail');

  // Paragraph must NOT hardcode color:#000 or background-color:#fff
  const pMatch = payload.html.match(/<p[^>]*>/);
  assert.ok(pMatch);
  assert.equal(pMatch[0].includes('color:'), false);
  assert.equal(pMatch[0].includes('background'), false);

  // Inline code uses translucent rgba background so it adapts in light & dark Gmail
  assert.equal(payload.html.includes('rgba(127,127,127,0.14)'), true);
  // Explicit monospace code block
  assert.equal(payload.html.includes("font-family:Consolas,'Courier New'"), true);
});

test('Markdown target outputs clean, exact GFM Markdown with proper escaping and space handling', () => {
  const capture = {
    types: ['text/html'],
    html: '<p>Hello <strong> world </strong> with <code>a ` tick</code></p>',
    plain: 'Hello world with a ` tick',
  };
  const { doc } = processCapture(capture, { parseHtml: parseHtmlNode });
  const payload = buildCopyPayload(doc, 'markdown');
  assert.equal(payload.html, null);
  assert.equal(payload.plain, 'Hello **world** with ``a ` tick``');
});

test('Plain Text target emits clean Unicode bullets and aligned table columns', () => {
  const { doc } = processCapture(RICH_MD);
  const payload = buildCopyPayload(doc, 'plain');
  assert.equal(payload.html, null);
  assert.equal(payload.plain.includes('• Parent bullet'), true);
  assert.equal(payload.plain.includes('  ◦ Nested bullet A'), true);
  assert.equal(payload.plain.includes('Docs (https://docs.example.com)'), true);
  assert.equal(payload.plain.includes('Slack | Native Delta'), true);
});

test('Circle target emits clean TipTap HTML with explicit <p><br></p> paragraph spacers and code-block tables', () => {
  const threeParas = {
    types: ['text/plain'],
    html: '',
    plain: 'Test\n\ntest\n\ntest',
  };
  const { doc } = processCapture(threeParas);
  const circlePayload = buildCopyPayload(doc, 'circle');
  assert.equal(
    circlePayload.html,
    '<p>Test</p>\n<p><br></p>\n<p>test</p>\n<p><br></p>\n<p>test</p>'
  );

  // Compact mode omits spacer paragraphs for Circle
  const compactCircle = buildCopyPayload(doc, 'circle', { newlineMode: 'compact' });
  assert.equal(compactCircle.html, '<p>Test</p>\n<p>test</p>\n<p>test</p>');

  // Complex doc: strips inline styles, clamps H4->H3, converts tables to <pre><code>
  const rich = processCapture({
    types: ['text/plain'],
    html: '',
    plain: '#### Deep Heading\n\nBody paragraph.\n\n| A | B |\n|---|---|\n| 1 | 2 |',
  });
  const payload = buildCopyPayload(rich.doc, 'circle');
  assert.equal(payload.html.includes('<h3>Deep Heading</h3>'), true);
  assert.equal(payload.html.includes('style='), false);
  assert.equal(payload.html.includes('<table'), false);
  assert.equal(payload.html.includes('<pre><code>A'), true);
});
