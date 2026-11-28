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
// Dynamic content scripts
//
// The extension no longer declares a static <all_urls> content script or host
// permission. Instead, when the user adds a limit for a domain the popup
// requests host access for just that domain (a user gesture), and the worker
// registers the void renderer for it here. This keeps the extension's access
// scoped to exactly the sites the user chose to limit.
// ---------------------------------------------------------------------------

const CS_PREFIX = "limiter-"; // registered content-script id prefix
const CS_FILES = ["utils/time.js", "content.js"];

/** Register the content script for one domain, if we hold its host permission. */
async function registerForDomain(domain) {
  if (!chrome.scripting || !chrome.scripting.registerContentScripts) return;
  const origins = T.matchPatterns(domain);
  let granted = false;
  try {
    granted = await chrome.permissions.contains({ origins });
  } catch (e) {
    /* treat as not granted */
  }
  if (!granted) return;

  const id = CS_PREFIX + domain;
  try {
    // Replace any existing registration so re-adds don't throw on duplicate id.
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    if (existing && existing.length) {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    }
    await chrome.scripting.registerContentScripts([
      {
        id,
        matches: origins,
        js: CS_FILES,
        runAt: "document_start",
        allFrames: false,
        persistAcrossSessions: false,
      },
    ]);
  } catch (e) {
    console.warn("Limiter: registerForDomain failed", domain, e);
  }
}

/** Unregister a domain's content script and drop its host permission. */
async function unregisterForDomain(domain) {
  const id = CS_PREFIX + domain;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    if (existing && existing.length) {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    }
  } catch (e) {
    console.warn("Limiter: unregisterForDomain failed", domain, e);
  }
  try {
    await chrome.permissions.remove({ origins: T.matchPatterns(domain) });
  } catch (e) {
    /* permission may already be gone — ignore */
  }
}

/** Inject the content script into already-open tabs of a domain (no reload). */
async function injectIntoOpenTabs(domain) {
  if (!chrome.scripting || !chrome.scripting.executeScript) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (T.parseDomain(tab.url) !== domain) continue;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: CS_FILES,
        });
      } catch (e) {
        /* restricted page (chrome://, store, etc.) — ignore */
      }
    }
  } catch (e) {
    console.warn("Limiter: injectIntoOpenTabs failed", e);
  }
}

/** Extract the bare domain from a "*://host/*" match pattern (strips "www."). */
function domainFromPattern(pattern) {
  const m = /^\*:\/\/([^/]+)\/\*$/.exec(pattern || "");
  if (!m) return null;
  return m[1].replace(/^www\./, "") || null;
}

/**
 * Commit a pending add once its host permission is in place: move it from the
 * `pending` map into `limits`, register the renderer, and inject into open tabs.
 * Idempotent — a no-op if the domain isn't pending (already finalized). This is
 * the single path that completes an add, reached both from the popup (when it
 * survives the prompt) and from the permissions.onAdded event (when it doesn't).
 */
async function finalizePending(domain) {
  const data = await getStorage(["pending", "limits"]);
  const pending = data.pending || {};
  if (pending[domain] == null) return false;

  const limits = data.limits || {};
  limits[domain] = pending[domain];
  delete pending[domain];
  await setStorage({ limits, pending });

  await registerForDomain(domain);
  await injectIntoOpenTabs(domain);
  await updateTracking();
  return true;
}

/**
 * Rebuild all per-domain content-script registrations from the current limits.
 * Run on install/startup so registrations match the stored limits (and are
 * skipped for any domain whose host permission the user has since revoked).
 */
async function syncContentScripts() {
  if (!chrome.scripting || !chrome.scripting.getRegisteredContentScripts) return;
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts();
    const ids = (existing || [])
      .filter((s) => s.id.startsWith(CS_PREFIX))
      .map((s) => s.id);
    if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
  } catch (e) {
    console.warn("Limiter: clearing content scripts failed", e);
  }
  const data = await getStorage("limits");
  const limits = data.limits || {};
  for (const domain of Object.keys(limits)) {
    await registerForDomain(domain);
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
  await syncContentScripts();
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

// A host permission being granted (e.g. the popup closed when its prompt
// appeared) finalizes the corresponding pending add here, independent of the
// popup's lifecycle. This is what fixes adds silently dropping when the popup
// closes behind Chrome's permission bubble.
chrome.permissions.onAdded.addListener(async (perms) => {
  const origins = (perms && perms.origins) || [];
  const domains = new Set();
  for (const o of origins) {
    const d = domainFromPattern(o);
    if (d) domains.add(d);
  }
  for (const d of domains) {
    await finalizePending(d);
  }
});

// Messages from the popup: finalize an add (when the popup survived its prompt)
// or tear a domain down on delete.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.action) return;
  if (msg.action === "FINALIZE_DOMAIN" && msg.domain) {
    (async () => {
      await finalizePending(msg.domain);
      sendResponse({ ok: true });
    })();
    return true; // keep the message channel open for the async response
  }
  if (msg.action === "UNREGISTER_DOMAIN" && msg.domain) {
    (async () => {
      await unregisterForDomain(msg.domain);
      sendResponse({ ok: true });
    })();
    return true;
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
