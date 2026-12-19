const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

const ABOUT_PAGES = [
  'about/index.html',
  'about/options/beatpads/index.html',
  'about/options/harp/index.html',
  'about/options/keys/index.html',
];

const EXPECTED_DOTS_RULE =
  '.dots{position:fixed;right:clamp(6px,2vw,28px);top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:4px;z-index:5}';
const EXPECTED_BUTTON_RULE =
  '.dots button{all:unset;cursor:pointer;display:flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:24px;min-height:24px;padding:0;margin:0}';

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const pwCache = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(pwCache)) {
    for (const entry of fs.readdirSync(pwCache)) {
      if (!entry.startsWith('chromium-')) continue;
      for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome']) {
        const full = path.join(pwCache, entry, rel);
        if (fs.existsSync(full)) return full;
      }
    }
  }
  return null;
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    let filePath = path.join(ROOT, urlPath);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime =
      ext === '.html'
        ? 'text/html; charset=utf-8'
        : ext === '.js'
          ? 'text/javascript; charset=utf-8'
          : ext === '.css'
            ? 'text/css; charset=utf-8'
            : ext === '.png'
              ? 'image/png'
              : 'application/octet-stream';
    res.writeHead(200, { 'content-type': mime });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function launchChromeCDP(chromePath) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtunes-chrome-'));
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools URL. stderr: ${stderr}`));
    }, 15000);

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });

    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early with code ${code}. stderr: ${stderr}`));
    });
  });

  const browserWs = new URL(wsUrl);
  const targetsRes = await fetch(`http://${browserWs.host}/json/list`);
  const targets = await targetsRes.json();
  const pageTarget = targets.find((t) => t.type === 'page');
  if (!pageTarget || !pageTarget.webSocketDebuggerUrl) {
    throw new Error('No page target found in headless Chrome');
  }

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method && listeners.has(msg.method)) {
      for (const cb of listeners.get(msg.method)) cb(msg.params);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function onceEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const set = listeners.get(method);
        if (set) set.delete(handler);
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);
      const handler = (params) => {
        clearTimeout(timer);
        const set = listeners.get(method);
        if (set) set.delete(handler);
        resolve(params);
      };
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method).add(handler);
    });
  }

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Runtime.evaluate failed'
      );
    }
    return res.result ? res.result.value : undefined;
  }

  async function close() {
    try {
      ws.close();
    } catch {}
    try {
      proc.kill('SIGKILL');
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }

  await send('Page.enable');
  await send('Runtime.enable');

  return { send, onceEvent, evaluate, close };
}

test('About and About options pages define 24px minimum target-size CSS rules and preserve media/noscript rules', () => {
  for (const relPath of ABOUT_PAGES) {
    const html = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.ok(
      html.includes(EXPECTED_DOTS_RULE),
      `${relPath} should define updated .dots positioning and gap`
    );
    assert.ok(
      html.includes(EXPECTED_BUTTON_RULE),
      `${relPath} should define 24px min-width/min-height flex box-sizing rules for .dots button`
    );
    assert.ok(
      !html.includes('padding:3px 8px;margin:-3px -8px'),
      `${relPath} should not retain legacy negative-margin .dots button sizing`
    );
    assert.ok(
      html.includes('.dots{right:8px}'),
      `${relPath} should preserve mobile .dots{right:8px} media query rule`
    );
    assert.ok(
      html.includes('.glow,.dots{display:none}'),
      `${relPath} should preserve prefers-reduced-motion .dots{display:none}`
    );
    assert.ok(
      html.includes('<noscript><style>#story,.dots{display:none}'),
      `${relPath} should preserve <noscript> .dots{display:none}`
    );
  }
});

