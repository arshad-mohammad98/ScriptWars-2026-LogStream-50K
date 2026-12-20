# LogStream 50K

A browser-based real-time log inspector built with pure HTML5, CSS3, and Vanilla JavaScript (ES6+). It loads 50,000 initial records and streams 25 new logs per second using windowed DOM virtualization so the attached `.log-row` count never exceeds 60 nodes.

Script Wars 2026  
GeekHaven × OpenCode, IIIT Allahabad  
Task 04 — LogStream 50K (Lite)

## Live Demo

<!-- Deployment URL: https://your-deployment-url.vercel.app -->

Static site ready for deployment; no live deployment URL has been published yet.

## Features

- Loads 50,000 initial log records on startup without blocking the UI thread.
- Streams 25 incoming logs per second using elapsed-time accounting.
- Virtualized scrolling with a fixed reusable row pool capped at 60 `.log-row` elements.
- Sticky automatic bottom following that suspends immediately on manual upward scroll.
- Floating Jump to Latest button showing the unread count for the active severity filter.
- Independent Pause and Resume stream toggle that preserves logs and scroll position.
- Severity filtering (`ALL`, `INFO`, `WARN`, `ERROR`, `DEBUG`) with incremental record counts.
- Case-insensitive, multi-word literal keyword search with 120ms debouncing.
- Safe text highlighting using `createTextNode` and `<mark>` elements without `innerHTML`.
- Previous and Next Match navigation with wrap-around and filtered-index scroll positioning.
- Live statistics strip (`Total Logs`, `Filtered Count`, `Active DOM Nodes`, `Incoming Logs/s`).
- Rolling 60-second Canvas error-rate sparkline (`Error rate · 60s`).

## Screenshots

### Dashboard (1440 × 900)

![LogStream 50K live dashboard](screenshots/dashboard.png)

### Severity Filtering (`ERROR`)

![ERROR severity filtering view](screenshots/filtering.png)

### Keyword Search & Match Navigation

![Keyword search with highlighted matches](screenshots/search.png)

### Reviewing History & Unread Counter

![Historical log review with Jump to Latest button](screenshots/history.png)

### Responsive Mobile Layout (390 × 844)

<img src="screenshots/mobile.png" alt="Mobile responsive log inspector layout at 390px width" width="320">

## Running Locally

This application uses static HTML, CSS, and JavaScript with no framework, build step, or runtime packages.

```bash
git clone https://github.com/arshad-mohammad98/ScriptWars-2026-LogStream-50K.git
cd ScriptWars-2026-LogStream-50K
npx serve .
```

Any static HTTP server (such as `python3 -m http.server 8080`) or opening `index.html` directly in a modern browser works.

## Architecture

- `index.html` — Semantic workspace layout: header controls, live statistics strip with the Canvas sparkline, search and filter toolbar, fixed table header, scrollable virtual viewport, floating Jump to Latest button, and footer.
- `style.css` — Light technical color palette, Segoe UI control typography, `13px` Consolas tabular monospace log entries, `32px` fixed row height, highlight styling, and responsive mobile rules.
- `script.js` — Virtualized viewport math, 60-node DOM pool management, sticky auto-scroll and programmatic scroll guard, incremental severity index filtering, debounced literal search, match navigation, keyboard shortcuts, and Canvas sparkline rendering.
- `generator.js` — Independent fallback log generator exposed via `window.LogGenerator` (`generateInitialLogs` and `createLogStream`). The official organizer starter `generator.js` was unavailable in the workspace and challenge page, so this isolated fallback produces realistic synthetic logs and can be replaced without rewriting `script.js`.

## Virtualization

Creating 50,000 DOM rows at once forces the browser to calculate layout, style, and paint for tens of thousands of nodes, causing initial load freezes and sluggish scrolling. Instead, `#log-spacer` establishes the full scrollable height while `#log-rows` renders only the visible slice plus a small overscan buffer:

`50,000 records × 32px = 1,600,000px` of virtual scroll height.

```js
const ROW_HEIGHT = 32;
const MAX_DOM_ROWS = 60;
const OVERSCAN = 5;
const MAX_VISIBLE_ROWS = MAX_DOM_ROWS - OVERSCAN * 2 - 1; // 49
const MAX_VIEWPORT_HEIGHT = MAX_VISIBLE_ROWS * ROW_HEIGHT; // 1568px
```

Inside `renderFrame()`:

```js
const firstVisibleIndex = Math.floor(scrollTop / ROW_HEIGHT);
const visibleCount = Math.ceil(vh / ROW_HEIGHT);
const start = totalCount === 0 ? 0 : Math.max(0, firstVisibleIndex - OVERSCAN);
const end =
  totalCount === 0
    ? 0
    : Math.min(totalCount, start + MAX_DOM_ROWS, firstVisibleIndex + visibleCount + OVERSCAN + 1);

const offsetY = start * ROW_HEIGHT;
logRowsEl.style.transform = 'translate3d(0, ' + offsetY + 'px, 0)';
```

