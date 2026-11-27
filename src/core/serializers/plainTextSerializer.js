/**
 * Canonical IR -> Clean Plain Text Serializer.
 *
 * Used both as the `Plain Text` copy target and as the clean `text/plain`
 * clipboard fallback accompanying HTML copies.
 */

import { inlinesToPlainText } from '../ir.js';

const BULLETS_BY_DEPTH = ['•', '◦', '▪', '–'];

export function serializeToPlainText(doc, options = {}) {
  if (!doc || !Array.isArray(doc.children)) return '';
  const entries = [];
  let hasContent = false;
  for (const b of doc.children) {
    if (b && b.type === 'paragraph' && (!b.children || b.children.length === 0)) {
      entries.push({ empty: true, text: '' });
    } else {
      const text = serializeBlock(b, 0, options);
      if (text !== null && text !== '') {
        hasContent = true;
        entries.push({ empty: false, text });
      }
    }
  }
  if (!hasContent) return '';

  let out = '';
  let idx = 0;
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
      return serializeInlines(block.children);

    case 'heading':
      return serializeInlines(block.children);

    case 'horizontal_rule':
      return '──────────';

    case 'code_block':
      return String(block.code || '');

    case 'blockquote': {
      const inner = (block.children || [])
        .map((child) => serializeBlock(child, depth, options))
        .filter(Boolean)
        .join('\n\n');
      if (!inner) return '';
      return inner
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n');
    }

    case 'list':
      return serializeList(block, depth, options);

    case 'table':
      return serializeAlignedAsciiTable(block);

    default:
      return '';
  }
}

function serializeList(listBlock, depth = 0, options = {}) {
  const indent = '  '.repeat(depth);
  const start = listBlock.ordered ? (listBlock.start || 1) : 1;
  const bullet = BULLETS_BY_DEPTH[depth % BULLETS_BY_DEPTH.length];
  const lines = [];

  (listBlock.items || []).forEach((item, idx) => {
    const marker = listBlock.ordered ? `${start + idx}. ` : `${bullet} `;
    const check = item.checked === true ? '[x] ' : item.checked === false ? '[ ] ' : '';
    const prefix = `${indent}${marker}${check}`;
    const contIndent = ' '.repeat(indent.length + marker.length);

    const children = item.children || [];
    if (children.length === 0) return;

    children.forEach((child, cIdx) => {
      if (child.type === 'list') {
        lines.push(serializeList(child, depth + 1, options));
      } else {
        const rendered = serializeBlock(child, depth, options);
        if (!rendered) return;
        const subLines = rendered.split('\n');
        if (cIdx === 0) {
          lines.push(`${prefix}${subLines[0]}`);
          for (const sl of subLines.slice(1)) {
            lines.push(sl ? `${contIndent}${sl}` : '');
          }
        } else {
          for (const sl of subLines) {
            lines.push(sl ? `${contIndent}${sl}` : '');
          }
        }
      }
    });
  });

  return lines.join('\n');
}

function serializeInlines(inlines = []) {
  let out = '';
  for (const node of inlines || []) {
    if (!node) continue;
    if (node.type === 'text') {
      out += node.value;
    } else if (node.type === 'line_break') {
      out += '\n';
    } else if (node.type === 'image') {
      out += node.alt || node.src || '';
    } else if (node.type === 'link') {
      const label = inlinesToPlainText(node.children).trim();
      if (!label || label === node.href) {
        out += node.href;
      } else {
        out += `${label} (${node.href})`;
      }
    }
  }
  return out;
}

/**
 * Formats an IR table as a neat, column-aligned monospace table
 * (shared by Plain Text, Slack code-block table conversion, etc.).
 */
export function serializeAlignedAsciiTable(tableBlock) {
  const rows = [];
  if (tableBlock.header) {
    rows.push(
      tableBlock.header.cells.map((c) =>
        inlinesToPlainText(c.children).replace(/\s*\n\s*/g, ' ').trim()
      )
    );
  }
  for (const row of tableBlock.rows || []) {
    rows.push(
      (row.cells || []).map((c) =>
        inlinesToPlainText(c.children).replace(/\s*\n\s*/g, ' ').trim()
      )
    );
  }

  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length), 1);
  const normalized = rows.map((r) =>
    Array.from({ length: colCount }, (_, i) => r[i] || '')
  );

  const widths = Array.from({ length: colCount }, (_, colIdx) =>
    Math.max(3, ...normalized.map((r) => r[colIdx].length))
  );

  const formatLine = (cells) =>
    cells
      .map((cell, idx) => {
        const align = tableBlock.alignments?.[idx];
        const w = widths[idx];
        if (align === 'right') return cell.padStart(w);
        if (align === 'center') {
          const pad = Math.max(0, w - cell.length);
          const left = Math.floor(pad / 2);
          return ' '.repeat(left) + cell + ' '.repeat(pad - left);
        }
        return cell.padEnd(w);
      })
      .join(' | ');

  const output = [];
  if (tableBlock.header) {
    output.push(formatLine(normalized[0]));
    output.push(widths.map((w) => '-'.repeat(w)).join('-+-'));
    for (const r of normalized.slice(1)) output.push(formatLine(r));
  } else {
    for (const r of normalized) output.push(formatLine(r));
  }
  return output.join('\n');
}
