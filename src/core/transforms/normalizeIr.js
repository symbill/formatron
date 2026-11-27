/**
 * Post-Parse Canonical IR Transformations.
 *
 * Applies user-controllable, non-destructive transformations on the canonical IR:
 * - Newline mode: 'auto' | 'paragraphs' | 'compact' | 'reflow'
 * - Strip theme/dark-mode colors & backgrounds (or preserve explicit colors)
 * - Tight lists (unwrap single <p> inside <li>)
 * - Collapse redundant empty paragraphs / blank lines
 * - Preserve vs strip underline
 * - Auto-link bare URLs
 * - Normalize smart quotes / invisible zero-width chars
 */

import {
  cloneIr,
  compactInlines,
  createDocument,
  createLineBreak,
  createLink,
  createParagraph,
  createText,
  isBlankInlines,
  normalizeMarks,
} from '../ir.js';

export const DEFAULT_OPTIONS = {
  inputMode: 'auto', // 'auto' | 'html' | 'markdown' | 'plain'
  newlineMode: 'auto', // 'auto' | 'paragraphs' | 'compact' | 'reflow'
  stripThemeColors: true, // removes theme/dark-mode colors & backgrounds
  preserveColors: false, // keeps non-default highlight/text colors when stripThemeColors is false
  tightLists: true, // unwraps single <p> inside <li>
  collapseBlankLines: true, // collapses duplicate blank spacers
  unwrapTerminal: 'auto', // 'auto' | true | false
  stripUiChrome: true, // removes "Copy code" buttons, header anchors, KaTeX dupes
  preserveUnderline: true,
  autoLinkUrls: true,
  straightenQuotes: false,
  slackHeadingStyle: 'bold', // 'bold' | 'caps-bold'
};

/**
 * Determines whether a CSS color looks like a default theme foreground/background
 * (pure black, near-black, pure white, VS Code dark-mode grays, Google Docs default black).
 */
export function isDefaultOrThemeColor(colorStr = '', isBg = false) {
  if (!colorStr) return true;
  const c = colorStr.trim().toLowerCase();
  if (
    c === 'transparent' ||
    c === 'inherit' ||
    c === 'initial' ||
    c === 'currentcolor' ||
    c === 'unset' ||
    c === 'none' ||
    c === 'windowtext' ||
    c === 'canvastext'
  ) {
    return true;
  }

  const rgb = parseColorToRgb(c);
  if (!rgb) return false;
  const [r, g, b, a] = rgb;
  if (a !== undefined && a < 0.05) return true;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max === 0 ? 0 : (max - min) / max;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  // Neutral grayscale colors (black, dark gray, light gray, white) are almost always theme colors
  if (saturation < 0.12) {
    if (isBg) {
      // Any white, near-white, dark-mode charcoal (#1e1e1e, #0d1117, #252526), or black background
      return luminance > 0.9 || luminance < 0.28;
    }
    // Any black, near-black, or dark-mode light gray foreground (#d4d4d4, #cccccc, #e5e7eb, #fff)
    return luminance < 0.32 || luminance > 0.72;
  }

  // Common dark-mode slate/navy backgrounds (GitHub dark #0d1117, Tailwind slate-900 #0f172a, Slack dark #1a1d21)
  if (isBg && luminance < 0.22) {
    return true;
  }

  return false;
}

export function parseColorToRgb(colorStr = '') {
  const c = String(colorStr).trim().toLowerCase();

  // #rgb or #rrggbb or #rrggbbaa
  const hexMatch = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
        1,
      ];
    }
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return [r, g, b, a];
  }

  // rgb(r, g, b) or rgba(r, g, b, a) or rgb(r g b / a)
  const rgbMatch = c.match(
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/
  );
  if (rgbMatch) {
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      a = rgbMatch[4].endsWith('%')
        ? parseFloat(rgbMatch[4]) / 100
        : parseFloat(rgbMatch[4]);
    }
    return [
      Number(rgbMatch[1]),
      Number(rgbMatch[2]),
      Number(rgbMatch[3]),
      a,
    ];
  }

  const named = {
    black: [0, 0, 0, 1],
    white: [255, 255, 255, 1],
    gray: [128, 128, 128, 1],
    grey: [128, 128, 128, 1],
    silver: [192, 192, 192, 1],
  };
  return named[c] || null;
}

