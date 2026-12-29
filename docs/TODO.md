# TODO - CodeToFrame

Open follow-ups that are not release blockers. Tick an item off (and say in
which release) when it ships.

## Extension popup UI redesign (after v0.3.2)

The popup still uses the first-pass layout: `extension/popup.html` (inline
`<style>`) and `extension/popup.js`, no separate stylesheet. It works, but it
does not look like the product.

What it looks like now (`docs/assets/popup-before-0.3.2.png`, 360 px wide at
2x; the popup is 300 px wide with 14 px padding):

- flat dark body with no card or header: `h1` "CodeToFrame" in the system
  font, a grey hint line that wraps to two lines ("Halaman ini jadi layer
  Figma. Tanpa plugin, tanpa akun."), one full-width green button ("Capture
  this page"), three numbered steps with `<kbd>` chips, and a large empty area
  below them;
- no logo or app icon in the header, no capturing state, no success styling, no
  error state, no "terpotong" notice, no link to the repo or docs, no version;
- dark mode only comes from `prefers-color-scheme`; the light palette is
  defined but has never been screenshotted.

What to do:

1. **Layout and hierarchy.** Compact width (300-360 px), a header row with the
   Cursor Frame app icon (`icons/icon48.png` or `icon32.png`) + the CodeToFrame
   name and the version from `manifest.json`, then the one primary action.
   Keep the copy short and in Indonesian, matching the existing toast wording.
   Keep `#capture` and its `Capture this page` label working, or update
   `tools/extension-manifest-e2e.mjs` and `tools/extension-e2e.mjs` together.
2. **States.** Make the result states explicit and styled: idle, capturing
   (button disabled + progress text), success (element count, text count, rect
   count, `terpotong` warning, "buka Figma dan tekan Ctrl+V"), error
   (unsupported page such as `chrome://`, no active tab, capture failed).
   `popup.js` already receives `{ elements, text, rects, truncated }` or
   `{ ok: false, error }` from the content script - surface every field.
3. **Brand.** Use the brand palette only: green `#1e6f50` primary, amber
   `#f0a63a` / `#d9730d` as small accents, neutral greys; Inter or the existing
   `system-ui` stack; 8 px radius like the rest of the kit; no gradients,
   glows or emoji. Check contrast in both themes (the current dark accent
   `#4fb98a` on white text is ~2.4 : 1 - pick a darker green or white-on-green
   `#1e6f50` and verify >= 4.5 : 1).
4. **Steps block.** Render the three steps as a tidy vertical list with real
   `<kbd>` chips (`Ctrl` + `Shift` + `E`, then `Ctrl` + `V`), and a one-line
   "works in Figma Desktop and figma.com" note.
5. **Verify.** Reload the unpacked extension, open the popup in Chrome at 360
   px (and at 320 px) in light and dark, capture screenshots for idle / success
   / error, update `docs/assets/popup.png` (README embeds it) and remove or
   refresh `docs/assets/popup-before-0.3.2.png`. Re-run `npm test` and
   `npm run test:e2e`; bump the version and add release notes as for v0.3.2.

## Smaller follow-ups noticed during the v0.3.2 real-site proof

- **Page fonts on GitHub.** The live GitHub capture fell back to Inter for all
  56 text layers (`Mona Sans VF` is not fetched). Worth checking whether the
  page's `@font-face` rules are skipped for a documented reason (CORS / font
  source) or whether the capture can pick them up.
- **Depth cap and file lists.** The GitHub file list / README sit at depth > 24
  and are not captured; the 24-level / 400-element caps are documented, but a
  future option to raise them for large pages could help.
- **Icon reload UX.** Chrome keeps the old toolbar icon until the extension is
  reloaded (or the browser restarted); the release notes say so, the README
  install section could mention it too.
