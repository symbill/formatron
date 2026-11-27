/**
 * Multi-MIME Cross-Platform Clipboard Writer.
 *
 * Strategy:
 * 1. Primary path: Synchronous `copy` event interception (`document.execCommand('copy')` +
 *    one-shot `copy` listener calling `e.clipboardData.setData(...)`).
 *    WHY THIS IS CRITICAL:
 *    - Writes custom MIME types like `slack/texty` (which Chromium packs into
 *      `org.chromium.web-custom-data` so Slack Desktop inserts native rich text + nested lists!).
 *    - Avoids Chromium's aggressive `navigator.clipboard.write()` HTML re-serializer that can
 *      strip inline code/table styling.
 *    - Works cleanly on `https://`, `http://localhost`, AND `file://` URLs.
 *    - Works cleanly on Linux desktops (X11, Wayland, KDE Klipper), macOS, and Windows with clean UTF-8 fragments.
 * 2. Fallback path: `navigator.clipboard.write([new ClipboardItem(...)])` and `writeText()`
 *    if the synchronous copy event is blocked or unavailable.
 */

/**
 * Wraps an HTML snippet with explicit UTF-8 charset and fragment markers for maximal
 * cross-OS / Linux KDE Klipper / Chromium / Firefox / Electron compatibility.
 */
export function wrapClipboardHtml(htmlFragment = '') {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><!--StartFragment-->${htmlFragment}<!--EndFragment--></body></html>`;
}

/**
 * Writes a Formatron copy payload (`{ html, plain, slackTexty }`) to the OS clipboard.
 * Returns `{ ok: boolean, method: string, error?: string }`.
 */
export async function writeCopyPayload(payload) {
  if (!payload) return { ok: false, method: 'none', error: 'Nothing to copy.' };

  const plain = String(payload.plain || '');
  const html = payload.html ? wrapClipboardHtml(payload.html) : null;
  const slackTexty = payload.slackTexty ? String(payload.slackTexty) : null;

  // Path 1: Synchronous copy event (preserves custom MIME types like `slack/texty` + unsanitized HTML)
  const syncResult = tryWriteViaCopyEvent({ html, plain, slackTexty });
  if (syncResult.ok) {
    return syncResult;
  }

  // Path 2: Async Clipboard API (`ClipboardItem` for rich HTML, `writeText` for plain/Markdown)
  try {
    if (html && navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
      const items = {
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      };
      await navigator.clipboard.write([new ClipboardItem(items)]);
      return { ok: true, method: 'async-clipboard-item' };
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(plain);
      return { ok: true, method: 'async-write-text' };
    }
  } catch (err) {
    return {
      ok: false,
      method: 'async-failed',
      error: err?.message || 'Clipboard write failed.',
    };
  }

  return {
    ok: false,
    method: 'unsupported',
    error: 'Browser denied clipboard write access.',
  };
}

function tryWriteViaCopyEvent({ html, plain, slackTexty }) {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    return { ok: false, method: 'sync-unavailable' };
  }

  let handled = false;
  const onCopy = (event) => {
    if (!event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    event.clipboardData.setData('text/plain', plain);
    if (html) {
      event.clipboardData.setData('text/html', html);
    }
    if (slackTexty) {
      // Chromium automatically wraps non-standard MIME types into `org.chromium.web-custom-data`
      // so Slack Desktop (Electron) parses it as a native internal Quill Delta paste!
      event.clipboardData.setData('slack/texty', slackTexty);
    }
    handled = true;
  };

  // Preserve active selection so we don't disrupt cursor state unnecessarily
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  const savedRanges = [];
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i += 1) {
      savedRanges.push(selection.getRangeAt(i).cloneRange());
    }
  }

  // Some browsers require a non-empty selection for `execCommand('copy')` to fire `copy`
  const tempEl = document.createElement('textarea');
  tempEl.value = plain || ' ';
  tempEl.setAttribute('readonly', '');
  tempEl.style.position = 'fixed';
  tempEl.style.left = '-9999px';
  tempEl.style.top = '0';
  tempEl.style.opacity = '0';
  document.body.appendChild(tempEl);
  tempEl.focus({ preventScroll: true });
  tempEl.select();

  document.addEventListener('copy', onCopy, true);
  let execOk = false;
  try {
    execOk = document.execCommand('copy');
  } catch {
    execOk = false;
  } finally {
    document.removeEventListener('copy', onCopy, true);
    tempEl.remove();

    if (selection && savedRanges.length > 0) {
      try {
        selection.removeAllRanges();
        for (const r of savedRanges) selection.addRange(r);
      } catch {
        // Ignore if DOM shifted
      }
    }
  }

  if (handled && execOk) {
    return { ok: true, method: slackTexty ? 'copy-event-slack-delta' : 'copy-event' };
  }
  return { ok: false, method: 'copy-event-missed' };
}
