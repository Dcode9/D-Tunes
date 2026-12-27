/* ============================================================
   D'Tunes — UiUi Liquid Glass Interactive Runtime (iOS only)
   Adapted from https://github.com/ktiays/UiUi (MIT License):
   - Spring (fromResponse, dampingRatio)
   - LiquidLensView (0.22s hang time, lift/lower responses)
   - TabBar (ContinuousSelection drag-to-scrub lens)
   - SegmentedControl (2pt inset, 0.4/0.85 tap & 0.2 drag spring)
   - SliderGlassVisualElement (12pt rubberband, lifted lens thumb)
   - FlexInteraction (touch-tracked specular light sheen)
   ============================================================ */
(function () {
    'use strict';
    if (typeof document === 'undefined' || !document.documentElement) return;
    if (document.documentElement.getAttribute('data-os') !== 'ios') return;

    const prefersReducedMotion = () =>
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const LENS_HANG_TIME_MS = 220; // LiquidLensView.cpp: lensHangTime = 0.22
    const SLIDER_STRETCH_LIMIT = 12; // SliderGlassVisualElement.cpp: stretchLimitPoints = 12.0
    const SLIDER_RUBBERBAND = 0.55; // SliderGlassVisualElement.cpp: rubberbandCoefficient = 0.55

    function clamp(v, min, max) {
        return Math.min(max, Math.max(min, v));
    }

    function rubberband(excess, limit, coeff) {
        if (!limit || excess <= 0) return 0;
        return limit * (1 - 1 / (coeff * (excess / limit) + 1));
    }

    // Damped harmonic spring matching UiUi's Spring::fromResponse(response, dampingRatio)
    class UiUiSpring {
        constructor(initial, response = 0.4, dampingRatio = 0.85) {
            this.value = initial;
            this.target = initial;
            this.velocity = 0;
            this.response = response;
            this.dampingRatio = dampingRatio;
        }
        retarget(target, response, dampingRatio) {
            this.target = target;
            if (typeof response === 'number') this.response = response;
            if (typeof dampingRatio === 'number') this.dampingRatio = dampingRatio;
            scheduleTick();
        }
        snap(value) {
            this.value = value;
            this.target = value;
            this.velocity = 0;
        }
        step(dt) {
            if (prefersReducedMotion()) {
                this.value = this.target;
                this.velocity = 0;
                return false;
            }
            const omega = (2 * Math.PI) / Math.max(0.05, this.response);
            const zeta = Math.max(0.05, this.dampingRatio);
            const displacement = this.value - this.target;
            // Semi-implicit Euler sub-steps keep stiff springs rock-solid even at 60Hz
            const steps = 4;
            const h = dt / steps;
            let x = displacement;
            let v = this.velocity;
            const k = omega * omega;
            const c = 2 * zeta * omega;
            for (let i = 0; i < steps; i++) {
                const a = -k * x - c * v;
                v += a * h;
                x += v * h;
            }
            this.value = this.target + x;
            this.velocity = v;
            if (Math.abs(x) < 0.0005 && Math.abs(v) < 0.002) {
                this.value = this.target;
                this.velocity = 0;
                return false;
            }
            return true;
        }
        isSettled() {
            return Math.abs(this.value - this.target) < 0.0005 && Math.abs(this.velocity) < 0.002;
        }
    }

    // Shared idle-pausing RAF loop (UiUi AnimationFrameLoop semantics)
    const updaters = new Set();
    let rafId = 0;
    let lastTs = 0;

    function tick(ts) {
        rafId = 0;
        const dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
        lastTs = ts;
        let active = false;
        updaters.forEach((fn) => {
            if (fn(dt)) active = true;
        });
        if (active) {
            rafId = window.requestAnimationFrame(tick);
        } else {
            lastTs = 0;
        }
    }

    function scheduleTick() {
        if (rafId || typeof window === 'undefined' || !window.requestAnimationFrame) return;
        rafId = window.requestAnimationFrame(tick);
    }

    // ---- 1. UiUi TabBar + Draggable LiquidLens ----
    function initTabBar() {
        const nav = document.getElementById('mobile-nav');
        const indicator = document.getElementById('mobile-nav-indicator');
        if (!nav || !indicator || nav.dataset.uiuiReady === '1') return;

        // Inject dedicated clipped capsule platter so blur stays razor-sharp while lifted lens overhangs
        const platter = document.createElement('span');
        platter.className = 'uiui-tabbar-platter';
        platter.setAttribute('aria-hidden', 'true');
        nav.insertBefore(platter, nav.firstChild);
        nav.dataset.uiuiReady = '1';

        const buttons = Array.from(nav.querySelectorAll('button[data-nav]'));
        const count = buttons.length || 4;
        const readIndex = () => {
            const raw = parseFloat(nav.style.getPropertyValue('--nav-index') || '0');
            return Number.isFinite(raw) ? clamp(raw, 0, count - 1) : 0;
        };

        const xSpring = new UiUiSpring(readIndex(), 0.27, 0.72);
        const liftSpring = new UiUiSpring(0, 0.25, 1.0);
        let dragging = false;
        let pointerId = null;
        let startX = 0;
        let didScrub = false;
        let hoveredIndex = null;
        let liftAt = 0;
        let lowerTimer = 0;

        function clearHover() {
            buttons.forEach((b) => b.classList.remove('is-lens-hovered'));
            hoveredIndex = null;
        }

        function setLifted(lifted) {
            if (lowerTimer) {
                clearTimeout(lowerTimer);
                lowerTimer = 0;
            }
            if (lifted) {
                liftAt = performance.now();
                indicator.classList.add('is-lifted');
                liftSpring.retarget(1, 0.25, 1.0);
            } else {
                const elapsed = performance.now() - liftAt;
                const delay = Math.max(0, LENS_HANG_TIME_MS - elapsed);
                const lower = () => {
                    lowerTimer = 0;
                    indicator.classList.remove('is-lifted');
                    liftSpring.retarget(0, 0.4, 1.0); // LiquidLensView.cpp lowering spring
                };
                if (delay > 0 && !prefersReducedMotion()) {
                    lowerTimer = setTimeout(lower, delay);
                } else {
                    lower();
                }
            }
        }

        function applyFrame() {
            const lift = clamp(liftSpring.value, 0, 1.25);
            const velStretch = clamp(Math.abs(xSpring.velocity) * 0.018, 0, 0.14);
            const sx = 1 + 0.14 * lift + velStretch;
            const sy = 1 + 0.26 * lift - velStretch * 0.28;
            indicator.style.setProperty('--uiui-lens-x', `${xSpring.value * 100}%`);
            indicator.style.setProperty('--uiui-lens-sx', sx.toFixed(4));
            indicator.style.setProperty('--uiui-lens-sy', sy.toFixed(4));
        }

        updaters.add((dt) => {
            const a = xSpring.step(dt);
            const b = liftSpring.step(dt);
            applyFrame();
            return a || b;
        });

        applyFrame();

        // Sync spring smoothly whenever ui.setMobileNavActive updates --nav-index
        const observer = new MutationObserver(() => {
            if (dragging) return;
            const target = readIndex();
            if (Math.abs(target - xSpring.target) > 0.01) {
                xSpring.retarget(target, 0.34, 0.78);
                setLifted(true);
                setTimeout(() => {
                    if (!dragging) setLifted(false);
                }, 140);
            }
        });
        observer.observe(nav, { attributes: true, attributeFilter: ['style'] });

        const indexFromClientX = (clientX) => {
            const rect = nav.getBoundingClientRect();
            const inner = Math.max(1, rect.width - 8);
            const rel = (clientX - rect.left - 4) / inner;
            return clamp(rel * count - 0.5, -0.06, count - 0.94);
        };

        nav.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            dragging = true;
            didScrub = false;
            pointerId = e.pointerId;
            startX = e.clientX;
            const pos = indexFromClientX(e.clientX);
            const nearest = clamp(Math.round(pos), 0, count - 1);
            hoveredIndex = nearest;
            buttons.forEach((b, i) => b.classList.toggle('is-lens-hovered', i === nearest));
            xSpring.retarget(nearest, 0.24, 0.8);
            setLifted(true);
        });

        nav.addEventListener('pointermove', (e) => {
            if (!dragging || e.pointerId !== pointerId) return;
            if (Math.abs(e.clientX - startX) > 6) {
                didScrub = true;
                if (nav.setPointerCapture) {
                    try { nav.setPointerCapture(pointerId); } catch (_) {}
                }
            }
            const pos = indexFromClientX(e.clientX);
            xSpring.retarget(pos, 0.14, 0.92);
            const nearest = clamp(Math.round(pos), 0, count - 1);
            if (nearest !== hoveredIndex) {
                hoveredIndex = nearest;
                buttons.forEach((b, i) => b.classList.toggle('is-lens-hovered', i === nearest));
            }
        });

        const endDrag = (e) => {
            if (!dragging || (e && e.pointerId !== undefined && e.pointerId !== pointerId)) return;
            const targetIdx = hoveredIndex !== null ? hoveredIndex : clamp(Math.round(xSpring.target), 0, count - 1);
            const scrubCommitted = didScrub;
            dragging = false;
            pointerId = null;
            didScrub = false;
            clearHover();
            xSpring.retarget(targetIdx, 0.34, 0.78);
            setLifted(false);
            if (scrubCommitted && buttons[targetIdx]) {
                buttons[targetIdx].click();
            }
        };

        nav.addEventListener('pointerup', endDrag);
        nav.addEventListener('pointercancel', endDrag);
        nav.addEventListener('lostpointercapture', endDrag);
    }

    // ---- 2. UiUi SegmentedControl + Draggable LiquidLens ----
    function initSegmentedControl(el) {
        if (!el || el.dataset.uiuiSeg === '1') return;
        const lens = document.createElement('span');
        lens.className = 'uiui-seg-lens';
        lens.setAttribute('aria-hidden', 'true');
        el.insertBefore(lens, el.firstChild);
        el.dataset.uiuiSeg = '1';

        const visibleButtons = () =>
            Array.from(el.querySelectorAll(':scope > button')).filter(
                (b) => !b.classList.contains('lyrics-unavailable') && getComputedStyle(b).display !== 'none'
            );

        const readVars = () => {
            const btns = visibleButtons();
            const count = Math.max(1, btns.length || parseFloat(getComputedStyle(el).getPropertyValue('--seg-count')) || 2);
            const activeIdx = btns.findIndex((b) => b.classList.contains('is-active') || b.classList.contains('active'));
            const styleIdx = parseFloat(el.style.getPropertyValue('--seg-index') || getComputedStyle(el).getPropertyValue('--seg-index'));
            const idx = activeIdx >= 0 ? activeIdx : (Number.isFinite(styleIdx) ? styleIdx : 0);
            el.style.setProperty('--seg-count', String(count));
            return { count, idx: clamp(idx, 0, count - 1) };
        };

        const init = readVars();
        const xSpring = new UiUiSpring(init.idx, 0.4, 0.85);
        const liftSpring = new UiUiSpring(0, 0.25, 1.0);
        let dragging = false;
        let pointerId = null;
        let startX = 0;
        let didDrag = false;
        let liftAt = 0;
        let lowerTimer = 0;

        function applyFrame() {
            const lift = clamp(liftSpring.value, 0, 1.2);
            const velStretch = clamp(Math.abs(xSpring.velocity) * 0.015, 0, 0.1);
            const sx = 1 + 0.10 * lift + velStretch;
            const sy = 1 + 0.22 * lift;
            lens.style.transform = `translate3d(${xSpring.value * 100}%, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
        }

        function setLifted(lifted) {
            if (lowerTimer) {
                clearTimeout(lowerTimer);
                lowerTimer = 0;
            }
            if (lifted) {
                liftAt = performance.now();
                lens.classList.add('is-lifted');
                liftSpring.retarget(1, 0.25, 1.0);
            } else {
                const delay = Math.max(0, LENS_HANG_TIME_MS - (performance.now() - liftAt));
                const lower = () => {
                    lowerTimer = 0;
                    lens.classList.remove('is-lifted');
                    liftSpring.retarget(0, 0.4, 1.0);
                };
                if (delay > 0 && !prefersReducedMotion()) lowerTimer = setTimeout(lower, delay);
                else lower();
            }
        }

        updaters.add((dt) => {
            const a = xSpring.step(dt);
            const b = liftSpring.step(dt);
            applyFrame();
            return a || b;
        });
        applyFrame();

        const obs = new MutationObserver(() => {
            if (dragging) return;
            const { idx } = readVars();
            if (Math.abs(idx - xSpring.target) > 0.01) {
                xSpring.retarget(idx, 0.4, 0.85); // SegmentedControl.cpp: centerResponse=0.4, damping=0.85
            }
        });
        obs.observe(el, { attributes: true, attributeFilter: ['style', 'class'], subtree: true });

        el.addEventListener('pointerdown', (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            dragging = true;
            didDrag = false;
            pointerId = e.pointerId;
            startX = e.clientX;
            setLifted(true);
        });

        el.addEventListener('pointermove', (e) => {
            if (!dragging || e.pointerId !== pointerId) return;
            if (Math.abs(e.clientX - startX) > 6) {
                didDrag = true;
                if (el.setPointerCapture) {
                    try { el.setPointerCapture(pointerId); } catch (_) {}
                }
            }
            if (!didDrag) return;
            const btns = visibleButtons();
            const count = btns.length || readVars().count;
            const rect = el.getBoundingClientRect();
            const inner = Math.max(1, rect.width - 4);
            const pos = clamp(((e.clientX - rect.left - 2) / inner) * count - 0.5, 0, count - 1);
            xSpring.retarget(pos, 0.2, 1.0); // SegmentedControl.cpp: draggedCenterResponse=0.2
        });

        const end = (e) => {
            if (!dragging || (e && e.pointerId !== undefined && e.pointerId !== pointerId)) return;
            const wasDrag = didDrag;
            dragging = false;
            pointerId = null;
            didDrag = false;
            const btns = visibleButtons();
            const count = btns.length || readVars().count;
            if (wasDrag && btns.length) {
                const idx = clamp(Math.round(xSpring.target), 0, count - 1);
                xSpring.retarget(idx, 0.4, 0.85);
                if (btns[idx]) btns[idx].click();
            } else {
                xSpring.retarget(readVars().idx, 0.4, 0.85);
            }
            setLifted(false);
        };

        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', end);
        el.addEventListener('lostpointercapture', end);
    }

    // ---- 3. UiUi Slider (SliderGlassVisualElement) ----
    function initGlassSlider(containerId, inputId, markerId) {
        const container = document.getElementById(containerId);
        const input = document.getElementById(inputId);
        const marker = document.getElementById(markerId);
        if (!container || !input || container.dataset.uiuiSlider === '1') return;

        container.classList.add('uiui-slider-host');
        container.dataset.uiuiSlider = '1';

        const lens = document.createElement('span');
        lens.className = 'uiui-slider-lens';
        lens.setAttribute('aria-hidden', 'true');
        container.appendChild(lens);

        let lifting = false;
        let liftAt = 0;
        let lowerTimer = 0;

        const syncPct = () => {
            if (marker && marker.style.left) {
                lens.style.setProperty('--uiui-thumb-pct', marker.style.left);
                return;
            }
            const min = parseFloat(input.min) || 0;
            const max = parseFloat(input.max) || 100;
            const val = parseFloat(input.value) || 0;
            const pct = max > min ? clamp(((val - min) / (max - min)) * 100, 0, 100) : 0;
            lens.style.setProperty('--uiui-thumb-pct', `${pct}%`);
        };

        const setLifted = (on) => {
            if (lowerTimer) {
                clearTimeout(lowerTimer);
                lowerTimer = 0;
            }
            if (on) {
                lifting = true;
                liftAt = performance.now();
                lens.classList.add('is-lifted');
            } else {
                lifting = false;
                lens.style.setProperty('--uiui-rubber', '0px');
                const delay = Math.max(0, LENS_HANG_TIME_MS - (performance.now() - liftAt));
                const lower = () => {
                    lowerTimer = 0;
                    lens.classList.remove('is-lifted');
                };
                if (delay > 0 && !prefersReducedMotion()) lowerTimer = setTimeout(lower, delay);
                else lower();
            }
        };

        syncPct();
        if (marker) {
            const obs = new MutationObserver(syncPct);
            obs.observe(marker, { attributes: true, attributeFilter: ['style'] });
        }
        input.addEventListener('input', syncPct);
        input.addEventListener('change', syncPct);
        input.addEventListener('pointerdown', () => {
            syncPct();
            setLifted(true);
        });
        input.addEventListener('pointermove', (e) => {
            if (!lifting) return;
            const rect = container.getBoundingClientRect();
            if (e.clientX < rect.left) {
                const shift = -rubberband(rect.left - e.clientX, SLIDER_STRETCH_LIMIT, SLIDER_RUBBERBAND);
                lens.style.setProperty('--uiui-rubber', `${shift.toFixed(2)}px`);
            } else if (e.clientX > rect.right) {
                const shift = rubberband(e.clientX - rect.right, SLIDER_STRETCH_LIMIT, SLIDER_RUBBERBAND);
                lens.style.setProperty('--uiui-rubber', `${shift.toFixed(2)}px`);
            } else {
                lens.style.setProperty('--uiui-rubber', '0px');
            }
        });
        const release = () => setLifted(false);
        input.addEventListener('pointerup', release);
        input.addEventListener('pointercancel', release);
        window.addEventListener('pointerup', () => {
            if (lifting) release();
        });
    }

    // ---- 4. UiUi FlexInteraction Touch-Tracked Specular Glow ----
    function initFlexGlow() {
        const SELECTOR =
            '#info-island, .mobile-player-header > button, .pl-card, .recent-search-pill, #btn-play, #context-menu button, #profile-dropdown button, #dverse-header-auth-button, .top-nav-btn';
        let activeEl = null;

        const update = (el, clientX, clientY) => {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) return;
            el.style.setProperty('--uiui-glow-x', `${(clientX - r.left).toFixed(1)}px`);
            el.style.setProperty('--uiui-glow-y', `${(clientY - r.top).toFixed(1)}px`);
        };

        document.addEventListener(
            'pointerdown',
            (e) => {
                const target = e.target && e.target.closest ? e.target.closest(SELECTOR) : null;
                if (!target) return;
                if (activeEl && activeEl !== target) activeEl.classList.remove('uiui-flex-active');
                activeEl = target;
                activeEl.classList.add('uiui-flex-active');
                update(activeEl, e.clientX, e.clientY);
            },
            { passive: true }
        );

        document.addEventListener(
            'pointermove',
            (e) => {
                if (!activeEl) return;
                update(activeEl, e.clientX, e.clientY);
            },
            { passive: true }
        );

        const clear = () => {
            if (!activeEl) return;
            activeEl.classList.remove('uiui-flex-active');
            activeEl = null;
        };
        document.addEventListener('pointerup', clear, { passive: true });
        document.addEventListener('pointercancel', clear, { passive: true });
    }

    // ---- 5. Adaptive Tint Sync (tracks album-art theme-color changes) ----
    function initAdaptiveTint() {
        const meta = document.querySelector('meta[name="theme-color"]');
        if (!meta) return;

        const hexToHsl = (hex) => {
            const clean = String(hex || '').replace('#', '').trim();
            if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
            const r = parseInt(clean.slice(0, 2), 16) / 255;
            const g = parseInt(clean.slice(2, 4), 16) / 255;
            const b = parseInt(clean.slice(4, 6), 16) / 255;
            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const l = (max + min) / 2;
            let h = 0;
            let s = 0;
            if (max !== min) {
                const d = max - min;
                s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
                if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
                else if (max === g) h = (b - r) / d + 2;
                else h = (r - g) / d + 4;
                h *= 60;
            }
            return { h, s, l };
        };

        const applyTint = () => {
            const hsl = hexToHsl(meta.content);
            if (!hsl || hsl.l < 0.08 || hsl.s < 0.14) {
                document.documentElement.style.setProperty('--uiui-tint', '#40b8ff');
                return;
            }
            // Keep adaptive tint luminous & legible on dark Liquid Glass surfaces
            const s = Math.round(clamp(hsl.s * 100, 62, 92));
            const l = Math.round(clamp(hsl.l * 100, 62, 74));
            document.documentElement.style.setProperty('--uiui-tint', `hsl(${Math.round(hsl.h)}, ${s}%, ${l}%)`);
        };

        applyTint();
        const obs = new MutationObserver(applyTint);
        obs.observe(meta, { attributes: true, attributeFilter: ['content'] });
    }

    // ---- 6. Portal #profile-dropdown out of header (prevents overflow:hidden clip & unlocks live blur) ----
    function portalProfileDropdown() {
        const dd = document.getElementById('profile-dropdown');
        if (dd && document.body && dd.parentElement !== document.body) {
            document.body.appendChild(dd);
        }
    }

    function boot() {
        portalProfileDropdown();
        initTabBar();
        document.querySelectorAll('.segmented-tabs').forEach(initSegmentedControl);
        initGlassSlider('seek-bar-container', 'seek-bar', 'seek-edge-marker');
        initGlassSlider('volume-slider-container', 'volume-slider', 'volume-edge-marker');
        initFlexGlow();
        initAdaptiveTint();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
