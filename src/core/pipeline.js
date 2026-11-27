/**
 * Formatron Core Pipeline.
 *
 * Non-destructive end-to-end transformation:
 *   RawCapture + TransformOptions
 *     -> detectSource()
 *     -> parse (Slack Delta / HTML / Markdown / VS Code Code / Plain+Terminal)
 *     -> normalizeIr()
 *     -> Document IR + Markdown + Plain Text + Preview HTML + Diagnostics
 *
 * Also builds multi-MIME clipboard copy payloads for any target app.
 */

import { createCodeBlock, createDocument, inspectDocumentStats } from './ir.js';
import { detectSource, SOURCE_IDS } from './detectSource.js';
import { parseSlackTexty } from './parsers/slackTextyParser.js';
import { parseHtmlToIr } from './parsers/htmlParser.js';
import { parseMarkdown } from './parsers/markdownParser.js';
import { cleanTerminalText, parsePlainText } from './parsers/plainTextParser.js';
import { DEFAULT_OPTIONS, normalizeIr } from './transforms/normalizeIr.js';
import { serializeToMarkdown } from './serializers/markdownSerializer.js';
import { serializeToPlainText } from './serializers/plainTextSerializer.js';
import {
  getTargetAdaptations,
  serializeToHtml,
  TARGET_PROFILES,
} from './serializers/htmlSerializer.js';
import {
  serializeToSlackMrkdwn,
  serializeToSlackTexty,
} from './serializers/slackTextySerializer.js';

export { DEFAULT_OPTIONS, SOURCE_IDS, TARGET_PROFILES };

/**
 * Runs the full non-destructive parsing & normalization pipeline on a raw clipboard capture.
 *
 * @param {object} capture - { types, html, plain, slackTexty, vscodeData }
 * @param {object} userOptions - overrides for DEFAULT_OPTIONS plus optional `parseHtml`
 */
export function processCapture(capture = {}, userOptions = {}) {
  const options = { ...DEFAULT_OPTIONS, ...userOptions };
  const source = detectSource(capture);
  const parserFixes = [];

  const effectiveInputMode = resolveInputMode(options.inputMode, source, capture);
  const shouldUnwrapTerminal =
    options.unwrapTerminal === true ||
    (options.unwrapTerminal === 'auto' && source.id === SOURCE_IDS.TERMINAL_CLI);

  let rawDoc = createDocument([]);

  if (effectiveInputMode === 'slack-delta' && capture.slackTexty) {
    const parsed = parseSlackTexty(capture.slackTexty, parserFixes);
    rawDoc = parsed || parseHtmlToIr(capture.html || '', { ...options, sourceId: source.id }, parserFixes);
  } else if (effectiveInputMode === 'vscode-code') {
    const lang = source.vscodeMode && source.vscodeMode !== 'plaintext' ? source.vscodeMode : '';
    parserFixes.push(`preserved VS Code snippet${lang ? ` (${lang})` : ''} as clean code block`);
    rawDoc = createDocument([createCodeBlock(capture.plain || '', lang)]);
  } else if (effectiveInputMode === 'html' && (capture.html || '').trim()) {
    rawDoc = parseHtmlToIr(
      capture.html,
      {
        parseHtml: options.parseHtml,
        stripUiChrome: options.stripUiChrome,
        preserveEmptyParagraphs: !options.collapseBlankLines,
        sourceId: source.id,
      },
      parserFixes
    );
  } else if (effectiveInputMode === 'markdown') {
    let mdSource = capture.plain || '';
    if (shouldUnwrapTerminal) {
      const cleaned = cleanTerminalText(mdSource, true);
      mdSource = cleaned.text;
      if (cleaned.cleaned) parserFixes.push('cleaned terminal wrapping & CLI markers');
    }
    if (source.id === SOURCE_IDS.VSCODE_EDITOR) {
      parserFixes.push('converted VS Code raw Markdown to rich document');
    }
    rawDoc = parseMarkdown(mdSource, {
      slackMrkdwn: Boolean(source.mdAnalysis?.isSlackMrkdwn),
      preserveBlankLines: !options.collapseBlankLines,
    });
  } else {
    rawDoc = parsePlainText(
      capture.plain || '',
      { unwrapTerminal: shouldUnwrapTerminal },
      parserFixes
    );
  }

  const { doc, fixes } = normalizeIr(rawDoc, options, parserFixes);
  const markdown = serializeToMarkdown(doc, options);
  const plainText = serializeToPlainText(doc, options);
  const previewHtml = serializeToHtml(doc, 'preview', options);
  const stats = inspectDocumentStats(doc);

  return {
    doc,
    source,
    effectiveInputMode,
    fixes,
    stats,
    markdown,
    plainText,
    previewHtml,
  };
}

