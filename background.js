/*
 * background.js — Limiter tracking engine (service worker)
 *
 * Tracks the active tab of the focused window while the user is not idle.
 * Accumulated time is flushed to storage on a recurring alarm (service
 * workers can sleep, so all state lives in storage, never in memory).
 */

importScripts("utils/time.js");

const T = globalThis.LimiterTime;

const FLUSH_MS = 10000; // flush + re-check every 10 seconds
const IDLE_THRESHOLD = 60; // seconds of inactivity counts as idle
const WARNING_SECONDS = 60; // warn when this many seconds remain
// Gaps larger than this between flushes can't be real foreground use — the
// worker (or the whole machine) was asleep. We discard them so a computer that
// was shut down with a tab still "active" doesn't dump hours into today.
const MAX_FLUSH_GAP_S = 5 * 60; // 300s

const ALARM_FLUSH = "limiter-flush";
const ALARM_MIDNIGHT = "limiter-midnight";

// ---------------------------------------------------------------------------
// Storage helpers (all wrapped in try/catch)
// ---------------------------------------------------------------------------

async function getStorage(keys) {
  try {
    return await chrome.storage.local.get(keys);
  } catch (e) {
    console.warn("Limiter: storage read failed", e);
    return {};
  }
}

async function setStorage(obj) {
  try {
    await chrome.storage.local.set(obj);
  } catch (e) {
    console.warn("Limiter: storage write failed", e);
  }
}

// ---------------------------------------------------------------------------
// Tracking session (persisted so it survives worker sleep)
//
// session = { domain: string|null, tabId: number|null,
//             startedAt: number(ms), tracking: boolean }
// ---------------------------------------------------------------------------

async function getSession() {
  const data = await getStorage("session");
  return (
    data.session || { domain: null, tabId: null, startedAt: Date.now(), tracking: false }
  );
}

/** Determine what (if anything) we should currently be tracking. */
async function getContext() {
  const none = { domain: null, tabId: null, tracking: false };
  try {
    const idleState = await chrome.idle.queryState(IDLE_THRESHOLD);
    if (idleState !== "active") return none;

    const win = await chrome.windows.getLastFocused();
    if (!win || !win.focused) return none;

    const tabs = await chrome.tabs.query({ active: true, windowId: win.id });
    const tab = tabs && tabs[0];
    if (!tab || !tab.url) return none;

    const domain = T.parseDomain(tab.url);
    if (!domain) return none;

    return { domain, tabId: tab.id, tracking: true };
  } catch (e) {
    console.warn("Limiter: getContext failed", e);
    return none;
  }
}

/**
 * Flush any elapsed time for the current session into today's usage, then
 * reset the session to the live context. Serialized via a promise chain to
 * avoid double-counting when several events fire at once.
 */
let lock = Promise.resolve();
function updateTracking() {
  lock = lock.then(doUpdateTracking).catch((e) =>
    console.warn("Limiter: updateTracking failed", e)
  );
  return lock;
}

async function doUpdateTracking() {
  const session = await getSession();
  const now = Date.now();

  // 1. Flush elapsed time from the previous session.
  if (session.tracking && session.domain && session.startedAt) {
    const elapsed = Math.floor((now - session.startedAt) / 1000);
    // Only credit a plausible foreground span. A gap far larger than our flush
    // cadence means the worker — or the whole machine — was asleep (e.g. the
    // computer was shut down with a tab still focused). Counting it would dump
    // hours into today's usage and lock a brand-new day, so discard it.
    if (elapsed > 0 && elapsed <= MAX_FLUSH_GAP_S) {
      const today = T.getToday();
      const data = await getStorage(["usage", "limits"]);
      const usage = data.usage || {};
      const limits = data.limits || {};
      if (!usage[today]) usage[today] = {};
      usage[today][session.domain] = (usage[today][session.domain] || 0) + elapsed;
      await setStorage({ usage });
      await checkLimit(session.domain, usage[today][session.domain], limits);
    }
  }

  // 2. Reset session to the live context.
  const ctx = await getContext();
  await setStorage({
    session: {
      domain: ctx.domain,
      tabId: ctx.tabId,
      startedAt: now,
      tracking: ctx.tracking,
    },
  });

  // 3. If the freshly-focused domain is already over budget, react now.
  if (ctx.tracking && ctx.domain) {
    const data = await getStorage(["usage", "limits"]);
    const today = T.getToday();
    const used = ((data.usage || {})[today] || {})[ctx.domain] || 0;
    await checkLimit(ctx.domain, used, data.limits || {});
  }
}

