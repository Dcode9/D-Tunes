# D'Tunes: one taste profile behind every recommendation surface

Brief for a coding agent working in `Dcode9/D-Tunes`. Written 30 December 2026 against the repo as it stands: `main`, plus the Cue work on `feat/cue-and-groq-recs`. Read the code before you touch it. Everything below that I say exists, exists; everything I say is missing, is missing.

## What I actually want

One taste profile per listener. Not five.

Today Daily Mixes, Your Mix, Autoplay, Vibe Mix and Cue each get their taste from somewhere different, and two of them never ask the server at all. That is the bug. The MOST important part of this work is that every surface reads the same profile and writes back to the same profile. If I dislike a song in the player, Autoplay must not hand it back ten minutes later and Cue must not mix into it either. If I play something to the end five times, all five surfaces should know that by the next request.

Do not add a new recommendation service. Do not add a paid API. Do not invent a table or an endpoint and hope it lines up. Fix the one we have.

## What exists today, and where the taste is split

| File | What it does |
| --- | --- |
| `lib/recommendationEngine.js` | The ranking engine. `DEFAULT_WEIGHTS`, `calculateEventScore`, `rebuildTasteProfile`, `scoreCandidate`, `diversify`, `getRecommendations`, `PLAYLIST_TYPES`. |
| `lib/jsonStore.js` | Event and score storage. `recordEvent`, `updateScore`, `rebuildUserTasteProfile`, `getTasteProfile`, `getRecentEvents`, `getUserSongScores`, and the Supabase read path `fetchRemoteTasteEvents` / `getRecommendationTasteData`. |
| `lib/recommendationRoutes.js` | Route logic: `buildRecommendations`, `buildMixes`, `buildVibeMix`, `buildAutoplay`, `recordFeedback`, `getMixFeedbackExclusions`, `recommendationDeps`, `MIX_KEYS`, `MIX_META`. |
| `lib/legacyDailyMixes.js` | The AI-prompt Daily Mix path. `buildPrompt`, `tasteFromStore`, `tasteFromStoreData`, `hasTasteSignals`, `FALLBACK_PLAYLISTS`. |
| `lib/legacyAutoplay.js` | The AI-prompt Autoplay path. `buildPrompt`, `promptExclusions`, `hydrateSongs`, `generateLegacyAutoplay`. |
| `lib/apiSecurity.js` | Request validation: `validateAutoplayBody`, `validateRecommendationsBody`, `validateMixesBody`, `validateVibeMixBody`, `sanitizeTaste`. |
| `lib/recommendationHelpers.js` | `applyExclusions`, `withDualAliases`, `normalizeSongKey`. |
| `server.js` | The routes themselves: `POST /api/music/event`, `POST /api/music/recalculate-profile`, `POST` and `GET /api/music/recommendations`, `POST /api/music/mixes`, `POST /api/music/vibe-mix`, `POST /api/music/feedback`, `GET /api/music/similar`, `GET /api/music/artist-radio`. |
| `src/js/ai.js` | The web client. `generateCustomPlaylists`, `generateVibeMix`, `fetchServerMixes`, `fetchServerAutoplay`. |
| `src/js/ui.js` | `submitVibeMix`, the Vibe Mix modal. |
| Android `app/src/main/java/com/theveloper/pixelplay/data/repository/RecommendationRepository.kt` | `getNegativeScoringTitles`, `scoringPrefs`, `generateQueueAutoplay`, `fetchWebAutoplay`, `fetchWebMixes`, `fetchWebYourMix`, `generateVibeMix`. |
| Android `.../presentation/viewmodel/RecommendationViewModel.kt` | The screen state that calls the above. |
| Cue branch `lib/cueService.js` | `CUE_SYSTEM_PROMPT`, `buildDailyMixSnapshot`, `buildAutoplaySnapshot`, `startCueSession`, `wakeCueSession`. |
| Cue branch `src/js/cue.js` | `dtunes_unified_song_stats_v1` local store, `recordUnifiedPlay`, `recordNewRecommendation`, `getUnifiedSongDatapoints`, `getRecentAutoplayContext`, `checkAutoplayPrefetch`, `stageStemBridge`, `executeBridgeHandoff`. |
| Cue branch `src/js/dverseClient.js` | `upsertSongStat` and `listSongStats` against `dtunes_song_stats`. |
| Cue branch `db/migrations/014_cue_and_rec_tracking.sql` | `dtunes_song_stats`: library, liked, play_count, total_play_seconds, avg_completion_pct, skip_count, last_played_at, times_recommended_new, times_played_from_rec. |

