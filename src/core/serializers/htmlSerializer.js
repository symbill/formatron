/**
 * Target-Aware HTML Serializers for Formatron.
 *
 * Targets:
 * - 'preview'     : Clean semantic HTML rendered inside Formatron's live canvas
 * - 'universal'   : Maximum cross-app compatibility HTML (dark-mode safe, tight lists, clean styles)
 * - 'google-docs' : Tailored for Google Docs' paste parser (monospace code table boxes, visible table borders, tight lists, clean pt margins)
 * - 'gmail'       : Tailored for Gmail compose & Gmail Dark Mode (100% inline CSS, inherits body text/bg color, translucent inline code)
 * - 'slack'       : Slack-compatible HTML fallback (paired with native `slack/texty` Delta & `mrkdwn` plain text)
 * - 'circle'      : TipTap/ProseMirror HTML with explicit `<p><br></p>` spacers for Circle posts & comments
 */

import { inspectDocumentStats } from '../ir.js';
import { serializeAlignedAsciiTable } from './plainTextSerializer.js';

export const TARGET_PROFILES = {
  universal: {
    id: 'universal',
    label: 'Universal',
    buttonLabel: 'Copy Rich Text',
    description: 'Clean semantic HTML + plain text fallback — works cleanly across Docs, Gmail, Notion, Outlook, Linear & more.',
  },
  'google-docs': {
    id: 'google-docs',
    label: 'Google Docs',
    buttonLabel: 'Copy for Google Docs',
    description: 'Tight lists (no double-spaced bullets), bordered tables, and shaded monospace code boxes that survive Docs paste.',
  },
  gmail: {
    id: 'gmail',
    label: 'Gmail',
    buttonLabel: 'Copy for Gmail',
    description: '100% inline styles engineered to survive Gmail sanitization and adapt cleanly to both Light & Dark Mode.',
  },
  slack: {
    id: 'slack',
    label: 'Slack',
    buttonLabel: 'Copy for Slack',
    description: 'Native Slack rich text (`slack/texty` Delta) with true nested lists + clean HTML & mrkdwn fallbacks.',
  },
  circle: {
    id: 'circle',
    label: 'Circle',
    buttonLabel: 'Copy for Circle',
    description: 'Clean TipTap/ProseMirror HTML with explicit paragraph blank-line spacers for Circle posts & comments.',
  },
  markdown: {
    id: 'markdown',
    label: 'Markdown',
    buttonLabel: 'Copy Markdown',
    description: 'Pristine GitHub-Flavored Markdown for VS Code, Antigravity, Claude, GitHub, and Obsidian.',
  },
  plain: {
    id: 'plain',
    label: 'Plain Text',
    buttonLabel: 'Copy Plain Text',
    description: 'Clean Unicode plain text with readable bullets, indentation, and aligned columns.',
  },
};

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str = '') {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

function sanitizeHref(href = '') {
  const trimmed = String(href || '').trim();
  if (/^(?:https?:|mailto:|tel:|#|\/)/i.test(trimmed)) return trimmed;
  return '';
}

/**
 * Returns user-facing transparency notes explaining any target-specific adaptations
 * that will be applied for the current document + selected target.
 */
export function getTargetAdaptations(doc, targetId = 'universal') {
  const stats = inspectDocumentStats(doc);
  const notes = [];

  if (targetId === 'slack') {
    if (stats.headings > 0) {
      notes.push(
        `${stats.headings} heading${stats.headings > 1 ? 's' : ''} → bold lines (Slack has no heading blocks in chat)`
      );
    }
    if (stats.tables > 0) {
      notes.push(
        `${stats.tables} table${stats.tables > 1 ? 's' : ''} → aligned monospace code block${stats.tables > 1 ? 's' : ''}`
      );
    }
    if (stats.maxListDepth > 1) {
      notes.push(
        `Nested lists (${stats.maxListDepth} levels) preserved via native slack/texty Delta`
      );
    }
  } else if (targetId === 'google-docs') {
    if (stats.codeBlocks > 0) {
      notes.push(
        `${stats.codeBlocks} code block${stats.codeBlocks > 1 ? 's' : ''} → monospace shaded box${stats.codeBlocks > 1 ? 'es' : ''} with preserved indentation`
      );
    }
    if (stats.tables > 0) {
      notes.push('Explicit table borders applied so Google Docs keeps gridlines visible');
    }
  } else if (targetId === 'gmail') {
    notes.push('Dark-mode safe inline styles (body text inherits Gmail theme color)');
  } else if (targetId === 'circle') {
    notes.push('Explicit blank-line spacers (<p><br></p>) added between paragraphs for Circle comments & posts');
    if (stats.tables > 0) {
      notes.push(
        `${stats.tables} table${stats.tables > 1 ? 's' : ''} → aligned monospace code block${stats.tables > 1 ? 's' : ''}`
      );
    }
  }

  return notes;
}

/**
 * Main HTML serializer entry point.
 */
export function serializeToHtml(doc, target = 'universal', options = {}) {
  if (!doc || !Array.isArray(doc.children)) return '';
  const ctx = {
    target,
    compact: options.newlineMode === 'compact',
    capsHeadings: options.slackHeadingStyle === 'caps-bold',
  };

  const renderedBlocks = [];
  for (const block of doc.children) {
    const isBlankPara =
      block.type === 'paragraph' && (!block.children || block.children.length === 0);
    const html = renderBlock(block, ctx);
    if (!html) continue;

    // Circle (TipTap / ProseMirror) comment & chat composers collapse <p> margins to 0px.
    // Inserting an explicit empty `<p><br></p>` spacer between top-level blocks (except in Compact mode,
    // directly after a heading, or adjacent to an already-empty paragraph) preserves visible paragraph gaps!
    const prev = renderedBlocks[renderedBlocks.length - 1];
    if (
      target === 'circle' &&
      !ctx.compact &&
      prev &&
      prev.type !== 'heading' &&
      !prev.isBlankPara &&
      !isBlankPara
    ) {
      renderedBlocks.push({ type: 'spacer', isBlankPara: true, html: '<p><br></p>' });
    }

    renderedBlocks.push({ type: block.type, isBlankPara, html });
  }

  return renderedBlocks.map((b) => b.html).join('\n');
}

function renderBlock(block, ctx) {
  if (!block) return '';

  switch (block.type) {
    case 'paragraph':
      return renderParagraph(block, ctx);
    case 'heading':
      return renderHeading(block, ctx);
    case 'list':
      return renderList(block, ctx, 0);
    case 'code_block':
      return renderCodeBlock(block, ctx);
    case 'blockquote':
      return renderBlockquote(block, ctx);
    case 'table':
      return renderTable(block, ctx);
    case 'horizontal_rule':
      return renderHorizontalRule(ctx);
    default:
      return '';
  }
}

function renderParagraph(block, ctx) {
  const inner = renderInlines(block.children, ctx);
  const content = inner || (block.children && block.children.length === 0 ? '<br>' : '');
  if (!content) return '';

  if (ctx.target === 'preview') {
    return `<p>${content}</p>`;
  }

  if (ctx.target === 'google-docs') {
    const mb = ctx.compact ? '0pt' : '8pt';
    return `<p style="margin-top:0pt;margin-bottom:${mb};line-height:1.4;">${content}</p>`;
  }

  if (ctx.target === 'gmail') {
    const mb = ctx.compact ? '0px' : '10px';
    return `<p style="margin:0 0 ${mb} 0;line-height:1.5;">${content}</p>`;
  }

  if (ctx.target === 'slack' || ctx.target === 'circle') {
    return `<p>${content}</p>`;
  }

  // Universal
  const mb = ctx.compact ? '0' : '0.75em';
  return `<p style="margin:0 0 ${mb} 0;">${content}</p>`;
}

function renderHeading(block, ctx) {
  const level = Math.max(1, Math.min(6, block.level || 1));
  const inner = renderInlines(block.children, ctx);
  if (!inner) return '';

  if (ctx.target === 'preview') {
    return `<h${level}>${inner}</h${level}>`;
  }

  if (ctx.target === 'circle') {
    // Circle TipTap editor natively supports H1-H3 cleanly
    const circleLevel = Math.min(3, level);
    return `<h${circleLevel}>${inner}</h${circleLevel}>`;
  }

  if (ctx.target === 'slack') {
    const text =
      ctx.capsHeadings && level <= 2 ? inner.toUpperCase() : inner;
    return `<p><b>${text}</b></p>`;
  }

  const sizesPt = { 1: '20pt', 2: '16pt', 3: '13.5pt', 4: '12pt', 5: '11pt', 6: '10.5pt' };
  const sizesPx = { 1: '24px', 2: '20px', 3: '17px', 4: '15px', 5: '14px', 6: '13px' };

  if (ctx.target === 'google-docs') {
    return `<h${level} style="margin-top:12pt;margin-bottom:4pt;font-size:${sizesPt[level]};font-weight:700;line-height:1.25;">${inner}</h${level}>`;
  }

  if (ctx.target === 'gmail') {
    return `<h${level} style="margin:14px 0 6px 0;font-size:${sizesPx[level]};font-weight:700;line-height:1.3;">${inner}</h${level}>`;
  }

  // Universal: clean semantic <hN>
  return `<h${level} style="margin:1em 0 0.4em 0;line-height:1.3;">${inner}</h${level}>`;
}

function renderList(listBlock, ctx, depth = 0) {
  const tag = listBlock.ordered ? 'ol' : 'ul';
  const startAttr =
    listBlock.ordered && listBlock.start && listBlock.start !== 1
      ? ` start="${listBlock.start}"`
      : '';

  const itemsHtml = (listBlock.items || [])
    .map((item) => renderListItem(item, ctx, depth))
    .filter(Boolean)
    .join('\n');

  if (!itemsHtml) return '';

  if (ctx.target === 'preview') {
    const hasTasks = (listBlock.items || []).some((it) => it.checked !== null && it.checked !== undefined);
    const cls = hasTasks ? ' class="ft-task-list"' : '';
    return `<${tag}${startAttr}${cls}>\n${itemsHtml}\n</${tag}>`;
  }

  if (ctx.target === 'slack' || ctx.target === 'circle') {
    return `<${tag}${startAttr}>${itemsHtml}</${tag}>`;
  }

  if (ctx.target === 'google-docs') {
    const style = depth === 0 ? 'margin-top:0pt;margin-bottom:8pt;padding-left:24pt;' : 'margin-top:2pt;margin-bottom:2pt;padding-left:20pt;';
    return `<${tag}${startAttr} style="${style}">${itemsHtml}</${tag}>`;
  }

  if (ctx.target === 'gmail') {
    const style = depth === 0 ? 'margin:0 0 10px 0;padding-left:24px;' : 'margin:2px 0;padding-left:22px;';
    return `<${tag}${startAttr} style="${style}">${itemsHtml}</${tag}>`;
  }

  // Universal
  const style = depth === 0 ? 'margin:0 0 0.75em 0;padding-left:1.5em;' : 'margin:0.15em 0;padding-left:1.5em;';
  return `<${tag}${startAttr} style="${style}">${itemsHtml}</${tag}>`;
}

function renderListItem(item, ctx, depth) {
  const children = item.children || [];
  if (children.length === 0) return '';

  let taskPrefix = '';
  if (item.checked === true) {
    taskPrefix =
      ctx.target === 'preview'
        ? '<span class="ft-checkbox ft-checkbox-checked" aria-label="Checked">☑</span> '
        : '☑ ';
  } else if (item.checked === false) {
    taskPrefix =
      ctx.target === 'preview'
        ? '<span class="ft-checkbox" aria-label="Unchecked">☐</span> '
        : '☐ ';
  }

  // CRITICAL: Never wrap simple single-paragraph list items in `<p>` inside `<li>`!
  // That single quirk is what causes double-spaced bullets in Google Docs, Gmail, and Slack.
  const parts = [];
  children.forEach((child, idx) => {
    if (child.type === 'paragraph') {
      const inner = renderInlines(child.children, ctx);
      if (idx === 0) {
        parts.push(`${taskPrefix}${inner}`);
      } else {
        parts.push(`<br>${inner}`);
      }
    } else if (child.type === 'list') {
      parts.push(renderList(child, ctx, depth + 1));
    } else {
      parts.push(renderBlock(child, ctx));
    }
  });

  if (ctx.target === 'preview') {
    const cls = item.checked !== null && item.checked !== undefined ? ' class="ft-task-item"' : '';
    return `<li${cls}>${parts.join('')}</li>`;
  }

  if (ctx.target === 'google-docs') {
    return `<li style="margin-bottom:2pt;line-height:1.4;">${parts.join('')}</li>`;
  }

  if (ctx.target === 'gmail') {
    return `<li style="margin-bottom:3px;line-height:1.5;">${parts.join('')}</li>`;
  }

  return `<li>${parts.join('')}</li>`;
}

function renderCodeBlock(block, ctx) {
  const code = String(block.code || '');
  const lang = block.language || '';

  if (ctx.target === 'preview') {
    const badge = lang ? `<div class="ft-code-lang">${escapeHtml(lang)}</div>` : '';
    const langAttr = lang ? ` class="language-${escapeAttr(lang)}"` : '';
    return `<div class="ft-code-block">${badge}<pre><code${langAttr}>${escapeHtml(code)}</code></pre></div>`;
  }

  if (ctx.target === 'google-docs') {
    // Google Docs preserves indentation, monospace font, and gray shading reliably inside a 1x1 styled table
    // with `&nbsp;` for leading/consecutive spaces and `<br>` for newlines!
    const preserved = code
      .split('\n')
      .map((line) =>
        escapeHtml(line)
          .replace(/\t/g, '&nbsp;&nbsp;&nbsp;&nbsp;')
          .replace(/^ +/g, (m) => '&nbsp;'.repeat(m.length))
          .replace(/ {2,}/g, (m) => ' ' + '&nbsp;'.repeat(m.length - 1))
      )
      .join('<br>');
    return `<table style="border-collapse:collapse;width:100%;margin-top:4pt;margin-bottom:10pt;"><tbody><tr><td style="background-color:#f6f8fa;border:1px solid #d0d7de;padding:8pt 10pt;font-family:'Roboto Mono','Courier New',monospace;font-size:9.5pt;color:#24292e;line-height:1.45;white-space:pre-wrap;">${preserved}</td></tr></tbody></table>`;
  }

  if (ctx.target === 'gmail') {
    return `<pre style="font-family:Consolas,'Courier New',Courier,monospace;font-size:13px;line-height:1.45;background-color:#f6f8fa;color:#24292e;border:1px solid #e1e4e8;border-radius:6px;padding:10px 12px;margin:0 0 12px 0;white-space:pre-wrap;overflow-x:auto;"><code>${escapeHtml(code)}</code></pre>`;
  }

  if (ctx.target === 'slack') {
    return `<pre>${escapeHtml(code)}</pre>`;
  }

  if (ctx.target === 'circle') {
    const langClass = lang ? ` class="language-${escapeAttr(lang)}"` : '';
    return `<pre><code${langClass}>${escapeHtml(code)}</code></pre>`;
  }

  // Universal
  const langClass = lang ? ` class="language-${escapeAttr(lang)}"` : '';
  return `<pre style="font-family:Consolas,'Courier New',monospace;font-size:0.9em;background-color:#f6f8fa;color:#24292e;border:1px solid #e1e4e8;border-radius:4px;padding:10px 12px;margin:0 0 0.9em 0;white-space:pre-wrap;"><code${langClass}>${escapeHtml(code)}</code></pre>`;
}

function renderBlockquote(block, ctx) {
  const inner = (block.children || [])
    .map((child) => renderBlock(child, ctx))
    .filter(Boolean)
    .join('\n');
  if (!inner) return '';

  if (ctx.target === 'preview' || ctx.target === 'slack' || ctx.target === 'circle') {
    return `<blockquote>${inner}</blockquote>`;
  }

  if (ctx.target === 'google-docs') {
    return `<blockquote style="border-left:3pt solid #cbd5e1;margin-top:4pt;margin-bottom:8pt;margin-left:18pt;padding-left:10pt;color:#475569;">${inner}</blockquote>`;
  }

  if (ctx.target === 'gmail') {
    return `<blockquote style="border-left:3px solid #cbd5e1;margin:0 0 12px 0;padding:2px 0 2px 12px;opacity:0.85;">${inner}</blockquote>`;
  }

  // Universal
  return `<blockquote style="border-left:3px solid #cbd5e1;margin:0 0 0.8em 0;padding:2px 0 2px 12px;">${inner}</blockquote>`;
}

function renderTable(block, ctx) {
  if (ctx.target === 'slack' || ctx.target === 'circle') {
    const ascii = serializeAlignedAsciiTable(block);
    if (!ascii) return '';
    return ctx.target === 'circle'
      ? `<pre><code>${escapeHtml(ascii)}</code></pre>`
      : `<pre>${escapeHtml(ascii)}</pre>`;
  }

  const tableStyle =
    ctx.target === 'preview'
      ? ''
      : ctx.target === 'google-docs'
        ? ' style="border-collapse:collapse;width:100%;margin-top:4pt;margin-bottom:10pt;"'
        : ' style="border-collapse:collapse;margin:0 0 12px 0;"';

  const thStyle = (align) => {
    if (ctx.target === 'preview') return align ? ` style="text-align:${align};"` : '';
    const alignCss = align ? `text-align:${align};` : 'text-align:left;';
    if (ctx.target === 'gmail') {
      return ` style="border:1px solid #d0d7de;padding:6px 10px;background-color:rgba(127,127,127,0.1);font-weight:700;${alignCss}"`;
    }
    return ` style="border:1px solid #cbd5e1;padding:6px 10px;background-color:#f1f5f9;font-weight:700;${alignCss}"`;
  };

  const tdStyle = (align) => {
    if (ctx.target === 'preview') return align ? ` style="text-align:${align};"` : '';
    const alignCss = align ? `text-align:${align};` : '';
    return ` style="border:1px solid #cbd5e1;padding:6px 10px;${alignCss}"`;
  };

  const alignments = block.alignments || [];
  let headHtml = '';
  if (block.header) {
    const cells = (block.header.cells || [])
      .map((c, idx) => `<th${thStyle(alignments[idx])}>${renderInlines(c.children, ctx)}</th>`)
      .join('');
    headHtml = `<thead><tr>${cells}</tr></thead>`;
  }

  const bodyRows = (block.rows || [])
    .map((row) => {
      const cells = (row.cells || [])
        .map((c, idx) => `<td${tdStyle(alignments[idx])}>${renderInlines(c.children, ctx)}</td>`)
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('\n');

  const bodyHtml = bodyRows ? `<tbody>${bodyRows}</tbody>` : '';
  return `<table${tableStyle}>${headHtml}${bodyHtml}</table>`;
}

function renderHorizontalRule(ctx) {
  if (ctx.target === 'preview' || ctx.target === 'circle') return '<hr>';
  if (ctx.target === 'slack') return '<p>──────────</p>';
  if (ctx.target === 'gmail' || ctx.target === 'google-docs' || ctx.target === 'universal') {
    return '<hr style="border:0;border-top:1px solid #cbd5e1;margin:12px 0;">';
  }
  return '<hr>';
}

function renderInlines(inlines = [], ctx) {
  let out = '';
  for (const node of inlines || []) {
    if (!node) continue;

    if (node.type === 'line_break') {
      out += '<br>';
      continue;
    }

    if (node.type === 'image') {
      const safeSrc = sanitizeHref(node.src);
      if (safeSrc) {
        const titleAttr = node.title ? ` title="${escapeAttr(node.title)}"` : '';
        out += `<img src="${escapeAttr(safeSrc)}" alt="${escapeAttr(node.alt || '')}"${titleAttr} style="max-width:100%;">`;
      } else if (node.alt) {
        out += escapeHtml(node.alt);
      }
      continue;
    }

    if (node.type === 'link') {
      const inner = renderInlines(node.children, ctx);
      const safeHref = sanitizeHref(node.href);
      if (!safeHref) {
        out += inner;
      } else {
        const titleAttr = node.title ? ` title="${escapeAttr(node.title)}"` : '';
        const targetAttrs = ctx.target === 'preview' ? ' target="_blank" rel="noopener noreferrer"' : '';
        const styleAttr = ctx.target === 'gmail' ? ' style="color:#1a73e8;text-decoration:underline;"' : '';
        out += `<a href="${escapeAttr(safeHref)}"${titleAttr}${targetAttrs}${styleAttr}>${inner}</a>`;
      }
      continue;
    }

    if (node.type === 'text') {
      out += renderMarkedText(node.value, node.marks || {}, ctx);
    }
  }
  return out;
}

function renderMarkedText(value, marks, ctx) {
  let html = escapeHtml(value);
  if (!marks || Object.keys(marks).length === 0) return html;

  if (marks.code) {
    if (ctx.target === 'preview' || ctx.target === 'slack' || ctx.target === 'circle') {
      html = `<code>${html}</code>`;
    } else if (ctx.target === 'google-docs') {
      html = `<code style="font-family:'Roboto Mono','Courier New',monospace;font-size:9.5pt;background-color:#f1f3f4;padding:1px 3px;">${html}</code>`;
    } else if (ctx.target === 'gmail') {
      html = `<code style="font-family:Consolas,'Courier New',monospace;font-size:0.92em;background-color:rgba(127,127,127,0.14);padding:1px 4px;border-radius:3px;">${html}</code>`;
    } else {
      html = `<code style="font-family:Consolas,'Courier New',monospace;font-size:0.92em;background-color:rgba(127,127,127,0.12);padding:1px 4px;border-radius:3px;">${html}</code>`;
    }
  }

  const boldTag = ctx.target === 'slack' ? 'b' : 'strong';
  const italicTag = ctx.target === 'slack' ? 'i' : 'em';

  if (marks.bold) html = `<${boldTag}>${html}</${boldTag}>`;
  if (marks.italic) html = `<${italicTag}>${html}</${italicTag}>`;
  if (marks.strike) html = `<s>${html}</s>`;
  if (marks.underline && ctx.target !== 'slack') html = `<u>${html}</u>`;
  if (marks.sup) html = `<sup>${html}</sup>`;
  if (marks.sub) html = `<sub>${html}</sub>`;

  if (marks.color || marks.bgColor) {
    const styles = [];
    if (marks.color) styles.push(`color:${escapeAttr(marks.color)}`);
    if (marks.bgColor) styles.push(`background-color:${escapeAttr(marks.bgColor)}`);
    html = `<span style="${styles.join(';')}">${html}</span>`;
  }

  return html;
}
