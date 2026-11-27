/**
 * Plain Text & Terminal / CLI Output Cleaner -> Canonical IR Parser.
 *
 * Handles:
 * - Standard plain text with faithful paragraph vs single-newline preservation
 * - Unicode bullets (•, ◦, ▪, ▸, -, *) and numbered lists (1., 2))
 * - Terminal / Claude Code CLI artifacts:
 *   - ANSI escape codes
 *   - Claude CLI glyphs (⏺, ⎿, ❯)
 *   - Uniform leading terminal margin indentation (e.g., 2 spaces on every line)
 *   - Smart unwrapping of 75-100 column hard-wrapped prose lines while protecting lists & code
 */

import {
  compactInlines,
  createDocument,
  createLineBreak,
  createParagraph,
  createText,
} from '../ir.js';
import { buildNestedListsFromFlatItems } from './slackTextyParser.js';

const ANSI_REGEX = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * Cleans terminal / CLI formatting artifacts from raw plain text.
 * Returns `{ text, cleaned }` so callers can either feed cleaned text into
 * the Markdown parser or the Plain Text parser.
 */
export function cleanTerminalText(rawText = '', unwrapHardWraps = true) {
  let text = String(rawText || '').replace(/\r\n?/g, '\n');
  let changed = false;

  // 1. Strip ANSI escape sequences
  if (ANSI_REGEX.test(text)) {
    text = text.replace(ANSI_REGEX, '');
    changed = true;
  }

  let lines = text.split('\n');

  // 2. Strip Claude CLI / terminal prompt prefixes (`⏺ `, `● `, `⎿ `)
  const strippedGlyphs = lines.map((line) => {
    const m = line.match(/^([ \t]*)[⏺●⎿❯][ \t]+(.*)$/);
    if (m) {
      changed = true;
      return m[1] + m[2];
    }
    return line;
  });
  lines = strippedGlyphs;

  // 3. Dedent uniform leading margin (e.g., Claude CLI wraps every response line with 2 leading spaces)
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length >= 2) {
    const minIndent = Math.min(
      ...nonEmpty.map((l) => {
        const m = l.match(/^ */);
        return m ? m[0].length : 0;
      })
    );
    if (minIndent >= 2) {
      lines = lines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : l.trimStart()));
      changed = true;
    }
  }

  // 4. Smartly unwrap hard-wrapped terminal lines while preserving headings, lists, fences, and blank lines
  if (unwrapHardWraps) {
    const unwrapped = [];
    let inFence = false;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trimEnd();

      if (/^ {0,3}(`{3,}|~{3,})/.test(line)) {
        inFence = !inFence;
        unwrapped.push(line);
        continue;
      }
      if (inFence) {
        unwrapped.push(lines[i]);
        continue;
      }

      if (line.trim() === '') {
        unwrapped.push('');
        continue;
      }

      const prevIdx = unwrapped.length - 1;
      const prev = prevIdx >= 0 ? unwrapped[prevIdx] : '';

      const isCurrentStructural =
        /^[ \t]*(?:#{1,6}[ \t]|[-*+•◦▪][ \t]|\d+[.)][ \t]|>[ \t]?|\||[-*_]{3,}[ \t]*$)/.test(
          line
        );
      const isPrevStructuralNonJoinable =
        prev === '' ||
        /^[ \t]*(?:#{1,6}[ \t]|>[ \t]?|\||[-*_]{3,}[ \t]*$)/.test(prev);

      // Should this line join onto the previous wrapped line?
      const trimmedCur = line.trim();
      const prevLength = prev.trim().length;
      const looksHardWrapped =
        !isCurrentStructural &&
        !isPrevStructuralNonJoinable &&
        prevLength >= 48 &&
        !/[.!?:;]$/.test(prev.trim()) &&
        (/^[a-z0-9("'`]/.test(trimmedCur) || /^ {2,}\S/.test(line));

      if (looksHardWrapped) {
        changed = true;
        if (/[a-zA-Z]-$/.test(prev) && /^[a-z]/.test(trimmedCur)) {
          unwrapped[prevIdx] = prev.slice(0, -1) + trimmedCur;
        } else {
          unwrapped[prevIdx] = `${prev} ${trimmedCur}`;
        }
      } else {
        unwrapped.push(line);
      }
    }

    lines = unwrapped;
  }

  return {
    text: lines.join('\n'),
    cleaned: changed,
  };
}

/**
 * Parses plain text (preserving single newlines as `line_break`, blank lines as paragraphs,
 * and clean Unicode/ASCII bullet/numbered lists as real lists).
 */
export function parsePlainText(rawText = '', options = {}, fixes = []) {
  let text = String(rawText || '').replace(/\r\n?/g, '\n');

  if (options.unwrapTerminal) {
    const cleaned = cleanTerminalText(text, true);
    text = cleaned.text;
    if (cleaned.cleaned) {
      fixes.push('cleaned terminal wrapping & CLI markers');
    }
  }

  const lines = text.split('\n');
  const blocks = [];
  let i = 0;
  let sawBlankBefore = false;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      sawBlankBefore = true;
      i += 1;
      continue;
    }

    // Detect bullet or numbered list runs (only if 2+ items or Unicode bullet •/◦/▪)
    const listMatch = matchPlainListLine(line);
    if (listMatch && (listMatch.isUnicodeBullet || (i + 1 < lines.length && matchPlainListLine(lines[i + 1])))) {
      const entries = [];
      while (i < lines.length) {
        const m = matchPlainListLine(lines[i]);
        if (!m) break;
        entries.push({
          ordered: m.ordered,
          start: m.start || 1,
          indent: Math.floor(m.indent / 2),
          inlines: [createText(m.content)],
        });
        i += 1;
      }
      blocks.push(...buildNestedListsFromFlatItems(entries));
      sawBlankBefore = false;
      continue;
    }

    // Paragraph lines separated by single newline -> explicit line_break nodes
    const paraInlines = [];
    while (i < lines.length && lines[i].trim() !== '') {
      const nextList = matchPlainListLine(lines[i]);
      if (paraInlines.length > 0 && nextList && nextList.isUnicodeBullet) {
        break;
      }
      if (paraInlines.length > 0) {
        paraInlines.push(createLineBreak(true));
      }
      paraInlines.push(createText(lines[i]));
      i += 1;
    }
    blocks.push(createParagraph(compactInlines(paraInlines), { blankBefore: sawBlankBefore }));
    sawBlankBefore = false;
  }

  return createDocument(blocks);
}

function matchPlainListLine(line = '') {
  const ul = line.match(/^([ \t]*)([•◦▪▸]|[-*])[ \t]+(.+)$/);
  if (ul) {
    return {
      ordered: false,
      isUnicodeBullet: /[•◦▪▸]/.test(ul[2]),
      indent: ul[1].replace(/\t/g, '  ').length,
      content: ul[3].trim(),
    };
  }
  const ol = line.match(/^([ \t]*)(\d+)[.)][ \t]+(.+)$/);
  if (ol) {
    return {
      ordered: true,
      start: parseInt(ol[2], 10) || 1,
      isUnicodeBullet: false,
      indent: ol[1].replace(/\t/g, '  ').length,
      content: ol[3].trim(),
    };
  }
  return null;
}
