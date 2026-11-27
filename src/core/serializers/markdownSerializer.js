/**
 * Canonical IR -> Clean GFM Markdown Serializer.
 *
 * Produces exact, canonical GitHub-Flavored Markdown that faithfully reflects
 * what the user sees in Formatron (headings, bold, italic, strikethrough,
 * inline code, links, images, nested lists, task lists, blockquotes, fenced
 * code blocks, aligned GFM tables, horizontal rules, and explicit line breaks).
 */

import { inlinesToPlainText } from '../ir.js';

export function serializeToMarkdown(doc, options = {}) {
  if (!doc || !Array.isArray(doc.children)) return '';
  return joinTopLevelBlocks(doc.children, (block) => serializeBlock(block, 0, options));
}

function isEmptyParagraphBlock(block) {
  return Boolean(block && block.type === 'paragraph' && (!block.children || block.children.length === 0));
}

function joinTopLevelBlocks(children, renderFn) {
  const entries = [];
  let hasContent = false;
  for (const block of children) {
    if (isEmptyParagraphBlock(block)) {
      entries.push({ empty: true, text: '' });
    } else {
      const text = renderFn(block);
      if (text !== null && text !== '') {
        hasContent = true;
        entries.push({ empty: false, text });
      }
    }
  }
  if (!hasContent) return '';

  let out = '';
  let idx = 0;

  // Leading empty paragraphs -> 1 leading `\n` each (`[EMPTY, "test"]` -> `"\ntest"`)
  while (idx < entries.length && entries[idx].empty) {
    out += '\n';
    idx += 1;
  }

  let pendingBlanks = 0;
  let emittedAny = false;

  for (; idx < entries.length; idx += 1) {
    if (entries[idx].empty) {
      pendingBlanks += 1;
      continue;
    }
    if (emittedAny) {
      out += '\n\n' + '\n'.repeat(pendingBlanks);
    }
    out += entries[idx].text;
    emittedAny = true;
    pendingBlanks = 0;
  }

  if (pendingBlanks > 0) {
    out += '\n\n' + '\n'.repeat(pendingBlanks - 1);
  }

  return out;
}

