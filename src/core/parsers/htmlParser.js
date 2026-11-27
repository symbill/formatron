/**
 * Comprehensive DOM-Based HTML -> Canonical IR Parser.
 *
 * Designed specifically to normalize real-world messy clipboard HTML from:
 * - Google Docs (`docs-internal-guid`, `<b style="font-weight:normal">`, inline CSS spans, `aria-level`, `<li><p>`)
 * - Gmail (`<div>` line breaks vs `<div><br></div>` paragraph breaks, `gmail_quote`)
 * - Slack HTML (`c-mrkdwn__br`, `p-rich_text_list`, `data-stringify-indent`, `ql-indent-*`, emoji imgs)
 * - VS Code Markdown Preview / Antigravity / Claude Webviews (dark-mode styles, Copy-code buttons, KaTeX dupes, loose lists)
 * - Microsoft Word (`MsoNormal`, `MsoListParagraph`, `mso-list`, `<o:p>`, conditional comments)
 * - Notion (`notion-*-block`)
 * - General web pages & rich text editors
 */

import {
  compactInlines,
  createBlockquote,
  createCodeBlock,
  createDocument,
  createHeading,
  createHorizontalRule,
  createImage,
  createLineBreak,
  createLink,
  createList,
  createListItem,
  createParagraph,
  createTable,
  createTableCell,
  createTableRow,
  createText,
  inlinesToPlainText,
  isBlankInlines,
  normalizeMarks,
} from '../ir.js';
import { buildNestedListsFromFlatItems } from './slackTextyParser.js';

const MONOSPACE_FONT_RE =
  /\b(?:courier(?:\s+new)?|consolas|monaco|menlo|roboto\s+mono|fira\s+code|jetbrains\s+mono|source\s+code\s+pro|sf\s+mono|ubuntu\s+mono|dejavu\s+sans\s+mono|liberation\s+mono|monospace)\b/i;

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DETAILS',
  'DIALOG',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'UL',
]);

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'HEAD',
  'META',
  'LINK',
  'TITLE',
  'SVG',
  'IFRAME',
  'OBJECT',
  'EMBED',
]);

const COPY_CHROME_TEXT_RE = /^(?:copy|copy code|copied!?|run|expand|collapse|wrap)$/i;

/**
 * Default HTML parser using browser DOMParser (can be overridden for Node/jsdom tests).
 */
function defaultParseHtml(htmlString) {
  if (typeof DOMParser !== 'undefined') {
    return new DOMParser().parseFromString(htmlString, 'text/html');
  }
  throw new Error('DOMParser is unavailable; pass options.parseHtml(html) in non-browser environments.');
}

/**
 * Extracts fragment between `<!--StartFragment-->` and `<!--EndFragment-->` if present,
 * and cleans Microsoft Office conditional comments.
 */
