/**
 * Slack `slack/texty` Quill Delta JSON -> Canonical IR Parser.
 *
 * When copying from Slack Desktop (Electron) or Slack Web in Chromium browsers,
 * the clipboard carries the lossless `slack/texty` custom MIME type containing
 * Quill Delta JSON (`{ ops: [...] }` or `[...]`).
 *
 * Block attributes (`list`, `indent`, `blockquote`, `code-block`) in Quill
 * Deltas are attached to the `\n` newline character that terminates each line.
 */

import {
  compactInlines,
  createBlockquote,
  createCodeBlock,
  createDocument,
  createLineBreak,
  createLink,
  createList,
  createListItem,
  createParagraph,
  createText,
  isBlankInlines,
  normalizeMarks,
} from '../ir.js';

/**
 * Parses a Slack `slack/texty` JSON string (or already-parsed object/array) into IR.
 */
export function parseSlackTexty(rawInput, fixes = []) {
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) return createDocument([]);
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  const ops = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.ops)
      ? parsed.ops
      : null;

  if (!ops) return null;

  fixes.push('parsed native Slack rich-text delta (slack/texty)');

  // Step 1: Convert flat Delta ops into discrete lines: { inlines, blockAttrs }
  const lines = [];
  let currentInlines = [];

  for (const op of ops) {
    if (!op || op.insert === undefined || op.insert === null) continue;
    const attrs = op.attributes || {};

    // Handle Slack embedded objects (emoji, user mentions, channel links, etc.)
    if (typeof op.insert === 'object') {
      const embedText = extractSlackEmbed(op.insert);
      if (embedText) {
        currentInlines.push(buildInlineNode(embedText, attrs));
      }
      continue;
    }

    const str = String(op.insert).replace(/\r\n?/g, '\n');
    const segments = str.split('\n');

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (seg.length > 0) {
        currentInlines.push(buildInlineNode(seg, attrs));
      }
      // Every split boundary corresponds to a `\n` terminating the current line.
      // In Quill Delta, block attributes live on the op containing the `\n`.
      if (i < segments.length - 1) {
        lines.push({
          inlines: compactInlines(currentInlines),
          blockAttrs: extractBlockAttrs(attrs),
        });
        currentInlines = [];
      }
    }
  }

  if (currentInlines.length > 0) {
    lines.push({
      inlines: compactInlines(currentInlines),
      blockAttrs: {},
    });
  }

  // Step 2: Group lines into structured canonical blocks (code blocks, blockquotes, nested lists, paragraphs)
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Code block run
    if (line.blockAttrs.codeBlock) {
      const codeLines = [];
      while (i < lines.length && lines[i].blockAttrs.codeBlock) {
        codeLines.push(lines[i].inlines.map((n) => extractRawInlineText(n)).join(''));
        i += 1;
      }
      blocks.push(createCodeBlock(codeLines.join('\n'), ''));
      continue;
    }

    // Blockquote run
    if (line.blockAttrs.blockquote) {
      const quoteLines = [];
      while (i < lines.length && lines[i].blockAttrs.blockquote) {
        quoteLines.push(lines[i].inlines);
        i += 1;
      }
      const quoteParagraphs = groupLinesToParagraphs(quoteLines);
      if (quoteParagraphs.length > 0) {
        blocks.push(createBlockquote(quoteParagraphs));
      }
      continue;
    }

    // List run (supports multi-level nested bullet & ordered lists!)
    if (line.blockAttrs.list) {
      const listEntries = [];
      while (i < lines.length && lines[i].blockAttrs.list) {
        listEntries.push({
          ordered: lines[i].blockAttrs.list === 'ordered',
          indent: Number(lines[i].blockAttrs.indent) || 0,
          inlines: lines[i].inlines,
        });
        i += 1;
      }
      blocks.push(...buildNestedListsFromFlatItems(listEntries));
      continue;
    }

    // Regular text / blank separator lines
    const plainLines = [];
    while (
      i < lines.length &&
      !lines[i].blockAttrs.codeBlock &&
      !lines[i].blockAttrs.blockquote &&
      !lines[i].blockAttrs.list
    ) {
      plainLines.push(lines[i].inlines);
      i += 1;
    }
    blocks.push(...groupLinesToParagraphs(plainLines));
  }

  return createDocument(blocks);
}

function extractSlackEmbed(embed) {
  if (embed.slackemoji) {
    return embed.slackemoji.unicode || embed.slackemoji.text || `:${embed.slackemoji.name || 'emoji'}:`;
  }
  if (embed.emoji) {
    return typeof embed.emoji === 'string' ? embed.emoji : embed.emoji.unicode || `:${embed.emoji.name || ''}:`;
  }
  if (embed.slackmention) {
    return embed.slackmention.label || `@${embed.slackmention.id || 'user'}`;
  }
  if (embed.text) return String(embed.text);
  return '';
}

