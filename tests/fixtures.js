/**
 * Shared realistic clipboard test fixtures & jsdom HTML parser helper for Node tests.
 */

import { JSDOM } from 'jsdom';

export function parseHtmlNode(html) {
  const dom = new JSDOM(html);
  return dom.window.document;
}

export const FIXTURES = {
  googleDocs: {
    types: ['text/html', 'text/plain', 'application/x-vnd.google-docs-document-slice-clip+wrapped'],
    html: `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234-5678">
<h1 dir="ltr"><span style="font-weight:400;">Design Spec</span></h1>
<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="color:#000000;">Intro with </span><span style="font-weight:700;color:#000000;">bold</span><span style="color:#000000;">, </span><span style="font-style:italic;color:#000000;">italic</span><span style="color:#000000;">, </span><span style="text-decoration:line-through;">old</span><span style="color:#000000;">, </span><span style="font-family:'Courier New',monospace;">runTest()</span><span style="color:#000000;">, and </span><a href="https://example.com" style="text-decoration:none;"><span style="color:#1155cc;text-decoration:underline;">Docs Link</span></a><span>.</span></p>
<p dir="ltr"><br></p>
<ul style="margin-top:0;margin-bottom:0;">
  <li dir="ltr" aria-level="1"><p dir="ltr"><span>Parent bullet</span></p></li>
  <li dir="ltr" aria-level="2"><p dir="ltr"><span>Nested child A</span></p></li>
  <li dir="ltr" aria-level="2"><p dir="ltr"><span>Nested child B</span></p></li>
  <li dir="ltr" aria-level="1"><p dir="ltr"><span>Second parent</span></p></li>
</ul>
</b><br class="Apple-interchange-newline">`,
    plain: 'Design Spec\nIntro with bold, italic, old, runTest(), and Docs Link.',
    slackTexty: '',
    vscodeData: '',
  },

  googleDocsCodeBox: {
    types: ['text/html', 'text/plain'],
    html: `<b style="font-weight:normal;" id="docs-internal-guid-code">
<table><tbody><tr><td style="background-color:#f6f8fa;border:1px solid #d0d7de;">
<p><span style="font-family:'Roboto Mono',monospace;">const x = 1;</span></p>
<p><span style="font-family:'Roboto Mono',monospace;">  console.log(x);</span></p>
</td></tr></tbody></table>
</b>`,
    plain: 'const x = 1;\n  console.log(x);',
    slackTexty: '',
    vscodeData: '',
  },

  gmailDivs: {
    types: ['text/html', 'text/plain'],
    html: `<div dir="ltr" class="gmail_default" style="font-family:arial,sans-serif;font-size:small;color:rgb(34,34,34);background-color:rgb(255,255,255);">
<div>Hi Alice,</div>
<div>Line two right under line one.</div>
<div><br></div>
<div>Second paragraph with <b>bold</b> and <a href="https://formatron.dev">a link</a>.</div>
<blockquote class="gmail_quote" style="margin:0 0 0 0.8ex;border-left:1px solid #ccc;padding-left:1ex;"><div>Quoted reply text</div></blockquote>
</div>`,
    plain: 'Hi Alice,\nLine two right under line one.\n\nSecond paragraph with bold and a link.\n> Quoted reply text',
    slackTexty: '',
    vscodeData: '',
  },

  slackDelta: {
    types: ['slack/texty', 'text/html', 'text/plain'],
    slackTexty: JSON.stringify({
      ops: [
        { insert: 'Release Update', attributes: { bold: true } },
        { insert: '\nShipped ' },
        { insert: 'v1.0', attributes: { code: true } },
        { insert: ' (' },
        { insert: 'changelog', attributes: { link: 'https://example.com/changelog' } },
        { insert: ')\n\n' },
        { insert: 'Top item' },
        { insert: '\n', attributes: { list: 'bullet' } },
        { insert: 'Nested item' },
        { insert: '\n', attributes: { list: 'bullet', indent: 1 } },
        { insert: 'Deep item' },
        { insert: '\n', attributes: { list: 'bullet', indent: 2 } },
        { insert: 'Important note' },
        { insert: '\n', attributes: { blockquote: true } },
        { insert: 'echo "ok"' },
        { insert: '\n', attributes: { 'code-block': true } },
      ],
    }),
    html: '<div data-stringify-type="slack-v1"><p><b>Release Update</b></p></div>',
    plain: '*Release Update*\nShipped `v1.0`',
    vscodeData: '',
  },

  slackHtml: {
    types: ['text/html', 'text/plain'],
    html: `<div data-stringify-type="slack-v1">
  <div class="p-rich_text_section">Hello <span data-stringify-type="bold">world</span> <img class="c-emoji__image" data-stringify-emoji="🚀" alt="🚀" src="https://a.slack-edge.com/rocket.png"><span class="c-mrkdwn__br" data-stringify-type="paragraph-break"></span>Second paragraph</div>
  <ul class="p-rich_text_list" data-stringify-indent="0"><li>Level 1</li></ul>
  <ul class="p-rich_text_list" data-stringify-indent="1"><li>Level 2</li></ul>
</div>`,
    plain: 'Hello world 🚀\n\nSecond paragraph\n• Level 1\n  • Level 2',
    slackTexty: '',
    vscodeData: '',
  },

  vscodeMarkdownEditor: {
    types: ['text/html', 'text/plain', 'vscode-editor-data'],
    vscodeData: JSON.stringify({ version: 1, mode: 'markdown' }),
    html: `<div style="color: #d4d4d4;background-color: #1e1e1e;font-family: 'Droid Sans Mono', monospace;white-space: pre;"><div><span style="color: #569cd6;"># Heading</span></div><div><span style="color: #d4d4d4;">Some **bold** text</span></div></div>`,
    plain: '# Heading\n\nSome **bold** text',
    slackTexty: '',
  },

  vscodeCodeEditor: {
    types: ['text/html', 'text/plain', 'vscode-editor-data'],
    vscodeData: JSON.stringify({ version: 1, mode: 'python' }),
    html: `<div style="color: #d4d4d4;background-color: #1e1e1e;font-family: Consolas, monospace;white-space: pre;"><div>def add(a, b):</div><div>    return a + b</div></div>`,
    plain: 'def add(a, b):\n    return a + b',
    slackTexty: '',
  },

  vscodePreviewDarkWithChrome: {
    types: ['text/html', 'text/plain'],
    html: `<div class="vscode-dark" style="color: rgb(212, 212, 212); background-color: rgb(30, 30, 30);">
  <h2 data-line="0" class="code-line">Overview <a class="header-anchor" href="#overview">#</a></h2>
  <p style="color: rgb(212, 212, 212); background-color: rgb(30, 30, 30);">Inline <span class="katex"><span class="katex-mathml">E=mc^2</span><span class="katex-html">E=mc²</span></span> math and <span style="color: #e11d48;">red alert</span>.</p>
  <div class="code-block">
    <div class="header"><span>js</span><button class="copy-code-button">Copy code</button></div>
    <pre><code class="language-js">const ok = true;</code></pre>
  </div>
  <ul>
    <li><p>First bullet</p></li>
    <li><p>Second bullet</p></li>
  </ul>
</div>`,
    plain: 'Overview\nInline E=mc² math and red alert.',
    slackTexty: '',
    vscodeData: '',
  },

  claudeCli: {
    types: ['text/plain'],
    html: '',
    plain: `  \u001b[32m⏺\u001b[0m Here is the root cause that broke formatting when copying directly from
    terminal sessions into Google Docs or Slack:

    - Single newlines were treated inconsistently across applications and often
      caused either merged lines or huge vertical gaps.
    - Leading margins and glyphs leaked straight into the destination editor.

  ⎿ Run \`npm test\` to verify.`,
    slackTexty: '',
    vscodeData: '',
  },

  msWord: {
    types: ['text/html', 'text/plain'],
    html: `<!--[if gte mso 9]><xml><w:WordDocument></w:WordDocument></xml><![endif]-->
<p class="MsoNormal">Hello from <b>Word</b>.<o:p>&nbsp;</o:p></p>
<p class="MsoListParagraph" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·&nbsp;&nbsp;</span>First item</p>
<p class="MsoListParagraph" style="mso-list:l0 level2 lfo1"><span style="mso-list:Ignore">o&nbsp;&nbsp;</span>Sub item</p>
<p class="MsoListParagraph" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·&nbsp;&nbsp;</span>Second item</p>`,
    plain: 'Hello from Word.\nFirst item\nSub item\nSecond item',
    slackTexty: '',
    vscodeData: '',
  },
};
