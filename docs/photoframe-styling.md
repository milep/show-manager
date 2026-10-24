# P200 photoframe styling

For the current cable-free page URL, Pi gateway configuration and recovery steps,
see [Photoframe LAN access](photoframe-lan.md).

## Target device

Observed on the USB-connected frame on 2026-10-22:

- Hardware model: P200 (Frameo).
- Android: 6.0.1.
- Physical display: 1280 × 800, landscape, reported density 160 dpi.
- Installed Android System WebView: 106.0.5249.126.
- Existing Show Manager preview: opened in `com.android.browser` over an ADB
  reverse tunnel and an SSH tunnel to Godet. No permanent kiosk setup was installed.

Treat Chromium/WebView 106 as the compatibility target for this frame, not a
current desktop Chrome. Confirm the engine again if the kiosk app changes;
Android version alone does not identify the browser's CSS support.

## Observed limitation

Show Manager loads and renders its management UI, but its desktop appearance is
not reproduced correctly. The frame shows a white background, black text and
mostly unfilled buttons instead of the dark theme and blue accents.

`web/src/index.css` defines theme colors using `oklch()`, which Chromium 106 does
not support. This explains the missing theme colors. Some layout rules work;
that does not establish full compatibility.

The project uses Tailwind CSS 4, whose documented browser baseline is newer than
this frame. Replacing theme colors alone must not be treated as proof that all
Tailwind utilities will render correctly.

## Styling instructions for frame-facing pages

- Keep the frame display separate from management UI styling. Prefer a small,
  scoped stylesheet for the frame page; avoid changing the whole app's framework
  merely to support this device.
- Use hex, `rgb()`/`rgba()`, or conventional `hsl()` colors as the baseline.
- Do not require `oklch()`, `oklab()`, `color-mix()`, relative color syntax, or
  newer CSS features to produce essential backgrounds, text, borders or controls.
- Use straightforward Flexbox/Grid, pixel/rem sizes, and `vh`/`vw`. Do not depend
  on container queries, newer viewport units or newer selectors without a tested
  fallback.
- Start with readable, high-contrast colors, generous touch targets and large
  weather/clock text. Small attribution/status text must remain legible on the
  actual panel, not just in a laptop screenshot.
- Target 1280 × 800 fullscreen. Browser tabs and the address bar reduce available
  height in preview mode. Do not assume the physical resolution always equals
  the CSS viewport; check for clipping and scrolling in both modes.
- Avoid required remote fonts, icon CDNs, heavy animation and unnecessary effects.
  The page should remain usable on slow hardware and after transient network loss.
- Set an explicit compatible JavaScript build target for any new frame entry.
  A Vite/JavaScript build target does **not** automatically polyfill unsupported
  CSS syntax or make Tailwind 4 compatible with Chromium 106.

### Safe color fallback pattern

Custom properties accept unknown color syntax as token values. Defining the same
variable first with hex and then unconditionally with `oklch()` does **not** provide
an effective fallback when that variable is used as a color.

Use a compatible baseline, with modern overrides guarded by feature detection:

```css
.frame-page {
  --frame-background: #111b25;
  --frame-foreground: #edf2f5;
  background: var(--frame-background);
  color: var(--frame-foreground);
}

@supports (color: oklch(0.13 0.02 252)) {
  .frame-page {
    --frame-background: oklch(0.13 0.02 252);
  }
}
```

Modern overrides are optional; a simple hex/RGB-only frame theme is sufficient.
These are styling instructions, not an implemented compatibility patch.

## Validation before accepting frame UI changes

1. Run the project's tests, type checks and build for code changes.
2. Load the built page on the actual frame; desktop emulation alone is insufficient.
3. Compare colors, button fills, borders, spacing and text with the intended design.
4. Check fullscreen and ordinary browser mode, long text, touch interaction and
   absence of unintended horizontal scrolling or clipped content.
5. Check loading, missing-data, stale-data and disconnected states for readability.
6. Capture an ADB screenshot and record the engine version used for validation.

Do not exercise Show Manager's playback, TV power or Apply controls just to test
appearance. Visual validation must not change household playback state.