/**
 * Re-parses edited Markdown directly into the canonical pipeline result.
 * Preserves deliberate blank lines the user typed unless `respectCollapseOption` is true.
 */
export function processEditedMarkdown(markdownText = '', userOptions = {}) {
  const collapse = userOptions.respectCollapseOption
    ? Boolean(userOptions.collapseBlankLines)
    : false;
  const options = {
    ...DEFAULT_OPTIONS,
    ...userOptions,
    inputMode: 'markdown',
    collapseBlankLines: collapse,
  };
  const rawDoc = parseMarkdown(markdownText, {
    slackMrkdwn: false,
    preserveBlankLines: !collapse,
  });
  const { doc, fixes } = normalizeIr(rawDoc, options, []);
  return {
    doc,
    markdown: serializeToMarkdown(doc, options),
    plainText: serializeToPlainText(doc, options),
    previewHtml: serializeToHtml(doc, 'preview', options),
    stats: inspectDocumentStats(doc),
    fixes,
  };
}

/**
 * Re-parses edited rich preview HTML directly into the canonical pipeline result.
 * Preserves deliberate blank lines the user typed in the Formatted editor.
 */
export function processEditedHtml(htmlString = '', userOptions = {}) {
  const collapse = userOptions.respectCollapseOption
    ? Boolean(userOptions.collapseBlankLines)
    : false;
  const options = {
    ...DEFAULT_OPTIONS,
    ...userOptions,
    collapseBlankLines: collapse,
  };
  const rawDoc = parseHtmlToIr(
    htmlString,
    {
      parseHtml: options.parseHtml,
      stripUiChrome: true,
      fromEditablePreview: true,
      preserveEmptyParagraphs: !collapse,
    },
    []
  );
  const { doc, fixes } = normalizeIr(rawDoc, options, []);
  return {
    doc,
    markdown: serializeToMarkdown(doc, options),
    plainText: serializeToPlainText(doc, options),
    previewHtml: serializeToHtml(doc, 'preview', options),
    stats: inspectDocumentStats(doc),
    fixes,
  };
}

/**
 * Builds the exact multi-MIME clipboard payload for a given target profile.
 */
export function buildCopyPayload(doc, target = 'universal', userOptions = {}) {
  const options = { ...DEFAULT_OPTIONS, ...userOptions };
  const adaptations = getTargetAdaptations(doc, target);

  if (target === 'markdown') {
    const md = serializeToMarkdown(doc, options);
    return {
      target,
      html: null,
      plain: md,
      slackTexty: null,
      formats: ['text/plain (Markdown)'],
      adaptations,
    };
  }

  if (target === 'plain') {
    const plain = serializeToPlainText(doc, options);
    return {
      target,
      html: null,
      plain,
      slackTexty: null,
      formats: ['text/plain'],
      adaptations,
    };
  }

  if (target === 'slack') {
    const delta = serializeToSlackTexty(doc, options);
    const slackTexty = JSON.stringify(delta);
    const html = serializeToHtml(doc, 'slack', options);
    const plain = serializeToSlackMrkdwn(doc, options);
    return {
      target,
      html,
      plain,
      slackTexty,
      formats: ['slack/texty (Quill Delta)', 'text/html', 'text/plain (mrkdwn)'],
      adaptations,
    };
  }

  // 'universal' | 'google-docs' | 'gmail'
  const html = serializeToHtml(doc, target, options);
  const plain = serializeToPlainText(doc, options);
  return {
    target,
    html,
    plain,
    slackTexty: null,
    formats: ['text/html', 'text/plain'],
    adaptations,
  };
}

function resolveInputMode(requestedMode, source, capture) {
  const hasHtml = Boolean((capture.html || '').trim());
  const hasPlain = Boolean((capture.plain || '').trim());
  const hasSlackDelta = Boolean((capture.slackTexty || '').trim());

  if (requestedMode === 'html') {
    if (hasHtml) return 'html';
    if (hasSlackDelta) return 'slack-delta';
    return 'plain';
  }
  if (requestedMode === 'markdown') {
    return 'markdown';
  }
  if (requestedMode === 'plain') {
    return 'plain';
  }

  // 'auto'
  if (source.recommendedInput === 'slack-delta' && hasSlackDelta) return 'slack-delta';
  if (source.recommendedInput === 'vscode-code') return 'vscode-code';
  if (source.recommendedInput === 'markdown' && hasPlain) return 'markdown';
  if (source.recommendedInput === 'html' && hasHtml) return 'html';
  if (hasHtml) return 'html';
  if (source.mdAnalysis?.isLikelyMarkdown && hasPlain) return 'markdown';
  return 'plain';
}