function preprocessRawHtml(rawHtml = '', fixes = []) {
  let html = String(rawHtml || '');

  // Extract CF_HTML fragment boundaries if present
  const fragMatch = html.match(/<!--\s*StartFragment\s*-->([\s\S]*?)<!--\s*EndFragment\s*-->/i);
  if (fragMatch) {
    html = fragMatch[1];
  }

  // Remove Microsoft Word conditional comments (`<!--[if gte mso 9]>...<![endif]-->`)
  if (/<!--\[if/i.test(html)) {
    html = html
      .replace(/<!--\[if[^\]]*\]>[\s\S]*?<!\[endif\]-->/gi, '')
      .replace(/<!\[if[^\]]*\]>/gi, '')
      .replace(/<!\[endif\]>/gi, '');
    fixes.push('removed MS Office conditional comments');
  }

  // Strip Apple interchange newline & ProseMirror trailing break markers
  html = html
    .replace(/<br\b[^>]*class=["'][^"']*Apple-interchange-newline[^"']*["'][^>]*\/?>/gi, '')
    .replace(/<br\b[^>]*class=["'][^"']*ProseMirror-trailingBreak[^"']*["'][^>]*\/?>/gi, '<br>');

  return html;
}

/**
 * Parses an inline CSS style string into a lowercase property map.
 */
export function parseInlineStyle(styleStr = '') {
  const map = {};
  if (!styleStr) return map;
  for (const decl of styleStr.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) {
      map[prop] = val.replace(/\s*!important\s*$/i, '').trim();
    }
  }
  return map;
}

/**
 * Main entry point: parses clipboard HTML string into Canonical IR.
 */
export function parseHtmlToIr(rawHtml = '', options = {}, fixes = []) {
  const parseHtml = options.parseHtml || defaultParseHtml;
  const stripUiChrome = options.stripUiChrome !== false;
  const sourceId = options.sourceId || '';

  const preprocessed = preprocessRawHtml(rawHtml, fixes);
  const doc = parseHtml(preprocessed);
  const root = doc.body || doc.documentElement;
  if (!root) return createDocument([]);

  // Pre-clean known DOM noise (UI chrome buttons, KaTeX duplicates, header anchors, Google Docs fake <b>)
  preprocessDom(root, { stripUiChrome, sourceId, fixes });

  const ctx = {
    sourceId,
    stripUiChrome,
    fromEditablePreview: Boolean(options.fromEditablePreview),
    preserveEmptyParagraphs: Boolean(options.preserveEmptyParagraphs),
    fixes,
  };

  const blocks = convertChildrenToBlocks(root, {}, ctx);
  const merged = postProcessBlocks(blocks, ctx);
  return createDocument(merged);
}

/**
 * Cleans structural DOM artifacts before walking the tree.
 */
function preprocessDom(root, { stripUiChrome, fixes }) {
  // 1. Unwrap Google Docs' infamous `<b style="font-weight:normal" id="docs-internal-guid-...">`
  const docsWrappers = Array.from(root.querySelectorAll('b[id^="docs-internal-guid-"], span[id^="docs-internal-guid-"]'));
  for (const el of docsWrappers) {
    const style = parseInlineStyle(el.getAttribute('style') || '');
    if (el.tagName === 'B' && (!style['font-weight'] || style['font-weight'] === 'normal' || style['font-weight'] === '400')) {
      fixes.push('removed Google Docs guid wrapper');
      unwrapElement(el);
    }
  }

  // 2. Strip KaTeX duplicate mathml (otherwise every equation pastes twice!)
  const katexMathMl = Array.from(root.querySelectorAll('.katex-mathml, annotation[encoding="application/x-tex"]'));
  if (katexMathMl.length > 0) {
    for (const el of katexMathMl) {
      // Keep the hidden LaTeX or visible katex-html, never both! Removing katex-mathml leaves clean readable text.
      if (el.classList?.contains('katex-mathml')) {
        el.remove();
      }
    }
    fixes.push('deduplicated math rendering nodes');
  }

  // 3. Strip interactive UI chrome (Copy code buttons, toolbars, heading `#` anchor links)
  if (stripUiChrome) {
    const buttons = Array.from(root.querySelectorAll('button, [role="button"], .copy-code-button, .copy-button'));
    for (const btn of buttons) {
      const txt = (btn.textContent || '').trim();
      if (!txt || COPY_CHROME_TEXT_RE.test(txt) || btn.tagName === 'BUTTON') {
        btn.remove();
        fixes.push('stripped UI copy-button chrome');
      }
    }

    const anchors = Array.from(root.querySelectorAll('a.header-anchor, a.anchor, a.octicon-link'));
    for (const a of anchors) {
      const txt = (a.textContent || '').trim();
      if (!txt || txt === '#' || txt === '¶' || txt === '🔗') {
        a.remove();
      }
    }

    // Remove hidden elements (`display:none`, `aria-hidden="true"` icon spans, `sr-only`)
    const hidden = Array.from(root.querySelectorAll('[hidden], .sr-only, .visually-hidden'));
    for (const el of hidden) el.remove();
  }

  // 4. Convert Microsoft Office `<o:p>` empty markers
  const officeEmpty = Array.from(root.querySelectorAll('o\\:p'));
  for (const el of officeEmpty) {
    if (!(el.textContent || '').trim()) el.remove();
    else unwrapElement(el);
  }
}

function unwrapElement(el) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  parent.removeChild(el);
}

/**
 * Extracts inline formatting marks contributed by an HTML element (both tag semantics and inline CSS).
 */
function extractElementMarks(el, inheritedMarks = {}) {
  const tag = el.tagName;
  const style = parseInlineStyle(el.getAttribute('style') || '');
  const cls = String(el.getAttribute('class') || '');
  const stringifyType = (el.getAttribute('data-stringify-type') || '').toLowerCase();

  const marks = { ...inheritedMarks };

  // Tag semantics
  if (tag === 'STRONG' || tag === 'B') marks.bold = true;
  if (tag === 'EM' || tag === 'I') marks.italic = true;
  if (tag === 'U' || tag === 'INS') marks.underline = true;
  if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') marks.strike = true;
  if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP' || tag === 'TT') marks.code = true;
  if (tag === 'SUP') marks.sup = true;
  if (tag === 'SUB') marks.sub = true;

  // Slack stringify attributes
  if (stringifyType === 'bold') marks.bold = true;
  if (stringifyType === 'italic') marks.italic = true;
  if (stringifyType === 'strike') marks.strike = true;
  if (stringifyType === 'code' || /\bc-mrkdwn__code\b/.test(cls)) marks.code = true;

  // CSS font-weight (can also reset bold to normal, e.g. Google Docs `<b style="font-weight:normal">`)
  if (style['font-weight']) {
    const fw = style['font-weight'].toLowerCase();
    const numeric = parseInt(fw, 10);
    if (fw === 'bold' || fw === 'bolder' || (!Number.isNaN(numeric) && numeric >= 600)) {
      marks.bold = true;
    } else if (fw === 'normal' || (!Number.isNaN(numeric) && numeric <= 500)) {
      delete marks.bold;
    }
  }

  // CSS font-style
  if (style['font-style']) {
    const fs = style['font-style'].toLowerCase();
    if (fs === 'italic' || fs === 'oblique') marks.italic = true;
    else if (fs === 'normal') delete marks.italic;
  }

  // CSS text-decoration
  const td = `${style['text-decoration'] || ''} ${style['text-decoration-line'] || ''}`.toLowerCase();
  if (td.includes('line-through')) marks.strike = true;
  if (td.includes('underline')) marks.underline = true;
  if (td.trim() === 'none') {
    delete marks.underline;
    delete marks.strike;
  }

  // CSS vertical-align (Google Docs uses this for superscript/subscript)
  if (style['vertical-align']) {
    const va = style['vertical-align'].toLowerCase();
    if (va === 'super') marks.sup = true;
    else if (va === 'sub') marks.sub = true;
  }

  // CSS monospace font-family -> inline code (Google Docs, Notion, Gmail)
  if (style['font-family'] && MONOSPACE_FONT_RE.test(style['font-family'])) {
    marks.code = true;
  }

  // Explicit colors (filtered later by normalizeIr according to stripThemeColors / preserveColors)
  if (style.color) marks.color = style.color;
  if (style['background-color'] || style.background) {
    const bg = style['background-color'] || style.background;
    if (bg && !bg.includes('url(') && !bg.includes('gradient(')) {
      marks.bgColor = bg;
    }
  }

  return normalizeMarks(marks);
}

const BLOCK_TAG_SELECTOR = Array.from(BLOCK_TAGS).join(',').toLowerCase();

function hasBlockDescendant(el) {
  if (!el || el.nodeType !== 1 || typeof el.querySelector !== 'function') return false;
  return Boolean(el.querySelector(BLOCK_TAG_SELECTOR));
}

function isSimpleLineDiv(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.tagName !== 'DIV') return false;
  // Slack rich text sections containing explicit paragraph-break spans must be parsed as block containers
  if (el.querySelector('.c-mrkdwn__br, [data-stringify-type="paragraph-break"]')) {
    return false;
  }
  // Don't treat divs containing block elements anywhere inside (even wrapped in a <span>, like Claude VS Code!) as simple line divs
  if (hasBlockDescendant(el)) return false;
  return true;
}

