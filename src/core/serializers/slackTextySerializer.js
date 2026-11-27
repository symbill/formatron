/**
 * Canonical IR -> Slack Native Clipboard Formats:
 * 1. `slack/texty` Quill Delta JSON (for native Slack Desktop / Web rich pasting in Chromium!)
 *    Supports bold, italic, strike, code, link, blockquotes, code blocks, AND multi-level nested lists!
 * 2. Slack `mrkdwn` plain-text fallback (`*bold*`, `_italic_`, `~strike~`, `` `code` ``, ```code block```, `> quote`).
 */

import { inlinesToPlainText } from '../ir.js';
import { serializeAlignedAsciiTable } from './plainTextSerializer.js';

/**
 * Serializes Canonical IR into a Slack `slack/texty` Quill Delta object `{ ops: [...] }`.
 */
export function serializeToSlackTexty(doc, options = {}) {
  const ops = [];
  const children = doc?.children || [];
  const capsHeadings = options.slackHeadingStyle === 'caps-bold';

  function pushOp(insert, attributes) {
    if (insert === '' || insert === null || insert === undefined) return;
    const cleanAttrs = {};
    if (attributes) {
      for (const [k, v] of Object.entries(attributes)) {
        if (v !== undefined && v !== null && v !== false) {
          cleanAttrs[k] = v;
        }
      }
    }

    const op =
      Object.keys(cleanAttrs).length > 0
        ? { insert, attributes: cleanAttrs }
        : { insert };

    // Merge consecutive identical-attribute text ops (not newlines with block attrs)
    const prev = ops[ops.length - 1];
    if (
      prev &&
      typeof prev.insert === 'string' &&
      typeof op.insert === 'string' &&
      !prev.attributes?.list &&
      !prev.attributes?.blockquote &&
      !prev.attributes?.['code-block'] &&
      !op.attributes?.list &&
      !op.attributes?.blockquote &&
      !op.attributes?.['code-block'] &&
      JSON.stringify(prev.attributes || {}) === JSON.stringify(op.attributes || {})
    ) {
      prev.insert += op.insert;
    } else {
      ops.push(op);
    }
  }

  function emitInlines(inlines = [], extraAttrs = {}, blockLineAttrs = null) {
    for (const node of inlines || []) {
      if (!node) continue;
      if (node.type === 'line_break') {
        pushOp('\n', blockLineAttrs || undefined);
      } else if (node.type === 'text') {
        const m = node.marks || {};
        const attrs = {
          ...extraAttrs,
          bold: Boolean(m.bold || extraAttrs.bold),
          italic: Boolean(m.italic || extraAttrs.italic),
          strike: Boolean(m.strike || extraAttrs.strike),
          code: Boolean(m.code || extraAttrs.code),
        };
        const textVal = extraAttrs._uppercase ? node.value.toUpperCase() : node.value;
        delete attrs._uppercase;
        pushOp(textVal, attrs);
      } else if (node.type === 'link') {
        emitInlines(
          node.children,
          { ...extraAttrs, link: node.href },
          blockLineAttrs
        );
      } else if (node.type === 'image') {
        if (node.alt) pushOp(node.alt, extraAttrs);
      }
    }
  }

  function emitList(listBlock, depth = 0) {
    // Slack supports up to 5 nesting levels: indent 0..4
    const indent = Math.min(4, depth);
    const listType = listBlock.ordered ? 'ordered' : 'bullet';

    for (const item of listBlock.items || []) {
      const blockAttrs =
        indent > 0 ? { list: listType, indent } : { list: listType };
      const checkPrefix =
        item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : '';

      const itemChildren = item.children || [];
      let emittedItemLine = false;

      for (const child of itemChildren) {
        if (child.type === 'list') {
          if (!emittedItemLine) {
            if (checkPrefix) pushOp(checkPrefix);
            pushOp('\n', blockAttrs);
            emittedItemLine = true;
          }
          emitList(child, depth + 1);
        } else if (child.type === 'paragraph') {
          if (checkPrefix && !emittedItemLine) pushOp(checkPrefix);
          emitInlines(child.children, {}, blockAttrs);
          pushOp('\n', blockAttrs);
          emittedItemLine = true;
        } else if (child.type === 'code_block') {
          emitCodeBlock(child);
        } else if (child.type === 'blockquote') {
          emitBlockquote(child);
        }
      }

      if (!emittedItemLine) {
        if (checkPrefix) pushOp(checkPrefix);
        pushOp('\n', blockAttrs);
      }
    }
  }

  function emitCodeBlock(codeBlock) {
    const lines = String(codeBlock.code || '').replace(/\r\n?/g, '\n').split('\n');
    for (const line of lines) {
      if (line.length > 0) pushOp(line);
      pushOp('\n', { 'code-block': true });
    }
  }

  function emitBlockquote(quoteBlock) {
    for (const child of quoteBlock.children || []) {
      if (child.type === 'paragraph') {
        emitInlines(child.children, {}, { blockquote: true });
        pushOp('\n', { blockquote: true });
      } else if (child.type === 'blockquote') {
        emitBlockquote(child);
      } else if (child.type === 'list') {
        // Slack doesn't nest lists inside blockquotes cleanly; render quoted bullet lines
        for (const item of child.items || []) {
          const text = (item.children || [])
            .filter((c) => c.type === 'paragraph')
            .map((p) => inlinesToPlainText(p.children))
            .join(' ');
          pushOp(`• ${text}`);
          pushOp('\n', { blockquote: true });
        }
      } else if (child.type === 'code_block') {
        emitCodeBlock(child);
      }
    }
  }

  const isCompact = options.newlineMode === 'compact';

  children.forEach((block, idx) => {
    if (idx > 0) {
      const prev = children[idx - 1];
      // Add a single clean blank separator between top-level blocks (unless compact consecutive paragraphs or adjacent lists)
      const skipBlank =
        (isCompact && prev.type === 'paragraph' && block.type === 'paragraph') ||
        (prev.type === 'list' && block.type === 'list');
      if (!skipBlank) {
        pushOp('\n');
      }
    }

    switch (block.type) {
      case 'heading': {
        const extra = {
          bold: true,
          _uppercase: capsHeadings && block.level <= 2,
        };
        emitInlines(block.children, extra);
        pushOp('\n');
        break;
      }

      case 'paragraph':
        emitInlines(block.children);
        pushOp('\n');
        break;

      case 'list':
        emitList(block, 0);
        break;

      case 'code_block':
        emitCodeBlock(block);
        break;

      case 'blockquote':
        emitBlockquote(block);
        break;

      case 'table': {
        const ascii = serializeAlignedAsciiTable(block);
        if (ascii) {
          for (const line of ascii.split('\n')) {
            if (line.length > 0) pushOp(line);
            pushOp('\n', { 'code-block': true });
          }
        }
        break;
      }

      case 'horizontal_rule':
        pushOp('──────────');
        pushOp('\n');
        break;

      default:
        break;
    }
  });

  return { ops };
}

