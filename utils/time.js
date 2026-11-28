/*
 * utils/time.js
 * Shared time/domain helpers.
 *
 * Loaded as:
 *   - a content script (before content.js) -> exposes globalThis.LimiterTime
 *   - importScripts('utils/time.js') in the service worker
 *   - a <script> tag in the popup
 *
 * Content scripts for the same extension share one isolated-world scope, so
 * defining LimiterTime here makes it available to content.js as well.
 */
(function (global) {
  "use strict";

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  /** "YYYY-MM-DD" in the user's local time. */
  function getToday() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** Milliseconds remaining until the next local midnight (00:00). */
  function getMidnightTimestamp() {
    const now = new Date();
    const midnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      0,
      0
    );
    return midnight.getTime() - now.getTime();
  }

  /** Format a millisecond duration as "HH:MM:SS". */
  function formatCountdown(ms) {
    let total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    total -= h * 3600;
    const m = Math.floor(total / 60);
    const s = total - m * 60;
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }

  /** Extract the hostname from a URL, stripping a leading "www.". Returns null for non-http(s) URLs. */
  function parseDomain(url) {
    try {
      const u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      let host = u.hostname.toLowerCase();
      host = host.replace(/^www\./, "");
      return host || null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Match patterns for a bare domain, covering the apex and its "www." form.
   * Used for both optional host-permission requests and dynamic content-script
   * registration so a limit on "youtube.com" also governs "www.youtube.com"
   * (which parseDomain collapses to the same domain).
   */
  function matchPatterns(domain) {
    return ["*://" + domain + "/*", "*://www." + domain + "/*"];
  }

  /** Format seconds as "45m" or "1h 12m". */
  function formatDuration(seconds) {
    const totalMinutes = Math.round((Number(seconds) || 0) / 60);
    if (totalMinutes < 60) {
      return `${totalMinutes}m`;
    }
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes - h * 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }

  const api = {
    getToday,
    getMidnightTimestamp,
    formatCountdown,
    parseDomain,
    formatDuration,
    matchPatterns,
  };

  global.LimiterTime = api;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
