# Cross-App Clipboard Compatibility Analysis

This document summarizes the technical clipboard quirks Formatron handles across major productivity apps, editors, AI extensions, and Linux desktop environments.

---

## 1. The Four Newline Failure Modes

Why do newlines behave so inconsistently when moving text between apps?

1. **CommonMark Soft-Break Discarding**: Copying text with single `\n` newlines into Markdown renderers collapses `\n` into a space — making line breaks vanish entirely. Formatron's Markdown parser and `Auto` newline mode explicitly preserve intentional single line breaks as `line_break` IR nodes (`<br>` in HTML, `  \n` in GFM Markdown).
2. **Gmail / ContentEditable `<div>` Lines**: In Gmail compose, pressing Enter once creates `<div>Line 1</div><div>Line 2</div>` (tight break), whereas pressing Enter twice creates `<div>Line 1</div><div><br></div><div>Line 2</div>` (paragraph break). Naive HTML parsers treat every `<div>` as a `<p>`, turning single enters into huge double-spaced gaps. Formatron groups consecutive simple `<div>` lines cleanly and uses empty `<div><br></div>` spacers as paragraph boundaries.
3. **Loose Lists (`<li><p>...</p></li>`)**: Google Docs, VS Code Markdown Preview, Claude, Antigravity, and GitHub wrap list item contents inside `<p>` tags within `<li>`. When pasted into Gmail, Google Docs, or Slack, these inner `<p>` margins create giant blank gaps between every bullet. Formatron's **Tight Lists** transform unwraps single-paragraph list items automatically.
4. **Hard-Wrapped Terminal / PDF Text**: Copying from integrated terminals (e.g., Claude Code CLI in VS Code) injects hard `\n` breaks around column 80, uniform 2-space margins, ANSI escape codes, and glyphs (`⏺`, `⎿`). Formatron's CLI cleaner and **Reflow** newline mode rejoin wrapped prose while protecting headings, lists, and fenced code blocks.

---

## 2. Per-App Quirks & Formatron Strategies

### Google Docs
- **Copy FROM Google Docs**:
  - Wraps copied fragments in `<b style="font-weight:normal" id="docs-internal-guid-...">` (naive parsers accidentally bold the whole paste!).
  - Uses inline CSS spans (`font-weight:700`, `font-style:italic`, `text-decoration:line-through`, `font-family:'Courier New'`) instead of semantic `<strong>`/`<em>`/`<code>`.
  - Encodes list nesting with `aria-level="1|2|3"` or sibling `<ul>` nodes directly inside a parent `<ul>`.
  - Wraps Code Blocks Building Blocks in 1×1 shaded monospace tables.
- **Paste INTO Google Docs (`google-docs` target)**:
  - Strips `<p>` inside `<li>` so bullets stay tight and nested `<ul>`/`<ol>` hierarchies survive.
  - Emits explicit `margin-top:0pt;margin-bottom:8pt` (or `0pt` in Compact mode) to prevent unpredictable spacing.
  - Renders code blocks as a styled **1×1 shaded monospace table** with explicit `<br>` breaks and `&nbsp;` indentation preservation so Google Docs keeps monospace font, shading, and leading spaces intact.
  - Applies explicit `border: 1px solid #cbd5e1` on tables so Docs doesn't paste invisible borderless grids.

### Gmail
- **Copy FROM Gmail**:
  - Distinguishes `<div>` line breaks vs `<div><br></div>` blank separators.
  - Strips Gmail's default Arial/small/`rgb(34,34,34)` wrapper styles and converts `blockquote.gmail_quote` cleanly.
- **Paste INTO Gmail (`gmail` target)**:
  - Strips `<style>` blocks and CSS classes — **100% inline CSS**.
  - **Dark-Mode Safe**: Never hardcodes `color: #000000` or `background-color: #ffffff` on body paragraphs, allowing Gmail's light and dark themes to render text naturally.
  - Uses translucent `rgba(127,127,127,0.14)` background for inline `<code>` so it stays readable in both light and dark themes.

### Slack Desktop & Web
- **Copy FROM Slack**:
  - Reads Slack's lossless **`slack/texty`** custom clipboard MIME type (Quill Delta JSON) whenever available in Chromium browsers — preserving exact bold, italic, strikethrough, inline code, links, blockquotes, code blocks, and up to 5 levels of nested bullet/ordered lists.
  - Falls back cleanly to Slack HTML (`c-mrkdwn__br`, `data-stringify-type="paragraph-break"`, `p-rich_text_list`, `data-stringify-indent`, emoji `<img>` tags) and Slack `mrkdwn`.
