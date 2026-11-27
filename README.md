<p align="left">
  <img src="./assets/logo.svg" alt="Formatron Bridge F Logo" width="56" height="56">
</p>

# Formatron

**Universal, 100% client-side rich-text & Markdown clipboard bridge.**

**Try it live:** [https://orbit.org/formatron/](https://orbit.org/formatron/)

Paste messy formatted text from **Google Docs**, **Gmail**, **Slack**, **Circle**, **VS Code**, **Antigravity**, **Anthropic Claude**, **Microsoft Word**, or raw **Markdown** — see it normalized instantly, adjust newline or cleanup behavior non-destructively if needed, and copy cleanly for your destination app (or as exact GFM Markdown).

- **100% Frontend (HTML / CSS / ES Modules)** — zero backend, zero build step required, zero runtime dependencies.
- **Privacy-First** — confidential emails, internal Slack threads, docs, and source code never leave your browser.
- **Canonical AST Architecture** — parses every source into a semantic Document IR before normalizing and emitting target-optimized clipboard payloads.

---

## Why Formatron Exists

Copying formatted text between everyday apps regularly breaks in maddening ways:

| Pain Point | What Usually Happens | How Formatron Fixes It |
| :--- | :--- | :--- |
| **Newline chaos** | Single newlines vanish (Markdown soft-breaks), double up into giant vertical gaps (`<p>` inside `<li>`), or split unexpectedly (Gmail `<div>` vs `<div><br></div>`). | Live non-destructive **Newlines** switcher (`Auto`, `Paragraphs`, `Compact`, `Reflow`) + automatic tight list unwrapping and empty spacer collapsing. |
| **Dark-mode pollution** | Copying from VS Code, Antigravity, Claude, or Slack dark mode pastes black `#1e1e1e` rectangles and light-gray text into white Gmail / Google Docs. | Strips theme foreground/background colors automatically while optionally preserving intentional accent colors. |
| **Broken Slack pastes** | Standard HTML pastes into Slack flatten nested lists, drop headings, and destroy tables. | Emits Slack's native **`slack/texty` Quill Delta** custom MIME payload (preserving up to 5-level nested lists in Chromium → Slack Desktop/Web!) alongside Slack HTML & `mrkdwn` fallbacks. |
| **Google Docs quirks** | Copying *from* Docs injects `<b id="docs-internal-guid-...">` and inline CSS spans; pasting *into* Docs strips code-block indentation and makes table borders invisible. | Unwraps Google Docs GUID wrappers, converts inline CSS runs & `aria-level` lists back into real AST nodes, and outputs bordered tables + shaded monospace code boxes for Docs. |
| **AI & IDE webview chrome** | Highlighting chat responses in VS Code / Claude / Antigravity copies `"Copy code"` buttons, `#` heading anchors, duplicate KaTeX math, or 80-col terminal wraps (`⏺`, `⎿`). | Strips interactive UI chrome, deduplicates KaTeX, detects `vscode-editor-data` Markdown files, and cleans Claude CLI / terminal wrapping automatically. |

---

## Supported Apps Matrix

See [docs/COMPATIBILITY.md](./docs/COMPATIBILITY.md) for the full technical deep-dive on clipboard MIME formats and app quirks.

| Application | Copy **FROM** Formatron Input | Paste **INTO** via Target Profile |
| :--- | :--- | :--- |
| **Google Docs** | Unwraps `docs-internal-guid`, maps inline `font-weight`/`font-style`/`monospace` spans, reconstructs `aria-level` nested lists & code boxes | **Google Docs** target: tight `<li>`, clean `pt` margins, visible table borders, shaded monospace code boxes with preserved indentation |
| **Gmail** | Distinguishes single-Enter `<div>` lines vs blank `<div><br></div>` paragraphs, parses `gmail_quote` | **Gmail** target: 100% inline CSS, **dark-mode safe** (never hardcodes black text or white background on prose), translucent inline code |
| **Slack Desktop & Web** | Reads native lossless `slack/texty` Quill Delta (or `c-mrkdwn__br` / `data-stringify-indent` HTML & `mrkdwn`) | **Slack** target: writes native `slack/texty` Delta (true nested lists!) + Slack HTML + `mrkdwn` plain fallback; headings → bold, tables → aligned code blocks |
| **Circle** | Recognizes TipTap / ProseMirror markup & cleans `ProseMirror-trailingBreak` spacers | **Circle** target: clean TipTap semantic HTML with explicit `<p><br></p>` paragraph spacers so Circle comments & posts preserve paragraph spacing; tables → aligned code blocks |
| **VS Code (Markdown Preview & Editor)** | Detects `vscode-editor-data` (`mode: "markdown"` parses source MD cleanly; code modes become clean code blocks); strips dark preview colors & anchors | **Copy Markdown** button: exact, canonical GFM Markdown ready for `.md` files |
| **Antigravity & Anthropic Claude (VS Code / CLI / Web)** | Strips dark webview backgrounds, `"Copy code"` buttons, KaTeX duplicates; auto-cleans Claude CLI ANSI codes, `⏺`/`⎿` glyphs & 80-col hard wraps | **Copy Markdown** button (for prompts) or **Universal / Docs / Gmail / Slack** targets (for sharing AI responses cleanly) |
| **Microsoft Word & Notion** | Strips `MsoNormal` / conditional comments, reconstructs `mso-list` nested hierarchy | **Universal** target |

---

## Quick Start

Because Formatron uses standard browser ES Modules with **zero runtime dependencies** and **zero build step**, you can run it in seconds:

```bash
git clone https://github.com/symbill/formatron.git
cd formatron
npm run dev
```

Then open **http://localhost:4173** in your browser.

> **Static Hosting:** Deploy the repository root directly to **GitHub Pages**, **Netlify**, or **Cloudflare Pages** — no bundler needed!

### Running Tests

Formatron includes a fast automated test suite using Node's built-in test runner (`node --test`) and `jsdom` (dev-only) with realistic clipboard fixtures from Google Docs, Gmail, Slack, VS Code, Claude CLI, and Microsoft Word:

```bash
npm install
npm test
```

---

## How to Use

1. **Copy** formatted text (or raw Markdown) from any app.
2. Switch to Formatron and press **`Ctrl+V`** (`⌘V` on macOS) anywhere on the page — or click **Paste from Clipboard**, **Type** to start blank, or drag-and-drop a `.md`/`.txt`/`.html` file.
3. **Verify or edit** both the **Formatted** and **Markdown** panes side-by-side (click **Format** in the Formatted header to reveal rich formatting controls). If anything needs tweaking, flip a non-destructive toggle:
   - **Input**: `Auto` · `HTML` · `Markdown` · `Plain`
   - **Newlines**:
     - `Auto` — keeps paragraphs and intentional single line breaks intact
     - `Paragraphs` — turns every line break into a spaced paragraph
     - `Compact` — tightens consecutive lines without extra vertical spacing
     - `Reflow` — rejoins mid-sentence hard-wrapped lines (great for terminal / PDF text)
   - **Cleanup chips**: `Strip theme colors`, `Tight lists`, `Clean blanks`, `Unwrap CLI`, plus `More` options.
4. Click **Copy for...** in the **Formatted** header (`Universal`, `Google Docs`, `Gmail`, `Slack`, `Circle`, or `Plain Text`), or click **Copy Markdown** in the **Markdown** header (`Ctrl+Shift+M`).
5. *(Optional)* Click **Inspect** to view raw captured MIME types, generated HTML / `slack/texty` Delta JSON, the canonical Document IR, or copy a full **Debug JSON** snapshot.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+V` / `⌘V` | Paste & normalize clipboard content from anywhere on the page |
| `Ctrl+Shift+C` / `⌘⇧C` | Copy formatted output using your last-selected target app |
| `Ctrl+Shift+M` / `⌘⇧M` | Copy clean GFM Markdown |
| `Ctrl+K` / `⌘K` | Insert or remove a link while editing in the **Formatted** pane |
| `Esc` | Close Clipboard Inspector drawer or open menus |

---

## Cross-Platform & Linux Desktop Compatibility

Formatron works across Linux (X11 & Wayland, including KDE Plasma / Klipper), macOS, and Windows:

- **Synchronous Multi-MIME Copy**: Formatron writes clipboard data via a synchronous `copy` event (`e.clipboardData.setData`) with automatic fallback to `navigator.clipboard.write()`. This avoids Chromium's Async Clipboard HTML sanitizer, supports custom MIME types like `slack/texty`, and works over `https://`, `http://localhost`, and even local `file://`.
- **UTF-8 & Clipboard Manager Safety**: HTML clipboard payloads are wrapped cleanly with `<meta charset="utf-8">` and `<!--StartFragment-->...<!--EndFragment-->` markers while stripping invisible zero-width characters and malformed control bytes.
- **Slack Native Nested Lists**: In Chromium-based browsers (Chrome, Chromium, Brave, Edge, Vivaldi), `clipboardData.setData('slack/texty', ...)` is automatically packed into `org.chromium.web-custom-data`, which **Slack Desktop (Electron)** reads natively. In Firefox, Formatron automatically provides clean Slack-compatible `text/html` and `mrkdwn` `text/plain` fallbacks.

---

## Project Architecture

```text
formatron/
├── index.html                           # Zero-build static app shell
├── assets/logo.svg                      # Bridge F vector logo
├── scripts/dev-server.js                # Zero-dependency Node local server
├── src/
│   ├── main.js                          # Bootstrap
│   ├── styles/main.css                  # Light/dark editorial design system
│   ├── core/
│   │   ├── ir.js                        # Canonical Document IR (AST)
│   │   ├── detectSource.js              # Source app & Markdown/CLI detector
│   │   ├── pipeline.js                  # Non-destructive transform pipeline
│   │   ├── parsers/
│   │   │   ├── htmlParser.js            # DOM parser (Docs, Gmail, Slack, Circle, VS Code, Word, AI)
│   │   │   ├── markdownParser.js        # Zero-dep GFM + Slack mrkdwn parser
│   │   │   ├── slackTextyParser.js      # Lossless Slack Quill Delta parser
│   │   │   └── plainTextParser.js       # Plain text & CLI/terminal unwrapper
│   │   ├── transforms/
│   │   │   └── normalizeIr.js           # Newline modes, color stripping, tight lists, auto-link
│   │   └── serializers/
│   │       ├── htmlSerializer.js        # Universal, Google Docs, Gmail, Slack, Circle HTML & Preview
│   │       ├── slackTextySerializer.js  # Slack `slack/texty` Delta + `mrkdwn`
│   │       ├── markdownSerializer.js    # Canonical GFM Markdown serializer
│   │       └── plainTextSerializer.js   # Clean Unicode plain text + ASCII tables
│   ├── clipboard/
│   │   ├── clipboardCapture.js          # Multi-MIME paste & async clipboard reader
│   │   └── clipboardWriter.js           # Copy-event + ClipboardItem writer
│   └── ui/
│       ├── appController.js             # Reactive UI state, formatting toolbar, inspector & shortcuts
│       └── icons.js                     # Inline SVG icons
├── docs/COMPATIBILITY.md                # Deep-dive cross-app clipboard quirk analysis
└── tests/                               # Node test runner + jsdom fixture & E2E UI tests
```

---

## Contributing

Contributions — especially new real-world clipboard fixtures, target profile refinements, and bug fixes for specific apps — are very welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) to get started.

## License

[MIT](./LICENSE)