function buildInlineNode(text, attrs = {}) {
  const marks = normalizeMarks({
    bold: Boolean(attrs.bold),
    italic: Boolean(attrs.italic),
    strike: Boolean(attrs.strike),
    underline: Boolean(attrs.underline),
    code: Boolean(attrs.code),
  });
  const textNode = createText(text, marks);
  if (attrs.link && typeof attrs.link === 'string') {
    return createLink(attrs.link, [textNode]);
  }
  return textNode;
}

function extractBlockAttrs(attrs = {}) {
  const out = {};
  if (attrs['code-block'] || attrs.codeBlock) {
    out.codeBlock = true;
  }
  if (attrs.blockquote) {
    out.blockquote = true;
  }
  if (attrs.list === 'bullet' || attrs.list === 'ordered' || attrs.list === 'checked' || attrs.list === 'unchecked') {
    out.list = attrs.list === 'ordered' ? 'ordered' : 'bullet';
    out.indent = Math.max(0, Number(attrs.indent) || 0);
  } else if (typeof attrs.list === 'object' && attrs.list?.list) {
    // Newer Slack rich-text delta sometimes uses { list: { list: 'bullet', indent: 1 } }
    out.list = attrs.list.list === 'ordered' ? 'ordered' : 'bullet';
    out.indent = Math.max(0, Number(attrs.list.indent ?? attrs.indent) || 0);
  }
  return out;
}

function extractRawInlineText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  if (node.type === 'link') return (node.children || []).map(extractRawInlineText).join('');
  if (node.type === 'line_break') return '\n';
  return '';
}

/**
 * Groups consecutive non-blank lines into a paragraph separated by explicit `line_break` nodes,
 * while blank lines separate distinct paragraphs (preserving Slack's exact Shift+Enter vs blank line distinction!).
 */
function groupLinesToParagraphs(inlinesPerLine) {
  const paragraphs = [];
  let current = [];
  let sawBlankBefore = false;

  for (const lineInlines of inlinesPerLine) {
    if (isBlankInlines(lineInlines)) {
      if (current.length > 0) {
        paragraphs.push(createParagraph(compactInlines(current), { blankBefore: sawBlankBefore }));
        current = [];
        sawBlankBefore = true;
      } else {
        sawBlankBefore = true;
      }
    } else {
      if (current.length > 0) {
        current.push(createLineBreak(true));
      }
      current.push(...lineInlines);
    }
  }

  if (current.length > 0) {
    paragraphs.push(createParagraph(compactInlines(current), { blankBefore: sawBlankBefore }));
  }

  return paragraphs;
}

/**
 * Reconstructs true hierarchical nested `list` / `list_item` IR trees from flat
 * `{ ordered, indent, inlines }` entries (shared by Slack Delta, Slack HTML, Google Docs aria-level, and Word mso-list!).
 */
export function buildNestedListsFromFlatItems(entries = []) {
  const rootBlocks = [];
  // Stack entries: { indent, ordered, listNode }
  const stack = [];

  for (const entry of entries) {
    const indent = Math.max(0, Number(entry.indent) || 0);
    const ordered = Boolean(entry.ordered);
    const itemChildren = entry.children
      ? entry.children
      : [createParagraph(compactInlines(entry.inlines || []))];
    const listItem = createListItem(itemChildren, {
      checked: entry.checked === undefined ? null : entry.checked,
    });

    // Pop deeper levels
    while (stack.length > 0 && stack[stack.length - 1].indent > indent) {
      stack.pop();
    }

    // If same indent but different list type (bullet vs ordered), pop and start sibling list
    if (
      stack.length > 0 &&
      stack[stack.length - 1].indent === indent &&
      stack[stack.length - 1].ordered !== ordered
    ) {
      stack.pop();
    }

    if (stack.length === 0) {
      const list = createList(ordered, [listItem], {
        start: ordered ? entry.start || 1 : 1,
        tight: true,
      });
      rootBlocks.push(list);
      stack.push({ indent, ordered, listNode: list });
    } else if (stack[stack.length - 1].indent === indent) {
      stack[stack.length - 1].listNode.items.push(listItem);
    } else {
      // Deeper indent than stack top -> attach nested list to the last item of stack top
      const parentList = stack[stack.length - 1].listNode;
      const parentItem = parentList.items[parentList.items.length - 1];
      const childList = createList(ordered, [listItem], {
        start: ordered ? entry.start || 1 : 1,
        tight: true,
      });
      if (parentItem) {
        parentItem.children.push(childList);
      } else {
        rootBlocks.push(childList);
      }
      stack.push({ indent, ordered, listNode: childList });
    }
  }

  return rootBlocks;
}