- **Paste INTO Slack (`slack` target)**:
  - Simultaneously writes **three MIME formats** via synchronous `copy` event interception:
    1. **`slack/texty`** (Quill Delta JSON): Packed automatically by Chromium into `org.chromium.web-custom-data`, allowing Slack Desktop (Electron) & Slack Web to insert **native rich text with true multi-level nested lists**!
    2. **`text/html`**: Clean Slack-friendly HTML fallback (`<b>`, `<i>`, `<s>`, `<code>`, `<pre>`, `<blockquote>`, tight lists) for Firefox or non-Chromium browsers.
    3. **`text/plain`**: Valid Slack `mrkdwn` fallback.
  - Automatically adapts elements Slack chat doesn't support: headings (`<h1>`–`<h6>`) become bold lines (or optional `UPPERCASE` bold), and HTML tables become cleanly aligned monospace code blocks.

### Circle (Circle.so — TipTap / ProseMirror)
- **Copy FROM Circle**:
  - Recognizes TipTap / ProseMirror markup (`ProseMirror-trailingBreak`, `tiptap`, `ProseMirror`) and normalizes blank spacers cleanly.
- **Paste INTO Circle (`circle` target)**:
  - Circle's post, comment, and chat editors are built on TipTap (ProseMirror), which strips inline `style="..."` attributes and collapses `<p>` margins to `0px` in comment boxes.
  - Formatron emits clean semantic HTML with explicit `<p><br></p>` empty spacer paragraphs between top-level blocks (unless **Newlines → Compact** is selected) so paragraph separation survives both while editing and after posting.
  - Clamps `<h4>`–`<h6>` to `<h3>` (matching Circle's heading levels) and converts tables to aligned `<pre><code>` monospace blocks.

### VS Code (Editor & Markdown Preview)
- **Copy FROM VS Code Editor**:
  - Reads the `vscode-editor-data` MIME payload (`{ version, mode }`).
  - When copying from a `.md` file (`mode: "markdown"`), VS Code puts dark syntax-highlighted HTML of the raw Markdown onto `text/html`. Formatron detects this and automatically parses the source Markdown from `text/plain` into clean rich text!
  - When copying source code (`mode: "typescript"`, `"python"`, etc.), Formatron turns it into a clean language-tagged `code_block` instead of dark-background inline-styled `<div>` soup.
- **Copy FROM VS Code Markdown Preview**:
  - Strips `vscode-dark` / `#1e1e1e` backgrounds and light-gray foreground colors.
  - Removes heading anchor links (`#`), `data-line` attributes, and loose `<li><p>` wrappers.

### Antigravity & Anthropic Claude (VS Code Extensions, Webviews & CLI)
- **Rendered Webview Copies**:
  - Strips dark-theme computed colors and backgrounds.
  - Strips interactive `"Copy"` / `"Copy code"` buttons and language header chrome from code block containers while preserving the code language tag.
  - Deduplicates KaTeX `.katex-mathml` / `.katex-html` nodes so math expressions don't paste twice.
- **Claude Code CLI Terminal Copies**:
  - Strips ANSI escape sequences, `⏺` / `⎿` status markers, uniform leading 2-space margins, and intelligently unwraps 80-column hard-wrapped prose lines.

### Linux Desktop (X11, Wayland & KDE Klipper)
- **Why synchronous `copy` event first, Async Clipboard API second?**
  - Chromium's `navigator.clipboard.write()` runs `text/html` through an aggressive DOM sanitizer and blocks custom non-`web ` MIME types like `slack/texty`, and requires a secure context (`https://` or `localhost`).
  - Intercepting a synchronous `copy` event (`e.clipboardData.setData`) preserves exact inline styles, writes `slack/texty` into Chromium's `org.chromium.web-custom-data`, and works over `https://`, `localhost`, and `file://`.
  - Every HTML clipboard write includes `<meta charset="utf-8">` and `<!--StartFragment-->...<!--EndFragment-->` markers so UTF-8 characters (emojis, accented characters, CJK) transfer cleanly across KDE Klipper, XWayland, and native Wayland compositors.
