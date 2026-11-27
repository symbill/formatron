import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

async function mountApp(url = 'http://localhost:4173/') {
  const dom = new JSDOM(INDEX_HTML, { url });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  globalThis.localStorage = dom.window.localStorage;
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  });

  const { FormatronApp } = await import('../src/ui/appController.js');
  const app = new FormatronApp();
  app.init();
  return { dom, app };
}

function dispatchPaste(dom, { html = '', plain = '', extra = {} } = {}) {
  const types = [];
  if (html) types.push('text/html');
  if (plain) types.push('text/plain');
  for (const k of Object.keys(extra)) types.push(k);

  const ev = new dom.window.Event('paste', { bubbles: true, cancelable: true });
  ev.clipboardData = {
    types,
    getData: (mime) => {
      if (mime === 'text/html') return html;
      if (mime === 'text/plain') return plain;
      return extra[mime] || '';
    },
  };
  dom.window.dispatchEvent(ev);
}

test('Home screen matches simplified design: brand intro, Instructions bullets, no badge/samples/trust strip', async () => {
  const { dom, app } = await mountApp();
  const doc = dom.window.document;

  assert.equal(doc.getElementById('empty-stage').hidden, false);
  assert.equal(doc.getElementById('active-stage').hidden, true);
  assert.equal(doc.getElementById('btn-clear').hidden, true);

  // Removed clutter checks
  assert.equal(doc.querySelector('.brand-badge'), null);
  assert.equal(doc.getElementById('samples-dropdown'), null);
  assert.equal(doc.getElementById('empty-sample-pills'), null);
  assert.equal(doc.getElementById('view-switcher'), null);
  assert.equal(doc.getElementById('btn-preview-surface'), null);
  assert.equal(doc.querySelector('.copy-dock'), null);
  assert.equal(doc.body.textContent.includes('100% Client-Side'), false);
  assert.equal(doc.body.textContent.includes('Zero server uploads'), false);

  // Required brand header, Type button & Instructions bullets
  assert.equal(doc.querySelector('.hero-brand-title').textContent.trim(), 'Formatron');
  assert.equal(
    doc.querySelector('.hero-brand-tagline').textContent.trim(),
    'Maintain formatting perfectly when copy-pasting between clashing apps.'
  );
  assert.equal(doc.getElementById('btn-start-blank').textContent.trim(), 'Type');
  assert.equal(doc.querySelector('.instructions-heading').textContent.trim(), 'Instructions');
  assert.equal(doc.querySelectorAll('.instructions-list li').length, 2);

  // Pane titles match streamlined labels
  assert.equal(doc.querySelector('.pane-preview .pane-title').textContent.trim(), 'Formatted');
  assert.equal(doc.querySelector('.pane-preview .pane-header').textContent.includes('Click to edit'), false);
  assert.equal(doc.querySelector('.pane-markdown .pane-title').textContent.trim(), 'Markdown');

  // Every cached DOM ref exists
  for (const [key, node] of Object.entries(app.dom)) {
    assert.ok(node, `Expected DOM ref "${key}" to exist in index.html`);
  }
});

test('Clicking Type opens a completely empty workspace and optional Format toolbar toggles cleanly', async () => {
  const { dom } = await mountApp();
  const doc = dom.window.document;

  doc.getElementById('btn-start-blank').click();
  assert.equal(doc.getElementById('active-stage').hidden, false);
  assert.equal(doc.getElementById('markdown-editor').value, '');
  assert.equal(doc.getElementById('preview-canvas').innerHTML, '<p><br></p>');
  assert.equal(doc.getElementById('preview-canvas').classList.contains('is-empty'), true);

  // Simulate Chromium creating bare text node on line 1 + <div> on line 2 + <p> on line 3:
  // normalizeTopLevelPreviewBlocks promotes all 3 uniformly to <p> tags!
  const canvas = doc.getElementById('preview-canvas');
  canvas.innerHTML = 'test<div>test</div><p>test</p>';
  canvas.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(canvas.innerHTML, '<p>test</p><p>test</p><p>test</p>');

  // Format toolbar hidden by default; clicking Format reveals it
  assert.equal(doc.getElementById('format-toolbar').hidden, true);
  doc.getElementById('btn-format-toolbar').click();
  assert.equal(doc.getElementById('format-toolbar').hidden, false);
  assert.equal(doc.getElementById('btn-format-toolbar').classList.contains('is-active'), true);
  assert.ok(doc.getElementById('fmt-block'));
  assert.ok(doc.querySelector('#format-toolbar [data-fmt="bold"]'));
  assert.ok(doc.querySelector('#format-toolbar [data-fmt="inlineCode"]'));

  // Clicking Format again hides it
  doc.getElementById('btn-format-toolbar').click();
  assert.equal(doc.getElementById('format-toolbar').hidden, true);
});

