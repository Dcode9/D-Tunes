'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const uiJs = fs.readFileSync(path.join(ROOT, 'src/js/ui.js'), 'utf8');
const searchJs = fs.readFileSync(path.join(ROOT, 'src/js/search.js'), 'utf8');
const playerJs = fs.readFileSync(path.join(ROOT, 'src/js/player.js'), 'utf8');
const ctxMenuJs = fs.readFileSync(path.join(ROOT, 'src/js/context-menu.js'), 'utf8');

function createMockElement(id = '') {
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id,
    innerHTML: '',
    textContent: '',
    value: '',
    selectedIndex: 0,
    options: [],
    style: {},
    children: [],
    offsetWidth: 220,
    offsetHeight: 280,
    classList: {
      add: (...cls) => cls.forEach((c) => classes.add(c)),
      remove: (...cls) => cls.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
    },
    addEventListener: (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    click: () => {
      if (typeof el.onclick === 'function') el.onclick({ stopPropagation() {} });
      (listeners.get('click') || []).forEach((fn) => fn({ stopPropagation() {} }));
    },
    focus: () => {},
    querySelector: (selector) => {
      if (selector === '[data-inline-retry="true"]' && el.innerHTML.includes('data-inline-retry="true"')) {
        if (!el._retryBtn) el._retryBtn = createMockElement('inline-retry-btn');
        return el._retryBtn;
      }
      if (selector === '[data-inline-error="true"]' && el.innerHTML.includes('data-inline-error="true"')) {
        return el;
      }
      return null;
    },
    get firstElementChild() {
      return el.innerHTML ? el : null;
    },
  };
  return el;
}

test('Requirement 1 & 3: ui.renderInlineError renders retry card and ui.openArtist wires retry on failure', () => {
  assert.ok(uiJs.includes('renderInlineError:'), 'ui.js must define ui.renderInlineError');
  assert.ok(uiJs.includes('data-inline-error="true"'), 'renderInlineError must mark card with data-inline-error');
  assert.ok(uiJs.includes('data-inline-retry="true"'), 'renderInlineError must render retry button');
  assert.ok(
    uiJs.includes('ui.renderInlineError(topSongsEl,'),
    'ui.openArtist catch block must render inline error into #artist-top-songs-list'
  );
  assert.ok(
    uiJs.includes('onRetry: () => ui.openArtist(artistId, fallbackName)'),
    'ui.openArtist retry button must re-invoke ui.openArtist'
  );

  // Execute renderInlineError directly in a lightweight sandbox
  const renderMatch = uiJs.match(/renderInlineError:\s*(\([\s\S]*?return target\.firstElementChild;\s*\})/);
  assert.ok(renderMatch, 'renderInlineError function body should be extractable');

  const container = createMockElement('trending-grid');
  let retried = 0;
  const ctx = vm.createContext({
    document: { getElementById: (id) => (id === 'trending-grid' ? container : null) },
    utils: { escapeHtml: (s) => String(s ?? '').replace(/</g, '&lt;').replace(/>/g, '&gt;') },
  });
  const renderInlineError = vm.runInContext(`(${renderMatch[1]})`, ctx);

  renderInlineError(container, {
    title: "Couldn't load Trending right now.",
    message: 'Check your connection and try again.',
    onRetry: () => { retried += 1; },
  });

  assert.ok(container.innerHTML.includes("Couldn't load Trending right now."));
  assert.ok(container.innerHTML.includes('Check your connection and try again.'));
  assert.ok(container.innerHTML.includes('Try again'));
  assert.ok(container._retryBtn, 'Retry button should be queried and wired');
  container._retryBtn.click();
  assert.equal(retried, 1, 'Clicking Try again must invoke onRetry callback');
});

test('Requirement 2: Home Trending clears skeletons and renders inline retry on error or empty list', () => {
  assert.ok(searchJs.includes('loadTrending:'), 'homeView must define loadTrending');
  assert.ok(
    searchJs.includes("title: \"Couldn't load Trending right now.\""),
    'Home Trending failure must show Trending error title'
  );
  assert.ok(
    searchJs.includes('onRetry: () => homeView.loadTrending()'),
    'Home Trending retry button must call homeView.loadTrending()'
  );
  assert.ok(
    !searchJs.includes('jiosaavnAPI.getTrending().then(') || !searchJs.includes('.catch(() => {});\n                }'),
    'Home Trending must not swallow errors with empty catch'
  );
});

test('Requirement 4 & 5: recoverFromAudioError and playDirect show error toasts while preserving offline warning', () => {
  // Offline warning toast preserved
  assert.ok(
    playerJs.includes("ui.showToast('Offline — streaming paused. Downloaded songs are ready to play.', 'warning', 4000)"),
    'Offline-mode warning toast must remain intact in recoverFromAudioError'
  );

  // Error toast before player.next() in recoverFromAudioError
  assert.ok(
    playerJs.includes('ui.showToast("Couldn\'t play this track. Skipping to next...", \'error\', 4000)'),
    'recoverFromAudioError must show error toast before skipping track'
  );

  // Error toast in playDirect catch block
  assert.ok(
    playerJs.includes("error?.name !== 'AbortError'") && playerJs.includes("ui.showToast(msg, 'error', 4000)"),
    'playDirect catch block must notify listener via ui.showToast on stream/playback failure'
  );
});

