import test from 'node:test';
import assert from 'node:assert/strict';
import { processCapture, processEditedHtml } from '../src/core/pipeline.js';
import { parseMarkdown } from '../src/core/parsers/markdownParser.js';
import { parseHtmlNode, FIXTURES } from './fixtures.js';

test('Google Docs HTML strips fake bold wrapper, extracts inline marks, and nests aria-level lists', () => {
  const res = processCapture(FIXTURES.googleDocs, { parseHtml: parseHtmlNode });

  assert.equal(res.doc.children[0].type, 'heading');
  assert.equal(res.doc.children[0].level, 1);

  // Verify the entire document was NOT accidentally turned bold by `<b id="docs-internal-guid-...">`
  const para = res.doc.children[1];
  assert.equal(para.type, 'paragraph');
  assert.equal(para.children[0].marks, undefined);
  assert.equal(para.children.some((n) => n.type === 'text' && n.value === 'bold' && n.marks?.bold), true);
  assert.equal(para.children.some((n) => n.type === 'text' && n.value === 'italic' && n.marks?.italic), true);
  assert.equal(para.children.some((n) => n.type === 'text' && n.value === 'old' && n.marks?.strike), true);
  assert.equal(para.children.some((n) => n.type === 'text' && n.value === 'runTest()' && n.marks?.code), true);
  assert.equal(para.children.some((n) => n.type === 'link' && n.href === 'https://example.com'), true);

  // Verify nested list reconstructed from aria-level="1" and aria-level="2"
  const list = res.doc.children[2];
  assert.equal(list.type, 'list');
  assert.equal(list.items.length, 2);
  const subList = list.items[0].children.find((b) => b.type === 'list');
  assert.ok(subList, 'expected nested list inside first list item');
  assert.equal(subList.items.length, 2);
});

test('Google Docs 1x1 monospace table box converts into a clean code_block', () => {
  const res = processCapture(FIXTURES.googleDocsCodeBox, { parseHtml: parseHtmlNode });
  assert.equal(res.doc.children.length, 1);
  assert.equal(res.doc.children[0].type, 'code_block');
  assert.equal(res.doc.children[0].code, 'const x = 1;\n  console.log(x);');
});

test('VS Code Preview dark mode strips dark bg/fg, Copy code chrome, header anchors, and KaTeX dupes', () => {
  const res = processCapture(FIXTURES.vscodePreviewDarkWithChrome, { parseHtml: parseHtmlNode });

  // No `#` header anchor leaked into heading
  assert.equal(res.markdown.includes('## Overview'), true);
  assert.equal(res.markdown.includes('Overview #'), false);

  // KaTeX math not duplicated (`E=mc^2E=mc²`)
  assert.equal(res.markdown.includes('E=mc²'), true);
  assert.equal(res.markdown.includes('E=mc^2'), false);

  // "Copy code" button chrome removed, language preserved
  const codeBlock = res.doc.children.find((b) => b.type === 'code_block');
  assert.ok(codeBlock);
  assert.equal(codeBlock.language, 'js');
  assert.equal(codeBlock.code, 'const ok = true;');
  assert.equal(res.markdown.includes('Copy code'), false);

  // Dark-mode colors stripped
  assert.equal(res.previewHtml.includes('rgb(30, 30, 30)'), false);
  assert.equal(res.previewHtml.includes('rgb(212, 212, 212)'), false);
});

test('preserveColors keeps explicit non-theme accent colors while still stripping dark backgrounds', () => {
  const res = processCapture(FIXTURES.vscodePreviewDarkWithChrome, {
    parseHtml: parseHtmlNode,
    stripThemeColors: true,
    preserveColors: true,
  });

  const para = res.doc.children[1];
  const redSpan = para.children.find((n) => n.type === 'text' && n.value.includes('red alert'));
  assert.equal(redSpan?.marks?.color, '#e11d48');
  assert.equal(redSpan?.marks?.bgColor, undefined);
});

test('Slack slack/texty Delta parses 3-level nested lists, blockquote, code block, and links losslessly', () => {
  const res = processCapture(FIXTURES.slackDelta, { parseHtml: parseHtmlNode });
  assert.equal(res.stats.maxListDepth, 3);
  assert.equal(res.stats.blockquotes, 1);
  assert.equal(res.stats.codeBlocks, 1);
  assert.equal(res.stats.links, 1);
});

test('Slack HTML parses c-mrkdwn__br paragraph breaks, emoji imgs, and data-stringify-indent lists', () => {
  const res = processCapture(FIXTURES.slackHtml, { parseHtml: parseHtmlNode });
  assert.equal(res.doc.children[0].type, 'paragraph');
  assert.equal(res.doc.children[1].type, 'paragraph');
  assert.equal(res.markdown.includes('🚀'), true);
  assert.equal(res.stats.maxListDepth, 2);
});

test('MS Word MsoListParagraph reconstructs true nested lists and drops conditional comments', () => {
  const res = processCapture(FIXTURES.msWord, { parseHtml: parseHtmlNode });
  assert.equal(res.markdown.includes('WordDocument'), false);
  assert.equal(res.stats.lists, 2); // outer + nested
  assert.equal(res.stats.maxListDepth, 2);
});

