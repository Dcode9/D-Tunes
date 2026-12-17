const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createTestEnvironment } = require('./testHarness');

function b64url(obj) {
    const str = JSON.stringify(obj);
    return Buffer.from(str, 'utf8')
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

function extractInlineScript(htmlPath) {
    const html = fs.readFileSync(htmlPath, 'utf8');
    const matches = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
    const inline = matches.map((m) => m[1].trim()).filter(Boolean);
    assert.ok(inline.length > 0, `Expected inline script in ${htmlPath}`);
    return inline[inline.length - 1];
}

function createAuthSandbox(urlString, initialCookie = '') {
    const env = createTestEnvironment();
    const parsedUrl = new URL(urlString);
    const cookieWrites = [];
    let cookieStore = initialCookie;

    const sandbox = env.window;
    sandbox.window = sandbox;
    sandbox.document = env.document;
    sandbox.localStorage = env.localStorage;
    sandbox.sessionStorage = env.sessionStorage;
    sandbox.navigator = env.navigator;
    sandbox.fetch = env.fetch;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.TextDecoder = TextDecoder;
    sandbox.TextEncoder = TextEncoder;
    sandbox.Uint8Array = Uint8Array;
    sandbox.btoa = btoa;
    sandbox.atob = atob;
    sandbox.console = console;
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.setInterval = setInterval;
    sandbox.clearInterval = clearInterval;
    sandbox.crypto = globalThis.crypto || require('crypto').webcrypto;
    sandbox.CustomEvent = globalThis.CustomEvent || class CustomEvent {
        constructor(type, opts = {}) {
            this.type = type;
            this.detail = opts.detail;
        }
    };

    const locationObj = {
        origin: parsedUrl.origin,
        pathname: parsedUrl.pathname,
        search: parsedUrl.search,
        hash: parsedUrl.hash,
        protocol: parsedUrl.protocol,
        hostname: parsedUrl.hostname,
        href: parsedUrl.href,
        replace: (next) => { locationObj.href = next; }
    };
    sandbox.location = locationObj;

    const replaceStateCalls = [];
    sandbox.history = {
        replaceState: (state, title, nextUrl) => {
            replaceStateCalls.push(nextUrl);
            const resolved = new URL(nextUrl, parsedUrl.origin);
            locationObj.pathname = resolved.pathname;
            locationObj.search = resolved.search;
            locationObj.hash = resolved.hash;
            locationObj.href = resolved.href;
        }
    };

    Object.defineProperty(env.document, 'cookie', {
        get: () => cookieStore,
        set: (val) => {
            const raw = String(val);
            cookieWrites.push(raw);
            const pair = raw.split(';')[0].trim();
            if (!pair.includes('=')) return;
            const k = pair.split('=')[0].trim();
            const isDeleting = /expires=Thu,\s*01 Jan 1970/i.test(raw) || /max-age=0\b/i.test(raw);
            const existing = cookieStore
                ? cookieStore.split('; ').filter((c) => c && !c.startsWith(k + '='))
                : [];
            if (!isDeleting) existing.push(pair);
            cookieStore = existing.join('; ');
        },
        configurable: true
    });

    // Populate DOM nodes used by auth.html
    for (const id of ['card', 'icon', 'title', 'desc', 'open-app-btn', 'continue-web-btn', 'hint']) {
        const el = env.document.getElementById(id);
        env.document.body.appendChild(el);
    }

    return { env, sandbox, cookieWrites, replaceStateCalls, getCookieStore: () => cookieStore };
}

const dverseClientCode = fs.readFileSync(path.join(__dirname, '../src/js/dverseClient.js'), 'utf8');
const authHtmlScript = extractInlineScript(path.join(__dirname, '../auth.html'));

test('Auth Security: PKCE Enforcement & Origin-Scoped Token Storage', async (t) => {
    const inertPayload = {
        access_token: 'inert_access_marker_1',
        refresh_token: 'inert_refresh_marker_1'
    };

    await t.test('dverseClient rejects ?dverse_session= query param, strips URL, and never writes .d-verse.in cookie', async () => {
        const url = `https://tunes.d-verse.in/?dverse_session=${b64url(inertPayload)}&keep=1`;
        const { sandbox, cookieWrites, replaceStateCalls } = createAuthSandbox(url);
        let setSessionCalls = [];

        sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    setSession: async (args) => {
                        setSessionCalls.push(args);
                        return { data: { session: args }, error: null };
                    },
                    exchangeCodeForSession: async () => ({ data: { session: null }, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                }
            })
        };

        vm.runInNewContext(dverseClientCode, sandbox);
        const session = await sandbox.dverse.getSession();

        assert.strictEqual(session, null);
        assert.strictEqual(setSessionCalls.length, 0, 'client.auth.setSession must NOT be called');
        assert.ok(replaceStateCalls.length > 0, 'Unsolicited URL param must be stripped');
        assert.ok(!sandbox.location.search.includes('dverse_session='), 'dverse_session removed from search');
        assert.ok(sandbox.location.search.includes('keep=1'), 'Unrelated query params preserved');
        assert.strictEqual(
            cookieWrites.some((c) => c.includes('dverse_auth_tokens') && c.includes('domain=.d-verse.in')),
            false,
            'document.cookie must NOT receive dverse_auth_tokens with domain=.d-verse.in'
        );
    });

    await t.test('dverseClient rejects #access_token=&refresh_token= hash params without calling setSession', async () => {
        const url = 'https://tunes.d-verse.in/#access_token=inert_access_marker_2&refresh_token=inert_refresh_marker_2&token_type=bearer';
        const { sandbox, cookieWrites, replaceStateCalls } = createAuthSandbox(url);
        let setSessionCalled = false;

        sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    setSession: async () => {
                        setSessionCalled = true;
                        return { data: { session: inertPayload }, error: null };
                    },
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                }
            })
        };

        vm.runInNewContext(dverseClientCode, sandbox);
        const session = await sandbox.dverse.getSession();

        assert.strictEqual(session, null);
        assert.strictEqual(setSessionCalled, false, 'client.auth.setSession must NOT be called for hash tokens');
        assert.ok(replaceStateCalls.length > 0, 'Hash auth params must be stripped');
        assert.strictEqual(sandbox.location.hash, '', 'Hash should be cleared');
        assert.strictEqual(cookieWrites.length, 0, 'No cookies should be written');
    });

    await t.test('dverseClient rejects unsolicited ?code= without matching sessionStorage state verifier', async () => {
        const url = 'https://tunes.d-verse.in/?code=attacker_pkce_code&state=forged_state';
        const { sandbox, replaceStateCalls } = createAuthSandbox(url);
        let exchangeCalled = false;

        sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    exchangeCodeForSession: async () => {
                        exchangeCalled = true;
                        return { data: { session: inertPayload }, error: null };
                    },
                    setSession: async () => ({ data: { session: null }, error: null }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                }
            })
        };

        vm.runInNewContext(dverseClientCode, sandbox);
        const session = await sandbox.dverse.getSession();

        assert.strictEqual(session, null);
        assert.strictEqual(exchangeCalled, false, 'exchangeCodeForSession must NOT run without matching state');
        assert.ok(replaceStateCalls.length > 0, 'URL code/state params must be cleaned');
        assert.ok(!sandbox.location.search.includes('code='));
        assert.ok(!sandbox.location.search.includes('state='));
    });

    await t.test('dverseClient never overwrites an existing valid session from URL params and never sets subdomain cookie', async () => {
        const url = `https://tunes.d-verse.in/?dverse_session=${b64url(inertPayload)}&code=attacker_code&state=forged`;
        const { sandbox, cookieWrites } = createAuthSandbox(url);
        const existingSession = {
            access_token: 'legit_access',
            refresh_token: 'legit_refresh',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: 'legit_user', email: 'legit@d-verse.in' }
        };
        let setSessionCalled = false;
        let exchangeCalled = false;

        sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: existingSession }, error: null }),
                    setSession: async () => { setSessionCalled = true; return { data: { session: null }, error: null }; },
                    exchangeCodeForSession: async () => { exchangeCalled = true; return { data: { session: null }, error: null }; },
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                }
            })
        };

        vm.runInNewContext(dverseClientCode, sandbox);
        const session = await sandbox.dverse.getSession();

        assert.strictEqual(session.user.id, 'legit_user');
        assert.strictEqual(setSessionCalled, false);
        assert.strictEqual(exchangeCalled, false);
        assert.strictEqual(
            cookieWrites.some((c) => c.includes('dverse_auth_tokens')),
            false,
            'dverse_auth_tokens cookie must NOT be written when persisting valid session'
        );
    });

    await t.test('dverseClient expires legacy dverse_auth_tokens cookie on startup without breaking localStorage session', async () => {
        const legacyCookie = `dverse_auth_tokens=${encodeURIComponent(JSON.stringify(inertPayload))}`;
        const { sandbox, cookieWrites, getCookieStore } = createAuthSandbox('https://tunes.d-verse.in/', legacyCookie);

        const localSession = {
            access_token: 'local_valid_access',
            refresh_token: 'local_valid_refresh',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user_id: 'local_user_1',
            email: 'local@d-verse.in'
        };
        sandbox.localStorage.setItem('dverse_session_cache', JSON.stringify(localSession));

        sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    setSession: async ({ access_token, refresh_token }) => ({
                        data: {
                            session: {
                                access_token,
                                refresh_token,
                                expires_at: localSession.expires_at,
                                user: { id: 'local_user_1', email: 'local@d-verse.in' }
                            }
                        },
                        error: null
                    }),
                    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
                    signOut: async () => ({ error: null })
                }
            })
        };

        vm.runInNewContext(dverseClientCode, sandbox);

        assert.ok(
            cookieWrites.some((c) => c.includes('dverse_auth_tokens=;') && c.includes('expires=Thu, 01 Jan 1970') && c.includes('domain=.d-verse.in')),
            'Legacy cookie must be expired on .d-verse.in'
        );
        assert.ok(
            cookieWrites.some((c) => c.includes('dverse_auth_tokens=;') && c.includes('expires=Thu, 01 Jan 1970') && !c.includes('domain=')),
            'Legacy cookie must be expired on host-only domain'
        );
        assert.strictEqual(getCookieStore(), '', 'Legacy cookie removed from document.cookie');

        const restored = await sandbox.dverse.getSession();
        assert.ok(restored, 'Single-origin localStorage session still restores cleanly');
        assert.strictEqual(restored.user.id, 'local_user_1');
        assert.strictEqual(
            cookieWrites.some((c) => c.includes('dverse_auth_tokens=') && !c.includes('expires=Thu, 01 Jan 1970')),
            false,
            'Restored session must NOT re-write dverse_auth_tokens cookie'
        );
    });

    await t.test('auth.html rejects ?dverse_session= and #access_token=&refresh_token= without persisting or setting cookies', () => {
        for (const attackUrl of [
            `https://tunes.d-verse.in/auth.html?dverse_session=${b64url(inertPayload)}`,
            'https://tunes.d-verse.in/auth.html#access_token=inert_access_marker_1&refresh_token=inert_refresh_marker_1'
        ]) {
            const { sandbox, cookieWrites } = createAuthSandbox(attackUrl);
            let exchangeCalled = false;

            sandbox.supabase = {
                createClient: () => ({
                    auth: {
                        exchangeCodeForSession: async () => {
                            exchangeCalled = true;
                            return { data: { session: inertPayload }, error: null };
                        }
                    }
                })
            };

            vm.runInNewContext(authHtmlScript, sandbox);

            assert.strictEqual(exchangeCalled, false);
            assert.strictEqual(sandbox.localStorage.getItem('dverse_session_cache'), null, 'Must not persist raw URL tokens to localStorage');
            assert.strictEqual(sandbox.localStorage.getItem('dverse_auth_tokens'), null, 'Must not persist raw URL tokens to localStorage');
            assert.strictEqual(
                cookieWrites.some((c) => c.includes('dverse_auth_tokens')),
                false,
                'Must not set dverse_auth_tokens cookie'
            );
            assert.strictEqual(sandbox.document.getElementById('card').classList.contains('error'), true, 'Error UI shown');
        }
    });

    await t.test('auth.html enforces sessionStorage state nonce on PKCE code exchange and never writes subdomain cookie', async () => {
        // 1. Start Google sign-in and capture generated state nonce
        const startCtx = createAuthSandbox('https://tunes.d-verse.in/auth.html?start=1');
        let capturedRedirectTo = null;
        startCtx.sandbox.supabase = {
            createClient: () => ({
                auth: {
                    signInWithOAuth: async ({ options }) => {
                        capturedRedirectTo = options.redirectTo;
                        return { data: { url: 'https://accounts.google.com/o/oauth2/auth' }, error: null };
                    }
                }
            })
        };
        vm.runInNewContext(authHtmlScript, startCtx.sandbox);

        const storedState = startCtx.sandbox.sessionStorage.getItem('dverse_oauth_state');
        assert.ok(storedState && storedState.length >= 16, 'startGoogleSignIn stores state nonce in sessionStorage');
        assert.ok(capturedRedirectTo && capturedRedirectTo.includes(`state=${encodeURIComponent(storedState)}`), 'redirectTo includes state nonce');

        // 2. Callback with mismatched state must be rejected
        const badCb = createAuthSandbox(`https://tunes.d-verse.in/auth.html?code=valid_code&state=wrong_state`);
        badCb.sandbox.sessionStorage.setItem('dverse_oauth_state', storedState);
        let badExchangeCalled = false;
        badCb.sandbox.supabase = {
            createClient: () => ({
                auth: {
                    exchangeCodeForSession: async () => {
                        badExchangeCalled = true;
                        return { data: { session: inertPayload }, error: null };
                    }
                }
            })
        };
        vm.runInNewContext(authHtmlScript, badCb.sandbox);
        assert.strictEqual(badExchangeCalled, false, 'Mismatched state must reject PKCE exchange');
        assert.strictEqual(badCb.sandbox.localStorage.getItem('dverse_session_cache'), null);

        // 3. Callback with matching state succeeds via exchangeCodeForSession and writes only single-origin storage
        const goodCb = createAuthSandbox(`https://tunes.d-verse.in/auth.html?code=valid_code_777&state=${encodeURIComponent(storedState)}`);
        goodCb.sandbox.sessionStorage.setItem('dverse_oauth_state', storedState);
        let exchangedCode = null;
        const pkceSession = {
            access_token: 'pkce_access_777',
            refresh_token: 'pkce_refresh_777',
            expires_in: 3600,
            token_type: 'bearer',
            user: { id: 'u_777', email: 'pkce@d-verse.in' }
        };
        goodCb.sandbox.supabase = {
            createClient: () => ({
                auth: {
                    exchangeCodeForSession: async (code) => {
                        exchangedCode = code;
                        return { data: { session: pkceSession }, error: null };
                    }
                }
            })
        };
        vm.runInNewContext(authHtmlScript, goodCb.sandbox);
        await new Promise((r) => setTimeout(r, 20));

        assert.strictEqual(exchangedCode, 'valid_code_777');
        assert.strictEqual(goodCb.sandbox.sessionStorage.getItem('dverse_oauth_state'), null, 'State nonce consumed after use');
        const saved = JSON.parse(goodCb.sandbox.localStorage.getItem('dverse_session_cache'));
        assert.strictEqual(saved.refresh_token, 'pkce_refresh_777');
        assert.strictEqual(
            goodCb.cookieWrites.some((c) => c.includes('dverse_auth_tokens')),
            false,
            'auth.html must NOT write dverse_auth_tokens cookie'
        );
    });

    await t.test('dverseClient and auth.html preserve safe Vercel preview origins and reject untrusted return_to origins', async () => {
        const previewOrigin = 'https://d-tunes-git-stitch-integration-prs-143-144-145-dcode9.vercel.app';

        // 1. dverseClient origin allowlist and signInWithGoogle on Vercel preview
        const previewCtx = createAuthSandbox(`${previewOrigin}/`);
        previewCtx.sandbox.supabase = {
            createClient: () => ({
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null }),
                    signInWithOAuth: async () => ({ data: { url: 'https://accounts.google.com/o/oauth2/auth' }, error: null })
                }
            })
        };
        vm.runInNewContext(dverseClientCode, previewCtx.sandbox);

        assert.strictEqual(previewCtx.sandbox.dverse.isAllowedAuthOrigin('https://tunes.d-verse.in'), true);
        assert.strictEqual(previewCtx.sandbox.dverse.isAllowedAuthOrigin(previewOrigin), true);
        assert.strictEqual(previewCtx.sandbox.dverse.isAllowedAuthOrigin('http://localhost:3000'), true);
        assert.strictEqual(previewCtx.sandbox.dverse.isAllowedAuthOrigin('http://127.0.0.1:49200'), true);
        assert.strictEqual(previewCtx.sandbox.dverse.isAllowedAuthOrigin('https://evil.vercel.app'), false);
        assert.strictEqual(previewCtx.sandbox.dverse.isAllowedAuthOrigin('https://attacker.example'), false);
        assert.strictEqual(previewCtx.sandbox.dverse.resolveAuthOrigin(previewOrigin), previewOrigin);
        assert.strictEqual(previewCtx.sandbox.dverse.resolveAuthOrigin('https://attacker.example'), 'https://tunes.d-verse.in');

        await previewCtx.sandbox.dverse.signInWithGoogle();
        assert.ok(
            previewCtx.sandbox.location.href.startsWith(`${previewOrigin}/auth.html?start=1`),
            `Expected signInWithGoogle on Vercel preview to stay on preview origin, got: ${previewCtx.sandbox.location.href}`
        );

        // 2. auth.html on Vercel preview passes preview origin redirectTo and rejects forged return_to
        const authStart = createAuthSandbox(`${previewOrigin}/auth.html?start=1&return_to=${encodeURIComponent('https://attacker.example/steal')}`);
        let previewRedirectTo = null;
        authStart.sandbox.supabase = {
            createClient: () => ({
                auth: {
                    signInWithOAuth: async ({ options }) => {
                        previewRedirectTo = options.redirectTo;
                        return { data: { url: 'https://accounts.google.com/o/oauth2/auth' }, error: null };
                    }
                }
            })
        };
        vm.runInNewContext(authHtmlScript, authStart.sandbox);
        assert.ok(
            previewRedirectTo && previewRedirectTo.startsWith(`${previewOrigin}/auth.html?`),
            `Expected auth.html redirectTo to preserve Vercel preview origin, got: ${previewRedirectTo}`
        );
        assert.ok(
            !previewRedirectTo.includes('attacker.example'),
            'Forged untrusted return_to must be replaced with safe preview origin'
        );

        // 3. auth.html callback on Vercel preview redirects back to preview origin root
        const storedState = authStart.sandbox.sessionStorage.getItem('dverse_oauth_state');
        const authCb = createAuthSandbox(`${previewOrigin}/auth.html?code=preview_code_1&state=${encodeURIComponent(storedState)}`);
        authCb.sandbox.sessionStorage.setItem('dverse_oauth_state', storedState);
        let replacedUrl = null;
        authCb.sandbox.location.replace = (u) => { replacedUrl = u; };
        authCb.sandbox.setTimeout = (fn) => { fn(); return 0; };
        authCb.sandbox.supabase = {
            createClient: () => ({
                auth: {
                    exchangeCodeForSession: async () => ({
                        data: {
                            session: {
                                access_token: 'preview_at',
                                refresh_token: 'preview_rt',
                                expires_in: 3600,
                                token_type: 'bearer',
                                user: { id: 'u_prev', email: 'prev@d-verse.in' }
                            }
                        },
                        error: null
                    })
                }
            })
        };
        vm.runInNewContext(authHtmlScript, authCb.sandbox);
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(replacedUrl, `${previewOrigin}/`, 'Completed web sign-in on preview must return to preview origin');
    });
});
