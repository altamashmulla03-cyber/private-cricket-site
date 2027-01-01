(() => {
  'use strict';

  const PING_INTERVAL_MS = 45000;
  const INTRO_SESSION_KEY = 'ipl_intro_played_v1';
  const NAV_SWITCH_KEY = 'ipl_nav_switch_v1';
  const CURTAIN_ID = 'ipl-transition-curtain';
  const NAV_PENDING_CLASS = 'is-nav-pending';
  const APP_ROUTE_RE =
    /\/(index\.html|schedule\.html|highlights\.html|scorer\.html|admin\.html|history\.html)?$/i;
  const AUTH_SHELL_SELECTOR = '#member-view, #highlights-view, #scorer-view';

  let curtainTimer = null;
  let holdFailSafeTimer = null;
  let introTimer = null;
  let isNavigating = false;
  let hasHoldCurtain = false;
  const pulseTimers = new WeakMap();

  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function clearNavPending() {
    document.documentElement.classList.remove(NAV_PENDING_CLASS);
  }

  function clearHoldFailSafe() {
    if (holdFailSafeTimer) {
      window.clearTimeout(holdFailSafeTimer);
      holdFailSafeTimer = null;
    }
  }

  function removeCurtain() {
    clearNavPending();
    clearHoldFailSafe();
    hasHoldCurtain = false;
    if (curtainTimer) {
      window.clearTimeout(curtainTimer);
      curtainTimer = null;
    }
    const existing = document.getElementById(CURTAIN_ID);
    if (existing) {
      existing.remove();
    }
  }

  function createCurtainElement(mode) {
    const overlay = document.createElement('div');
    overlay.id = CURTAIN_ID;
    overlay.className = `ipl-page-curtain ipl-page-curtain--${mode}`;
    overlay.setAttribute('aria-hidden', 'true');

    const crestWrap = document.createElement('div');
    crestWrap.className = 'ipl-curtain-crest';

    const crestImg = document.createElement('img');
    crestImg.src = './assets/logo-ipl.png';
    crestImg.alt = '';

    crestWrap.appendChild(crestImg);
    overlay.appendChild(crestWrap);
    return overlay;
  }

  function showCurtain(mode, durationMs) {
    if (prefersReducedMotion() || !document.body) return null;

    if (curtainTimer) {
      window.clearTimeout(curtainTimer);
      curtainTimer = null;
    }

    let overlay = document.getElementById(CURTAIN_ID);
    if (overlay) {
      overlay.className = `ipl-page-curtain ipl-page-curtain--${mode}`;
    } else {
      overlay = createCurtainElement(mode);
      document.body.appendChild(overlay);
    }

    if (mode === 'enter') {
      clearHoldFailSafe();
      hasHoldCurtain = false;
      clearNavPending();
      curtainTimer = window.setTimeout(() => {
        removeCurtain();
      }, durationMs || 880);
    }

    return overlay;
  }

  function consumeNavSwitch() {
    try {
      const raw = window.sessionStorage.getItem(NAV_SWITCH_KEY);
      if (!raw) return false;
      window.sessionStorage.removeItem(NAV_SWITCH_KEY);
      const ts = Number(raw);
      return Number.isFinite(ts) && Date.now() - ts < 10000;
    } catch (_err) {
      return false;
    }
  }

  function releaseCurtain() {
    const existing = document.getElementById(CURTAIN_ID);
    const wasHeld = hasHoldCurtain || Boolean(existing);
    clearNavPending();
    clearHoldFailSafe();
    hasHoldCurtain = false;

    if (!wasHeld) return;
    if (prefersReducedMotion()) {
      removeCurtain();
      return;
    }
    showCurtain('enter', 620);
  }

  function initPendingNavCurtain() {
    const pendingFromHead = document.documentElement.classList.contains(NAV_PENDING_CLASS);
    const isNavSwitch = consumeNavSwitch();
    if (!pendingFromHead && !isNavSwitch) return;

    if (prefersReducedMotion()) {
      clearNavPending();
      return;
    }

    hasHoldCurtain = true;
    showCurtain('hold');
    holdFailSafeTimer = window.setTimeout(() => {
      releaseCurtain();
    }, 4500);
  }

  function playArrival(rootEl, { fromSkeleton = false } = {}) {
    if (!rootEl) return false;

    const isNavSwitch = hasHoldCurtain || consumeNavSwitch();
    if (prefersReducedMotion()) {
      removeCurtain();
      return false;
    }

    let isFreshSession = false;
    try {
      if (window.sessionStorage.getItem(INTRO_SESSION_KEY) !== '1') {
        window.sessionStorage.setItem(INTRO_SESSION_KEY, '1');
        isFreshSession = true;
      }
    } catch (_err) {
      isFreshSession = false;
    }

    if (isNavSwitch) {
      showCurtain('enter', 860);
    } else {
      clearNavPending();
    }

    if (isNavSwitch || isFreshSession || fromSkeleton) {
      if (introTimer) {
        window.clearTimeout(introTimer);
      }
      rootEl.classList.remove('is-majestic-active');
      void rootEl.offsetWidth;
      rootEl.classList.add('is-majestic-active');
      introTimer = window.setTimeout(() => {
        if (rootEl.isConnected) {
          rootEl.classList.remove('is-majestic-active');
        }
      }, 1350);
      return true;
    }

    return false;
  }

  function playOnce(rootEl) {
    return playArrival(rootEl, { fromSkeleton: true });
  }

  function pulseElement(el, className = 'is-stage-entering', durationMs = 900) {
    if (!el || !className || prefersReducedMotion()) return;

    const prevTimer = pulseTimers.get(el);
    if (prevTimer) {
      window.clearTimeout(prevTimer);
    }

    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);

    const timer = window.setTimeout(() => {
      pulseTimers.delete(el);
      if (el.isConnected) {
        el.classList.remove(className);
      }
    }, durationMs);
    pulseTimers.set(el, timer);
  }

  function buildInlineSkeleton(count = 3, rowClass = 'inline-skeleton-row') {
    const wrap = document.createElement('div');
    wrap.className = 'inline-skeleton-list';
    wrap.setAttribute('aria-hidden', 'true');
    const safeCount = Math.max(1, Math.min(6, Number(count) || 3));
    for (let i = 0; i < safeCount; i += 1) {
      const row = document.createElement('span');
      row.className = `sk-box ${rowClass}`;
      wrap.appendChild(row);
    }
    return wrap;
  }

  function start(supabaseClient, pageName, isActiveFn) {
    if (!supabaseClient || typeof supabaseClient.rpc !== 'function') {
      return () => {};
    }

    let stopped = false;

    const sendPing = () => {
      if (stopped) return;
      if (typeof isActiveFn === 'function' && !isActiveFn()) return;
      if (document.visibilityState === 'hidden') return;

      Promise.resolve(supabaseClient.rpc('record_viewer_ping', { p_page: pageName })).catch(
        () => {}
      );
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendPing();
      }
    };

    sendPing();
    const timerId = window.setInterval(sendPing, PING_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timerId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }

  document.addEventListener('click', (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      prefersReducedMotion()
    ) {
      return;
    }

    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link) return;
    if (!link.closest(AUTH_SHELL_SELECTOR)) return;
    if (link.target && link.target !== '_self') return;
    if (link.hasAttribute('download')) return;

    let targetUrl;
    try {
      targetUrl = new URL(link.href, window.location.href);
    } catch (_err) {
      return;
    }

    if (targetUrl.origin !== window.location.origin) return;
    if (!APP_ROUTE_RE.test(targetUrl.pathname)) return;
    if (targetUrl.pathname === window.location.pathname && targetUrl.hash) return;
    if (targetUrl.href === window.location.href) return;

    if (isNavigating) {
      event.preventDefault();
      return;
    }

    event.preventDefault();
    isNavigating = true;

    try {
      window.sessionStorage.setItem(NAV_SWITCH_KEY, String(Date.now()));
    } catch (_err) {}

    showCurtain('exit', 360);
    window.setTimeout(() => {
      window.location.assign(targetUrl.href);
    }, 380);
  });

  window.addEventListener('pageshow', () => {
    isNavigating = false;
    removeCurtain();
  });

  initPendingNavCurtain();

  window.ViewerTracker = Object.freeze({ start });
  window.IntroEffects = Object.freeze({
    playOnce,
    playArrival,
    releaseCurtain,
    pulseElement,
    buildInlineSkeleton,
  });
})();
