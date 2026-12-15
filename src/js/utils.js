// ============================================
        // UTILS & JS MARQUEE ENGINE
        // ============================================
        let _decodeEl = null;
        const _ALT_TRACK_REGEX = /remix|acoustic|lofi|lo-fi|live|slowed|sped up|orchestral|piano|instrumental|karaoke|club mix/i;
        const _NON_ALNUM_SPACE_RE = /[^\p{L}\p{N}\s]/gu;
        const _MULTI_SPACE_RE = /\s+/g;
        const _ESCAPE_REGEX_RE = /[.*+?^${}()|[\]\\]/g;
        const _PACKAGING_BRACKET_RE = /\s*[\(\[\{]\s*(?:from\s+["']?[^()\[\]]+["']?|original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack\s+version|ost\s+version|ost|(?:official\s+)?(?:music\s+)?video|(?:official\s+)?(?:music\s+)?audio|video\s+song|audio\s+song|full\s+song|lyric\s+video|lyrics|official|clean|explicit|deluxe(?:\s+edition)?|bonus\s+track|single\s+version|album\s+version|remaster(?:ed)?(?:\s+\d+)?)\s*[\)\]\}]/gi;
        const _PACKAGING_DASH_RE = /\s*-\s*(?:from\s+["']?[^-\n]+["']?|soundtrack(?:\s+version)?|single\s+version|album\s+version|(?:official\s+)?(?:music\s+)?(?:audio|video)|remaster(?:ed)?(?:\s+\d+)?).*$/i;
        const _FEAT_RE = /\s*[\(\[\{]?(?:feat\.?|ft\.?|featuring|with)\s+[^()\[\]]+[\)\]\}]?/gi;
        const _TITLE_ROOT_SPLIT_RE = /[\(\[\{\-]/;
        const _ARTIST_SPLIT_RE = /[,&/|]/;
        const _ALBUM_REGEX_CACHE_MAX = 256;
        const _albumRegexCache = new Map();

        function _getAlbumRegexPair(albClean) {
            let pair = _albumRegexCache.get(albClean);
            if (pair) return pair;
            const escaped = albClean.replace(_ESCAPE_REGEX_RE, '\\$&');
            pair = [
                new RegExp(`[\\(\\[\\{]\\s*(?:from\\s+)?["']?${escaped}["']?\\s*[\\)\\]\\}]`, 'gi'),
                new RegExp(`\\s*-\\s*(?:from\\s+)?["']?${escaped}["']?.*$`, 'gi')
            ];
            if (_albumRegexCache.size >= _ALBUM_REGEX_CACHE_MAX) {
                const oldestKey = _albumRegexCache.keys().next().value;
                _albumRegexCache.delete(oldestKey);
            }
            _albumRegexCache.set(albClean, pair);
            return pair;
        }

        const utils = {
            decodeHtml: (html) => {
                if (typeof html !== 'string' || !html.includes('&')) return html || '';
                if (!_decodeEl) _decodeEl = document.createElement('textarea');
                _decodeEl.innerHTML = html;
                return _decodeEl.value;
            },
            escapeHtml: (text) => text ? text.toString().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;") : '',
            escapeJs: (text) => text ? text.toString().replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "\\n").replace(/\r/g, "\\r") : '',
            getSizedArtUrl: (url, size = 150) => {
                if (!url || typeof url !== 'string') return url || '';
                if ((url.includes('saavncdn.com') || url.includes('jiosaavn')) && url.includes('500x500')) {
                    return url.replace('500x500', `${size}x${size}`);
                }
                return url;
            },
            getThumbArtUrl: (url) => utils.getSizedArtUrl(url, 150),
            getRelativeDateLabel: (dateStr) => {
                if (!dateStr) return 'Earlier';
                try {
                    const date = new Date(dateStr);
                    const today = new Date();
                    const yesterday = new Date();
                    yesterday.setDate(yesterday.getDate() - 1);
                    
                    if (date.toDateString() === today.toDateString()) {
                        return 'Today';
                    } else if (date.toDateString() === yesterday.toDateString()) {
                        return 'Yesterday';
                    } else {
                        return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
                    }
                } catch (e) {
                    return 'Earlier';
                }
            },
            formatTime: (secs) => {
                if (isNaN(secs) || secs < 0) return '0:00';
                const m = Math.floor(secs / 60);
                const s = Math.floor(secs % 60);
                return `${m}:${s.toString().padStart(2, '0')}`;
            },
            cleanTitle: (rawTitle = '', album = '') => {
                let t = utils.decodeHtml(rawTitle || '').toLowerCase();
                const hasBracket = t.includes('(') || t.includes('[') || t.includes('{');
                const hasDash = t.includes('-');
                if (hasBracket || hasDash) {
                    if (album) {
                        const albClean = utils.decodeHtml(album).toLowerCase().replace(_NON_ALNUM_SPACE_RE, ' ').trim();
                        if (albClean.length > 2 && t.includes(albClean)) {
                            const [bracketRe, dashRe] = _getAlbumRegexPair(albClean);
                            if (hasBracket) t = t.replace(bracketRe, ' ');
                            if (hasDash) t = t.replace(dashRe, ' ');
                        }
                    }
                    if (hasBracket) t = t.replace(_PACKAGING_BRACKET_RE, ' ');
                    if (hasDash) t = t.replace(_PACKAGING_DASH_RE, ' ');
                }
                t = t.replace(_FEAT_RE, ' ');
                return t.replace(_NON_ALNUM_SPACE_RE, ' ').replace(_MULTI_SPACE_RE, ' ').trim();
            },
            getTitleRoot: (rawTitle = '') => {
                let t = utils.decodeHtml(rawTitle || '').toLowerCase();
                const idx = t.search(_TITLE_ROOT_SPLIT_RE);
                if (idx > 0) t = t.slice(0, idx);
                return t.replace(_NON_ALNUM_SPACE_RE, ' ').replace(_MULTI_SPACE_RE, ' ').trim();
            },
            getArtistTokens: (rawArtist = '') => {
                let a = utils.decodeHtml(rawArtist || '').toLowerCase();
                return a.split(_ARTIST_SPLIT_RE)
                    .map((p) => p.replace(_NON_ALNUM_SPACE_RE, ' ').replace(_MULTI_SPACE_RE, ' ').trim())
                    .filter((p) => p.length > 1);
            },
            areDuplicateTracks: (songA, songB) => {
                if (!songA || !songB) return false;
                const idA = String(songA.id || songA.saavn_id || '');
                const idB = String(songB.id || songB.saavn_id || '');
                if (idA && idB && idA === idB) return true;

                const rawTitleA = songA.name || songA.title || '';
                const rawTitleB = songB.name || songB.title || '';
                if (!rawTitleA || !rawTitleB) return false;

                const isAltA = _ALT_TRACK_REGEX.test(rawTitleA);
                const isAltB = _ALT_TRACK_REGEX.test(rawTitleB);
                if (isAltA !== isAltB) return false;

                const durA = Number(songA.duration || songA.duration_seconds || 0);
                const durB = Number(songB.duration || songB.duration_seconds || 0);
                const durationMatches = durA === 0 || durB === 0 || Math.abs(durA - durB) <= 8;

                const titleA = utils.cleanTitle(rawTitleA, songA.album);
                const titleB = utils.cleanTitle(rawTitleB, songB.album);
                const rootA = utils.getTitleRoot(rawTitleA);
                const rootB = utils.getTitleRoot(rawTitleB);

                const isExactTitle = titleA && titleB && titleA === titleB;
                const isRootMatch = durationMatches && rootA && rootB && rootA.length >= 3 && rootB.length >= 3 && (rootA === rootB || titleA.startsWith(rootB) || titleB.startsWith(rootA));

                if (!isExactTitle && !isRootMatch) return false;

                const artistsA = utils.getArtistTokens(songA.artist || songA.primary_artists || songA.primaryArtists || '');
                const artistsB = utils.getArtistTokens(songB.artist || songB.primary_artists || songB.primaryArtists || '');

                if (!artistsA.length || !artistsB.length) return durationMatches;

                const sharedArtist = artistsA.some((a) => artistsB.some((b) => a === b || a.includes(b) || b.includes(a)));
                return sharedArtist && durationMatches;
            },
            deduplicateSongs: (songs = []) => {
                if (!Array.isArray(songs) || songs.length === 0) return [];
                const result = [];
                const idToIndex = new Map();
                const rootBuckets = new Map();
                const cleanBuckets = new Map();
                const entries = [];

                const matchesPrecomputed = (entryA, entryB) => {
                    if (entryA.isAlt !== entryB.isAlt) return false;
                    const durationMatches = entryA.dur === 0 || entryB.dur === 0 || Math.abs(entryA.dur - entryB.dur) <= 8;
                    const isExactTitle = entryA.clean && entryB.clean && entryA.clean === entryB.clean;
                    const isRootMatch = durationMatches && entryA.root && entryB.root && entryA.root.length >= 3 && entryB.root.length >= 3 &&
                        (entryA.root === entryB.root || entryA.clean.startsWith(entryB.root) || entryB.clean.startsWith(entryA.root));
                    if (!isExactTitle && !isRootMatch) return false;
                    if (!entryA.artists.length || !entryB.artists.length) return durationMatches;
                    const sharedArtist = entryA.artists.some((a) => entryB.artists.some((b) => a === b || a.includes(b) || b.includes(a)));
                    return sharedArtist && durationMatches;
                };

                for (let i = 0; i < songs.length; i++) {
                    const song = songs[i];
                    if (!song) continue;

                    const id = String(song.id || song.saavn_id || '');
                    let existingIndex = -1;

                    if (id && idToIndex.has(id)) {
                        existingIndex = idToIndex.get(id);
                    }

                    const rawTitle = song.name || song.title || '';
                    let meta = null;

                    if (existingIndex === -1 && rawTitle) {
                        const clean = utils.cleanTitle(rawTitle, song.album);
                        const root = utils.getTitleRoot(rawTitle);
                        meta = {
                            id,
                            isAlt: _ALT_TRACK_REGEX.test(rawTitle),
                            dur: Number(song.duration || song.duration_seconds || 0),
                            clean,
                            root,
                            artists: utils.getArtistTokens(song.artist || song.primary_artists || song.primaryArtists || '')
                        };

                        const rootCandidates = root ? rootBuckets.get(root) : null;
                        if (rootCandidates) {
                            for (let j = 0; j < rootCandidates.length; j++) {
                                const idx = rootCandidates[j];
                                if (matchesPrecomputed(entries[idx], meta)) {
                                    existingIndex = idx;
                                    break;
                                }
                            }
                        }

                        if (existingIndex === -1 && clean && clean !== root) {
                            const cleanCandidates = cleanBuckets.get(clean);
                            if (cleanCandidates) {
                                for (let j = 0; j < cleanCandidates.length; j++) {
                                    const idx = cleanCandidates[j];
                                    if (matchesPrecomputed(entries[idx], meta)) {
                                        existingIndex = idx;
                                        break;
                                    }
                                }
                            }
                        }
                    }

                    if (existingIndex === -1) {
                        const newIdx = result.length;
                        result.push(song);
                        if (!meta && rawTitle) {
                            meta = {
                                id,
                                isAlt: _ALT_TRACK_REGEX.test(rawTitle),
                                dur: Number(song.duration || song.duration_seconds || 0),
                                clean: utils.cleanTitle(rawTitle, song.album),
                                root: utils.getTitleRoot(rawTitle),
                                artists: utils.getArtistTokens(song.artist || song.primary_artists || song.primaryArtists || '')
                            };
                        }
                        entries.push(meta || { id, isAlt: false, dur: 0, clean: '', root: '', artists: [] });
                        if (id) idToIndex.set(id, newIdx);
                        if (meta) {
                            if (meta.root) {
                                let bucket = rootBuckets.get(meta.root);
                                if (!bucket) { bucket = []; rootBuckets.set(meta.root, bucket); }
                                bucket.push(newIdx);
                            }
                            if (meta.clean) {
                                let bucket = cleanBuckets.get(meta.clean);
                                if (!bucket) { bucket = []; cleanBuckets.set(meta.clean, bucket); }
                                bucket.push(newIdx);
                            }
                        }
                    } else {
                        const existing = result[existingIndex];
                        if (!existing.url && song.url) {
                            result[existingIndex] = { ...existing, ...song };
                        }
                    }
                }
                return result;
            }
        };

        const getSizedArtUrl = utils.getSizedArtUrl;
        const GITHUB_DETUNED_SVG = 'https://raw.githubusercontent.com/Datamaverik/D-Tunes/main/assets/DTunes2.svg';
        const FALLBACK_ART_CANDIDATES = [
            'DTunes.svg',
            '/DTunes.svg',
            'assets/DTunes.svg',
            'assets/DTunes_logo.png',
            'assets/icon.png'
        ];
        const FALLBACK_ART = 'DTunes.svg';
        const DEFAULT_COVER_COLOR = '#0ea5e9';
        const _UNSAFE_URL_CHARS = /["'<>\s\x00-\x1f\x7f]/;
        const _HEX_COLOR_REGEX = /^#[0-9a-fA-F]{3,8}$/;

        const sanitizeImageUrl = (value) => {
            let url = String(value ?? '').trim();
            if (!url || url === 'undefined' || url === 'null') {
                return FALLBACK_ART;
            }
            if (_UNSAFE_URL_CHARS.test(url)) {
                return FALLBACK_ART;
            }
            if (FALLBACK_ART_CANDIDATES.includes(url)) {
                return url;
            }
            if (url.startsWith('http://')) {
                url = 'https://' + url.slice(7);
            }
            try {
                const parsed = new URL(url);
                if (parsed.protocol === 'http:') {
                    parsed.protocol = 'https:';
                }
                if (parsed.protocol !== 'https:' || !parsed.hostname) {
                    return FALLBACK_ART;
                }
                if (_UNSAFE_URL_CHARS.test(parsed.href)) {
                    return FALLBACK_ART;
                }
                return parsed.href;
            } catch (_) {
                return FALLBACK_ART;
            }
        };

        const sanitizeCssColor = (value) => {
            const color = String(value ?? '').trim();
            if (!color) {
                return DEFAULT_COVER_COLOR;
            }
            if (_HEX_COLOR_REGEX.test(color)) {
                return color;
            }
            if (typeof PLAYLIST_COVER_COLORS !== 'undefined' && Array.isArray(PLAYLIST_COVER_COLORS) && PLAYLIST_COVER_COLORS.includes(color)) {
                return color;
            }
            return DEFAULT_COVER_COLOR;
        };

        utils.sanitizeImageUrl = sanitizeImageUrl;
        utils.sanitizeCssColor = sanitizeCssColor;

        const installGlobalImageFallback = () => {
            document.addEventListener('error', (event) => {
                const target = event.target;
                if (!(target instanceof HTMLImageElement)) {
                    return;
                }

                if (target.src && target.src.includes('500x500')) {
                    target.src = target.src.replace('500x500', '150x150');
                    return;
                }
                if (target.src && target.src.includes('150x150')) {
                    target.src = target.src.replace('150x150', '50x50');
                    return;
                }

                const nextIndex = Number(target.dataset.fallbackIndex || '0') + 1;
                target.dataset.fallbackIndex = String(nextIndex);

                if (nextIndex < FALLBACK_ART_CANDIDATES.length) {
                    target.src = FALLBACK_ART_CANDIDATES[nextIndex];
                    return;
                }

                if (target.dataset.fallbackLocked === '1') {
                    return;
                }

                target.dataset.fallbackLocked = '1';
                target.alt = target.alt || "D'Tunes artwork unavailable";
            }, true);
        };

        const installGlobalErrorTelemetry = () => {
            if (typeof window === 'undefined' || window.__dtunesErrorTelemetryInstalled) {
                return;
            }
            window.__dtunesErrorTelemetryInstalled = true;

            const TELEMETRY_ENDPOINT = '/api/telemetry/error';
            const DEDUPE_WINDOW_MS = 60000;
            const THROTTLE_WINDOW_MS = 60000;
            const MAX_REPORTS_PER_WINDOW = 5;
            const MAX_SEEN_KEYS = 50;

            const seenFingerprints = new Map();
            const sentTimestamps = [];

            const scrubText = (input, maxLen = 500) => {
                if (typeof input !== 'string') return '';
                const cleaned = input
                    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
                    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
                    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
                    .replace(/([?&#;,\s]|^)(access_token|refresh_token|id_token|dverse_session|code|token|apikey|api_key|session|cookie)=([^&#\s;,]+)/gi, '$1$2=[REDACTED]');
                return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}...[truncated]` : cleaned;
            };

            const scrubUrl = (rawUrl) => {
                if (typeof rawUrl !== 'string' || !rawUrl) return '';
                try {
                    const parsed = new URL(rawUrl, window.location ? window.location.origin : 'https://tunes.d-verse.in');
                    return scrubText(`${parsed.origin}${parsed.pathname}`, 300);
                } catch (_) {
                    return scrubText(rawUrl.split(/[?#]/)[0], 300);
                }
            };

            const reportError = ({ type, name, message, stack, source, lineno, colno }) => {
                try {
                    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                        return false;
                    }

                    const safeMessage = scrubText(String(message || '').trim(), 500);
                    if (!safeMessage) return false;

                    const safeType = type === 'unhandledrejection' ? 'unhandledrejection' : 'error';
                    const safeSource = scrubUrl(source || '');
                    const safeLine = Number.isFinite(Number(lineno)) ? Math.max(0, Math.floor(Number(lineno))) : 0;
                    const safeCol = Number.isFinite(Number(colno)) ? Math.max(0, Math.floor(Number(colno))) : 0;

                    const now = Date.now();
                    const fingerprint = `${safeType}|${safeMessage}|${safeSource}|${safeLine}|${safeCol}`;
                    const lastSeen = seenFingerprints.get(fingerprint);
                    if (lastSeen !== undefined && (now - lastSeen) < DEDUPE_WINDOW_MS) {
                        return false;
                    }

                    while (sentTimestamps.length > 0 && (now - sentTimestamps[0]) >= THROTTLE_WINDOW_MS) {
                        sentTimestamps.shift();
                    }
                    if (sentTimestamps.length >= MAX_REPORTS_PER_WINDOW) {
                        return false;
                    }

                    if (seenFingerprints.size >= MAX_SEEN_KEYS) {
                        const oldest = seenFingerprints.keys().next().value;
                        if (oldest !== undefined) seenFingerprints.delete(oldest);
                    }
                    seenFingerprints.set(fingerprint, now);
                    sentTimestamps.push(now);

                    const payload = JSON.stringify({
                        type: safeType,
                        name: scrubText(String(name || 'Error'), 120),
                        message: safeMessage,
                        stack: typeof stack === 'string' ? scrubText(stack, 2500) : '',
                        source: safeSource,
                        lineno: safeLine || undefined,
                        colno: safeCol || undefined,
                        url: scrubUrl(window.location ? window.location.href : ''),
                        platform: window.electronAPI && window.electronAPI.isDesktopApp ? 'desktop-renderer' : 'web',
                        version: (window.electronAPI && window.electronAPI.version) || '1.5.0',
                        timestamp: new Date(now).toISOString(),
                    });

                    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
                        const blob = typeof Blob !== 'undefined'
                            ? new Blob([payload], { type: 'application/json' })
                            : payload;
                        if (navigator.sendBeacon(TELEMETRY_ENDPOINT, blob)) {
                            return true;
                        }
                    }

                    if (typeof fetch === 'function') {
                        Promise.resolve(fetch(TELEMETRY_ENDPOINT, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: payload,
                            keepalive: true,
                        })).catch(() => {});
                        return true;
                    }
                } catch (_) {}
                return false;
            };

            const previousOnError = window.onerror;
            window.onerror = function(message, source, lineno, colno, error) {
                reportError({
                    type: 'error',
                    name: (error && error.name) || 'Error',
                    message: (error && error.message) || String(message || 'Uncaught error'),
                    stack: (error && error.stack) || '',
                    source: source || '',
                    lineno,
                    colno,
                });
                if (typeof previousOnError === 'function') {
                    return previousOnError.apply(this, arguments);
                }
                return false;
            };

            if (typeof window.addEventListener === 'function') {
                window.addEventListener('unhandledrejection', (event) => {
                    const reason = event && event.reason;
                    const isErr = reason instanceof Error || (reason && typeof reason === 'object' && 'message' in reason);
                    reportError({
                        type: 'unhandledrejection',
                        name: isErr && reason.name ? reason.name : 'UnhandledPromiseRejection',
                        message: isErr ? String(reason.message || 'Unhandled promise rejection') : String(reason || 'Unhandled promise rejection'),
                        stack: isErr && typeof reason.stack === 'string' ? reason.stack : '',
                        source: '',
                        lineno: 0,
                        colno: 0,
                    });
                });
            }
        };

        // The scroll animation in CSS only runs on `.is-overflowing.is-in-view`, so off-screen titles cost nothing.
        // Nothing ever added .is-in-view (since the Beta 1.4.5 rewrite), which froze every scrolling title. This does.
        const marqueeViewObserver = ('IntersectionObserver' in window) ? new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                const box = entry.target;
                if (!box.isConnected) { marqueeViewObserver.unobserve(box); return; }
                box.classList.toggle('is-in-view', entry.isIntersecting);
                const t = box.querySelector('.marquee-text');
                if (t) t.classList.toggle('is-in-view', entry.isIntersecting);
            });
        }) : null;

        const isReducedMotionActive = () => {
            if (typeof document !== 'undefined' && document.documentElement && document.documentElement.getAttribute('data-reduced-motion') === 'true') {
                return true;
            }
            try {
                return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
            } catch (_) {
                return false;
            }
        };

        let marqueeUpdateScheduled = false;
        let _pendingMarqueeAll = false;
        const _pendingMarqueeRoots = new Set();

        const updateMarquees = (rootEl = document) => {
            if (!rootEl || rootEl === document) {
                _pendingMarqueeAll = true;
            } else if (typeof rootEl.querySelectorAll === 'function') {
                _pendingMarqueeRoots.add(rootEl);
            } else {
                _pendingMarqueeAll = true;
            }
            if (marqueeUpdateScheduled) return;
            marqueeUpdateScheduled = true;
            requestAnimationFrame(() => {
                marqueeUpdateScheduled = false;
                const scanAll = _pendingMarqueeAll;
                const roots = scanAll ? [document] : Array.from(_pendingMarqueeRoots);
                _pendingMarqueeAll = false;
                _pendingMarqueeRoots.clear();

                if (typeof window.__stripTouchHoverClasses === 'function') window.__stripTouchHoverClasses();

                const containerSet = new Set();
                for (let r = 0; r < roots.length; r++) {
                    const root = roots[r];
                    if (!root || typeof root.querySelectorAll !== 'function') continue;
                    const found = root.querySelectorAll('.marquee-container');
                    for (let i = 0; i < found.length; i++) containerSet.add(found[i]);
                }

                if (isReducedMotionActive()) {
                    containerSet.forEach((container) => {
                        container.classList.remove('is-overflowing');
                        delete container.dataset.clientWidth;
                        const text = container.querySelector('.marquee-text');
                        if (text) {
                            text.classList.remove('is-overflowing');
                            delete text.dataset.scrollWidth;
                        }
                    });
                    return;
                }

                const updates = [];
                containerSet.forEach((container) => {
                    if (container.offsetParent === null) return;
                    const text = container.querySelector('.marquee-text');
                    if (!text) return;
                    if (marqueeViewObserver) {
                        if (!container._marqueeObserved) { container._marqueeObserved = true; marqueeViewObserver.observe(container); }
                    } else { container.classList.add('is-in-view'); text.classList.add('is-in-view'); }

                    const scrollW = text.scrollWidth;
                    const clientW = container.clientWidth;

                    if (text.classList.contains('is-overflowing') && 
                        text.dataset.scrollWidth === String(scrollW) && 
                        container.dataset.clientWidth === String(clientW)) {
                        return;
                    }

                    updates.push({ container, text, scrollW, clientW });
                });

                for (let i = 0; i < updates.length; i++) {
                    const { container, text, scrollW, clientW } = updates[i];
                    if (Math.ceil(scrollW) > Math.ceil(clientW) + 2) {
                        const dist = Math.ceil(scrollW - clientW + 8);
                        const dur = Math.max(3.5, dist / 18);
                        text.style.setProperty('--scroll-dist', `-${dist}px`);
                        text.style.setProperty('--scroll-dur', `${dur}s`);
                        text.dataset.scrollWidth = String(scrollW);
                        container.dataset.clientWidth = String(clientW);
                        text.classList.add('is-overflowing');
                        container.classList.add('is-overflowing');
                    } else {
                        text.classList.remove('is-overflowing');
                        container.classList.remove('is-overflowing');
                        text.dataset.scrollWidth = String(scrollW);
                        container.dataset.clientWidth = String(clientW);
                    }
                }
            });
        };

        try {
            if (typeof window !== 'undefined' && window.matchMedia) {
                const reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
                const onReducedMotionChange = () => updateMarquees(document);
                if (typeof reducedMotionMql.addEventListener === 'function') {
                    reducedMotionMql.addEventListener('change', onReducedMotionChange);
                } else if (typeof reducedMotionMql.addListener === 'function') {
                    reducedMotionMql.addListener(onReducedMotionChange);
                }
            }
        } catch (_) {}
