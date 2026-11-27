/**
 * Formatron Main UI Controller.
 *
 * Manages reactive application state:
 * - Raw clipboard capture (kept intact so every toggle re-runs non-destructively!)
 * - Full-width Split View (Formatted + Markdown synced live)
 * - Optional rich formatting toolbar + header "Copy for..." dropdown & "Copy Markdown" button
 * - Browser Back/Forward navigation support (History API)
 * - Global Ctrl+V paste, Ctrl+Shift+C / Ctrl+Shift+M copy shortcuts, drag-and-drop files
 * - Slide-over Clipboard Inspector drawer with 1-click Debug JSON export
 * - Light/Dark theme persistence (preview surface follows page theme automatically)
 */

import {
  buildCopyPayload,
  DEFAULT_OPTIONS,
  processCapture,
  processEditedHtml,
  processEditedMarkdown,
  TARGET_PROFILES,
} from '../core/pipeline.js';
import {
  captureFromAsyncClipboard,
  captureFromPasteEvent,
} from '../clipboard/clipboardCapture.js';
import { writeCopyPayload } from '../clipboard/clipboardWriter.js';
import { ICONS } from './icons.js';

const STORAGE_KEY = 'formatron_prefs_v1';

export class FormatronApp {
  constructor() {
    this.prefs = loadPrefs();
    this.state = {
      screen: 'home', // 'home' | 'active'
      capture: null,
      result: null,
      options: { ...DEFAULT_OPTIONS },
      target: this.prefs.target || 'universal',
      formatToolbarOpen: false,
      inspectorOpen: false,
      inspectorTab: 'output',
      userEdited: false,
      editedDoc: null,
      editedMarkdown: '',
      editedPreviewHtml: '',
      editedStats: null,
    };

    this.dom = {};
    this.editDebounce = null;
    this.isSyncingDom = false;
    this.copyTimers = new Map();
  }

  init() {
    this.cacheDom();
    this.injectIcons();
    this.applyTheme(this.prefs.theme || detectSystemTheme());
    this.updateShortcutLabels();
    this.initHistoryState();
    this.bindEvents();
    this.syncControlsToState();
    this.render();
  }

  initHistoryState() {
    const wantsEditor =
      window.location.hash === '#editor' ||
      window.history.state?.formatronScreen === 'active';
    const baseUrl = window.location.pathname + window.location.search;

    if (wantsEditor) {
      this.state.screen = 'active';
      this.state.capture = createBlankCapture();
      this.state.result = processCapture(this.state.capture, this.state.options);
      try {
        window.history.replaceState({ formatronScreen: 'active' }, '', `${baseUrl}#editor`);
      } catch {
        // Ignore if history API is restricted
      }
      return;
    }

    try {
      if (!window.history.state || !window.history.state.formatronScreen) {
        window.history.replaceState({ formatronScreen: 'home' }, '', baseUrl);
      }
    } catch {
      // Ignore if history API is restricted (e.g. opaque file:// origins)
    }
  }

  cacheDom() {
    const $ = (id) => document.getElementById(id);
    this.dom = {
      brandReset: $('brand-reset'),
      workspace: $('workspace'),
      emptyStage: $('empty-stage'),
      activeStage: $('active-stage'),
      kbdPaste: $('kbd-paste'),
      kbdPasteInline: $('kbd-paste-inline'),
      btnPasteClipboard: $('btn-paste-clipboard'),
      btnPasteTopbar: $('btn-paste-topbar'),
      btnStartBlank: $('btn-start-blank'),
      btnInspect: $('btn-inspect'),
      btnClear: $('btn-clear'),
      btnTheme: $('btn-theme'),
      sourcePill: $('source-pill'),
      fixesSummary: $('fixes-summary'),
      btnResetEdits: $('btn-reset-edits'),
      inputModeControl: $('input-mode-control'),
      newlineModeControl: $('newline-mode-control'),
      controlsBar: $('controls-bar'),
      btnMoreOptions: $('btn-more-options'),
      moreOptionsPanel: $('more-options-panel'),
      optPreserveColors: $('opt-preserveColors'),
      optPreserveUnderline: $('opt-preserveUnderline'),
      optAutoLinkUrls: $('opt-autoLinkUrls'),
      optStripUiChrome: $('opt-stripUiChrome'),
      optStraightenQuotes: $('opt-straightenQuotes'),
      optSlackCapsHeadings: $('opt-slackCapsHeadings'),
      editorGrid: $('editor-grid'),
      previewCanvas: $('preview-canvas'),
      markdownEditor: $('markdown-editor'),
      docStats: $('doc-stats'),
      copyForDropdown: $('copy-for-dropdown'),
      btnCopyFor: $('btn-copy-for'),
      copyForMenu: $('copy-for-menu'),
      btnFormatToolbar: $('btn-format-toolbar'),
      formatToolbar: $('format-toolbar'),
      fmtBlock: $('fmt-block'),
      btnCopyMarkdown: $('btn-copy-markdown'),
      inspectorBackdrop: $('inspector-backdrop'),
      inspectorDrawer: $('inspector-drawer'),
      btnCloseInspector: $('btn-close-inspector'),
      btnCopyDebug: $('btn-copy-debug'),
      inspectorTabs: $('inspector-tabs'),
      inspectorBody: $('inspector-body'),
      toastRegion: $('toast-region'),
    };
  }

  injectIcons() {
    document.querySelectorAll('[data-icon]').forEach((el) => {
      const name = el.getAttribute('data-icon');
      if (ICONS[name]) el.innerHTML = ICONS[name];
    });
  }

  updateShortcutLabels() {
    const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
    const shortcut = isMac ? '⌘V' : 'Ctrl+V';
    if (this.dom.kbdPaste) this.dom.kbdPaste.textContent = shortcut;
    if (this.dom.kbdPasteInline) this.dom.kbdPasteInline.textContent = shortcut;
  }

