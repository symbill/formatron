/**
 * Browser Clipboard Capture Utilities.
 *
 * Captures all relevant MIME types from a native `paste` ClipboardEvent
 * (`text/html`, `text/plain`, `slack/texty`, `vscode-editor-data`, Google Docs
 * custom slice types, etc.) and also provides an Async Clipboard API reader
 * for the explicit "Paste from Clipboard" button.
 */

export function captureFromPasteEvent(clipboardEvent) {
  const cd = clipboardEvent?.clipboardData;
  if (!cd) return null;

  const types = Array.from(cd.types || []);
  const getSafe = (mime) => {
    try {
      return cd.getData(mime) || '';
    } catch {
      return '';
    }
  };

  const html = getSafe('text/html');
  const plain = getSafe('text/plain');
  const slackTexty = getSafe('slack/texty');
  const vscodeData = getSafe('vscode-editor-data');
  const rtf = getSafe('text/rtf');

  // Capture all string-readable MIME payloads for full debugging in Clipboard Inspector
  const rawByType = {};
  for (const mime of types) {
    if (mime === 'Files') continue;
    const val = getSafe(mime);
    if (val) rawByType[mime] = val;
  }

  return {
    timestamp: Date.now(),
    types,
    html,
    plain,
    slackTexty,
    vscodeData,
    rawByType,
    hasRtf: Boolean(rtf),
  };
}

/**
 * Attempts to read rich text (`text/html` + `text/plain`) using the Async Clipboard API.
 * Falls back cleanly with a descriptive error if the browser restricts `clipboard.read()`.
 */
export async function captureFromAsyncClipboard() {
  if (!navigator.clipboard) {
    throw new Error('Clipboard API is unavailable in this browser context. Press Ctrl+V to paste.');
  }

  if (typeof navigator.clipboard.read === 'function') {
    const items = await navigator.clipboard.read();
    const types = [];
    let html = '';
    let plain = '';
    let slackTexty = '';

    for (const item of items) {
      for (const type of item.types) {
        if (!types.includes(type)) types.push(type);
        try {
          if (type === 'text/html' && !html) {
            const blob = await item.getType(type);
            html = await blob.text();
          } else if (type === 'text/plain' && !plain) {
            const blob = await item.getType(type);
            plain = await blob.text();
          } else if ((type === 'slack/texty' || type === 'web slack/texty') && !slackTexty) {
            const blob = await item.getType(type);
            slackTexty = await blob.text();
          }
        } catch {
          // Some MIME types may be unreadable in sandboxed browsers; continue gracefully
        }
      }
    }

    if (html || plain || slackTexty) {
      return {
        timestamp: Date.now(),
        types,
        html,
        plain,
        slackTexty,
        vscodeData: '',
        hasRtf: types.includes('text/rtf'),
      };
    }
  }

  // Fallback to readText
  if (typeof navigator.clipboard.readText === 'function') {
    const plain = await navigator.clipboard.readText();
    if (plain) {
      return {
        timestamp: Date.now(),
        types: ['text/plain'],
        html: '',
        plain,
        slackTexty: '',
        vscodeData: '',
        hasRtf: false,
      };
    }
  }

  throw new Error('Clipboard appears empty or restricted. Press Ctrl+V anywhere on this page.');
}