test('GFM Markdown parser handles snake_case safely, balanced parens in URLs, tables, and task lists', () => {
  const md = `## Section

Call \`my_func_name\` or see [Wikipedia](https://en.wikipedia.org/wiki/Format_(text)) and foo_bar_baz with *italic* and **bold**.

- [x] Done task
- [ ] Open task

| Name | Score |
| :--- | ---: |
| Alice | 98 |`;

  const doc = parseMarkdown(md);
  assert.equal(doc.children[0].type, 'heading');
  const para = doc.children[1];
  assert.equal(
    para.children.some((n) => n.type === 'link' && n.href === 'https://en.wikipedia.org/wiki/Format_(text)'),
    true
  );
  // snake_case must NOT be italicized
  assert.equal(
    para.children.some((n) => n.type === 'text' && n.value.includes('foo_bar_baz') && !n.marks?.italic),
    true
  );
  assert.equal(doc.children[2].type, 'list');
  assert.equal(doc.children[2].items[0].checked, true);
  assert.equal(doc.children[2].items[1].checked, false);
  assert.equal(doc.children[3].type, 'table');
  assert.deepEqual(doc.children[3].alignments, ['left', 'right']);
});

test('VS Code Claude extension HTML (block elements wrapped inside <span>) preserves headings, nested lists, spaces & strips webview links', () => {
  const claudeVsCodeCapture = {
    types: ['text/plain', 'text/html'],
    html: `<div data-testid="assistant-message" role="article" aria-label="Claude" data-transcript-message="" data-assistant-message="" style="color: rgb(191, 191, 191); background-color: rgb(25, 26, 27);"><span class="root_-a7MRw" style="text-wrap: wrap;"><p>Intro note about <strong>Source:</strong> <a href="vscode-webview://example-id/workspace/notes.txt">notes.txt</a> at ~2:45.</p><h2 aria-level="5">1. Overview</h2><ul><li>First bullet item.</li><li><strong>Decision:</strong><span>\u00A0</span>Keep one unified workflow.<ul><li>Nested bullet A.</li><li>Nested bullet B.</li></ul></li></ul></span><div data-message-actions=""><button title="Copy response">Copy</button><button title="Bookmark response">Bookmark</button></div></div>`,
    plain: 'Intro note about Source: notes.txt at ~2:45.\n1. Overview\nFirst bullet item.',
  };

  const res = processCapture(claudeVsCodeCapture, { parseHtml: parseHtmlNode });

  assert.equal(res.source.label, 'Claude (VS Code)');
  assert.equal(res.stats.headings, 1);
  assert.equal(res.stats.maxListDepth, 2);
  assert.equal(res.doc.children[0].type, 'paragraph');
  assert.equal(res.doc.children[1].type, 'heading');
  assert.equal(res.doc.children[1].level, 2);
  assert.equal(res.doc.children[2].type, 'list');

  // Verify Markdown output has clean H2, nested bullets, single space after Decision:, unwrapped webview link, and unescaped ~2:45
  assert.equal(res.markdown.includes('## 1. Overview'), true);
  assert.equal(res.markdown.includes('- **Decision:** Keep one unified workflow.'), true);
  assert.equal(res.markdown.includes('  - Nested bullet A.'), true);
  assert.equal(res.markdown.includes('  - Nested bullet B.'), true);
  assert.equal(res.markdown.includes('vscode-webview://'), false);
  assert.equal(res.markdown.includes('notes.txt at ~2:45.'), true);

  // Dark background and action buttons stripped
  assert.equal(res.previewHtml.includes('rgb(25, 26, 27)'), false);
  assert.equal(res.previewHtml.includes('Bookmark'), false);
});

test('Chrome contenteditable Backspace-into-H1 synthetic normal span is demoted cleanly to a paragraph (no bogus #)', () => {
  const chromeCorrupted =
    '<h1><span style="font-size: 15px; font-weight: 400; letter-spacing: normal;">Start typing <strong>Markdown</strong> here.</span></h1>';
  const res = processEditedHtml(chromeCorrupted, { parseHtml: parseHtmlNode });

  assert.equal(res.doc.children[0].type, 'paragraph');
  assert.equal(res.markdown, 'Start typing **Markdown** here.');
  assert.equal(res.markdown.startsWith('#'), false);
});

test('Detects Circle / TipTap ProseMirror HTML and handles ProseMirror-trailingBreak spacers', () => {
  const circleCapture = {
    types: ['text/html', 'text/plain'],
    html: '<div class="tiptap ProseMirror"><p>First paragraph</p><p><br class="ProseMirror-trailingBreak"></p><p>Second paragraph</p></div>',
    plain: 'First paragraph\n\nSecond paragraph',
  };
  const res = processCapture(circleCapture, { parseHtml: parseHtmlNode });
  assert.equal(res.source.id, 'circle');
  assert.equal(res.markdown, 'First paragraph\n\nSecond paragraph');
});