  bindEvents() {
    // Browser Back / Forward navigation support
    window.addEventListener('popstate', (e) => {
      const nextScreen = e.state?.formatronScreen;
      const shouldOpenEditor =
        nextScreen === 'active' ||
        (nextScreen !== 'home' && window.location.hash === '#editor');

      if (shouldOpenEditor) {
        if (!this.state.capture) {
          this.state.capture = createBlankCapture();
          this.state.result = processCapture(this.state.capture, this.state.options);
        }
        this.state.screen = 'active';
      } else {
        this.state.screen = 'home';
        this.closeFloatingMenus();
      }
      this.render();
    });

    // Global paste capture — works anywhere on the page!
    window.addEventListener('paste', (e) => {
      const active = document.activeElement;
      if (active === this.dom.markdownEditor && this.isWorkspaceActive()) {
        const val = this.dom.markdownEditor.value;
        const allSelected =
          this.dom.markdownEditor.selectionStart === 0 &&
          this.dom.markdownEditor.selectionEnd === val.length;
        if (val.trim().length > 0 && !allSelected) {
          return;
        }
      }

      const capture = captureFromPasteEvent(e);
      if (!capture || (!capture.html && !capture.plain && !capture.slackTexty)) return;

      e.preventDefault();
      this.ingestCapture(capture);
      this.toast(`Pasted from ${this.state.result.source.label}`, 'success');
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === 'c' && this.isWorkspaceActive()) {
        e.preventDefault();
        this.copyForTarget(this.state.target, this.dom.btnCopyFor);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'm' && this.isWorkspaceActive()) {
        e.preventDefault();
        this.copyForTarget('markdown', this.dom.btnCopyMarkdown);
      } else if (e.key === 'Escape') {
        if (this.state.inspectorOpen) this.setInspectorOpen(false);
        this.closeFloatingMenus();
      }
    });

