/*
 * content.js — Limiter void renderer + black hole animation
 *
 * Runs at document_start on the top frame of every page. On load it checks
 * whether the current domain is already over budget for today; if so it goes
 * straight to the VOID STATE. Otherwise it waits for messages from the
 * background worker (WARNING, then LIMIT_REACHED) and animates accordingly.
 *
 * All DOM work is wrapped in try/catch and uses createElement / replaceChild
 * (never innerHTML or document.write) so it cannot corrupt the host page.
 */
(function () {
  "use strict";

  // Only act on the top-level page, never inside iframes.
  if (window.top !== window.self) return;

  // Guard against running twice: the script can arrive both via dynamic
  // registration (on navigation) and via executeScript (into an already-open
  // tab when a limit is first added).
  if (window.__limiterLoaded__) return;
  window.__limiterLoaded__ = true;

  const T = globalThis.LimiterTime;
  if (!T) return;

  const DOMAIN = T.parseDomain(location.href);
  if (!DOMAIN) return; // not an http(s) page we care about

  const Z_VIGNETTE = 2147483640;
  const Z_CANVAS = 2147483646;
  const Z_VOID = 2147483647;

  let triggered = false; // black hole / void has started
  let countdownTimer = null;
  let shootTimer = null; // next scheduled shooting star
  let rafId = null;

  // -------------------------------------------------------------------------
  // Utilities
  // -------------------------------------------------------------------------

  function whenBodyReady(cb) {
    if (document.body) {
      cb();
      return;
    }
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", cb, { once: true });
      return;
    }
    // Fallback: observe for <body> appearing.
    const obs = new MutationObserver(() => {
      if (document.body) {
        obs.disconnect();
        cb();
      }
    });
    try {
      obs.observe(document.documentElement, { childList: true });
    } catch (e) {
      /* ignore */
    }
  }

  // -------------------------------------------------------------------------
  // PHASE 1 — Warning vignette
  // -------------------------------------------------------------------------

  function showVignette() {
    try {
      if (triggered) return;
      if (document.getElementById("__limiter_vignette__")) return;
      const v = document.createElement("div");
      v.id = "__limiter_vignette__";
      v.style.cssText = [
        "position:fixed",
        "top:0",
        "left:0",
        "right:0",
        "bottom:0",
        "pointer-events:none",
        "z-index:" + Z_VIGNETTE,
        "box-shadow:inset 0 0 220px 90px rgba(0,0,0,0.75)",
        "opacity:0",
        "transition:opacity 1.2s ease",
      ].join(";");
      (document.body || document.documentElement).appendChild(v);
      requestAnimationFrame(() => {
        v.style.opacity = "1";
      });
    } catch (e) {
      /* never break the page */
    }
  }

  // -------------------------------------------------------------------------
  // PHASE 2 — Black hole animation
  // -------------------------------------------------------------------------

  function startBlackHole() {
    if (triggered) return;
    triggered = true;
    whenBodyReady(() => {
      try {
        spiralPageChildren();
        animateCanvas();
      } catch (e) {
        /* if the animation fails, still enter the void */
      }
      setTimeout(() => {
        if (rafId) cancelAnimationFrame(rafId);
        enterVoid();
      }, 3000);
    });
  }

  function spiralPageChildren() {
    try {
      const children = document.body ? Array.from(document.body.children) : [];
      for (const child of children) {
        if (child.id === "__limiter_canvas__") continue;
        child.style.transition =
          "transform 3s cubic-bezier(.6,0,.9,.3), opacity 3s ease-in";
        child.style.transformOrigin = "center center";
        child.style.willChange = "transform, opacity";
      }
      // Kick the transform on the next frame so the transition runs.
      requestAnimationFrame(() => {
        for (const child of children) {
          if (child.id === "__limiter_canvas__") continue;
          child.style.transform = "scale(0.02) rotate(900deg)";
          child.style.opacity = "0";
        }
      });
    } catch (e) {
      /* ignore */
    }
  }

  function animateCanvas() {
    const canvas = document.createElement("canvas");
    canvas.id = "__limiter_canvas__";
    canvas.style.cssText = [
      "position:fixed",
      "top:0",
      "left:0",
      "width:100vw",
      "height:100vh",
      "pointer-events:none",
      "z-index:" + Z_CANVAS,
    ].join(";");
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    (document.body || document.documentElement).appendChild(canvas);

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const cx = w / 2;
    const cy = h / 2;
    const maxR = Math.hypot(w, h) / 2;
    const start = performance.now();

    function frame(now) {
      const p = Math.min(1, (now - start) / 3000); // 0 -> 1 over 3s
      ctx.clearRect(0, 0, w, h);

      // Darkening backdrop that swallows the page.
      ctx.fillStyle = `rgba(0,0,0,${0.15 + p * 0.85})`;
      ctx.fillRect(0, 0, w, h);

      const pulse = 1 + 0.08 * Math.sin(now / 90);
      const coreR = maxR * (0.12 + p * 0.55) * pulse;

      // Bright accretion disk ring.
      const ringR = coreR * 1.55;
      const ring = ctx.createRadialGradient(cx, cy, coreR * 0.85, cx, cy, ringR);
      ring.addColorStop(0, "rgba(0,0,0,1)");
      ring.addColorStop(0.55, "rgba(120,60,255,0.55)");
      ring.addColorStop(0.7, "rgba(255,180,80,0.95)");
      ring.addColorStop(0.82, "rgba(255,90,40,0.85)");
      ring.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = ring;
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
      ctx.fill();

      // Pulsing black core.
      ctx.fillStyle = "#000";
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.fill();

      if (p < 1) {
        rafId = requestAnimationFrame(frame);
      }
    }
    rafId = requestAnimationFrame(frame);
  }

  // -------------------------------------------------------------------------
  // VOID STATE
  // -------------------------------------------------------------------------

  function enterVoid() {
    triggered = true;
    whenBodyReady(() => {
      try {
        renderVoid();
      } catch (e) {
        /* never break the page */
      }
    });
  }

  /**
   * Fill a star layer with individual star elements so each can twinkle on
   * its own asynchronous opacity cycle. Stars are scattered uniformly across
   * a disk centred on the black hole, with a radius large enough that neither
   * the parallax drift nor the slow sky rotation can ever reveal a bare edge.
   */
  function populateStars(layer, count, sizePx) {
    const R = Math.hypot(window.innerWidth, window.innerHeight) / 2 + 220;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      // Uniform distribution over the disk: r = R * sqrt(rand).
      const r = R * Math.sqrt(Math.random());
      const theta = Math.random() * Math.PI * 2;
      const star = document.createElement("div");
      star.className = "__lim_star";
      star.style.left = Math.round(Math.cos(theta) * r) + "px";
      star.style.top = Math.round(Math.sin(theta) * r) + "px";
      star.style.width = sizePx + "px";
      star.style.height = sizePx + "px";
      const dur = (2 + Math.random() * 4).toFixed(2); // 2s–6s
      const phase = (Math.random() * 6).toFixed(2); // 0s–6s offset
      // Negative delay starts each star mid-cycle, so the sky is already
      // desynchronised on the very first frame (no unison fade-in).
      star.style.animation = `__lim_twinkle ${dur}s ease-in-out -${phase}s infinite`;
      frag.appendChild(star);
    }
    layer.appendChild(frag);
  }

  /**
   * Create one shooting star: a bright-headed streak with a fading trail that
   * crosses the screen diagonally from a random edge at a random angle. The
   * element removes itself when its CSS animation ends (with a setTimeout
   * safety net), so none accumulate over a long-lived void screen.
   */
  function spawnShootingStar() {
    try {
      const layer = document.getElementById("__lim_shoot_layer");
      if (!layer) return;
      const w = window.innerWidth;
      const h = window.innerHeight;

      const fromLeft = Math.random() < 0.5;
      const a = 20 + Math.random() * 45; // 20°–65° from horizontal
      const angle = fromLeft ? a : 180 - a; // mirror for variety
      const startX = fromLeft
        ? Math.random() * w * 0.5
        : w * 0.5 + Math.random() * w * 0.5;
      const startY = -40 + Math.random() * (h * 0.35);
      const dist = Math.hypot(w, h) * 1.2; // far enough to fully cross
      const dur = (0.8 + Math.random() * 0.4).toFixed(2); // 0.8s–1.2s

      const s = document.createElement("div");
      s.className = "__lim_shooting";
      s.style.left = Math.round(startX) + "px";
      s.style.top = Math.round(startY) + "px";
      s.style.setProperty("--angle", angle.toFixed(1) + "deg");
      s.style.setProperty("--dist", Math.round(dist) + "px");
      s.style.setProperty("--dur", dur + "s");

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (s.parentNode) s.parentNode.removeChild(s);
      };
      s.addEventListener("animationend", cleanup, { once: true });
      // Safety net if animationend never fires (e.g. tab backgrounded).
      setTimeout(cleanup, 2500);

      layer.appendChild(s);
    } catch (e) {
      /* decorative — ignore */
    }
  }

  /**
   * Schedule the next shooting star 20–40s out using setTimeout (re-armed
   * after each one) so the cadence stays organic rather than metronomic.
   */
  function scheduleShootingStar() {
    const delay = 20000 + Math.random() * 20000; // 20s–40s
    shootTimer = setTimeout(() => {
      spawnShootingStar();
      scheduleShootingStar();
    }, delay);
  }

  /**
   * Inject the scoped stylesheet for the void. All animations use only
   * transform/opacity so nothing triggers layout. The <style> lives in the
   * document head (which survives the body swap) and is namespaced with a
   * "__lim_" prefix so it can never collide with host-page styles.
   */
  function injectVoidStyles() {
    if (document.getElementById("__limiter_void_style__")) return;
    const style = document.createElement("style");
    style.id = "__limiter_void_style__";
    style.textContent = `
      #__limiter_void__ {
        margin: 0; padding: 0; width: 100vw; height: 100vh;
        overflow: hidden; position: relative;
        background: radial-gradient(ellipse at center, #0a0a16 0%, #05050a 55%, #000 100%);
        display: flex; flex-direction: column;
        align-items: center; justify-content: center;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      /* Whole-sky wrapper: a barely-perceptible rotation around the black
         hole (one turn per ~13 min). This is an ADDITIONAL transform on a
         parent of the two star layers — the existing parallax drift still
         lives on the layers themselves and is untouched. */
      #__limiter_void__ .__lim_sky {
        position: fixed; top: 0; left: 0; width: 100%; height: 100%;
        transform-origin: 50% 50%; pointer-events: none;
        animation: __lim_rotate 780s linear infinite;
        will-change: transform;
      }
      @keyframes __lim_rotate {
        from { transform: rotate(0deg); }
        to   { transform: rotate(360deg); }
      }
      /* Each star layer is a 0-size box anchored at the sky centre (where the
         black hole sits); its star children are positioned relative to that
         point so the field orbits the singularity. Drift is unchanged. */
      #__limiter_void__ .__lim_stars {
        position: absolute; top: 50%; left: 50%; width: 0; height: 0;
        pointer-events: none; will-change: transform;
      }
      #__limiter_void__ .__lim_stars_far {
        opacity: 0.75;
        animation: __lim_drift_far 200s ease-in-out infinite alternate;
      }
      #__limiter_void__ .__lim_stars_near {
        opacity: 1;
        animation: __lim_drift_near 120s ease-in-out infinite alternate;
      }
      /* Individual star + asynchronous twinkle (randomized duration/phase
         per element is set inline in JS). */
      #__limiter_void__ .__lim_star {
        position: absolute; border-radius: 50%;
        background: #fff; opacity: 0.6;
      }
      @keyframes __lim_twinkle {
        0%, 100% { opacity: 0.3; }
        50%      { opacity: 0.9; }
      }
      @keyframes __lim_drift_far {
        from { transform: translate3d(0, 0, 0); }
        to   { transform: translate3d(110px, 70px, 0); }
      }
      @keyframes __lim_drift_near {
        from { transform: translate3d(0, 0, 0); }
        to   { transform: translate3d(-150px, -90px, 0); }
      }
      /* Shooting-star overlay: individual streaks added/removed by JS. Sits
         above the stars but below the black hole/text so it never interferes
         with them. */
      #__limiter_void__ .__lim_shoot_layer {
        position: fixed; top: 0; left: 0; width: 100%; height: 100%;
        overflow: hidden; pointer-events: none;
      }
      #__limiter_void__ .__lim_shooting {
        position: absolute; width: 140px; height: 2px; border-radius: 2px;
        background: linear-gradient(90deg,
          rgba(255,255,255,0) 0%,
          rgba(214,228,255,0.35) 55%,
          rgba(255,255,255,0.95) 100%);
        box-shadow: 0 0 6px 1px rgba(214,228,255,0.7);
        transform-origin: right center;
        opacity: 0;
        animation: __lim_shoot var(--dur, 1s) ease-out forwards;
        will-change: transform, opacity;
      }
      @keyframes __lim_shoot {
        0%   { transform: rotate(var(--angle)) translateX(0);            opacity: 0; }
        12%  { opacity: 1; }
        100% { transform: rotate(var(--angle)) translateX(var(--dist)); opacity: 0; }
      }
      #__limiter_void__ .__lim_glow {
        position: absolute; top: 50%; left: 50%;
        width: 620px; height: 620px; transform: translate(-50%, -50%);
        border-radius: 50%; pointer-events: none;
        background: radial-gradient(circle,
          rgba(107,70,193,0.28) 0%,
          rgba(91,59,170,0.10) 38%,
          rgba(107,70,193,0.0) 70%);
        filter: blur(24px);
      }
      #__limiter_void__ .__lim_core_wrap {
        position: relative; flex: none;
        width: 260px; height: 260px;
        pointer-events: none;
      }
      #__limiter_void__ .__lim_pulse {
        position: absolute; inset: 0;
        animation: __lim_pulse 6s ease-in-out infinite;
        will-change: transform;
      }
      @keyframes __lim_pulse {
        0%, 100% { transform: scale(1); }
        50%      { transform: scale(1.03); }
      }
      #__limiter_void__ .__lim_ring {
        position: absolute; inset: 18px; border-radius: 50%;
        background: conic-gradient(from 0deg,
          rgba(107,70,193,0.0) 0deg,
          rgba(124,90,210,0.55) 70deg,
          rgba(107,70,193,0.12) 150deg,
          rgba(107,70,193,0.0) 210deg,
          rgba(139,108,225,0.48) 300deg,
          rgba(107,70,193,0.0) 360deg);
        -webkit-mask: radial-gradient(closest-side, transparent 60%, #000 63%, #000 99%, transparent 100%);
        mask: radial-gradient(closest-side, transparent 60%, #000 63%, #000 99%, transparent 100%);
        animation: __lim_spin 20s linear infinite;
        will-change: transform;
      }
      @keyframes __lim_spin { to { transform: rotate(360deg); } }
      #__limiter_void__ .__lim_canvas {
        position: absolute; top: 50%; left: 50%;
        transform: translate(-50%, -50%);
      }
      #__limiter_void__ .__lim_text {
        position: relative; z-index: 1; text-align: center;
        color: #fff; line-height: 1.4; user-select: none;
        margin-top: 64px;
        text-shadow: 0 0 10px rgba(0,0,0,0.95), 0 0 24px rgba(0,0,0,0.7);
      }
      #__limiter_void__ .__lim_domain {
        font-size: 16px; font-weight: 400; letter-spacing: 3px;
        text-transform: uppercase; color: #cbc5e0; margin-bottom: 40px;
      }
      #__limiter_void__ .__lim_msg {
        font-family: Georgia, 'Times New Roman', serif;
        font-size: 26px; font-weight: 300; color: #fff; margin-bottom: 48px;
      }
      #__limiter_void__ .__lim_reset_label {
        font-size: 12px; letter-spacing: 2px; text-transform: uppercase;
        color: #6b6486; margin-bottom: 18px;
      }
      #__limiter_void__ .__lim_count {
        font-family: 'SF Mono', 'Cascadia Code', 'Consolas', monospace;
        font-size: 34px; font-weight: 200; letter-spacing: 2px;
        font-variant-numeric: tabular-nums; color: #d7d2e8;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function renderVoid() {
    if (document.getElementById("__limiter_void__")) return;

    injectVoidStyles();

    // Build a fresh <body> and swap it in with replaceChild (not innerHTML).
    const newBody = document.createElement("body");
    newBody.id = "__limiter_void__";

    // --- Starfield: a slowly-rotating sky wrapping two parallax layers of
    //     individually-twinkling stars (~180 total). ---
    const NEAR_COUNT = 60; // ~30% of total, larger/brighter
    const FAR_COUNT = 140; // ~70% of total, smaller/dimmer (200 total, the cap)
    const sky = document.createElement("div");
    sky.className = "__lim_sky";
    const farLayer = document.createElement("div");
    farLayer.className = "__lim_stars __lim_stars_far";
    populateStars(farLayer, FAR_COUNT, 1);
    const nearLayer = document.createElement("div");
    nearLayer.className = "__lim_stars __lim_stars_near";
    populateStars(nearLayer, NEAR_COUNT, 2);
    sky.appendChild(farLayer);
    sky.appendChild(nearLayer);

    // Shooting-star overlay (streaks scheduled by JS, removed on completion).
    const shootLayer = document.createElement("div");
    shootLayer.className = "__lim_shoot_layer";
    shootLayer.id = "__lim_shoot_layer";

    // --- Dormant black hole core (glow nested inside so it tracks the core) ---
    const coreWrap = document.createElement("div");
    coreWrap.className = "__lim_core_wrap";
    const glow = document.createElement("div");
    glow.className = "__lim_glow";
    const pulse = document.createElement("div");
    pulse.className = "__lim_pulse";
    const ring = document.createElement("div");
    ring.className = "__lim_ring";
    const coreCanvas = document.createElement("canvas");
    coreCanvas.className = "__lim_canvas";
    drawDormantCore(coreCanvas);
    pulse.appendChild(ring);
    pulse.appendChild(coreCanvas);
    coreWrap.appendChild(glow);
    coreWrap.appendChild(pulse);

    // --- Text (copy + logic unchanged, restyled) ---
    const wrap = document.createElement("div");
    wrap.className = "__lim_text";

    const domainEl = document.createElement("div");
    domainEl.className = "__lim_domain";
    domainEl.textContent = DOMAIN;

    const msgEl = document.createElement("div");
    msgEl.className = "__lim_msg";
    msgEl.textContent = "Your time here is done.";

    const resetLabel = document.createElement("div");
    resetLabel.className = "__lim_reset_label";
    resetLabel.textContent = "Resets in";

    const countEl = document.createElement("div");
    countEl.id = "__limiter_count__";
    countEl.className = "__lim_count";
    countEl.textContent = T.formatCountdown(T.getMidnightTimestamp());

    wrap.appendChild(domainEl);
    wrap.appendChild(msgEl);
    wrap.appendChild(resetLabel);
    wrap.appendChild(countEl);

    // Starfield behind everything (fixed), shooting-star overlay above it,
    // then the centered core + text column.
    newBody.appendChild(sky);
    newBody.appendChild(shootLayer);
    newBody.appendChild(coreWrap);
    newBody.appendChild(wrap);

    if (document.body && document.body.parentNode) {
      document.documentElement.replaceChild(newBody, document.body);
    } else {
      document.documentElement.appendChild(newBody);
    }

    // Live countdown to midnight; reload once the day resets.
    if (countdownTimer) clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      const remaining = T.getMidnightTimestamp();
      if (remaining <= 1000) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        location.reload();
        return;
      }
      const el = document.getElementById("__limiter_count__");
      if (el) el.textContent = T.formatCountdown(remaining);
    }, 1000);

    // Begin the organic shooting-star schedule.
    if (shootTimer) clearTimeout(shootTimer);
    scheduleShootingStar();

    // Guard against leaked timers if the page is hidden/unloaded while the
    // void is open (this screen can stay up for hours).
    window.addEventListener(
      "pagehide",
      () => {
        if (countdownTimer) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
        if (shootTimer) {
          clearTimeout(shootTimer);
          shootTimer = null;
        }
      },
      { once: true }
    );
  }

  /**
   * Paint the resting black-hole core once (no rAF loop, so it costs nothing
   * while idle): a near-black center fading out to transparent. The rotating
   * accretion ring and the breathing pulse are handled by CSS, not canvas.
   */
  function drawDormantCore(canvas) {
    try {
      const dpr = window.devicePixelRatio || 1;
      const size = 180;
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      canvas.style.width = size + "px";
      canvas.style.height = size + "px";
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      const c = size / 2;
      const g = ctx.createRadialGradient(c, c, 0, c, c, c);
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(0.55, "rgba(4,3,8,1)");
      g.addColorStop(0.8, "rgba(14,9,28,0.65)");
      g.addColorStop(1, "rgba(14,9,28,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(c, c, c, 0, Math.PI * 2);
      ctx.fill();
    } catch (e) {
      /* core is decorative — ignore failures */
    }
  }

  // -------------------------------------------------------------------------
  // Initial check + message wiring
  // -------------------------------------------------------------------------

  async function initialCheck() {
    try {
      const data = await chrome.storage.local.get(["usage", "limits"]);
      const limits = data.limits || {};
      const limit = limits[DOMAIN];
      if (!limit || limit <= 0) return;
      const today = T.getToday();
      const used = ((data.usage || {})[today] || {})[DOMAIN] || 0;
      if (used >= limit) {
        // Already over budget — skip the animation, go straight to the void.
        enterVoid();
      }
    } catch (e) {
      /* storage unavailable — do nothing */
    }
  }

  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || msg.domain !== DOMAIN) return;
      if (msg.action === "LIMIT_REACHED") startBlackHole();
      else if (msg.action === "WARNING") showVignette();
    });
  } catch (e) {
    /* messaging unavailable */
  }

  initialCheck();
})();
