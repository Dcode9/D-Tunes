// ============================================
// SHARED OVERLAY ACCESSIBILITY CONTROLLER
// Manages WCAG 2.2 dialog, menu, and disclosure semantics:
// - LIFO overlay stack
// - Focus trapping (Tab / Shift+Tab) & focus return
// - Background inert / aria-hidden isolation (excluding #toast-container)
// - Menu keyboard navigation (ArrowUp / ArrowDown / Home / End)
// - Capture-phase Escape dismissal (works from INPUT / TEXTAREA)
// ============================================
(function initOverlayA11y(globalScope) {
    const FOCUSABLE_SELECTOR = [
        'a[href]',
        'area[href]',
        'button:not([disabled])',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        'iframe',
        'object',
        'embed',
        '[contenteditable="true"]',
        '[tabindex]:not([tabindex="-1"])'
    ].join(', ');

    const INERT_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'AUDIO']);
    const INERT_SKIP_IDS = new Set(['toast-container']);

    const stack = [];
    const inertBackups = new Map();
    let keydownAttached = false;

    function supportsNativeInert() {
        return typeof HTMLElement !== 'undefined' && 'inert' in HTMLElement.prototype;
    }

    function safeFocus(el) {
        if (!el || typeof el.focus !== 'function') return false;
        if (el.isConnected === false) return false;
        try {
            el.focus({ preventScroll: true });
            return true;
        } catch (_) {
            try {
                el.focus();
                return true;
            } catch (__) {
                return false;
            }
        }
    }

    function isElementHidden(el) {
        if (!el) return true;
        if (el.disabled) return true;
        if (el.classList && el.classList.contains('hidden')) return true;
        if (typeof el.getAttribute === 'function') {
            if (el.getAttribute('hidden') !== null) return true;
            if (el.getAttribute('aria-hidden') === 'true') return true;
        }
        if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden')) return true;
        if (typeof globalScope !== 'undefined' && typeof globalScope.getComputedStyle === 'function') {
            try {
                const cs = globalScope.getComputedStyle(el);
                if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return true;
            } catch (_) {}
        }
        return false;
    }

    function isElementVisible(el, boundary) {
        let cur = el;
        while (cur && cur !== boundary) {
            if (isElementHidden(cur)) return false;
            cur = cur.parentElement || null;
        }
        return true;
    }

    function collectDescendants(root, predicate, out) {
        if (!root) return out;
        const children = root.children || [];
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (!child) continue;
            if (isElementHidden(child)) continue;
            if (predicate(child)) out.push(child);
            collectDescendants(child, predicate, out);
        }
        return out;
    }

    function isNaturallyFocusable(el) {
        if (!el || el.disabled) return false;
        const tag = String(el.tagName || '').toUpperCase();
        if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
        if (tag === 'INPUT') {
            const t = typeof el.getAttribute === 'function' ? el.getAttribute('type') : el.type;
            return String(t || '').toLowerCase() !== 'hidden';
        }
        if (tag === 'A' || tag === 'AREA') {
            return typeof el.getAttribute === 'function' ? el.getAttribute('href') !== null : Boolean(el.href);
        }
        if (typeof el.getAttribute === 'function') {
            const ti = el.getAttribute('tabindex');
            if (ti !== null && Number(ti) >= 0) return true;
        }
        return false;
    }

    function getFocusableElements(container) {
        if (!container) return [];
        let candidates = [];
        if (typeof container.querySelectorAll === 'function') {
            try {
                const nodeList = container.querySelectorAll(FOCUSABLE_SELECTOR);
                if (nodeList && nodeList.length > 0) {
                    candidates = Array.from(nodeList);
                }
            } catch (_) {}
        }
        if (candidates.length === 0) {
            collectDescendants(container, isNaturallyFocusable, candidates);
        }
        return candidates.filter((el) => {
            if (!el || el.disabled) return false;
            if (typeof el.getAttribute === 'function' && el.getAttribute('tabindex') === '-1') return false;
            return isElementVisible(el, container);
        });
    }

    function getMenuItems(menuEl) {
        if (!menuEl) return [];
        let candidates = [];
        if (typeof menuEl.querySelectorAll === 'function') {
            try {
                const nodeList = menuEl.querySelectorAll('[role="menuitem"]');
                if (nodeList && nodeList.length > 0) {
                    candidates = Array.from(nodeList);
                }
            } catch (_) {}
        }
        if (candidates.length === 0) {
            collectDescendants(
                menuEl,
                (el) => typeof el.getAttribute === 'function' && el.getAttribute('role') === 'menuitem',
                candidates
            );
        }
        return candidates.filter((el) => !el.disabled && isElementVisible(el, menuEl));
    }

    function containsNode(parent, child) {
        if (!parent || !child) return false;
        if (parent === child) return true;
        if (typeof parent.contains === 'function') {
            try {
                return parent.contains(child);
            } catch (_) {}
        }
        let cur = child.parentElement || null;
        while (cur) {
            if (cur === parent) return true;
            cur = cur.parentElement || null;
        }
        return false;
    }

    function getTopDialog() {
        for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i].type === 'dialog') return stack[i];
        }
        return null;
    }

    function applyInertToElement(el) {
        if (!inertBackups.has(el)) {
            inertBackups.set(el, {
                hadInert: Boolean(el.inert),
                prevAriaHidden: typeof el.getAttribute === 'function' ? el.getAttribute('aria-hidden') : null
            });
        }
        if (supportsNativeInert()) {
            try { el.inert = true; } catch (_) {}
        } else if (typeof el.setAttribute === 'function') {
            el.setAttribute('aria-hidden', 'true');
        }
    }

    function restoreInertOnElement(el) {
        const backup = inertBackups.get(el);
        if (!backup) return;
        inertBackups.delete(el);
        if (supportsNativeInert()) {
            try { el.inert = backup.hadInert; } catch (_) {}
        } else if (typeof el.setAttribute === 'function' && typeof el.removeAttribute === 'function') {
            if (backup.prevAriaHidden === null) {
                el.removeAttribute('aria-hidden');
            } else {
                el.setAttribute('aria-hidden', backup.prevAriaHidden);
            }
        }
    }

    function syncBackgroundIsolation() {
        if (typeof document === 'undefined' || !document.body) return;
        const topDialog = getTopDialog();
        if (!topDialog) {
            Array.from(inertBackups.keys()).forEach(restoreInertOnElement);
            return;
        }

        const bodyChildren = document.body.children || [];
        const activeEl = topDialog.el;

        for (let i = 0; i < bodyChildren.length; i++) {
            const sibling = bodyChildren[i];
            if (!sibling) continue;
            const tag = String(sibling.tagName || '').toUpperCase();
            if (INERT_SKIP_TAGS.has(tag)) continue;
            if (sibling.id && INERT_SKIP_IDS.has(sibling.id)) continue;

            if (sibling === activeEl || containsNode(sibling, activeEl)) {
                restoreInertOnElement(sibling);
            } else {
                applyInertToElement(sibling);
            }
        }
    }

    function findStackIndex(el, type) {
        for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i].el === el && (!type || stack[i].type === type)) return i;
        }
        return -1;
    }

    function resolveInitialFocus(el, initialFocusOpt) {
        if (!initialFocusOpt) return null;
        if (typeof initialFocusOpt === 'string') {
            if (typeof el.querySelector === 'function') {
                try {
                    return el.querySelector(initialFocusOpt);
                } catch (_) {}
            }
            return null;
        }
        return initialFocusOpt;
    }

    function handleKeydown(e) {
        if (!e || stack.length === 0) return;
        const top = stack[stack.length - 1];
        if (!top || !top.el) return;

        const key = e.key || '';

        if (key === 'Escape' || key === 'Esc') {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof e.stopPropagation === 'function') e.stopPropagation();
            overlayA11y.closeTopOverlay({ restoreFocus: true });
            return;
        }

        if (top.type === 'dialog' && key === 'Tab') {
            const focusables = getFocusableElements(top.el);
            if (focusables.length === 0) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof top.el.setAttribute === 'function' && top.el.getAttribute('tabindex') === null) {
                    top.el.setAttribute('tabindex', '-1');
                }
                safeFocus(top.el);
                return;
            }
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = typeof document !== 'undefined' ? document.activeElement : null;
            const inside = containsNode(top.el, active);

            if (e.shiftKey) {
                if (!inside || active === first || active === top.el) {
                    if (typeof e.preventDefault === 'function') e.preventDefault();
                    safeFocus(last);
                }
            } else {
                if (!inside || active === last) {
                    if (typeof e.preventDefault === 'function') e.preventDefault();
                    safeFocus(first);
                }
            }
            return;
        }

        if (top.type === 'menu') {
            if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
                const items = getMenuItems(top.el);
                if (items.length === 0) return;
                if (typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof e.stopPropagation === 'function') e.stopPropagation();
                const active = typeof document !== 'undefined' ? document.activeElement : null;
                const curIdx = items.indexOf(active);
                let nextIdx = 0;
                if (key === 'Home') {
                    nextIdx = 0;
                } else if (key === 'End') {
                    nextIdx = items.length - 1;
                } else if (key === 'ArrowDown') {
                    nextIdx = curIdx === -1 ? 0 : (curIdx + 1) % items.length;
                } else if (key === 'ArrowUp') {
                    nextIdx = curIdx === -1 ? items.length - 1 : (curIdx - 1 + items.length) % items.length;
                }
                safeFocus(items[nextIdx]);
                return;
            }
            if (key === 'Tab') {
                overlayA11y.closeTopOverlay({ restoreFocus: false });
            }
        }
    }

    function ensureKeydownListener() {
        if (keydownAttached || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
        document.addEventListener('keydown', handleKeydown, true);
        keydownAttached = true;
    }

    function detachEntry(index, options = {}) {
        if (index < 0 || index >= stack.length) return null;
        const [entry] = stack.splice(index, 1);

        if (entry.triggerEl && typeof entry.triggerEl.setAttribute === 'function') {
            if (entry.type === 'menu' || entry.type === 'disclosure') {
                entry.triggerEl.setAttribute('aria-expanded', 'false');
            }
        }

        if (entry.type === 'dialog') {
            syncBackgroundIsolation();
        }

        const shouldRestore = options.restoreFocus !== false;
        if (shouldRestore && entry.returnFocusTo) {
            safeFocus(entry.returnFocusTo);
        }

        return entry;
    }

    const overlayA11y = {
        openDialog(el, options = {}) {
            if (!el) return null;
            ensureKeydownListener();

            if (typeof el.setAttribute === 'function') {
                if (!el.getAttribute('role')) el.setAttribute('role', 'dialog');
                if (!el.getAttribute('aria-modal')) el.setAttribute('aria-modal', 'true');
            }

            const existingIdx = findStackIndex(el, 'dialog');
            if (existingIdx !== -1) {
                const [existing] = stack.splice(existingIdx, 1);
                if (options.onClose) existing.onClose = options.onClose;
                stack.push(existing);
            } else {
                const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
                const returnFocusTo = options.returnFocusTo || options.triggerEl || activeEl || null;
                stack.push({
                    type: 'dialog',
                    el,
                    triggerEl: options.triggerEl || null,
                    returnFocusTo,
                    onClose: typeof options.onClose === 'function' ? options.onClose : null
                });
            }

            syncBackgroundIsolation();

            const explicitTarget = resolveInitialFocus(el, options.initialFocus);
            if (explicitTarget && !isElementHidden(explicitTarget) && safeFocus(explicitTarget)) {
                return el;
            }
            const focusables = getFocusableElements(el);
            if (focusables.length > 0 && safeFocus(focusables[0])) {
                return el;
            }
            if (typeof el.setAttribute === 'function' && el.getAttribute('tabindex') === null) {
                el.setAttribute('tabindex', '-1');
            }
            safeFocus(el);
            return el;
        },

        closeDialog(el, options = {}) {
            let idx = -1;
            if (el) {
                idx = findStackIndex(el, 'dialog');
            } else {
                for (let i = stack.length - 1; i >= 0; i--) {
                    if (stack[i].type === 'dialog') {
                        idx = i;
                        break;
                    }
                }
            }
            if (idx === -1) return false;
            detachEntry(idx, options);
            return true;
        },

        openMenu(menuEl, options = {}) {
            if (!menuEl) return null;
            ensureKeydownListener();

            if (typeof menuEl.setAttribute === 'function' && !menuEl.getAttribute('role')) {
                menuEl.setAttribute('role', 'menu');
            }

            const triggerEl = options.triggerEl || null;
            if (triggerEl && typeof triggerEl.setAttribute === 'function') {
                triggerEl.setAttribute('aria-expanded', 'true');
            }

            const existingIdx = findStackIndex(menuEl, 'menu');
            if (existingIdx !== -1) {
                const [existing] = stack.splice(existingIdx, 1);
                if (triggerEl) existing.triggerEl = triggerEl;
                if (options.onClose) existing.onClose = options.onClose;
                stack.push(existing);
            } else {
                const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
                const returnFocusTo = options.returnFocusTo || triggerEl || activeEl || null;
                stack.push({
                    type: 'menu',
                    el: menuEl,
                    triggerEl,
                    returnFocusTo,
                    onClose: typeof options.onClose === 'function' ? options.onClose : null
                });
            }

            if (options.focusFirstItem !== false) {
                const items = getMenuItems(menuEl);
                if (items.length > 0) {
                    safeFocus(items[0]);
                } else {
                    if (typeof menuEl.setAttribute === 'function' && menuEl.getAttribute('tabindex') === null) {
                        menuEl.setAttribute('tabindex', '-1');
                    }
                    safeFocus(menuEl);
                }
            }
            return menuEl;
        },

        closeMenu(menuEl, options = {}) {
            let idx = -1;
            if (menuEl) {
                idx = findStackIndex(menuEl, 'menu');
            } else {
                for (let i = stack.length - 1; i >= 0; i--) {
                    if (stack[i].type === 'menu') {
                        idx = i;
                        break;
                    }
                }
            }
            if (idx === -1) {
                if (options.triggerEl && typeof options.triggerEl.setAttribute === 'function') {
                    options.triggerEl.setAttribute('aria-expanded', 'false');
                }
                return false;
            }
            detachEntry(idx, options);
            return true;
        },

        openDisclosure(el, options = {}) {
            if (!el) return null;
            ensureKeydownListener();

            const triggerEl = options.triggerEl || null;
            if (triggerEl && typeof triggerEl.setAttribute === 'function') {
                triggerEl.setAttribute('aria-expanded', 'true');
            }

            const existingIdx = findStackIndex(el, 'disclosure');
            if (existingIdx !== -1) {
                const [existing] = stack.splice(existingIdx, 1);
                if (triggerEl) existing.triggerEl = triggerEl;
                if (options.onClose) existing.onClose = options.onClose;
                stack.push(existing);
            } else {
                const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
                stack.push({
                    type: 'disclosure',
                    el,
                    triggerEl,
                    returnFocusTo: options.returnFocusTo || triggerEl || activeEl || null,
                    onClose: typeof options.onClose === 'function' ? options.onClose : null
                });
            }
            return el;
        },

        closeDisclosure(el, options = {}) {
            let idx = -1;
            if (el) {
                idx = findStackIndex(el, 'disclosure');
            } else {
                for (let i = stack.length - 1; i >= 0; i--) {
                    if (stack[i].type === 'disclosure') {
                        idx = i;
                        break;
                    }
                }
            }
            if (idx === -1) {
                if (options.triggerEl && typeof options.triggerEl.setAttribute === 'function') {
                    options.triggerEl.setAttribute('aria-expanded', 'false');
                }
                return false;
            }
            detachEntry(idx, options);
            return true;
        },

        closeTopOverlay(options = {}) {
            if (stack.length === 0) return false;
            const top = stack[stack.length - 1];
            if (top.onClose) {
                const onClose = top.onClose;
                top.onClose = null;
                try {
                    onClose(options);
                } catch (_) {}
                const stillIdx = stack.indexOf(top);
                if (stillIdx !== -1) {
                    detachEntry(stillIdx, options);
                }
                return true;
            }
            detachEntry(stack.length - 1, options);
            return true;
        },

        hasOpenOverlay() {
            return stack.length > 0;
        },

        hasBlockingOverlay() {
            return stack.some((entry) => entry.type === 'dialog' || entry.type === 'menu');
        },

        getTopOverlay() {
            return stack.length > 0 ? stack[stack.length - 1] : null;
        },

        getStack() {
            return stack.slice();
        },

        reset() {
            stack.length = 0;
            Array.from(inertBackups.keys()).forEach(restoreInertOnElement);
        }
    };

    if (globalScope) {
        globalScope.overlayA11y = overlayA11y;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = overlayA11y;
    }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