Scroll and resize events schedule at most one render per display frame through `scheduleRender()` using `requestAnimationFrame`.

## Official Evaluation Questions

### Question 1

> Show me how you update `.log-row` elements on scroll. Are you reusing a fixed pool of nodes or re-rendering the visible slice, and how do you guarantee it never goes above 60 nodes even if I zoom out?

The application reuses a fixed pre-allocated pool of 60 DOM nodes created once at startup by `createRowPool(60)`. Each slot stores references to its `.log-row` element and five child cell spans.

On scroll or incoming batches, `scheduleRender()` queues `renderFrame()` via `requestAnimationFrame`. `renderFrame()` translates `#log-rows` vertically to `start * ROW_HEIGHT`, calls `syncPoolLength(end - start)` to attach only the rows needed for the current slice (keeping unused pool nodes cached in `rowPool` rather than destroying or recreating them), and skips slots whose `log.id` and `renderEpoch` already match:

```js
function syncPoolLength(needed) {
  const target = Math.min(needed, MAX_DOM_ROWS);
  const current = logRowsEl.children.length;

  if (current < target) {
    const fragment = document.createDocumentFragment();
    for (let i = current; i < target; i++) {
      renderedIds[i] = -1;
      renderedEpochs[i] = 0;
      renderedLevels[i] = '';
      fragment.appendChild(rowPool[i].row);
    }
    logRowsEl.appendChild(fragment);
  } else if (current > target) {
    for (let i = current - 1; i >= target; i--) {
      logRowsEl.removeChild(rowPool[i].row);
      renderedIds[i] = -1;
      renderedEpochs[i] = 0;
      renderedLevels[i] = '';
    }
  }
}
```

Three safeguards ensure `document.querySelectorAll('.log-row').length` never exceeds 60 even when zoomed out:

1. **Bounded pool & slice clamping:** `createRowPool(MAX_DOM_ROWS)` allocates 60 nodes total, `syncPoolLength` clamps `target` with `Math.min(needed, MAX_DOM_ROWS)`, and `end` is clamped by `start + MAX_DOM_ROWS`.
2. **Calculated maximum viewport height:** `MAX_VIEWPORT_HEIGHT` is computed from `ROW_HEIGHT = 32` and `OVERSCAN = 5` as `(60 - 5 * 2 - 1) * 32 = 1568px` and pushed to CSS `--max-viewport-height` on `.log-viewport`. Even at 50% browser zoom or on tall screens, `viewportHeight` cannot exceed `1568px` (49 visible rows), so `visibleCount + 2 * OVERSCAN + 1 <= 60` without leaving blank gaps.
3. **Fixed single-line row geometry:** Each `.log-row` uses `box-sizing: border-box`, `height: 32px`, and `white-space: nowrap`, preventing wrapped text from changing row heights.

### Question 2

> While 25 new logs are coming in every second, how does your code know the difference between me scrolling up and your own auto-scroll? Also, how does "Next Match" figure out the exact `scrollTop` when a level filter is turned on?

**Distinguishing manual vs. programmatic scrolling:**

An independent `isFollowing` flag tracks sticky bottom behavior separately from `isPaused`. Whenever the application scrolls `#log-viewport` (auto-follow ticks, `jumpToLatest()`, filter switches, or match jumps), it calls `scrollProgrammatically(targetTop)`:

```js
function scrollProgrammatically(targetTop) {
  const maxTop = Math.max(0, getViewLength() * ROW_HEIGHT - getViewportHeight());
  const clamped = Math.max(0, Math.min(maxTop, targetTop));

  if (Math.abs(logViewport.scrollTop - clamped) <= 0.5) {
    programmaticTargetTop = null;
    lastObservedScrollTop = logViewport.scrollTop;
    return;
  }

  programmaticTargetTop = clamped;
  programmaticUntilMs = performance.now() + 180;
  logViewport.scrollTop = clamped;
  lastObservedScrollTop = logViewport.scrollTop;
}
```

Because browsers dispatch `scroll` events asynchronously, a simple boolean toggled immediately around `scrollTop = ...` would reset before the event fires. Instead, `handleScroll()` checks whether `currentTop` lands within `2px` of `programmaticTargetTop` inside the `180ms` guard window (`programmaticUntilMs`). Deliberate upward user inputs suspend `isFollowing` immediately through `wheel` (`deltaY < 0`), `touchmove` downward drags, keyboard navigation (`ArrowUp`, `PageUp`, `Home`), and scrollbar thumb drags (`currentTop < lastObservedScrollTop - 1`), even during the `180ms` window. Clicking **Jump to Latest**, pressing `End` in the viewport, or manually scrolling within `16px` (`BOTTOM_THRESHOLD_PX`) of the bottom restores `isFollowing = true`.

