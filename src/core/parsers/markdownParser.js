/**
 * Zero-dependency GFM Markdown (+ Slack mrkdwn) -> Canonical IR Parser.
 *
 * Supports:
 * - ATX headings (#..######) & Setext headings (=== / ---)
 * - Fenced code blocks (``` / ~~~) with language extraction
 * - Blockquotes (>), including nested blockquotes and callouts
 * - Unordered (-, *, +, •), Ordered (1., 1)), and Task (- [x] / - [ ]) lists with arbitrary nesting
 * - GFM Tables with column alignments (:---, :---:, ---:)
 * - Horizontal rules (---, ***, ___)
 * - Paragraphs with explicit hard/soft line_break preservation (so single newlines are NEVER silently lost!)
 * - Inline: multi-backtick code, images, links (including balanced parentheses in URLs),
 *   Slack <url|label> links, autolinks, bold+italic, bold, italic (snake_case safe),
 *   strikethrough (~~ and Slack ~), inline HTML (<br>, <u>, <sup>, <sub>, <strong>, <em>, <code>, <a>),
 *   and backslash escapes.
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
  normalizeMarks,
} from '../ir.js';

export function parseMarkdown(markdownText = '', options = {}) {
  const slackMrkdwn = Boolean(options.slackMrkdwn);
  const preserveBlankLines = Boolean(options.preserveBlankLines);
  const text = String(markdownText || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return createDocument([]);
  const lines = text.split('\n');
  const blocks = parseBlockLines(lines, { slackMrkdwn, preserveBlankLines, isTopLevel: true });
  return createDocument(blocks);
}

function isBlankLine(line) {
  return /^[ \t]*$/.test(line);
}

function isHorizontalRule(line) {
  return /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line);
}

function matchFenceOpen(line) {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/);
  if (!m) return null;
  const fence = m[1];
  const info = m[2].trim();
  // CommonMark: backtick fences cannot have backticks in info string
  if (fence[0] === '`' && info.includes('`')) return null;
  const lang = info.split(/\s+/)[0] || '';
  return { char: fence[0], length: fence.length, lang };
}

function matchAtxHeading(line) {
  const m = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/);
  if (!m) return null;
  // Require space after # unless empty heading
  const afterHashes = line.replace(/^ {0,3}#{1,6}/, '');
  if (afterHashes.length > 0 && !/^[ \t]/.test(afterHashes)) return null;
  return { level: m[1].length, text: (m[2] || '').trim() };
}

function matchSetextUnderline(line) {
  const m = line.match(/^ {0,3}(=+|-+)[ \t]*$/);
  if (!m) return null;
  return m[1][0] === '=' ? 1 : 2;
}

function matchListItem(line) {
  // Unordered: -, *, +, •
  const ul = line.match(/^([ \t]*)([-*+•◦▪])[ \t]+(.*)$/);
  if (ul) {
    const indent = countIndent(ul[1]);
    let content = ul[3];
    let checked = null;
    const task = content.match(/^\[([ xX])\][ \t]+(.*)$/);
    if (task) {
      checked = task[1].toLowerCase() === 'x';
      content = task[2];
    }
    return {
      ordered: false,
      start: 1,
      indent,
      markerWidth: ul[1].length + ul[2].length + 1,
      checked,
      content,
    };
  }

  // Ordered: 1. or 1)
  const ol = line.match(/^([ \t]*)(\d{1,9})([.)])[ \t]+(.*)$/);
  if (ol) {
    const indent = countIndent(ol[1]);
    return {
      ordered: true,
      start: parseInt(ol[2], 10),
      indent,
      markerWidth: ol[1].length + ol[2].length + ol[3].length + 1,
      checked: null,
      content: ol[4],
    };
  }

  return null;
}

function countIndent(ws = '') {
  let count = 0;
  for (const ch of ws) {
    count += ch === '\t' ? 2 : 1;
  }
  return count;
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !/^:?-{3,}:?$/.test(trimmed)) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{3,}:?$/.test(c.trim()));
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(sepLine) {
  return splitTableRow(sepLine).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function isBlockStart(lines, idx) {
  const line = lines[idx];
  if (isBlankLine(line)) return true;
  if (matchFenceOpen(line)) return true;
  if (matchAtxHeading(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (matchListItem(line)) return true;
  if (
    idx + 1 < lines.length &&
    line.includes('|') &&
    isTableSeparator(lines[idx + 1])
  ) {
    return true;
  }
  return false;
}

function parseBlockLines(lines, ctx) {
  const blocks = [];
  let i = 0;
  let sawBlankBefore = false;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line run
    if (isBlankLine(line)) {
      let blankCount = 0;
      while (i < lines.length && isBlankLine(lines[i])) {
        blankCount += 1;
        i += 1;
      }
      sawBlankBefore = true;
      if (ctx.preserveBlankLines && ctx.isTopLevel) {
        if (blocks.length === 0) {
          // Leading blank lines before the first block (`\ntest` -> 1 empty paragraph)
          for (let k = 0; k < blankCount; k += 1) {
            blocks.push(createParagraph([], { explicitBlank: true }));
          }
        } else if (i < lines.length) {
          // Between blocks: 1 blank line is normal paragraph separator; extras become explicit blank paragraphs
          for (let k = 1; k < blankCount; k += 1) {
            blocks.push(createParagraph([], { explicitBlank: true }));
          }
        } else if (blankCount >= 2) {
          // Trailing blank lines (`test\n\n` -> 1 trailing empty paragraph)
          for (let k = 1; k < blankCount; k += 1) {
            blocks.push(createParagraph([], { explicitBlank: true }));
          }
        }
      }
      continue;
    }

    // Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines = [];
      i += 1;
      const closeRe = new RegExp(`^ {0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      blocks.push(createCodeBlock(codeLines.join('\n'), fence.lang));
      sawBlankBefore = false;
      continue;
    }

    // ATX Heading
    const heading = matchAtxHeading(line);
    if (heading) {
      blocks.push(createHeading(heading.level, parseInlines(heading.text, ctx)));
      i += 1;
      sawBlankBefore = false;
      continue;
    }

    // Horizontal Rule (checked before list so `---` isn't treated as list, and before setext)
    if (isHorizontalRule(line)) {
      blocks.push(createHorizontalRule());
      i += 1;
      sawBlankBefore = false;
      continue;
    }

    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}>[ \t]?/, ''));
        i += 1;
      }
      const innerBlocks = parseBlockLines(quoteLines, { ...ctx, isTopLevel: false });
      blocks.push(createBlockquote(innerBlocks));
      sawBlankBefore = false;
      continue;
    }

    // GFM Table
    if (
      i + 1 < lines.length &&
      line.includes('|') &&
      isTableSeparator(lines[i + 1])
    ) {
      const alignments = parseTableAlignments(lines[i + 1]);
      const headerCells = splitTableRow(line);
      const colCount = Math.max(alignments.length, headerCells.length);
      const normalizedAlignments = Array.from(
        { length: colCount },
        (_, idx) => alignments[idx] || null
      );
      const headerRow = createTableRow(
        Array.from({ length: colCount }, (_, idx) =>
          createTableCell(parseInlines(headerCells[idx] || '', ctx), true)
        )
      );

      i += 2;
      const bodyRows = [];
      while (i < lines.length && !isBlankLine(lines[i]) && lines[i].includes('|')) {
        const rawCells = splitTableRow(lines[i]);
        bodyRows.push(
          createTableRow(
            Array.from({ length: colCount }, (_, idx) =>
              createTableCell(parseInlines(rawCells[idx] || '', ctx), false)
            )
          )
        );
        i += 1;
      }

      blocks.push(createTable(headerRow, bodyRows, normalizedAlignments));
      sawBlankBefore = false;
      continue;
    }

    // Lists (unordered / ordered / nested)
    const listMatch = matchListItem(line);
    if (listMatch) {
      const { listNode, nextIndex } = parseListBlock(lines, i, listMatch, ctx);
      blocks.push(listNode);
      i = nextIndex;
      sawBlankBefore = false;
      continue;
    }

    // Setext heading (single line followed immediately by === or ---)
    if (i + 1 < lines.length && !isBlankLine(lines[i + 1])) {
      const setextLevel = matchSetextUnderline(lines[i + 1]);
      if (setextLevel) {
        blocks.push(createHeading(setextLevel, parseInlines(line.trim(), ctx)));
        i += 2;
        sawBlankBefore = false;
        continue;
      }
    }

    // Paragraph: collect contiguous non-block lines, preserving single newlines as `line_break`!
    const paraLines = [];
    while (i < lines.length) {
      if (paraLines.length > 0 && isBlockStart(lines, i)) {
        break;
      }
      // Check Setext heading on next line if we only have 1 line so far
      if (
        paraLines.length === 1 &&
        matchSetextUnderline(lines[i])
      ) {
        const lvl = matchSetextUnderline(lines[i]);
        blocks.push(createHeading(lvl, parseInlines(paraLines[0].trim(), ctx)));
        paraLines.length = 0;
        i += 1;
        break;
      }
      paraLines.push(lines[i]);
      i += 1;
    }

    if (paraLines.length > 0) {
      const inlines = [];
      for (let idx = 0; idx < paraLines.length; idx += 1) {
        let rawLine = paraLines[idx];
        const explicitHard = /(?: {2,}|\\)$/.test(rawLine);
        rawLine = rawLine.replace(/(?: {2,}|\\)$/, '');
        if (idx > 0) {
          inlines.push(createLineBreak(explicitHard || true));
        }
        inlines.push(...parseInlines(rawLine, ctx));
      }
      blocks.push(createParagraph(compactInlines(inlines), { blankBefore: sawBlankBefore }));
      sawBlankBefore = false;
    }
  }

  return blocks;
}

function parseListBlock(lines, startIndex, firstMatch, ctx) {
  const baseIndent = firstMatch.indent;
  const ordered = firstMatch.ordered;
  const start = firstMatch.start;
  const items = [];
  let tight = true;
  let i = startIndex;

  while (i < lines.length) {
    const match = matchListItem(lines[i]);
    if (!match || match.indent !== baseIndent || match.ordered !== ordered) {
      break;
    }

    const itemLines = [match.content];
    const minChildIndent = Math.max(baseIndent + 2, match.markerWidth);
    i += 1;

    let sawInternalBlank = false;

    while (i < lines.length) {
      const nextLine = lines[i];

      if (isBlankLine(nextLine)) {
        // Peek ahead: if the next non-blank line belongs to this item (indented) or this list (same indent), keep going
        let peek = i + 1;
        while (peek < lines.length && isBlankLine(lines[peek])) peek += 1;
        if (peek >= lines.length) {
          i = peek;
          break;
        }
        const peekMatch = matchListItem(lines[peek]);
        const peekIndent = countIndent(lines[peek].match(/^([ \t]*)/)[1]);

        if (peekMatch && peekMatch.indent === baseIndent && peekMatch.ordered === ordered) {
          tight = false;
          i = peek;
          break;
        }
        if (peekIndent >= baseIndent + 2) {
          sawInternalBlank = true;
          itemLines.push('');
          i += 1;
          continue;
        }
        // End of list
        i = peek;
        break;
      }

      const nextListMatch = matchListItem(nextLine);
      if (nextListMatch) {
        if (nextListMatch.indent <= baseIndent) {
          break;
        }
        // Nested list item (indented deeper than baseIndent): strip baseIndent+2 or actual indent delta cleanly
        const stripCols = Math.min(nextListMatch.indent, baseIndent + 2);
        itemLines.push(stripLeadingIndent(nextLine, stripCols));
        i += 1;
        continue;
      }

      const lineIndent = countIndent(nextLine.match(/^([ \t]*)/)[1]);
      if (lineIndent >= baseIndent + 2) {
        itemLines.push(stripLeadingIndent(nextLine, Math.min(lineIndent, minChildIndent)));
        i += 1;
        continue;
      }

      // If it's a new top-level block (heading, hr, fence, blockquote), end list
      if (isBlockStart(lines, i)) {
        break;
      }

      // Lazy continuation line (no blank line before it)
      if (!sawInternalBlank) {
        itemLines.push(nextLine.trim());
        i += 1;
        continue;
      }
      break;
    }

    const itemBlocks = parseBlockLines(itemLines, { ...ctx, isTopLevel: false });
    items.push(createListItem(itemBlocks, { checked: match.checked }));
  }

  return {
    listNode: createList(ordered, items, { start, tight }),
    nextIndex: i,
  };
}

function stripLeadingIndent(line, maxSpaces) {
  let removed = 0;
  let idx = 0;
  while (idx < line.length && removed < maxSpaces) {
    if (line[idx] === ' ') {
      removed += 1;
      idx += 1;
    } else if (line[idx] === '\t') {
      removed += 2;
      idx += 1;
    } else {
      break;
    }
  }
  return line.slice(idx);
}

/**
 * Inline Markdown (+ Slack mrkdwn) recursive parser.
 */