That is five stores for one thing:

1. `user_taste_profiles` in the local JSON store, written by `rebuildUserTasteProfile`. On Vercel that file is `/tmp`, so it is a cache that disappears.
2. Supabase `dtunes_history`, `dtunes_likes`, `dtunes_library`. Read by `fetchRemoteTasteEvents`, and the profile is re-derived from them on every request by `buildProfileFromEvents`. Nothing persisted.
3. Supabase `dtunes_song_stats` (Cue branch). Written by the web client only, read by Cue only. The engine and Daily Mixes never see it.
4. The browser's `state` object and Android's `scoringPrefs` (`imp_`, `play_`, `title_`, `disliked_`, `liked_` keys). Never sent as events, only as `negativeTitles` strings and a `taste` blob that the server may or may not receive.
5. `dtunes_mix_feedback` (migration `007_mix_feedback.sql`). The Android app writes it directly. The route layer looks for `getMixFeedback` / `persistMixFeedback` on the store, `lib/jsonStore.js` exports neither, so `getMixFeedbackExclusions` returns empty and mix feedback has never influenced server-side curation. The web keeps its own copy in `localStorage` under `dtunes_mix_feedback_v1`.

Two more things you will find and should not paper over:

- `POST /api/music/vibe-mix` exists, is validated and is tested, but neither client calls it. The web builds its own Vibe Mix prompt in `src/js/ai.js` `generateVibeMix` from `state`, and Android builds its own in `RecommendationRepository.generateVibeMix`. Both bypass the server profile.
- `tasteFromStoreData` in `lib/legacyDailyMixes.js` always returns `playlists: []` and `disliked: []`, so sections 1 and 7 of that prompt are permanently "No custom playlists yet" and "None".

## 1. The profile

One row per user, derived, never hand-edited by a surface.

Shape, reusing what the engine already understands:

- `user_id`
- `artist_scores_json`, `language_scores_json`, `album_scores_json`, `decade_scores_json`, `mood_scores_json` (same keys `rebuildTasteProfile` writes today)
- `song_scores_json`: per song `score`, `play_count`, `complete_count`, `skip_count`, `like_count`, `repeat_count`, `last_played_at`, plus `avg_completion_pct` and the discovery counters from `dtunes_song_stats` (`times_recommended_new`, `times_played_from_rec`)
- `hard_negatives_json`: song ids, artist names and title keys the listener blocked
- `surface_feedback_json`: mix-level ratings and their reasons
- `version`, `last_computed_at`, `last_event_id`

Storage: there is no remote profile table today. Build `dtunes_taste_profiles` with a `user_id uuid primary key`, the maps as `jsonb`, and row level security matching `dtunes_song_stats` (`auth.uid() = user_id`). That means one migration, reviewed before it runs, and it does not get applied as part of the code change. Until it exists, `getRecommendationTasteData` keeps deriving on read, but every surface must go through that one function, not through its own path.

The single read entry point: `getTasteProfile(userId)` in `lib/jsonStore.js`, returning one normalised object (not raw rows, not a partial map). Every surface calls it. No surface reads `dtunes_history`, `dtunes_likes`, `dtunes_library`, `dtunes_song_stats` or the client `state` for taste directly. Delete the other paths, do not leave them behind a flag.

## 2. What feeds it

Real signals only, all of them already flowing or trivially connectable:

