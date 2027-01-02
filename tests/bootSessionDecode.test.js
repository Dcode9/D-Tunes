const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const bootSource = fs.readFileSync(path.join(ROOT, 'src/js/boot.js'), 'utf8');

function toBase64Url(value, { stripPadding = true } = {}) {
  const b64 = Buffer.from(value, 'utf8').toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return stripPadding ? b64.replace(/=+$/, '') : b64;
}

function runBootWithUrl({ search = '', hash = '', userAgent = 'Mozilla/5.0 (Windows NT 10.0)' } = {}) {
  let replacedUrl = null;
  let hrefUrl = null;
  const fetchCalls = [];
  const attrs = new Map();
  const classList = new Set();

  const sandbox = {
    window: null,
    location: {
      search,
      hash,
      replace: (url) => { replacedUrl = String(url); },
      get href() { return hrefUrl; },
      set href(url) { hrefUrl = String(url); },
    },
    navigator: { userAgent, platform: 'Win32', maxTouchPoints: 0 },
    URLSearchParams,
    Uint8Array,
    TextDecoder,
    atob: (str) => Buffer.from(str, 'base64').toString('binary'),
    // Explicitly omit global escape() to prove boot.js does not depend on deprecated Annex B syntax
    escape: undefined,
    localStorage: { getItem: () => null, setItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    fetch: (url, opts) => {
      fetchCalls.push({ url, opts });
      return Promise.resolve({ status: 200 });
    },
    setTimeout: () => 0,
    document: {
      readyState: 'loading',
      documentElement: {
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        removeAttribute: (k) => attrs.delete(k),
        classList: { add: (c) => classList.add(c) },
      },
      addEventListener: () => {},
      getElementById: () => null,
    },
    console,
  };
  sandbox.window = sandbox;

  vm.runInNewContext(bootSource, sandbox, { filename: 'src/js/boot.js' });

  const handoffUrl = replacedUrl || hrefUrl || '';
  const queryIndex = handoffUrl.indexOf('?');
  const handoffParams = queryIndex >= 0 ? new URLSearchParams(handoffUrl.slice(queryIndex + 1)) : new URLSearchParams();
  return {
    handoffUrl,
    handoffParams,
    fetchCalls,
    stoppedWebApp: Boolean(sandbox.window.__STOP_DVERSE_WEB_APP__),
    handoffActive: classList.has('dtunes-handoff-active'),
  };
}

test('boot.js decodes ASCII dverse_session without global escape()', () => {
  const payload = JSON.stringify({
    access_token: 'ascii-access-token-123',
    refresh_token: 'ascii-refresh-token-456',
  });
  const encoded = toBase64Url(payload);
  const res = runBootWithUrl({
    search: `?desktop_auth=1&nonce=test-nonce&dverse_session=${encoded}`,
  });

  assert.equal(res.stoppedWebApp, true);
  assert.equal(res.handoffParams.get('access_token'), 'ascii-access-token-123');
  assert.equal(res.handoffParams.get('refresh_token'), 'ascii-refresh-token-456');
  assert.equal(res.fetchCalls.length, 1);
  assert.deepEqual(JSON.parse(res.fetchCalls[0].opts.body), {
    access_token: 'ascii-access-token-123',
    refresh_token: 'ascii-refresh-token-456',
    nonce: 'test-nonce',
  });
});

test('boot.js decodes UTF-8 multi-byte characters and unpadded base64url payloads via TextDecoder', () => {
  // Include UTF-8 multi-byte characters and payload length that requires '=' padding and '-'/'_' chars
  const payload = JSON.stringify({
    access_token: 'tok-🎵-café-हिन्दी-日本語',
    refresh_token: 'ref-✨-résumé',
    note: '>>>???',
  });
  const encoded = toBase64Url(payload, { stripPadding: true });
  assert.ok(!encoded.endsWith('='), 'test payload should be unpadded base64url');

  const res = runBootWithUrl({
    hash: `#desktop_auth=1&dverse_session=${encoded}`,
  });

  assert.equal(res.stoppedWebApp, true);
  assert.equal(res.handoffParams.get('access_token'), 'tok-🎵-café-हिन्दी-日本語');
  assert.equal(res.handoffParams.get('refresh_token'), 'ref-✨-résumé');
});

test('boot.js preserves existing URL tokens and falls back to URL refresh_token when omitted in dverse_session', () => {
  // Case 1: dverse_session omits refresh_token, existing URL refresh_token must be preserved
  const partialEncoded = toBase64Url(JSON.stringify({ access_token: 'decoded-access' }));
  const partialRes = runBootWithUrl({
    search: `?desktop_auth=1&refresh_token=existing-refresh&dverse_session=${partialEncoded}`,
  });
  assert.equal(partialRes.handoffParams.get('access_token'), 'decoded-access');
  assert.equal(partialRes.handoffParams.get('refresh_token'), 'existing-refresh');

  // Case 2: Both access_token and refresh_token already present in URL -> dverse_session is not decoded to overwrite them
  const overrideEncoded = toBase64Url(JSON.stringify({
    access_token: 'should-not-overwrite-access',
    refresh_token: 'should-not-overwrite-refresh',
  }));
  const existingRes = runBootWithUrl({
    search: `?desktop_auth=1&access_token=url-access&refresh_token=url-refresh&dverse_session=${overrideEncoded}`,
  });
  assert.equal(existingRes.handoffParams.get('access_token'), 'url-access');
  assert.equal(existingRes.handoffParams.get('refresh_token'), 'url-refresh');
});

test('boot.js handles malformed base64url and invalid JSON dverse_session payloads without breaking bootstrap', () => {
  const malformedB64 = runBootWithUrl({
    search: '?desktop_auth=1&dverse_session=%%%not-valid-base64%%%',
  });
  assert.equal(malformedB64.stoppedWebApp, true);
  assert.equal(malformedB64.handoffActive, true);
  assert.equal(malformedB64.handoffParams.get('access_token'), null);

  const invalidJson = runBootWithUrl({
    search: `?desktop_auth=1&dverse_session=${toBase64Url('{not-valid-json')}`,
  });
  assert.equal(invalidJson.stoppedWebApp, true);
  assert.equal(invalidJson.handoffActive, true);
  assert.equal(invalidJson.handoffParams.get('access_token'), null);
});
