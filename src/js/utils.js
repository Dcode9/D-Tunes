// ============================================
        // UTILS & JS MARQUEE ENGINE
        // ============================================
        let _decodeEl = null;
        const _ALT_TRACK_REGEX = /remix|acoustic|lofi|lo-fi|live|slowed|sped up|orchestral|piano|instrumental|karaoke|club mix/i;

        const utils = {
            decodeHtml: (html) => {
                if (typeof html !== 'string' || !html.includes('&')) return html || '';
                if (!_decodeEl) _decodeEl = document.createElement('textarea');
                _decodeEl.innerHTML = html;
                return _decodeEl.value;
            },
            escapeHtml: (text) => text ? text.toString().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;") : '',
            escapeJs: (text) => text ? text.toString().replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "\\n").replace(/\r/g, "\\r") : '',
            createRequestGuard: () => {
                let latestToken = 0;
                return {
                    next: () => {
                        latestToken += 1;
                        return latestToken;
                    },
                    isLatest: (token) => token === latestToken,
                    invalidate: () => {
                        latestToken += 1;
                    },
                    current: () => latestToken
                };
            },
            sanitizeHexColor: (color, fallback = '#0ea5e9') => {
                if (typeof color === 'string') {
                    const trimmed = color.trim();
                    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
                        return trimmed.toLowerCase();
                    }
                }
                return fallback;
            },
            sanitizePlaylistStyle: (rawStyle) => {
                if (!rawStyle || typeof rawStyle !== 'object' || Array.isArray(rawStyle)) {
                    return { color: '#0ea5e9' };
                }
                const allowedShapes = ['Circle', 'SmoothRect', 'RotatedPill', 'Star'];
                const allowedIcons = ['MusicNote', 'Headphones', 'Album', 'Mic', 'Speaker', 'Favorite', 'Piano', 'Queue'];
                const clean = {};
                clean.color = utils.sanitizeHexColor(rawStyle.color, '#0ea5e9');
                if (typeof rawStyle.bg === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawStyle.bg.trim())) {
                    clean.bg = rawStyle.bg.trim().toLowerCase();
                }
                if (typeof rawStyle.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawStyle.accent.trim())) {
                    clean.accent = rawStyle.accent.trim().toLowerCase();
                }
                if (typeof rawStyle.shape === 'string' && allowedShapes.includes(rawStyle.shape.trim())) {
                    clean.shape = rawStyle.shape.trim();
                }
                if (typeof rawStyle.icon === 'string' && allowedIcons.includes(rawStyle.icon.trim())) {
                    clean.icon = rawStyle.icon.trim();
                }
                if (typeof rawStyle.cornerRadius === 'number' && Number.isFinite(rawStyle.cornerRadius)) {
                    clean.cornerRadius = Math.max(0, Math.min(50, rawStyle.cornerRadius));
                }
                if (typeof rawStyle.styleIndex === 'number' && Number.isFinite(rawStyle.styleIndex)) {
                    clean.styleIndex = rawStyle.styleIndex;
                }
                return clean;
            },
            getSizedArtUrl: (url, size = 150) => {
                if (!url || typeof url !== 'string') return url || '';
                if ((url.includes('saavncdn.com') || url.includes('jiosaavn')) && url.includes('500x500')) {
                    return url.replace('500x500', `${size}x${size}`);
                }
                return url;
            },
            getThumbArtUrl: (url) => utils.getSizedArtUrl(url, 150),
            parseDateInput: (dateInput) => {
                if (dateInput === null || dateInput === undefined || dateInput === '') return null;
                if (dateInput instanceof Date) return isNaN(dateInput.getTime()) ? null : dateInput;
                if (typeof dateInput === 'number') {
                    if (!Number.isFinite(dateInput) || dateInput <= 0) return null;
                    const ms = dateInput > 1e11 ? dateInput : dateInput * 1000;
                    const d = new Date(ms);
                    return isNaN(d.getTime()) ? null : d;
                }
                let str = String(dateInput).trim();
                if (!str) return null;
                if (/^\d+(?:\.\d+)?$/.test(str)) {
                    const num = Number(str);
                    if (!Number.isFinite(num) || num <= 0) return null;
                    const ms = num > 1e11 ? num : num * 1000;
                    const d = new Date(ms);
                    return isNaN(d.getTime()) ? null : d;
                }
                if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(str)) str = str.replace(' ', 'T');
                if (/[+-]\d{2}$/.test(str)) str += ':00';
                else if (/[+-]\d{4}$/.test(str)) str = str.slice(0, -2) + ':' + str.slice(-2);
                const d = new Date(str);
                return isNaN(d.getTime()) ? null : d;
            },
            getRelativeDateLabel: (dateStr) => {
                if (!dateStr) return 'Earlier';
                try {
                    const date = utils.parseDateInput(dateStr);
                    if (!date) return 'Earlier';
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
                if (album) {
                    const albClean = utils.decodeHtml(album).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
                    if (albClean.length > 2) {
                        const escaped = albClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        t = t.replace(new RegExp(`[\\(\\[\\{]\\s*(?:from\\s+)?["']?${escaped}["']?\\s*[\\)\\]\\}]`, 'gi'), ' ');
                        t = t.replace(new RegExp(`\\s*-\\s*(?:from\\s+)?["']?${escaped}["']?.*$`, 'gi'), ' ');
                    }
                }
                t = t.replace(/\s*[\(\[\{]\s*(?:from\s+["']?[^()\[\]]+["']?|original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack\s+version|ost\s+version|ost|(?:official\s+)?(?:music\s+)?video|(?:official\s+)?(?:music\s+)?audio|video\s+song|audio\s+song|full\s+song|lyric\s+video|lyrics|official|clean|explicit|deluxe(?:\s+edition)?|bonus\s+track|single\s+version|album\s+version|remaster(?:ed)?(?:\s+\d+)?)\s*[\)\]\}]/gi, ' ');
                t = t.replace(/\s*-\s*(?:from\s+["']?[^-\n]+["']?|soundtrack(?:\s+version)?|single\s+version|album\s+version|(?:official\s+)?(?:music\s+)?(?:audio|video)|remaster(?:ed)?(?:\s+\d+)?).*$/i, ' ');
                t = t.replace(/\s*[\(\[\{]?(?:feat\.?|ft\.?|featuring|with)\s+[^()\[\]]+[\)\]\}]?/gi, ' ');
                return t.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
            },
            getTitleRoot: (rawTitle = '') => {
                let t = utils.decodeHtml(rawTitle || '').toLowerCase();
                const idx = t.search(/[\(\[\{\-]/);
                if (idx > 0) t = t.slice(0, idx);
                return t.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
            },
            getArtistTokens: (rawArtist = '') => {
                let a = utils.decodeHtml(rawArtist || '').toLowerCase();
                return a.split(/[,&/|]/)
                    .map((p) => p.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim())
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
            },
            createTrackMatchIndex: (tracks = []) => {
                const ids = new Set();
                const rootBuckets = new Map();
                const cleanBuckets = new Map();
                const prefixBuckets = new Map();
                const entries = [];

                const addToBucket = (map, key, entry) => {
                    if (!key) return;
                    let bucket = map.get(key);
                    if (!bucket) {
                        bucket = [entry];
                        map.set(key, bucket);
                    } else {
                        bucket.push(entry);
                    }
                };

                const matchesPrecomputed = (entryA, entryB) => {
                    if (entryA.isAlt !== entryB.isAlt) return false;
                    const durationMatches = entryA.dur === 0 || entryB.dur === 0 || Math.abs(entryA.dur - entryB.dur) <= 8;
                    const isExactTitle = Boolean(entryA.clean && entryB.clean && entryA.clean === entryB.clean);
                    const isRootMatch = durationMatches && Boolean(
                        entryA.root && entryB.root && entryA.root.length >= 3 && entryB.root.length >= 3 &&
                        (entryA.root === entryB.root || entryA.clean.startsWith(entryB.root) || entryB.clean.startsWith(entryA.root))
                    );
                    if (!isExactTitle && !isRootMatch) return false;
                    if (!entryA.artists.length || !entryB.artists.length) return durationMatches;
                    const sharedArtist = entryA.artists.some((a) => entryB.artists.some((b) => a === b || a.includes(b) || b.includes(a)));
                    return sharedArtist && durationMatches;
                };

                const list = Array.isArray(tracks) ? tracks : [];
                for (let i = 0; i < list.length; i++) {
                    const track = list[i];
                    if (!track) continue;
                    if (typeof track === 'string') {
                        const trimmed = track.trim();
                        if (trimmed) ids.add(trimmed);
                        continue;
                    }
                    const id = String(track.id || track.saavn_id || track.saavnId || '');
                    if (id) ids.add(id);
                    if (track.saavn_id && String(track.saavn_id) !== id) ids.add(String(track.saavn_id));
                    if (track.saavnId && String(track.saavnId) !== id) ids.add(String(track.saavnId));

                    const rawTitle = track.name || track.title || '';
                    if (!rawTitle) continue;
                    const clean = utils.cleanTitle(rawTitle, track.album);
                    const root = utils.getTitleRoot(rawTitle);
                    const entry = {
                        id,
                        isAlt: _ALT_TRACK_REGEX.test(rawTitle),
                        dur: Number(track.duration || track.duration_seconds || 0),
                        clean,
                        root,
                        artists: utils.getArtistTokens(track.artist || track.primary_artists || track.primaryArtists || ''),
                        _visitId: 0
                    };
                    entries.push(entry);
                    if (root) {
                        addToBucket(rootBuckets, root, entry);
                        if (root.length >= 3) addToBucket(prefixBuckets, root.slice(0, 3), entry);
                    }
                    if (clean) {
                        addToBucket(cleanBuckets, clean, entry);
                        if (clean.length >= 3 && (!root || root.length < 3 || clean.slice(0, 3) !== root.slice(0, 3))) {
                            addToBucket(prefixBuckets, clean.slice(0, 3), entry);
                        }
                    }
                }

                let visitSeq = 0;

                const checkBucket = (bucket, candMeta, currentVisit) => {
                    if (!bucket) return false;
                    for (let i = 0; i < bucket.length; i++) {
                        const entry = bucket[i];
                        if (entry._visitId === currentVisit) continue;
                        entry._visitId = currentVisit;
                        if (matchesPrecomputed(entry, candMeta)) return true;
                    }
                    return false;
                };

                return {
                    hasMatch: (candidate) => {
                        if (!candidate) return false;
                        if (typeof candidate === 'string') {
                            return ids.has(candidate.trim());
                        }
                        const cid = String(candidate.id || candidate.saavn_id || candidate.saavnId || '');
                        if (cid && ids.has(cid)) return true;
                        if (candidate.saavn_id && ids.has(String(candidate.saavn_id))) return true;
                        if (candidate.saavnId && ids.has(String(candidate.saavnId))) return true;

                        if (entries.length === 0) return false;
                        const rawTitle = candidate.name || candidate.title || '';
                        if (!rawTitle) return false;

                        const clean = utils.cleanTitle(rawTitle, candidate.album);
                        const root = utils.getTitleRoot(rawTitle);
                        const candMeta = {
                            id: cid,
                            isAlt: _ALT_TRACK_REGEX.test(rawTitle),
                            dur: Number(candidate.duration || candidate.duration_seconds || 0),
                            clean,
                            root,
                            artists: utils.getArtistTokens(candidate.artist || candidate.primary_artists || candidate.primaryArtists || '')
                        };

                        visitSeq += 1;
                        const currentVisit = visitSeq;

                        if (root && checkBucket(rootBuckets.get(root), candMeta, currentVisit)) return true;
                        if (clean && checkBucket(cleanBuckets.get(clean), candMeta, currentVisit)) return true;
                        if (root && root.length >= 3 && checkBucket(prefixBuckets.get(root.slice(0, 3)), candMeta, currentVisit)) return true;
                        if (clean && clean.length >= 3) {
                            const cleanPrefix = clean.slice(0, 3);
                            if ((!root || root.length < 3 || cleanPrefix !== root.slice(0, 3)) && checkBucket(prefixBuckets.get(cleanPrefix), candMeta, currentVisit)) {
                                return true;
                            }
                        }
                        return false;
                    }
                };
            }
        };

        const getSizedArtUrl = utils.getSizedArtUrl;
        const GITHUB_DETUNED_SVG = 'https://raw.githubusercontent.com/Datamaverik/D-Tunes/main/assets/DTunes2.svg';
        const FALLBACK_ART_CANDIDATES = [
            'DTunes.svg',
            '/DTunes.svg',
            'assets/DTunes.svg',
            'assets/DTunes_logo.png',
            'assets/apple-touch-icon.png'
        ];
        const FALLBACK_ART = 'DTunes.svg';
        const _UNSAFE_URL_CHARS = /["'<>()\\\s\x00-\x1f\x7f]/;

        const _SAFE_DTUNES_ART_PATH = /^\/[A-Za-z0-9_%-]+$/;

        const getCurrentOrigin = () => {
            if (typeof window === 'undefined' || !window.location) return '';
            if (typeof window.location.origin === 'string' && window.location.origin && window.location.origin !== 'null') {
                return window.location.origin;
            }
            if (typeof window.location.href === 'string' && window.location.href) {
                try {
                    const loc = new URL(window.location.href);
                    if (loc.origin && loc.origin !== 'null') return loc.origin;
                } catch (_) {}
            }
            return '';
        };

        const sanitizeImageUrl = (value) => {
            if (typeof value !== 'string') {
                return FALLBACK_ART;
            }
            let url = value.trim();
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
                if (parsed.protocol === 'dtunes-media:') {
                    if (
                        parsed.hostname !== 'art'
                        || !_SAFE_DTUNES_ART_PATH.test(parsed.pathname)
                        || parsed.search
                        || parsed.hash
                        || _UNSAFE_URL_CHARS.test(parsed.href)
                    ) {
                        return FALLBACK_ART;
                    }
                    try {
                        const decoded = decodeURIComponent(parsed.pathname);
                        if (decoded.includes('..') || decoded.indexOf('/', 1) !== -1) {
                            return FALLBACK_ART;
                        }
                    } catch (_) {
                        return FALLBACK_ART;
                    }
                    return parsed.href;
                }
                if (parsed.protocol === 'blob:') {
                    const currentOrigin = getCurrentOrigin();
                    if (
                        !currentOrigin
                        || !parsed.origin
                        || parsed.origin === 'null'
                        || parsed.origin !== currentOrigin
                        || _UNSAFE_URL_CHARS.test(parsed.href)
                    ) {
                        return FALLBACK_ART;
                    }
                    return parsed.href;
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

        const safeCssUrl = (value) => {
            const safe = sanitizeImageUrl(value);
            const escaped = safe.replace(/[\\'"()]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
            return `url('${escaped}')`;
        };

        utils.sanitizeImageUrl = sanitizeImageUrl;
        utils.safeCssUrl = safeCssUrl;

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

        let marqueeUpdateScheduled = false;
        let _pendingMarqueeAll = false;
        const _pendingMarqueeRoots = new Set();

        const isReducedMotionActive = () => {
            try {
                const docEl = typeof document !== 'undefined' ? document.documentElement : null;
                const attr = docEl && typeof docEl.getAttribute === 'function' ? docEl.getAttribute('data-reduced-motion') : null;
                if (attr === 'true') return true;
                if (attr === 'false') return false;
                if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
                    return !!window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                }
            } catch (_) {}
            return false;
        };
        if (typeof window !== 'undefined') window.isReducedMotionActive = isReducedMotionActive;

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
                        const text = container.querySelector('.marquee-text');
                        container.classList.remove('is-overflowing');
                        if (text) text.classList.remove('is-overflowing');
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
        if (typeof window !== 'undefined') window.updateMarquees = updateMarquees;
