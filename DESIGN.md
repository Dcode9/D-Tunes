# Design System: D’Tunes — Mezzotint Glass

## 1. Visual Theme & Atmosphere

D’Tunes is a dark-room listening instrument built around **Mezzotint Glass**: deep obsidian atmospheric surfaces, floating pill-shaped frosted glass bars with subtle SVG `fractalNoise` film grain and translucent specular top edges, crisp monochrome solid-white active pills, bezel-less square 1:1 album cards, and kinetic editorial posters for **D’Tunes Wrapped 2026**.

- **Density:** Daily App Balanced (`5/10`) on desktop and mobile browsing shelves; focused studio density inside the queue, lyrics, and equalizer decks.
- **Hierarchy:** Monochrome contrast carries navigation and primary actions; album artwork supplies the ambient chromatic light behind the frosted glass.
- **Brand Discipline:** Every user-facing label, heading, title, and message strictly uses **D’Tunes** (or **D’Verse** for cross-app account sync). Underlying streaming providers are never exposed in UI copy or chrome.

---

## 2. Color Palette & Roles

All colors route through semantic `:root` custom properties (`--dt-*` in `src/css/styles.css`, mapped cleanly to site pages in `src/css/brand.css`, mobile liquid glass in `src/css/glass-ios.css`, and editorial slides in `src/css/wrapped.css`).

| Role | Token | Value | Functional Usage |
|---|---|---|---|
| **Obsidian Canvas** | `--dt-bg` | `#050507` | Primary app backdrop and page canvas (never raw `#000` outside darkroom masks) |
| **Deep Surface** | `--dt-surface` | `#0a0a0e` | Album cards, playlist tiles, elevated dark containers |
| **Elevated Surface** | `--dt-surface-elevated` | `#121216` | Modals, context menus, dropdown sheets, mobile drawers |
| **Mezzotint Glass** | `--dt-glass` | `rgba(14, 14, 18, 0.72)` | Floating header, player islands, translucent pills (`backdrop-filter: blur(24px) saturate(1.4)`) |
| **Deep Glass** | `--dt-glass-deep` | `rgba(12, 12, 16, 0.92)` | High-contrast overlays, profile menus, desktop floating docks |
| **Glass Hover** | `--dt-glass-hover` | `rgba(255, 255, 255, 0.12)` | Subtle hover step on ghost buttons and interactive pills |
| **Hairline Border** | `--dt-border` | `rgba(255, 255, 255, 0.10)` | Structural borders, frosted card rims, dividers |
| **Strong Border** | `--dt-border-strong` | `rgba(255, 255, 255, 0.18)` | Focused inputs, active controls, modal edges |
| **Border Hover** | `--dt-border-hover` | `rgba(255, 255, 255, 0.28)` | Pointer hover rim highlight on interactive cards |
| **Primary Ink** | `--dt-ink` | `#f5f5f7` | Primary headings, track titles, active icons (WCAG AAA >= 16:1 on canvas) |
| **Secondary Ink** | `--dt-ink-secondary` | `#c8cbd4` | Artist names, descriptions, secondary labels (>= 10:1 on canvas) |
| **Muted Ink** | `--dt-ink-muted` | `#9ca0a8` | Metadata, timestamps, inactive nav labels (>= 6.5:1 on canvas) |
| **Active Pill Fill** | `--dt-pill-active-bg` | `#f5f5f7` | Solid monochrome active tabs, primary CTAs, play button |
| **Active Pill Ink** | `--dt-pill-active-ink` | `#08080b` | High-contrast dark ink on solid monochrome active pills (>= 17:1) |
| **Focus Signal** | `--dt-focus` | `#7cc0ff` | Instant `:focus-visible` keyboard focus rings (>= 3:1 against all surfaces) |
| **Selection Wash** | `--dt-selection` | `rgba(124, 192, 255, 0.28)` | Text selection highlight |
| **Image Edge Outline** | `--dt-image-outline` | `rgba(255, 255, 255, 0.10)` | 1px inset hairline outline on 1:1 album art so dark covers separate cleanly |
| **Danger Ink / Surface** | `--dt-danger` / `--dt-danger-bg` | `#fca5a5` / `rgba(248, 113, 113, 0.14)` | Destructive hover states, inline errors, offline warnings |
| **Success Signal** | `--dt-success` | `#34d399` | Verified sync / matched track badges |

