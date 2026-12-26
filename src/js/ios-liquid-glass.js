/* ==========================================================================
   D'Tunes iOS Liquid Glass Interactions & Optics (ktiays/UiUi + IPR)
   Exclusively active on html[data-os="ios"] (real iOS & ?ios-glass preview).
   Zero global side effects, listeners, or DOM mutations on Android / Desktop.
   ========================================================================== */
(function () {
    'use strict';

    // Strict OS gate: first executable check.
    if (typeof document === 'undefined' || document.documentElement.getAttribute('data-os') !== 'ios') {
        return;
    }

    if (window.__dtunesIosGlassInitialized) return;
    window.__dtunesIosGlassInitialized = true;

    const VERSION = '1.0.0';
    const docEl = document.documentElement;
    const TWO_PI = Math.PI * 2;
    const LENS_HANG_MS = 165;
    const DRAG_THRESHOLD_PX = 6;
    const RUBBER_LIMIT_PX = 12;
    const RUBBER_COEFF = 0.55;
    const SWITCH_BOUNCE_MS = 220;

    // ----------------------------------------------------------------------
    // 1. Media Preferences (dynamic listeners)
    // ----------------------------------------------------------------------
    const mqlReducedMotion = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const mqlReducedTransparency = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-transparency: reduce)')
        : null;
    const mqlFinePointer = typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: fine)')
        : null;

    let reducedMotion = Boolean(mqlReducedMotion && mqlReducedMotion.matches);
    let reducedTransparency = Boolean(mqlReducedTransparency && mqlReducedTransparency.matches);
    let hasFinePointer = Boolean(mqlFinePointer && mqlFinePointer.matches);

    const bindMediaChange = (mql, fn) => {
        if (!mql) return;
        if (typeof mql.addEventListener === 'function') {
            mql.addEventListener('change', fn);
        } else if (typeof mql.addListener === 'function') {
            mql.addListener(fn);
        }
    };

    const fireHaptic = (kind) => {
        try {
            if (typeof window.haptic === 'function') {
                window.haptic(kind);
            }
        } catch (_) {
            // Haptics unavailable or blocked
        }
    };

    const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);

    // Exact UiUi rubber-band curve (Switch / SegmentedControl / TabBar / ScrollPhysics)
    const rubberBand = (raw, min, max, limit = RUBBER_LIMIT_PX, coeff = RUBBER_COEFF) => {
        if (raw < min) {
            const d = min - raw;
            return min - limit * (1 - 1 / ((d / limit) * coeff + 1));
        }
        if (raw > max) {
            const d = raw - max;
            return max + limit * (1 - 1 / ((d / limit) * coeff + 1));
        }
        return raw;
    };

    // ----------------------------------------------------------------------
    // 2. Exact uiui::Spring Analytical Solver (Spring.h / Spring.cpp)
    // ----------------------------------------------------------------------
    const makeSpring = (omegaD, gamma, mass = 1) => {
        const m = mass > 0 ? mass : 1;
        const stiffness = m * (omegaD * Math.abs(omegaD) + gamma * gamma);
        return {
            omegaD,
            gamma,
            mass: m,
            stiffness,
            damping: 2 * gamma * m,
            response: Math.sqrt(gamma * gamma + omegaD * Math.abs(omegaD)) > 0
                ? TWO_PI / Math.sqrt(gamma * gamma + omegaD * Math.abs(omegaD))
                : 0,
            dampingRatio: Math.sqrt(gamma * gamma + omegaD * Math.abs(omegaD)) > 0
                ? gamma / Math.sqrt(gamma * gamma + omegaD * Math.abs(omegaD))
                : 1,
        };
    };

    // Spring(duration, bounce) -> Spring.cpp:35-55
    const springCreate = (duration = 0.5, bounce = 0) => {
        const d = Math.max(1e-4, duration);
        let zeta;
        if (bounce === 0) {
            zeta = 1;
        } else if (bounce > 0 && bounce <= 1) {
            zeta = 1 - bounce;
        } else if (bounce > 1) {
            zeta = 0;
        } else if (bounce > -1 && bounce < 0) {
            zeta = 1 / (bounce + 1);
        } else {
            // Very large overdamped approximation
            zeta = 1e3;
        }
        if (Math.abs(zeta - 1) < 1e-6) {
            return makeSpring(0, TWO_PI / d, 1);
        }
        const factor = zeta <= 1 ? TWO_PI : -TWO_PI;
        const omegaD = (Math.sqrt(Math.abs(1 - zeta * zeta)) * factor) / d;
        const gamma = (zeta * TWO_PI) / d;
        return makeSpring(omegaD, gamma, 1);
    };

    // Spring::fromResponse(response, dampingRatio) -> Spring.cpp:60-67
    const springFromResponse = (response, dampingRatio = 1) => {
        const r = Math.max(1e-4, response);
        const zeta = Math.max(0, dampingRatio);
        if (Math.abs(zeta - 1) < 1e-6) {
            return makeSpring(0, TWO_PI / r, 1);
        }
        const factor = zeta > 1 ? -TWO_PI : TWO_PI;
        const omegaD = (factor * Math.sqrt(Math.abs(1 - zeta * zeta))) / r;
        const gamma = (TWO_PI * zeta) / r;
        return makeSpring(omegaD, gamma, 1);
    };

    // Spring::fromPhysical(mass, stiffness, damping, allowOverdamping) -> Spring.cpp:69-77
    const springFromPhysical = (mass = 1, stiffness = 100, damping = 20, allowOverdamping = false) => {
        const m = Math.max(1e-6, mass);
        const k = Math.max(0, stiffness);
        const c = Math.max(0, damping);
        const omega0 = Math.sqrt(k / m);
        const gamma = c / (2 * m);
        if (gamma > omega0 && !allowOverdamping) {
            return makeSpring(0, omega0, m);
        }
        if (Math.abs(gamma - omega0) < 1e-6) {
            return makeSpring(0, omega0, m);
        }
        if (gamma < omega0) {
            return makeSpring(Math.sqrt(omega0 * omega0 - gamma * gamma), gamma, m);
        }
        return makeSpring(-Math.sqrt(gamma * gamma - omega0 * omega0), gamma, m);
    };

    // Spring::fromSettlingDuration(settlingDuration, dampingRatio, epsilon) -> Spring.cpp:79-122
    const springFromSettlingDuration = (settlingDuration, dampingRatio = 1, epsilon = 0.001) => {
        const T = Math.max(1e-4, settlingDuration);
        const zeta = Math.max(1e-4, dampingRatio);
        const eps = clamp(epsilon, 1e-9, 0.5);
        if (zeta < 1 - 1e-6) {
            const s = Math.sqrt(1 - zeta * zeta);
            const omega = Math.max(1e-6, -Math.log(Math.min(eps * s, 1 - 1e-12)) / (zeta * T));
            return makeSpring(omega * s, omega * zeta, 1);
        }
        if (Math.abs(zeta - 1) <= 1e-6) {
            // Bisect (1 + u) * exp(-u) = eps
            let lo = 0;
            let hi = 24;
            for (let i = 0; i < 48; i++) {
                const mid = 0.5 * (lo + hi);
                if ((1 + mid) * Math.exp(-mid) > eps) lo = mid;
                else hi = mid;
            }
            const u = 0.5 * (lo + hi);
            return makeSpring(0, u / T, 1);
        }
        // Overdamped fallback: bisect dominant slow-root decay
        const s = Math.sqrt(zeta * zeta - 1);
        const slowFactor = zeta - s;
        const omega = Math.max(1e-6, -Math.log(eps) / (slowFactor * T));
        return makeSpring(-omega * s, omega * zeta, 1);
    };

    /**
     * Exact closed-form analytical spring step.
     * Mutates and returns `state` ({ value, velocity }).
     * Matches uiui::Spring analytical displacement for underdamped / critical / overdamped.
     */
    const springStep = (spring, state, target, dt) => {
        const t = clamp(dt, 0, 0.064);
        if (t === 0) return state;

        const x = state.value - target; // offset from equilibrium
        const v = state.velocity;
        const omegaD = spring.omegaD;
        const gamma = spring.gamma;

        if (Math.abs(omegaD) < 1e-6) {
            // Critically damped
            const e = Math.exp(-gamma * t);
            const c1 = x;
            const c2 = v + gamma * x;
            const nx = e * (c1 + c2 * t);
            const nv = e * (c2 - gamma * (c1 + c2 * t));
            state.value = target + nx;
            state.velocity = nv;
        } else if (omegaD > 0) {
            // Underdamped
            const e = Math.exp(-gamma * t);
            const s = Math.sin(omegaD * t);
            const c = Math.cos(omegaD * t);
            const c1 = x;
            const c2 = (v + gamma * x) / omegaD;
            const nx = e * (c1 * c + c2 * s);
            const nv = e * ((c2 * omegaD - c1 * gamma) * c - (c1 * omegaD + c2 * gamma) * s);
            state.value = target + nx;
            state.velocity = nv;
        } else {
            // Overdamped: omegaD = -sqrt(gamma^2 - omega0^2)
            const w = -omegaD;
            const slow = w - gamma;   // -omegaD - gamma (less negative)
            const fast = -w - gamma;  //  omegaD - gamma (more negative)
            const e1 = Math.exp(slow * t);
            const e2 = Math.exp(fast * t);
            const c1 = (v - fast * x) / (2 * w);
            const c2 = x - c1;
            const nx = c1 * e1 + c2 * e2;
            const nv = c1 * slow * e1 + c2 * fast * e2;
            state.value = target + nx;
            state.velocity = nv;
        }

        return state;
    };

    const isSpringSettled = (state, target, valueTol = 0.5, velTol = 4) => (
        Math.abs(state.value - target) <= valueTol && Math.abs(state.velocity) <= velTol
    );

    const SPRING_PRESETS = Object.freeze({
        tabTrack: Object.freeze(springFromResponse(0.2, 0.85)),
        tabSettle: Object.freeze(springFromResponse(0.4, 0.85)),
        lensLift: Object.freeze(springFromResponse(0.25, 1.0)),
        lensLower: Object.freeze(springFromResponse(0.4, 1.0)),
        flexPress: Object.freeze(springCreate(0.5, 0.15)), // UiUi Spring::snappy()
        sheetSettle: Object.freeze(springFromResponse(0.4, 0.88)),
    });

    // ----------------------------------------------------------------------
    // 3. Single Shared rAF Loop (stops completely when idle!)
    // ----------------------------------------------------------------------
    const activeTasks = new Set();
    let rafId = null;
    let lastFrameTime = 0;

    const runLoop = (now) => {
        const dt = lastFrameTime > 0 ? clamp((now - lastFrameTime) / 1000, 0.001, 0.05) : 1 / 60;
        lastFrameTime = now;

        const snapshot = Array.from(activeTasks);
        for (let i = 0; i < snapshot.length; i++) {
            const task = snapshot[i];
            if (!activeTasks.has(task)) continue;
            let keepAlive = false;
            try {
                keepAlive = Boolean(task(dt, now));
            } catch (_) {
                keepAlive = false;
            }
            if (!keepAlive) {
                activeTasks.delete(task);
            }
        }

        if (activeTasks.size > 0) {
            rafId = requestAnimationFrame(runLoop);
        } else {
            rafId = null;
            lastFrameTime = 0;
        }
    };

    const scheduleTask = (task) => {
        activeTasks.add(task);
        if (rafId === null) {
            lastFrameTime = 0;
            rafId = requestAnimationFrame(runLoop);
        }
    };

    const cancelTask = (task) => {
        activeTasks.delete(task);
        if (activeTasks.size === 0 && rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
            lastFrameTime = 0;
        }
    };

    // ----------------------------------------------------------------------
    // 4. Haptics Cover Neutralization (for scrubbed TabBar & Segmented Tabs)
    // ----------------------------------------------------------------------
    const neutralizeHapticCovers = (root) => {
        if (!root) return;
        const buttons = root.querySelectorAll('button');
        for (let i = 0; i < buttons.length; i++) {
            const btn = buttons[i];
            if (btn.getAttribute('data-haptic') !== 'none') {
                btn.setAttribute('data-haptic', 'none');
            }
            const covers = btn.querySelectorAll(':scope > label[data-haptic-cover]');
            for (let j = 0; j < covers.length; j++) {
                covers[j].remove();
            }
        }
    };

    // ----------------------------------------------------------------------
    // 5. LiquidLens Drag-Scrubbing (TabBar #mobile-nav & SegmentedControls)
    // ----------------------------------------------------------------------
    const lensControllers = [];

    const isTabUsable = (btn) => {
        if (!btn) return false;
        if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
        if (btn.classList.contains('lyrics-unavailable') || btn.classList.contains('hidden')) return false;
        const style = window.getComputedStyle(btn);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
            return false;
        }
        const rect = btn.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    };

    const getButtonIndexFallback = (container, buttons) => {
        for (let i = 0; i < buttons.length; i++) {
            const b = buttons[i];
            if (
                b.classList.contains('is-active')
                || b.classList.contains('active')
                || b.getAttribute('aria-selected') === 'true'
            ) {
                return i;
            }
        }
        const varName = container.id === 'mobile-nav' ? '--nav-index' : '--seg-index';
        const raw = parseFloat(container.style.getPropertyValue(varName) || '0');
        if (Number.isFinite(raw)) {
            return clamp(Math.round(raw), 0, Math.max(0, buttons.length - 1));
        }
        return 0;
    };

    const findNearestTabIndex = (clientX, rects) => {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < rects.length; i++) {
            const r = rects[i];
            if (clientX >= r.left && clientX <= r.right) {
                return i;
            }
            const center = r.left + r.width * 0.5;
            const d = Math.abs(clientX - center);
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    };

    const createLensScrubber = (container, options) => {
        if (!container || container.__uiuiLensBound) return null;
        container.__uiuiLensBound = true;

        const isNav = options.mode === 'nav';
        const isPillWidth = options.mode === 'pill-width';
        const indicator = options.indicatorSelector
            ? container.querySelector(options.indicatorSelector)
            : null;

        let activePointerId = null;
        let startX = 0;
        let startY = 0;
        let pointerDownTime = 0;
        let dragging = false;
        let dispatchingClick = false;
        let suppressClickUntil = 0;
        let anchorOffset = 0;
        let initialIdx = 0;
        let hoverIdx = 0;
        let buttons = [];
        let rects = [];
        let slotOffsets = [];
        let slotWidths = [];
        let slot0CenterX = 0;
        let slotWidth = 1;
        let maxOffset = 0;
        let minOffset = 0;
        let hangTimer = null;
        let settling = false;
        let springMode = 'track';

        const posState = { value: 0, velocity: 0 };
        const widthState = { value: 0, velocity: 0 };
        let posTarget = 0;
        let widthTarget = 0;

        const savedInline = {
            segIndex: null,
            pillX: null,
            pillW: null,
        };

        const captureSavedInline = () => {
            savedInline.segIndex = container.style.getPropertyValue('--seg-index');
            savedInline.pillX = container.style.getPropertyValue('--pill-x');
            savedInline.pillW = container.style.getPropertyValue('--pill-w');
        };

        const clearHoverClasses = () => {
            container.removeAttribute('data-hover-tab');
            const marked = container.querySelectorAll('.uiui-lens-over');
            for (let i = 0; i < marked.length; i++) {
                marked[i].classList.remove('uiui-lens-over');
            }
        };

        const applyLensVisual = (x, w) => {
            container.style.setProperty('--uiui-lens-x', `${x.toFixed(2)}px`);
            if (isNav) {
                if (indicator) {
                    indicator.style.transition = 'none';
                }
            } else if (isPillWidth) {
                const widthPx = `${Math.max(12, w).toFixed(2)}px`;
                container.style.setProperty('--pill-x', `${x.toFixed(2)}px`);
                container.style.setProperty('--pill-w', widthPx);
                container.style.setProperty('--uiui-lens-w', widthPx);
            } else if (slotWidth > 0) {
                container.style.setProperty('--seg-index', (x / slotWidth).toFixed(4));
            }
        };

        const finalizeRelease = (didSwitch) => {
            if (hangTimer !== null) {
                clearTimeout(hangTimer);
                hangTimer = null;
            }
            cancelTask(tickLens);
            settling = false;
            dragging = false;
            activePointerId = null;

            container.classList.remove('uiui-lens-lifted', 'uiui-lens-tracking');
            container.style.removeProperty('--uiui-lens-x');
            container.style.removeProperty('--uiui-lens-w');
            clearHoverClasses();

            if (isNav && indicator) {
                indicator.style.transition = '';
            }

            if (!isNav && !didSwitch) {
                // Restore original inline vars if user didn't change tabs
                if (isPillWidth) {
                    if (savedInline.pillX) container.style.setProperty('--pill-x', savedInline.pillX);
                    else container.style.removeProperty('--pill-x');
                    if (savedInline.pillW) container.style.setProperty('--pill-w', savedInline.pillW);
                    else container.style.removeProperty('--pill-w');
                } else if (savedInline.segIndex) {
                    container.style.setProperty('--seg-index', savedInline.segIndex);
                } else {
                    const activeIdx = getButtonIndexFallback(container, buttons);
                    container.style.setProperty('--seg-index', String(activeIdx));
                }
            } else if (!isNav && didSwitch && !isPillWidth) {
                // Snap back to clean integer index written by click handler
                const activeIdx = getButtonIndexFallback(container, buttons);
                container.style.setProperty('--seg-index', String(activeIdx));
            }
        };

        let switchedOnRelease = false;

        const finishWhenHung = () => {
            const elapsed = performance.now() - pointerDownTime;
            const remaining = reducedMotion ? 0 : Math.max(0, LENS_HANG_MS - elapsed);
            if (remaining <= 0) {
                finalizeRelease(switchedOnRelease);
                return;
            }
            if (hangTimer !== null) clearTimeout(hangTimer);
            hangTimer = setTimeout(() => {
                hangTimer = null;
                if (activePointerId === null) {
                    finalizeRelease(switchedOnRelease);
                }
            }, remaining);
        };

        const tickLens = (dt) => {
            if (reducedMotion) {
                posState.value = posTarget;
                posState.velocity = 0;
                widthState.value = widthTarget;
                widthState.velocity = 0;
                applyLensVisual(posState.value, widthState.value);
                if (settling) {
                    finishWhenHung();
                }
                return false;
            }

            const spring = springMode === 'track' ? SPRING_PRESETS.tabTrack : SPRING_PRESETS.tabSettle;
            springStep(spring, posState, posTarget, dt);
            if (isPillWidth) {
                springStep(spring, widthState, widthTarget, dt);
            }
            applyLensVisual(posState.value, widthState.value);

            const posDone = isSpringSettled(posState, posTarget, 0.55, 4.5);
            const widthDone = !isPillWidth || isSpringSettled(widthState, widthTarget, 0.55, 4.5);

            if (posDone && widthDone) {
                posState.value = posTarget;
                posState.velocity = 0;
                widthState.value = widthTarget;
                widthState.velocity = 0;
                applyLensVisual(posState.value, widthState.value);
                if (settling) {
                    finishWhenHung();
                }
                return false;
            }
            return true;
        };

        const updateHoverIndex = (nextIdx, emitHaptic) => {
            if (nextIdx === hoverIdx && container.hasAttribute('data-hover-tab')) return;
            hoverIdx = nextIdx;
            const targetBtn = buttons[nextIdx];
            const hoverKey = targetBtn
                ? (targetBtn.dataset.nav || targetBtn.id || String(nextIdx))
                : String(nextIdx);
            container.setAttribute('data-hover-tab', hoverKey);
            for (let i = 0; i < buttons.length; i++) {
                buttons[i].classList.toggle('uiui-lens-over', i === nextIdx);
            }
            if (emitHaptic) {
                fireHaptic('select');
            }
        };

        const measure = () => {
            neutralizeHapticCovers(container);
            const rawBtns = Array.from(container.querySelectorAll(':scope > button'));
            buttons = rawBtns.filter(isTabUsable);
            if (buttons.length < 2) return false;

            const containerRect = container.getBoundingClientRect();
            rects = buttons.map((b) => b.getBoundingClientRect());
            slotWidths = rects.map((r) => r.width);

            if (isPillWidth) {
                // Match styles.css:1307-1309 (left: 0; translateX(--pill-x))
                slotOffsets = buttons.map((b, i) => (
                    Number.isFinite(b.offsetLeft) ? b.offsetLeft : rects[i].left - containerRect.left
                ));
                minOffset = slotOffsets[0];
                maxOffset = slotOffsets[slotOffsets.length - 1];
                slotWidth = Math.max(1, slotWidths[0]);
                slot0CenterX = rects[0].left + rects[0].width * 0.5;
            } else {
                // Indicator origin is slot 0 left edge
                slotOffsets = rects.map((r) => r.left - rects[0].left);
                slotWidth = buttons.length > 1
                    ? Math.max(1, (rects[buttons.length - 1].left - rects[0].left) / (buttons.length - 1))
                    : Math.max(1, rects[0].width);
                minOffset = 0;
                maxOffset = slotOffsets[slotOffsets.length - 1];
                slot0CenterX = rects[0].left + rects[0].width * 0.5;
            }
            return true;
        };

        const onPointerDown = (e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            if (activePointerId !== null) return;
            if (!measure()) return;

            const hitBtn = e.target.closest ? e.target.closest('button') : null;
            if (hitBtn && !isTabUsable(hitBtn)) return;

            if (hangTimer !== null) {
                clearTimeout(hangTimer);
                hangTimer = null;
            }

            captureSavedInline();
            activePointerId = e.pointerId;
            startX = e.clientX;
            startY = e.clientY;
            pointerDownTime = performance.now();
            dragging = false;
            settling = false;
            switchedOnRelease = false;
            springMode = 'track';

            initialIdx = getButtonIndexFallback(container, buttons);
            const touchedIdx = hitBtn ? Math.max(0, buttons.indexOf(hitBtn)) : findNearestTabIndex(e.clientX, rects);
            hoverIdx = touchedIdx;

            const touchedCenter = rects[touchedIdx].left + rects[touchedIdx].width * 0.5;
            anchorOffset = clamp(e.clientX - touchedCenter, -slotWidths[touchedIdx] * 0.5, slotWidths[touchedIdx] * 0.5);

            // Start spring from current visual position if not already lifted mid-flight
            if (!container.classList.contains('uiui-lens-lifted')) {
                posState.value = slotOffsets[initialIdx];
                posState.velocity = 0;
                widthState.value = slotWidths[initialIdx];
                widthState.velocity = 0;
            }
            posTarget = posState.value;
            widthTarget = widthState.value;

            if (!reducedMotion) {
                container.classList.add('uiui-lens-lifted');
                applyLensVisual(posState.value, widthState.value);
            }
            updateHoverIndex(touchedIdx, false);
        };

        const onPointerMove = (e) => {
            if (e.pointerId !== activePointerId) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            if (!dragging) {
                if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
                    // User intends vertical scroll — abort lift gracefully
                    finalizeRelease(false);
                    return;
                }
                if (Math.abs(dx) > DRAG_THRESHOLD_PX && Math.abs(dx) >= Math.abs(dy)) {
                    dragging = true;
                    container.classList.add('uiui-lens-lifted', 'uiui-lens-tracking');
                    try {
                        container.setPointerCapture(e.pointerId);
                    } catch (_) {}
                } else {
                    return;
                }
            }

            if (e.cancelable) e.preventDefault();

            let rawX;
            if (isPillWidth) {
                const containerRect = container.getBoundingClientRect();
                rawX = (e.clientX - anchorOffset) - containerRect.left - (slotWidths[hoverIdx] * 0.5);
            } else {
                rawX = (e.clientX - anchorOffset) - slot0CenterX;
            }

            posTarget = rubberBand(rawX, minOffset, maxOffset, RUBBER_LIMIT_PX, RUBBER_COEFF);
            const nextIdx = findNearestTabIndex(e.clientX, rects);
            widthTarget = slotWidths[nextIdx];
            if (nextIdx !== hoverIdx) {
                updateHoverIndex(nextIdx, true);
            }

            springMode = 'track';
            if (reducedMotion) {
                posState.value = slotOffsets[nextIdx];
                posState.velocity = 0;
                widthState.value = widthTarget;
                applyLensVisual(posState.value, widthState.value);
            } else {
                scheduleTask(tickLens);
            }
        };

        const onPointerEnd = (e) => {
            if (e.pointerId !== activePointerId) return;
            const wasDragging = dragging;
            const isCancel = e.type === 'pointercancel';
            const targetIdx = wasDragging ? hoverIdx : initialIdx;

            if (wasDragging) {
                try {
                    if (container.hasPointerCapture && container.hasPointerCapture(e.pointerId)) {
                        container.releasePointerCapture(e.pointerId);
                    }
                } catch (_) {}
            }

            activePointerId = null;
            container.classList.remove('uiui-lens-tracking');

            if (wasDragging && !isCancel) {
                const targetBtn = buttons[targetIdx];
                suppressClickUntil = performance.now() + 280;
                if (targetBtn && isTabUsable(targetBtn)) {
                    switchedOnRelease = true;
                    if (targetIdx !== initialIdx) {
                        fireHaptic('select');
                    } else {
                        fireHaptic('tap');
                    }
                    dispatchingClick = true;
                    try {
                        targetBtn.click();
                    } finally {
                        dispatchingClick = false;
                    }
                }
                posTarget = slotOffsets[targetIdx];
                widthTarget = slotWidths[targetIdx];
            } else if (!wasDragging && !isCancel) {
                // Normal tap: only treat as tap when released inside container
                const hitBtn = (e.target && typeof e.target.closest === 'function' && container.contains(e.target))
                    ? e.target.closest('button')
                    : null;
                const tappedIdx = hitBtn ? buttons.indexOf(hitBtn) : -1;
                if (tappedIdx >= 0 && isTabUsable(buttons[tappedIdx])) {
                    switchedOnRelease = true;
                    fireHaptic('tap');
                    posTarget = slotOffsets[tappedIdx];
                    widthTarget = slotWidths[tappedIdx];
                } else {
                    posTarget = slotOffsets[initialIdx];
                    widthTarget = slotWidths[initialIdx];
                }
            } else {
                posTarget = slotOffsets[initialIdx];
                widthTarget = slotWidths[initialIdx];
            }

            settling = true;
            springMode = 'settle';
            if (reducedMotion || isCancel) {
                finalizeRelease(switchedOnRelease);
            } else {
                scheduleTask(tickLens);
            }
        };

        // Prevent scroll on iOS Safari while actively scrubbing horizontally
        const onTouchMove = (e) => {
            if (activePointerId !== null && dragging && e.cancelable) {
                e.preventDefault();
            }
        };

        // Block stale click on original button after a completed horizontal drag-scrub
        const onClickCapture = (e) => {
            if (!dispatchingClick && performance.now() < suppressClickUntil) {
                e.preventDefault();
                e.stopPropagation();
            }
        };

        container.addEventListener('pointerdown', onPointerDown, { passive: true });
        container.addEventListener('pointermove', onPointerMove, { passive: false });
        container.addEventListener('pointerup', onPointerEnd, { passive: true });
        container.addEventListener('pointercancel', onPointerEnd, { passive: true });
        // Also catch releases outside the bar before setPointerCapture fires (deduped via activePointerId)
        window.addEventListener('pointerup', onPointerEnd, { passive: true });
        window.addEventListener('pointercancel', onPointerEnd, { passive: true });
        container.addEventListener('touchmove', onTouchMove, { passive: false });
        container.addEventListener('click', onClickCapture, true);

        neutralizeHapticCovers(container);

        const controller = {
            refresh: () => neutralizeHapticCovers(container),
            reset: () => finalizeRelease(false),
        };
        lensControllers.push(controller);
        return controller;
    };

    const initLensControls = () => {
        const nav = document.getElementById('mobile-nav');
        if (nav) {
            createLensScrubber(nav, {
                mode: 'nav',
                indicatorSelector: '#mobile-nav-indicator',
            });
        }
        const mobileTabs = document.querySelector('.mobile-player-tabs.segmented-tabs');
        if (mobileTabs) {
            createLensScrubber(mobileTabs, { mode: 'seg' });
        }
        const queueTabs = document.getElementById('queue-tab-switch');
        if (queueTabs && queueTabs.classList.contains('segmented-tabs')) {
            createLensScrubber(queueTabs, { mode: 'pill-width' });
        }
        const fsTabs = document.getElementById('fullscreen-mode-switcher');
        if (fsTabs && fsTabs.classList.contains('segmented-tabs')) {
            createLensScrubber(fsTabs, { mode: 'seg' });
        }
    };

    // ----------------------------------------------------------------------
    // 6. Slider Lens Lift (100% passive — never interferes with seek/EQ drag)
    // ----------------------------------------------------------------------
    const SLIDER_CONTAINER_SEL = [
        '#seek-bar-container',
        '#fs-seek-bar-container',
        '#volume-slider-container',
        '.eq-slider-container',
        '#pl-corner-label',
        '#pl-sides-label',
    ].join(', ');

    const liftedSlidersByPointer = new Map();

    const resolveSliderWrapper = (target) => {
        if (!target || typeof target.closest !== 'function') return null;
        if (target.id === 'pl-corner-radius' || target.id === 'pl-star-sides') {
            return target.parentElement || target;
        }
        return target.closest(SLIDER_CONTAINER_SEL);
    };

    const releaseSliderByPointer = (pointerId) => {
        const el = liftedSlidersByPointer.get(pointerId);
        if (!el) return;
        liftedSlidersByPointer.delete(pointerId);
        // Only remove if no other pointer holds it
        for (const active of liftedSlidersByPointer.values()) {
            if (active === el) return;
        }
        el.classList.remove('uiui-lens-lifted');
    };

    // ----------------------------------------------------------------------
    // 7. Switch Tactile Bounce (#vibe-infuse-taste wrapper)
    // ----------------------------------------------------------------------
    let switchBounceTimer = null;
    const pulseVibeSwitch = (inputEl) => {
        if (reducedMotion || !inputEl) return;
        const wrapper = inputEl.closest('label') || inputEl.parentElement;
        if (!wrapper) return;
        wrapper.classList.add('uiui-lens-lifted');
        if (switchBounceTimer !== null) clearTimeout(switchBounceTimer);
        switchBounceTimer = setTimeout(() => {
            switchBounceTimer = null;
            wrapper.classList.remove('uiui-lens-lifted');
        }, SWITCH_BOUNCE_MS);
    };

    // ----------------------------------------------------------------------
    // 8. FlexInteraction Press Scale (delegated passive listeners)
    // ----------------------------------------------------------------------
    const FLEX_SELECTOR = [
        '#mobile-nav > button',
        '#info-island button',
        '.mobile-player-header > button',
        '#player-card button',
        '#btn-header-avatar',
        '#sleep-timer-badge',
        '.mobile-search-cancel',
        '.quick-search-all-btn',
        '.library-filter-tab',
        '.search-filter-pill',
        '.vibe-chip',
        '.eq-preset-chip',
        '#context-menu button',
        '.pl-action-card',
        '.recent-search-pill',
    ].join(', ');

    const pressedByPointer = new Map();

    const releasePressedByPointer = (pointerId) => {
        const el = pressedByPointer.get(pointerId);
        if (!el) return;
        pressedByPointer.delete(pointerId);
        for (const active of pressedByPointer.values()) {
            if (active === el) return;
        }
        el.classList.remove('uiui-glass-pressed');
    };

    const releaseAllPressed = () => {
        for (const el of pressedByPointer.values()) {
            el.classList.remove('uiui-glass-pressed');
        }
        pressedByPointer.clear();
        for (const el of liftedSlidersByPointer.values()) {
            el.classList.remove('uiui-lens-lifted');
        }
        liftedSlidersByPointer.clear();
    };

    // ----------------------------------------------------------------------
    // 9. SheetPresentationController Spring Pull-Down Feel
    //    - .mobile-player-header: main.js:559-576 already owns swipe-to-dismiss,
    //      and ui.js:174-272 owns inline transform/opacity/borderRadius.
    //      We ONLY toggle a non-conflicting .uiui-sheet-pulling class on #player-footer.
    //    - #context-menu: context-menu.js has NO drag handler, so add smooth
    //      spring pull-down-to-dismiss on mobile when scrolled to top.
    // ----------------------------------------------------------------------
    const initSheetPullDown = () => {
        // A. Passive class enhancement on .mobile-player-header (zero transform conflict!)
        const mobileHeader = document.querySelector('.mobile-player-header');
        const playerFooter = document.getElementById('player-footer');
        if (mobileHeader && playerFooter && !mobileHeader.__uiuiPullBound) {
            mobileHeader.__uiuiPullBound = true;
            let headerPullPid = null;
            let headerStartY = 0;

            const endHeaderPull = () => {
                headerPullPid = null;
                headerStartY = 0;
                playerFooter.classList.remove('uiui-sheet-pulling');
            };

            mobileHeader.addEventListener('pointerdown', (e) => {
                if (reducedMotion) return;
                if (docEl.getAttribute('data-ui-mode') !== 'mobile') return;
                if (!document.body.classList.contains('mobile-player-open')) return;
                if (e.target.closest && e.target.closest('button, .segmented-tabs')) return;
                headerPullPid = e.pointerId;
                headerStartY = e.clientY;
            }, { passive: true });

            mobileHeader.addEventListener('pointermove', (e) => {
                if (e.pointerId !== headerPullPid) return;
                if (!document.body.classList.contains('mobile-player-open')) {
                    endHeaderPull();
                    return;
                }
                if (e.clientY - headerStartY > 8) {
                    playerFooter.classList.add('uiui-sheet-pulling');
                }
            }, { passive: true });

            mobileHeader.addEventListener('pointerup', endHeaderPull, { passive: true });
            mobileHeader.addEventListener('pointercancel', endHeaderPull, { passive: true });
            document.addEventListener('mobile-player-opened', endHeaderPull);
        }

        // B. Spring pull-down-to-dismiss on #context-menu (mobile bottom sheet only)
        const menu = document.getElementById('context-menu');
        if (menu && !menu.__uiuiPullBound) {
            menu.__uiuiPullBound = true;
            let menuPid = null;
            let menuStartY = 0;
            let menuStartX = 0;
            let menuPulling = false;
            let lastY = 0;
            let lastT = 0;
            let velocityY = 0;
            let suppressMenuClickUntil = 0;
            const yState = { value: 0, velocity: 0 };
            let yTarget = 0;
            let dismissTimer = null;

            const clearMenuInline = () => {
                if (dismissTimer !== null) {
                    clearTimeout(dismissTimer);
                    dismissTimer = null;
                }
                cancelTask(tickMenuSpring);
                menu.classList.remove('uiui-sheet-pulling');
                menu.style.transform = '';
                menu.style.transition = '';
                yState.value = 0;
                yState.velocity = 0;
                menuPid = null;
                menuPulling = false;
            };

            const tickMenuSpring = (dt) => {
                springStep(SPRING_PRESETS.sheetSettle, yState, yTarget, dt);
                menu.style.transform = `translate3d(0, ${yState.value.toFixed(2)}px, 0)`;
                if (isSpringSettled(yState, yTarget, 0.5, 5)) {
                    clearMenuInline();
                    return false;
                }
                return true;
            };

            menu.addEventListener('pointerdown', (e) => {
                if (docEl.getAttribute('data-ui-mode') !== 'mobile') return;
                if (!document.body.classList.contains('mobile-context-open')) return;
                if (menu.classList.contains('hidden')) return;
                if (menu.scrollTop > 0) return;
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                cancelTask(tickMenuSpring);
                if (dismissTimer !== null) {
                    clearTimeout(dismissTimer);
                    dismissTimer = null;
                }
                menuPid = e.pointerId;
                menuStartY = e.clientY;
                menuStartX = e.clientX;
                lastY = e.clientY;
                lastT = performance.now();
                velocityY = 0;
                menuPulling = false;
            }, { passive: true });

            menu.addEventListener('pointermove', (e) => {
                if (e.pointerId !== menuPid) return;
                if (!document.body.classList.contains('mobile-context-open') || menu.classList.contains('hidden')) {
                    clearMenuInline();
                    return;
                }
                const dx = e.clientX - menuStartX;
                const dy = e.clientY - menuStartY;
                const now = performance.now();
                const dtMs = Math.max(4, now - lastT);
                const instVel = ((e.clientY - lastY) / dtMs) * 1000;
                velocityY = velocityY * 0.4 + instVel * 0.6;
                lastY = e.clientY;
                lastT = now;

                if (!menuPulling) {
                    if (dy > 8 && Math.abs(dy) > Math.abs(dx) && menu.scrollTop <= 0) {
                        menuPulling = true;
                        menu.classList.add('uiui-sheet-pulling');
                        menu.style.transition = 'none';
                        try { menu.setPointerCapture(e.pointerId); } catch (_) {}
                    } else if (dy < -8 || Math.abs(dx) > 12) {
                        menuPid = null;
                        return;
                    } else {
                        return;
                    }
                }

                if (e.cancelable) e.preventDefault();
                // Slight upward rubber-band, smooth 1:1 downward pull with gentle resistance
                const offset = dy < 0
                    ? rubberBand(dy, 0, 0, 28, 0.4)
                    : rubberBand(dy, 0, 180, 110, 0.55);
                yState.value = offset;
                yState.velocity = velocityY;
                if (!reducedMotion) {
                    menu.style.transform = `translate3d(0, ${offset.toFixed(2)}px, 0)`;
                }
            }, { passive: false });

            const onMenuEnd = (e) => {
                if (e.pointerId !== menuPid) return;
                const wasPulling = menuPulling;
                const finalOffset = yState.value;
                const finalVel = velocityY;
                menuPid = null;
                menuPulling = false;

                if (!wasPulling) return;

                suppressMenuClickUntil = performance.now() + 260;
                try {
                    if (menu.hasPointerCapture && menu.hasPointerCapture(e.pointerId)) {
                        menu.releasePointerCapture(e.pointerId);
                    }
                } catch (_) {}

                const shouldDismiss = e.type === 'pointerup' && (
                    finalOffset > 72 || (finalOffset > 28 && finalVel > 550)
                );

                if (shouldDismiss) {
                    fireHaptic('tap');
                    if (reducedMotion) {
                        if (typeof window.ctxMenu !== 'undefined' && typeof window.ctxMenu.close === 'function') {
                            window.ctxMenu.close();
                        } else {
                            menu.classList.add('hidden');
                            document.body.classList.remove('mobile-context-open');
                        }
                        clearMenuInline();
                    } else {
                        menu.style.transition = 'transform 0.22s cubic-bezier(0.32, 0.72, 0, 1)';
                        menu.style.transform = 'translate3d(0, 105%, 0)';
                        dismissTimer = setTimeout(() => {
                            if (typeof window.ctxMenu !== 'undefined' && typeof window.ctxMenu.close === 'function') {
                                window.ctxMenu.close();
                            } else {
                                menu.classList.add('hidden');
                                document.body.classList.remove('mobile-context-open');
                            }
                            clearMenuInline();
                        }, 210);
                    }
                } else if (reducedMotion) {
                    clearMenuInline();
                } else {
                    yTarget = 0;
                    menu.style.transition = 'none';
                    scheduleTask(tickMenuSpring);
                }
            };

            menu.addEventListener('pointerup', onMenuEnd, { passive: true });
            menu.addEventListener('pointercancel', onMenuEnd, { passive: true });
            menu.addEventListener('touchmove', (e) => {
                if (menuPulling && e.cancelable) e.preventDefault();
            }, { passive: false });
            menu.addEventListener('click', (e) => {
                if (performance.now() < suppressMenuClickUntil) {
                    e.preventDefault();
                    e.stopPropagation();
                }
            }, true);
        }
    };

    // ----------------------------------------------------------------------
    // 10. Dynamic Pointer Specular Sheen (--uiui-ptr-x / --uiui-ptr-y)
    // ----------------------------------------------------------------------
    const SHEEN_SELECTOR = [
        '.uiui-ptr-sheen',
        'header.glass-panel',
        '#mobile-nav',
        '#player-card',
        '#info-island',
        '.sc-card',
        '.pl-card',
    ].join(', ');

    let pendingSheen = null;
    let sheenRafId = null;

    const flushSheen = () => {
        sheenRafId = null;
        const sample = pendingSheen;
        pendingSheen = null;
        if (!sample || reducedMotion || reducedTransparency) return;
        const { el, clientX, clientY } = sample;
        if (!el || !el.isConnected) return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const px = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
        const py = clamp(((clientY - rect.top) / rect.height) * 100, 0, 100);
        el.style.setProperty('--uiui-ptr-x', `${px.toFixed(1)}%`);
        el.style.setProperty('--uiui-ptr-y', `${py.toFixed(1)}%`);
    };

    const queueSheenUpdate = (e) => {
        if (reducedMotion || reducedTransparency) return;
        // Fine pointers update on hover; touch devices only during active press/drag
        if (e.pointerType !== 'mouse' && !hasFinePointer && e.buttons === 0 && e.type !== 'pointerdown') {
            return;
        }
        const el = e.target && e.target.closest ? e.target.closest(SHEEN_SELECTOR) : null;
        if (!el) return;
        pendingSheen = { el, clientX: e.clientX, clientY: e.clientY };
        if (sheenRafId === null) {
            sheenRafId = requestAnimationFrame(flushSheen);
        }
    };

    // ----------------------------------------------------------------------
    // 11. Safari-Safe Progressive Optical Refraction (Tier B — Chromium ONLY)
    //     Strictly excludes iOS WebKit, macOS Safari, CriOS/FxiOS/EdgiOS, Firefox.
    //     Ref: ipr-optics-spec.md §5, §6.2, §6.3
    // ----------------------------------------------------------------------
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const REFRACT_SVG_ID = 'uiui-glass-refract-svg';
    const REFRACT_FILTER_ID = 'uiui-glass-refract';
    let refractionTier = 'A';

    const supportsChromiumSvgBackdropRefraction = () => {
        if (reducedTransparency) return false;
        if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
        if (!CSS.supports('backdrop-filter', `url(#${REFRACT_FILTER_ID})`)) return false;
        const ua = navigator.userAgent || '';
        // Exclude iOS WebKit (including Chrome/Firefox/Edge on iOS), Safari, and Firefox
        if (/iP(hone|ad|od)/i.test(ua)) return false;
        if (/Firefox|FxiOS|CriOS|EdgiOS/i.test(ua)) return false;
        if (/Safari/i.test(ua) && !/Chrome|Chromium|Edg\//i.test(ua)) return false;
        if (
            navigator.platform === 'MacIntel'
            && navigator.maxTouchPoints > 1
            && !/Chrome|Chromium|Electron/i.test(ua)
        ) {
            return false;
        }
        // Require Blink/Chromium engine
        const isChromium = /Chrome|Chromium|Electron|Edg\//i.test(ua)
            || (typeof window.chrome === 'object' && window.chrome !== null);
        return isChromium;
    };

    /**
     * Exact IPR continuous-corner SDF + quarter-circle bevel displacement map
     * encoded in sRGB (128 = zero shift; R = X, G = Y).
     */
    const buildIPRDisplacementMap = (opts) => {
        const width = opts.width || 240;
        const height = opts.height || 80;
        const radius = opts.radius !== undefined ? opts.radius : Math.min(width, height) * 0.5;
        const bevelHeight = opts.bevelHeight !== undefined ? opts.bevelHeight : 18;
        const refractionAmount = opts.refractionAmount !== undefined ? opts.refractionAmount : -10;
        const ovalization = opts.ovalization !== undefined ? opts.ovalization : 0.35;

        const w = Math.max(2, Math.round(width));
        const h = Math.max(2, Math.round(height));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        const img = ctx.createImageData(w, h);
        const data = img.data;

        const E = 1.516390; // IPR ContinuousCorner.h:26
        const hx = width * 0.5;
        const hy = height * 0.5;
        const r = Math.min(radius, hx, hy);
        const maxShift = Math.max(1, Math.abs(refractionAmount));
        const qPoly = (t) => (
            ((((-0.5398552 * t + 1.8142069) * t - 1.9336953) * t + 0.3369532) * t + 0.4460091)
        );
        const sideMin = Math.min(width, height);
        const blend = clamp((E - sideMin / Math.max(1e-4, 2 * r)) / (E - 1), 0, 1);
        const extent = r * E;
        const invExtent = 1 / Math.max(1e-4, extent);
        const inset = extent + (r - extent) * blend;
        const invE = 1 / E;

        for (let py = 0; py < h; py++) {
            const y = ((py + 0.5) / h - 0.5) * height;
            const ay = Math.abs(y);
            const sy = y >= 0 ? 1 : -1;
            const qy = ay - hy + inset;
            const uy = Math.max(0, (ay - hy + extent) * invExtent);
            const cy = Math.max(0, E * uy - (E - 1));

            for (let px = 0; px < w; px++) {
                const x = ((px + 0.5) / w - 0.5) * width;
                const ax = Math.abs(x);
                const sx = x >= 0 ? 1 : -1;
                const qx = ax - hx + inset;
                const ux = Math.max(0, (ax - hx + extent) * invExtent);

                const mag = Math.hypot(ux, uy);
                const hi = Math.max(ux, uy);
                const lo = Math.min(ux, uy);
                const t = hi > 0 ? Math.min(1, lo / hi) : 0;
                const cont = mag + 1 - 1 / (1 - t * t * Math.min(1, mag) * qPoly(t));
                const cx = Math.max(0, E * ux - (E - 1));
                const circ = invE * Math.hypot(cx, cy) + (1 - invE);
                const offset = (cont + (circ - cont) * blend) - 1;
                const dist = Math.min(Math.max(qx, qy), 0) + extent * offset;

                // Outward SDF normal
                let nx = qx > qy ? 1 : 0;
                let ny = qx > qy ? 0 : 1;
                const ox = Math.max(0, qx);
                const oy = Math.max(0, qy);
                const oLen = Math.hypot(ox, oy);
                if (oLen > 0) {
                    nx = ox / oLen;
                    ny = oy / oLen;
                }
                nx *= sx;
                ny *= sy;

                // Gradient ovalization (SDFElement.glsl:114-119)
                if (ovalization > 0) {
                    const ex = x;
                    const ey = (hx * y) / Math.max(hy, 1e-6);
                    const eLen = Math.hypot(ex, ey);
                    if (eLen > 0) {
                        const mx = nx + (ex / eLen - nx) * ovalization;
                        const my = ny + (ey / eLen - ny) * ovalization;
                        const mLen = Math.hypot(mx, my);
                        if (mLen > 0) {
                            nx = mx / mLen;
                            ny = my / mLen;
                        }
                    }
                }

                // IPR quarter-circle bevel displacement (Glass.glsl:124-134)
                const depth = -dist;
                let shift = 0;
                if (depth > 0 && bevelHeight > 0) {
                    const u = Math.min(1, depth / bevelHeight);
                    shift = refractionAmount * (1 - Math.sqrt(Math.max(0, u * (2 - u))));
                }

                const dx = clamp((shift * nx) / maxShift, -1, 1);
                const dy = clamp((shift * ny) / maxShift, -1, 1);
                const i = (py * w + px) * 4;
                data[i] = Math.round(128 + dx * 127);
                data[i + 1] = Math.round(128 + dy * 127);
                data[i + 2] = 128;
                data[i + 3] = 255;
            }
        }

        ctx.putImageData(img, 0, 0);
        return {
            dataUrl: canvas.toDataURL('image/png'),
            scale: 2 * maxShift,
        };
    };

    const svgEl = (tag, attrs) => {
        const el = document.createElementNS(SVG_NS, tag);
        const keys = Object.keys(attrs);
        for (let i = 0; i < keys.length; i++) {
            el.setAttribute(keys[i], String(attrs[keys[i]]));
        }
        return el;
    };

    const teardownRefractionFilter = () => {
        const existing = document.getElementById(REFRACT_SVG_ID);
        if (existing) existing.remove();
        docEl.classList.remove('uiui-refract-ready');
        refractionTier = 'A';
    };

    const syncRefractionFilter = () => {
        if (!supportsChromiumSvgBackdropRefraction()) {
            teardownRefractionFilter();
            return;
        }
        if (document.getElementById(REFRACT_SVG_ID)) {
            docEl.classList.add('uiui-refract-ready');
            refractionTier = 'B';
            return;
        }
        try {
            const map = buildIPRDisplacementMap({
                width: 240,
                height: 80,
                radius: 40,
                bevelHeight: 18,
                refractionAmount: -10,
                ovalization: 0.35,
            });
            if (!map || !map.dataUrl) return;

            const scaleG = map.scale;
            const scaleR = scaleG + 1.5;
            const scaleB = Math.max(0, scaleG - 1.5);

            const svg = svgEl('svg', {
                id: REFRACT_SVG_ID,
                width: 0,
                height: 0,
                'aria-hidden': 'true',
                style: 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;',
            });

            const defs = svgEl('defs', {});
            // MANDATORY: color-interpolation-filters="sRGB" keeps 128/255 neutral!
            const filter = svgEl('filter', {
                id: REFRACT_FILTER_ID,
                x: '0%',
                y: '0%',
                width: '100%',
                height: '100%',
                'color-interpolation-filters': 'sRGB',
            });

            const feImg = svgEl('feImage', {
                href: map.dataUrl,
                result: 'dispMap',
                preserveAspectRatio: 'none',
                x: '0',
                y: '0',
                width: '100%',
                height: '100%',
            });
            // xlink:href fallback for older SVG parsers
            feImg.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', map.dataUrl);

            filter.appendChild(feImg);
            filter.appendChild(svgEl('feGaussianBlur', {
                in: 'SourceGraphic',
                stdDeviation: '3',
                result: 'blurred',
            }));

            // 3-channel subtle chromatic dispersion (ipr-optics-spec.md §6.3)
            filter.appendChild(svgEl('feDisplacementMap', {
                in: 'blurred',
                in2: 'dispMap',
                scale: String(scaleR),
                xChannelSelector: 'R',
                yChannelSelector: 'G',
                result: 'dispR',
            }));
            filter.appendChild(svgEl('feColorMatrix', {
                in: 'dispR',
                type: 'matrix',
                values: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0',
                result: 'chanR',
            }));
            filter.appendChild(svgEl('feDisplacementMap', {
                in: 'blurred',
                in2: 'dispMap',
                scale: String(scaleG),
                xChannelSelector: 'R',
                yChannelSelector: 'G',
                result: 'dispG',
            }));
            filter.appendChild(svgEl('feColorMatrix', {
                in: 'dispG',
                type: 'matrix',
                values: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0',
                result: 'chanG',
            }));
            filter.appendChild(svgEl('feDisplacementMap', {
                in: 'blurred',
                in2: 'dispMap',
                scale: String(scaleB),
                xChannelSelector: 'R',
                yChannelSelector: 'G',
                result: 'dispB',
            }));
            filter.appendChild(svgEl('feColorMatrix', {
                in: 'dispB',
                type: 'matrix',
                values: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0',
                result: 'chanB',
            }));
            filter.appendChild(svgEl('feBlend', {
                in: 'chanR',
                in2: 'chanG',
                mode: 'screen',
                result: 'chanRG',
            }));
            filter.appendChild(svgEl('feBlend', {
                in: 'chanRG',
                in2: 'chanB',
                mode: 'screen',
                result: 'chanRGB',
            }));

            defs.appendChild(filter);
            svg.appendChild(defs);
            (document.body || docEl).appendChild(svg);
            docEl.classList.add('uiui-refract-ready');
            refractionTier = 'B';
        } catch (_) {
            teardownRefractionFilter();
        }
    };

    // ----------------------------------------------------------------------
    // 12. Global Delegated Listeners & Initialization
    // ----------------------------------------------------------------------
    const bindGlobalListeners = () => {
        document.addEventListener('pointerdown', (e) => {
            // Slider lens lift (passive)
            const sliderWrap = resolveSliderWrapper(e.target);
            if (sliderWrap) {
                sliderWrap.classList.add('uiui-lens-lifted');
                liftedSlidersByPointer.set(e.pointerId, sliderWrap);
            }

            // Switch tactile bounce (#vibe-infuse-taste)
            const switchInput = e.target && e.target.id === 'vibe-infuse-taste'
                ? e.target
                : (e.target && e.target.closest ? e.target.closest('label')?.querySelector('#vibe-infuse-taste') : null);
            if (switchInput) {
                pulseVibeSwitch(switchInput);
            }

            // FlexInteraction press scale
            if (!reducedMotion && e.target && typeof e.target.closest === 'function') {
                const target = e.target.closest(FLEX_SELECTOR);
                if (target && !target.disabled && target.getAttribute('aria-disabled') !== 'true') {
                    target.classList.add('uiui-glass-pressed');
                    pressedByPointer.set(e.pointerId, target);
                }
            }

            // Active touch sheen on mobile glass cards
            queueSheenUpdate(e);
        }, { passive: true });

        document.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'vibe-infuse-taste') {
                pulseVibeSwitch(e.target);
            }
        }, { passive: true });

        document.addEventListener('pointermove', queueSheenUpdate, { passive: true });

        document.addEventListener('pointerout', (e) => {
            const el = pressedByPointer.get(e.pointerId);
            if (el && (!e.relatedTarget || !el.contains(e.relatedTarget))) {
                releasePressedByPointer(e.pointerId);
            }
        }, { passive: true });

        const onGlobalPointerEnd = (e) => {
            releasePressedByPointer(e.pointerId);
            releaseSliderByPointer(e.pointerId);
        };
        window.addEventListener('pointerup', onGlobalPointerEnd, { passive: true });
        window.addEventListener('pointercancel', onGlobalPointerEnd, { passive: true });
        window.addEventListener('blur', () => {
            releaseAllPressed();
            for (let i = 0; i < lensControllers.length; i++) {
                lensControllers[i].reset();
            }
        });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                releaseAllPressed();
                for (let i = 0; i < lensControllers.length; i++) {
                    lensControllers[i].reset();
                }
            }
        });
    };

    const refresh = () => {
        initLensControls();
        for (let i = 0; i < lensControllers.length; i++) {
            lensControllers[i].refresh();
        }
        initSheetPullDown();
        syncRefractionFilter();
    };

    const init = () => {
        initLensControls();
        initSheetPullDown();
        bindGlobalListeners();
        syncRefractionFilter();

        bindMediaChange(mqlReducedMotion, (ev) => {
            reducedMotion = Boolean(ev.matches);
            if (reducedMotion) {
                releaseAllPressed();
                for (let i = 0; i < lensControllers.length; i++) {
                    lensControllers[i].reset();
                }
            }
        });
        bindMediaChange(mqlReducedTransparency, (ev) => {
            reducedTransparency = Boolean(ev.matches);
            syncRefractionFilter();
        });
        bindMediaChange(mqlFinePointer, (ev) => {
            hasFinePointer = Boolean(ev.matches);
        });
    };

    // Minimal read-only/debug public helper (iOS-only — never created on Android/Desktop)
    const api = {
        version: VERSION,
        spring: Object.freeze({
            create: springCreate,
            fromResponse: springFromResponse,
            fromPhysical: springFromPhysical,
            fromSettlingDuration: springFromSettlingDuration,
            step: springStep,
            isSettled: isSpringSettled,
            presets: SPRING_PRESETS,
        }),
        refresh,
    };
    Object.defineProperty(api, 'refractionTier', {
        enumerable: true,
        get: () => refractionTier,
    });
    window.dtunesIosGlass = Object.freeze(api);

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
