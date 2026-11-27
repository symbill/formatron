import test from 'node:test';
import assert from 'node:assert/strict';
import { processCapture, buildCopyPayload } from '../src/core/pipeline.js';
import { wrapClipboardHtml } from '../src/clipboard/clipboardWriter.js';
import { parseHtmlNode } from './fixtures.js';

test('XSS payloads in pasted HTML are completely sanitized across preview & all targets', () => {
  const malicious = {
    types: ['text/html', 'text/plain'],
    html: `<p>Safe <script>alert("xss")</script><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">evil link</a> and <a href="https://safe.dev">good link</a></p>`,
    plain: 'Safe evil link and good link',
  };

  const res = processCapture(malicious, { parseHtml: parseHtmlNode });
  assert.equal(res.previewHtml.includes('<script'), false);
  assert.equal(res.previewHtml.includes('onerror'), false);
  assert.equal(res.previewHtml.includes('javascript:'), false);
  assert.equal(res.previewHtml.includes('https://safe.dev'), true);

  for (const target of ['universal', 'google-docs', 'gmail', 'slack']) {
    const payload = buildCopyPayload(res.doc, target);
    assert.equal(payload.html.includes('<script'), false);
    assert.equal(payload.html.includes('onerror'), false);
    assert.equal(payload.html.includes('javascript:'), false);
  }
});

test('Malformed Google Docs sibling <ul> inside parent <ul> reconstructs clean nested list', () => {
  const capture = {
    types: ['text/html'],
    html: `<ul><li>Parent 1</li><ul><li>Child 1A</li><li>Child 1B</li></ul><li>Parent 2</li></ul>`,
    plain: 'Parent 1\nChild 1A\nChild 1B\nParent 2',
  };

  const res = processCapture(capture, { parseHtml: parseHtmlNode });
  assert.equal(res.stats.maxListDepth, 2);
  assert.equal(res.markdown, '- Parent 1\n  - Child 1A\n  - Child 1B\n- Parent 2');
});

test('UTF-8 emojis, accented chars, CJK, and CF_HTML StartFragment markers survive intact', () => {
  const capture = {
    types: ['text/html', 'text/plain'],
    html: `Version:0.9\nStartHTML:000000\n<html><body><!--StartFragment--><p>Café 🚀 日本語 — <strong>naïve</strong></p><!--EndFragment--></body></html>`,
    plain: 'Café 🚀 日本語 — naïve',
  };

  const res = processCapture(capture, { parseHtml: parseHtmlNode });
  assert.equal(res.markdown, 'Café 🚀 日本語 — **naïve**');

  const wrapped = wrapClipboardHtml(buildCopyPayload(res.doc, 'universal').html);
  assert.equal(wrapped.includes('<meta charset="utf-8">'), true);
  assert.equal(wrapped.includes('<!--StartFragment-->'), true);
  assert.equal(wrapped.includes('<!--EndFragment-->'), true);
  assert.equal(wrapped.includes('Café 🚀 日本語'), true);
});

test('Ordered lists starting at custom number preserve start index across Markdown & HTML targets', () => {
  const capture = {
    types: ['text/plain'],
    html: '',
    plain: '3. Third step\n4. Fourth step',
  };

  const res = processCapture(capture);
  assert.equal(res.doc.children[0].start, 3);
  assert.equal(res.markdown, '3. Third step\n4. Fourth step');
  assert.equal(buildCopyPayload(res.doc, 'google-docs').html.includes('start="3"'), true);
});

test('Markdown code block containing triple backticks uses 4-backtick fence on serialization', () => {
  const capture = {
    types: ['text/html'],
    html: '<pre><code class="language-markdown">```js\nconsole.log(1);\n```</code></pre>',
    plain: '```js\nconsole.log(1);\n```',
  };

  const res = processCapture(capture, { parseHtml: parseHtmlNode });
  assert.equal(res.markdown.startsWith('````markdown\n'), true);
  assert.equal(res.markdown.endsWith('\n````'), true);
});

test('Antigravity / Claude webview copy with nested blockquotes and auto-linked bare URLs', () => {
  const capture = {
    types: ['text/html', 'text/plain'],
    html: `<div class="agy-response"><blockquote><p>Outer quote</p><blockquote><p>Inner quote</p></blockquote></blockquote><p>Visit https://formatron.dev/docs for more info.</p></div>`,
    plain: 'Outer quote\nInner quote\nVisit https://formatron.dev/docs for more info.',
  };

  const res = processCapture(capture, { parseHtml: parseHtmlNode, autoLinkUrls: true });
  assert.equal(res.source.id, 'antigravity');
  assert.equal(res.stats.links, 1);
  assert.equal(res.markdown.includes('> Outer quote'), true);
  assert.equal(res.markdown.includes('> > Inner quote'), true);
  assert.equal(res.markdown.includes('[https://formatron.dev/docs](https://formatron.dev/docs)'), true);
});

test('Empty or whitespace-only paste degrades gracefully without throwing', () => {
  const res = processCapture({ types: ['text/plain'], html: '', plain: '   \n\n  ' });
  assert.equal(res.doc.children.length, 0);
  assert.equal(res.markdown, '');
  assert.equal(res.plainText, '');
});

test('Slack heading UPPERCASE option formats H1/H2 as bold caps in both Delta and HTML', () => {
  const { doc } = processCapture({ types: ['text/plain'], html: '', plain: '# Weekly Update\n\nAll green.' });
  const payload = buildCopyPayload(doc, 'slack', { slackHeadingStyle: 'caps-bold' });
  const delta = JSON.parse(payload.slackTexty);
  assert.equal(delta.ops[0].insert, 'WEEKLY UPDATE');
  assert.equal(delta.ops[0].attributes.bold, true);
  assert.equal(payload.html.includes('<b>WEEKLY UPDATE</b>'), true);
});