### Wrapped 2026 Editorial Poster Palettes (`src/css/wrapped.css`)
Wrapped slides retain their bold color-blocked poster themes (`intro` acid lime `#d4ff00`, `minutes` icy cyan `#38bdf8`, `rhythm` mint `#22f3a6`, `top-song` crimson `#ff4d6d`, `top-songs` amber `#ffb800`, `top-artists` ember `#ff6b2b`, `persona` electric cyan `#00e5ff`) over deep tinted darkroom gradients and real SVG Mezzotint grain. All violet/purple ribbon overlays are removed in favor of the active slide's `--accent` token.

---

## 3. Typography Rules

- **Display / Headings:** `'Space Grotesk'`, `'Plus Jakarta Sans'`, `ui-sans-serif, system-ui, sans-serif` — tight tracking (`-0.02em`), unitless line-height (`1.15–1.25`), `text-wrap: balance` on all headings (`h1`, `h2`, `h3`, `.font-display`).
- **Interface & Body Copy:** `'Plus Jakarta Sans'`, `'Inter'`, `ui-sans-serif, system-ui, sans-serif` — unitless line-height `1.5`, `text-wrap: pretty` on paragraphs, root font smoothing (`-webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale`) declared once on `body`.
- **Tabular Figures:** `font-variant-numeric: tabular-nums` enforced on all changing or aligned numerals — playback timers (`#curr-time`, `#tot-time`, `#fs-curr-time`, `#fs-tot-time`), sleep timer countdowns, equalizer dB readouts (`.eq-value`), queue counts, and Wrapped 2026 display metrics (`.colossal-num`, `.intro-metric .num`, `.big-inline-stats .n`, `.mono-counter`).
- **Mobile Input Floor:** Every text input, search box, and textarea renders at `>= 16px` on mobile touch viewports to prevent iOS Safari auto-zoom.
- **Label Discipline:** Routine UI labels, section badges, and filter pills use clean sentence case rather than heavily tracked micro-capitals.

---

## 4. Component Stylings

- **Floating Glass Bars & Pills:** Pill-shaped (`9999px`) on desktop headers, search shells, and now-playing islands; generously rounded (`24px`) on mobile floating docks. Specular top highlight (`inset 0 1px 0 rgba(255, 255, 255, 0.16)`) with translucent hairline rim (`1px solid var(--dt-border)`).
- **Monochrome Active Pills:** Active navigation filters (`.library-filter-tab.is-active`, `.search-filter-pill.is-active`, `.eq-preset-chip.active`, `.fs-tab-btn.is-active`, `.segmented-tabs::before`) flip to solid `--dt-pill-active-bg` with `--dt-pill-active-ink` text.
- **Bezel-Less Square 1:1 Album Cards:** Square `aspect-ratio: 1 / 1` cover frames with `outline: 1px solid var(--dt-image-outline); outline-offset: -1px` (never a tinted border that shifts layout), subtle bottom scrim for legibility, and concentric inner/outer corner radii.
- **Tactile Buttons & Icon Controls:**
  - Press state: `:not(:disabled):active { transform: scale(0.96); }` over `120ms–150ms` ease-out.
  - Hover effects gated inside `@media (hover: hover)` so touch taps never latch into sticky hover states.
  - Play button triangles optically aligned (`translateX(1px)`).
  - Disabled controls communicate unavailability via three channels together: `opacity: 0.45`, `cursor: not-allowed`, and native `disabled` attribute.