/**
 * Serializes Canonical IR into Slack `mrkdwn` plain-text format.
 */
export function serializeToSlackMrkdwn(doc, options = {}) {
  const children = doc?.children || [];
  const capsHeadings = options.slackHeadingStyle === 'caps-bold';

  function renderInlines(inlines = [], forceBold = false, uppercase = false) {
    let out = '';
    for (const node of inlines || []) {
      if (!node) continue;
      if (node.type === 'line_break') {
        out += '\n';
      } else if (node.type === 'image') {
        out += node.alt || '';
      } else if (node.type === 'link') {
        const label = renderInlines(node.children, forceBold, uppercase).trim();
        const plainLabel = inlinesToPlainText(node.children).trim();
        if (!label || plainLabel === node.href) {
          out += node.href;
        } else {
          out += `${label} (${node.href})`;
        }
      } else if (node.type === 'text') {
        const m = node.marks || {};
        const val = uppercase ? node.value.toUpperCase() : node.value;
        if (m.code) {
          out += `\`${val}\``;
        } else {
          const lead = val.match(/^(\s*)/)[1];
          const trail = val.match(/(\s*)$/)[1];
          let core = val.slice(lead.length, val.length - trail.length);
          if (!core) {
            out += val;
          } else {
            if (m.bold || forceBold) core = `*${core}*`;
            if (m.italic) core = `_${core}_`;
            if (m.strike) core = `~${core}~`;
            out += `${lead}${core}${trail}`;
          }
        }
      }
    }
    return out;
  }

  function renderList(listBlock, depth = 0) {
    const indent = '  '.repeat(depth);
    const start = listBlock.ordered ? (listBlock.start || 1) : 1;
    const out = [];

    (listBlock.items || []).forEach((item, idx) => {
      const marker = listBlock.ordered ? `${start + idx}. ` : '• ';
      const check = item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : '';
      (item.children || []).forEach((child, cIdx) => {
        if (child.type === 'list') {
          out.push(renderList(child, depth + 1));
        } else if (child.type === 'paragraph') {
          const text = renderInlines(child.children);
          if (cIdx === 0) out.push(`${indent}${marker}${check}${text}`);
          else out.push(`${indent}  ${text}`);
        } else if (child.type === 'code_block') {
          out.push(`\`\`\`\n${child.code}\n\`\`\``);
        }
      });
    });

    return out.join('\n');
  }

  const parts = [];
  for (const block of children) {
    switch (block.type) {
      case 'heading':
        parts.push(
          renderInlines(block.children, true, capsHeadings && block.level <= 2)
        );
        break;
      case 'paragraph':
        parts.push(renderInlines(block.children));
        break;
      case 'list':
        parts.push(renderList(block, 0));
        break;
      case 'code_block':
        parts.push(`\`\`\`\n${block.code}\n\`\`\``);
        break;
      case 'blockquote': {
        const inner = (block.children || [])
          .map((c) => (c.type === 'paragraph' ? renderInlines(c.children) : ''))
          .filter(Boolean)
          .join('\n');
        parts.push(
          inner
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n')
        );
        break;
      }
      case 'table': {
        const ascii = serializeAlignedAsciiTable(block);
        if (ascii) parts.push(`\`\`\`\n${ascii}\n\`\`\``);
        break;
      }
      case 'horizontal_rule':
        parts.push('──────────');
        break;
      default:
        break;
    }
  }

  return parts.filter(Boolean).join('\n\n');
}