function isWhitespaceTextNode(node) {
  return Boolean(node && node.nodeType === 3 && /^[\s\r\n\t]*$/.test(node.nodeValue || ''));
}

/**
 * Detects when Chromium's `contenteditable` merged normal paragraph text into a deleted
 * heading tag by injecting `<span style="font-size: 15px; font-weight: 400; ...">`.
 */
function isChromeDemotedHeading(headingEl) {
  const meaningful = Array.from(headingEl.childNodes).filter(
    (n) => !(n.nodeType === 3 && !(n.nodeValue || '').trim())
  );
  if (meaningful.length === 0) return false;
  return meaningful.every((child) => {
    if (child.nodeType !== 1 || child.tagName !== 'SPAN') return false;
    const st = parseInlineStyle(child.getAttribute('style') || '');
    const fw = (st['font-weight'] || '').toLowerCase();
    const fs = (st['font-size'] || '').toLowerCase();
    const hasNormalWeight = fw === 'normal' || fw === '400';
    const hasBodySize = fs === '15px' || fs === '14px' || fs === '1rem';
    return hasNormalWeight || hasBodySize;
  });
}

/**
 * Peeks past inter-element formatting whitespace text nodes to find the next meaningful sibling index.
 */
function nextNonWhitespaceSiblingIndex(childNodes, startIdx) {
  let k = startIdx;
  while (k < childNodes.length && isWhitespaceTextNode(childNodes[k])) {
    k += 1;
  }
  return k;
}

function isEmptySpacerElement(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.tagName === 'BR') return true;
  if (el.tagName !== 'P' && el.tagName !== 'DIV') return false;
  const text = (el.textContent || '').replace(/[\s\u00A0\u200B\uFEFF]+/g, '');
  if (text.length > 0) return false;
  // Check if it contains non-empty images
  if (el.querySelector('img')) return false;
  return true;
}

/**
 * Checks if a container DIV wraps a code block header (e.g. "python" label) + `<pre>`,
 * common in Claude, ChatGPT, Antigravity, and GitHub webviews!
 */
