import test from 'node:test';
import assert from 'node:assert/strict';
import { processCapture, buildCopyPayload } from '../src/core/pipeline.js';
import { parseHtmlNode, FIXTURES } from './fixtures.js';

test('Round-trip: Google Docs -> Slack Delta -> Formatron preserves nested bullets, links, and marks', () => {
  const step1 = processCapture(FIXTURES.googleDocs, { parseHtml: parseHtmlNode });
  const slackPayload = buildCopyPayload(step1.doc, 'slack');

  // Re-paste the generated Slack Delta right back into Formatron!
  const step2 = processCapture({
    types: ['slack/texty', 'text/html', 'text/plain'],
    slackTexty: slackPayload.slackTexty,
    html: slackPayload.html,
    plain: slackPayload.plain,
  });

  assert.equal(step2.stats.maxListDepth, 2);
  assert.equal(step2.stats.links, 1);
  assert.equal(step2.markdown.includes('**bold**'), true);
  assert.equal(step2.markdown.includes('*italic*'), true);
  assert.equal(step2.markdown.includes('~~old~~'), true);
  assert.equal(step2.markdown.includes('`runTest()`'), true);
  assert.equal(step2.markdown.includes('[Docs Link](https://example.com)'), true);
});

test('Round-trip: VS Code Markdown File -> Google Docs HTML -> Formatron preserves heading, bold & clean structure', () => {
  const step1 = processCapture(FIXTURES.vscodeMarkdownEditor, { parseHtml: parseHtmlNode });
  const docsPayload = buildCopyPayload(step1.doc, 'google-docs');

  const step2 = processCapture(
    {
      types: ['text/html', 'text/plain'],
      html: docsPayload.html,
      plain: docsPayload.plain,
    },
    { parseHtml: parseHtmlNode }
  );

  assert.equal(step2.markdown, '# Heading\n\nSome **bold** text');
});

test('Round-trip: Raw Markdown -> Universal HTML -> Formatron Markdown produces identical canonical Markdown', () => {
  const original = `## Checklist

Intro paragraph with **bold**, *italic*, and \`code\`.

- Item one
  - Sub item
- Item two

> Quoted wisdom

\`\`\`ts
const x = 42;
\`\`\``;

  const step1 = processCapture({ types: ['text/plain'], html: '', plain: original });
  const universalPayload = buildCopyPayload(step1.doc, 'universal');

  const step2 = processCapture(
    { types: ['text/html', 'text/plain'], html: universalPayload.html, plain: universalPayload.plain },
    { parseHtml: parseHtmlNode }
  );

  assert.equal(step2.markdown, original);
});

test('Round-trip: Google Docs -> Gmail -> Formatron keeps bold, italic, links & tight nested lists', () => {
  const step1 = processCapture(FIXTURES.googleDocs, { parseHtml: parseHtmlNode });
  const gmailPayload = buildCopyPayload(step1.doc, 'gmail');

  const step2 = processCapture(
    { types: ['text/html', 'text/plain'], html: gmailPayload.html, plain: gmailPayload.plain },
    { parseHtml: parseHtmlNode }
  );

  assert.equal(step2.stats.maxListDepth, 2);
  assert.equal(step2.markdown.includes('# Design Spec'), true);
  assert.equal(step2.markdown.includes('  - Nested child A'), true);
  assert.equal(step2.markdown.includes('  - Nested child B'), true);
});