**Calculating `scrollTop` for Next Match under a level filter:**

When a severity filter such as `ERROR` is active, `filteredIndices` stores integer indices into `allLogs` for only matching records, and `matchViewIndices` stores 0-based positions within that filtered list (`getViewLength()` / `getViewLog()`), never raw log IDs.

In `navigateMatch(delta)`:

```js
const targetViewIndex = matchViewIndices[activeMatchPos];
activeMatchLogId = getViewLog(targetViewIndex).id;
setFollowing(false);

const vh = getViewportHeight();
const maxTop = Math.max(0, getViewLength() * ROW_HEIGHT - vh);
const rowTop = targetViewIndex * ROW_HEIGHT;
const targetTop = Math.max(0, Math.min(maxTop, rowTop - Math.floor((vh - ROW_HEIGHT) / 2)));
scrollProgrammatically(targetTop);
```

For example, if an `ERROR` log has original ID `#24,000` (`allLogs` index `23,999`) but sits at position `2,400` inside `filteredIndices` (`5,000` filtered errors, `spacerHeight = 160,000px`, `vh = 661px`, `maxTop = 159,339px`):

- `rowTop = 2400 * 32 = 76,800px`
- `centeredOffset = 76,800 - Math.floor((661 - 32) / 2) = 76,800 - 314 = 76,486px`
- Clamped between `0` and `159,339`, `scrollTop` jumps directly to `76,486px` with zero intermediate row rendering.

## Performance Verification

Measured in isolated headless Chrome (Windows desktop, temporary browser profile) on the final implementation:

- **120-second uninterrupted foreground stream (50,153 -> 53,154 logs):**
  - Logs streamed: `3,001` in `120.03 s` (`25.00 /s` average, `25 /s` displayed)
  - Rolling 60-second error rate: `10.0%`
  - Long tasks (`> 50ms`): `0`
  - JS heap progression (`0s / 30s / 60s / 90s / 120s`): `4.36 MB -> 4.38 MB -> 4.41 MB -> 4.33 MB -> 4.50 MB`
- **Dataset stress tests (production 50K and isolated 100K/200K test fixtures):**
  - `50,000` records: `15.9 ms` generation, `16.5 ms` `ERROR` filter, `36.0 ms` filtered search, `10.65 MB` heap
  - `100,000` records: `26.6 ms` generation, `25.2 ms` `ERROR` filter, `34.3 ms` filtered search, `13.20 MB` heap
  - `200,000` records: `72.5 ms` generation, `16.6 ms` `ERROR` filter, `33.0 ms` filtered search, `46.61 MB` heap
- **DOM row count & geometry:**
  - Maximum observed `.log-row` count (`MutationObserver`): `60` (at 50% zoom equivalent `3840 × 2160`); `26`–`38` at 100% desktop viewports
  - Row height across all tested viewports (`360×800` to `1920×2400`): `32.0 px` with `0 px` overlap/drift and `0 px` column misalignment
  - Browser console errors & uncaught exceptions: `0`

These figures reflect the tested desktop environment; actual timing and memory usage vary across devices and browsers.

## Keyboard Shortcuts

| Shortcut | Context | Action |
| --- | --- | --- |
| `Ctrl + F` / `Cmd + F` | Anywhere in app | Focus and select the search input |
| `Enter` | Search input | Jump to next match (wraps around) |
| `Shift + Enter` | Search input | Jump to previous match (wraps around) |
| `Escape` | Search input | Clear query first, or return focus to log viewport |
| `End` | Log viewport | Jump to latest log and resume auto-follow |
| `ArrowUp` / `PageUp` / `Home` | Log viewport | Suspend auto-follow and scroll upward |

## Limitations

- **Synthetic fallback data:** Because the official starter `generator.js` was unavailable, `generator.js` is an independent fallback emitting synthetic developer log records rather than real server telemetry.
- **In-memory log retention:** All incoming records remain appended in `allLogs` so historical inspection, counts, and search remain complete during a session; multi-hour continuous runs will steadily increase JS heap usage.
- **Browser behavior:** Background tabs throttle timers in standard browsers, and zoom verification used equivalent CSS viewport/device-scale-factor settings in headless Chrome rather than interactive UI zoom keys.

## Author

Mohammad Arshad  
Galgotias University

Note: `generator.js` is an independent temporary fallback implementation created because the organizer-provided starter file was not present in the workspace or challenge page.
