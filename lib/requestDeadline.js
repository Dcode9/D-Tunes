'use strict';

const DEFAULT_CURATION_BUDGET_MS = 14000;
const DEFAULT_MIXES_BUDGET_MS = 15000;
const AI_STAGE_MAX_MS = 5500;
const LEGACY_MIXES_AI_STAGE_MAX_MS = 6000;
const BACKFILL_RESERVE_MS = 1500;
const HYDRATION_RESERVE_MS = 1200;

function createAbortError(message = 'Request aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function createLinkedAbortController(parentSignal = null, timeoutMs = null) {
  const controller = new AbortController();
  let timer = null;
  let onParentAbort = null;

  const cleanup = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (parentSignal && onParentAbort) {
      try {
        parentSignal.removeEventListener('abort', onParentAbort);
      } catch (_) {}
      onParentAbort = null;
    }
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason || createAbortError('Parent signal already aborted'));
      return { controller, signal: controller.signal, cleanup };
    }
    onParentAbort = () => {
      cleanup();
      if (!controller.signal.aborted) {
        controller.abort(parentSignal.reason || createAbortError('Parent signal aborted'));
      }
    };
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timer = null;
      cleanup();
      if (!controller.signal.aborted) {
        controller.abort(createAbortError(`Stage timeout after ${timeoutMs}ms`));
      }
    }, Math.max(1, Math.floor(timeoutMs)));
  }

  return { controller, signal: controller.signal, cleanup };
}

function createRequestDeadline({
  signal = null,
  deadlineMs = null,
  budgetMs = DEFAULT_CURATION_BUDGET_MS,
  now = Date.now,
} = {}) {
  const startedAt = now();
  const effectiveBudgetMs = Number.isFinite(budgetMs) && budgetMs > 0
    ? budgetMs
    : DEFAULT_CURATION_BUDGET_MS;
  const effectiveDeadlineMs = Number.isFinite(deadlineMs)
    ? deadlineMs
    : (startedAt + effectiveBudgetMs);

  function remainingMs() {
    return Math.max(0, effectiveDeadlineMs - now());
  }

  function isAborted() {
    return Boolean(signal && signal.aborted);
  }

  function isExpired(reserveMs = 0) {
    return isAborted() || remainingMs() <= Math.max(0, Number(reserveMs) || 0);
  }

  function stageTimeoutMs(maxStageMs, reserveMs = 0) {
    if (isAborted()) return 0;
    const available = Math.max(0, remainingMs() - Math.max(0, Number(reserveMs) || 0));
    if (available <= 0) return 0;
    if (Number.isFinite(maxStageMs) && maxStageMs > 0) {
      return Math.min(maxStageMs, available);
    }
    return available;
  }

  function stageDeadlineMs(maxStageMs, reserveMs = 0) {
    const ms = stageTimeoutMs(maxStageMs, reserveMs);
    return now() + ms;
  }

  function createStageController(maxStageMs, reserveMs = 0) {
    const ms = stageTimeoutMs(maxStageMs, reserveMs);
    if (ms <= 0) {
      const controller = new AbortController();
      controller.abort(createAbortError('Stage budget exhausted'));
      return { controller, signal: controller.signal, timeoutMs: 0, deadlineMs: now(), cleanup() {} };
    }
    const linked = createLinkedAbortController(signal, ms);
    return {
      ...linked,
      timeoutMs: ms,
      deadlineMs: now() + ms,
    };
  }

  return {
    signal,
    startedAt,
    deadlineMs: effectiveDeadlineMs,
    budgetMs: effectiveBudgetMs,
    remainingMs,
    isAborted,
    isExpired,
    stageTimeoutMs,
    stageDeadlineMs,
    createStageController,
  };
}