test('About section buttons meet 24x24px minimum target size, have zero overlap, and pass axe-core target-size on desktop and mobile', async (t) => {
  const chromePath = findChromeBinary();
  if (!chromePath) {
    t.skip('No Chrome/Chromium binary found in environment');
    return;
  }

  let axeSource = null;
  try {
    axeSource = fs.readFileSync(require.resolve('axe-core'), 'utf8');
  } catch {
    // Fallback if node_modules is not installed
  }

  const { server, baseUrl } = await startStaticServer();
  const cdp = await launchChromeCDP(chromePath);

  try {
    const viewports = [
      { name: 'desktop', width: 1280, height: 800, mobile: false },
      { name: 'mobile', width: 390, height: 844, mobile: true },
    ];

    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mobile,
      });

      const loadDone = cdp.onceEvent('Page.loadEventFired');
      await cdp.send('Page.navigate', { url: `${baseUrl}/about/` });
      await loadDone;

      await cdp.evaluate(
        'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'
      );

      const layout = await cdp.evaluate(`(() => {
        const dotsEl = document.getElementById('dots');
        const buttons = [...document.querySelectorAll('#dots button')];
        const boxes = buttons.map((btn, idx) => {
          const rect = btn.getBoundingClientRect();
          const cs = getComputedStyle(btn);
          return {
            idx,
            label: btn.getAttribute('aria-label'),
            active: btn.classList.contains('on'),
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
            boxSizing: cs.boxSizing,
            padding: cs.padding,
            margin: cs.margin,
          };
        });
        const dotsRect = dotsEl.getBoundingClientRect();
        const heading = document.querySelector('#s0 h1');
        const headingRect = heading ? heading.getBoundingClientRect() : null;
        return {
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          dotsRect: {
            left: dotsRect.left,
            top: dotsRect.top,
            right: dotsRect.right,
            bottom: dotsRect.bottom,
            width: dotsRect.width,
            height: dotsRect.height,
          },
          headingRect: headingRect
            ? {
                left: headingRect.left,
                top: headingRect.top,
                right: headingRect.right,
                bottom: headingRect.bottom,
              }
            : null,
          boxes,
        };
      })()`);

      assert.equal(
        layout.boxes.length,
        5,
        `${vp.name}: expected 5 #dots buttons`
      );

      for (const box of layout.boxes) {
        assert.ok(
          box.width >= 24,
          `${vp.name}: button ${box.idx} (${box.label}) width ${box.width}px < 24px`
        );
        assert.ok(
          box.height >= 24,
          `${vp.name}: button ${box.idx} (${box.label}) height ${box.height}px < 24px`
        );
        assert.equal(box.boxSizing, 'border-box', `${vp.name}: box-sizing should be border-box`);
        assert.equal(box.padding, '0px', `${vp.name}: padding should be 0px`);
        assert.equal(box.margin, '0px', `${vp.name}: margin should be 0px`);
        assert.ok(
          box.left >= 0 && box.right <= layout.viewportWidth,
          `${vp.name}: button ${box.idx} horizontally outside viewport (${box.left}..${box.right} vs ${layout.viewportWidth})`
        );
        assert.ok(
          box.top >= 0 && box.bottom <= layout.viewportHeight,
          `${vp.name}: button ${box.idx} vertically outside viewport (${box.top}..${box.bottom} vs ${layout.viewportHeight})`
        );
      }

      for (let i = 1; i < layout.boxes.length; i++) {
        const prev = layout.boxes[i - 1];
        const curr = layout.boxes[i];
        assert.ok(
          prev.bottom <= curr.top,
          `${vp.name}: button ${i - 1} bottom (${prev.bottom}) overlaps button ${i} top (${curr.top})`
        );
        assert.ok(
          curr.top - prev.bottom >= 3.5,
          `${vp.name}: gap between button ${i - 1} and ${i} is ${curr.top - prev.bottom}px (expected ~4px)`
        );
      }

      if (layout.headingRect) {
        const overlapsHeading =
          layout.dotsRect.left < layout.headingRect.right &&
          layout.dotsRect.right > layout.headingRect.left &&
          layout.dotsRect.top < layout.headingRect.bottom &&
          layout.dotsRect.bottom > layout.headingRect.top;
        assert.equal(
          overlapsHeading,
          false,
          `${vp.name}: #dots should not overlap slide 0 headline`
        );
      }

      if (axeSource) {
        await cdp.evaluate(axeSource);
        const axeResult = await cdp.evaluate(`(async () => {
          const res = await window.axe.run(document, {
            runOnly: { type: 'rule', values: ['target-size'] }
          });
          return {
            violations: res.violations.map(v => ({
              id: v.id,
              impact: v.impact,
              nodes: v.nodes.map(n => ({ target: n.target, failureSummary: n.failureSummary }))
            })),
            passes: res.passes.map(p => p.id),
          };
        })()`);

        assert.equal(
          axeResult.violations.length,
          0,
          `${vp.name}: expected 0 axe-core target-size violations, got: ${JSON.stringify(axeResult.violations)}`
        );
        assert.ok(
          axeResult.passes.includes('target-size'),
          `${vp.name}: expected axe-core target-size rule to pass`
        );
      }
    }
  } finally {
    await cdp.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