- **Modals, Drawers & Context Menus:** Scrollable overlays set `overscroll-behavior: contain` so scroll momentum never leaks into the underlying library shelf.

---

## 5. Layout & Responsive Principles

- **Horizontal Containment:** `overflow-x: clip` on both `html` and `body` across all pages (`index.html`, `auth.html`, `wrapped/index.html`, and site pages) — never `overflow-x: hidden`, which breaks `position: sticky`.
- **Dynamic Viewport Heights:** Full-height mobile overlays and sheets use `100dvh` (with `100vh` fallback) so iOS/Android address bars never clip bottom controls.
- **Safe-Area Insets:** Viewport meta tags include `viewport-fit=cover` and **never** restrict zoom (`maximum-scale=1.0` and `user-scalable=no` are strictly removed for WCAG 1.4.4 compliance).
- **Grid Resilience:** Image-bearing CSS Grid tracks use `minmax(0, 1fr)` and flex children containing truncating track titles set `min-width: 0`.
- **Touch Targets:** Interactive buttons, icon controls, and nav items maintain a minimum `44×44px` hit area on touch viewports (`pointer: coarse`), expanding hit regions cleanly without overlapping adjacent controls.

---

## 6. Motion & Interaction Philosophy

- **Composited Properties Only:** Animate exclusively `transform`, `opacity`, `background-color`, `border-color`, and `color`. Never use `transition: all` and never animate layout-thrashing properties (`width`, `height`, `top`, `left`, `bottom`, `margin`, `padding`).
- **Timing Tokens:**
  - `--dt-dur-micro: 120ms` (press feedback, icon color swaps)
  - `--dt-dur-short: 220ms` (hover states, dropdowns, tooltips, filter pills)
  - `--dt-dur-long: 380ms` (modals, player sheets, drawers)
  - `--dt-ease-out: cubic-bezier(0.2, 0, 0, 1)` (exponential deceleration, zero bounce overshoot on routine UI state)
- **Equalizer Motion:** Playing indicator bars (`.playing-eq-bar`) animate `transform: scaleY(...)` from `transform-origin: bottom` rather than `height`, eliminating per-frame layout recalculation.
- **Instant Focus Rings:** `:focus-visible` outlines appear in `0ms` with no fade-in lag.
- **Reduced Motion:** Comprehensive `@media (prefers-reduced-motion: reduce)` fallbacks across `styles.css`, `glass-ios.css`, `brand.css`, `wrapped.css`, and `auth.html` collapse spatial movement, ambient loops, and marquee motion to calm static or near-instant opacity transitions.

---

## 7. Accessibility & Microcopy Standards

- **Keyboard & Screen Readers:** Every icon-only button carries a descriptive `aria-label`. Decorative `<svg>` elements and `<canvas>` visualizers carry `aria-hidden="true"`. Status banners and toasts use `role="status" aria-live="polite"`.
- **Calm, Actionable Copy:** Empty, loading, and error states state what happened and provide a direct next step—no "Oops!", no exclamation marks in error strings, no AI marketing buzzwords.

---

## 8. Explicit Anti-Patterns (Banned)

- **No emojis as UI icons** (e.g., `⚡`, `📥`, `⏳`, `🪟`, `🌟`, `🤖`, `🎵`, `✨`, `🐛`) — use crisp stroke-matched inline SVGs with `currentColor`.
- **No purple-to-blue or violet neon gradients** (`from-cyan-500 to-indigo-600`, `#8b5cf6`, `bg-indigo-500/*`) on dark surfaces.
- **No `transition: all`** or layout-thrashing keyframe animations (`height`/`width`/`top`/`left`).
- **No `maximum-scale=1.0` or `user-scalable=no`** in `<meta name="viewport">`.
- **No `outline: none`** without a verified `:focus-visible` replacement of >= 3:1 contrast.
- **No exposure of third-party audio sources** anywhere in user-facing text.