/** Decide whether to warn or black-hole a domain based on its usage. */
async function checkLimit(domain, usedSeconds, limits) {
  const limit = limits && limits[domain];
  if (!limit || limit <= 0) return;

  if (usedSeconds >= limit) {
    await messageDomainTabs(domain, "LIMIT_REACHED");
  } else if (usedSeconds >= limit - WARNING_SECONDS) {
    await messageDomainTabs(domain, "WARNING");
  }
}

/** Send a message to every tab currently on `domain`. */
async function messageDomainTabs(domain, action) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.url || !tab.id) continue;
      if (T.parseDomain(tab.url) === domain) {
        chrome.tabs
          .sendMessage(tab.id, { action, domain })
          .catch(() => {
            /* no content script in this tab — ignore */
          });
      }
    }
  } catch (e) {
    console.warn("Limiter: messageDomainTabs failed", e);
  }
}

// ---------------------------------------------------------------------------
// Midnight reset
// ---------------------------------------------------------------------------

async function midnightReset() {
  // A new day has begun; drop all prior usage so each day starts fresh.
  await setStorage({ usage: {} });
  const session = await getSession();
  session.startedAt = Date.now();
  await setStorage({ session });
}

async function pruneOldUsage() {
  // Drop usage for any day that isn't today. The midnight alarm normally wipes
  // usage, but if the machine was off across midnight that alarm never fired —
  // this guarantees each new day (and each cold launch) starts fresh.
  const data = await getStorage("usage");
  const usage = data.usage || {};
  const today = T.getToday();
  let changed = false;
  for (const day of Object.keys(usage)) {
    if (day !== today) {
      delete usage[day];
      changed = true;
    }
  }
  if (changed) await setStorage({ usage });
}

function scheduleMidnight() {
  try {
    const when = Date.now() + T.getMidnightTimestamp() + 1000; // +1s buffer
    chrome.alarms.create(ALARM_MIDNIGHT, { when });
  } catch (e) {
    console.warn("Limiter: scheduleMidnight failed", e);
  }
}

function scheduleFlush() {
  try {
    // Re-created on every fire so the cadence stays near FLUSH_MS even though
    // Chrome clamps periodic alarms; this also re-arms the worker after sleep.
    chrome.alarms.create(ALARM_FLUSH, { when: Date.now() + FLUSH_MS });
  } catch (e) {
    console.warn("Limiter: scheduleFlush failed", e);
  }
}

// ---------------------------------------------------------------------------
// Lifecycle + events
// ---------------------------------------------------------------------------

async function setup() {
  try {
    chrome.idle.setDetectionInterval(IDLE_THRESHOLD);
  } catch (e) {
    console.warn("Limiter: setDetectionInterval failed", e);
  }
  await pruneOldUsage();
  scheduleFlush();
  scheduleMidnight();
  await updateTracking();
}

chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_FLUSH) {
    await updateTracking();
    scheduleFlush();
  } else if (alarm.name === ALARM_MIDNIGHT) {
    await midnightReset();
    scheduleMidnight();
  }
});

chrome.tabs.onActivated.addListener(() => updateTracking());

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url && tab && tab.active) updateTracking();
});

chrome.windows.onFocusChanged.addListener(() => updateTracking());

chrome.idle.onStateChanged.addListener(() => updateTracking());

// Make sure an alarm exists even on a cold message-driven wake-up.
chrome.alarms.get(ALARM_FLUSH, (a) => {
  if (!a) scheduleFlush();
});
chrome.alarms.get(ALARM_MIDNIGHT, (a) => {
  if (!a) scheduleMidnight();
});