function raceWithSignal(promise, signal, fallbackValue = null) {
  if (!signal) return promise;
  if (signal.aborted) {
    if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    return Promise.resolve(fallbackValue);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve(fallbackValue);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function attachHttpRequestDeadline(req, res, { budgetMs = DEFAULT_CURATION_BUDGET_MS, now = Date.now } = {}) {
  if (req && req._dtunesRequestContext && req._dtunesRequestContext.controller) {
    const existing = req._dtunesRequestContext;
    if (Number.isFinite(budgetMs) && budgetMs > 0) {
      const requestedDeadline = existing.startedAt + budgetMs;
      if (requestedDeadline > existing.deadlineMs) {
        existing.deadlineMs = requestedDeadline;
        existing.budgetMs = budgetMs;
      }
    }
    return {
      ...existing,
      owned: false,
      cleanup() {},
    };
  }

  const controller = new AbortController();
  const startedAt = now();
  const effectiveBudgetMs = Number.isFinite(budgetMs) && budgetMs > 0
    ? budgetMs
    : DEFAULT_CURATION_BUDGET_MS;
  let responseCompleted = false;

  const triggerAbort = (reason) => {
    if (responseCompleted) return;
    if (!controller.signal.aborted) {
      controller.abort(createAbortError(reason));
    }
  };

  const onReqAborted = () => triggerAbort('Client aborted request');
  const onReqClose = () => {
    // In Node 18+, req emits 'close' once the request body stream finishes reading
    // (with req.complete === true). Only treat it as a disconnect when the request
    // did not complete and the response has not finished.
    if (req && req.complete === true) return;
    if (res && (res.writableEnded || res.writableFinished)) return;
    triggerAbort('Client closed request stream');
  };
  const onResFinish = () => {
    responseCompleted = true;
  };
  const onResClose = () => {
    if (responseCompleted) return;
    if (res && (res.writableEnded || res.writableFinished)) {
      responseCompleted = true;
      return;
    }
    triggerAbort('Client disconnected before response completion');
  };

  if (req && typeof req.on === 'function') {
    req.on('aborted', onReqAborted);
    req.on('close', onReqClose);
  }
  if (res && typeof res.on === 'function') {
    res.on('finish', onResFinish);
    res.on('close', onResClose);
  }

  const removeListener = (emitter, event, fn) => {
    if (!emitter) return;
    if (typeof emitter.off === 'function') emitter.off(event, fn);
    else if (typeof emitter.removeListener === 'function') emitter.removeListener(event, fn);
  };

  const ctx = {
    controller,
    signal: controller.signal,
    startedAt,
    budgetMs: effectiveBudgetMs,
    deadlineMs: startedAt + effectiveBudgetMs,
    owned: true,
    cleanup() {
      responseCompleted = true;
      removeListener(req, 'aborted', onReqAborted);
      removeListener(req, 'close', onReqClose);
      removeListener(res, 'finish', onResFinish);
      removeListener(res, 'close', onResClose);
      if (req && req._dtunesRequestContext === ctx) {
        delete req._dtunesRequestContext;
      }
    },
  };

  if (req && typeof req === 'object') {
    req._dtunesRequestContext = ctx;
  }

  return ctx;
}

function coalesceInflightRequest(
  inflightMap,
  key,
  fetcher,
  {
    signal = null,
    detachOnAbort = false,
    timeoutMs = null,
    createCallerAbortError = null,
  } = {}
) {
  const buildCallerAbortError = (callerSignal) => {
    if (typeof createCallerAbortError === 'function') {
      return createCallerAbortError(callerSignal);
    }
    return (callerSignal && callerSignal.reason) || createAbortError('Request aborted');
  };

  if (signal && signal.aborted) {
    return Promise.reject(buildCallerAbortError(signal));
  }

  let entry = inflightMap.get(key);
  if (!entry) {
    const hasTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0;
    const linked = hasTimeout ? createLinkedAbortController(null, timeoutMs) : null;
    const controller = linked ? linked.controller : new AbortController();
    const sharedSignal = linked ? linked.signal : controller.signal;
    const cleanup = linked ? linked.cleanup : null;

    if (cleanup) {
      sharedSignal.addEventListener('abort', cleanup, { once: true });
    }

    entry = {
      activeCallers: 0,
      settled: false,
      controller,
      promise: null,
    };

    entry.promise = Promise.resolve()
      .then(() => fetcher(sharedSignal))
      .finally(() => {
        entry.settled = true;
        if (cleanup) cleanup();
        if (inflightMap.get(key) === entry) {
          inflightMap.delete(key);
        }
      });
    // Prevent unhandled rejections if all callers abort before the shared promise settles.
    entry.promise.catch(() => {});
    inflightMap.set(key, entry);
  }

  entry.activeCallers += 1;

  if (!signal) {
    return entry.promise.finally(() => {
      entry.activeCallers = Math.max(0, entry.activeCallers - 1);
    });
  }

  return new Promise((resolve, reject) => {
    let callerDone = false;

    const detachCaller = () => {
      if (callerDone) return;
      callerDone = true;
      signal.removeEventListener('abort', onCallerAbort);
      entry.activeCallers = Math.max(0, entry.activeCallers - 1);
    };

    const onCallerAbort = () => {
      detachCaller();
      const abortErr = buildCallerAbortError(signal);
      if (!detachOnAbort && entry.activeCallers === 0 && !entry.settled) {
        if (inflightMap.get(key) === entry) {
          inflightMap.delete(key);
        }
        entry.controller.abort(abortErr);
      }
      reject(abortErr);
    };

    if (signal.aborted) {
      onCallerAbort();
      return;
    }

    signal.addEventListener('abort', onCallerAbort, { once: true });

    entry.promise.then(
      (value) => {
        if (callerDone) return;
        detachCaller();
        resolve(value);
      },
      (err) => {
        if (callerDone) return;
        detachCaller();
        reject(err);
      }
    );
  });
}

module.exports = {
  DEFAULT_CURATION_BUDGET_MS,
  DEFAULT_MIXES_BUDGET_MS,
  AI_STAGE_MAX_MS,
  LEGACY_MIXES_AI_STAGE_MAX_MS,
  BACKFILL_RESERVE_MS,
  HYDRATION_RESERVE_MS,
  createAbortError,
  createLinkedAbortController,
  createRequestDeadline,
  raceWithSignal,
  attachHttpRequestDeadline,
  coalesceInflightRequest,
};
