(() => {
  'use strict';

  const PING_INTERVAL_MS = 45000;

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

  window.ViewerTracker = Object.freeze({ start });
})();