export function parseInlines(text = '', ctx = {}, inheritedMarks = {}) {
  const result = [];
  const src = String(text || '');
  const len = src.length;
  let i = 0;
  let buf = '';

  const flush = () => {
    if (buf.length > 0) {
      result.push(createText(buf, inheritedMarks));
      buf = '';
    }
  };

  while (i < len) {
    const ch = src[i];

    // 1. Backslash escape
    if (ch === '\\' && i + 1 < len && /[\\`*_{}[\]()#+\-.!~|<>]/.test(src[i + 1])) {
      buf += src[i + 1];
      i += 2;
      continue;
    }

    // 2. Inline code span (`...` or ``...``)
    if (ch === '`') {
      let tickCount = 1;
      while (i + tickCount < len && src[i + tickCount] === '`') tickCount += 1;
      const opener = '`'.repeat(tickCount);
      const closeIdx = findClosingBackticks(src, i + tickCount, tickCount);
      if (closeIdx !== -1) {
        flush();
        let codeContent = src.slice(i + tickCount, closeIdx);
        // CommonMark rule: strip one leading & trailing space if both present and content isn't all spaces
        if (
          codeContent.length >= 2 &&
          codeContent.startsWith(' ') &&
          codeContent.endsWith(' ') &&
          codeContent.trim().length > 0
        ) {
          codeContent = codeContent.slice(1, -1);
        }
        result.push(createText(codeContent, { ...inheritedMarks, code: true }));
        i = closeIdx + tickCount;
        continue;
      }
      buf += opener;
      i += tickCount;
      continue;
    }

    // 3. Inline HTML tags: <br>, <u>, <sup>, <sub>, <strong>, <b>, <em>, <i>, <s>, <del>, <code>, <a>
    if (ch === '<') {
      // Slack mrkdwn link: <https://example.com|Label> or autolink <https://example.com>
      const slackLink = src.slice(i).match(/^<((?:https?:\/\/|mailto:)[^|>\s]+)(?:\|([^>]+))?>/);
      if (slackLink) {
        flush();
        const href = slackLink[1];
        const label = slackLink[2] || href;
        result.push(createLink(href, parseInlines(label, ctx, inheritedMarks)));
        i += slackLink[0].length;
        continue;
      }

      // <br> / <br/>
      const brMatch = src.slice(i).match(/^<br\s*\/?>/i);
      if (brMatch) {
        flush();
        result.push(createLineBreak(true));
        i += brMatch[0].length;
        continue;
      }

      // Paired inline HTML tags
      const htmlTagMatch = src
        .slice(i)
        .match(/^<(u|sup|sub|strong|b|em|i|s|del|strike|code)\b[^>]*>([\s\S]*?)<\/\1>/i);
      if (htmlTagMatch) {
        flush();
        const tag = htmlTagMatch[1].toLowerCase();
        const inner = htmlTagMatch[2];
        const markMap = {
          u: { underline: true },
          sup: { sup: true },
          sub: { sub: true },
          strong: { bold: true },
          b: { bold: true },
          em: { italic: true },
          i: { italic: true },
          s: { strike: true },
          del: { strike: true },
          strike: { strike: true },
          code: { code: true },
        };
        const nextMarks = normalizeMarks({ ...inheritedMarks, ...markMap[tag] });
        if (tag === 'code') {
          result.push(createText(inner, nextMarks));
        } else {
          result.push(...parseInlines(inner, ctx, nextMarks));
        }
        i += htmlTagMatch[0].length;
        continue;
      }
    }

    // 4. Image ![alt](src "title")
    if (ch === '!' && src[i + 1] === '[') {
      const parsedLink = matchMarkdownLink(src, i + 1);
      if (parsedLink) {
        flush();
        result.push(createImage(parsedLink.href, parsedLink.label, parsedLink.title));
        i = parsedLink.endIndex;
        continue;
      }
    }

    // 5. Link [label](href "title")
    if (ch === '[') {
      const parsedLink = matchMarkdownLink(src, i);
      if (parsedLink) {
        flush();
        result.push(
          createLink(
            parsedLink.href,
            parseInlines(parsedLink.label, ctx, inheritedMarks),
            parsedLink.title
          )
        );
        i = parsedLink.endIndex;
        continue;
      }
    }

    // 6. Bold + Italic (*** or ___)
    if ((ch === '*' || ch === '_') && src.slice(i, i + 3) === ch.repeat(3)) {
      const closeIdx = findClosingDelimiter(src, i + 3, ch.repeat(3), ch === '_');
      if (closeIdx !== -1) {
        flush();
        result.push(
          ...parseInlines(src.slice(i + 3, closeIdx), ctx, {
            ...inheritedMarks,
            bold: true,
            italic: true,
          })
        );
        i = closeIdx + 3;
        continue;
      }
    }

    // 7. Bold (** or __)
    if ((ch === '*' || ch === '_') && src.slice(i, i + 2) === ch.repeat(2)) {
      const isUnderscore = ch === '_';
      const prevChar = i > 0 ? src[i - 1] : '';
      if (!isUnderscore || !/\w/.test(prevChar)) {
        const closeIdx = findClosingDelimiter(src, i + 2, ch.repeat(2), isUnderscore);
        if (closeIdx !== -1) {
          flush();
          result.push(
            ...parseInlines(src.slice(i + 2, closeIdx), ctx, {
              ...inheritedMarks,
              bold: true,
            })
          );
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 8. Strikethrough (~~ in GFM, or single ~ in Slack mrkdwn)
    if (ch === '~') {
      if (src[i + 1] === '~') {
        const closeIdx = findClosingDelimiter(src, i + 2, '~~', false);
        if (closeIdx !== -1) {
          flush();
          result.push(
            ...parseInlines(src.slice(i + 2, closeIdx), ctx, {
              ...inheritedMarks,
              strike: true,
            })
          );
          i = closeIdx + 2;
          continue;
        }
      } else if (ctx.slackMrkdwn) {
        const prevChar = i > 0 ? src[i - 1] : '';
        if (!/\w/.test(prevChar)) {
          const closeIdx = findClosingDelimiter(src, i + 1, '~', true);
          if (closeIdx !== -1) {
            flush();
            result.push(
              ...parseInlines(src.slice(i + 1, closeIdx), ctx, {
                ...inheritedMarks,
                strike: true,
              })
            );
            i = closeIdx + 1;
            continue;
          }
        }
      }
    }

    // 9. Italic (* or _, or *bold* in Slack mrkdwn)
    if (ch === '*' || ch === '_') {
      const isUnderscore = ch === '_';
      const prevChar = i > 0 ? src[i - 1] : '';
      const nextChar = i + 1 < len ? src[i + 1] : '';
      // Avoid triggering on snake_case_identifiers or standalone `* ` bullets
      const validOpen =
        nextChar &&
        !/\s/.test(nextChar) &&
        nextChar !== ch &&
        (!isUnderscore || !/\w/.test(prevChar));

      if (validOpen) {
        const closeIdx = findClosingDelimiter(src, i + 1, ch, isUnderscore);
        if (closeIdx !== -1) {
          flush();
          const markUpdate =
            ctx.slackMrkdwn && ch === '*'
              ? { ...inheritedMarks, bold: true }
              : { ...inheritedMarks, italic: true };
          result.push(...parseInlines(src.slice(i + 1, closeIdx), ctx, markUpdate));
          i = closeIdx + 1;
          continue;
        }
      }
    }

    buf += ch;
    i += 1;
  }

  flush();
  return compactInlines(result);
}

function findClosingBackticks(src, fromIdx, count) {
  let i = fromIdx;
  while (i < src.length) {
    if (src[i] === '`') {
      let run = 1;
      while (i + run < src.length && src[i + run] === '`') run += 1;
      if (run === count) return i;
      i += run;
    } else {
      i += 1;
    }
  }
  return -1;
}

function findClosingDelimiter(src, fromIdx, delim, wordBoundaryCheck) {
  const dLen = delim.length;
  // Opening content must not start with whitespace
  if (fromIdx >= src.length || /\s/.test(src[fromIdx])) return -1;

  let i = fromIdx;
  while (i <= src.length - dLen) {
    if (src[i] === '\\') {
      i += 2;
      continue;
    }
    if (src[i] === '`') {
      // Skip inline code spans when searching for emphasis closers
      let tickRun = 1;
      while (i + tickRun < src.length && src[i + tickRun] === '`') tickRun += 1;
      const closeTick = findClosingBackticks(src, i + tickRun, tickRun);
      if (closeTick !== -1) {
        i = closeTick + tickRun;
        continue;
      }
    }
    if (src.slice(i, i + dLen) === delim) {
      const prevChar = i > fromIdx ? src[i - 1] : '';
      const nextChar = i + dLen < src.length ? src[i + dLen] : '';
      // Must not end with whitespace; for underscore check word boundary after
      if (
        prevChar &&
        !/\s/.test(prevChar) &&
        (!wordBoundaryCheck || !/\w/.test(nextChar))
      ) {
        return i;
      }
    }
    i += 1;
  }
  return -1;
}

/**
 * Matches `[label](href "title")` supporting balanced nested parentheses in URLs
 * (e.g. `https://en.wikipedia.org/wiki/Format_(text)`).
 */
function matchMarkdownLink(src, openBracketIdx) {
  if (src[openBracketIdx] !== '[') return null;

  // Find matching `]` allowing nested brackets
  let depth = 0;
  let closeBracket = -1;
  for (let i = openBracketIdx; i < src.length; i += 1) {
    if (src[i] === '\\') {
      i += 1;
      continue;
    }
    if (src[i] === '[') depth += 1;
    else if (src[i] === ']') {
      depth -= 1;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket === -1 || src[closeBracket + 1] !== '(') return null;

  // Find matching `)` with balanced parentheses
  let pDepth = 0;
  let closeParen = -1;
  for (let i = closeBracket + 1; i < src.length; i += 1) {
    if (src[i] === '\\') {
      i += 1;
      continue;
    }
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen === -1) return null;

  const label = src.slice(openBracketIdx + 1, closeBracket);
  let targetRaw = src.slice(closeBracket + 2, closeParen).trim();
  let title = '';

  const titleMatch = targetRaw.match(/^(.+?)\s+(?:"([^"]*)"|'([^']*)')$/);
  if (titleMatch) {
    targetRaw = titleMatch[1].trim();
    title = titleMatch[2] ?? titleMatch[3] ?? '';
  }

  // Strip angle-bracket wrapped URL `<https://...>`
  if (targetRaw.startsWith('<') && targetRaw.endsWith('>')) {
    targetRaw = targetRaw.slice(1, -1);
  }

  if (!targetRaw) return null;

  return {
    label,
    href: targetRaw,
    title,
    endIndex: closeParen + 1,
  };
}
