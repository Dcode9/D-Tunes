// ============================================
        // UTILS & JS MARQUEE ENGINE
        // ============================================
        let _decodeEl = null;
        const _UNICODE_DASH_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
        const _ALT_TRACK_REGEX = /remix|acoustic|lofi|lo-fi|live|slowed|sped up|orchestral|piano|instrumental|karaoke|club mix/i;
        const _VARIOUS_ARTISTS_RE = /^(?:various(?:\s+artists)?|va|v\.a\.|multiple\s+artists|compilation)$/i;
        const _COMPILATION_ALBUM_PATTERNS = [
            /\b(?:19\d{2}|20\d{2})\s+(?:hits|top\s+hits|chartbusters|songs|pop|bollywood|punjabi|indie|mix|party|viral|trending|favorites|favourites|essentials|rewind|throwback|best|anthems|bang(?:ers)?|club)\b/i,
            /\b(?:hits|top\s+hits|viral\s+songs|trending|chartbusters|best\s+of|party\s+hits|love\s+hits|sad\s+hits|romantic\s+hits|bollywood\s+hits|punjabi\s+hits|pop\s+hits|dance\s+hits|summer\s+hits|winter\s+hits|monsoon\s+hits|party\s+songs|top\s+songs|new\s+songs)\s+(?:of\s+)?(?:19\d{2}|20\d{2})\b/i,
            /\bnow\s+that['’]?s\s+what\s+i\s+call\b/i,
            /\b(?:top|best|greatest|ultimate|mega|super|all[\s-]?time|biggest|essential|non[\s-]?stop|evergreen|golden|classic|superhit|blockbuster|chart[\s-]?topping|most\s+played|viral)\s+(?:hits|songs|tracks|chartbusters|collection|anthology|classics|favorites|favourites|anthems|jukebox|melodies|numbers)\b/i,
            /\b(?:best\s+of|hits\s+of|essentials\s+of|greatest\s+hits|hit\s+machine|chart\s+toppers|chartbusters|non[\s-]?stop\s+hits|jukebox|various\s+artists)\b/i,
            /\b(?:workout|gym|running|cardio|party|club|road\s+trip|drive|driving|chill|study|focus|sleep|morning|evening|late\s+night|weekend|friday|summer|winter|monsoon|rainy|romantic|love|sad|heartbreak|breakup|wedding|sangeet|garba|holi|diwali|christmas|new\s+year|throwback|retro|90s|80s|2000s|2010s|2020s)\s+(?:hits|mix|playlist|vibes|jams|anthems|songs|tracks|essentials|collection|party)\b/i,
            /\b(?:top\s+(?:10|20|25|40|50|100)|hot\s+100|billboard|tiktok|reels|instagram|spotify|apple\s+music|trending\s+now|viral\s+hits|today['’]?s\s+hits|fresh\s+hits|new\s+music\s+friday)\b/i,
            /\b(?:compilation|anthology|box\s+set|collector['’]?s\s+edition|megamix|mashup\s+hits)\b/i,
            /\b(?:hits|mix|collection|jukebox|party)\s*(?:vol(?:ume)?\.?\s*\d+|#\d+)\b/i,
            /\b\w+\s+hits\b/i
        ];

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
            isVariousArtists: (rawArtist = '') => {
                const cleaned = utils.decodeHtml(rawArtist || '').trim();
                if (!cleaned) return false;
                return _VARIOUS_ARTISTS_RE.test(cleaned);
            },
            isCompilationAlbum: (rawAlbum = '') => {
                const album = utils.decodeHtml(rawAlbum || '').replace(_UNICODE_DASH_RE, '-').trim();
                if (!album) return false;
                for (let i = 0; i < _COMPILATION_ALBUM_PATTERNS.length; i++) {
                    if (_COMPILATION_ALBUM_PATTERNS[i].test(album)) return true;
                }
                return false;
            },
            isCompilationRelease: (song = {}) => {
                if (!song || typeof song !== 'object') return false;
                const album = song.album?.name || song.album || song.album_name || song.albumTitle || '';
                const artist = song.artist || song.primary_artists || song.primaryArtists || '';
                if (utils.isVariousArtists(artist)) return true;
                if (utils.isCompilationAlbum(album)) return true;
                return false;
            },
            deduplicateSongs: (songs = [], options = {}) => {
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
                        const existingIsComp = utils.isCompilationRelease(existing);
                        const incomingIsComp = utils.isCompilationRelease(song);
                        if (existingIsComp && !incomingIsComp) {
                            result[existingIndex] = { ...existing, ...song };
                        } else if (!existing.url && song.url) {
                            result[existingIndex] = { ...existing, ...song };
                        }
                    }
                }
                if (options && options.deprioritizeCompilations && result.length > 1) {
                    const originals = [];
                    const compilations = [];
                    for (let i = 0; i < result.length; i++) {
                        if (result[i] && typeof result[i] === 'object' && utils.isCompilationRelease(result[i])) {
                            compilations.push(result[i]);
                        } else {
                            originals.push(result[i]);
                        }
                    }
                    if (originals.length > 0 && compilations.length > 0) {
                        return [...originals, ...compilations];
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

        const sanitizeImageUrl = (value) => {
            let url = String(value || '').trim();
            if (!url || url === 'undefined' || url === 'null') {
                return FALLBACK_ART;
            }
            if (url.startsWith('http://')) {
                url = 'https://' + url.slice(7);
            }
            return url;
        };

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
