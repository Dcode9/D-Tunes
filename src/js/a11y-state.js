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

        const a11yState = {
            syncToggleButton,
            syncDisclosure,
            syncTabGroup,
            syncCurrentNav
        };

        if (typeof window !== 'undefined') {
            window.a11yState = a11yState;
            window.syncToggleButton = syncToggleButton;
            window.syncDisclosure = syncDisclosure;
            window.syncTabGroup = syncTabGroup;
            window.syncCurrentNav = syncCurrentNav;
        }

        if (typeof module !== 'undefined' && module.exports) {
            module.exports = a11yState;
        }
