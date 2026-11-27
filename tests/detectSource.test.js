import test from 'node:test';
import assert from 'node:assert/strict';
import { detectSource, SOURCE_IDS, analyzeMarkdownLikelihood, analyzeTerminalOutput } from '../src/core/detectSource.js';
import { FIXTURES } from './fixtures.js';

test('detects Google Docs from proprietary MIME and guid markup', () => {
  const res = detectSource(FIXTURES.googleDocs);
  assert.equal(res.id, SOURCE_IDS.GOOGLE_DOCS);
  assert.equal(res.recommendedInput, 'html');
});

test('detects Slack native slack/texty Delta with highest priority', () => {
  const res = detectSource(FIXTURES.slackDelta);
  assert.equal(res.id, SOURCE_IDS.SLACK);
  assert.equal(res.recommendedInput, 'slack-delta');
});

test('detects Slack from HTML stringify attributes when Delta unavailable', () => {
  const res = detectSource(FIXTURES.slackHtml);
  assert.equal(res.id, SOURCE_IDS.SLACK);
  assert.equal(res.recommendedInput, 'html');
});

test('detects Gmail from gmail_default / gmail_quote markup', () => {
  const res = detectSource(FIXTURES.gmailDivs);
  assert.equal(res.id, SOURCE_IDS.GMAIL);
  assert.equal(res.recommendedInput, 'html');
});

test('detects VS Code Markdown editor copy and recommends parsing raw Markdown', () => {
  const res = detectSource(FIXTURES.vscodeMarkdownEditor);
  assert.equal(res.id, SOURCE_IDS.VSCODE_EDITOR);
  assert.equal(res.recommendedInput, 'markdown');
});

test('detects VS Code Python editor copy and recommends preserving as code block', () => {
  const res = detectSource(FIXTURES.vscodeCodeEditor);
  assert.equal(res.id, SOURCE_IDS.VSCODE_EDITOR);
  assert.equal(res.recommendedInput, 'vscode-code');
  assert.equal(res.vscodeMode, 'python');
});

test('detects VS Code Markdown Preview HTML', () => {
  const res = detectSource(FIXTURES.vscodePreviewDarkWithChrome);
  assert.equal(res.id, SOURCE_IDS.VSCODE_PREVIEW);
  assert.equal(res.recommendedInput, 'html');
});

test('detects Claude CLI / terminal output with ANSI, glyphs, and hard wraps', () => {
  const res = detectSource(FIXTURES.claudeCli);
  assert.equal(res.id, SOURCE_IDS.TERMINAL_CLI);
  assert.equal(res.terminalAnalysis.isTerminalLike, true);
});

test('detects Microsoft Word from MsoNormal and mso-list markup', () => {
  const res = detectSource(FIXTURES.msWord);
  assert.equal(res.id, SOURCE_IDS.WORD);
  assert.equal(res.recommendedInput, 'html');
});

test('distinguishes raw GFM Markdown from plain prose', () => {
  const md = analyzeMarkdownLikelihood('# Title\n\n- Item **one**\n- [Link](https://example.com)');
  assert.equal(md.isLikelyMarkdown, true);

  const plain = analyzeMarkdownLikelihood('Hello team,\nPlease let me know if Tuesday at 3pm works.\nThanks!');
  assert.equal(plain.isLikelyMarkdown, false);

  const slackMrkdwn = analyzeMarkdownLikelihood('Check <https://example.com|the dashboard> for *critical* ~old~ alerts');
  assert.equal(slackMrkdwn.isSlackMrkdwn, true);
});

test('does not falsely flag normal short paragraphs as terminal output', () => {
  const normal = analyzeTerminalOutput('Hello world.\nThis is a regular note.');
  assert.equal(normal.isTerminalLike, false);
});
