import test from 'node:test';
import assert from 'node:assert/strict';
import { processCapture, processEditedHtml, processEditedMarkdown, buildCopyPayload } from '../src/core/pipeline.js';
import { parseHtmlNode, FIXTURES } from './fixtures.js';

test('single newlines in plain text and Markdown are NEVER silently discarded in Auto mode', () => {
  const capture = {
    types: ['text/plain'],
    html: '',
    plain: 'Line one\nLine two\n\nParagraph two',
  };

  const autoRes = processCapture(capture, { newlineMode: 'auto' });
  assert.equal(autoRes.doc.children.length, 2);
  // First paragraph must preserve the line_break between Line one and Line two!
  assert.equal(autoRes.doc.children[0].children.some((n) => n.type === 'line_break'), true);
  assert.equal(autoRes.previewHtml.includes('Line one<br>Line two'), true);
  // Markdown preserves hard line break with two trailing spaces + newline
  assert.equal(autoRes.markdown, 'Line one  \nLine two\n\nParagraph two');
});

test('Paragraphs mode turns every single line break into distinct spaced paragraphs', () => {
  const capture = {
    types: ['text/plain'],
    html: '',
    plain: 'Line one\nLine two\nLine three',
  };

  const res = processCapture(capture, { newlineMode: 'paragraphs' });
  assert.equal(res.doc.children.length, 3);
  assert.equal(res.markdown, 'Line one\n\nLine two\n\nLine three');
});

test('Compact mode collapses adjacent non-blank paragraphs into tight <br> lines', () => {
  const capture = {
    types: ['text/html', 'text/plain'],
    html: '<p>First line</p><p>Second line</p><p><br></p><p>After blank</p>',
    plain: 'First line\nSecond line\n\nAfter blank',
  };

  const res = processCapture(capture, { parseHtml: parseHtmlNode, newlineMode: 'compact' });
  assert.equal(res.doc.children.length, 2);
  assert.equal(res.previewHtml.includes('First line<br>Second line'), true);
  assert.equal(res.previewHtml.includes('<p>After blank</p>'), true);
});

test('Reflow mode joins mid-sentence hard-wrapped lines and de-hyphenates broken words', () => {
  const capture = {
    types: ['text/plain'],
    html: '',
    plain: 'This sentence was hard-\nwrapped across multiple\nlines in a PDF.\n\nSecond paragraph.',
  };

  const res = processCapture(capture, { newlineMode: 'reflow' });
  assert.equal(res.doc.children.length, 2);
  assert.equal(
    res.plainText,
    'This sentence was hardwrapped across multiple lines in a PDF.\n\nSecond paragraph.'
  );
});

test('Gmail <div> lines preserve single-enter line breaks vs <div><br></div> paragraph separation', () => {
  const res = processCapture(FIXTURES.gmailDivs, { parseHtml: parseHtmlNode, newlineMode: 'auto' });

  // Paragraph 1: "Hi Alice,\nLine two right under line one." (single paragraph with <br>)
  assert.equal(res.doc.children[0].type, 'paragraph');
  assert.equal(res.previewHtml.includes('Hi Alice,<br>Line two right under line one.'), true);

  // Paragraph 2: separated cleanly by <div><br></div> without creating an empty ghost paragraph
  assert.equal(res.doc.children[1].type, 'paragraph');
  assert.equal(res.doc.children[2].type, 'blockquote');
  assert.equal(res.doc.children.length, 3);
});

test('Claude CLI terminal cleaner strips ANSI, ⏺/⎿ glyphs, 2-space margins, and unwraps 80-col lines', () => {
  const res = processCapture(FIXTURES.claudeCli, { parseHtml: parseHtmlNode });
  assert.equal(res.markdown.includes('\u001b'), false);
  assert.equal(res.markdown.includes('⏺'), false);
  assert.equal(res.markdown.includes('⎿'), false);
  assert.equal(
    res.plainText.includes('copying directly from terminal sessions into Google Docs or Slack:'),
    true
  );
  assert.equal(res.stats.lists, 1);
  assert.equal(res.stats.listItems, 2);
});

test('Tight lists eliminate loose <p> inside <li> in all target HTML outputs', () => {
  const res = processCapture(FIXTURES.vscodePreviewDarkWithChrome, {
    parseHtml: parseHtmlNode,
    tightLists: true,
  });

  for (const target of ['universal', 'google-docs', 'gmail', 'slack']) {
    const payload = buildCopyPayload(res.doc, target);
    assert.equal(/<li[^>]*>\s*<p\b/i.test(payload.html), false, `${target} must not nest <p> inside <li>`);
  }
});

test('Deliberate leading & extra blank lines in Formatted and Markdown editors stay 1:1 synced', () => {
  // Typing `<Enter>test` in Formatted editor (`<p><br></p><p>test</p>`) -> `\ntest` in Markdown
  const fromFormatted = processEditedHtml('<p><br></p><p>test</p>', { parseHtml: parseHtmlNode });
  assert.equal(fromFormatted.markdown, '\ntest');
  assert.equal(fromFormatted.previewHtml, '<p><br></p>\n<p>test</p>');
  assert.equal(fromFormatted.plainText, '\ntest');

  // Typing `\ntest` in Markdown editor -> `<p><br></p>\n<p>test</p>` in Formatted editor
  const fromMd = processEditedMarkdown('\ntest');
  assert.equal(fromMd.markdown, '\ntest');
  assert.equal(fromMd.previewHtml, '<p><br></p>\n<p>test</p>');

  // Extra blank line between paragraphs (`<p>a</p><p><br></p><p>b</p>`) -> `a\n\n\nb`
  const extraMiddle = processEditedHtml('<p>a</p><p><br></p><p>b</p>', { parseHtml: parseHtmlNode });
  assert.equal(extraMiddle.markdown, 'a\n\n\nb');
  assert.equal(processEditedMarkdown('a\n\n\nb').previewHtml, '<p>a</p>\n<p><br></p>\n<p>b</p>');

  // Typing `<Shift-Enter>test` in Formatted editor (`<p><br>test</p>`) -> `\ntest` in Markdown
  const fromShiftEnter = processEditedHtml('<p><br>test</p>', { parseHtml: parseHtmlNode });
  assert.equal(fromShiftEnter.markdown, '\ntest');
  assert.equal(fromShiftEnter.previewHtml, '<p><br>test</p>');
  assert.equal(fromShiftEnter.plainText, '\ntest');

  // Single empty sentinel `<p><br></p>` alone stays cleanly empty `""`
  const emptySentinel = processEditedHtml('<p><br></p>', { parseHtml: parseHtmlNode });
  assert.equal(emptySentinel.markdown, '');
});
