# D-Tunes-API 2 Migration Plan & Architecture Blueprint

> **Goal:** Upgrade D'Tunes to the feature-packed **D-Tunes-API 2** (`shnwazdev` / `anirudhanishal/jiosaavn` Hono + TypeScript + OpenAPI 3.1 architecture) while staying **100% backward compatible** with **D-Tunes-API original** (`v2` / `v1` mirrors), keeping **Vibe Mix**, **Daily Mixes**, **Autoplay**, and **Daily Trending** completely intact, adding a **dual-source Lyrics pipeline with LRCLIB fallback**, and introducing a calm, progressive **Mezzotint Glass UI upgrade**.

---

## 1. Core Architectural Principle: Zero-Breakage Superset (`v2ext`)

D-Tunes-API 2 is a **strict superset** of D-Tunes-API original (`sumitkolhe/jiosaavn-api` lineage):

- **Core contract is identical:** `/api/search/*`, `/api/songs/{id}`, `/api/songs/{id}/suggestions`, `/api/albums`, `/api/artists`, and `/api/playlists` return the same `{ success: true, data: ... }` envelope and `downloadUrl` array (`12kbps` to `320kbps`).
- **New `v2ext` (alias `api2`) adapter in `lib/saavnClient.js`:**
  - Inherits every core `v2` route so existing failover, staggered hedging (`1200ms`), circuit breaker (`2` failures / `60s` cooldown), schema validation, and `probeMirrors()` continue working identically.
  - Unlocks extended API 2 operations (`/charts`, `/moods`, `/genres`, `/radio/featured`, `/home`, `/songs/station`, `/artists/{id}/related`, `/lyrics/{id}/sync`, `/lyrics/{id}`).
  - **Automatic graceful degradation:** If only original `v2` / `v1` mirrors are configured, core playback, search, Vibe Mix, Daily Mixes, and Song Station (automatically falls back to `/songs/{id}/suggestions`) keep working with zero errors, and extended UI shelves stay cleanly hidden via `/api/catalog/capabilities`.

---

## 2. Keeping Vibe Mix, Daily Mixes, Autoplay & Trending 100% Intact

| Feature | Route | What Stays Intact | How API 2 Enhances It |
| --- | --- | --- | --- |
| **Daily Mixes ("Made For You")** | `POST /api/music/mixes` | Exact 5-mix contract, daily IST caching, taste profile, Groq/Mercury AI curation, algorithmic fallback | Faster edge-hosted song resolution via `v2ext` mirror; zero prompt or schema changes |
| **Vibe Mix & Time Capsule** | `POST /api/music/vibe-mix` | Exact 8–10 playable track curation, dislike/feedback exclusions, 5000ms AI budget, fallback to recommendations | Higher mirror reliability via `v2ext` + `v2` + `v1` mirror pool |
| **Autoplay & Similar** | `/api/music/autoplay`, `/api/music/similar` | Personalized queue continuation and deduplication | Adds one-tap **Song Station** (`/api/catalog/songs/:id/station`) powered by native `/songs/station` with `/songs/:id/suggestions` fallback |
| **Daily Trending** | `GET /api/catalog/trending` | Daily IST cache, Apple Music India + editorial playlist buckets, LLM ranking + artist diversity | Can optionally ingest API 2 `/charts` and `/trending/songs` as additional candidate signals in Phase 2 |

---

## 3. Dual-Source Lyrics Pipeline (API 2 + LRCLIB Fallback)

`lib/lyricsService.js` and `GET /api/music/lyrics` now support an optional `songId` (or `id`) parameter while keeping existing calls (`track`, `artist`, `album`, `duration`) 100% backward compatible:

- **When an API 2 (`v2ext`) mirror is configured and `songId` is provided:**
  - Step A: Query API 2 `/api/lyrics/{id}/sync` (and `/api/lyrics/{id}` if needed).
  - Step B: If API 2 returns valid time-synced lines (`parsedLines.length > 0`), return immediately (`provider: 'dtunes-api-2'`).
  - Step C: If API 2 misses, errors, or returns only plain lyrics, **automatically fall back to LRCLIB** (`https://lrclib.net/api`).
  - Step D: If LRCLIB finds synced lyrics, prefer LRCLIB's synced lyrics (`provider: 'lrclib'`); otherwise return whichever plain lyrics succeeded (API 2 plain or LRCLIB plain).
