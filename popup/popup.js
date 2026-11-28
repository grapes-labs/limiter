/*
 * popup.js — Limiter control panel
 *
 * Lists every domain with a limit, shows today's usage vs. budget, and lets
 * the user add / edit / delete limits. Pure vanilla JS; time.js is loaded
 * first and exposes globalThis.LimiterTime.
 */
(function () {
  "use strict";

  const T = globalThis.LimiterTime;

  const listEl = document.getElementById("list");
  const emptyEl = document.getElementById("empty");
  const errorEl = document.getElementById("error");
  const newDomainEl = document.getElementById("newDomain");
  const newMinutesEl = document.getElementById("newMinutes");
  const addBtn = document.getElementById("addBtn");

  // -- storage helpers (wrapped) -------------------------------------------

  async function load() {
    try {
      const data = await chrome.storage.local.get(["limits", "usage"]);
      return { limits: data.limits || {}, usage: data.usage || {} };
    } catch (e) {
      console.warn("Limiter popup: load failed", e);
      return { limits: {}, usage: {} };
    }
  }

  async function saveLimits(limits) {
    try {
      await chrome.storage.local.set({ limits });
    } catch (e) {
      console.warn("Limiter popup: save failed", e);
      showError("Could not save. Try again.");
    }
  }

  function showError(msg) {
    if (!msg) {
      errorEl.hidden = true;
      errorEl.textContent = "";
      return;
    }
    errorEl.textContent = msg;
    errorEl.hidden = false;
  }

  // -- rendering ------------------------------------------------------------

  async function render() {
    const { limits, usage } = await load();
    const today = T.getToday();
    const todayUsage = usage[today] || {};
    const domains = Object.keys(limits).sort();

    listEl.textContent = "";

    if (domains.length === 0) {
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;

    for (const domain of domains) {
      const limit = limits[domain];
      const used = todayUsage[domain] || 0;
      listEl.appendChild(buildRow(domain, used, limit));
    }
  }

  function buildRow(domain, used, limit) {
    const over = used >= limit;
    const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;

    const row = document.createElement("div");
    row.className = "row";

    // top line: domain (+ warn) ... usage + delete
    const top = document.createElement("div");
    top.className = "row-top";

    const domainWrap = document.createElement("div");
    domainWrap.className = "row-domain";
    domainWrap.title = "Click to edit limit";

    if (over) {
      const warn = document.createElement("span");
      warn.className = "warn-icon";
      warn.textContent = "⚠"; // ⚠
      domainWrap.appendChild(warn);
    }
    const nameEl = document.createElement("span");
    nameEl.className = "name";
    nameEl.textContent = domain;
    domainWrap.appendChild(nameEl);

    const stats = document.createElement("div");
    stats.className = "row-stats";

    const usageEl = document.createElement("span");
    usageEl.className = "usage" + (over ? " over" : "");
    usageEl.textContent = `${T.formatDuration(used)} / ${T.formatDuration(limit)}`;

    const delBtn = document.createElement("button");
    delBtn.className = "delete-btn";
    delBtn.textContent = "×"; // ×
    delBtn.title = "Delete limit";
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteDomain(domain);
    });

    stats.appendChild(usageEl);
    stats.appendChild(delBtn);
    top.appendChild(domainWrap);
    top.appendChild(stats);

    // progress bar
    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("div");
    fill.className = "bar-fill" + (over ? " over" : "");
    fill.style.width = pct + "%";
    bar.appendChild(fill);

    row.appendChild(top);
    row.appendChild(bar);

    // inline edit on the usage label / domain click
    domainWrap.addEventListener("click", () => {
      startEdit(usageEl, domain, limit, used);
    });

    return row;
  }

  function startEdit(usageEl, domain, limit, used) {
    if (usageEl.dataset.editing === "1") return;
    usageEl.dataset.editing = "1";

    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.className = "edit-input";
    input.value = Math.round(limit / 60); // minutes
    usageEl.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const commit = async () => {
      if (done) return;
      done = true;
      const minutes = parseInt(input.value, 10);
      if (!isNaN(minutes) && minutes > 0) {
        const { limits } = await load();
        limits[domain] = minutes * 60;
        await saveLimits(limits);
      }
      render();
    };

    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        input.blur();
      } else if (e.key === "Escape") {
        done = true;
        render();
      }
    });
  }

  async function deleteDomain(domain) {
    const { limits } = await load();
    delete limits[domain];
    await saveLimits(limits);
    // Tear down the content script and release the host permission.
    try {
      await chrome.runtime.sendMessage({ action: "UNREGISTER_DOMAIN", domain });
    } catch (e) {
      /* non-fatal — limit is already removed from storage */
    }
    render();
  }

  // -- add new limit --------------------------------------------------------

  async function addLimit() {
    showError("");
    const raw = newDomainEl.value.trim();
    const minutes = parseInt(newMinutesEl.value, 10);

    if (!raw) {
      showError("Enter a domain.");
      return;
    }
    if (isNaN(minutes) || minutes <= 0) {
      showError("Enter minutes (a positive number).");
      return;
    }

    // Normalize the domain: accept "youtube.com" or a full URL.
    let domain = T.parseDomain(raw);
    if (!domain) {
      domain = T.parseDomain("https://" + raw);
    }
    if (!domain) {
      showError("That doesn't look like a valid domain.");
      return;
    }

    const seconds = minutes * 60;

    // Stash a "pending" record BEFORE prompting. Requesting a host permission
    // from a popup closes the popup on most platforms, which tears this function
    // down before the limit can be saved. With the pending record persisted, the
    // service worker finalizes the add from its permissions.onAdded handler the
    // moment the user clicks Allow — even though this popup is already gone.
    await setPending(domain, seconds);

    // Request host access for just this domain. Must happen in direct response
    // to the user's click/Enter, so it stays inside addLimit.
    let granted = false;
    try {
      granted = await chrome.permissions.request({
        origins: T.matchPatterns(domain),
      });
    } catch (e) {
      console.warn("Limiter popup: permission request failed", e);
    }

    // Reaching this point means the popup survived the prompt (e.g. the
    // permission was already granted, so no bubble appeared). Finalize now so
    // the list updates immediately; if the popup had closed instead, the worker
    // would have finalized via permissions.onAdded.
    if (!granted) {
      await clearPending(domain);
      showError("Permission is needed to limit " + domain + ".");
      return;
    }

    try {
      // Wait for the worker to commit the limit + register the renderer, so the
      // re-render below reflects it.
      await chrome.runtime.sendMessage({ action: "FINALIZE_DOMAIN", domain });
    } catch (e) {
      /* worker will also finalize via permissions.onAdded / startup sync */
    }

    newDomainEl.value = "";
    newMinutesEl.value = "";
    newDomainEl.focus();
    render();
  }

  // -- pending-add helpers --------------------------------------------------

  async function setPending(domain, seconds) {
    try {
      const { pending } = await chrome.storage.local.get("pending");
      const p = pending || {};
      p[domain] = seconds;
      await chrome.storage.local.set({ pending: p });
    } catch (e) {
      console.warn("Limiter popup: setPending failed", e);
    }
  }

  async function clearPending(domain) {
    try {
      const { pending } = await chrome.storage.local.get("pending");
      const p = pending || {};
      delete p[domain];
      await chrome.storage.local.set({ pending: p });
    } catch (e) {
      /* non-fatal */
    }
  }

  // -- version label (kept in sync with the manifest) ----------------------

  try {
    const versionEl = document.getElementById("version");
    if (versionEl) {
      versionEl.textContent = "v" + chrome.runtime.getManifest().version;
    }
  } catch (e) {
    /* manifest unavailable — leave the label blank */
  }

  addBtn.addEventListener("click", addLimit);
  newMinutesEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") addLimit();
  });
  newDomainEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") newMinutesEl.focus();
  });

  render();
})();
