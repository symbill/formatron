# Contributing to Formatron

Thanks for helping make cross-app copy-paste less painful for everyone!

Formatron is intentionally designed as a **zero-runtime-dependency, pure ES Module frontend** so anyone can clone the repo, run tests in under a second, and add new app fixes cleanly.

## Getting Started

```bash
git clone https://github.com/symbill/formatron.git
cd formatron
npm install      # installs only jsdom for headless DOM tests
npm test         # runs all unit, round-trip & UI tests
npm run dev      # starts local server at http://localhost:4173
```

## How to Report a Copy-Paste Bug (Super Helpful!)

Clipboard bugs depend heavily on the exact HTML or custom MIME data produced by a specific app. The fastest way to help us fix an issue:

1. Paste the broken content into Formatron.
2. Click **Inspect** → **Captured Input**.
3. Copy the sanitized (redact any private text!) output from **Copy Debug JSON** into your GitHub issue along with:
   - Source app & OS/browser (e.g., *Google Docs on Chrome / Linux*)
   - Target app (e.g., *Slack Desktop v4.x*)
   - What happened vs. what you expected.

## Architecture Guidelines

All formatting flows through a single **Canonical Document IR** (`src/core/ir.js`):

```text
Raw Clipboard Capture
  → detectSource()         (src/core/detectSource.js)
  → Parser                 (src/core/parsers/*.js)
  → normalizeIr()          (src/core/transforms/normalizeIr.js)
  → Target Serializer      (src/core/serializers/*.js)
```

### Adding Support for a New Source App
1. Add detection heuristics in `src/core/detectSource.js`.
2. Handle any DOM or syntax quirks in the appropriate parser (`src/core/parsers/htmlParser.js`, `markdownParser.js`, etc.).
3. Add a realistic anonymized fixture in `tests/fixtures.js` and verify with tests in `tests/detectSource.test.js` and `tests/parsers.test.js`.

### Adding or Refining a Target Profile
1. Register profile metadata in `TARGET_PROFILES` (`src/core/serializers/htmlSerializer.js`).
2. Add target rendering rules in `htmlSerializer.js` (or a dedicated serializer) and wire into `buildCopyPayload()` in `src/core/pipeline.js`.
3. Add round-trip and serialization tests in `tests/serializers.test.js` and `tests/roundtrip.test.js`.

## Code Style & Quality Bar
- Keep runtime code **100% dependency-free ES Modules** (no bundler required).
- Never allow unsanitized HTML (`<script>`, `on*` event attributes, `javascript:` URLs) into preview or clipboard outputs.
- Keep `npm test` fast and 100% passing before opening a PR.