- **When only original API 1 mirrors are configured (or `songId` is absent):**
  - Runs the existing parallel LRCLIB candidate pipeline unchanged (zero extra latency, zero regressions).
- **Client safety net (`src/js/lyrics.js`):**
  - Passes `songId: track.id` to `/api/music/lyrics` and retains direct browser-side LRCLIB fallback if the backend misses.

---

## 4. Mezzotint Glass UI Upgrade (Progressive & Calm)

Designed strictly within D'Tunes's **Mezzotint Glass** visual language — zero visual clutter, zero compromise on bundle size, and progressive reveal so users are never overwhelmed:

- **Home — Explore Moods & Charts (`#section-api2-discover`)**
  - Sits cleanly below **Trending Right Now** and above **Recently Played**.
  - Auto-hidden by default; only appears when `/api/catalog/capabilities` confirms `supportsExtended: true` and live charts or moods return data.
  - Features a single row of translucent Mezzotint glass Mood/Genre quick-filter pills + a horizontal **Top Charts** card shelf that opens charts directly in D'Tunes without leaving the app.
- **Artist View — Related Artists (`#artist-related-section`)**
  - Sits below **Albums & Singles** inside `#view-artist`.
  - Renders circular Mezzotint glass artist cards from `/api/catalog/artists/:id/related` (auto-hidden when empty or on API 1 mirrors).
- **Track Context Menu — Start Song Station (`#cm-song-station`)**
  - Adds a crisp **Start Song Station** action inside the track context menu.
  - Calls `/api/catalog/songs/:id/station`, queues the station cleanly, and starts playback — works on both API 2 (native station) and API 1 (automatic fallback to song suggestions).
- **Strict Brand Masking**
  - Every UI label stays 100% **D'Tunes** (never exposing upstream provider names like JioSaavn or LRCLIB in user-facing copy).

---

## 5. Step-by-Step Rollout & Self-Hosting Checklist

- **Phase 1 — Self-host D-Tunes-API 2 (Zero downtime for production)**
  - Fork `anirudhanishal/jiosaavn` (or `shnwazdev/shnwazdev-jiosaavn-api`) under `Dcode9/D-Tunes-API-2`.
  - Deploy to Cloudflare Workers (`npm run deploy:cf` via `wrangler.jsonc`) or Vercel (`npx vercel --prod` via `vercel.json`).
  - Verify live health at `https://<your-api-2-domain>/health` and `https://<your-api-2-domain>/api/songs/0W6DtW_N`.
- **Phase 2 — Enable on D'Tunes Web via Environment Variable (Instant rollback)**
  - Merge `feat/dtunes-api-2` into `main`.
  - In Vercel (`D-Tunes`), set:
    `JIOSAAVN_API_ENDPOINTS=v2ext:https://<your-api-2-domain>/api,v2:https://jiosaavn-api-taupe-phi.vercel.app/api,v1:https://jiosaavn-api-privatecvc2.vercel.app`
  - Run `npm run verify:mirrors` or visit `/api/catalog/health?probe=1` to confirm latency, playable 320kbps streams, and `apiVersion: 2` at `/api/catalog/capabilities`.
  - Rollback is a 1-line Vercel env revert if anything unexpected happens.
- **Phase 3 — Roll out to D-Tunes-Android & D-Tunes-iOS**
  - Add `https://<your-api-2-domain>/api` as the first entry in `JioSaavnApiService.kt` (`API_ENDPOINTS`) on Android and the equivalent base URL list on iOS, keeping `jiosaavn-api-taupe-phi.vercel.app/api` as immediate fallback.
  - Point Android/iOS lyrics lookups to `https://tunes.d-verse.in/api/music/lyrics?track=...&artist=...&songId=...` (or mirror the API 2 -> LRCLIB fallback natively).
