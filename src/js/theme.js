        // ============================================
        // DYNAMIC PALETTE & AMBIENT THEME
        // ============================================
        const THEME_COLOR_CACHE_MAX = 100;
        const _themeColorCache = new Map();
        let _themeCanvas = null;
        let _themeCtx = null;
        let _lastAppliedThemeSrc = null;

        function updateThemeColor(hexOrRgb) {
            let meta = document.querySelector('meta[name="theme-color"]');
            if (!meta) {
                meta = document.createElement('meta');
                meta.name = 'theme-color';
                document.head.appendChild(meta);
            }
            meta.content = hexOrRgb || '#050505';
        }

        function _extractDominantColorCanvas(imgEl) {
            if (!imgEl || !imgEl.complete || !imgEl.naturalWidth) return null;
            try {
                if (!_themeCanvas) {
                    _themeCanvas = document.createElement('canvas');
                    _themeCanvas.width = 24;
                    _themeCanvas.height = 24;
                    _themeCtx = _themeCanvas.getContext('2d', { willReadFrequently: true });
                }
                if (!_themeCtx) return null;
                _themeCtx.clearRect(0, 0, 24, 24);
                _themeCtx.drawImage(imgEl, 0, 0, 24, 24);
                const data = _themeCtx.getImageData(0, 0, 24, 24).data;

                let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
                let rAll = 0, gAll = 0, bAll = 0, cAll = 0;

                for (let i = 0; i < data.length; i += 4) {
                    const a = data[i + 3];
                    if (a < 128) continue;
                    const r = data[i], g = data[i + 1], b = data[i + 2];
                    rAll += r; gAll += g; bAll += b; cAll++;

                    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
                    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
                    const lum = (max + min) * 0.5;
                    // Skip near-black and near-white pixels for vibrant dominant color
                    if (lum < 22 || lum > 238) continue;
                    const sat = max === 0 ? 0 : (max - min) / max;
                    const weight = 0.25 + sat * 1.75;
                    rSum += r * weight;
                    gSum += g * weight;
                    bSum += b * weight;
                    wSum += weight;
                }

                if (wSum > 0) {
                    return [
                        Math.round(rSum / wSum),
                        Math.round(gSum / wSum),
                        Math.round(bSum / wSum)
                    ];
                }
                if (cAll > 0) {
                    return [
                        Math.round(rAll / cAll),
                        Math.round(gAll / cAll),
                        Math.round(bAll / cAll)
                    ];
                }
            } catch (_) {
                // Tainted canvas (CORS) or unavailable 2D context
            }
            return null;
        }

        function _cacheThemeColor(key, color) {
            if (!key || !color) return;
            if (_themeColorCache.has(key)) _themeColorCache.delete(key);
            _themeColorCache.set(key, color);
            while (_themeColorCache.size > THEME_COLOR_CACHE_MAX) {
                const oldest = _themeColorCache.keys().next().value;
                if (oldest === undefined) break;
                _themeColorCache.delete(oldest);
            }
        }

        function applyDynamicTrackTheme(imgEl) {
            if (!imgEl) return;
            try {
                const imgUrl = imgEl.currentSrc || imgEl.src || '';
                if (imgUrl && imgUrl === _lastAppliedThemeSrc) return;

                let color = [124, 192, 255]; // default icy blue (#7cc0ff)
                let extracted = imgUrl ? _themeColorCache.get(imgUrl) : null;

                if (extracted) {
                    // Refresh LRU order
                    _themeColorCache.delete(imgUrl);
                    _themeColorCache.set(imgUrl, extracted);
                    color = extracted;
                } else if (imgEl.complete && imgEl.naturalWidth > 0) {
                    extracted = _extractDominantColorCanvas(imgEl);
                    if (!extracted && typeof ColorThief !== 'undefined') {
                        try {
                            const thief = new ColorThief();
                            const ct = thief.getColor(imgEl);
                            if (ct && ct.length === 3) extracted = ct;
                        } catch (_) {}
                    }
                    if (extracted && extracted.length === 3) {
                        color = extracted;
                        if (imgUrl) _cacheThemeColor(imgUrl, color);
                    }
                }

                if (imgUrl && imgEl.complete && imgEl.naturalWidth > 0) {
                    _lastAppliedThemeSrc = imgUrl;
                }

                const rgbStr = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
                const hexStr = `#${color.map(x => Math.min(255, Math.max(0, x)).toString(16).padStart(2, '0')).join('')}`;
                document.documentElement.style.setProperty('--album-art-gradient', `conic-gradient(from 0deg, ${rgbStr}, #050505, ${rgbStr})`);

                const bgPlaying = document.getElementById('background-playing');
                if (bgPlaying) {
                    const isHidden = bgPlaying.style.display === 'none' ||
                        (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && window.getComputedStyle(bgPlaying).display === 'none');
                    if (!isHidden) {
                        bgPlaying.style.background = `radial-gradient(ellipse at 80% 90%, rgba(${color[0]}, ${color[1]}, ${color[2]}, 0.32) 0%, rgba(5,5,5,0) 70%), radial-gradient(ellipse at 20% 20%, rgba(${color[0]}, ${color[1]}, ${color[2]}, 0.18) 0%, rgba(5,5,5,0) 65%)`;
                        bgPlaying.style.opacity = '1';
                    }
                }

                const lyricsGlow = document.getElementById('lyrics-modal-glow');
                if (lyricsGlow) {
                    lyricsGlow.style.backgroundColor = rgbStr;
                }

                updateThemeColor(hexStr);
            } catch (_) {}
        }

        const theme = {
            updateThemeColor,
            applyDynamicTrackTheme,
            updateFromImage: applyDynamicTrackTheme,
            colorCache: _themeColorCache
        };
        if (typeof window !== 'undefined') window.theme = theme;
