# TODO - CodeToFrame

Open follow-ups that are not release blockers. Tick an item off (and say in
which release) when it ships.

## Done

- **Extension popup UI redesign - shipped in v0.3.3.** `extension/popup.html`,
  the new `extension/popup.css` and `extension/popup.js` now have a header with
  the app icon, name and manifest version; explicit idle, capturing (disabled
  button + spinner), success (element / text / box counts, `terpotong` warning,
  next step) and error (unsupported page, no active tab, no reply, capture
  failed) states; three numbered steps with `<kbd>` keycaps; and a "Berfungsi
  di Figma Desktop dan figma.com" note with a GitHub link. Brand palette only,
  flat fills, 8 px radius, no gradients or emoji; every text node measures
  >= 4.5 : 1 in light and dark (lowest 5.10 : 1 / 4.81 : 1). `#capture` with
  the label `Capture this page` is unchanged, so the e2e test runs unedited.
  Screenshots at 360 px (and a 320 px overflow check): `docs/assets/popup.png`
  (light success), `docs/assets/popup-dark.png` (dark success) and
  `docs/assets/popup-states.png` (idle / success / error in both themes); the
  old `docs/assets/popup-before-0.3.2.png` was removed.
- **Icon reload note - v0.3.3.** README installation now says to press
  **Reload** on the CodeToFrame card in `chrome://extensions` after updating,
  because Chrome keeps the old toolbar icon and scripts until the extension is
  reloaded (or the browser is restarted).

## Smaller follow-ups noticed during the v0.3.2 real-site proof

- **Page fonts on GitHub.** The live GitHub capture fell back to Inter for all
  56 text layers (`Mona Sans VF` is not fetched). Worth checking whether the
  page's `@font-face` rules are skipped for a documented reason (CORS / font
  source) or whether the capture can pick them up.
- **Depth cap and file lists.** The GitHub file list / README sit at depth > 24
  and are not captured; the 24-level / 400-element caps are documented, but a
  future option to raise them for large pages could help.
