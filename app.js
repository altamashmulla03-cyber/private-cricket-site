(() => {
  'use strict';

  const MATCH_COLUMNS =
    'id, title, stream_video_id, batting_team, runs, wickets, legal_balls, target';
  const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const ALLOWED_YT_HOSTS = new Set([
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'youtube-nocookie.com',
    'www.youtube-nocookie.com',
    'youtu.be',
  ]);

  const appEl = document.getElementById('app');
  const loadingView = document.getElementById('loading-view');
  const authView = document.getElementById('auth-view');
  const nonMemberView = document.getElementById('non-member-view');
  const errorView = document.getElementById('error-view');
  const memberTpl = document.getElementById('member-tpl');
  const adminHubTpl = document.getElementById('admin-hub-tpl');

  const staticViews = {
    loading: loadingView,
    auth: authView,
    nonMember: nonMemberView,
    error: errorView,
  };

  const loadingTextEl = document.getElementById('loading-text');
  const authErrorEl = document.getElementById('auth-error');
  const rpcErrorMessageEl = document.getElementById('rpc-error-message');

  const signInBtn = document.getElementById('sign-in-btn');
  const nonMemberSignOutBtn = document.getElementById('non-member-sign-out-btn');
  const errorSignOutBtn = document.getElementById('error-sign-out-btn');
  const retryRoleBtn = document.getElementById('retry-role-btn');

  let currentView = 'loading';
  let currentRole = null;
  let activeCheckId = 0;
  let activeSession = null;
  let lastVerifiedToken = null;
  let initialAuthHandled = false;
  let latestMatch = null;
  let matchChannel = null;
  let isSavingAdmin = false;
  let isLockedDown = false;
  let isAppUpdating = false;

  let memberRefs = null;
  let adminHubRefs = null;
  let tamperObserver = null;

  function withAppMutation(fn) {
    isAppUpdating = true;
    try {
      return fn();
    } finally {
      if (tamperObserver) tamperObserver.takeRecords();
      isAppUpdating = false;
    }
  }

  function formatOvers(legalBalls) {
    const balls = Math.max(0, Number(legalBalls) || 0);
    return `${Math.floor(balls / 6)}.${balls % 6}`;
  }

  function extractYouTubeVideoId(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return null;

    if (YOUTUBE_ID_RE.test(trimmed)) {
      return trimmed;
    }

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return null;
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_YT_HOSTS.has(host)) {
      return null;
    }

    let candidate = '';
    if (host === 'youtu.be') {
      const parts = parsed.pathname.split('/').filter(Boolean);
      candidate = parts[0] || '';
    } else if (parsed.pathname === '/watch') {
      candidate = parsed.searchParams.get('v') || '';
    } else {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (
        parts.length >= 2 &&
        (parts[0] === 'embed' ||
          parts[0] === 'live' ||
          parts[0] === 'shorts' ||
          parts[0] === 'v')
      ) {
        candidate = parts[1] || '';
      }
    }

    return YOUTUBE_ID_RE.test(candidate) ? candidate : null;
  }

  function parseStreamInput(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) {
      return { ok: true, value: null };
    }

    const ytId = extractYouTubeVideoId(trimmed);
    if (ytId) {
      return { ok: true, value: ytId };
    }

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return {
        ok: false,
        error: 'Enter a valid YouTube link/ID or a full https:// stream URL.',
      };
    }

    if (parsed.protocol !== 'https:') {
      return {
        ok: false,
        error: 'External stream URLs must use https:// (or paste a YouTube link/ID).',
      };
    }

    const normalized = parsed.href;
    if (normalized.length > 500 || /[\s<>"{}|\\^`]/.test(normalized)) {
      return { ok: false, error: 'Stream URL contains unsupported characters or is too long.' };
    }

    return { ok: true, value: normalized };
  }

  function classifyStoredStream(rawValue) {
    const trimmed = String(rawValue || '').trim();
    if (!trimmed) return null;

    if (YOUTUBE_ID_RE.test(trimmed)) {
      return {
        kind: 'youtube',
        embedUrl: `https://www.youtube-nocookie.com/embed/${trimmed}?rel=0`,
        key: `yt:${trimmed}`,
        displayValue: trimmed,
      };
    }

    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' && parsed.hostname) {
        return {
          kind: 'https',
          embedUrl: parsed.href,
          key: `https:${parsed.href}`,
          displayValue: parsed.href,
        };
      }
    } catch (_err) {}

    return null;
  }

  function unmountAdminHub() {
    if (!adminHubRefs) return;
    withAppMutation(() => {
      adminHubRefs.card.remove();
    });
    adminHubRefs = null;
  }

  function mountAdminHub() {
    if (currentRole !== 'admin' || !memberRefs || adminHubRefs) return;

    const fragment = adminHubTpl.content.cloneNode(true);
    const card = fragment.getElementById('admin-hub-card');
    const form = fragment.getElementById('admin-hub-form');
    const errorEl = fragment.getElementById('admin-hub-error');
    const statusEl = fragment.getElementById('admin-hub-status');
    const matchTitleInput = fragment.getElementById('admin-match-title');
    const streamUrlInput = fragment.getElementById('admin-stream-url');
    const battingTeamInput = fragment.getElementById('admin-batting-team');
    const targetInput = fragment.getElementById('admin-target');
    const runsInput = fragment.getElementById('admin-runs');
    const wicketsInput = fragment.getElementById('admin-wickets');
    const legalBallsInput = fragment.getElementById('admin-legal-balls');
    const oversPreviewEl = fragment.getElementById('admin-overs-preview');
    const saveBtn = fragment.getElementById('admin-save-btn');
    const newMatchBtn = fragment.getElementById('admin-new-match-btn');
    const clearStreamBtn = fragment.getElementById('admin-clear-stream-btn');

    const updateOversPreview = () => {
      const val = Number.parseInt(legalBallsInput.value || '0', 10);
      oversPreviewEl.textContent = `(${formatOvers(Number.isFinite(val) ? val : 0)} ov)`;
    };

    legalBallsInput.addEventListener('input', updateOversPreview);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      saveAdminMatch({ createNew: false });
    });
    newMatchBtn.addEventListener('click', () => saveAdminMatch({ createNew: true }));
    clearStreamBtn.addEventListener('click', clearAdminStream);

    withAppMutation(() => {
      memberRefs.grid.appendChild(fragment);
    });

    adminHubRefs = {
      card,
      form,
      errorEl,
      statusEl,
      matchTitleInput,
      streamUrlInput,
      battingTeamInput,
      targetInput,
      runsInput,
      wicketsInput,
      legalBallsInput,
      oversPreviewEl,
      saveBtn,
      newMatchBtn,
      clearStreamBtn,
      updateOversPreview,
    };
  }

  function unmountMemberView() {
    unmountAdminHub();
    if (!memberRefs) return;

    withAppMutation(() => {
      memberRefs.view.remove();
    });
    memberRefs = null;
  }

  function mountMemberView(roleText, emailText) {
    unmountMemberView();

    const fragment = memberTpl.content.cloneNode(true);
    const view = fragment.getElementById('member-view');
    const grid = fragment.getElementById('member-grid');
    const memberRoleEl = fragment.getElementById('member-role');
    const memberEmailEl = fragment.getElementById('member-email');
    const navMenuToggle = fragment.getElementById('nav-menu-toggle');
    const navMenu = fragment.getElementById('nav-menu');
    const scorerLinkEl = fragment.getElementById('scorer-link');
    const signOutBtn = fragment.getElementById('sign-out-btn');

    const streamCard = fragment.getElementById('stream-card');
    const streamBadgeEl = fragment.getElementById('stream-badge');
    const noStreamStateEl = fragment.getElementById('no-stream-state');
    const streamPlayerWrapEl = fragment.getElementById('stream-player-wrap');
    const streamIframeEl = fragment.getElementById('stream-iframe');
    const externalStreamBarEl = fragment.getElementById('external-stream-bar');
    const externalStreamLinkEl = fragment.getElementById('external-stream-link');

    const realtimeStatusEl = fragment.getElementById('realtime-status');
    const matchErrorEl = fragment.getElementById('match-error');
    const noMatchStateEl = fragment.getElementById('no-match-state');
    const scoreboardContentEl = fragment.getElementById('scoreboard-content');
    const matchTitleEl = fragment.getElementById('match-title');
    const matchBattingTeamEl = fragment.getElementById('match-batting-team');
    const matchScoreEl = fragment.getElementById('match-score');
    const matchOversEl = fragment.getElementById('match-overs');
    const matchTargetLineEl = fragment.getElementById('match-target-line');
    const statRunsEl = fragment.getElementById('stat-runs');
    const statWicketsEl = fragment.getElementById('stat-wickets');
    const statOversEl = fragment.getElementById('stat-overs');
    const statTargetEl = fragment.getElementById('stat-target');

    memberRoleEl.textContent = roleText;
    memberEmailEl.textContent = emailText;

    const canScore = roleText === 'scorer' || roleText === 'admin';
    if (canScore) {
      scorerLinkEl.hidden = false;
    } else {
      scorerLinkEl.remove();
    }

    if (navMenuToggle && navMenu) {
      const setMenuOpen = (open) => {
        navMenu.classList.toggle('is-open', open);
        navMenuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      };

      navMenuToggle.addEventListener('click', () => {
        setMenuOpen(!navMenu.classList.contains('is-open'));
      });

      navMenu.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.closest('.nav-link')) {
          setMenuOpen(false);
        }
      });

      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && navMenu.isConnected && navMenu.classList.contains('is-open')) {
          setMenuOpen(false);
          navMenuToggle.focus();
        }
      });
    }

    signOutBtn.addEventListener('click', () => handleSignOut(signOutBtn));

    withAppMutation(() => {
      appEl.appendChild(fragment);
    });

    memberRefs = {
      view,
      grid,
      scorerLinkEl: canScore ? scorerLinkEl : null,
      streamCard,
      streamBadgeEl,
      noStreamStateEl,
      streamPlayerWrapEl,
      streamIframeEl,
      externalStreamBarEl,
      externalStreamLinkEl,
      realtimeStatusEl,
      matchErrorEl,
      noMatchStateEl,
      scoreboardContentEl,
      matchTitleEl,
      matchBattingTeamEl,
      matchScoreEl,
      matchOversEl,
      matchTargetLineEl,
      statRunsEl,
      statWicketsEl,
      statOversEl,
      statTargetEl,
    };

    if (roleText === 'admin') {
      mountAdminHub();
    }
  }

  function setRealtimeStatus(state, label) {
    if (!memberRefs) return;
    withAppMutation(() => {
      memberRefs.realtimeStatusEl.textContent = label;
      memberRefs.realtimeStatusEl.className = `live-pill live-pill--${state}`;
    });
  }

  function showMatchError(message) {
    if (!memberRefs) return;
    withAppMutation(() => {
      if (!message) {
        memberRefs.matchErrorEl.textContent = '';
        memberRefs.matchErrorEl.hidden = true;
      } else {
        memberRefs.matchErrorEl.textContent = message;
        memberRefs.matchErrorEl.hidden = false;
      }
    });
  }

  function showAdminHubError(message) {
    if (!adminHubRefs) return;
    withAppMutation(() => {
      if (!message) {
        adminHubRefs.errorEl.textContent = '';
        adminHubRefs.errorEl.hidden = true;
      } else {
        adminHubRefs.errorEl.textContent = message;
        adminHubRefs.errorEl.hidden = false;
      }
    });
  }

  function setAdminHubStatus(message) {
    if (!adminHubRefs) return;
    withAppMutation(() => {
      if (!message) {
        adminHubRefs.statusEl.textContent = '';
        adminHubRefs.statusEl.hidden = true;
      } else {
        adminHubRefs.statusEl.textContent = message;
        adminHubRefs.statusEl.hidden = false;
      }
    });
  }

  function clearStreamPlayer() {
    if (!memberRefs) return;
    withAppMutation(() => {
      memberRefs.streamPlayerWrapEl.hidden = true;
      memberRefs.externalStreamBarEl.hidden = true;
      memberRefs.externalStreamLinkEl.removeAttribute('href');
      memberRefs.streamIframeEl.removeAttribute('src');
      memberRefs.streamIframeEl.removeAttribute('sandbox');
      delete memberRefs.streamIframeEl.dataset.streamKey;
    });
  }

  function syncAdminHubInputs(match) {
    if (currentRole !== 'admin' || !adminHubRefs) return;

    const active = document.activeElement;
    const hasMatch = Boolean(match);
    const hasStream = Boolean(classifyStoredStream(match?.stream_video_id));

    withAppMutation(() => {
      if (active !== adminHubRefs.matchTitleInput) {
        adminHubRefs.matchTitleInput.value = hasMatch ? match.title || '' : '';
      }
      if (active !== adminHubRefs.streamUrlInput) {
        adminHubRefs.streamUrlInput.value = hasMatch ? match.stream_video_id || '' : '';
      }
      if (active !== adminHubRefs.battingTeamInput) {
        adminHubRefs.battingTeamInput.value = hasMatch ? match.batting_team || '' : '';
      }
      if (active !== adminHubRefs.targetInput) {
        adminHubRefs.targetInput.value =
          hasMatch && match.target !== null && match.target !== undefined
            ? String(match.target)
            : '';
      }
      if (active !== adminHubRefs.runsInput) {
        adminHubRefs.runsInput.value = hasMatch ? String(Math.max(0, Number(match.runs) || 0)) : '0';
      }
      if (active !== adminHubRefs.wicketsInput) {
        adminHubRefs.wicketsInput.value = hasMatch
          ? String(Math.max(0, Number(match.wickets) || 0))
          : '0';
      }
      if (active !== adminHubRefs.legalBallsInput) {
        adminHubRefs.legalBallsInput.value = hasMatch
          ? String(Math.max(0, Number(match.legal_balls) || 0))
          : '0';
        adminHubRefs.updateOversPreview();
      }

      adminHubRefs.saveBtn.textContent = hasMatch ? 'Save Match' : 'Create & Publish Match';
      adminHubRefs.saveBtn.disabled = isSavingAdmin;
      adminHubRefs.newMatchBtn.hidden = !hasMatch;
      adminHubRefs.newMatchBtn.disabled = isSavingAdmin;
      adminHubRefs.clearStreamBtn.disabled = isSavingAdmin || !hasMatch || !hasStream;
    });
  }

  function renderStream(match) {
    if (!memberRefs) return;

    const streamInfo = classifyStoredStream(match?.stream_video_id);

    withAppMutation(() => {
      if (streamInfo) {
        memberRefs.noStreamStateEl.hidden = true;
        memberRefs.streamPlayerWrapEl.hidden = false;

        if (streamInfo.kind === 'youtube') {
          memberRefs.streamBadgeEl.textContent = 'Unlisted';
          memberRefs.externalStreamBarEl.hidden = true;
          memberRefs.externalStreamLinkEl.removeAttribute('href');
          if (memberRefs.streamIframeEl.dataset.streamKey !== streamInfo.key) {
            memberRefs.streamIframeEl.removeAttribute('sandbox');
            memberRefs.streamIframeEl.dataset.streamKey = streamInfo.key;
            memberRefs.streamIframeEl.src = streamInfo.embedUrl;
          }
        } else {
          memberRefs.streamBadgeEl.textContent = 'Live Link';
          memberRefs.externalStreamBarEl.hidden = false;
          memberRefs.externalStreamLinkEl.href = streamInfo.embedUrl;
          if (memberRefs.streamIframeEl.dataset.streamKey !== streamInfo.key) {
            memberRefs.streamIframeEl.setAttribute(
              'sandbox',
              'allow-scripts allow-same-origin allow-presentation'
            );
            memberRefs.streamIframeEl.dataset.streamKey = streamInfo.key;
            memberRefs.streamIframeEl.src = streamInfo.embedUrl;
          }
        }
      } else {
        memberRefs.streamBadgeEl.textContent = 'Unlisted';
        memberRefs.streamPlayerWrapEl.hidden = true;
        memberRefs.externalStreamBarEl.hidden = true;
        memberRefs.externalStreamLinkEl.removeAttribute('href');
        memberRefs.streamIframeEl.removeAttribute('src');
        memberRefs.streamIframeEl.removeAttribute('sandbox');
        delete memberRefs.streamIframeEl.dataset.streamKey;
        memberRefs.noStreamStateEl.textContent =
          !match && currentRole === 'admin'
            ? 'No match created yet — fill out Admin Stream & Scoreboard below to go live.'
            : 'No live stream linked for the current match.';
        memberRefs.noStreamStateEl.hidden = false;
      }
    });
  }

  function renderMatch(match) {
    if (!memberRefs) return;
    latestMatch = match || null;
    showMatchError('');
    renderStream(latestMatch);
    syncAdminHubInputs(latestMatch);

    withAppMutation(() => {
      if (!latestMatch) {
        memberRefs.scoreboardContentEl.hidden = true;
        memberRefs.noMatchStateEl.hidden = false;
        memberRefs.matchTitleEl.textContent = '';
        memberRefs.matchBattingTeamEl.textContent = '';
        memberRefs.matchScoreEl.textContent = '0/0';
        memberRefs.matchOversEl.textContent = '0.0 ov';
        memberRefs.matchTargetLineEl.textContent = '';
        memberRefs.matchTargetLineEl.hidden = true;
        memberRefs.statRunsEl.textContent = '0';
        memberRefs.statWicketsEl.textContent = '0';
        memberRefs.statOversEl.textContent = '0.0';
        memberRefs.statTargetEl.textContent = '—';
        return;
      }

      memberRefs.noMatchStateEl.hidden = true;
      memberRefs.scoreboardContentEl.hidden = false;

      const runs = Math.max(0, Number(latestMatch.runs) || 0);
      const wickets = Math.max(0, Number(latestMatch.wickets) || 0);
      const overs = formatOvers(latestMatch.legal_balls);
      const title = (latestMatch.title || '').trim();
      const battingTeam = (latestMatch.batting_team || '').trim();

      memberRefs.matchTitleEl.textContent = title;
      memberRefs.matchTitleEl.hidden = !title;
      memberRefs.matchBattingTeamEl.textContent = battingTeam ? `${battingTeam} batting` : 'Batting';
      memberRefs.matchScoreEl.textContent = `${runs}/${wickets}`;
      memberRefs.matchOversEl.textContent = `${overs} ov`;
      memberRefs.statRunsEl.textContent = String(runs);
      memberRefs.statWicketsEl.textContent = String(wickets);
      memberRefs.statOversEl.textContent = overs;

      if (latestMatch.target !== null && latestMatch.target !== undefined) {
        const target = Number(latestMatch.target);
        if (Number.isFinite(target)) {
          const needed = target - runs;
          const chaseText =
            needed > 0
              ? `Need ${needed} run${needed === 1 ? '' : 's'}`
              : 'Target reached';
          memberRefs.matchTargetLineEl.textContent = `Target ${target} · ${chaseText}`;
          memberRefs.matchTargetLineEl.hidden = false;
          memberRefs.statTargetEl.textContent = String(target);
          return;
        }
      }

      memberRefs.matchTargetLineEl.textContent = '1st Innings';
      memberRefs.matchTargetLineEl.hidden = false;
      memberRefs.statTargetEl.textContent = '1st Inn';
    });
  }

  function parseNonNegativeInt(raw, label) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return { ok: true, value: 0 };
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, error: `${label} must be a whole number (0 or more).` };
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return { ok: false, error: `${label} must be 0 or more.` };
    }
    return { ok: true, value: parsed };
  }

  function parseOptionalTarget(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return { ok: true, value: null };
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, error: 'Target must be a positive whole number or blank.' };
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      return { ok: false, error: 'Target must be at least 1.' };
    }
    return { ok: true, value: parsed };
  }

  async function saveAdminMatch({ createNew = false } = {}) {
    if (currentRole !== 'admin') {
      triggerLocalLockdown();
      return;
    }
    if (!adminHubRefs || isSavingAdmin || isLockedDown) return;

    const battingTeam = adminHubRefs.battingTeamInput.value.trim();
    if (!battingTeam) {
      showAdminHubError('Enter a batting team.');
      adminHubRefs.battingTeamInput.focus();
      return;
    }

    const rawTitle = adminHubRefs.matchTitleInput.value.trim();
    const title = rawTitle || `${battingTeam} Match`;

    const parsedStream = parseStreamInput(adminHubRefs.streamUrlInput.value);
    if (!parsedStream.ok) {
      showAdminHubError(parsedStream.error);
      adminHubRefs.streamUrlInput.focus();
      return;
    }

    const parsedRuns = parseNonNegativeInt(adminHubRefs.runsInput.value, 'Runs');
    if (!parsedRuns.ok) {
      showAdminHubError(parsedRuns.error);
      adminHubRefs.runsInput.focus();
      return;
    }

    const parsedWickets = parseNonNegativeInt(adminHubRefs.wicketsInput.value, 'Wickets');
    if (!parsedWickets.ok) {
      showAdminHubError(parsedWickets.error);
      adminHubRefs.wicketsInput.focus();
      return;
    }

    const parsedBalls = parseNonNegativeInt(
      adminHubRefs.legalBallsInput.value,
      'Legal balls'
    );
    if (!parsedBalls.ok) {
      showAdminHubError(parsedBalls.error);
      adminHubRefs.legalBallsInput.focus();
      return;
    }

    const parsedTarget = parseOptionalTarget(adminHubRefs.targetInput.value);
    if (!parsedTarget.ok) {
      showAdminHubError(parsedTarget.error);
      adminHubRefs.targetInput.focus();
      return;
    }

    const payload = {
      title,
      stream_video_id: parsedStream.value,
      batting_team: battingTeam,
      runs: parsedRuns.value,
      wickets: parsedWickets.value,
      legal_balls: parsedBalls.value,
      target: parsedTarget.value,
    };

    showAdminHubError('');
    setAdminHubStatus('Saving…');
    isSavingAdmin = true;
    syncAdminHubInputs(latestMatch);

    try {
      let query;
      const shouldInsert = createNew || !latestMatch;
      if (shouldInsert) {
        query = supabaseClient
          .from('matches')
          .insert(payload)
          .select(MATCH_COLUMNS)
          .single();
      } else {
        query = supabaseClient
          .from('matches')
          .update(payload)
          .eq('id', latestMatch.id)
          .select(MATCH_COLUMNS)
          .single();
      }

      const { data, error } = await query;
      if (error) {
        showAdminHubError(error.message || 'Unable to save match details.');
        setAdminHubStatus('');
        return;
      }

      renderMatch(data);
      setAdminHubStatus(
        shouldInsert ? `Match #${data.id} created and live.` : 'Live hub updated.'
      );
    } catch (err) {
      showAdminHubError((err && err.message) || 'Unable to save match details.');
      setAdminHubStatus('');
    } finally {
      isSavingAdmin = false;
      syncAdminHubInputs(latestMatch);
    }
  }

  async function clearAdminStream() {
    if (currentRole !== 'admin') {
      triggerLocalLockdown();
      return;
    }
    if (!latestMatch || !adminHubRefs || isSavingAdmin || isLockedDown) return;

    showAdminHubError('');
    setAdminHubStatus('Clearing stream…');
    isSavingAdmin = true;
    syncAdminHubInputs(latestMatch);

    try {
      const { data, error } = await supabaseClient
        .from('matches')
        .update({ stream_video_id: null })
        .eq('id', latestMatch.id)
        .select(MATCH_COLUMNS)
        .single();

      if (error) {
        showAdminHubError(error.message || 'Unable to clear stream.');
        setAdminHubStatus('');
        return;
      }

      renderMatch(data);
      setAdminHubStatus('Stream cleared.');
    } catch (err) {
      showAdminHubError((err && err.message) || 'Unable to clear stream.');
      setAdminHubStatus('');
    } finally {
      isSavingAdmin = false;
      syncAdminHubInputs(latestMatch);
    }
  }

  function teardownRealtime() {
    if (matchChannel && supabaseClient) {
      supabaseClient.removeChannel(matchChannel);
      matchChannel = null;
    }
    latestMatch = null;
    clearStreamPlayer();
  }

  function showView(name) {
    if (isLockedDown) return;
    currentView = name;

    withAppMutation(() => {
      Object.entries(staticViews).forEach(([key, el]) => {
        if (el) {
          el.hidden = key !== name;
          if (key === name) el.removeAttribute('style');
        }
      });

      if (name !== 'member') {
        currentRole = null;
        teardownRealtime();
        unmountMemberView();
      }
    });
  }

  function showAuthError(message) {
    withAppMutation(() => {
      if (!message) {
        authErrorEl.textContent = '';
        authErrorEl.hidden = true;
      } else {
        authErrorEl.textContent = message;
        authErrorEl.hidden = false;
      }
    });
  }

  function readAndClearOAuthErrorFromUrl() {
    const searchParams = new URLSearchParams(window.location.search);
    const hashRaw = window.location.hash.startsWith('#')
      ? window.location.hash.slice(1)
      : window.location.hash;
    const hashParams = new URLSearchParams(hashRaw);

    const err =
      searchParams.get('error_description') ||
      searchParams.get('error') ||
      hashParams.get('error_description') ||
      hashParams.get('error');

    if (err) {
      const cleanUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
    }

    return err;
  }

  const config = window.APP_CONFIG;
  if (
    !config ||
    !config.supabaseUrl ||
    !config.supabasePublishableKey ||
    !window.supabase ||
    typeof window.supabase.createClient !== 'function'
  ) {
    showAuthError('App configuration or Supabase client failed to load.');
    signInBtn.disabled = true;
    showView('auth');
    return;
  }

  const supabaseClient = window.supabase.createClient(
    config.supabaseUrl,
    config.supabasePublishableKey,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    }
  );

  function triggerLocalLockdown() {
    if (isLockedDown) return;
    isLockedDown = true;
    currentRole = null;
    currentView = 'locked';
    activeCheckId++;

    if (tamperObserver) {
      tamperObserver.disconnect();
      tamperObserver = null;
    }

    teardownRealtime();

    try {
      supabaseClient.auth.signOut({ scope: 'local' }).catch(() => {});
    } catch (_err) {}

    const screen = document.createElement('section');
    screen.className = 'center-screen auth-backdrop';

    const card = document.createElement('div');
    card.className = 'card auth-card';

    const heading = document.createElement('h1');
    heading.textContent = 'Access Locked';

    const msg = document.createElement('p');
    msg.className = 'subtitle';
    msg.textContent = 'Session shut down due to unauthorized page modification.';

    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'btn btn-primary btn-full';
    reloadBtn.textContent = 'Reload';
    reloadBtn.addEventListener('click', () => window.location.reload());

    card.append(heading, msg, reloadBtn);
    screen.appendChild(card);
    appEl.replaceChildren(screen);
  }

  function startTamperGuard() {
    if (tamperObserver || typeof MutationObserver !== 'function') return;

    const protectedSet = new Set([
      loadingView,
      authView,
      nonMemberView,
      errorView,
    ]);

    tamperObserver = new MutationObserver((mutations) => {
      if (isAppUpdating || isLockedDown) return;

      for (const m of mutations) {
        if (m.type === 'attributes') {
          if (protectedSet.has(m.target)) {
            const expectedKey = Object.keys(staticViews).find(
              (k) => staticViews[k] === m.target
            );
            const shouldBeHidden = currentView !== expectedKey;
            if (m.target.hidden !== shouldBeHidden || (shouldBeHidden && m.target.hasAttribute('style'))) {
              triggerLocalLockdown();
              return;
            }
          }

          if (memberRefs && m.target === memberRefs.view) {
            if (currentView !== 'member' || m.target.hidden || m.target.hasAttribute('style')) {
              triggerLocalLockdown();
              return;
            }
          }

          if (memberRefs && memberRefs.scorerLinkEl && m.target === memberRefs.scorerLinkEl) {
            if (currentRole !== 'scorer' && currentRole !== 'admin') {
              triggerLocalLockdown();
              return;
            }
          }

          if (adminHubRefs && m.target === adminHubRefs.card) {
            if (currentRole !== 'admin' || m.target.hidden || m.target.hasAttribute('style')) {
              triggerLocalLockdown();
              return;
            }
          }
        }

        if (m.type === 'childList') {
          if (m.target === nonMemberView && currentView === 'nonMember') {
            triggerLocalLockdown();
            return;
          }

          if (m.target === appEl) {
            const allowedNodes = new Set([
              loadingView,
              authView,
              nonMemberView,
              errorView,
              memberTpl,
              adminHubTpl,
            ]);
            if (memberRefs && currentView === 'member') {
              allowedNodes.add(memberRefs.view);
            }

            for (const node of m.addedNodes) {
              if (node.nodeType === 1 && !allowedNodes.has(node)) {
                triggerLocalLockdown();
                return;
              }
            }
            for (const node of m.removedNodes) {
              if (
                node === nonMemberView ||
                node === authView ||
                (memberRefs && node === memberRefs.view && currentView === 'member')
              ) {
                triggerLocalLockdown();
                return;
              }
            }
          }

          if (m.target === memberRefs?.grid) {
            for (const node of m.addedNodes) {
              if (
                node.nodeType === 1 &&
                (node.id === 'admin-hub-card' || node.id === 'admin-hub-form') &&
                currentRole !== 'admin'
              ) {
                triggerLocalLockdown();
                return;
              }
            }
          }
        }
      }
    });

    tamperObserver.observe(appEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'style'],
    });
  }

  function getRedirectUrl() {
    if (window.location.pathname === '/') {
      return window.location.origin;
    }
    return window.location.origin + window.location.pathname;
  }

  async function fetchLatestMatch() {
    try {
      const { data, error } = await supabaseClient
        .from('matches')
        .select(MATCH_COLUMNS)
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (currentView !== 'member' || isLockedDown) return;

      if (error) {
        showMatchError(error.message || 'Unable to load latest match.');
        return;
      }

      renderMatch(data);
    } catch (err) {
      if (currentView !== 'member' || isLockedDown) return;
      showMatchError((err && err.message) || 'Unable to load latest match.');
    }
  }

  function ensureRealtimeSubscribed() {
    if (matchChannel || isLockedDown) return;

    setRealtimeStatus('connecting', 'Connecting…');

    matchChannel = supabaseClient
      .channel('matches-live-score')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'matches' },
        (payload) => {
          if (currentView !== 'member' || isLockedDown) return;

          if ((payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') && payload.new) {
            if (!latestMatch || Number(payload.new.id) >= Number(latestMatch.id)) {
              renderMatch(payload.new);
            }
            return;
          }

          if (payload.eventType === 'DELETE') {
            if (
              latestMatch &&
              payload.old &&
              Number(payload.old.id) === Number(latestMatch.id)
            ) {
              fetchLatestMatch();
            }
          }
        }
      )
      .subscribe((status) => {
        if (currentView !== 'member' || isLockedDown) return;

        if (status === 'SUBSCRIBED') {
          setRealtimeStatus('live', 'Live');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setRealtimeStatus('error', 'Reconnecting…');
        } else if (status === 'CLOSED') {
          setRealtimeStatus('connecting', 'Offline');
        }
      });
  }

  async function evaluateSession(session, { silent = false, force = false } = {}) {
    if (isLockedDown) return;

    if (
      !force &&
      session &&
      session.access_token &&
      lastVerifiedToken === session.access_token &&
      (currentView === 'member' || currentView === 'nonMember')
    ) {
      return;
    }

    const checkId = ++activeCheckId;
    activeSession = session;

    if (!session) {
      lastVerifiedToken = null;
      const urlErr = readAndClearOAuthErrorFromUrl();
      if (urlErr) showAuthError(urlErr);
      signInBtn.disabled = false;
      showView('auth');
      return;
    }

    showAuthError('');

    if (!silent) {
      loadingTextEl.textContent = 'Checking membership…';
      showView('loading');
    }

    try {
      const { data: role, error } = await supabaseClient.rpc('my_role');

      if (checkId !== activeCheckId || isLockedDown) return;

      if (error) {
        lastVerifiedToken = null;
        rpcErrorMessageEl.textContent =
          error.message || 'Unable to verify membership right now.';
        showView('error');
        return;
      }

      if (role === null || role === undefined || role === false) {
        lastVerifiedToken = session.access_token || null;
        showView('nonMember');
        return;
      }

      const roleText = typeof role === 'string' ? role.trim() : String(role);
      if (!roleText) {
        lastVerifiedToken = session.access_token || null;
        showView('nonMember');
        return;
      }

      lastVerifiedToken = session.access_token || null;
      const wasSameMemberRole =
        currentView === 'member' && currentRole === roleText && Boolean(memberRefs);

      currentRole = roleText;

      if (!wasSameMemberRole) {
        showView('member');
        currentRole = roleText;
        mountMemberView(roleText, session.user?.email || '');
        ensureRealtimeSubscribed();
        await fetchLatestMatch();
      } else {
        renderStream(latestMatch);
        syncAdminHubInputs(latestMatch);
      }
    } catch (err) {
      if (checkId !== activeCheckId || isLockedDown) return;
      lastVerifiedToken = null;
      rpcErrorMessageEl.textContent =
        (err && err.message) || 'Unable to verify membership right now.';
      showView('error');
    }
  }

  async function handleSignIn() {
    if (isLockedDown) return;
    showAuthError('');
    signInBtn.disabled = true;

    try {
      const { error } = await supabaseClient.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: getRedirectUrl(),
          queryParams: {
            prompt: 'select_account',
          },
        },
      });

      if (error) {
        showAuthError(error.message || 'Google sign-in failed.');
        signInBtn.disabled = false;
      }
    } catch (err) {
      showAuthError((err && err.message) || 'Google sign-in failed.');
      signInBtn.disabled = false;
    }
  }

  async function handleSignOut(triggerBtn) {
    if (isLockedDown) return;
    if (triggerBtn) triggerBtn.disabled = true;

    try {
      const { error } = await supabaseClient.auth.signOut();
      if (error) {
        await supabaseClient.auth.signOut({ scope: 'local' });
      }
    } catch (_err) {
      try {
        await supabaseClient.auth.signOut({ scope: 'local' });
      } catch (_ignored) {}
    } finally {
      if (triggerBtn) triggerBtn.disabled = false;
    }

    await evaluateSession(null, { force: true });
  }

  signInBtn.addEventListener('click', handleSignIn);
  nonMemberSignOutBtn.addEventListener('click', () =>
    handleSignOut(nonMemberSignOutBtn)
  );
  errorSignOutBtn.addEventListener('click', () => handleSignOut(errorSignOutBtn));
  retryRoleBtn.addEventListener('click', () =>
    evaluateSession(activeSession, { force: true })
  );

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentView === 'member' && !isLockedDown) {
      fetchLatestMatch();
    }
  });

  window.addEventListener('pageshow', () => {
    if (currentView === 'auth' && !isLockedDown) {
      signInBtn.disabled = false;
    }
  });

  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (isLockedDown) return;
    initialAuthHandled = true;
    const isSilentRefresh = event === 'TOKEN_REFRESHED' && currentView === 'member';
    const shouldForce = event === 'USER_UPDATED' || event === 'TOKEN_REFRESHED';

    window.setTimeout(() => {
      if (event === 'SIGNED_OUT') {
        evaluateSession(null, { force: true });
        return;
      }
      evaluateSession(session, { silent: isSilentRefresh, force: shouldForce });
    }, 0);
  });

  async function init() {
    startTamperGuard();

    try {
      const { data, error } = await supabaseClient.auth.getSession();
      if (initialAuthHandled || isLockedDown) return;

      if (error) {
        showAuthError(error.message || 'Unable to check current session.');
        showView('auth');
        return;
      }

      await evaluateSession(data.session);
    } catch (err) {
      if (initialAuthHandled || isLockedDown) return;
      showAuthError((err && err.message) || 'Unable to check current session.');
      showView('auth');
    }
  }

  init();
})();
