/**
 * Canonical Document Intermediate Representation (IR) for Formatron.
 *
 * Every input format (Google Docs HTML, Gmail HTML, Slack `slack/texty` Delta,
 * Slack HTML, VS Code editor/preview, Claude/Antigravity webviews & CLI,
 * Microsoft Word, raw GFM Markdown, plain text) is parsed into this single
 * semantic AST before normalization and target-specific serialization.
 */

export function createDocument(children = []) {
  return { type: 'document', children };
}

export function createParagraph(children = [], meta = {}) {
  return { type: 'paragraph', children, meta };
}

export function createHeading(level, children = []) {
  const clamped = Math.max(1, Math.min(6, Number(level) || 1));
  return { type: 'heading', level: clamped, children };
}

export function createList(ordered = false, items = [], options = {}) {
  return {
    type: 'list',
    ordered: Boolean(ordered),
    start: ordered ? (options.start || 1) : 1,
    tight: options.tight ?? true,
    items,
  };
}

export function createListItem(children = [], options = {}) {
  return {
    type: 'list_item',
    checked: options.checked === undefined ? null : options.checked,
    children,
  };
}

export function createCodeBlock(code = '', language = '') {
  return {
    type: 'code_block',
    language: (language || '').trim().toLowerCase(),
    code: String(code).replace(/\r\n?/g, '\n'),
  };
}

export function createBlockquote(children = []) {
  return { type: 'blockquote', children };
}

export function createTable(header = null, rows = [], alignments = []) {
  return {
    type: 'table',
    alignments,
    header,
    rows,
  };
}

export function createTableRow(cells = []) {
  return { type: 'table_row', cells };
}

export function createTableCell(children = [], header = false) {
  return { type: 'table_cell', header: Boolean(header), children };
}

export function createHorizontalRule() {
  return { type: 'horizontal_rule' };
}

export function createText(value = '', marks = {}) {
  const cleanMarks = normalizeMarks(marks);
  const node = { type: 'text', value: String(value) };
  if (Object.keys(cleanMarks).length > 0) {
    node.marks = cleanMarks;
  }
  return node;
}

export function createLink(href = '', children = [], title = '') {
  const node = { type: 'link', href: String(href || '').trim(), children };
  if (title) node.title = String(title);
  return node;
}

export function createLineBreak(hard = true) {
  return { type: 'line_break', hard: Boolean(hard) };
}

export function createImage(src = '', alt = '', title = '') {
  const node = {
    type: 'image',
    src: String(src || '').trim(),
    alt: String(alt || ''),
  };
  if (title) node.title = String(title);
  return node;
}

/**
 * Normalizes a marks object, omitting falsy/empty keys so comparisons are stable.
 */
export function normalizeMarks(marks = {}) {
  if (!marks || typeof marks !== 'object') return {};
  const out = {};
  if (marks.bold) out.bold = true;
  if (marks.italic) out.italic = true;
  if (marks.underline) out.underline = true;
  if (marks.strike) out.strike = true;
  if (marks.code) out.code = true;
  if (marks.sup) out.sup = true;
  if (marks.sub) out.sub = true;
  if (marks.color && typeof marks.color === 'string') out.color = marks.color;
  if (marks.bgColor && typeof marks.bgColor === 'string') out.bgColor = marks.bgColor;
  return out;
}

export function marksEqual(a = {}, b = {}) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * Merges adjacent text nodes with identical marks and strips empty text nodes.
 */
export function compactInlines(inlines = []) {
  const result = [];
  for (const node of inlines) {
    if (!node) continue;
    if (node.type === 'text') {
      if (!node.value) continue;
      const marks = normalizeMarks(node.marks);
      const prev = result[result.length - 1];
      if (prev && prev.type === 'text' && marksEqual(prev.marks || {}, marks)) {
        prev.value += node.value;
      } else {
        result.push(createText(node.value, marks));
      }
    } else if (node.type === 'link') {
      const children = compactInlines(node.children || []);
      if (children.length === 0) continue;
      result.push(createLink(node.href, children, node.title));
    } else {
      result.push(node);
    }
  }
  return result;
}

/**
 * Extracts plain text from an array of inline nodes.
 */
export function inlinesToPlainText(inlines = []) {
  let out = '';
  for (const node of inlines) {
    if (!node) continue;
    if (node.type === 'text') out += node.value;
    else if (node.type === 'line_break') out += '\n';
    else if (node.type === 'link') out += inlinesToPlainText(node.children);
    else if (node.type === 'image') out += node.alt || '';
  }
  return out;
}

/**
 * Checks if an array of inline nodes contains only whitespace (or is empty).
 */
export function isBlankInlines(inlines = []) {
  if (!inlines || inlines.length === 0) return true;
  for (const node of inlines) {
    if (!node) continue;
    if (node.type === 'image') return false;
    if (node.type === 'line_break') continue;
    if (node.type === 'link') {
      if (!isBlankInlines(node.children)) return false;
    } else if (node.type === 'text') {
      if (node.value.replace(/[\s\u00A0\u200B\uFEFF]+/g, '').length > 0) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Clones any IR node tree cleanly.
 */
export function cloneIr(node) {
  return structuredClone(node);
}

/**
 * Collects structural statistics about a Document IR for UI badges & diagnostics.
 */
export function inspectDocumentStats(doc) {
  const stats = {
    blocks: 0,
    paragraphs: 0,
    headings: 0,
    lists: 0,
    listItems: 0,
    maxListDepth: 0,
    codeBlocks: 0,
    blockquotes: 0,
    tables: 0,
    links: 0,
    lineBreaks: 0,
    words: 0,
    chars: 0,
  };

  function walkInlines(inlines = []) {
    for (const node of inlines) {
      if (!node) continue;
      if (node.type === 'text') {
        const txt = node.value || '';
        stats.chars += txt.length;
        const trimmed = txt.trim();
        if (trimmed) {
          stats.words += trimmed.split(/\s+/).length;
        }
      } else if (node.type === 'line_break') {
        stats.lineBreaks += 1;
      } else if (node.type === 'link') {
        stats.links += 1;
        walkInlines(node.children);
      }
    }
  }

  function walkBlocks(blocks = [], listDepth = 0) {
    for (const block of blocks) {
      if (!block) continue;
      stats.blocks += 1;
      switch (block.type) {
        case 'paragraph':
          stats.paragraphs += 1;
          walkInlines(block.children);
          break;
        case 'heading':
          stats.headings += 1;
          walkInlines(block.children);
          break;
        case 'list': {
          stats.lists += 1;
          const depth = listDepth + 1;
          if (depth > stats.maxListDepth) stats.maxListDepth = depth;
          for (const item of block.items || []) {
            stats.listItems += 1;
            walkBlocks(item.children || [], depth);
          }
          break;
        }
        case 'code_block':
          stats.codeBlocks += 1;
          stats.chars += (block.code || '').length;
          if ((block.code || '').trim()) {
            stats.words += block.code.trim().split(/\s+/).length;
          }
          break;
        case 'blockquote':
          stats.blockquotes += 1;
          walkBlocks(block.children || [], listDepth);
          break;
        case 'table':
          stats.tables += 1;
          if (block.header) {
            for (const c of block.header.cells || []) walkInlines(c.children);
          }
          for (const row of block.rows || []) {
            for (const c of row.cells || []) walkInlines(c.children);
          }
          break;
        default:
          break;
      }
    }
  }

  walkBlocks(doc?.children || [], 0);
  return stats;
}
