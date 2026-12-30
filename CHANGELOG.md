# Changelog

All notable changes to D'Tunes are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [1.5.0] - 2026-12-07 (Beta 5 / 0.1.5)

### Highlights
- **80%+ Web Performance Overhaul**: Pre-compiled Tailwind CSS + minified JS bundle (`dist/app.min.css`, `dist/app.min.js`), pre-baked 9.1 KB Mezzotint grain tile, optimized SVG logos (-96%), Brotli/Gzip compression, immutable asset caching, ETag/304, edge API caching, and parallel API hydration.
- **CPU, GPU & Memory Optimization**: 30x faster client deduplication, 258x faster playhead saves, paused idle rAF loops, bounded `songStore` fixing memory growth, and 67% fewer Home song card image elements.
- **Unified Mezzotint Blur (MZB) Mobile**: Unified iOS and Android mobile UI under Mezzotint Blur floating chrome (replacing experimental bright iOS liquid glass) and fixed mobile header/nav viewport width.
- **Cleaner Made For You & Context Menus**: Moved Play & Queue into Made For You mix cover cards, moved Refresh inline with Made For You, removed redundant header buttons, and scoped "Don't recommend this" and "Report AI output" strictly to Daily Mix and Vibe Mix songs.
- **Wrapped 2026 & Sign-In Hardening**: Added D'Tunes Wrapped 2026 experience and hardened Sign in with Google headers, postMessage origins, and browser session reuse.

---

## [1.4.5] - 2026-11-06 (Beta 1.4.5)

### Highlights
- **Unified Cross-Platform Sync**: Synchronized Now Playing state, queue, and playback position with D'Tunes Android.
- **Shared Autoplay Web API**: Implemented `POST /api/music/autoplay` with session deduplication and negative feedback filtering.
- **Cloud Search History Mirroring**: Search queries seamlessly mirror between mobile and web via Supabase `dtunes_search_history`.

### Added
- `POST /api/music/autoplay` endpoint accepting `seedSongId`, `currentQueueIds`, `excludedSongIds`, `language`, and `limit`.
- `recordSearchHistory`, `listSearchHistory`, and `clearSearchHistoryRemote` in `src/js/dverseClient.js`.
- Comprehensive `docs/Beta_1.4.5.md` architecture guide.

### Changed
- Bumped application version to `1.4.5` in `package.json`.
- Polished home screen layout.

---

## [1.4.0] - 2026-10-15 (Beta 1.4)
- Added cross-platform playback state protocol.
- Enhanced home screen daily mixes persistence.
- Optimized image decoding and progressive unblur.

---

## [1.3.0] - 2026-10-01 (Beta 1.3)
- Initial Daily Mixes recommendation pipeline with once-per-day generation.
- JioSaavn audio stream pre-verification and cover art validation.
- Queue autoplay continuation logic.