test('Pasting immediately opens full-width Split view with header Copy for... dropdown & Copy Markdown button', async () => {
  const { dom, app } = await mountApp();
  const doc = dom.window.document;

  dispatchPaste(dom, {
    html: '<div class="vscode-dark" style="color:rgb(212,212,212);background-color:rgb(30,30,30)"><h2>Notes</h2><ul><li><p>Item <strong>one</strong></p></li></ul></div>',
    plain: 'Notes\nItem one',
    extra: { 'application/x-custom-test': '{"ok":true}' },
  });

  // Immediately full-width Split view
  assert.equal(doc.getElementById('empty-stage').hidden, true);
  assert.equal(doc.getElementById('active-stage').hidden, false);
  assert.equal(doc.getElementById('workspace').classList.contains('is-wide'), true);
  assert.equal(doc.getElementById('editor-grid').classList.contains('view-split'), true);
  assert.equal(doc.getElementById('markdown-editor').value, '## Notes\n\n- Item **one**');
  assert.equal(doc.getElementById('preview-canvas').innerHTML.includes('rgb(30, 30, 30)'), false);

  // Copy for... dropdown lives inside Formatted Preview header with all 5 choices
  const previewHeader = doc.querySelector('.pane-preview .pane-header');
  assert.ok(previewHeader.querySelector('#btn-copy-for'));
  assert.equal(doc.getElementById('copy-for-menu').hidden, true);
  doc.getElementById('btn-copy-for').click();
  assert.equal(doc.getElementById('copy-for-menu').hidden, false);
  const targets = Array.from(doc.querySelectorAll('#copy-for-menu [data-copy-target]')).map(
    (el) => el.dataset.copyTarget
  );
  assert.deepEqual(targets, ['universal', 'google-docs', 'gmail', 'slack', 'circle', 'plain']);

  // Copy Markdown button lives inside Clean Markdown header
  const mdHeader = doc.querySelector('.pane-markdown .pane-header');
  assert.ok(mdHeader.querySelector('#btn-copy-markdown'));

  // Inspector & Debug snapshot capture custom MIME types
  doc.getElementById('btn-inspect').click();
  assert.equal(doc.getElementById('inspector-drawer').hidden, false);
  doc.querySelector('#inspector-body [data-inspect-target="slack"]').click();
  assert.equal(doc.getElementById('inspector-body').textContent.includes('slack/texty'), true);

  const snap = app.buildDebugSnapshot();
  assert.equal(snap.capture.extraTypes['application/x-custom-test'], '{"ok":true}');
  assert.equal(snap.output.markdown, '## Notes\n\n- Item **one**');
});

test('Browser Back button returns to Home screen and Forward restores the pasted workspace', async () => {
  const { dom } = await mountApp();
  const doc = dom.window.document;

  dispatchPaste(dom, {
    html: '<p>Hello <strong>world</strong></p>',
    plain: 'Hello world',
  });

  assert.equal(doc.getElementById('active-stage').hidden, false);
  assert.equal(dom.window.location.hash, '#editor');

  // Simulate user hitting browser Back button -> popstate with home state
  const backEvent = new dom.window.PopStateEvent('popstate', {
    state: { formatronScreen: 'home' },
  });
  dom.window.dispatchEvent(backEvent);

  assert.equal(doc.getElementById('empty-stage').hidden, false);
  assert.equal(doc.getElementById('active-stage').hidden, true);
  assert.equal(doc.getElementById('workspace').classList.contains('is-wide'), false);

  // Simulate user hitting browser Forward button -> restores document cleanly!
  const forwardEvent = new dom.window.PopStateEvent('popstate', {
    state: { formatronScreen: 'active' },
  });
  dom.window.dispatchEvent(forwardEvent);

  assert.equal(doc.getElementById('empty-stage').hidden, true);
  assert.equal(doc.getElementById('active-stage').hidden, false);
  assert.equal(doc.getElementById('markdown-editor').value, 'Hello **world**');
});

test('Newlines controls and Theme toggle work seamlessly without Light/Dark Sheet override', async () => {
  const { dom } = await mountApp();
  const doc = dom.window.document;

  dispatchPaste(dom, {
    html: '<div class="gmail_default"><div>Line one</div><div>Line two</div></div>',
    plain: 'Line one\nLine two',
  });

  assert.equal(doc.getElementById('preview-canvas').innerHTML.includes('Line one<br>Line two'), true);

  doc.querySelector('#newline-mode-control [data-newline-mode="paragraphs"]').click();
  assert.equal(doc.getElementById('preview-canvas').innerHTML.includes('<p>Line one</p>'), true);

  doc.querySelector('#newline-mode-control [data-newline-mode="compact"]').click();
  assert.equal(doc.getElementById('preview-canvas').classList.contains('mode-compact'), true);

  // Theme toggle updates overall document theme
  const before = doc.documentElement.getAttribute('data-theme');
  doc.getElementById('btn-theme').click();
  const after = doc.documentElement.getAttribute('data-theme');
  assert.notEqual(before, after);
});

test('Reloading or opening /#editor directly loads the editor workspace immediately', async () => {
  const { dom } = await mountApp('http://localhost:4173/#editor');
  const doc = dom.window.document;

  assert.equal(doc.getElementById('empty-stage').hidden, true);
  assert.equal(doc.getElementById('active-stage').hidden, false);
  assert.equal(doc.getElementById('workspace').classList.contains('is-wide'), true);
  assert.equal(doc.getElementById('markdown-editor').value, '');
  assert.equal(dom.window.location.hash, '#editor');

  // Hitting Back to home state still returns cleanly to Home screen
  dom.window.dispatchEvent(
    new dom.window.PopStateEvent('popstate', { state: { formatronScreen: 'home' } })
  );
  assert.equal(doc.getElementById('empty-stage').hidden, false);
  assert.equal(doc.getElementById('active-stage').hidden, true);
});