    // Drag & drop `.md` / `.txt` / `.html` files
    this.dom.workspace.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dom.workspace.classList.add('is-dragover');
    });
    this.dom.workspace.addEventListener('dragleave', () => {
      this.dom.workspace.classList.remove('is-dragover');
    });
    this.dom.workspace.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.dom.workspace.classList.remove('is-dragover');
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      const text = await file.text();
      const isHtml = /\.html?$/i.test(file.name);
      this.ingestCapture({
        timestamp: Date.now(),
        types: [isHtml ? 'text/html' : 'text/plain'],
        html: isHtml ? text : '',
        plain: isHtml ? '' : text,
        slackTexty: '',
        vscodeData: '',
      });
      this.toast(`Loaded ${file.name}`, 'success');
    });

    // Paste from Clipboard buttons (Empty hero + Topbar)
    const handleAsyncPaste = async () => {
      try {
        const capture = await captureFromAsyncClipboard();
        this.ingestCapture(capture);
        this.toast(`Pasted from ${this.state.result.source.label}`, 'success');
      } catch (err) {
        this.toast(err?.message || 'Press Ctrl+V anywhere on this page to paste.', 'error');
      }
    };
    this.dom.btnPasteClipboard.addEventListener('click', handleAsyncPaste);
    if (this.dom.btnPasteTopbar) {
      this.dom.btnPasteTopbar.addEventListener('click', handleAsyncPaste);
    }

    // Type (start blank empty workspace!)
    this.dom.btnStartBlank.addEventListener('click', () => {
      this.ingestCapture(createBlankCapture());
      this.ensureEmptyParagraphInPreview();
      this.dom.previewCanvas.focus();
      if (this.dom.previewCanvas.firstElementChild) {
        this.placeCaretAtStart(this.dom.previewCanvas.firstElementChild);
      }
    });

    // Optional Rich Formatting Toolbar toggle
    this.dom.btnFormatToolbar.addEventListener('click', () => {
      this.state.formatToolbarOpen = !this.state.formatToolbarOpen;
      this.renderFormatToolbarVisibility();
      if (this.state.formatToolbarOpen) {
        this.updateFormatToolbarState();
      }
    });

    // Prevent toolbar buttons from stealing selection/focus away from Formatted editor
    this.dom.formatToolbar.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) {
        e.preventDefault();
      }
    });

    this.dom.formatToolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-fmt]');
      if (!btn) return;
      this.applyFormatCommand(btn.dataset.fmt);
    });

    this.dom.fmtBlock.addEventListener('change', (e) => {
      this.applyBlockFormat(e.target.value);
    });

    document.addEventListener('selectionchange', () => {
      if (this.state.formatToolbarOpen && this.isWorkspaceActive()) {
        this.updateFormatToolbarState();
      }
    });

    // Copy for... dropdown trigger & item selection
    this.dom.btnCopyFor.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextHidden = !this.dom.copyForMenu.hidden;
      this.dom.copyForMenu.hidden = nextHidden;
      this.dom.btnCopyFor.setAttribute('aria-expanded', String(!nextHidden));
      this.dom.moreOptionsPanel.hidden = true;
      this.dom.btnMoreOptions.setAttribute('aria-expanded', 'false');
    });

    this.dom.copyForMenu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy-target]');
      if (!btn) return;
      const targetId = btn.dataset.copyTarget;
      this.state.target = targetId;
      this.prefs.target = targetId;
      savePrefs(this.prefs);
      this.dom.copyForMenu.hidden = true;
      this.dom.btnCopyFor.setAttribute('aria-expanded', 'false');
      this.copyForTarget(targetId, this.dom.btnCopyFor);
      if (this.state.inspectorOpen) this.renderInspector();
    });

    // Copy Markdown button in Markdown pane header
    this.dom.btnCopyMarkdown.addEventListener('click', () => {
      this.copyForTarget('markdown', this.dom.btnCopyMarkdown);
    });

    // More options popover toggle
    this.dom.btnMoreOptions.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextHidden = !this.dom.moreOptionsPanel.hidden;
      this.dom.moreOptionsPanel.hidden = nextHidden;
      this.dom.btnMoreOptions.setAttribute('aria-expanded', String(!nextHidden));
      this.dom.copyForMenu.hidden = true;
      this.dom.btnCopyFor.setAttribute('aria-expanded', 'false');
    });

    // Close popovers on outside click
    document.addEventListener('click', (e) => {
      if (this.dom.copyForDropdown && !this.dom.copyForDropdown.contains(e.target)) {
        this.dom.copyForMenu.hidden = true;
        this.dom.btnCopyFor.setAttribute('aria-expanded', 'false');
      }
      if (!e.target.closest('#more-options-anchor')) {
        this.dom.moreOptionsPanel.hidden = true;
        this.dom.btnMoreOptions.setAttribute('aria-expanded', 'false');
      }
    });

    // Brand link -> navigate back to home screen cleanly
    this.dom.brandReset.addEventListener('click', (e) => {
      e.preventDefault();
      if (this.isWorkspaceActive()) {
        this.navigateHome(false);
      }
    });

    // Explicit Clear button -> wipe document from memory & return home
    this.dom.btnClear.addEventListener('click', () => this.clearDocument());

    // Theme toggle
    this.dom.btnTheme.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      this.applyTheme(next);
      this.prefs.theme = next;
      savePrefs(this.prefs);
    });

    // Reset manual edits back to pasted capture
    this.dom.btnResetEdits.addEventListener('click', () => {
      if (!this.state.capture) return;
      this.state.userEdited = false;
      this.reprocessFromCapture();
      this.toast('Restored from original clipboard capture', 'success');
    });

    // Input mode control
    this.dom.inputModeControl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-input-mode]');
      if (!btn) return;
      this.updateOption('inputMode', btn.dataset.inputMode);
    });

    // Newline mode control
    this.dom.newlineModeControl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-newline-mode]');
      if (!btn) return;
      this.updateOption('newlineMode', btn.dataset.newlineMode);
    });

    // Quick chip toggles
    this.dom.controlsBar.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-opt]');
      if (!chip) return;
      const key = chip.dataset.opt;
      if (key === 'unwrapTerminal') {
        const currentlyOn = this.isUnwrapTerminalEffective();
        this.updateOption('unwrapTerminal', !currentlyOn);
      } else {
        this.updateOption(key, !this.state.options[key]);
      }
    });

    // Advanced popover checkboxes
    this.dom.optPreserveColors.addEventListener('change', (e) => {
      this.updateOption('preserveColors', e.target.checked);
    });
    this.dom.optPreserveUnderline.addEventListener('change', (e) => {
      this.updateOption('preserveUnderline', e.target.checked);
    });
    this.dom.optAutoLinkUrls.addEventListener('change', (e) => {
      this.updateOption('autoLinkUrls', e.target.checked);
    });
    this.dom.optStripUiChrome.addEventListener('change', (e) => {
      this.updateOption('stripUiChrome', e.target.checked);
    });
    this.dom.optStraightenQuotes.addEventListener('change', (e) => {
      this.updateOption('straightenQuotes', e.target.checked);
    });
    this.dom.optSlackCapsHeadings.addEventListener('change', (e) => {
      this.updateOption('slackHeadingStyle', e.target.checked ? 'caps-bold' : 'bold');
    });

    // Live manual editing in Markdown editor
    this.dom.markdownEditor.addEventListener('input', () => {
      if (this.isSyncingDom) return;
      const mdVal = this.dom.markdownEditor.value;
      clearTimeout(this.editDebounce);
      this.editDebounce = setTimeout(() => {
        const res = processEditedMarkdown(mdVal, this.state.options);
        this.state.userEdited = true;
        this.state.editedDoc = res.doc;
        this.state.editedMarkdown = mdVal;
        this.state.editedPreviewHtml = res.previewHtml;
        this.state.editedStats = res.stats;
        this.isSyncingDom = true;
        this.dom.previewCanvas.innerHTML = res.previewHtml || '<p><br></p>';
        this.dom.previewCanvas.classList.toggle('is-empty', !mdVal.trim());
        this.isSyncingDom = false;
        this.renderMetadata();
        if (this.state.inspectorOpen) this.renderInspector();
      }, 120);
    });

    // Live manual editing in WYSIWYG Preview canvas
    this.dom.previewCanvas.addEventListener('focus', () => {
      try {
        document.execCommand('defaultParagraphSeparator', false, 'p');
      } catch {
        // Ignore in JSDOM / browsers without execCommand
      }
      this.ensureEmptyParagraphInPreview();
    });

    this.dom.previewCanvas.addEventListener('keydown', (e) => {
      // Ctrl/Cmd + K -> quick link shortcut
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        this.applyFormatCommand('link');
        return;
      }
      // Guard against Chromium `contenteditable` pulling <p> text into a deleted <h1>-<h6>
      // and injecting synthetic `<span style="font-size: 15px; font-weight: 400;">` wrappers!
      if (e.key === 'Backspace') {
        this.handlePreviewBackspaceGuard(e);
      }
    });

    this.dom.previewCanvas.addEventListener('input', () => {
      if (this.isSyncingDom) return;
      // Immediately normalize bare text nodes / <div> lines into <p> so spacing never flickers
      this.normalizeTopLevelPreviewBlocks();
      this.syncFromPreviewCanvas(120);
    });

    // Inspector drawer
    this.dom.btnInspect.addEventListener('click', () => {
      this.setInspectorOpen(!this.state.inspectorOpen);
    });
    this.dom.btnCloseInspector.addEventListener('click', () => this.setInspectorOpen(false));
    this.dom.inspectorBackdrop.addEventListener('click', () => this.setInspectorOpen(false));
    this.dom.inspectorTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tab]');
      if (!btn) return;
      this.state.inspectorTab = btn.dataset.tab;
      this.renderInspector();
    });
    if (this.dom.btnCopyDebug) {
      this.dom.btnCopyDebug.addEventListener('click', () => this.copyDebugSnapshot());
    }

    // Inspector quick-copy & target switch inside Target Output tab
    this.dom.inspectorBody.addEventListener('click', async (e) => {
      const targetBtn = e.target.closest('[data-inspect-target]');
      if (targetBtn) {
        this.state.target = targetBtn.dataset.inspectTarget;
        this.prefs.target = this.state.target;
        savePrefs(this.prefs);
        this.renderInspector();
        return;
      }

      const copyBtn = e.target.closest('[data-inspect-copy]');
      if (!copyBtn) return;
      const pre = copyBtn.closest('.inspect-block')?.querySelector('.inspect-code');
      if (!pre) return;
      const res = await writeCopyPayload({ html: null, plain: pre.textContent || '', slackTexty: null });
      if (res.ok) this.toast('Copied snippet to clipboard', 'success');
    });
  }

  closeFloatingMenus() {
    if (this.dom.copyForMenu) {
      this.dom.copyForMenu.hidden = true;
      this.dom.btnCopyFor.setAttribute('aria-expanded', 'false');
    }
    if (this.dom.moreOptionsPanel) {
      this.dom.moreOptionsPanel.hidden = true;
      this.dom.btnMoreOptions.setAttribute('aria-expanded', 'false');
    }
  }

  isWorkspaceActive() {
    return this.state.screen === 'active' && Boolean(this.state.capture);
  }

  getActiveDoc() {
    if (this.state.userEdited && this.state.editedDoc) return this.state.editedDoc;
    return this.state.result?.doc || null;
  }

  getActiveStats() {
    if (this.state.userEdited && this.state.editedStats) return this.state.editedStats;
    return this.state.result?.stats || null;
  }

  isUnwrapTerminalEffective() {
    if (this.state.options.unwrapTerminal === true) return true;
    if (this.state.options.unwrapTerminal === false) return false;
    return this.state.result?.source?.id === 'terminal-cli';
  }

  ingestCapture(capture) {
    const wasHome = this.state.screen !== 'active';
    this.state.capture = capture;
    this.state.screen = 'active';
    this.state.userEdited = false;
    this.state.options = {
      ...this.state.options,
      inputMode: 'auto',
      newlineMode: 'auto',
      unwrapTerminal: 'auto',
    };

    if (wasHome) {
      try {
        const baseUrl = window.location.pathname + window.location.search;
        window.history.pushState({ formatronScreen: 'active' }, '', `${baseUrl}#editor`);
      } catch {
        // Ignore restricted history API contexts
      }
    }

    this.reprocessFromCapture();
  }

  reprocessFromCapture() {
    if (!this.state.capture) return;
    this.state.result = processCapture(this.state.capture, this.state.options);
    this.state.userEdited = false;
    this.syncControlsToState();
    this.render();
  }

  updateOption(key, value) {
    this.state.options = { ...this.state.options, [key]: value };
    if (this.state.capture) {
      if (this.state.userEdited) {
        const res = processEditedMarkdown(this.state.editedMarkdown, this.state.options);
        this.state.editedDoc = res.doc;
        this.state.editedMarkdown = res.markdown;
        this.state.editedPreviewHtml = res.previewHtml;
        this.state.editedStats = res.stats;
        this.syncControlsToState();
        this.render();
      } else {
        this.reprocessFromCapture();
      }
    } else {
      this.syncControlsToState();
    }
  }

  navigateHome(wipeData = false) {
    this.closeFloatingMenus();
    if (wipeData) {
      this.state.capture = null;
      this.state.result = null;
      this.state.userEdited = false;
      this.state.editedDoc = null;
    }
    this.state.screen = 'home';

    try {
      if (window.history.state?.formatronScreen === 'active') {
        const cleanUrl = window.location.pathname + window.location.search;
        window.history.replaceState({ formatronScreen: 'home' }, '', cleanUrl);
      }
    } catch {
      // Ignore
    }

    this.render();
  }

  clearDocument() {
    this.navigateHome(true);
  }

  applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const iconEl = this.dom.btnTheme.querySelector('.icon');
    if (iconEl) {
      iconEl.innerHTML = theme === 'dark' ? ICONS.sun : ICONS.moon;
    }
  }

  syncControlsToState() {
    const opts = this.state.options;

    this.dom.inputModeControl.querySelectorAll('[data-input-mode]').forEach((btn) => {
      const mode = btn.dataset.inputMode;
      btn.classList.toggle('is-active', mode === opts.inputMode);
      if (mode === 'auto') {
        const eff = this.state.result?.effectiveInputMode;
        const tagMap = {
          'slack-delta': 'Slack',
          'vscode-code': 'Code',
          html: 'HTML',
          markdown: 'MD',
          plain: 'Plain',
        };
        btn.textContent = eff && tagMap[eff] ? `Auto · ${tagMap[eff]}` : 'Auto';
      }
    });
    this.dom.newlineModeControl.querySelectorAll('[data-newline-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.newlineMode === opts.newlineMode);
    });

    this.dom.controlsBar.querySelectorAll('[data-opt]').forEach((chip) => {
      const key = chip.dataset.opt;
      const isOn = key === 'unwrapTerminal' ? this.isUnwrapTerminalEffective() : Boolean(opts[key]);
      chip.classList.toggle('is-on', isOn);
    });

    this.dom.optPreserveColors.checked = Boolean(opts.preserveColors);
    this.dom.optPreserveUnderline.checked = Boolean(opts.preserveUnderline);
    this.dom.optAutoLinkUrls.checked = Boolean(opts.autoLinkUrls);
    this.dom.optStripUiChrome.checked = Boolean(opts.stripUiChrome);
    this.dom.optStraightenQuotes.checked = Boolean(opts.straightenQuotes);
    this.dom.optSlackCapsHeadings.checked = opts.slackHeadingStyle === 'caps-bold';
  }

  render() {
    const active = this.isWorkspaceActive();
    this.dom.emptyStage.hidden = active;
    this.dom.activeStage.hidden = !active;
    this.dom.btnClear.hidden = !active;
    if (this.dom.btnPasteTopbar) this.dom.btnPasteTopbar.hidden = !active;
    // Always use full browser width when active (Split view is always on!)
    this.dom.workspace.classList.toggle('is-wide', active);

    if (!active) {
      if (this.state.inspectorOpen) this.renderInspector();
      return;
    }

    const previewHtml = this.state.userEdited
      ? this.state.editedPreviewHtml
      : this.state.result.previewHtml;
    const markdown = this.state.userEdited
      ? this.state.editedMarkdown
      : this.state.result.markdown;

    this.isSyncingDom = true;
    this.dom.previewCanvas.innerHTML = previewHtml || '<p><br></p>';
    this.dom.previewCanvas.classList.toggle('mode-compact', this.state.options.newlineMode === 'compact');
    this.dom.previewCanvas.classList.toggle('is-empty', !markdown.trim());
    this.dom.markdownEditor.value = markdown;
    this.isSyncingDom = false;

    this.renderFormatToolbarVisibility();
    this.renderMetadata();
    if (this.state.inspectorOpen) this.renderInspector();
  }

  renderFormatToolbarVisibility() {
    if (!this.dom.formatToolbar || !this.dom.btnFormatToolbar) return;
    const open = Boolean(this.state.formatToolbarOpen);
    this.dom.formatToolbar.hidden = !open;
    this.dom.btnFormatToolbar.classList.toggle('is-active', open);
    this.dom.btnFormatToolbar.setAttribute('aria-pressed', String(open));
  }

  syncFromPreviewCanvas(delayMs = 0) {
    const run = () => {
      this.repairPreviewArtifacts();
      const htmlVal = this.dom.previewCanvas.innerHTML;
      const res = processEditedHtml(htmlVal, this.state.options);
      this.state.userEdited = true;
      this.state.editedDoc = res.doc;
      this.state.editedMarkdown = res.markdown;
      this.state.editedPreviewHtml = htmlVal;
      this.state.editedStats = res.stats;
      this.dom.previewCanvas.classList.toggle('is-empty', !res.markdown.trim());
      this.isSyncingDom = true;
      this.dom.markdownEditor.value = res.markdown;
      this.isSyncingDom = false;
      this.renderMetadata();
      if (this.state.formatToolbarOpen) this.updateFormatToolbarState();
      if (this.state.inspectorOpen) this.renderInspector();
    };

    clearTimeout(this.editDebounce);
    if (delayMs > 0) {
      this.editDebounce = setTimeout(run, delayMs);
    } else {
      run();
    }
  }

  /**
   * Prevents Chromium's contenteditable Backspace bug where deleting an empty H1/H2
   * pulls the following paragraph up into the heading tag with inline `font-size: 15px` spans.
   */
  handlePreviewBackspaceGuard(event) {
    const sel = window.getSelection?.();
    if (!sel || !sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!this.dom.previewCanvas.contains(range.startContainer)) return;

    const currentBlock = this.findClosestTopBlock(range.startContainer);
    if (!currentBlock) return;

    const atStart = this.isCaretAtStartOfElement(range, currentBlock);
    if (!atStart) return;

    // Case 1: Caret at start of an empty heading -> convert heading to <p>
    if (/^H[1-6]$/.test(currentBlock.tagName) && !(currentBlock.textContent || '').trim()) {
      event.preventDefault();
      const p = document.createElement('p');
      p.appendChild(document.createElement('br'));
      currentBlock.replaceWith(p);
      this.placeCaretAtStart(p);
      this.syncFromPreviewCanvas(0);
      return;
    }

    // Case 2: Caret at start of a <p> whose preceding sibling is an empty heading -> remove empty heading, stay in <p>
    const prev = currentBlock.previousElementSibling;
    if (prev && /^H[1-6]$/.test(prev.tagName) && !(prev.textContent || '').trim()) {
      event.preventDefault();
      prev.remove();
      this.placeCaretAtStart(currentBlock);
      this.syncFromPreviewCanvas(0);
    }
  }

  /**
   * Ensures an empty `previewCanvas` always contains `<p><br></p>` so Chromium never
   * inserts an unstyled bare text node on line 1 followed by `<p>` on lines 2+.
   */
  ensureEmptyParagraphInPreview() {
    const canvas = this.dom.previewCanvas;
    if (!canvas) return;
    if (canvas.childNodes.length === 0) {
      const p = document.createElement('p');
      p.appendChild(document.createElement('br'));
      canvas.appendChild(p);
    }
  }

  /**
   * Wraps bare top-level text nodes and converts raw contenteditable `<div>` lines directly
   * inside `#preview-canvas` into semantic `<p>` elements while preserving caret selection.
   */
  normalizeTopLevelPreviewBlocks() {
    const canvas = this.dom.previewCanvas;
    if (!canvas) return;

    const sel = window.getSelection?.();
    const hadRange = Boolean(sel && sel.rangeCount > 0 && canvas.contains(sel.anchorNode));
    const savedAnchorNode = hadRange ? sel.anchorNode : null;
    const savedAnchorOffset = hadRange ? sel.anchorOffset : 0;
    let replacementCaretEl = null;
    let mutated = false;

    for (const node of Array.from(canvas.childNodes)) {
      // Bare top-level text node -> wrap into <p>
      if (node.nodeType === 3 && node.nodeValue !== '') {
        const p = document.createElement('p');
        canvas.insertBefore(p, node);
        p.appendChild(node);
        mutated = true;
      } else if (
        node.nodeType === 1 &&
        node.tagName === 'DIV' &&
        !node.classList.contains('ft-code-block')
      ) {
        // Contenteditable Enter sometimes inserts <div> instead of <p> -> promote to <p>
        const p = document.createElement('p');
        const caretWasOnDiv = savedAnchorNode === node;
        while (node.firstChild) {
          p.appendChild(node.firstChild);
        }
        node.replaceWith(p);
        if (caretWasOnDiv) replacementCaretEl = p;
        mutated = true;
      }
    }

    if (mutated && hadRange && sel) {
      try {
        const range = document.createRange();
        if (replacementCaretEl) {
          range.setStart(replacementCaretEl, Math.min(savedAnchorOffset, replacementCaretEl.childNodes.length));
        } else if (savedAnchorNode && canvas.contains(savedAnchorNode)) {
          range.setStart(savedAnchorNode, savedAnchorOffset);
        } else {
          return;
        }
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch {
        // Ignore if DOM range cannot be restored
      }
    }
  }

  /**
   * Repairs any synthetic `<span style="font-size: 15px; font-weight: 400;">` Chrome injects
   * inside headings during drag/select-delete merges.
   */
  repairPreviewArtifacts() {
    this.normalizeTopLevelPreviewBlocks();
    const headings = Array.from(this.dom.previewCanvas.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    for (const h of headings) {
      const meaningful = Array.from(h.childNodes).filter(
        (n) => !(n.nodeType === 3 && !(n.nodeValue || '').trim())
      );
      if (meaningful.length === 0) continue;
      const allSynthetic = meaningful.every((child) => {
        if (child.nodeType !== 1 || child.tagName !== 'SPAN') return false;
        const st = (child.getAttribute('style') || '').toLowerCase();
        return /font-size:\s*(?:15px|14px|1rem)|font-weight:\s*(?:400|normal)/.test(st);
      });
      if (allSynthetic) {
        const p = document.createElement('p');
        for (const child of meaningful) {
          while (child.firstChild) p.appendChild(child.firstChild);
        }
        h.replaceWith(p);
      }
    }
  }

  findClosestTopBlock(node) {
    let cur = node?.nodeType === 1 ? node : node?.parentElement;
    while (cur && cur.parentElement && cur.parentElement !== this.dom.previewCanvas) {
      cur = cur.parentElement;
    }
    return cur && cur.parentElement === this.dom.previewCanvas ? cur : null;
  }

  isCaretAtStartOfElement(range, el) {
    try {
      const pre = document.createRange();
      pre.selectNodeContents(el);
      pre.setEnd(range.startContainer, range.startOffset);
      return pre.toString().length === 0;
    } catch {
      return false;
    }
  }

  placeCaretAtStart(el) {
    const sel = window.getSelection?.();
    if (!sel) return;
    const range = document.createRange();
    range.setStart(el, 0);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  applyBlockFormat(tagName) {
    this.dom.previewCanvas.focus();
    const tag = String(tagName || 'p').toLowerCase();
    try {
      if (tag === 'pre') {
        document.execCommand('formatBlock', false, '<pre>');
      } else if (tag === 'blockquote') {
        document.execCommand('formatBlock', false, '<blockquote>');
      } else {
        document.execCommand('formatBlock', false, `<${tag}>`);
      }
    } catch {
      // Ignore unsupported execCommand environments
    }
    this.syncFromPreviewCanvas(0);
  }

  applyFormatCommand(cmd) {
    this.dom.previewCanvas.focus();

    if (cmd === 'inlineCode') {
      this.toggleInlineCodeSelection();
      this.syncFromPreviewCanvas(0);
      return;
    }

    if (cmd === 'blockquote') {
      const currentBlock = this.getSelectionBlockTag();
      this.applyBlockFormat(currentBlock === 'blockquote' ? 'p' : 'blockquote');
      return;
    }

    if (cmd === 'link') {
      const sel = window.getSelection?.();
      const existingAnchor = this.findAncestorTag(sel?.anchorNode, 'A');
      if (existingAnchor) {
        try {
          document.execCommand('unlink', false, null);
        } catch {
          // Ignore
        }
      } else {
        const url = typeof window.prompt === 'function' ? window.prompt('Enter link URL:', 'https://') : null;
        if (url && url.trim() && url.trim() !== 'https://') {
          try {
            document.execCommand('createLink', false, url.trim());
          } catch {
            // Ignore
          }
        }
      }
      this.syncFromPreviewCanvas(0);
      return;
    }

    if (cmd === 'clearFormat') {
      try {
        document.execCommand('removeFormat', false, null);
        document.execCommand('unlink', false, null);
        document.execCommand('formatBlock', false, '<p>');
      } catch {
        // Ignore
      }
      this.syncFromPreviewCanvas(0);
      return;
    }

    try {
      document.execCommand(cmd, false, null);
    } catch {
      // Ignore
    }
    this.syncFromPreviewCanvas(0);
  }

  toggleInlineCodeSelection() {
    const sel = window.getSelection?.();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!this.dom.previewCanvas.contains(range.commonAncestorContainer)) return;

    const existingCode = this.findAncestorTag(range.commonAncestorContainer, 'CODE');
    if (existingCode && existingCode.parentElement?.tagName !== 'PRE') {
      const parent = existingCode.parentNode;
      while (existingCode.firstChild) {
        parent.insertBefore(existingCode.firstChild, existingCode);
      }
      parent.removeChild(existingCode);
      return;
    }

    if (range.collapsed) return;
    const codeEl = document.createElement('code');
    try {
      codeEl.appendChild(range.extractContents());
      range.insertNode(codeEl);
      sel.removeAllRanges();
      const after = document.createRange();
      after.selectNodeContents(codeEl);
      sel.addRange(after);
    } catch {
      // Ignore partial cross-block selections
    }
  }

  findAncestorTag(node, tagName) {
    let cur = node?.nodeType === 1 ? node : node?.parentElement;
    while (cur && cur !== this.dom.previewCanvas) {
      if (cur.tagName === tagName) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  getSelectionBlockTag() {
    const sel = window.getSelection?.();
    if (!sel || !sel.anchorNode || !this.dom.previewCanvas.contains(sel.anchorNode)) {
      return 'p';
    }
    let cur = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    while (cur && cur !== this.dom.previewCanvas) {
      const tag = cur.tagName.toLowerCase();
      if (['h1', 'h2', 'h3', 'blockquote', 'pre', 'p'].includes(tag)) {
        return tag;
      }
      cur = cur.parentElement;
    }
    return 'p';
  }

  updateFormatToolbarState() {
    if (!this.dom.formatToolbar || this.dom.formatToolbar.hidden) return;

    const blockTag = this.getSelectionBlockTag();
    if (this.dom.fmtBlock && ['p', 'h1', 'h2', 'h3', 'blockquote', 'pre'].includes(blockTag)) {
      this.dom.fmtBlock.value = blockTag;
    }

    const queryCmd = (c) => {
      try {
        return document.queryCommandState(c);
      } catch {
        return false;
      }
    };

    const sel = window.getSelection?.();
    const inCode = Boolean(sel?.anchorNode && this.findAncestorTag(sel.anchorNode, 'CODE'));
    const inLink = Boolean(sel?.anchorNode && this.findAncestorTag(sel.anchorNode, 'A'));

    const activeMap = {
      bold: queryCmd('bold'),
      italic: queryCmd('italic'),
      underline: queryCmd('underline'),
      strikeThrough: queryCmd('strikeThrough'),
      insertUnorderedList: queryCmd('insertUnorderedList'),
      insertOrderedList: queryCmd('insertOrderedList'),
      inlineCode: inCode,
      link: inLink,
      blockquote: blockTag === 'blockquote',
    };

    this.dom.formatToolbar.querySelectorAll('[data-fmt]').forEach((btn) => {
      const key = btn.dataset.fmt;
      btn.classList.toggle('is-active', Boolean(activeMap[key]));
    });
  }

  renderMetadata() {
    const res = this.state.result;
    if (!res) return;

    this.dom.sourcePill.textContent = this.state.userEdited
      ? `Edited · From ${res.source.shortLabel}`
      : `Detected: ${res.source.label}`;

    if (res.fixes.length > 0 && !this.state.userEdited) {
      const topFixes = res.fixes.slice(0, 3).join(' · ');
      const extra = res.fixes.length > 3 ? ` (+${res.fixes.length - 3})` : '';
      this.dom.fixesSummary.textContent = `Auto-fixed: ${topFixes}${extra}`;
      this.dom.fixesSummary.hidden = false;
    } else {
      this.dom.fixesSummary.hidden = true;
    }

    this.dom.btnResetEdits.hidden = !this.state.userEdited;

    const stats = this.getActiveStats();
    if (stats) {
      this.dom.docStats.textContent = `${stats.words} words · ${stats.blocks} blocks`;
    }

    // Highlight last-used target gently inside the Copy for... dropdown menu
    this.dom.copyForMenu.querySelectorAll('[data-copy-target]').forEach((item) => {
      item.classList.toggle('is-last-used', item.dataset.copyTarget === this.state.target);
    });
  }

  async copyForTarget(targetId, buttonEl = null) {
    const doc = this.getActiveDoc();
    if (!doc) return;

    const payload = buildCopyPayload(doc, targetId, this.state.options);
    const writeRes = await writeCopyPayload(payload);

    if (writeRes.ok) {
      const profile = TARGET_PROFILES[targetId] || TARGET_PROFILES.universal;
      const adaptNote =
        payload.adaptations.length > 0 ? ` · ${payload.adaptations[0]}` : '';
      this.toast(`Copied for ${profile.label}${adaptNote}`, 'success');

      if (buttonEl) {
        this.clearCopyButtonFeedback(buttonEl);
        const iconSlot = buttonEl.querySelector('.icon:not(.icon-caret)');
        const labelSlot = buttonEl.querySelector('.btn-label');
        buttonEl.classList.add('is-copied');
        if (iconSlot) iconSlot.innerHTML = ICONS.check;
        if (labelSlot) {
          labelSlot.textContent =
            buttonEl === this.dom.btnCopyFor
              ? `Copied (${profile.label})!`
              : 'Copied!';
        }
        const timer = setTimeout(() => {
          this.clearCopyButtonFeedback(buttonEl);
        }, 1500);
        this.copyTimers.set(buttonEl, timer);
      }
      this.renderMetadata();
    } else {
      this.toast(writeRes.error || 'Clipboard write failed.', 'error');
    }
  }

  clearCopyButtonFeedback(buttonEl) {
    if (!buttonEl) return;
    const existing = this.copyTimers.get(buttonEl);
    if (existing) {
      clearTimeout(existing);
      this.copyTimers.delete(buttonEl);
    }
    buttonEl.classList.remove('is-copied');
    const iconSlot = buttonEl.querySelector('.icon:not(.icon-caret)');
    const labelSlot = buttonEl.querySelector('.btn-label');
    if (buttonEl === this.dom.btnCopyMarkdown) {
      if (iconSlot) iconSlot.innerHTML = ICONS.markdown;
      if (labelSlot) labelSlot.textContent = 'Copy Markdown';
    } else if (buttonEl === this.dom.btnCopyFor) {
      if (iconSlot) iconSlot.innerHTML = ICONS.copy;
      if (labelSlot) labelSlot.textContent = 'Copy for...';
    }
  }

  setInspectorOpen(open) {
    this.state.inspectorOpen = open;
    this.dom.inspectorDrawer.hidden = !open;
    this.dom.inspectorBackdrop.hidden = !open;
    if (open) this.renderInspector();
  }

  renderInspector() {
    this.dom.inspectorTabs.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === this.state.inspectorTab);
    });

    if (!this.state.capture) {
      this.dom.inspectorBody.innerHTML = `<p style="color:var(--text-muted)">Paste something first to inspect raw clipboard formats and target output.</p>`;
      return;
    }

    const tab = this.state.inspectorTab;
    const doc = this.getActiveDoc();

    if (tab === 'output') {
      const targetChoices = ['universal', 'google-docs', 'gmail', 'slack', 'circle', 'plain'];
      const targetBar = `
        <div class="inspect-block">
          <h3>Preview Output For Target</h3>
          <div class="inspect-tags">
            ${targetChoices
              .map((t) => {
                const label = TARGET_PROFILES[t]?.label || t;
                const activeCls = t === this.state.target ? ' is-active' : '';
                return `<button type="button" class="inspect-target-pill${activeCls}" data-inspect-target="${t}">${escapeHtml(label)}</button>`;
              })
              .join('')}
          </div>
        </div>`;

      const payload = buildCopyPayload(doc, this.state.target, this.state.options);
      const blocks = [
        targetBar,
        `<div class="inspect-block"><h3>Formats written on copy (${escapeHtml(this.state.target)})</h3><div class="inspect-tags">${payload.formats.map((f) => `<span class="inspect-tag">${escapeHtml(f)}</span>`).join('')}</div></div>`,
      ];
      if (payload.slackTexty) {
        let prettyDelta = payload.slackTexty;
        try {
          prettyDelta = JSON.stringify(JSON.parse(payload.slackTexty), null, 2);
        } catch {
          // keep raw
        }
        blocks.push(
          `<div class="inspect-block"><div class="inspect-block-head"><h3>slack/texty (Quill Delta JSON)</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(prettyDelta)}</pre></div>`
        );
      }
      if (payload.html) {
        blocks.push(
          `<div class="inspect-block"><div class="inspect-block-head"><h3>text/html Output</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(payload.html)}</pre></div>`
        );
      }
      blocks.push(
        `<div class="inspect-block"><div class="inspect-block-head"><h3>text/plain Fallback</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(payload.plain || '')}</pre></div>`
      );
      this.dom.inspectorBody.innerHTML = blocks.join('');
      return;
    }

    if (tab === 'input') {
      const c = this.state.capture;
      const src = this.state.result?.source;
      const blocks = [
        `<div class="inspect-block"><h3>Detected Source</h3><div class="inspect-tags"><span class="inspect-tag">${escapeHtml(src?.label || 'Unknown')}</span><span class="inspect-tag">Parser: ${escapeHtml(this.state.result?.effectiveInputMode || '')}</span></div></div>`,
        `<div class="inspect-block"><h3>Captured MIME Types</h3><div class="inspect-tags">${(c.types || []).map((t) => `<span class="inspect-tag">${escapeHtml(t)}</span>`).join('') || '<span class="inspect-tag">none</span>'}</div></div>`,
      ];
      if (c.slackTexty) {
        blocks.push(`<div class="inspect-block"><div class="inspect-block-head"><h3>Raw slack/texty</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(c.slackTexty)}</pre></div>`);
      }
      if (c.vscodeData) {
        blocks.push(`<div class="inspect-block"><div class="inspect-block-head"><h3>Raw vscode-editor-data</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(c.vscodeData)}</pre></div>`);
      }
      if (c.html) {
        blocks.push(`<div class="inspect-block"><div class="inspect-block-head"><h3>Raw text/html</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(c.html)}</pre></div>`);
      }
      blocks.push(`<div class="inspect-block"><div class="inspect-block-head"><h3>Raw text/plain</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(c.plain || '(empty)')}</pre></div>`);

      const standardShown = new Set(['text/html', 'text/plain', 'slack/texty', 'vscode-editor-data']);
      for (const [mime, val] of Object.entries(c.rawByType || {})) {
        if (standardShown.has(mime) || !val) continue;
        const preview = val.length > 8000 ? `${val.slice(0, 8000)}\n… (truncated ${val.length} chars)` : val;
        blocks.push(`<div class="inspect-block"><div class="inspect-block-head"><h3>Raw ${escapeHtml(mime)}</h3><button type="button" class="btn-mini" data-inspect-copy>Copy</button></div><pre class="inspect-code">${escapeHtml(preview)}</pre></div>`);
      }

      this.dom.inspectorBody.innerHTML = blocks.join('');
      return;
    }

    this.dom.inspectorBody.innerHTML = `
      <div class="inspect-block">
        <div class="inspect-block-head">
          <h3>Canonical Document IR (AST)</h3>
          <button type="button" class="btn-mini" data-inspect-copy>Copy</button>
        </div>
        <pre class="inspect-code">${escapeHtml(JSON.stringify(doc, null, 2))}</pre>
      </div>
    `;
  }

  buildDebugSnapshot() {
    if (!this.state.capture) return null;
    const doc = this.getActiveDoc();
    const payload = doc ? buildCopyPayload(doc, this.state.target, this.state.options) : null;
    return {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      detectedSource: this.state.result?.source || null,
      effectiveInputMode: this.state.result?.effectiveInputMode || null,
      options: this.state.options,
      target: this.state.target,
      fixes: this.state.result?.fixes || [],
      capture: {
        types: this.state.capture.types || [],
        html: this.state.capture.html || '',
        plain: this.state.capture.plain || '',
        slackTexty: this.state.capture.slackTexty || '',
        vscodeData: this.state.capture.vscodeData || '',
        extraTypes: Object.fromEntries(
          Object.entries(this.state.capture.rawByType || {}).filter(
            ([k]) => !['text/html', 'text/plain', 'slack/texty', 'vscode-editor-data'].includes(k)
          )
        ),
      },
      output: {
        markdown: this.state.userEdited ? this.state.editedMarkdown : this.state.result?.markdown || '',
        previewHtml: this.state.userEdited ? this.state.editedPreviewHtml : this.state.result?.previewHtml || '',
        targetPayload: payload,
      },
      doc,
    };
  }

  async copyDebugSnapshot() {
    const snap = this.buildDebugSnapshot();
    if (!snap) {
      this.toast('Paste something first to copy a debug snapshot.', 'error');
      return;
    }
    const json = JSON.stringify(snap, null, 2);
    const res = await writeCopyPayload({ html: null, plain: json, slackTexty: null });
    if (res.ok) {
      this.toast('Copied full Debug JSON snapshot to clipboard', 'success');
    } else {
      this.toast(res.error || 'Could not copy debug snapshot.', 'error');
    }
  }

  toast(message, kind = 'success') {
    const el = document.createElement('div');
    el.className = `toast toast-${kind}`;
    el.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(message)}</span>`;
    this.dom.toastRegion.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 2800);
  }
}

function createBlankCapture() {
  return {
    timestamp: Date.now(),
    types: ['text/plain'],
    html: '',
    plain: '',
    slackTexty: '',
    vscodeData: '',
  };
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function detectSystemTheme() {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage restrictions
  }
}