function serializeBlock(block, depth = 0, options = {}) {
  if (!block) return '';

  switch (block.type) {
    case 'paragraph':
      return serializeInlines(block.children, { inTable: false });

    case 'heading': {
      const hashes = '#'.repeat(Math.max(1, Math.min(6, block.level || 1)));
      const content = serializeInlines(block.children, { inTable: false }).replace(/\n/g, ' ');
      return `${hashes} ${content}`.trimEnd();
    }

    case 'horizontal_rule':
      return '---';

    case 'code_block': {
      const code = String(block.code || '').replace(/\r\n?/g, '\n');
      const maxRun = findLongestBacktickRun(code);
      const fence = '`'.repeat(Math.max(3, maxRun + 1));
      const lang = (block.language || '').replace(/[^\w#+\-_.]/g, '');
      return `${fence}${lang}\n${code}\n${fence}`;
    }

    case 'blockquote': {
      const inner = (block.children || [])
        .map((child) => serializeBlock(child, depth, options))
        .filter(Boolean)
        .join('\n\n');
      if (!inner) return '';
      return inner
        .split('\n')
        .map((line) => (line.length > 0 ? `> ${line}` : '>'))
        .join('\n');
    }

    case 'list':
      return serializeList(block, depth, options);

    case 'table':
      return serializeTable(block);

    default:
      return '';
  }
}

function serializeList(listBlock, depth = 0, options = {}) {
  const indent = '  '.repeat(depth);
  const start = listBlock.ordered ? (listBlock.start || 1) : 1;
  const itemStrings = [];

  (listBlock.items || []).forEach((item, idx) => {
    const marker = listBlock.ordered ? `${start + idx}. ` : '- ';
    const taskPrefix =
      item.checked === true ? '[x] ' : item.checked === false ? '[ ] ' : '';
    const prefix = `${indent}${marker}${taskPrefix}`;
    const continuationIndent = ' '.repeat(indent.length + marker.length);

    const children = item.children || [];
    if (children.length === 0) {
      itemStrings.push(prefix.trimEnd());
      return;
    }

    const parts = [];
    children.forEach((child, cIdx) => {
      if (child.type === 'list') {
        parts.push(serializeList(child, depth + 1, options));
      } else {
        const rendered = serializeBlock(child, depth, options);
        if (!rendered) return;
        const lines = rendered.split('\n');
        if (cIdx === 0) {
          const first = `${prefix}${lines[0]}`;
          const rest = lines.slice(1).map((l) => (l ? `${continuationIndent}${l}` : ''));
          parts.push([first, ...rest].join('\n'));
        } else {
          const indented = lines.map((l) => (l ? `${continuationIndent}${l}` : '')).join('\n');
          parts.push(indented);
        }
      }
    });

    if (children[0]?.type === 'list') {
      itemStrings.push(`${prefix.trimEnd()}\n${parts.join('\n')}`);
    } else {
      const joiner = listBlock.tight === false ? '\n\n' : '\n';
      itemStrings.push(parts.join(joiner));
    }
  });

  const itemJoiner = listBlock.tight === false ? '\n\n' : '\n';
  return itemStrings.join(itemJoiner);
}

function serializeTable(tableBlock) {
  const allRows = [];
  const headerCells = tableBlock.header
    ? tableBlock.header.cells.map((c) => serializeTableCell(c))
    : null;
  const bodyRows = (tableBlock.rows || []).map((r) =>
    (r.cells || []).map((c) => serializeTableCell(c))
  );

  const colCount = Math.max(
    headerCells ? headerCells.length : 0,
    ...bodyRows.map((r) => r.length),
    (tableBlock.alignments || []).length,
    1
  );

  const padCells = (cells) =>
    Array.from({ length: colCount }, (_, i) => cells[i] || '');

  const effectiveHeader = headerCells ? padCells(headerCells) : padCells([]);
  const paddedBody = bodyRows.map(padCells);

  allRows.push(effectiveHeader);
  allRows.push(...paddedBody);

  // Compute readable column widths
  const widths = Array.from({ length: colCount }, (_, colIdx) => {
    const maxLen = Math.max(3, ...allRows.map((row) => row[colIdx].length));
    return Math.min(maxLen, 60);
  });

  const formatRow = (cells) =>
    `| ${cells.map((c, idx) => c.padEnd(widths[idx])).join(' | ')} |`;

  const sepRow = `| ${widths
    .map((w, idx) => {
      const align = tableBlock.alignments?.[idx] || null;
      const dashes = '-'.repeat(Math.max(3, w));
      if (align === 'center') return `:${dashes.slice(1, -1) || '-'}:`;
      if (align === 'right') return `${dashes.slice(1) || '--'}:`;
      if (align === 'left') return `:${dashes.slice(1) || '--'}`;
      return dashes;
    })
    .join(' | ')} |`;

  return [formatRow(effectiveHeader), sepRow, ...paddedBody.map(formatRow)].join('\n');
}

function serializeTableCell(cell) {
  return serializeInlines(cell?.children || [], { inTable: true })
    .replace(/\|/g, '\\|')
    .replace(/\n/g, '<br>')
    .trim();
}

export function serializeInlines(inlines = [], ctx = {}) {
  let out = '';
  for (const node of inlines || []) {
    if (!node) continue;

    if (node.type === 'line_break') {
      if (ctx.inTable) {
        out += '<br>';
      } else if (out.length === 0 || out.endsWith('\n')) {
        out += '\n';
      } else {
        out += '  \n';
      }
      continue;
    }

    if (node.type === 'image') {
      const alt = escapeMdBrackets(node.alt || '');
      const title = node.title ? ` "${node.title.replace(/"/g, '\\"')}"` : '';
      out += `![${alt}](${node.src}${title})`;
      continue;
    }

    if (node.type === 'link') {
      const label = serializeInlines(node.children, ctx) || node.href;
      const plainLabel = inlinesToPlainText(node.children).trim();
      const title = node.title ? ` "${node.title.replace(/"/g, '\\"')}"` : '';
      // If link text is literally the URL itself and unformatted, keep clean Markdown link or bare URL
      if (!node.title && plainLabel === node.href && label === node.href) {
        out += `[${node.href}](${node.href})`;
      } else {
        const safeHref = node.href.includes(' ') ? `<${node.href}>` : node.href;
        out += `[${label}](${safeHref}${title})`;
      }
      continue;
    }

    if (node.type === 'text') {
      out += formatMarkedText(node.value, node.marks || {});
    }
  }
  return out;
}

function formatMarkedText(rawValue = '', marks = {}) {
  if (!rawValue) return '';

  // Inline code: pick safe backtick fence length
  if (marks.code) {
    const maxRun = findLongestBacktickRun(rawValue);
    const fence = '`'.repeat(maxRun + 1);
    const needsPad =
      rawValue.startsWith('`') ||
      rawValue.endsWith('`') ||
      (rawValue.startsWith(' ') && rawValue.endsWith(' ') && rawValue.trim().length > 0);
    let inner = needsPad ? `${fence} ${rawValue} ${fence}` : `${fence}${rawValue}${fence}`;
    if (marks.bold) inner = `**${inner}**`;
    if (marks.italic) inner = `*${inner}*`;
    if (marks.strike) inner = `~~${inner}~~`;
    return inner;
  }

  const hasEmphasis = Boolean(
    marks.bold || marks.italic || marks.strike || marks.underline || marks.sup || marks.sub
  );
  if (!hasEmphasis) {
    return escapeMdText(rawValue);
  }

  // Move leading/trailing spaces OUTSIDE Markdown emphasis markers (` **word** ` not `** word **`)
  const leadMatch = rawValue.match(/^(\s*)/);
  const trailMatch = rawValue.match(/(\s*)$/);
  const leading = leadMatch ? leadMatch[1] : '';
  const trailing = trailMatch ? trailMatch[1] : '';
  const core = rawValue.slice(leading.length, rawValue.length - trailing.length);
  if (!core) return rawValue;

  let formatted = escapeMdText(core);
  if (marks.bold && marks.italic) formatted = `***${formatted}***`;
  else if (marks.bold) formatted = `**${formatted}**`;
  else if (marks.italic) formatted = `*${formatted}*`;

  if (marks.strike) formatted = `~~${formatted}~~`;
  if (marks.underline) formatted = `<u>${formatted}</u>`;
  if (marks.sup) formatted = `<sup>${formatted}</sup>`;
  if (marks.sub) formatted = `<sub>${formatted}</sub>`;

  return `${leading}${formatted}${trailing}`;
}

function escapeMdText(text = '') {
  // Escape characters that could inadvertently create formatting, while keeping prose super readable
  // (only escape double tildes `~~`, not standalone `~` like `~2:45`).
  return String(text)
    .replace(/([\\`*_])/g, '\\$1')
    .replace(/~~/g, '\\~\\~');
}

function escapeMdBrackets(text = '') {
  return String(text).replace(/([\\[\]])/g, '\\$1');
}

function findLongestBacktickRun(str = '') {
  let max = 0;
  let cur = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === '`') {
      cur += 1;
      if (cur > max) max = cur;
    } else {
      cur = 0;
    }
  }
  return max;
}