function tryExtractCodeBlockWrapper(el, ctx) {
  if (!el || el.tagName !== 'DIV') return null;
  const pre = el.querySelector(':scope > pre, :scope > div > pre');
  if (!pre) return null;

  // Ensure there isn't significant prose outside the code block & its small language header
  const cloneText = (el.textContent || '').trim();
  const preText = (pre.textContent || '').trim();
  const outsideText = cloneText.replace(preText, '').trim();

  // Typical language bar: short single token like "python", "typescript", "bash", "json", "plaintext", "sh", "c++"
  if (outsideText.length <= 40 && !outsideText.includes('\n')) {
    const langFromPre = extractCodeLanguage(pre);
    const cleanedOutside = outsideText.replace(/\b(?:copy|copy code|copied)\b/gi, '').trim();
    const langCandidate =
      langFromPre ||
      (/^[a-z0-9#+\-_.]{1,20}$/i.test(cleanedOutside) ? cleanedOutside.toLowerCase() : '');

    if (cleanedOutside && ctx.stripUiChrome) {
      ctx.fixes.push('cleaned code block header chrome');
    }
    return createCodeBlock(extractPreText(pre), langCandidate);
  }
  return null;
}

function extractCodeLanguage(preEl) {
  const candidates = [
    preEl.getAttribute('data-language'),
    preEl.getAttribute('data-lang'),
    preEl.getAttribute('class'),
  ];
  const codeEl = preEl.querySelector('code');
  if (codeEl) {
    candidates.push(
      codeEl.getAttribute('data-language'),
      codeEl.getAttribute('data-lang'),
      codeEl.getAttribute('class')
    );
  }
  for (const cand of candidates) {
    if (!cand) continue;
    const m = String(cand).match(/(?:language-|lang-)([a-z0-9#+\-_]+)/i);
    if (m) return m[1].toLowerCase();
  }
  const directAttr = preEl.getAttribute('data-language') || codeEl?.getAttribute('data-language');
  return directAttr ? directAttr.trim().toLowerCase() : '';
}

function extractPreText(preEl) {
  // Replace <br> inside <pre> with real newlines; preserve text nodes verbatim
  let out = '';
  function walk(node) {
    if (node.nodeType === 3) {
      out += node.nodeValue;
    } else if (node.nodeType === 1) {
      const tag = node.tagName;
      if (SKIP_TAGS.has(tag)) return;
      if (tag === 'BR') {
        out += '\n';
        return;
      }
      const isLineDiv = (tag === 'DIV' || tag === 'P') && out.length > 0 && !out.endsWith('\n');
      if (isLineDiv) out += '\n';
      for (const child of node.childNodes) walk(child);
    }
  }
  walk(preEl);
  return out.replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n');
}

/**
 * Checks if a 1x1 table is actually a styled code block or callout box
 * (used by Google Docs Code Blocks building block and many Markdown-to-Docs converters!).
 */
function tryConvertSpecialTable(tableEl, inheritedMarks, ctx) {
  const rows = Array.from(tableEl.querySelectorAll('tr'));
  if (rows.length !== 1) return null;
  const cells = Array.from(rows[0].children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
  if (cells.length !== 1) return null;

  const cell = cells[0];
  const cellStyle = parseInlineStyle(cell.getAttribute('style') || '');

  // Check if all non-empty text spans inside are monospace -> Code Block!
  const textContent = (cell.textContent || '').trim();
  if (!textContent) return null;

  const hasPre = Boolean(cell.querySelector('pre'));
  const cellFontMono = MONOSPACE_FONT_RE.test(cellStyle['font-family'] || '');
  const isAllTextMonospace = checkAllTextNodesMonospace(cell);

  if (hasPre || cellFontMono || isAllTextMonospace) {
    ctx.fixes.push('converted monospace table box to code block');
    return createCodeBlock(extractTableCellCodeText(cell), '');
  }

  // Check if 1x1 table with prominent left border and no other visible borders -> Blockquote!
  if (cellStyle['border-left'] && !cellStyle['border-left'].includes('none') && !cellStyle['border-left'].startsWith('0')) {
    const hasTop = cellStyle['border-top'] && !cellStyle['border-top'].includes('none') && !cellStyle['border-top'].startsWith('0');
    const hasRight = cellStyle['border-right'] && !cellStyle['border-right'].includes('none') && !cellStyle['border-right'].startsWith('0');
    if (!hasTop && !hasRight) {
      const innerBlocks = convertChildrenToBlocks(cell, inheritedMarks, ctx);
      if (innerBlocks.length > 0) {
        return createBlockquote(innerBlocks);
      }
    }
  }

  return null;
}

function checkAllTextNodesMonospace(rootEl) {
  let totalNonEmpty = 0;
  let monoNonEmpty = 0;

  function hasMonoAncestor(node) {
    let cur = node.parentNode;
    while (cur && cur !== rootEl.parentNode) {
      if (cur.nodeType === 1) {
        if (cur.tagName === 'CODE' || cur.tagName === 'PRE' || cur.tagName === 'TT') {
          return true;
        }
        const st = parseInlineStyle(cur.getAttribute('style') || '');
        if (st['font-family'] && MONOSPACE_FONT_RE.test(st['font-family'])) {
          return true;
        }
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function walk(node) {
    if (node.nodeType === 3) {
      if ((node.nodeValue || '').trim().length > 0) {
        totalNonEmpty += 1;
        if (hasMonoAncestor(node)) monoNonEmpty += 1;
      }
      return;
    }
    if (node.nodeType === 1 && !SKIP_TAGS.has(node.tagName)) {
      for (const child of node.childNodes) walk(child);
    }
  }

  walk(rootEl);
  return totalNonEmpty > 0 && monoNonEmpty / totalNonEmpty >= 0.85;
}

function extractTableCellCodeText(cellEl) {
  const pre = cellEl.querySelector('pre');
  if (pre) return extractPreText(pre);

  const lines = [];
  const paragraphs = Array.from(cellEl.querySelectorAll(':scope > p, :scope > div'));
  if (paragraphs.length > 0) {
    for (const p of paragraphs) {
      lines.push(extractPreText(p));
    }
    return lines.join('\n');
  }
  return extractPreText(cellEl);
}

/**
 * Converts child nodes of a block container into an array of Canonical BlockNodes.
 */
function convertChildrenToBlocks(container, inheritedMarks, ctx) {
  const blocks = [];
  let inlineBuffer = [];
  let pendingBlankBefore = false;

  const flushInlineBuffer = () => {
    const compacted = compactInlines(inlineBuffer);
    inlineBuffer = [];
    if (!isBlankInlines(compacted)) {
      blocks.push(createParagraph(compacted, { blankBefore: pendingBlankBefore }));
      pendingBlankBefore = false;
    }
  };

  const childNodes = Array.from(container.childNodes);
  let i = 0;

  while (i < childNodes.length) {
    const node = childNodes[i];

    // Text node
    if (node.nodeType === 3) {
      const val = normalizeHtmlTextNode(node.nodeValue);
      if (val) {
        inlineBuffer.push(createText(val, inheritedMarks));
      }
      i += 1;
      continue;
    }

    // Non-element node (comments, etc.)
    if (node.nodeType !== 1) {
      i += 1;
      continue;
    }

    const tag = node.tagName;
    if (SKIP_TAGS.has(tag)) {
      i += 1;
      continue;
    }

    // Slack paragraph break span (`<span class="c-mrkdwn__br" data-stringify-type="paragraph-break">`)
    if (
      tag === 'SPAN' &&
      (node.classList?.contains('c-mrkdwn__br') ||
        node.getAttribute('data-stringify-type') === 'paragraph-break')
    ) {
      flushInlineBuffer();
      pendingBlankBefore = true;
      i += 1;
      continue;
    }

    // Inline elements stay in inlineBuffer UNLESS they wrap block elements (e.g. Claude VS Code wraps
    // entire `<p>/<h2>/<ul>` markdown output inside `<span class="root_-...">`!).
    if (!BLOCK_TAGS.has(tag)) {
      if (hasBlockDescendant(node)) {
        flushInlineBuffer();
        const spanMarks = extractElementMarks(node, inheritedMarks);
        const innerBlocks = convertChildrenToBlocks(node, spanMarks, ctx);
        if (innerBlocks.length > 0 && pendingBlankBefore && innerBlocks[0].type === 'paragraph') {
          innerBlocks[0].meta = { ...innerBlocks[0].meta, blankBefore: true };
        }
        blocks.push(...innerBlocks);
        pendingBlankBefore = false;
      } else {
        inlineBuffer.push(...convertInlineNode(node, inheritedMarks, ctx));
      }
      i += 1;
      continue;
    }

    // We hit a block element -> flush accumulated inline nodes first
    flushInlineBuffer();

    // Microsoft Word `MsoListParagraph` run -> reconstruct real nested lists!
    if (isWordListParagraph(node)) {
      const wordEntries = [];
      let cursor = i;
      while (cursor < childNodes.length) {
        const nextIdx = nextNonWhitespaceSiblingIndex(childNodes, cursor);
        if (nextIdx >= childNodes.length) {
          cursor = nextIdx;
          break;
        }
        const cand = childNodes[nextIdx];
        if (cand.nodeType !== 1 || !isWordListParagraph(cand)) break;
        wordEntries.push(parseWordListParagraph(cand, inheritedMarks, ctx));
        cursor = nextIdx + 1;
      }
      i = cursor;
      ctx.fixes.push('reconstructed MS Word list structure');
      blocks.push(...buildNestedListsFromFlatItems(wordEntries));
      pendingBlankBefore = false;
      continue;
    }

    // Consecutive Gmail / contenteditable simple line `<div>`s!
    // `<div>Line 1</div><div>Line 2</div>` -> same paragraph with explicit `line_break`!
    // `<div><br></div>` -> paragraph separator (blankBefore = true)!
    if (isSimpleLineDiv(node)) {
      const divGroupInlines = [];
      let groupBlankBefore = pendingBlankBefore;
      pendingBlankBefore = false;
      let cursor = i;

      while (cursor < childNodes.length) {
        const nextIdx = nextNonWhitespaceSiblingIndex(childNodes, cursor);
        if (nextIdx >= childNodes.length) {
          cursor = nextIdx;
          break;
        }
        const divEl = childNodes[nextIdx];
        if (divEl.nodeType !== 1 || !isSimpleLineDiv(divEl)) break;

        if (isEmptySpacerElement(divEl)) {
          if (divGroupInlines.length > 0) {
            blocks.push(
              createParagraph(compactInlines(divGroupInlines), { blankBefore: groupBlankBefore })
            );
            divGroupInlines.length = 0;
          }
          groupBlankBefore = true;
          pendingBlankBefore = true;
        } else {
          const lineMarks = extractElementMarks(divEl, inheritedMarks);
          const lineInlines = convertChildrenToInlines(divEl, lineMarks, ctx);
          if (!isBlankInlines(lineInlines)) {
            if (divGroupInlines.length > 0) {
              divGroupInlines.push(createLineBreak(true));
            }
            divGroupInlines.push(...lineInlines);
          }
        }
        cursor = nextIdx + 1;
      }

      i = cursor;
      if (divGroupInlines.length > 0) {
        blocks.push(
          createParagraph(compactInlines(divGroupInlines), { blankBefore: groupBlankBefore })
        );
        pendingBlankBefore = false;
      }
      continue;
    }

    // Empty spacer paragraph `<p><br></p>` or `<p>&nbsp;</p>`
    if (isEmptySpacerElement(node)) {
      if (ctx.preserveEmptyParagraphs && node.tagName === 'P') {
        blocks.push(createParagraph([], { explicitBlank: true }));
      }
      pendingBlankBefore = true;
      i += 1;
      continue;
    }

    // Headings H1-H6
    if (/^H[1-6]$/.test(tag)) {
      const level = parseInt(tag[1], 10);
      // Guard against Chromium `contenteditable` merging a <p> into a deleted <h1>-<h6>:
      // Chrome wraps the merged paragraph text in `<span style="font-size: 15px; font-weight: 400;">`
      // inside the leftover heading tag. Demote it cleanly back to a paragraph!
      if (ctx.fromEditablePreview && isChromeDemotedHeading(node)) {
        const pInlines = convertChildrenToInlines(node, inheritedMarks, ctx);
        if (!isBlankInlines(pInlines)) {
          blocks.push(createParagraph(pInlines, { blankBefore: pendingBlankBefore }));
        }
        pendingBlankBefore = false;
        i += 1;
        continue;
      }

      // Do not propagate bold mark on headings (headings are semantically bold already)
      const hMarks = { ...inheritedMarks };
      delete hMarks.bold;
      const inlines = convertChildrenToInlines(node, hMarks, ctx);
      if (!isBlankInlines(inlines)) {
        blocks.push(createHeading(level, inlines));
      }
      pendingBlankBefore = false;
      i += 1;
      continue;
    }

    // Horizontal rule
    if (tag === 'HR') {
      blocks.push(createHorizontalRule());
      pendingBlankBefore = false;
      i += 1;
      continue;
    }

    // Preformatted code block
    if (tag === 'PRE') {
      const code = extractPreText(node);
      const lang = extractCodeLanguage(node);
      blocks.push(createCodeBlock(code, lang));
      pendingBlankBefore = false;
      i += 1;
      continue;
    }

    // Code block wrapper DIV (Claude/Antigravity/GitHub header + pre)
    if (tag === 'DIV') {
      // Slack pre block
      if (node.classList?.contains('c-mrkdwn__pre')) {
        blocks.push(createCodeBlock(extractPreText(node), ''));
        pendingBlankBefore = false;
        i += 1;
        continue;
      }
      // Slack blockquote div
      if (node.classList?.contains('c-mrkdwn__quote')) {
        const inner = convertChildrenToBlocks(node, inheritedMarks, ctx);
        if (inner.length > 0) blocks.push(createBlockquote(inner));
        pendingBlankBefore = false;
        i += 1;
        continue;
      }

      const codeWrapper = tryExtractCodeBlockWrapper(node, ctx);
      if (codeWrapper) {
        blocks.push(codeWrapper);
        pendingBlankBefore = false;
        i += 1;
        continue;
      }

      // Generic container DIV -> recurse transparently!
      const divMarks = extractElementMarks(node, inheritedMarks);
      const innerBlocks = convertChildrenToBlocks(node, divMarks, ctx);
      if (innerBlocks.length > 0 && pendingBlankBefore && innerBlocks[0].type === 'paragraph') {
        innerBlocks[0].meta = { ...innerBlocks[0].meta, blankBefore: true };
      }
      blocks.push(...innerBlocks);
      pendingBlankBefore = false;
      i += 1;
      continue;
    }

    // Blockquote
    if (tag === 'BLOCKQUOTE') {
      const inner = convertChildrenToBlocks(node, inheritedMarks, ctx);
      if (inner.length > 0) {
        blocks.push(createBlockquote(inner));
      }
      pendingBlankBefore = false;
      i += 1;
      continue;
    }

    // Lists (UL / OL) — including consecutive sibling Slack/Google Docs lists with `data-stringify-indent` or `aria-level`
    if (tag === 'UL' || tag === 'OL') {
      const flatEntries = [];
      let usesFlatIndent = false;
      let j = i;

      while (j < childNodes.length) {
        const nextIdx = nextNonWhitespaceSiblingIndex(childNodes, j);
        if (nextIdx >= childNodes.length) break;
        const listEl = childNodes[nextIdx];
        if (listEl.nodeType !== 1 || (listEl.tagName !== 'UL' && listEl.tagName !== 'OL')) {
          break;
        }
        const listIndentAttr = listEl.getAttribute('data-stringify-indent');
        const hasQlOrAria =
          listIndentAttr !== null ||
          Boolean(listEl.querySelector(':scope > li[aria-level], :scope > li[class*="ql-indent-"]'));
        if (hasQlOrAria) usesFlatIndent = true;

        const ordered = listEl.tagName === 'OL';
        const baseIndent = listIndentAttr !== null ? parseInt(listIndentAttr, 10) || 0 : 0;

        for (const li of Array.from(listEl.children)) {
          if (li.tagName !== 'LI') continue;
          const itemIndent = getListItemIndent(li, baseIndent);
          if (itemIndent > 0) usesFlatIndent = true;
          flatEntries.push({
            ordered,
            indent: itemIndent,
            liEl: li,
          });
        }
        j = nextIdx + 1;
      }

      // If Slack/Quill/Docs used flat lists with `data-stringify-indent`, `ql-indent-*`, or `aria-level`
      // across multiple sibling lists (without nested DOM <ul>s inside <li>), reconstruct cleanly!
      const hasDomSublist = flatEntries.some((e) => e.liEl.querySelector('ul, ol'));
      if (usesFlatIndent && !hasDomSublist) {
        const mapped = flatEntries.map((entry) => {
          const parsedItem = parseListItemElement(entry.liEl, inheritedMarks, ctx);
          return {
            ordered: entry.ordered,
            indent: entry.indent,
            checked: parsedItem.checked,
            children: parsedItem.children,
          };
        });
        blocks.push(...buildNestedListsFromFlatItems(mapped));
        i = j;
      } else {
        // Standard hierarchical DOM list
        blocks.push(parseListElement(node, inheritedMarks, ctx));
        i += 1;
      }
      pendingBlankBefore = false;
      continue;
    }

    // Tables
    if (tag === 'TABLE') {
      const special = tryConvertSpecialTable(node, inheritedMarks, ctx);
      if (special) {
        blocks.push(special);
      } else {
        const tbl = parseTableElement(node, inheritedMarks, ctx);
        if (tbl) blocks.push(tbl);
      }
      pendingBlankBefore = false;
      i += 1;
      continue;
    }

    // Paragraph `<p>`
    if (tag === 'P') {
      const pStyle = parseInlineStyle(node.getAttribute('style') || '');
      const pMarks = extractElementMarks(node, inheritedMarks);
      const inlines = convertChildrenToInlines(node, pMarks, ctx);

      if (!isBlankInlines(inlines)) {
        // Detect Google Docs simulated blockquote (`margin-left: 36pt` + border-left or italic quote)
        const marginLeftPt = parsePtOrPx(pStyle['margin-left'] || pStyle['padding-left'] || '');
        const hasLeftBorder =
          pStyle['border-left'] &&
          !pStyle['border-left'].includes('none') &&
          !pStyle['border-left'].startsWith('0');
        if (hasLeftBorder && marginLeftPt >= 12) {
          blocks.push(createBlockquote([createParagraph(inlines)]));
        } else {
          blocks.push(createParagraph(inlines, { blankBefore: pendingBlankBefore }));
        }
      }
      pendingBlankBefore = false;
      i += 1;
      continue;
    }

    // Any other block container (SECTION, ARTICLE, MAIN, HEADER, FOOTER, FIGURE, etc.)
    const nextMarks = extractElementMarks(node, inheritedMarks);
    blocks.push(...convertChildrenToBlocks(node, nextMarks, ctx));
    pendingBlankBefore = false;
    i += 1;
  }

  flushInlineBuffer();
  return blocks;
}

function getListItemIndent(liEl, fallbackIndent = 0) {
  const ariaLevel = liEl.getAttribute('aria-level');
  if (ariaLevel) {
    const lvl = parseInt(ariaLevel, 10);
    if (!Number.isNaN(lvl) && lvl >= 1) return lvl - 1;
  }
  const cls = String(liEl.getAttribute('class') || '');
  const qlMatch = cls.match(/ql-indent-(\d+)/);
  if (qlMatch) return parseInt(qlMatch[1], 10);
  return fallbackIndent;
}

function parseListElement(listEl, inheritedMarks, ctx) {
  const ordered = listEl.tagName === 'OL';
  const startAttr = parseInt(listEl.getAttribute('start') || '1', 10);
  const start = !Number.isNaN(startAttr) && startAttr > 0 ? startAttr : 1;
  const items = [];
  let hasMultiParagraphItem = false;

  for (const child of Array.from(listEl.children)) {
    if (child.tagName === 'LI') {
      const item = parseListItemElement(child, inheritedMarks, ctx);
      const paraCount = item.children.filter((b) => b.type === 'paragraph').length;
      if (paraCount > 1) hasMultiParagraphItem = true;
      items.push(item);
    } else if (child.tagName === 'UL' || child.tagName === 'OL') {
      // Malformed HTML (Google Docs often puts nested `<ul>` as a direct child of parent `<ul>` instead of inside the preceding `<li>`!)
      const nestedList = parseListElement(child, inheritedMarks, ctx);
      if (items.length > 0) {
        items[items.length - 1].children.push(nestedList);
      } else {
        items.push(createListItem([nestedList]));
      }
    }
  }

  return createList(ordered, items, { start, tight: !hasMultiParagraphItem });
}

function parseListItemElement(liEl, inheritedMarks, ctx) {
  let checked = null;

  // Check for task list checkbox (`<input type="checkbox">` or `aria-checked`)
  const checkbox = liEl.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
  if (checkbox) {
    checked = Boolean(checkbox.hasAttribute('checked') || checkbox.checked);
    checkbox.remove();
  } else if (liEl.hasAttribute('aria-checked')) {
    checked = liEl.getAttribute('aria-checked') === 'true';
  }

  const itemMarks = extractElementMarks(liEl, inheritedMarks);
  const children = convertChildrenToBlocks(liEl, itemMarks, ctx);

  // Check for Unicode checkbox prefixes (Google Docs / Notion checklists)
  if (checked === null && children[0]?.type === 'paragraph' && children[0].children[0]?.type === 'text') {
    const firstTxt = children[0].children[0].value;
    if (/^[☐□]\s*/.test(firstTxt)) {
      checked = false;
      children[0].children[0].value = firstTxt.replace(/^[☐□]\s*/, '');
    } else if (/^[☑✓✔✅]\s*/.test(firstTxt)) {
      checked = true;
      children[0].children[0].value = firstTxt.replace(/^[☑✓✔✅]\s*/, '');
    }
  }

  return createListItem(children, { checked });
}

function parseTableElement(tableEl, inheritedMarks, ctx) {
  const allTrs = Array.from(tableEl.querySelectorAll('tr'));
  if (allTrs.length === 0) return null;

  const parsedRows = [];
  for (const tr of allTrs) {
    // Only take TRs belonging to THIS table (not nested sub-tables)
    if (tr.closest('table') !== tableEl) continue;
    const cellEls = Array.from(tr.children).filter(
      (c) => c.tagName === 'TH' || c.tagName === 'TD'
    );
    if (cellEls.length === 0) continue;

    const cells = cellEls.map((cellEl) => {
      const isTh = cellEl.tagName === 'TH' || Boolean(cellEl.closest('thead'));
      const cellMarks = extractElementMarks(cellEl, inheritedMarks);
      if (isTh) delete cellMarks.bold;
      const inlines = convertChildrenToInlines(cellEl, cellMarks, ctx);
      const style = parseInlineStyle(cellEl.getAttribute('style') || '');
      const align = (cellEl.getAttribute('align') || style['text-align'] || '').toLowerCase();
      return {
        node: createTableCell(inlines, isTh),
        align: align === 'left' || align === 'center' || align === 'right' ? align : null,
      };
    });

    parsedRows.push({
      isHeader: cells.every((c) => c.node.header) || Boolean(tr.closest('thead')),
      cells,
    });
  }

  if (parsedRows.length === 0) return null;

  const colCount = Math.max(...parsedRows.map((r) => r.cells.length));
  const alignments = Array.from({ length: colCount }, (_, idx) => {
    for (const r of parsedRows) {
      if (r.cells[idx]?.align) return r.cells[idx].align;
    }
    return null;
  });

  const padRow = (row, isHeader) =>
    createTableRow(
      Array.from({ length: colCount }, (_, idx) =>
        row.cells[idx] ? row.cells[idx].node : createTableCell([], isHeader)
      )
    );

  // If first row is header (or if table has >=2 rows and no explicit thead, promote row 0 for GFM parity?
  // Better: promote row 0 if `isHeader`, otherwise keep header null unless only explicit headers exist)
  let header = null;
  let startIdx = 0;
  if (parsedRows[0].isHeader) {
    header = padRow(parsedRows[0], true);
    startIdx = 1;
  }

  const bodyRows = parsedRows.slice(startIdx).map((r) => padRow(r, false));
  return createTable(header, bodyRows, alignments);
}

/**
 * Converts children of an element into a flat array of InlineNodes.
 */
function convertChildrenToInlines(el, inheritedMarks, ctx) {
  const out = [];
  for (const child of Array.from(el.childNodes)) {
    out.push(...convertInlineNode(child, inheritedMarks, ctx));
  }
  return compactInlines(out);
}

function convertInlineNode(node, inheritedMarks, ctx) {
  if (node.nodeType === 3) {
    const val = normalizeHtmlTextNode(node.nodeValue);
    return val ? [createText(val, inheritedMarks)] : [];
  }
  if (node.nodeType !== 1) return [];

  const tag = node.tagName;
  if (SKIP_TAGS.has(tag)) return [];

  if (tag === 'BR') {
    return [createLineBreak(true)];
  }

  if (tag === 'IMG') {
    // Slack emojis render as `<img data-stringify-emoji=":rocket:" alt="🚀">`
    const slackEmoji = node.getAttribute('data-stringify-emoji') || node.getAttribute('alt') || '';
    if (node.hasAttribute('data-stringify-emoji') || node.classList?.contains('c-emoji__image')) {
      return slackEmoji ? [createText(slackEmoji, inheritedMarks)] : [];
    }
    const src = node.getAttribute('src') || '';
    const alt = node.getAttribute('alt') || '';
    const title = node.getAttribute('title') || '';
    if (!src) return alt ? [createText(alt, inheritedMarks)] : [];
    return [createImage(src, alt, title)];
  }

  if (tag === 'A') {
    const href = (node.getAttribute('href') || '').trim();
    const title = (node.getAttribute('title') || '').trim();
    const linkMarks = extractElementMarks(node, inheritedMarks);
    delete linkMarks.underline;
    const children = convertChildrenToInlines(node, linkMarks, ctx);
    if (!href || /^javascript:/i.test(href)) {
      return children;
    }
    if (/^(?:vscode-webview|vscode-file):/i.test(href)) {
      ctx.fixes.push('unwrapped internal VS Code webview link');
      return children;
    }
    return [createLink(href, children.length > 0 ? children : [createText(href)], title)];
  }

  // Slack paragraph break span inside inline context
  if (
    tag === 'SPAN' &&
    (node.classList?.contains('c-mrkdwn__br') ||
      node.getAttribute('data-stringify-type') === 'paragraph-break')
  ) {
    return [createLineBreak(true)];
  }

  const nextMarks = extractElementMarks(node, inheritedMarks);
  const inner = convertChildrenToInlines(node, nextMarks, ctx);

  // If a block element appears inside an inline context (e.g. `<p>` inside `<td>`), insert line break between blocks
  if (BLOCK_TAGS.has(tag) && inner.length > 0) {
    return [...inner, createLineBreak(true)];
  }

  return inner;
}

/**
 * Collapses HTML source formatting newlines/tabs inside normal text nodes into single spaces,
 * matching standard HTML rendering (while preserving actual non-empty spaces!).
 */
function normalizeHtmlTextNode(str = '') {
  if (!str) return '';
  // Collapse runs of whitespace containing newlines into a single space
  const collapsed = str.replace(/[ \t\r\n]+/g, ' ');
  return collapsed;
}

function isWordListParagraph(el) {
  if (!el || el.tagName !== 'P') return false;
  const cls = String(el.getAttribute('class') || '');
  const style = String(el.getAttribute('style') || '');
  return /MsoListParagraph/i.test(cls) || /mso-list:/i.test(style);
}

function parseWordListParagraph(pEl, inheritedMarks, ctx) {
  const style = String(pEl.getAttribute('style') || '');
  const lvlMatch = style.match(/level(\d+)/i);
  const indent = lvlMatch ? Math.max(0, parseInt(lvlMatch[1], 10) - 1) : 0;

  // Word puts the bullet/number marker in a `mso-list:Ignore` span; detect ordered vs unordered then strip it
  const clone = pEl.cloneNode(true);
  let ordered = false;
  const ignoreSpans = Array.from(clone.querySelectorAll('span[style*="mso-list:Ignore"], span[style*="mso-list: Ignore"]'));
  for (const sp of ignoreSpans) {
    const markerText = (sp.textContent || '').trim();
    if (/^\d+[.)]?$|^[a-zA-Z][.)]$|^[ivxlcdm]+[.)]$/i.test(markerText)) {
      ordered = true;
    }
    sp.remove();
  }

  const inlines = convertChildrenToInlines(clone, extractElementMarks(clone, inheritedMarks), ctx);
  // Strip stray leading bullet characters left if mso-list:Ignore wasn't present
  if (inlines[0]?.type === 'text') {
    inlines[0].value = inlines[0].value.replace(/^[·•o§\-]\s+/, '');
  }

  return {
    ordered,
    indent,
    inlines,
  };
}

function parsePtOrPx(val = '') {
  const m = String(val).match(/([\d.]+)\s*(pt|px|em|rem)?/i);
  if (!m) return 0;
  const num = parseFloat(m[1]);
  const unit = (m[2] || 'px').toLowerCase();
  if (unit === 'pt') return num;
  if (unit === 'em' || unit === 'rem') return num * 12;
  return num * 0.75;
}

/**
 * Post-processes blocks parsed from HTML:
 * - Promotes consecutive 100%-monospace paragraphs (e.g., code pasted from Google Docs without a box)
 *   into a single clean `code_block` when 2+ consecutive paragraphs are pure monospace!
 * - Cleans stray trailing `<br>` inside table cells.
 */
function postProcessBlocks(blocks, ctx) {
  const out = [];
  let i = 0;

  while (i < blocks.length) {
    const block = blocks[i];

    // Check for consecutive pure-monospace paragraphs (Google Docs code snippets)
    if (isPureMonospaceParagraph(block)) {
      const monoRun = [block];
      let j = i + 1;
      while (j < blocks.length && isPureMonospaceParagraph(blocks[j])) {
        monoRun.push(blocks[j]);
        j += 1;
      }
      if (monoRun.length >= 2) {
        const codeLines = monoRun.map((p) => inlinesToPlainText(p.children));
        ctx.fixes.push('grouped monospace lines into code block');
        out.push(createCodeBlock(codeLines.join('\n'), ''));
        i = j;
        continue;
      }
    }

    out.push(block);
    i += 1;
  }

  return out;
}

function isPureMonospaceParagraph(block) {
  if (!block || block.type !== 'paragraph' || !block.children || block.children.length === 0) {
    return false;
  }
  let hasText = false;
  for (const node of block.children) {
    if (node.type === 'line_break') continue;
    if (node.type !== 'text') return false;
    if (!node.value.trim()) continue;
    hasText = true;
    if (!node.marks?.code) return false;
  }
  return hasText;
}