- The nine event types in `ALLOWED_EVENT_TYPES` on `POST /api/music/event`: `play_start`, `play_complete`, `skip`, `like`, `unlike`, `search_play`, `playlist_add`, `repeat`, `queue_add`. Scores come from `DEFAULT_WEIGHTS.eventScores` (like 8, playlist_add 7, repeat 6, play_complete 5, search_play 4, queue_add 3, play_start 1, unlike -8) plus the completion bands (5 at 0.9, 3 at 0.7, 1 at 0.5, -5 under 0.2) and the skip penalties. Keep those numbers. Do not retune them in this change.
- Completion ratio. `normalizeProgress` already prefers `progress_ratio` and falls back to played over duration. Make sure every surface sends both durations on `play_complete`, including Cue, which today only writes `avgCompletionPct` into its own store.
- Discovery conversion. `dtunes_song_stats.times_recommended_new` and `times_played_from_rec` are the only place we record "we showed it, they played it". Feed them into the profile instead of leaving them Cue-only.
- Mix feedback from `dtunes_mix_feedback`. Wire the store read and write in `lib/jsonStore.js` so `getMixFeedbackExclusions` actually gets rows. It is a weak signal: it may remove a mix theme, it may never delete a song.
- Two event types that have to be built: `recommendation_impression` (surface, shelf, song, position) and `recommendation_play` (the same song played within the shelf's session). Add them to `ALLOWED_EVENT_TYPES` and the `user_events` check constraint. Without them every surface's impressions are incomparable and Cue's conversion numbers stay trapped in the client.
- A real song-level dislike. Android writes `disliked_<id>` into `scoringPrefs` and ships it as a title string in `negativeTitles`. That is not a taste signal, that is a text filter. Add `dislike` and `undislike` events, and write the hard negative into the profile.

Bug to fix while you are in there: `normalizeMap` filters to `v > 0`, so a negative artist or language weight is thrown away and dislikes never suppress anything in ranking. Negative weights must survive normalisation.

## 3. How it decays

There is no decay anywhere today. The only recency is `recentHours: 24` with `recentPenalty: 1.5`, and `freshness` by release year. A song skipped in March still carries full weight in December.

- Dimension weights (artist, language, album, decade, mood): exponential half-life of 45 days, applied per event when the profile is built, `weight * 0.5 ** (ageDays / 45)`.
- Per-song affinity: half-life of 90 days.
- Hard negatives: no decay. A dislike holds until it is undone.
- Impressions: 14 days, then they stop counting as evidence of interest.
- Rebuild: incremental on write for the touched song, full recompute when `last_event_id` is more than 200 events behind, and once nightly. Store `last_computed_at` and never recompute inside a request that is already near its deadline (`lib/requestDeadline.js`).

## 4. How each surface reads it

All five read the same object, each takes a slice:

- Daily Mixes (`POST /api/music/mixes`, default path through `generateLegacyDailyMixes`): breadth. Top artists, top languages, liked, library, playlists, dislikes, completion stats. Six mixes, five songs each, artist variety across mixes. Fill the `playlists` and `disliked` sections from the profile so the prompt stops saying "None".
- Your Mix (`POST /api/music/mixes?type=your-mix`): the engine. `getRecommendations` with `PLAYLIST_TYPES.FOR_YOU`, reading `artist_scores_json`, `language_scores_json`, `album_scores_json` and `userSongScores`.
- Autoplay (`POST` and `GET /api/music/autoplay`): seed plus the last 24 hours plus the current session plus top artists. `buildAutoplay` keeps its AI stage, then `PLAYLIST_TYPES.SIMILAR`, then backfill. The profile supplies the exclusions and the taste line; `legacyAutoplay.buildPrompt` keeps its six-entry session history cap.
- Vibe Mix (`POST /api/music/vibe-mix`): the free-form prompt is the request, the profile is the seasoning. `infuseTaste` (default true) decides whether the profile slice is in the prompt. The prompt itself is not a taste signal and must not be written into the profile.
- Cue (`POST /api/cue/session`, `POST /api/cue/wake`): `buildDailyMixSnapshot` for bread-and-butter plus discovery feedback, `buildAutoplaySnapshot` for the 24 hour window, `MIN_HISTORY_SECONDS` stays 7. The `tasteBalance` slider (0 to 100, default 55 in `startCueSession`) is a ratio of favourites to discovery for that session only. 0 means play what they already love, 100 means push new material. It is a session dial, not a taste write.
- Time Capsule: read only. It uses older history (the 10 to 40 slice in `buildVibeMix`) and never writes back.

## 5. What each surface may write back

Only events, never a profile edit:

| Surface | May write |
| --- | --- |
| Player (web and Android) | all nine existing event types, plus `dislike` / `undislike` |
| Daily Mixes, Your Mix, Discover Weekly, Chill Vibes, Mood | `recommendation_impression` on render, `recommendation_play` when played from that shelf |
| Autoplay | `recommendation_impression` when tracks are injected, normal play events after that |
| Vibe Mix | `recommendation_impression` on render, normal play events. Not the prompt text. |
| Cue | `recommendation_impression` on each track it queues, normal play events with `play_duration_seconds` and `song_duration_seconds`, and the discovery counters folded into the profile. Not the `tasteBalance` value. |
| Mix feedback (`/api/music/feedback`) | `dtunes_mix_feedback` only |

Client local state (`state` in `src/js/ai.js`, `scoringPrefs` in `RecommendationRepository.kt`, `dtunes_unified_song_stats_v1` in `src/js/cue.js`) is an offline cache. It may hold the queue for replay, it may never be the truth. On reconnect it flushes its events and then takes the server's profile.

## 6. How conflicts resolve

In this order, highest first:

1. An explicit action by the listener: like, unlike, dislike, undislike.
2. Behaviour: completion and skips, weighted as above.
3. Mix-level feedback.
4. Inferred signals: vibe keywords, time of day, serendipity jitter.

Inside one class, newest wins. Across classes, the higher class wins even when the lower one is newer: a mix-level dislike never removes a song the listener explicitly liked, and one dislike never overrides five complete plays of a different song by the same artist.

Hard negatives are absolute and apply everywhere, including Autoplay backfill and Cue. `applyExclusions` already does this for ids, keys and titles; route the profile's `hard_negatives_json` into it instead of trusting whatever `negativeTitles` the client sent.

Language: a soft weight, never a filter. An explicit `language` on a request wins for that request only. Cue stays language-agnostic by design (`buildDailyMixSnapshot` says `agnostic_no_single_language_bias`); do not "fix" that.

## 7. Order of work

1. One read entry point and one shape (`getTasteProfile`), with every surface switched onto it. No behaviour change yet.
2. Hard negatives end to end, including the negative-weight fix in `normalizeMap`.
3. Decay, with the numbers above.
4. `recommendation_impression` and `recommendation_play`, plus `dislike` / `undislike`, through `POST /api/music/event`.
5. `dtunes_song_stats` folded into the profile, so Cue's completion and conversion numbers are shared.
6. Mix feedback wired in `lib/jsonStore.js`.
7. Both clients moved onto `POST /api/music/vibe-mix`, so Vibe Mix stops building its own prompt.
8. `dtunes_taste_profiles` migration, written and reviewed, applied separately.

## 8. Do not

- No Pollinations, no paid service, no new vendor.
- No change to the public response shapes: `mixes`, `songs`, `title`, `description`, `styleIndex`, `key`, `source`, `degraded` stay exactly as they are.
- No AI jargon, model names or "powered by" copy in the UI. The listener sees a music player.
- No migration applied as part of the code change, and no writes to Supabase from a client for anything the server already owns.
- No new table beyond `dtunes_taste_profiles`. If you think you need another one, you probably need a column.
- Do not break `tests/vibeMix.test.js`, `tests/webAutoplay.test.js`, `tests/mixFeedback.test.js`, `tests/cue-and-groq.test.js` or the request-deadline tests. Run the suite.

## 9. Done means

- One function returns the profile, and nothing else derives taste.
- A dislike on the web removes that song from Autoplay, Vibe Mix, Daily Mixes and Cue on the next request, in the same session.
- Cue's completion numbers change what Daily Mixes pick the next day.
- A skipped song loses weight over weeks without anyone touching it.
- Every surface writes impressions, and I can query one table to see what we showed and what got played.
- Same profile for the same user across web and Android.
