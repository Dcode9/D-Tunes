// ============================================
        // UTILS & JS MARQUEE ENGINE
        // ============================================
        let _decodeEl = null;
        const _UNICODE_DASH_RE = /[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g;
        const _ALT_TRACK_REGEX = /\b(?:remix(?:es|ed)?|acoustic|lo[\s-]?fi|live|slowed(?:\s+and\s+reverb)?|sped[\s-]*up|speed[\s-]*up|orchestral|piano|instrumental|karaoke|club\s+mix|mix|reprise|original\s+mix|radio\s+edit|edit|rework|vip(?:\s+mix)?|unplugged|mashup|cover|extended(?:\s+version)?|dj\s+mix)\b/i;
        const _NON_ALNUM_SPACE_RE = /[^\p{L}\p{N}\s]/gu;
        const _MULTI_SPACE_RE = /\s+/g;
        const _ESCAPE_REGEX_RE = /[.*+?^${}()|[\]\\]/g;
        const _PACKAGING_BRACKET_RE = /\s*[\(\[\{]\s*(?:from\s+["']?[^()\[\]]+["']?|original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack\s+version|ost\s+version|ost|(?:official\s+)?(?:music\s+)?video|(?:official\s+)?(?:music\s+)?audio|video\s+song|audio\s+song|full\s+song|lyric\s+video|lyrics|official|clean|explicit|deluxe(?:\s+edition)?|bonus\s+track|single\s+version|album\s+version|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?)\s*[\)\]\}]/gi;
        const _PACKAGING_DASH_RE = /\s*-\s*(?:from\s+["']?[^-\n]+["']?|soundtrack(?:\s+version)?|ost(?:\s+version)?|single(?:\s+version)?|album\s+version|(?:official\s+)?(?:music\s+)?(?:audio|video)|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d+)?).*$/i;
        const _FEAT_RE = /\s*[\(\[\{]?(?:feat\.?|ft\.?|featuring|with)\s+[^()\[\]]+[\)\]\}]?/gi;
        const _TITLE_ROOT_SPLIT_RE = /[\(\[\{\-]/;
        const _ARTIST_SPLIT_RE = /[,&/|]/;
        const _ALNUM_CHAR_RE = /[\p{L}\p{N}]/u;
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
        const _FALLBACK_ART_RE = /(?:^|\/)(?:dtunes\.svg|icon\.png|dtunes_logo\.png)$/i;
        const _ALBUM_REGEX_CACHE_MAX = 256;
        const _albumRegexCache = new Map();

        const _CANONICAL_ART_STORAGE_KEY = 'dtunesCanonicalArtV1';
        const _CANONICAL_ART_MAX_ENTRIES = 1200;
        const _canonicalArtByKey = new Map();
        const _canonicalArtById = new Map();
        let _canonicalArtSaveTimer = null;
        let _canonicalArtLoaded = false;

        function _normalizeDashes(val = '') {
            return String(val || '').replace(_UNICODE_DASH_RE, '-');
        }

        function _getAltVersionTag(normalizedLowerTitle = '') {
            if (!normalizedLowerTitle) return '';
            const match = normalizedLowerTitle.match(_ALT_TRACK_REGEX);
            if (!match) return '';
            return match[0].toLowerCase().replace(/[\s-]+/g, ' ').trim();
        }

        function _hasRootPrefix(title, root) {
            if (!title || !root || !title.startsWith(root)) return false;
            const next = title.slice(root.length, root.length + 1);
            return !next || !_ALNUM_CHAR_RE.test(next);
        }

        function _loadCanonicalArtCache() {
            if (_canonicalArtLoaded) return;
            _canonicalArtLoaded = true;
            try {
                if (typeof localStorage === 'undefined') return;
                const raw = localStorage.getItem(_CANONICAL_ART_STORAGE_KEY);
                if (!raw) return;
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object') return;
                const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
                for (let i = 0; i < entries.length; i++) {
                    const [key, entry] = entries[i] || [];
                    if (!key || !entry || typeof entry.img !== 'string' || !entry.img) continue;
                    _canonicalArtByKey.set(key, entry);
                    if (entry.id) _canonicalArtById.set(String(entry.id), key);
                }
            } catch (_) {}
        }

        function _scheduleCanonicalArtSave() {
            if (_canonicalArtSaveTimer) return;
            try {
                if (typeof localStorage === 'undefined') return;
                _canonicalArtSaveTimer = setTimeout(() => {
                    _canonicalArtSaveTimer = null;
                    try {
                        const entries = Array.from(_canonicalArtByKey.entries()).slice(-400);
                        localStorage.setItem(_CANONICAL_ART_STORAGE_KEY, JSON.stringify({ v: 1, entries }));
                    } catch (_) {}
                }, 1500);
            } catch (_) {}
        }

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
                if (!_decodeEl && typeof document !== 'undefined' && typeof document.createElement === 'function') {
                    _decodeEl = document.createElement('textarea');
                }
                if (_decodeEl) {
                    _decodeEl.innerHTML = html;
                    return _decodeEl.value;
                }
                return html
                    .replace(/&amp;/g, '&')
                    .replace(/&quot;/g, '"')
                    .replace(/&#39;/g, "'")
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>');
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
                let t = _normalizeDashes(utils.decodeHtml(rawTitle || '')).toLowerCase();
                const hasBracket = t.includes('(') || t.includes('[') || t.includes('{');
                const hasDash = t.includes('-');
                if (hasBracket || hasDash) {
                    if (album) {
                        const albClean = _normalizeDashes(utils.decodeHtml(album)).toLowerCase().replace(_NON_ALNUM_SPACE_RE, ' ').trim();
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
                let t = _normalizeDashes(utils.decodeHtml(rawTitle || '')).toLowerCase();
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
            isVariousArtists: (rawArtist = '') => {
                const cleaned = utils.decodeHtml(rawArtist || '').trim();
                if (!cleaned) return false;
                return _VARIOUS_ARTISTS_RE.test(cleaned);
            },
            isCompilationAlbum: (rawAlbum = '') => {
                const album = _normalizeDashes(utils.decodeHtml(rawAlbum || '')).trim();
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
            hasValidArtwork: (songOrUrl) => {
                const raw = typeof songOrUrl === 'string'
                    ? songOrUrl
                    : (songOrUrl && (songOrUrl.img || songOrUrl.image_url || songOrUrl.artwork_url || ''));
                const img = String(raw || '').trim();
                if (!img || img === 'undefined' || img === 'null') return false;
                if (_FALLBACK_ART_RE.test(img)) return false;
                return img.startsWith('http://') || img.startsWith('https://');
            },
            scoreTrackRelease: (song = {}) => {
                if (!song || typeof song !== 'object') return -1000;
                let score = 0;
                const album = _normalizeDashes(utils.decodeHtml(song.album?.name || song.album || song.album_name || '')).trim();
                const artist = song.artist || song.primary_artists || song.primaryArtists || '';
                const rawTitle = song.name || song.title || '';
                const cleanT = utils.cleanTitle(rawTitle, album);
                const compilation = utils.isCompilationRelease(song);

                if (compilation) {
                    score -= 120;
                } else if (album) {
                    score += 45;
                    const cleanAlb = album.toLowerCase().replace(_NON_ALNUM_SPACE_RE, ' ').replace(_MULTI_SPACE_RE, ' ').trim();
                    if (cleanT && cleanAlb && cleanAlb === cleanT) {
                        score += 15;
                    }
                }

                if (utils.isVariousArtists(artist)) {
                    score -= 60;
                }

                const hasUrl = Boolean(song.url || song.play_url);
                if (hasUrl) score += 35;
                else score -= 45;

                const img = String(song.img || song.image_url || song.artwork_url || '');
                if (!utils.hasValidArtwork(img)) score -= 30;
                else if (img.includes('500x500')) score += 8;
                else if (img.includes('150x150')) score += 3;
                else score += 5;

                const year = Number(song.year || 0);
                const currentYear = new Date().getFullYear() + 1;
                if (!compilation && Number.isFinite(year) && year >= 1950 && year <= currentYear) {
                    score += Math.max(0, Math.min(25, Math.round((currentYear - year) * 0.5)));
                }

                if (rawTitle && !_PACKAGING_BRACKET_RE.test(rawTitle) && !_PACKAGING_DASH_RE.test(rawTitle)) {
                    score += 4;
                }
                _PACKAGING_BRACKET_RE.lastIndex = 0;

                return score;
            },
            getTrackIdentityKey: (song = {}) => {
                if (!song || typeof song !== 'object') return '';
                const rawTitle = song.name || song.title || '';
                if (!rawTitle) return '';
                const normalizedTitle = _normalizeDashes(utils.decodeHtml(rawTitle)).toLowerCase();
                const title = utils.cleanTitle(rawTitle, song.album?.name || song.album || '');
                if (!title) return '';
                const altTag = _getAltVersionTag(normalizedTitle);
                const artists = utils.getArtistTokens(song.artist || song.primary_artists || song.primaryArtists || '')
                    .filter((token) => !_VARIOUS_ARTISTS_RE.test(token));
                const primaryArtist = artists[0] || '';
                return `${title}|${primaryArtist}|${altTag}`;
            },
            registerCanonicalTrack: (song) => {
                if (!song || typeof song !== 'object') return null;
                _loadCanonicalArtCache();
                const rawImg = song.img || song.image_url || song.artwork_url || '';
                if (!utils.hasValidArtwork(rawImg)) return null;
                const safeImg = typeof sanitizeImageUrl === 'function' ? sanitizeImageUrl(rawImg) : rawImg;
                if (!utils.hasValidArtwork(safeImg)) return null;

                const id = String(song.id || song.saavn_id || '').trim();
                const identityKey = utils.getTrackIdentityKey(song);
                const lookupKey = identityKey || (id ? `id:${id}` : '');
                if (!lookupKey) return null;

                const album = song.album?.name || song.album || song.album_name || '';
                const year = Number(song.year || 0) || null;
                const isCompilation = utils.isCompilationRelease(song);
                const score = utils.scoreTrackRelease({ ...song, img: safeImg });

                const existing = _canonicalArtByKey.get(lookupKey);
                let shouldUpdate = false;
                if (!existing) {
                    shouldUpdate = true;
                } else if (existing.isCompilation && !isCompilation) {
                    // Always upgrade compilation cover to original release cover
                    shouldUpdate = true;
                } else if (!existing.isCompilation && isCompilation) {
                    // Never downgrade an original release cover to a compilation cover
                    shouldUpdate = false;
                } else if (score > (existing.score || 0) + 10) {
                    // Strictly better release (e.g. significantly earlier original album or much higher resolution)
                    shouldUpdate = true;
                }

                if (shouldUpdate) {
                    const entry = { id, img: safeImg, album: album || existing?.album || '', year: year || existing?.year || null, isCompilation, score };
                    if (_canonicalArtByKey.has(lookupKey)) _canonicalArtByKey.delete(lookupKey);
                    _canonicalArtByKey.set(lookupKey, entry);
                    while (_canonicalArtByKey.size > _CANONICAL_ART_MAX_ENTRIES) {
                        const oldest = _canonicalArtByKey.keys().next().value;
                        if (oldest === undefined) break;
                        _canonicalArtByKey.delete(oldest);
                    }
                    if (id) _canonicalArtById.set(id, lookupKey);
                    _scheduleCanonicalArtSave();
                    return entry;
                }

                if (id && !_canonicalArtById.has(id)) {
                    _canonicalArtById.set(id, lookupKey);
                }
                return existing;
            },
            getCanonicalArtwork: (song) => {
                if (!song || typeof song !== 'object') return '';
                _loadCanonicalArtCache();
                const identityKey = utils.getTrackIdentityKey(song);
                const id = String(song.id || song.saavn_id || '').trim();
                const entry = (identityKey && _canonicalArtByKey.get(identityKey))
                    || (id && _canonicalArtById.has(id) ? _canonicalArtByKey.get(_canonicalArtById.get(id)) : null)
                    || (id ? _canonicalArtByKey.get(`id:${id}`) : null);

                const songImg = song.img || song.image_url || song.artwork_url || '';
                const songValid = utils.hasValidArtwork(songImg);
                const songComp = utils.isCompilationRelease(song);

                if (entry && utils.hasValidArtwork(entry.img)) {
                    if (!entry.isCompilation) {
                        return entry.img;
                    }
                    if (songValid && !songComp) {
                        utils.registerCanonicalTrack(song);
                        return typeof sanitizeImageUrl === 'function' ? sanitizeImageUrl(songImg) : songImg;
                    }
                    return entry.img;
                }

                if (songValid) {
                    utils.registerCanonicalTrack(song);
                    return typeof sanitizeImageUrl === 'function' ? sanitizeImageUrl(songImg) : songImg;
                }
                return songImg;
            },
            applyCanonicalArtwork: (song) => {
                if (!song || typeof song !== 'object') return song;
                utils.registerCanonicalTrack(song);
                const canonicalImg = utils.getCanonicalArtwork(song);
                if (!canonicalImg || !utils.hasValidArtwork(canonicalImg)) return song;

                const needsArtUpdate = song.img !== canonicalImg
                    || ('artwork_url' in song && song.artwork_url !== canonicalImg)
                    || ('image_url' in song && song.image_url !== canonicalImg);

                if (!needsArtUpdate) return song;

                const updated = { ...song, img: canonicalImg };
                if ('artwork_url' in updated) updated.artwork_url = canonicalImg;
                if ('image_url' in updated) updated.image_url = canonicalImg;
                return updated;
            },
            mergeTrackPreservingArtwork: (baseTrack, incomingDetails) => {
                if (!baseTrack) return incomingDetails ? utils.applyCanonicalArtwork(incomingDetails) : incomingDetails;
                if (!incomingDetails) return utils.applyCanonicalArtwork(baseTrack);

                utils.registerCanonicalTrack(baseTrack);
                utils.registerCanonicalTrack(incomingDetails);

                const baseValidArt = utils.hasValidArtwork(baseTrack);
                const baseIsComp = utils.isCompilationRelease(baseTrack);
                const incomingValidArt = utils.hasValidArtwork(incomingDetails);
                const incomingIsComp = utils.isCompilationRelease(incomingDetails);

                const merged = { ...baseTrack, ...incomingDetails };

                // Preserve good original artwork and prevent mid-playback flicker or compilation downgrade
                const canonicalArt = utils.getCanonicalArtwork(baseTrack) || utils.getCanonicalArtwork(incomingDetails);
                if (baseValidArt && !baseIsComp) {
                    merged.img = canonicalArt && utils.hasValidArtwork(canonicalArt) ? canonicalArt : baseTrack.img;
                } else if (baseValidArt && incomingIsComp) {
                    merged.img = baseTrack.img;
                } else if (incomingValidArt && !incomingIsComp) {
                    merged.img = canonicalArt && utils.hasValidArtwork(canonicalArt) ? canonicalArt : incomingDetails.img;
                } else if (canonicalArt && utils.hasValidArtwork(canonicalArt)) {
                    merged.img = canonicalArt;
                } else if (baseValidArt) {
                    merged.img = baseTrack.img;
                }

                if ('artwork_url' in merged) merged.artwork_url = merged.img;
                if ('image_url' in merged) merged.image_url = merged.img;

                // Preserve original album over compilation album
                if (baseTrack.album && !baseIsComp && (incomingIsComp || !incomingDetails.album)) {
                    merged.album = baseTrack.album;
                    if (baseTrack.year && !merged.year) merged.year = baseTrack.year;
                }

                // Preserve stream URL if incoming lacks one
                if (!merged.url && baseTrack.url) merged.url = baseTrack.url;
                if (!merged.id && baseTrack.id) merged.id = baseTrack.id;

                return merged;
            },
            clearCanonicalArtworkCache: () => {
                _canonicalArtByKey.clear();
                _canonicalArtById.clear();
                _canonicalArtLoaded = true;
                try {
                    if (typeof localStorage !== 'undefined') localStorage.removeItem(_CANONICAL_ART_STORAGE_KEY);
                } catch (_) {}
            },
            mergeDuplicateTracks: (existing, incoming) => {
                if (!existing) return incoming;
                if (!incoming) return existing;

                const existingScore = utils.scoreTrackRelease(existing);
                const incomingScore = utils.scoreTrackRelease(incoming);
                const incomingWins = incomingScore > existingScore;

                const winner = incomingWins ? incoming : existing;
                const loser = incomingWins ? existing : incoming;

                const merged = { ...winner };
                const winnerIsComp = utils.isCompilationRelease(winner);
                const loserIsComp = utils.isCompilationRelease(loser);

                if (!utils.hasValidArtwork(winner) && utils.hasValidArtwork(loser)) {
                    const loserArt = loser.img || loser.image_url || loser.artwork_url || '';
                    if (loserArt) {
                        merged.img = loserArt;
                        if ('image_url' in merged || 'image_url' in loser) merged.image_url = loserArt;
                        if ('artwork_url' in merged || 'artwork_url' in loser) merged.artwork_url = loserArt;
                    }
                } else if (winnerIsComp && !loserIsComp && utils.hasValidArtwork(loser)) {
                    const loserArt = loser.img || loser.image_url || loser.artwork_url || '';
                    if (loserArt) {
                        merged.img = loserArt;
                        if ('image_url' in merged || 'image_url' in loser) merged.image_url = loserArt;
                        if ('artwork_url' in merged || 'artwork_url' in loser) merged.artwork_url = loserArt;
                    }
                    if (loser.album) merged.album = loser.album;
                    if (loser.year) merged.year = loser.year;
                }

                for (const [key, value] of Object.entries(loser)) {
                    if (value === undefined || value === null || value === '') continue;
                    if (key === 'img' || key === 'image_url' || key === 'artwork_url') continue;
                    if (key === 'album' && !winnerIsComp && loserIsComp) continue;
                    if (merged[key] === undefined || merged[key] === null || merged[key] === '') {
                        merged[key] = value;
                    }
                }

                return utils.applyCanonicalArtwork(merged);
            },
            areDuplicateTracks: (songA, songB) => {
                if (!songA || !songB) return false;
                const idA = String(songA.id || songA.saavn_id || '');
                const idB = String(songB.id || songB.saavn_id || '');
                if (idA && idB && idA === idB) return true;

                const rawTitleA = songA.name || songA.title || '';
                const rawTitleB = songB.name || songB.title || '';
                if (!rawTitleA || !rawTitleB) return false;

                const normA = _normalizeDashes(utils.decodeHtml(rawTitleA)).toLowerCase();
                const normB = _normalizeDashes(utils.decodeHtml(rawTitleB)).toLowerCase();
                const altTagA = _getAltVersionTag(normA);
                const altTagB = _getAltVersionTag(normB);
                if (Boolean(altTagA) !== Boolean(altTagB)) return false;
                if (altTagA && altTagA !== altTagB) return false;

                const durA = Number(songA.duration || songA.duration_seconds || 0);
                const durB = Number(songB.duration || songB.duration_seconds || 0);
                const durationMatches = durA === 0 || durB === 0 || Math.abs(durA - durB) <= 8;

                const titleA = utils.cleanTitle(rawTitleA, songA.album?.name || songA.album);
                const titleB = utils.cleanTitle(rawTitleB, songB.album?.name || songB.album);
                const rootA = utils.getTitleRoot(rawTitleA);
                const rootB = utils.getTitleRoot(rawTitleB);

                const isExactTitle = Boolean(titleA && titleB && titleA === titleB);
                const isRootMatch = durationMatches && Boolean(
                    rootA && rootB && rootA.length >= 3 && rootB.length >= 3 &&
                    (rootA === rootB || _hasRootPrefix(titleA, rootB) || _hasRootPrefix(titleB, rootA))
                );

                if (!isExactTitle && !isRootMatch) return false;

                const rawArtistA = songA.artist || songA.primary_artists || songA.primaryArtists || '';
                const rawArtistB = songB.artist || songB.primary_artists || songB.primaryArtists || '';
                const vaA = utils.isVariousArtists(rawArtistA);
                const vaB = utils.isVariousArtists(rawArtistB);
                if (vaA || vaB) {
                    return isExactTitle && durationMatches;
                }

                const artistsA = utils.getArtistTokens(rawArtistA);
                const artistsB = utils.getArtistTokens(rawArtistB);

                if (!artistsA.length || !artistsB.length) return durationMatches;

                const sharedArtist = artistsA.some((a) => artistsB.some((b) => a === b || a.includes(b) || b.includes(a)));
                return sharedArtist && durationMatches;
            },
            deduplicateSongs: (songs = [], options = {}) => {
                if (!Array.isArray(songs) || songs.length === 0) return [];
                const result = [];
                const idToIndex = new Map();
                const rootBuckets = new Map();
                const cleanBuckets = new Map();
                const entries = [];

                const buildMeta = (song) => {
                    const id = String(song.id || song.saavn_id || '');
                    const rawTitle = song.name || song.title || '';
                    const normTitle = _normalizeDashes(utils.decodeHtml(rawTitle)).toLowerCase();
                    const altTag = _getAltVersionTag(normTitle);
                    const rawArtist = song.artist || song.primary_artists || song.primaryArtists || '';
                    const variousArtists = utils.isVariousArtists(rawArtist);
                    return {
                        id,
                        isAlt: Boolean(altTag),
                        altTag,
                        dur: Number(song.duration || song.duration_seconds || 0),
                        clean: rawTitle ? utils.cleanTitle(rawTitle, song.album?.name || song.album) : '',
                        root: rawTitle ? utils.getTitleRoot(rawTitle) : '',
                        artists: variousArtists ? [] : utils.getArtistTokens(rawArtist),
                        variousArtists
                    };
                };

                const indexEntry = (meta, idx) => {
                    if (meta.id && !idToIndex.has(meta.id)) idToIndex.set(meta.id, idx);
                    if (meta.root) {
                        let bucket = rootBuckets.get(meta.root);
                        if (!bucket) { bucket = []; rootBuckets.set(meta.root, bucket); }
                        if (!bucket.includes(idx)) bucket.push(idx);
                    }
                    if (meta.clean) {
                        let bucket = cleanBuckets.get(meta.clean);
                        if (!bucket) { bucket = []; cleanBuckets.set(meta.clean, bucket); }
                        if (!bucket.includes(idx)) bucket.push(idx);
                    }
                };

                const matchesPrecomputed = (entryA, entryB) => {
                    if (entryA.isAlt !== entryB.isAlt) return false;
                    if (entryA.isAlt && entryA.altTag !== entryB.altTag) return false;
                    const durationMatches = entryA.dur === 0 || entryB.dur === 0 || Math.abs(entryA.dur - entryB.dur) <= 8;
                    const isExactTitle = Boolean(entryA.clean && entryB.clean && entryA.clean === entryB.clean);
                    const isRootMatch = durationMatches && Boolean(
                        entryA.root && entryB.root && entryA.root.length >= 3 && entryB.root.length >= 3 &&
                        (entryA.root === entryB.root || _hasRootPrefix(entryA.clean, entryB.root) || _hasRootPrefix(entryB.clean, entryA.root))
                    );
                    if (!isExactTitle && !isRootMatch) return false;
                    if (entryA.variousArtists || entryB.variousArtists) return isExactTitle && durationMatches;
                    if (!entryA.artists.length || !entryB.artists.length) return durationMatches;
                    const sharedArtist = entryA.artists.some((a) => entryB.artists.some((b) => a === b || a.includes(b) || b.includes(a)));
                    return sharedArtist && durationMatches;
                };

                for (let i = 0; i < songs.length; i++) {
                    const song = songs[i];
                    if (!song) continue;
                    if (typeof song === 'string') {
                        const strId = song.trim();
                        if (!strId || idToIndex.has(strId)) continue;
                        const newIdx = result.length;
                        result.push(strId);
                        entries.push({ id: strId, isAlt: false, altTag: '', dur: 0, clean: '', root: '', artists: [], variousArtists: false });
                        idToIndex.set(strId, newIdx);
                        continue;
                    }

                    const id = String(song.id || song.saavn_id || '');
                    let existingIndex = -1;

                    if (id && idToIndex.has(id)) {
                        existingIndex = idToIndex.get(id);
                    }

                    let meta = null;
                    if (existingIndex === -1 && (song.name || song.title)) {
                        meta = buildMeta(song);

                        const rootCandidates = meta.root ? rootBuckets.get(meta.root) : null;
                        if (rootCandidates) {
                            for (let j = 0; j < rootCandidates.length; j++) {
                                const idx = rootCandidates[j];
                                if (matchesPrecomputed(entries[idx], meta)) {
                                    existingIndex = idx;
                                    break;
                                }
                            }
                        }

                        if (existingIndex === -1 && meta.clean && meta.clean !== meta.root) {
                            const cleanCandidates = cleanBuckets.get(meta.clean);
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
                        const canonicalSong = utils.applyCanonicalArtwork(song);
                        result.push(canonicalSong);
                        const finalMeta = meta || buildMeta(canonicalSong);
                        entries.push(finalMeta);
                        indexEntry(finalMeta, newIdx);
                    } else {
                        const existing = result[existingIndex];
                        if (typeof existing === 'string') {
                            const canonicalSong = utils.applyCanonicalArtwork(song);
                            result[existingIndex] = canonicalSong;
                            const finalMeta = meta || buildMeta(canonicalSong);
                            entries[existingIndex] = finalMeta;
                            indexEntry(finalMeta, existingIndex);
                        } else {
                            const merged = utils.mergeDuplicateTracks(existing, song);
                            result[existingIndex] = merged;
                            const mergedMeta = buildMeta(merged);
                            entries[existingIndex] = mergedMeta;
                            indexEntry(mergedMeta, existingIndex);
                            if (id && !idToIndex.has(id)) idToIndex.set(id, existingIndex);
                        }
                    }
                }

                // Second pass: ensure all surviving songs have the latest canonical artwork discovered in this batch
                for (let i = 0; i < result.length; i++) {
                    if (result[i] && typeof result[i] === 'object') {
                        result[i] = utils.applyCanonicalArtwork(result[i]);
                    }
                }

                if (options && options.deprioritizeCompilations && result.length > 1) {
                    const originals = [];
                    const compilations = [];
                    for (let i = 0; i < result.length; i++) {
                        if (typeof result[i] === 'object' && utils.isCompilationRelease(result[i])) {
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