const URL_REGEX = /\b(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)/g;

function cleanTextValue(str, options) {
  // Remove invisible garbage characters commonly leaked by Docs/Word/PDF/webviews
  let out = String(str || '')
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, '') // zero-width space / BOM
    .replace(/\u00A0/g, ' '); // normalize NBSP in prose (code blocks stay untouched)

  if (options.straightenQuotes) {
    out = out
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/\u2013/g, '-')
      .replace(/\u2014/g, '--')
      .replace(/\u2026/g, '...');
  }
  return out;
}

function autoLinkInlines(inlines) {
  const result = [];
  for (const node of inlines) {
    if (node.type !== 'text' || node.marks?.code) {
      result.push(node);
      continue;
    }

    const text = node.value;
    URL_REGEX.lastIndex = 0;
    let lastIndex = 0;
    let match;
    let matchedAny = false;

    while ((match = URL_REGEX.exec(text)) !== null) {
      matchedAny = true;
      let url = match[1];
      // Trim trailing sentence punctuation not part of URL
      let trailing = '';
      while (/[.,;:!?]$/.test(url)) {
        trailing = url.slice(-1) + trailing;
        url = url.slice(0, -1);
      }
      if (match.index > lastIndex) {
        result.push(createText(text.slice(lastIndex, match.index), node.marks));
      }
      result.push(createLink(url, [createText(url, node.marks)]));
      if (trailing) {
        result.push(createText(trailing, node.marks));
      }
      lastIndex = match.index + match[1].length;
    }

    if (!matchedAny) {
      result.push(node);
    } else if (lastIndex < text.length) {
      result.push(createText(text.slice(lastIndex), node.marks));
    }
  }
  return result;
}

function normalizeInlines(inlines, options, fixes) {
  let out = [];
  for (const node of inlines || []) {
    if (!node) continue;
    if (node.type === 'text') {
      const marks = normalizeMarks(node.marks);
      if (options.stripThemeColors) {
        if (marks.color && (!options.preserveColors || isDefaultOrThemeColor(marks.color, false))) {
          delete marks.color;
          fixes.add('stripped theme text colors');
        }
        if (marks.bgColor && (!options.preserveColors || isDefaultOrThemeColor(marks.bgColor, true))) {
          delete marks.bgColor;
          fixes.add('stripped background colors');
        }
      }
      if (!options.preserveUnderline && marks.underline) {
        delete marks.underline;
      }

      const cleanedVal = marks.code ? node.value.replace(/[\u200B\uFEFF]/g, '') : cleanTextValue(node.value, options);
      if (cleanedVal.length > 0) {
        out.push(createText(cleanedVal, marks));
      }
    } else if (node.type === 'link') {
      const children = normalizeInlines(node.children, options, fixes);
      if (children.length > 0) {
        // Strip redundant underline on links (links are underlined by default in apps)
        const cleanChildren = children.map((c) => {
          if (c.type === 'text' && c.marks?.underline) {
            const nextMarks = { ...c.marks };
            delete nextMarks.underline;
            return createText(c.value, nextMarks);
          }
          return c;
        });
        out.push(createLink(node.href, cleanChildren, node.title));
      }
    } else {
      out.push(node);
    }
  }

  if (options.autoLinkUrls) {
    out = autoLinkInlines(out);
  }

  return collapseAdjacentProseSpaces(compactInlines(out));
}

/**
 * Collapses HTML-style redundant adjacent spaces across inline formatting boundaries
 * (e.g. `Hello ` + `<strong> world </strong>` + ` next` -> `Hello **world** next`).
 */
function collapseAdjacentProseSpaces(inlines = []) {
  const result = [];
  for (let i = 0; i < inlines.length; i += 1) {
    const node = inlines[i];
    if (node.type === 'text' && !node.marks?.code) {
      let val = node.value;
      const prev = result[result.length - 1];
      if (prev && prev.type === 'text' && !prev.marks?.code && /[ \t]$/.test(prev.value) && /^[ \t]+/.test(val)) {
        val = val.replace(/^[ \t]+/, '');
      }
      // Also collapse trailing spaces before a line break
      const next = inlines[i + 1];
      if (next && next.type === 'line_break') {
        val = val.replace(/[ \t]+$/, '');
      }
      // Also strip leading spaces right after a line break
      if (prev && prev.type === 'line_break') {
        val = val.replace(/^[ \t]+/, '');
      }
      if (val.length > 0) {
        result.push(createText(val, node.marks));
      }
    } else {
      result.push(node);
    }
  }
  return compactInlines(result);
}

