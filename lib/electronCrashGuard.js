'use strict';

const { logError } = require('./errorLogger');

const DEFAULT_MAX_RELOADS = 3;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_RELOAD_DELAY_MS = 500;

function startElectronCrashReporter(crashReporter, app, options = {}) {
  if (!crashReporter || typeof crashReporter.start !== 'function') {
    return { started: false, dumpPath: '' };
  }

  let dumpPath = '';
  try {
    if (app && typeof app.getPath === 'function') {
      dumpPath = app.getPath('crashDumps');
    }
  } catch (_) {}

  try {
    crashReporter.start({
      productName: "D'Tunes",
      companyName: 'D-Tunes',
      submitURL: '',
      uploadToServer: false,
      ignoreSystemCrashHandler: false,
      compress: true,
    });
    return { started: true, dumpPath };
  } catch (err) {
    logError('electron.crashReporter.start', err, { runtime: 'electron', dumpPath }, { writer: options.writer });
    return { started: false, dumpPath };
  }
}

function registerElectronProcessHandlers({ app, proc = process, writer } = {}) {
  if (proc && typeof proc.on === 'function') {
    proc.on('uncaughtException', (err) => {
      logError('electron.uncaughtException', err, { runtime: 'electron' }, { writer });
    });

    proc.on('unhandledRejection', (reason) => {
      const err = reason instanceof Error ? reason : new Error(String(reason));
      logError('electron.unhandledRejection', err, { runtime: 'electron' }, { writer });
    });
  }

  if (app && typeof app.on === 'function') {
    app.on('child-process-gone', (_event, details = {}) => {
      const err = new Error(
        `Child process gone: ${details.type || 'unknown'} (${details.reason || 'unknown'})`
      );
      logError(
        'electron.child-process-gone',
        err,
        {
          runtime: 'electron',
          processType: details.type || 'unknown',
          reason: details.reason || 'unknown',
          exitCode: details.exitCode,
          serviceName: details.serviceName || undefined,
          name: details.name || undefined,
        },
        { writer }
      );
    });
  }
}

function attachRendererCrashHandler(webContents, options = {}) {
  if (!webContents || typeof webContents.on !== 'function') {
    return { getCrashCount: () => 0 };
  }

  const maxReloads = Number.isFinite(options.maxReloads) ? options.maxReloads : DEFAULT_MAX_RELOADS;
  const windowMs = Number.isFinite(options.windowMs) ? options.windowMs : DEFAULT_WINDOW_MS;
  const reloadDelayMs = Number.isFinite(options.reloadDelayMs) ? options.reloadDelayMs : DEFAULT_RELOAD_DELAY_MS;
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const scheduleFn = typeof options.schedule === 'function'
    ? options.schedule
    : (fn, delay) => setTimeout(fn, delay);
  const getIsQuitting = typeof options.isQuitting === 'function' ? options.isQuitting : () => false;
  const getDumpPath = typeof options.getDumpPath === 'function' ? options.getDumpPath : () => '';
  const reloadWindow = typeof options.reloadWindow === 'function' ? options.reloadWindow : () => {};
  const writer = options.writer;

  const crashTimestamps = [];

  webContents.on('render-process-gone', (_event, details = {}) => {
    const reason = details.reason || 'unknown';
    const exitCode = details.exitCode;
    const dumpPath = getDumpPath();

    if (reason === 'clean-exit' || getIsQuitting()) {
      return;
    }

    const now = nowFn();
    while (crashTimestamps.length > 0 && now - crashTimestamps[0] > windowMs) {
      crashTimestamps.shift();
    }
    crashTimestamps.push(now);

    const attempt = crashTimestamps.length;
    const willReload = attempt <= maxReloads;

    logError(
      'electron.render-process-gone',
      new Error(`Renderer process gone (${reason})`),
      {
        runtime: 'electron',
        reason,
        exitCode,
        crashDumpPath: dumpPath || undefined,
        reloadAttempt: attempt,
        maxReloads,
        willReload,
      },
      { writer }
    );

    if (!willReload) {
      logError(
        'electron.render-process-reload-suppressed',
        new Error('Renderer crash reload limit reached; halting automatic reload to prevent infinite loop'),
        {
          runtime: 'electron',
          reason,
          reloadAttempt: attempt,
          maxReloads,
          windowMs,
        },
        { writer }
      );
      return;
    }

    scheduleFn(() => {
      if (getIsQuitting()) return;
      try {
        reloadWindow(details, attempt);
      } catch (reloadErr) {
        logError('electron.render-process-reload-failed', reloadErr, { runtime: 'electron', reloadAttempt: attempt }, { writer });
      }
    }, reloadDelayMs);
  });

  return {
    getCrashCount: () => crashTimestamps.length,
  };
}

module.exports = {
  DEFAULT_MAX_RELOADS,
  DEFAULT_WINDOW_MS,
  DEFAULT_RELOAD_DELAY_MS,
  startElectronCrashReporter,
  registerElectronProcessHandlers,
  attachRendererCrashHandler,
};
