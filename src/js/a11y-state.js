        // ============================================
        // SHARED ACCESSIBILITY / ARIA STATE HELPERS
        // ============================================
        function _toElementList(target) {
            if (!target) return [];
            if (typeof target.setAttribute === 'function') return [target];
            if (typeof target.length === 'number' || typeof target[Symbol.iterator] === 'function') {
                return Array.from(target).filter(el => el && typeof el.setAttribute === 'function');
            }
            return [];
        }

        function _toggleClasses(el, classNames, force) {
            if (!el || !el.classList || typeof classNames !== 'string' || !classNames.trim()) return;
            classNames.trim().split(/\s+/).forEach(cls => {
                if (cls) el.classList.toggle(cls, force);
            });
        }

        function syncToggleButton(el, pressed, options = {}) {
            const isPressed = Boolean(pressed);
            const elements = _toElementList(el);
            for (const btn of elements) {
                btn.setAttribute('aria-pressed', isPressed ? 'true' : 'false');
                if (typeof options.label === 'string') {
                    btn.setAttribute('aria-label', options.label);
                }
                if (typeof options.title === 'string') {
                    btn.title = options.title;
                }
                if (typeof options.activeClass === 'string' && options.activeClass) {
                    _toggleClasses(btn, options.activeClass, isPressed);
                }
                if (typeof options.html === 'string') {
                    btn.innerHTML = options.html;
                }
            }
            return isPressed;
        }

        function syncDisclosure(trigger, expanded, options = {}) {
            const isExpanded = Boolean(expanded);
            const triggers = _toElementList(trigger);
            for (const el of triggers) {
                el.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
                if (typeof options.controls === 'string' && options.controls) {
                    el.setAttribute('aria-controls', options.controls);
                }
                if (typeof options.haspopup === 'string' && options.haspopup) {
                    el.setAttribute('aria-haspopup', options.haspopup);
                }
                if (typeof options.label === 'string') {
                    el.setAttribute('aria-label', options.label);
                }
                if (typeof options.activeClass === 'string' && options.activeClass) {
                    _toggleClasses(el, options.activeClass, isExpanded);
                }
            }
            return isExpanded;
        }

        function syncTabGroup(tabs, activeTab, options = {}) {
            const tabList = _toElementList(tabs);
            const activeClass = options.activeClass === undefined ? 'is-active' : options.activeClass;
            let activeElement = null;
            for (const tab of tabList) {
                const isActive = typeof activeTab === 'function' ? Boolean(activeTab(tab)) : tab === activeTab;
                tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
                if (typeof activeClass === 'string' && activeClass) {
                    _toggleClasses(tab, activeClass, isActive);
                }
                if (isActive) activeElement = tab;
            }
            return activeElement;
        }

        function syncCurrentNav(items, activeItem, options = {}) {
            const navItems = _toElementList(items);
            const currentValue = typeof options.currentValue === 'string' && options.currentValue ? options.currentValue : 'page';
            const activeClass = options.activeClass === undefined ? 'active' : options.activeClass;
            let activeElement = null;
            for (const item of navItems) {
                const isActive = typeof activeItem === 'function' ? Boolean(activeItem(item)) : item === activeItem;
                if (isActive) {
                    item.setAttribute('aria-current', currentValue);
                    activeElement = item;
                } else if (typeof item.removeAttribute === 'function') {
                    item.removeAttribute('aria-current');
                }
                if (typeof activeClass === 'string' && activeClass) {
                    _toggleClasses(item, activeClass, isActive);
                }
            }
            return activeElement;
        }

        const ROUTE_APP_NAME = "D'Tunes";

        function formatRouteTitle(title, appName = ROUTE_APP_NAME) {
            const brand = String(appName || ROUTE_APP_NAME).trim() || ROUTE_APP_NAME;
            const raw = String(title || '').replace(/\s+/g, ' ').trim();
            if (!raw || raw.toLowerCase() === brand.toLowerCase()) {
                return brand;
            }
            const suffix = ` - ${brand}`;
            if (raw.toLowerCase().endsWith(suffix.toLowerCase())) {
                return raw;
            }
            return `${raw}${suffix}`;
        }

        function _findRouteHeading(viewEl) {
            if (!viewEl) return null;
            if (typeof viewEl.querySelector === 'function') {
                const focusableHeading = viewEl.querySelector('h1[tabindex="-1"]');
                if (focusableHeading) return focusableHeading;
                const anyHeading = viewEl.querySelector('h1');
                if (anyHeading) return anyHeading;
            }
            if (typeof viewEl.querySelectorAll === 'function') {
                const headings = viewEl.querySelectorAll('h1');
                if (headings && headings.length > 0) return headings[0];
            }
            return null;
        }

        function _focusSafely(el) {
            if (!el || typeof el.focus !== 'function') return false;
            try {
                el.focus({ preventScroll: true });
            } catch (_) {
                try {
                    el.focus();
                } catch (__) {
                    return false;
                }
            }
            return true;
        }

        function _isVisibleHeading(el) {
            if (!el) return false;
            const tag = String(el.tagName || '').toUpperCase();
            if (!/^H[1-6]$/.test(tag)) return false;
            if (el.classList && typeof el.classList.contains === 'function' && el.classList.contains('sr-only')) {
                return false;
            }
            return true;
        }

        function announceRoute(message, options = {}) {
            const doc = options.doc || (typeof document !== 'undefined' ? document : null);
            const announcer = options.announcer || (doc && typeof doc.getElementById === 'function' ? doc.getElementById('route-announcer') : null);
            const text = String(message || '').replace(/\s+/g, ' ').trim();
            if (!announcer || !text) return '';
            if (!options.force && announcer.textContent === text) {
                return '';
            }
            announcer.textContent = text;
            return text;
        }

        function syncRouteA11y(options = {}) {
            const doc = options.doc || (typeof document !== 'undefined' ? document : null);
            const fullTitle = formatRouteTitle(options.title, options.appName || ROUTE_APP_NAME);
            if (doc && 'title' in doc || (doc && typeof doc === 'object')) {
                doc.title = fullTitle;
            }

            const viewEl = options.viewEl || (
                options.viewId && doc && typeof doc.getElementById === 'function'
                    ? doc.getElementById(options.viewId)
                    : null
            );
            const fallbackTarget = options.fallbackTarget !== undefined
                ? options.fallbackTarget
                : (doc && typeof doc.getElementById === 'function' ? doc.getElementById('main-container') : null);

            let focusedElement = null;
            let focusedVisibleHeading = false;

            if (!options.preserveFocus) {
                const candidate = options.focusTarget || _findRouteHeading(viewEl) || fallbackTarget;
                if (candidate) {
                    if (
                        typeof candidate.getAttribute === 'function' &&
                        candidate.getAttribute('tabindex') === null &&
                        typeof candidate.setAttribute === 'function' &&
                        /^H[1-6]$/.test(String(candidate.tagName || '').toUpperCase())
                    ) {
                        candidate.setAttribute('tabindex', '-1');
                    }
                    if (_focusSafely(candidate)) {
                        focusedElement = candidate;
                        focusedVisibleHeading = _isVisibleHeading(candidate);
                    }
                }
            }

            const announceMode = options.announce === undefined ? 'auto' : options.announce;
            const shouldAnnounce = announceMode === true || (announceMode === 'auto' && !focusedVisibleHeading);
            const rawAnnouncement = options.announcement !== undefined ? options.announcement : options.title;
            let announcementText = '';
            let announced = false;
            if (shouldAnnounce && rawAnnouncement) {
                announcementText = announceRoute(rawAnnouncement, {
                    doc,
                    announcer: options.announcer,
                    force: Boolean(options.forceAnnounce)
                });
                announced = Boolean(announcementText);
            }

            return {
                title: fullTitle,
                focusedElement,
                announced,
                announcementText
            };
        }

        const a11yState = {
            syncToggleButton,
            syncDisclosure,
            syncTabGroup,
            syncCurrentNav,
            formatRouteTitle,
            announceRoute,
            syncRouteA11y
        };

        if (typeof window !== 'undefined') {
            window.a11yState = a11yState;
            window.syncToggleButton = syncToggleButton;
            window.syncDisclosure = syncDisclosure;
            window.syncTabGroup = syncTabGroup;
            window.syncCurrentNav = syncCurrentNav;
            window.formatRouteTitle = formatRouteTitle;
            window.announceRoute = announceRoute;
            window.syncRouteA11y = syncRouteA11y;
        }

        if (typeof module !== 'undefined' && module.exports) {
            module.exports = a11yState;
        }