test('Requirement 6 & 7: Context menu shows Report broken stream on non-AI tracks and pre-selects Broken Audio in report modal', () => {
  // Default label in index.html
  assert.ok(
    indexHtml.includes('<span id="cm-report-ai-label">Report broken stream</span>'),
    'index.html should default #cm-report-ai-label to Report broken stream'
  );

  // Behavioral test of ctxMenu.init + ctxMenu.showSong + cmReportAi.onclick
  const ids = [
    'context-menu', 'cm-play-next', 'cm-add-queue', 'cm-add-playlist',
    'cm-like-song', 'cm-like-song-label', 'cm-add-library', 'cm-add-library-label',
    'cm-download', 'cm-download-label', 'cm-rec-divider',
    'cm-dislike-song', 'cm-dislike-song-label',
    'cm-report-ai', 'cm-report-ai-label',
    'cm-song-options', 'cm-playlist-options',
    'cm-pl-play', 'cm-pl-play-next', 'cm-pl-add-queue', 'cm-pl-edit', 'cm-pl-delete',
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, createMockElement(id)]));
  const songs = new Map([
    ['regular-1', { id: 's1', name: 'Regular Hit', artist: 'Artist A', _fromAiMix: false }],
    ['ai-1', { id: 's2', name: 'AI Pick', artist: 'Artist B', _fromAiMix: true }],
  ]);
  const openedReports = [];

  const sandbox = {
    document: {
      getElementById: (id) => elements[id] || null,
      addEventListener: () => {},
      body: { classList: createMockElement('body').classList },
    },
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      aiReportManager: {
        openReportModal: (opts) => openedReports.push(opts),
      },
    },
    songStore: { get: (id) => songs.get(id) },
    player: {
      isLiked: () => false,
      isInLibrary: () => false,
      isDisliked: () => false,
    },
    ui: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(`${ctxMenuJs}\nthis.__ctxMenu = ctxMenu;`, sandbox);
  const ctxMenu = sandbox.__ctxMenu;
  ctxMenu.init();

  // Regular (non-AI) track
  ctxMenu.showSong({ clientX: 100, clientY: 100 }, 'regular-1');
  assert.equal(elements['cm-dislike-song'].classList.contains('hidden'), true, 'Don\'t recommend must stay hidden for non-AI tracks');
  assert.equal(elements['cm-report-ai'].classList.contains('hidden'), false, '#cm-report-ai must stay visible for non-AI tracks');
  assert.equal(elements['cm-report-ai-label'].textContent, 'Report broken stream');

  elements['cm-report-ai'].click();
  assert.equal(openedReports.length, 1);
  assert.equal(openedReports[0].defaultIssueType, 'Broken Audio / Poor Quality');

  // AI mix track
  ctxMenu.showSong({ clientX: 100, clientY: 100 }, 'ai-1');
  assert.equal(elements['cm-dislike-song'].classList.contains('hidden'), false, 'Don\'t recommend must be visible for AI mix tracks');
  assert.equal(elements['cm-report-ai'].classList.contains('hidden'), false, '#cm-report-ai must be visible for AI mix tracks');
  assert.equal(elements['cm-report-ai-label'].textContent, 'Report AI output');

  elements['cm-report-ai'].click();
  assert.equal(openedReports.length, 2);
  assert.equal(openedReports[1].defaultIssueType, undefined);

  // Behavioral test of aiReportManager.openReportModal defaultIssueType
  const modalEls = {
    'ai-report-modal': createMockElement('ai-report-modal'),
    'ai-report-feature-badge': createMockElement('ai-report-feature-badge'),
    'ai-report-summary': createMockElement('ai-report-summary'),
    'ai-report-issue-type': createMockElement('ai-report-issue-type'),
    'ai-report-details': createMockElement('ai-report-details'),
    'ai-report-name': createMockElement('ai-report-name'),
    'ai-report-error': createMockElement('ai-report-error'),
  };
  modalEls['ai-report-issue-type'].options = [
    { value: 'Inappropriate Content' },
    { value: 'Broken Audio / Poor Quality' },
  ];
  const openModalMatch = uiJs.match(/openReportModal:\s*(function\(options = \{\}\) \{[\s\S]*?if \(detailsInput\) detailsInput\.focus\(\);\s*\})/);
  assert.ok(openModalMatch, 'aiReportManager.openReportModal should be extractable');
  const modalCtx = vm.createContext({
    document: { getElementById: (id) => modalEls[id] || null },
    state: { username: 'Guest User' },
  });
  const openReportModal = vm.runInContext(`(${openModalMatch[1]})`, modalCtx);
  openReportModal.call({}, {
    feature: 'Audio Playback / Broken Stream',
    contentSummary: 'Track: "Regular Hit" by Artist A',
    defaultIssueType: 'Broken Audio / Poor Quality',
  });
  assert.equal(modalEls['ai-report-issue-type'].value, 'Broken Audio / Poor Quality');
});

test('Requirement 8: Profile dropdown and Settings link directly to feedback/index.html', () => {
  const profileStart = indexHtml.indexOf('id="profile-dropdown"');
  const profileEnd = indexHtml.indexOf('</header>', profileStart);
  const profileSection = indexHtml.slice(profileStart, profileEnd);
  assert.ok(
    profileSection.includes('href="feedback/index.html"') && profileSection.includes('Send Feedback'),
    '#profile-dropdown must contain a direct Send Feedback link to feedback/index.html'
  );

  const settingsStart = indexHtml.indexOf('Feedback & Compliance');
  const settingsEnd = indexHtml.indexOf('<!-- ================= REVIEWS & FEEDBACK VIEW ================= -->', settingsStart);
  const settingsSection = indexHtml.slice(settingsStart, settingsEnd);
  assert.ok(
    settingsSection.includes('href="feedback/index.html"') && settingsSection.includes('Send Feedback'),
    'Settings Feedback & Compliance section must contain a direct Send Feedback link to feedback/index.html'
  );
});
