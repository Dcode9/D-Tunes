        // ============================================
        // CENTRAL OVERLAY STACK & HISTORY SYNCHRONIZER
        // ============================================
        const overlayStack = (() => {
            const _stack = [];
            const _fallbacks = [];
            let _seq = 0;
            let _inPopstate = false;
            let _inClosing = new Set();
            let _pendingHistoryBacks = 0;

            const _canUseHistory = () => (
                typeof window !== 'undefined' &&
                window.history &&
                typeof window.history.pushState === 'function'
            );

            const _getCurrentUrl = () => {
                if (typeof window === 'undefined' || !window.location) return '/';
                return `${window.location.pathname || '/'}${window.location.search || ''}${window.location.hash || ''}`;
            };

            const _getStateOverlayToken = (stateObj) => {
                const st = stateObj !== undefined
                    ? stateObj
                    : (typeof window !== 'undefined' && window.history ? window.history.state : null);
                return (st && typeof st === 'object' && st.__dtunesOverlay && st.__dtunesOverlay.token)
                    ? String(st.__dtunesOverlay.token)
                    : null;
            };

            const _cleanupBodyClasses = (bodyClasses) => {
                if (!Array.isArray(bodyClasses) || bodyClasses.length === 0) return;
                if (typeof document === 'undefined' || !document.body || !document.body.classList) return;
                bodyClasses.forEach((cls) => {
                    if (cls) document.body.classList.remove(cls);
                });
            };

            const _stripOverlayFromHistoryState = () => {
                if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return;
                try {
                    const prev = (window.history.state && typeof window.history.state === 'object')
                        ? { ...window.history.state }
                        : {};
                    delete prev.__dtunesOverlay;
                    window.history.replaceState(prev, '', _getCurrentUrl());
                } catch (_) {}
            };

            const _findIndex = (id) => _stack.findIndex((entry) => entry && entry.id === id);

            const _isEntryOpen = (entry) => {
                if (!entry) return false;
                if (typeof entry.isOpen === 'function') {
                    try { return Boolean(entry.isOpen()); } catch (_) { return false; }
                }
                return true;
            };

            const _syncHistoryOnClose = (entry, options = {}) => {
                if (!entry || !entry.historyToken) return;
                if (options.fromPopstate || _inPopstate) return;
                if (options.syncHistory === false) return;

                const currentToken = _getStateOverlayToken();
                if (currentToken !== entry.historyToken) {
                    return;
                }

                if (options.replaceHistory) {
                    _stripOverlayFromHistoryState();
                    return;
                }

                if (typeof window !== 'undefined' && window.history && typeof window.history.back === 'function') {
                    _pendingHistoryBacks += 1;
                    // Safety net in case a mocked/non-browser history.back() never dispatches popstate
                    if (typeof setTimeout === 'function') {
                        const timer = setTimeout(() => {
                            if (_pendingHistoryBacks > 0) _pendingHistoryBacks -= 1;
                        }, 150);
                        if (timer && typeof timer.unref === 'function') timer.unref();
                    }
                    try {
                        window.history.back();
                    } catch (_) {
                        if (_pendingHistoryBacks > 0) _pendingHistoryBacks -= 1;
                    }
                }
            };

            const api = {
                open: (descriptor) => {
                    if (!descriptor || !descriptor.id) return null;
                    const id = String(descriptor.id);
                    const existingIdx = _findIndex(id);
                    if (existingIdx !== -1) {
                        const existing = _stack[existingIdx];
                        if (typeof descriptor.close === 'function') existing.close = descriptor.close;
                        if (Array.isArray(descriptor.bodyClasses)) existing.bodyClasses = descriptor.bodyClasses;
                        if (typeof descriptor.isOpen === 'function') existing.isOpen = descriptor.isOpen;
                        return existing;
                    }

                    const historyBacked = descriptor.historyBacked !== false;
                    let historyToken = null;
                    if (historyBacked && !_inPopstate && _canUseHistory()) {
                        const token = `ov_${++_seq}_${id}`;
                        try {
                            const prev = (window.history.state && typeof window.history.state === 'object')
                                ? { ...window.history.state }
                                : {};
                            const nextState = { ...prev, __dtunesOverlay: { id, token } };
                            window.history.pushState(nextState, '', _getCurrentUrl());
                            historyToken = token;
                        } catch (_) {
                            historyToken = null;
                        }
                    }

                    const entry = {
                        id,
                        close: typeof descriptor.close === 'function' ? descriptor.close : () => {},
                        bodyClasses: Array.isArray(descriptor.bodyClasses) ? descriptor.bodyClasses : [],
                        isOpen: typeof descriptor.isOpen === 'function' ? descriptor.isOpen : null,
                        historyBacked,
                        historyToken,
                    };
                    _stack.push(entry);
                    return entry;
                },

                close: (id, options = {}) => {
                    const key = String(id || '');
                    if (!key) return false;
                    const idx = _findIndex(key);
                    if (idx === -1) return false;

                    const [entry] = _stack.splice(idx, 1);
                    _cleanupBodyClasses(entry.bodyClasses);

                    if (!options.skipCallback && typeof entry.close === 'function' && !_inClosing.has(key)) {
                        _inClosing.add(key);
                        try {
                            entry.close({
                                fromStack: true,
                                fromPopstate: Boolean(options.fromPopstate || _inPopstate),
                                fromEscape: Boolean(options.fromEscape),
                            });
                        } finally {
                            _inClosing.delete(key);
                        }
                    }

                    _syncHistoryOnClose(entry, options);
                    return true;
                },

                has: (id) => _findIndex(String(id || '')) !== -1,

                size: () => _stack.length,

                peek: () => (_stack.length > 0 ? _stack[_stack.length - 1] : null),

                getStackIds: () => _stack.map((e) => e.id),

                registerFallback: (descriptor) => {
                    if (!descriptor || !descriptor.id || typeof descriptor.isOpen !== 'function' || typeof descriptor.close !== 'function') {
                        return;
                    }
                    const existingIdx = _fallbacks.findIndex((f) => f.id === descriptor.id);
                    if (existingIdx !== -1) {
                        _fallbacks[existingIdx] = descriptor;
                    } else {
                        _fallbacks.push(descriptor);
                    }
                },

                dismissTop: (options = {}) => {
                    while (_stack.length > 0) {
                        const top = _stack[_stack.length - 1];
                        if (!_isEntryOpen(top)) {
                            _stack.pop();
                            _cleanupBodyClasses(top.bodyClasses);
                            _syncHistoryOnClose(top, options);
                            continue;
                        }
                        return api.close(top.id, options);
                    }

                    for (let i = 0; i < _fallbacks.length; i += 1) {
                        const fb = _fallbacks[i];
                        let open = false;
                        try { open = Boolean(fb.isOpen()); } catch (_) { open = false; }
                        if (open) {
                            _cleanupBodyClasses(fb.bodyClasses);
                            try {
                                fb.close({
                                    fromStack: true,
                                    fromPopstate: Boolean(options.fromPopstate),
                                    fromEscape: Boolean(options.fromEscape),
                                });
                            } catch (_) {}
                            return true;
                        }
                    }
                    return false;
                },

                handlePopstate: (event) => {
                    if (_pendingHistoryBacks > 0) {
                        _pendingHistoryBacks -= 1;
                        return true;
                    }

                    const stateToken = _getStateOverlayToken(event && 'state' in event ? event.state : undefined);

                    // Find the top-most history-backed overlay in the stack
                    let topHistoryIdx = -1;
                    for (let i = _stack.length - 1; i >= 0; i -= 1) {
                        if (_stack[i] && _stack[i].historyToken) {
                            topHistoryIdx = i;
                            break;
                        }
                    }

                    if (topHistoryIdx !== -1 && _stack[topHistoryIdx].historyToken !== stateToken) {
                        const prevInPopstate = _inPopstate;
                        _inPopstate = true;
                        try {
                            // Dismiss any transient non-history overlays sitting above the popped history overlay
                            while (_stack.length - 1 > topHistoryIdx) {
                                const transient = _stack.pop();
                                _cleanupBodyClasses(transient.bodyClasses);
                                if (typeof transient.close === 'function' && !_inClosing.has(transient.id)) {
                                    _inClosing.add(transient.id);
                                    try {
                                        transient.close({ fromStack: true, fromPopstate: true });
                                    } finally {
                                        _inClosing.delete(transient.id);
                                    }
                                }
                            }
                            const [entry] = _stack.splice(topHistoryIdx, 1);
                            _cleanupBodyClasses(entry.bodyClasses);
                            if (typeof entry.close === 'function' && !_inClosing.has(entry.id)) {
                                _inClosing.add(entry.id);
                                try {
                                    entry.close({ fromStack: true, fromPopstate: true });
                                } finally {
                                    _inClosing.delete(entry.id);
                                }
                            }
                        } finally {
                            _inPopstate = prevInPopstate;
                        }
                        return true;
                    }

                    // No history-backed overlay was popped; clean up any transient non-history overlays (e.g. context menu)
                    // and return false so the route view syncs with the popped URL.
                    if (_stack.length > 0 && !_stack[_stack.length - 1].historyToken) {
                        const prevInPopstate = _inPopstate;
                        _inPopstate = true;
                        try {
                            while (_stack.length > 0 && !_stack[_stack.length - 1].historyToken) {
                                const transient = _stack.pop();
                                _cleanupBodyClasses(transient.bodyClasses);
                                if (typeof transient.close === 'function' && !_inClosing.has(transient.id)) {
                                    _inClosing.add(transient.id);
                                    try {
                                        transient.close({ fromStack: true, fromPopstate: true });
                                    } finally {
                                        _inClosing.delete(transient.id);
                                    }
                                }
                            }
                        } finally {
                            _inPopstate = prevInPopstate;
                        }
                    }

                    return false;
                },

                clear: () => {
                    _stack.length = 0;
                    _pendingHistoryBacks = 0;
                    _inPopstate = false;
                    _inClosing.clear();
                },
            };

            return api;
        })();

        if (typeof window !== 'undefined') {
            window.overlayStack = overlayStack;
        }