/**
 * Splits a paragraph containing `line_break` nodes into multiple separate paragraphs.
 */
function splitParagraphOnLineBreaks(paragraph) {
  const parts = [[]];
  for (const node of paragraph.children || []) {
    if (node.type === 'line_break') {
      parts.push([]);
    } else {
      parts[parts.length - 1].push(node);
    }
  }
  return parts
    .map((inlines) => trimEdgeWhitespaceInlines(inlines))
    .filter((inlines) => !isBlankInlines(inlines))
    .map((inlines) => createParagraph(inlines));
}

/**
 * Joins `line_break` nodes inside a paragraph into spaces (Reflow mode).
 */
function reflowParagraphLineBreaks(paragraph) {
  const out = [];
  const children = paragraph.children || [];
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    if (node.type === 'line_break') {
      const prev = out[out.length - 1];
      const next = children[i + 1];
      const prevEndsHyphen =
        prev && prev.type === 'text' && /[a-zA-Z]-$/.test(prev.value);
      const nextStartsLower =
        next && next.type === 'text' && /^[a-z]/.test(next.value);

      if (prevEndsHyphen && nextStartsLower) {
        // De-hyphenate wrapped words like "format-\nting" -> "formatting"
        prev.value = prev.value.slice(0, -1);
      } else {
        const needsSpace =
          prev &&
          prev.type === 'text' &&
          !/\s$/.test(prev.value) &&
          next &&
          (next.type !== 'text' || !/^\s/.test(next.value));
        if (needsSpace) {
          out.push(createText(' '));
        }
      }
    } else {
      out.push(node);
    }
  }
  return createParagraph(compactInlines(trimEdgeWhitespaceInlines(out)));
}

function trimEdgeWhitespaceInlines(inlines = [], opts = {}) {
  const arr = [...inlines];
  // Remove leading line breaks unless explicitly preserving blank lines / Shift-Enter edits
  if (!opts.preserveLeadingBreaks) {
    while (arr.length > 0 && arr[0].type === 'line_break') arr.shift();
  }
  while (arr.length > 0 && arr[arr.length - 1].type === 'line_break') arr.pop();

  if (arr.length > 0 && arr[0].type === 'text') {
    const trimmed = arr[0].value.replace(/^[ \t]+/, '');
    if (!trimmed) arr.shift();
    else arr[0] = createText(trimmed, arr[0].marks);
  }
  if (arr.length > 0 && arr[arr.length - 1].type === 'text') {
    const last = arr[arr.length - 1];
    const trimmed = last.value.replace(/[ \t]+$/, '');
    if (!trimmed) arr.pop();
    else arr[arr.length - 1] = createText(trimmed, last.marks);
  }
  return arr;
}

/**
 * Applies newline mode and block normalization recursively to a list of blocks.
 */
