(() => {
  'use strict';

  const PING_INTERVAL_MS = 45000;
  const INTRO_SESSION_KEY = 'ipl_intro_played_v1';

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

  function playOnce(rootEl) {
    if (!rootEl) return false;
    try {
      if (window.sessionStorage.getItem(INTRO_SESSION_KEY) === '1') {
        return false;
      }
      window.sessionStorage.setItem(INTRO_SESSION_KEY, '1');
    } catch (_err) {
      return false;
    }

    rootEl.classList.add('is-intro-active');
    window.setTimeout(() => {
      if (rootEl.isConnected) {
        rootEl.classList.remove('is-intro-active');
      }
    }, 1800);
    return true;
  }

  window.ViewerTracker = Object.freeze({ start });
  window.IntroEffects = Object.freeze({ playOnce });
})();
