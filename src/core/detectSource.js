/**
 * Source Application & Input Format Detector.
 *
 * Inspects clipboard MIME types, HTML signatures, and plain-text heuristics to
 * identify where pasted content came from (Google Docs, Gmail, Slack, VS Code,
 * Claude, Antigravity, Microsoft Word, Notion, Terminal/CLI, Raw Markdown, etc.)
 * and recommend the highest-fidelity parsing path.
 */

export const SOURCE_IDS = {
  GOOGLE_DOCS: 'google-docs',
  GMAIL: 'gmail',
  SLACK: 'slack',
  VSCODE_EDITOR: 'vscode-editor',
  VSCODE_PREVIEW: 'vscode-preview',
  CLAUDE: 'claude',
  ANTIGRAVITY: 'antigravity',
  TERMINAL_CLI: 'terminal-cli',
  WORD: 'ms-word',
  NOTION: 'notion',
  CIRCLE: 'circle',
  MARKDOWN: 'markdown',
  RICH_HTML: 'rich-html',
  PLAIN_TEXT: 'plain-text',
};

/**
 * Scores a plain-text string for Markdown likelihood.
 * Returns { score, isLikelyMarkdown, signals, isSlackMrkdwn }.
 */
export function analyzeMarkdownLikelihood(text = '') {
  const normalized = String(text || '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return { score: 0, isLikelyMarkdown: false, isSlackMrkdwn: false, signals: [] };
  }

  let score = 0;
  let slackScore = 0;
  const signals = [];
  const lines = normalized.split('\n');

  // Fenced code blocks: ``` or ~~~
  if (/^ {0,3}(`{3,}|~{3,})[^\n]*$/m.test(normalized)) {
    score += 4;
    signals.push('fenced code block');
  }

  // ATX headings: # Title
  if (/^ {0,3}#{1,6}[ \t]+\S/m.test(normalized)) {
    score += 3;
    signals.push('markdown headings');
  }

  // Markdown links: [text](https://...)
  if (/\[[^\]\n]+\]\((?:https?:\/\/|mailto:|\/|#)[^)\s]+(?:\s+"[^"]*")?\)/.test(normalized)) {
    score += 3;
    signals.push('markdown links');
  }

  // Bold **text** or __text__
  if (/(^|[^\w\\])(\*\*|__)(?=\S)(.+?)(?<=\S)\2([^\w]|$)/.test(normalized)) {
    score += 2.5;
    signals.push('markdown bold');
  }

  // Strikethrough ~~text~~
  if (/~~(?=\S)(.+?)(?<=\S)~~/.test(normalized)) {
    score += 2;
    signals.push('strikethrough');
  }

  // Inline code `code`
  if (/`[^`\n]+`/.test(normalized)) {
    score += 1.5;
    signals.push('inline code');
  }

  // GFM Table separator row | --- | --- |
  if (/^\|?[ \t]*:?-{3,}:?[ \t]*\|[ \t]*:?-{3,}:?/m.test(normalized)) {
    score += 4;
    signals.push('markdown table');
  }

  // Task list items - [x] / - [ ]
  if (/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/m.test(normalized)) {
    score += 3;
    signals.push('task list');
  }

  // Bullet or ordered lists (2+ items or combined with another signal)
  const bulletLines = lines.filter((l) => /^[ \t]*[-*+][ \t]+\S/.test(l)).length;
  const orderedLines = lines.filter((l) => /^[ \t]*\d+[.)][ \t]+\S/.test(l)).length;
  if (bulletLines >= 2 || orderedLines >= 2) {
    score += 2;
    signals.push('list syntax');
  } else if (bulletLines === 1 || orderedLines === 1) {
    score += 1;
  }

  // Blockquotes > quote
  if (/^[ \t]*>[ \t]+\S/m.test(normalized)) {
    score += 2;
    signals.push('blockquote');
  }

  // Horizontal rule --- or ***
  if (/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/m.test(normalized)) {
    score += 1.5;
    signals.push('horizontal rule');
  }

  // Italic *text* (only count modestly since plain text can use * for emphasis or Slack mrkdwn)
  if (/(^|[\s(])\*(?=\S)([^*\n]+?)(?<=\S)\*(?=[\s.,;:!?)]|$)/.test(normalized)) {
    score += 1;
    slackScore += 1.5;
  }

  // Slack mrkdwn specific link <https://...|label> or ~strike~
  if (/<https?:\/\/[^|>\s]+\|[^>]+>/.test(normalized)) {
    slackScore += 4;
    score += 3;
    signals.push('slack mrkdwn link');
  }
  if (/(^|[\s(])~(?=\S)([^~\n]+?)(?<=\S)~(?=[\s.,;:!?)]|$)/.test(normalized)) {
    slackScore += 2;
  }

  return {
    score,
    isLikelyMarkdown: score >= 2.5,
    isSlackMrkdwn: slackScore >= 3.5 && !/\*\*[^*\n]+\*\*/.test(normalized),
    signals,
  };
}

/**
 * Detects whether plain text looks like Claude Code / terminal CLI output
 * (ANSI codes, box glyphs, uniform leading 2-space indent, 76-100 col hard wraps).
 */
export function analyzeTerminalOutput(text = '') {
  const normalized = String(text || '').replace(/\r\n?/g, '\n');
  const signals = [];
  let score = 0;

  if (/\u001b\[[0-9;]*[a-zA-Z]/.test(normalized)) {
    score += 5;
    signals.push('ANSI escape codes');
  }
  if (/^[ \t]*[⏺●❯⎿└├│]/m.test(normalized)) {
    score += 4;
    signals.push('CLI markers (⏺/⎿)');
  }

  const nonEmptyLines = normalized.split('\n').filter((l) => l.trim().length > 0);
  if (nonEmptyLines.length >= 3) {
    const indented2 = nonEmptyLines.filter((l) => /^  \S/.test(l)).length;
    if (indented2 / nonEmptyLines.length >= 0.7) {
      score += 2.5;
      signals.push('uniform terminal indent');
    }

    // Check for terminal hard-wrap pattern: consecutive lines around 60-100 chars ending mid-sentence
    let wrappedPairs = 0;
    const rawLines = normalized.split('\n');
    for (let i = 0; i < rawLines.length - 1; i += 1) {
      const cur = rawLines[i].trimEnd();
      const next = rawLines[i + 1].trim();
      if (
        cur.length >= 55 &&
        cur.length <= 105 &&
        next.length > 0 &&
        !/[.!?:;]$/.test(cur) &&
        !/^([#>*\-+]|\d+[.)]|```|~~~|\|)/.test(next) &&
        /^[a-z("'`]/.test(next)
      ) {
        wrappedPairs += 1;
      }
    }
    if (wrappedPairs >= 2) {
      score += 2.5;
      signals.push('hard-wrapped terminal lines');
    }
  }

  return {
    isTerminalLike: score >= 3.5,
    score,
    signals,
  };
}

/**
 * Detects if HTML is actually a VS Code editor syntax-highlighted copy
 * (single outer dark/light monospace container where every line is a div of colored spans).
 */
function isVsCodeSyntaxHighlightedHtml(html = '') {
  if (!html) return false;
  const hasMonospacePre =
    /white-space:\s*pre/i.test(html) &&
    /font-family:[^;"']*(?:Consolas|Menlo|Monaco|Courier|monospace|Droid Sans Mono|Fira Code|JetBrains)/i.test(
      html
    );
  const hasVsCodeWrapper =
    /<div[^>]+style="[^"]*color:\s*#[0-9a-f]{3,6}[^"]*background-color:\s*#[0-9a-f]{3,6}[^"]*font-family:/i.test(
      html
    ) ||
    /<div[^>]+style="[^"]*background-color:\s*#[0-9a-f]{3,6}[^"]*color:\s*#[0-9a-f]{3,6}[^"]*font-family:/i.test(
      html
    );
  return hasMonospacePre && hasVsCodeWrapper;
}

/**
 * Inspects a RawCapture object and returns source metadata + recommended input mode.
 *
 * @param {object} capture
 * @param {string[]} capture.types
 * @param {string} capture.html
 * @param {string} capture.plain
 * @param {string} [capture.slackTexty]
 * @param {string} [capture.vscodeData]
 */
export function detectSource(capture = {}) {
  const types = Array.isArray(capture.types) ? capture.types : [];
  const html = String(capture.html || '');
  const plain = String(capture.plain || '');
  const slackTexty = String(capture.slackTexty || '');
  const vscodeDataRaw = String(capture.vscodeData || '');

  const hasHtml = html.trim().length > 0;
  const hasPlain = plain.trim().length > 0;
  const mdAnalysis = analyzeMarkdownLikelihood(plain);
  const terminalAnalysis = analyzeTerminalOutput(plain);

  // 1. Slack via native `slack/texty` Quill Delta payload
  if (slackTexty.trim().length > 0) {
    return {
      id: SOURCE_IDS.SLACK,
      label: 'Slack (Rich Delta)',
      shortLabel: 'Slack',
      confidence: 'high',
      recommendedInput: 'slack-delta',
      signals: ['slack/texty Quill Delta clipboard format'],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 2. Google Docs via proprietary MIME type or docs-internal-guid
  const hasDocsMime = types.some((t) =>
    t.toLowerCase().includes('google-docs-document-slice')
  );
  if (
    hasDocsMime ||
    /id=["']docs-internal-guid-/i.test(html) ||
    /class=["'][^"']*lst-kix_/i.test(html)
  ) {
    return {
      id: SOURCE_IDS.GOOGLE_DOCS,
      label: 'Google Docs',
      shortLabel: 'Google Docs',
      confidence: 'high',
      recommendedInput: 'html',
      signals: [
        hasDocsMime ? 'google-docs clipboard slice' : 'docs-internal-guid markup',
      ],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 3. VS Code Editor via `vscode-editor-data` MIME or syntax-highlighted wrapper
  let vscodeMode = '';
  if (vscodeDataRaw) {
    try {
      const parsed = JSON.parse(vscodeDataRaw);
      vscodeMode = String(parsed.mode || '').toLowerCase();
    } catch {
      vscodeMode = '';
    }
  }

  if (vscodeDataRaw || isVsCodeSyntaxHighlightedHtml(html)) {
    const isMarkdownFile =
      vscodeMode === 'markdown' ||
      vscodeMode === 'mdx' ||
      (!vscodeMode && mdAnalysis.isLikelyMarkdown);

    return {
      id: SOURCE_IDS.VSCODE_EDITOR,
      label: isMarkdownFile
        ? 'VS Code (Markdown File)'
        : vscodeMode
          ? `VS Code (${vscodeMode})`
          : 'VS Code Editor',
      shortLabel: 'VS Code',
      confidence: 'high',
      recommendedInput: isMarkdownFile ? 'markdown' : 'vscode-code',
      vscodeMode,
      signals: [
        vscodeDataRaw ? `vscode-editor-data (${vscodeMode || 'text'})` : 'VS Code syntax-highlighted HTML',
        ...(isMarkdownFile ? ['parsed source Markdown instead of syntax-highlighted HTML'] : []),
      ],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 4. Slack via HTML signatures
  if (
    hasHtml &&
    (/data-stringify-type=/i.test(html) ||
      /c-mrkdwn__br/i.test(html) ||
      /p-rich_text_(?:section|list)/i.test(html))
  ) {
    return {
      id: SOURCE_IDS.SLACK,
      label: 'Slack',
      shortLabel: 'Slack',
      confidence: 'high',
      recommendedInput: 'html',
      signals: ['Slack rich-text HTML markup'],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 5. Microsoft Word / Office
  if (
    hasHtml &&
    (/class=["']?Mso(?:Normal|ListParagraph|Heading)/i.test(html) ||
      /xmlns:w=["']urn:schemas-microsoft-com:office:word/i.test(html) ||
      /mso-list:/i.test(html))
  ) {
    return {
      id: SOURCE_IDS.WORD,
      label: 'Microsoft Word / Office',
      shortLabel: 'MS Word',
      confidence: 'high',
      recommendedInput: 'html',
      signals: ['Microsoft Office MSO markup'],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 6. Gmail
  if (
    hasHtml &&
    (/class=["'][^"']*gmail_(?:default|quote|attr|signature)/i.test(html) ||
      /data-smartmail=/i.test(html))
  ) {
    return {
      id: SOURCE_IDS.GMAIL,
      label: 'Gmail',
      shortLabel: 'Gmail',
      confidence: 'high',
      recommendedInput: 'html',
      signals: ['Gmail HTML markup'],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 7. Notion
  if (
    hasHtml &&
    (/notion-(?:page-content|selectable|text-block|bulleted_list-block)/i.test(html) ||
      /data-block-id=/i.test(html))
  ) {
    return {
      id: SOURCE_IDS.NOTION,
      label: 'Notion',
      shortLabel: 'Notion',
      confidence: 'high',
      recommendedInput: 'html',
      signals: ['Notion block HTML'],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 7b. Circle (TipTap / ProseMirror)
  if (
    hasHtml &&
    (/circle\.so|circle-editor|ProseMirror-trailingBreak|class=["'][^"']*(?:tiptap|ProseMirror)/i.test(
      html
    ))
  ) {
    return {
      id: SOURCE_IDS.CIRCLE,
      label: /circle/i.test(html) ? 'Circle' : 'Circle / TipTap',
      shortLabel: 'Circle',
      confidence: 'high',
      recommendedInput: 'html',
      signals: ['Circle / TipTap ProseMirror HTML'],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 8. VS Code Markdown Preview / Antigravity / Anthropic Claude Webviews
  if (hasHtml) {
    if (/antigravity|agy-/i.test(html)) {
      return {
        id: SOURCE_IDS.ANTIGRAVITY,
        label: 'Antigravity',
        shortLabel: 'Antigravity',
        confidence: 'high',
        recommendedInput: 'html',
        signals: ['Antigravity rendered webview HTML'],
        mdAnalysis,
        terminalAnalysis,
      };
    }

    if (
      /claude|anthropic|font-claude|prose-claude|data-testid=["'](?:assistant-)?message|data-assistant-message/i.test(
        html
      )
    ) {
      const isVsCodeExt =
        /vscode-webview:\/\/|data-transcript-message/i.test(html);
      return {
        id: SOURCE_IDS.CLAUDE,
        label: isVsCodeExt ? 'Claude (VS Code)' : 'Claude',
        shortLabel: 'Claude',
        confidence: isVsCodeExt ? 'high' : 'medium',
        recommendedInput: 'html',
        signals: [
          isVsCodeExt ? 'Claude VS Code extension HTML' : 'Claude rendered HTML',
        ],
        mdAnalysis,
        terminalAnalysis,
      };
    }

    if (
      /vscode-(?:dark|light|high-contrast)/i.test(html) ||
      /class=["'][^"']*code-line/i.test(html) ||
      /data-line=["']\d+["']/i.test(html)
    ) {
      return {
        id: SOURCE_IDS.VSCODE_PREVIEW,
        label: 'VS Code Preview',
        shortLabel: 'VS Code',
        confidence: 'high',
        recommendedInput: 'html',
        signals: ['VS Code Markdown Preview HTML'],
        mdAnalysis,
        terminalAnalysis,
      };
    }

    // Generic Rich HTML — wait: check if the HTML is just an unformatted wrapper
    // around raw Markdown (happens when copying raw markdown from a web textarea or plain div/span)
    const strippedTags = html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<meta[^>]*>/gi, '')
      .replace(/<\/?(?:html|head|body|div|p|span|br)\b[^>]*>/gi, '');
    const hasRichSemanticTags = /<(?:h[1-6]|strong|b|em|i|ul|ol|li|table|blockquote|pre|code|a\s+href)/i.test(
      strippedTags
    );
    const hasRichInlineStyles =
      /font-weight:\s*(?:bold|[6-9]00)|font-style:\s*italic|text-decoration:\s*(?:line-through|underline)/i.test(
        html
      );

    if (!hasRichSemanticTags && !hasRichInlineStyles && mdAnalysis.isLikelyMarkdown) {
      return {
        id: SOURCE_IDS.MARKDOWN,
        label: 'Markdown (from HTML wrapper)',
        shortLabel: 'Markdown',
        confidence: 'medium',
        recommendedInput: 'markdown',
        signals: ['HTML had no semantic formatting', ...mdAnalysis.signals],
        mdAnalysis,
        terminalAnalysis,
      };
    }

    return {
      id: SOURCE_IDS.RICH_HTML,
      label: 'Rich Text (HTML)',
      shortLabel: 'Rich HTML',
      confidence: 'medium',
      recommendedInput: 'html',
      signals: ['text/html clipboard payload'],
      mdAnalysis,
      terminalAnalysis,
    };
  }

  // 9. Plain-text only paths
  if (hasPlain) {
    if (terminalAnalysis.isTerminalLike) {
      return {
        id: SOURCE_IDS.TERMINAL_CLI,
        label: /⏺|⎿/.test(plain) ? 'Claude CLI / Terminal' : 'Terminal / CLI Output',
        shortLabel: 'Terminal',
        confidence: 'medium',
        recommendedInput: mdAnalysis.isLikelyMarkdown ? 'markdown' : 'plain',
        signals: terminalAnalysis.signals,
        mdAnalysis,
        terminalAnalysis,
      };
    }

    if (mdAnalysis.isSlackMrkdwn) {
      return {
        id: SOURCE_IDS.SLACK,
        label: 'Slack mrkdwn',
        shortLabel: 'Slack',
        confidence: 'medium',
        recommendedInput: 'markdown',
        signals: ['Slack mrkdwn syntax'],
        mdAnalysis,
        terminalAnalysis,
      };
    }

    if (mdAnalysis.isLikelyMarkdown) {
      return {
        id: SOURCE_IDS.MARKDOWN,
        label: 'Raw Markdown',
        shortLabel: 'Markdown',
        confidence: 'high',
        recommendedInput: 'markdown',
        signals: mdAnalysis.signals,
        mdAnalysis,
        terminalAnalysis,
      };
    }
  }

  return {
    id: SOURCE_IDS.PLAIN_TEXT,
    label: 'Plain Text',
    shortLabel: 'Plain Text',
    confidence: 'low',
    recommendedInput: 'plain',
    signals: hasPlain ? ['text/plain only'] : ['empty'],
    mdAnalysis,
    terminalAnalysis,
  };
}