function normalizeBlocks(blocks, options, fixes, insideListItem = false) {
  const step1 = [];

  for (const block of blocks || []) {
    if (!block) continue;

    if (block.type === 'paragraph') {
      const normalizedInlines = trimEdgeWhitespaceInlines(
        normalizeInlines(block.children, options, fixes),
        { preserveLeadingBreaks: !options.collapseBlankLines }
      );
      if (isBlankInlines(normalizedInlines)) {
        if (options.collapseBlankLines) {
          fixes.add('collapsed empty spacer lines');
          // Mark that there was an intentional blank separator if needed for compact mode
          if (step1.length > 0) {
            step1[step1.length - 1]._blankAfter = true;
          }
          continue;
        }
        step1.push(createParagraph([]));
        continue;
      }

      const para = createParagraph(normalizedInlines, { ...block.meta });

      if (options.newlineMode === 'paragraphs') {
        const split = splitParagraphOnLineBreaks(para);
        if (split.length > 1) fixes.add('converted line breaks to paragraphs');
        step1.push(...split);
      } else if (options.newlineMode === 'reflow') {
        const hasBreaks = para.children.some((c) => c.type === 'line_break');
        if (hasBreaks) fixes.add('reflowed hard line breaks');
        step1.push(reflowParagraphLineBreaks(para));
      } else {
        step1.push(para);
      }
    } else if (block.type === 'heading') {
      const inlines = trimEdgeWhitespaceInlines(
        normalizeInlines(block.children, options, fixes)
      );
      if (!isBlankInlines(inlines)) {
        step1.push({ ...block, children: inlines });
      }
    } else if (block.type === 'list') {
      const normalizedItems = [];
      for (const item of block.items || []) {
        const itemChildren = normalizeBlocks(item.children, options, fixes, true);
        if (itemChildren.length > 0) {
          normalizedItems.push({ ...item, children: itemChildren });
        }
      }
      if (normalizedItems.length > 0) {
        const isTight =
          options.tightLists ||
          normalizedItems.every(
            (it) => it.children.filter((c) => c.type === 'paragraph').length <= 1
          );
        if (options.tightLists && block.tight === false) {
          fixes.add('tightened loose lists');
        }
        step1.push({
          ...block,
          tight: isTight,
          items: normalizedItems,
        });
      }
    } else if (block.type === 'blockquote') {
      const inner = normalizeBlocks(block.children, options, fixes, false);
      if (inner.length > 0) {
        step1.push({ ...block, children: inner });
      }
    } else if (block.type === 'table') {
      const header = block.header
        ? {
            ...block.header,
            cells: (block.header.cells || []).map((c) => ({
              ...c,
              children: trimEdgeWhitespaceInlines(
                normalizeInlines(c.children, options, fixes)
              ),
            })),
          }
        : null;
      const rows = (block.rows || []).map((r) => ({
        ...r,
        cells: (r.cells || []).map((c) => ({
          ...c,
          children: trimEdgeWhitespaceInlines(
            normalizeInlines(c.children, options, fixes)
          ),
        })),
      }));
      step1.push({ ...block, header, rows });
    } else if (block.type === 'code_block') {
      // Clean trailing blank lines inside code blocks while keeping internal blank lines
      const cleanedCode = String(block.code || '')
        .replace(/\r\n?/g, '\n')
        .replace(/^\n+|\n+$/g, '');
      step1.push({ ...block, code: cleanedCode });
    } else {
      step1.push(block);
    }
  }

  // Compact mode: merge consecutive paragraphs (unless separated by an explicit blank spacer)
  // into single paragraphs joined by `<br>` (line_break), eliminating unwanted double spacing!
  if (options.newlineMode === 'compact' && !insideListItem) {
    const compacted = [];
    for (const block of step1) {
      const prev = compacted[compacted.length - 1];
      if (
        block.type === 'paragraph' &&
        prev &&
        prev.type === 'paragraph' &&
        !prev._blankAfter &&
        !block.meta?.blankBefore
      ) {
        prev.children = compactInlines([
          ...prev.children,
          createLineBreak(true),
          ...block.children,
        ]);
        prev._blankAfter = block._blankAfter;
        fixes.add('compacted paragraph spacing');
      } else {
        compacted.push(block);
      }
    }
    return compacted.map(stripInternalFlags);
  }

  return step1.map(stripInternalFlags);
}

function stripInternalFlags(block) {
  if (!block || typeof block !== 'object') return block;
  if ('_blankAfter' in block) {
    const copy = { ...block };
    delete copy._blankAfter;
    return copy;
  }
  return block;
}

/**
 * Normalizes a Document IR according to options and returns { doc, fixes }.
 */
export function normalizeIr(inputDoc, userOptions = {}, initialFixes = []) {
  const options = { ...DEFAULT_OPTIONS, ...userOptions };
  const fixes = new Set(initialFixes);
  const cloned = cloneIr(inputDoc || createDocument([]));
  const normalizedChildren = normalizeBlocks(cloned.children || [], options, fixes, false);
  return {
    doc: createDocument(normalizedChildren),
    fixes: Array.from(fixes),
  };
}
