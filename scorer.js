(() => {
  'use strict';

  const MATCH_COLUMNS =
    'id, title, stream_video_id, batting_team, runs, wickets, legal_balls, target';
  const UNDO_STORAGE_PREFIX = 'cricket_scorer_undo_v1:';
  const MAX_UNDO_HISTORY = 200;

  const appEl = document.getElementById('app');
  const loadingView = document.getElementById('loading-view');
  const authView = document.getElementById('auth-view');
  const nonMemberView = document.getElementById('non-member-view');
  const unauthorizedView = document.getElementById('unauthorized-view');
  const errorView = document.getElementById('error-view');
  const scorerTpl = document.getElementById('scorer-tpl');

  const staticViews = {
    loading: loadingView,
    auth: authView,
    nonMember: nonMemberView,
    unauthorized: unauthorizedView,
    error: errorView,
  };

  const loadingTextEl = document.getElementById('loading-text');
  const authErrorEl = document.getElementById('auth-error');
  const rpcErrorMessageEl = document.getElementById('rpc-error-message');

  const signInBtn = document.getElementById('sign-in-btn');
  const nonMemberSignOutBtn = document.getElementById('non-member-sign-out-btn');
  const unauthSignOutBtn = document.getElementById('unauth-sign-out-btn');
  const errorSignOutBtn = document.getElementById('error-sign-out-btn');
  const retryRoleBtn = document.getElementById('retry-role-btn');

  let currentView = 'loading';
  let currentRole = null;
  let activeCheckId = 0;
  let activeSession = null;
  let lastVerifiedToken = null;
  let initialAuthHandled = false;
  let currentMatch = null;
  let isMutating = false;
  let matchChannel = null;
  let isLockedDown = false;
  let isAppUpdating = false;
  let tamperObserver = null;
  let stopViewerTracker = null;
  let scorerRefs = null;
  let lastMountFromSkeleton = false;
  let lastScorerScoreSig = null;
  const memoryUndoFallback = new Map();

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

  function showScorerError(message) {
    if (!scorerRefs) return;
    withAppMutation(() => {
      if (!message) {
        scorerRefs.scorerErrorEl.textContent = '';
        scorerRefs.scorerErrorEl.hidden = true;
      } else {
        scorerRefs.scorerErrorEl.textContent = message;
        scorerRefs.scorerErrorEl.hidden = false;
      }
    });
  }

  function setStatus(message) {
    if (!scorerRefs) return;
    withAppMutation(() => {
      if (!message) {
        scorerRefs.scorerStatusEl.textContent = '';
        scorerRefs.scorerStatusEl.hidden = true;
      } else {
        scorerRefs.scorerStatusEl.textContent = message;
        scorerRefs.scorerStatusEl.hidden = false;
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

  function getUndoKey(matchId) {
    return `${UNDO_STORAGE_PREFIX}${matchId}`;
  }

  function readUndoStack(matchId) {
    if (matchId === null || matchId === undefined) return [];
    const key = getUndoKey(matchId);
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_err) {
      return memoryUndoFallback.get(key) || [];
    }
  }

  function writeUndoStack(matchId, stack) {
    if (matchId === null || matchId === undefined) return;
    const key = getUndoKey(matchId);
    const trimmed = stack.slice(-MAX_UNDO_HISTORY);
    try {
      window.localStorage.setItem(key, JSON.stringify(trimmed));
    } catch (_err) {
      memoryUndoFallback.set(key, trimmed);
    }
  }

  function createSnapshot(match, label) {
    return {
      runs: Math.max(0, Number(match.runs) || 0),
      wickets: Math.max(0, Number(match.wickets) || 0),
      legal_balls: Math.max(0, Number(match.legal_balls) || 0),
      batting_team: match.batting_team || '',
      target:
        match.target !== null && match.target !== undefined
          ? Number(match.target)
          : null,
      label,
    };
  }

  function refreshUndoButton() {
    if (!scorerRefs) return;
    withAppMutation(() => {
      if (!currentMatch || isMutating) {
        scorerRefs.undoBtn.disabled = true;
        if (!currentMatch) scorerRefs.undoDetailEl.textContent = '';
        return;
      }

      const stack = readUndoStack(currentMatch.id);
      scorerRefs.undoBtn.disabled = stack.length === 0;
      if (stack.length === 0) {
        scorerRefs.undoDetailEl.textContent = '';
      } else {
        const last = stack[stack.length - 1];
        const suffix = last && last.label ? ` · ${last.label}` : '';
        scorerRefs.undoDetailEl.textContent = `${suffix} (${stack.length})`;
      }
    });
  }

  function setControlsBusy(busy) {
    isMutating = busy;
    if (!scorerRefs) return;
    const noMatch = !currentMatch;

    withAppMutation(() => {
      scorerRefs.scoreActionButtons.forEach((btn) => {
        btn.disabled = busy || noMatch;
      });
      scorerRefs.saveSetupBtn.disabled = busy || noMatch;
      scorerRefs.startSecondInningsBtn.disabled = busy || noMatch;
      scorerRefs.createMatchBtn.disabled = busy;
      scorerRefs.confirmSecondInningsBtn.disabled = busy;
    });
    refreshUndoButton();
  }

  function syncSetupInputsFromMatch(match) {
    if (!scorerRefs) return;
    if (!match) {
      scorerRefs.setupBattingTeamInput.value = '';
      scorerRefs.setupTargetInput.value = '';
      return;
    }
    scorerRefs.setupBattingTeamInput.value = match.batting_team || '';
    scorerRefs.setupTargetInput.value =
      match.target !== null && match.target !== undefined ? String(match.target) : '';
  }

  function renderMatch(match, { syncInputs = true } = {}) {
    currentMatch = match || null;
    if (!scorerRefs) return;

    withAppMutation(() => {
      if (!currentMatch) {
        scorerRefs.scorerMatchIdEl.textContent = '';
        scorerRefs.scorerMatchIdEl.hidden = true;
        scorerRefs.scorerNoMatchEl.hidden = false;
        scorerRefs.scorerScoreboardEl.hidden = true;
        scorerRefs.scoringPadCard.hidden = true;
        scorerRefs.matchSetupCard.hidden = true;
        scorerRefs.createMatchDetails.open = true;
        syncSetupInputsFromMatch(null);
        return;
      }

      scorerRefs.scorerNoMatchEl.hidden = true;
      scorerRefs.scorerScoreboardEl.hidden = false;
      scorerRefs.scoringPadCard.hidden = false;
      scorerRefs.matchSetupCard.hidden = false;

      scorerRefs.scorerMatchIdEl.textContent = `Match #${currentMatch.id}`;
      scorerRefs.scorerMatchIdEl.hidden = false;

      const runs = Math.max(0, Number(currentMatch.runs) || 0);
      const wickets = Math.max(0, Number(currentMatch.wickets) || 0);
      const overs = formatOvers(currentMatch.legal_balls);
      const title = (currentMatch.title || '').trim();
      const battingTeam = (currentMatch.batting_team || '').trim();

      scorerRefs.scorerMatchTitleEl.textContent = title;
      scorerRefs.scorerMatchTitleEl.hidden = !title;
      scorerRefs.scorerBattingTeamEl.textContent = battingTeam
        ? `${battingTeam} batting`
        : 'Batting';
      scorerRefs.scorerScoreEl.textContent = `${runs}/${wickets}`;
      scorerRefs.scorerOversEl.textContent = `${overs} ov`;

      if (currentMatch.target !== null && currentMatch.target !== undefined) {
        const target = Number(currentMatch.target);
        if (Number.isFinite(target)) {
          const needed = target - runs;
          const chaseText =
            needed > 0
              ? `Need ${needed} run${needed === 1 ? '' : 's'}`
              : 'Target reached';
          scorerRefs.scorerTargetLineEl.textContent = `Target ${target} · ${chaseText}`;
        } else {
          scorerRefs.scorerTargetLineEl.textContent = '1st Innings';
        }
      } else {
        scorerRefs.scorerTargetLineEl.textContent = '1st Innings';
      }

      if (syncInputs) {
        syncSetupInputsFromMatch(currentMatch);
      }
    });

    const nextSig = currentMatch
      ? `${currentMatch.id}|${currentMatch.runs}|${currentMatch.wickets}|${currentMatch.legal_balls}|${currentMatch.target ?? ''}|${currentMatch.batting_team || ''}`
      : 'none';
    if (
      lastScorerScoreSig !== null &&
      nextSig !== lastScorerScoreSig &&
      currentMatch &&
      scorerRefs.scoreboardCard &&
      window.IntroEffects
    ) {
      window.IntroEffects.pulseElement(scorerRefs.scoreboardCard, 'is-score-pulse', 900);
    }
    lastScorerScoreSig = nextSig;

    setControlsBusy(isMutating);
  }

  function closeSecondInningsModal() {
    if (!scorerRefs) return;
    withAppMutation(() => {
      scorerRefs.secondInningsModal.hidden = true;
      scorerRefs.secondInningsErrorEl.textContent = '';
      scorerRefs.secondInningsErrorEl.hidden = true;
      scorerRefs.secondInningsTeamInput.value = '';
    });
  }

  function teardownRealtime() {
    if (matchChannel && supabaseClient) {
      supabaseClient.removeChannel(matchChannel);
      matchChannel = null;
    }
    currentMatch = null;
    closeSecondInningsModal();
  }

  function unmountScorerView() {
    lastScorerScoreSig = null;
    if (stopViewerTracker) {
      stopViewerTracker();
      stopViewerTracker = null;
    }
    if (!scorerRefs) return;
    withAppMutation(() => {
      scorerRefs.shell.remove();
    });
    scorerRefs = null;
  }

  function mountScorerView(roleText, emailText) {
    unmountScorerView();

    const fragment = scorerTpl.content.cloneNode(true);
    const shell = fragment.getElementById('scorer-shell');
    const view = fragment.getElementById('scorer-view');
    const scorerRoleEl = fragment.getElementById('scorer-role');
    const scorerEmailEl = fragment.getElementById('scorer-email');
    const navMenuToggle = fragment.getElementById('nav-menu-toggle');
    const navMenu = fragment.getElementById('nav-menu');
    const adminLinkEl = fragment.getElementById('admin-link');
    const historyLinkEl = fragment.getElementById('history-link');
    const signOutBtn = fragment.getElementById('sign-out-btn');

    const scorerMatchIdEl = fragment.getElementById('scorer-match-id');
    const scorerErrorEl = fragment.getElementById('scorer-error');
    const scorerNoMatchEl = fragment.getElementById('scorer-no-match');
    const scorerScoreboardEl = fragment.getElementById('scorer-scoreboard');
    const scorerMatchTitleEl = fragment.getElementById('scorer-match-title');
    const scorerBattingTeamEl = fragment.getElementById('scorer-batting-team');
    const scorerScoreEl = fragment.getElementById('scorer-score');
    const scorerOversEl = fragment.getElementById('scorer-overs');
    const scorerTargetLineEl = fragment.getElementById('scorer-target-line');
    const scorerStatusEl = fragment.getElementById('scorer-status');

    const scoringPadCard = fragment.getElementById('scoring-pad-card');
    const matchSetupCard = fragment.getElementById('match-setup-card');
    const createMatchDetails = fragment.getElementById('create-match-details');

    const setupForm = fragment.getElementById('setup-form');
    const setupBattingTeamInput = fragment.getElementById('setup-batting-team');
    const setupTargetInput = fragment.getElementById('setup-target');
    const saveSetupBtn = fragment.getElementById('save-setup-btn');

    const createMatchForm = fragment.getElementById('create-match-form');
    const newSlotPresetSelect = fragment.getElementById('new-slot-preset');
    const newMatchTitleInput = fragment.getElementById('new-match-title');
    const newBattingTeamInput = fragment.getElementById('new-batting-team');
    const newTargetInput = fragment.getElementById('new-target');
    const createMatchBtn = fragment.getElementById('create-match-btn');

    const startSecondInningsBtn = fragment.getElementById('start-second-innings-btn');
    const secondInningsModal = fragment.getElementById('second-innings-modal');
    const secondInningsSummaryEl = fragment.getElementById('second-innings-summary');
    const secondInningsErrorEl = fragment.getElementById('second-innings-error');
    const secondInningsForm = fragment.getElementById('second-innings-form');
    const secondInningsTeamInput = fragment.getElementById('second-innings-team');
    const cancelSecondInningsBtn = fragment.getElementById('cancel-second-innings-btn');
    const confirmSecondInningsBtn = fragment.getElementById('confirm-second-innings-btn');

    const undoBtn = fragment.getElementById('undo-btn');
    const undoDetailEl = fragment.getElementById('undo-detail');
    const scoreActionButtons = Array.from(
      fragment.querySelectorAll('[data-score-action]')
    );

    scorerRoleEl.textContent = roleText;
    scorerEmailEl.textContent = emailText;

    const isAdmin = roleText === 'admin';
    if (adminLinkEl) {
      if (isAdmin) {
        adminLinkEl.hidden = false;
      } else {
        adminLinkEl.remove();
      }
    }

    if (historyLinkEl) {
      if (isAdmin) {
        historyLinkEl.hidden = false;
      } else {
        historyLinkEl.remove();
      }
    }

    if (window.TOURNAMENT_SCHEDULE && newSlotPresetSelect) {
      window.TOURNAMENT_SCHEDULE.wireMatchSlotPreset(
        newSlotPresetSelect,
        newMatchTitleInput,
        newBattingTeamInput
      );
    }

    scoreActionButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (window.IntroEffects) {
          window.IntroEffects.pulseElement(btn, 'is-tap-pulse', 460);
        }
        handleScoreAction(btn);
      });
    });
    undoBtn.addEventListener('click', () => {
      if (window.IntroEffects) {
        window.IntroEffects.pulseElement(undoBtn, 'is-tap-pulse', 460);
      }
      handleUndo();
    });
    setupForm.addEventListener('submit', handleSetupSave);
    createMatchForm.addEventListener('submit', handleCreateMatch);
    startSecondInningsBtn.addEventListener('click', openSecondInningsModal);
    cancelSecondInningsBtn.addEventListener('click', closeSecondInningsModal);
    secondInningsForm.addEventListener('submit', handleConfirmSecondInnings);
    secondInningsModal.addEventListener('click', (event) => {
      if (event.target === secondInningsModal && !isMutating) {
        closeSecondInningsModal();
      }
    });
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

    if (window.IntroEffects) {
      const fromSkeleton = lastMountFromSkeleton;
      lastMountFromSkeleton = false;
      window.IntroEffects.playArrival(view, { fromSkeleton });
    }

    scorerRefs = {
      shell,
      view,
      scoreboardCard: scorerScoreboardEl ? scorerScoreboardEl.closest('.scoreboard-card') : null,
      adminLinkEl: isAdmin ? adminLinkEl : null,
      historyLinkEl: isAdmin && historyLinkEl ? historyLinkEl : null,
      scorerMatchIdEl,
      scorerErrorEl,
      scorerNoMatchEl,
      scorerScoreboardEl,
      scorerMatchTitleEl,
      scorerBattingTeamEl,
      scorerScoreEl,
      scorerOversEl,
      scorerTargetLineEl,
      scorerStatusEl,
      scoringPadCard,
      matchSetupCard,
      createMatchDetails,
      setupBattingTeamInput,
      setupTargetInput,
      saveSetupBtn,
      createMatchForm,
      newMatchTitleInput,
      newBattingTeamInput,
      newTargetInput,
      createMatchBtn,
      startSecondInningsBtn,
      secondInningsModal,
      secondInningsSummaryEl,
      secondInningsErrorEl,
      secondInningsTeamInput,
      confirmSecondInningsBtn,
      undoBtn,
      undoDetailEl,
      scoreActionButtons,
    };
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

      if (name !== 'scorer') {
        currentRole = null;
        if (stopViewerTracker) {
          stopViewerTracker();
          stopViewerTracker = null;
        }

        teardownRealtime();
        unmountScorerView();
        if (
          name !== 'loading' &&
          window.IntroEffects &&
          typeof window.IntroEffects.releaseCurtain === 'function'
        ) {
          window.IntroEffects.releaseCurtain();
        }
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

    if (stopViewerTracker) {
      stopViewerTracker();
      stopViewerTracker = null;
    }

    teardownRealtime();
    if (window.IntroEffects && typeof window.IntroEffects.releaseCurtain === 'function') {
      window.IntroEffects.releaseCurtain();
    }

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
      unauthorizedView,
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

          if (scorerRefs && scorerRefs.adminLinkEl && m.target === scorerRefs.adminLinkEl) {
            if (currentRole !== 'admin') {
              triggerLocalLockdown();
              return;
            }
          }

          if (scorerRefs && scorerRefs.historyLinkEl && m.target === scorerRefs.historyLinkEl) {
            if (currentRole !== 'admin') {
              triggerLocalLockdown();
              return;
            }
          }

          if (scorerRefs && m.target === scorerRefs.view) {
            if (
              (currentRole !== 'scorer' && currentRole !== 'admin') ||
              currentView !== 'scorer' ||
              m.target.hidden ||
              m.target.hasAttribute('style')
            ) {
              triggerLocalLockdown();
              return;
            }
          }
        }

        if (m.type === 'childList') {
          if (
            (m.target === nonMemberView && currentView === 'nonMember') ||
            (m.target === unauthorizedView && currentView === 'unauthorized')
          ) {
            triggerLocalLockdown();
            return;
          }

          if (m.target === appEl) {
            const allowedNodes = new Set([
              loadingView,
              authView,
              nonMemberView,
              unauthorizedView,
              errorView,
              scorerTpl,
            ]);
            if (scorerRefs && currentView === 'scorer') {
              allowedNodes.add(scorerRefs.shell);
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
                node === unauthorizedView ||
                node === authView ||
                (scorerRefs && node === scorerRefs.shell && currentView === 'scorer')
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

  function assertAuthorizedScorer() {
    if (isLockedDown || currentView !== 'scorer' || (currentRole !== 'scorer' && currentRole !== 'admin')) {
      triggerLocalLockdown();
      return false;
    }
    return true;
  }

  function getRedirectUrl() {
    return window.location.origin + window.location.pathname;
  }

  function parseOptionalTarget(rawValue) {
    const trimmed = String(rawValue || '').trim();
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

  async function fetchLatestMatch() {
    if (!assertAuthorizedScorer()) return;

    try {
      const { data, error } = await supabaseClient
        .from('matches')
        .select(MATCH_COLUMNS)
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (currentView !== 'scorer' || isLockedDown) return;

      if (error) {
        showScorerError(error.message || 'Unable to load latest match.');
        renderMatch(null);
        return;
      }

      showScorerError('');
      renderMatch(data);
    } catch (err) {
      if (currentView !== 'scorer' || isLockedDown) return;
      showScorerError((err && err.message) || 'Unable to load latest match.');
      renderMatch(null);
    }
  }

  function ensureRealtimeSubscribed() {
    if (matchChannel || isLockedDown) return;

    matchChannel = supabaseClient
      .channel('scorer-matches-sync')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'matches' },
        (payload) => {
          if (currentView !== 'scorer' || isMutating || !scorerRefs || isLockedDown) return;

          if (payload.eventType === 'INSERT' && payload.new) {
            if (!currentMatch || Number(payload.new.id) > Number(currentMatch.id)) {
              renderMatch(payload.new);
              setStatus('New match loaded.');
            }
            return;
          }

          if (payload.eventType === 'UPDATE' && payload.new) {
            if (currentMatch && Number(payload.new.id) === Number(currentMatch.id)) {
              const activeTag = document.activeElement;
              const editingSetup =
                activeTag === scorerRefs.setupBattingTeamInput ||
                activeTag === scorerRefs.setupTargetInput;
              renderMatch(payload.new, { syncInputs: !editingSetup });
            }
            return;
          }

          if (payload.eventType === 'DELETE') {
            if (
              currentMatch &&
              payload.old &&
              Number(payload.old.id) === Number(currentMatch.id)
            ) {
              fetchLatestMatch();
            }
          }
        }
      )
      .subscribe();
  }

  async function applyMatchUpdate(patch, { undoLabel = '', snapshotMatch = null } = {}) {
    if (!assertAuthorizedScorer()) return false;
    if (!currentMatch || isMutating) return false;

    const targetMatch = snapshotMatch || currentMatch;
    const undoSnapshot = undoLabel ? createSnapshot(targetMatch, undoLabel) : null;

    showScorerError('');
    setStatus('Saving…');
    setControlsBusy(true);

    try {
      const { data, error } = await supabaseClient
        .from('matches')
        .update(patch)
        .eq('id', targetMatch.id)
        .select(MATCH_COLUMNS)
        .single();

      if (error) {
        showScorerError(error.message || 'Could not save score update.');
        setStatus('');
        return false;
      }

      if (undoSnapshot) {
        const stack = readUndoStack(targetMatch.id);
        stack.push(undoSnapshot);
        writeUndoStack(targetMatch.id, stack);
      }

      renderMatch(data);
      setStatus(undoLabel ? `Saved: ${undoLabel}` : 'Saved');
      return true;
    } catch (err) {
      showScorerError((err && err.message) || 'Could not save score update.');
      setStatus('');
      return false;
    } finally {
      setControlsBusy(false);
    }
  }

  async function handleScoreAction(button) {
    if (!assertAuthorizedScorer()) return;
    if (!currentMatch || isMutating) return;

    const action = button.dataset.scoreAction;
    const baseRuns = Math.max(0, Number(currentMatch.runs) || 0);
    const baseWickets = Math.max(0, Number(currentMatch.wickets) || 0);
    const baseBalls = Math.max(0, Number(currentMatch.legal_balls) || 0);

    if (action === 'run') {
      const addedRuns = Number.parseInt(button.dataset.runs || '0', 10);
      await applyMatchUpdate(
        {
          runs: baseRuns + addedRuns,
          legal_balls: baseBalls + 1,
        },
        { undoLabel: `${addedRuns} run${addedRuns === 1 ? '' : 's'}` }
      );
      return;
    }

    if (action === 'wide') {
      await applyMatchUpdate({ runs: baseRuns + 1 }, { undoLabel: 'Wide' });
      return;
    }

    if (action === 'noball') {
      await applyMatchUpdate({ runs: baseRuns + 1 }, { undoLabel: 'No ball' });
      return;
    }

    if (action === 'extra') {
      await applyMatchUpdate({ runs: baseRuns + 1 }, { undoLabel: 'Extra run' });
      return;
    }

    if (action === 'wicket') {
      await applyMatchUpdate(
        {
          wickets: baseWickets + 1,
          legal_balls: baseBalls + 1,
        },
        { undoLabel: 'Wicket' }
      );
    }
  }

  async function handleUndo() {
    if (!assertAuthorizedScorer()) return;
    if (!currentMatch || isMutating) return;

    const matchId = currentMatch.id;
    const stack = readUndoStack(matchId);
    if (stack.length === 0) return;

    const previous = stack[stack.length - 1];

    showScorerError('');
    setStatus('Undoing…');
    setControlsBusy(true);

    try {
      const { data, error } = await supabaseClient
        .from('matches')
        .update({
          runs: previous.runs,
          wickets: previous.wickets,
          legal_balls: previous.legal_balls,
          batting_team: previous.batting_team,
          target: previous.target,
        })
        .eq('id', matchId)
        .select(MATCH_COLUMNS)
        .single();

      if (error) {
        showScorerError(error.message || 'Unable to undo last action.');
        setStatus('');
        return;
      }

      stack.pop();
      writeUndoStack(matchId, stack);
      renderMatch(data);
      setStatus(previous.label ? `Undid: ${previous.label}` : 'Undid last action');
    } catch (err) {
      showScorerError((err && err.message) || 'Unable to undo last action.');
      setStatus('');
    } finally {
      setControlsBusy(false);
    }
  }

  async function handleSetupSave(event) {
    event.preventDefault();
    if (!assertAuthorizedScorer() || !scorerRefs) return;
    if (!currentMatch || isMutating) return;

    const battingTeam = scorerRefs.setupBattingTeamInput.value.trim();
    if (!battingTeam) {
      showScorerError('Batting team cannot be blank.');
      scorerRefs.setupBattingTeamInput.focus();
      return;
    }

    const parsedTarget = parseOptionalTarget(scorerRefs.setupTargetInput.value);
    if (!parsedTarget.ok) {
      showScorerError(parsedTarget.error);
      scorerRefs.setupTargetInput.focus();
      return;
    }

    await applyMatchUpdate(
      {
        batting_team: battingTeam,
        target: parsedTarget.value,
      },
      { undoLabel: 'Team / Target' }
    );
  }

  async function handleCreateMatch(event) {
    event.preventDefault();
    if (!assertAuthorizedScorer() || !scorerRefs) return;
    if (isMutating) return;

    const battingTeam = scorerRefs.newBattingTeamInput.value.trim();
    if (!battingTeam) {
      showScorerError('Enter a batting team for the new match.');
      scorerRefs.newBattingTeamInput.focus();
      return;
    }

    const parsedTarget = parseOptionalTarget(scorerRefs.newTargetInput.value);
    if (!parsedTarget.ok) {
      showScorerError(parsedTarget.error);
      scorerRefs.newTargetInput.focus();
      return;
    }

    const rawTitle = scorerRefs.newMatchTitleInput.value.trim();
    const title = rawTitle || `${battingTeam} Match`;

    showScorerError('');
    setStatus('Creating match…');
    setControlsBusy(true);

    try {
      const { data, error } = await supabaseClient
        .from('matches')
        .insert({
          title,
          batting_team: battingTeam,
          runs: 0,
          wickets: 0,
          legal_balls: 0,
          target: parsedTarget.value,
        })
        .select(MATCH_COLUMNS)
        .single();

      if (error) {
        showScorerError(error.message || 'Unable to create match.');
        setStatus('');
        return;
      }

      scorerRefs.createMatchForm.reset();
      delete scorerRefs.newBattingTeamInput.dataset.fromPreset;
      scorerRefs.createMatchDetails.open = false;
      renderMatch(data);
      setStatus(`Created Match #${data.id}`);
    } catch (err) {
      showScorerError((err && err.message) || 'Unable to create match.');
      setStatus('');
    } finally {
      setControlsBusy(false);
    }
  }

  function openSecondInningsModal() {
    if (!assertAuthorizedScorer() || !scorerRefs) return;
    if (!currentMatch || isMutating) return;

    const firstInningsRuns = Math.max(0, Number(currentMatch.runs) || 0);
    const nextTarget = firstInningsRuns + 1;
    const currentTeam = (currentMatch.batting_team || '').trim();

    withAppMutation(() => {
      scorerRefs.secondInningsSummaryEl.textContent =
        `Current score is ${firstInningsRuns}/${Math.max(0, Number(currentMatch.wickets) || 0)}` +
        (currentTeam ? ` (${currentTeam})` : '') +
        `. Target will be set to ${nextTarget}, and runs, wickets, and legal balls will reset to 0.`;

      scorerRefs.secondInningsErrorEl.textContent = '';
      scorerRefs.secondInningsErrorEl.hidden = true;
      scorerRefs.secondInningsTeamInput.value = '';
      scorerRefs.secondInningsModal.hidden = false;
      scorerRefs.secondInningsTeamInput.focus();
    });
  }

  async function handleConfirmSecondInnings(event) {
    event.preventDefault();
    if (!assertAuthorizedScorer() || !scorerRefs) return;
    if (!currentMatch || isMutating) return;

    const nextTeam = scorerRefs.secondInningsTeamInput.value.trim();
    const currentTeam = (currentMatch.batting_team || '').trim();

    if (!nextTeam) {
      withAppMutation(() => {
        scorerRefs.secondInningsErrorEl.textContent = 'Enter the 2nd innings batting team.';
        scorerRefs.secondInningsErrorEl.hidden = false;
      });
      scorerRefs.secondInningsTeamInput.focus();
      return;
    }

    if (currentTeam && nextTeam.toLowerCase() === currentTeam.toLowerCase()) {
      withAppMutation(() => {
        scorerRefs.secondInningsErrorEl.textContent =
          'Please enter a different batting team for the 2nd innings.';
        scorerRefs.secondInningsErrorEl.hidden = false;
      });
      scorerRefs.secondInningsTeamInput.focus();
      return;
    }

    const nextTarget = Math.max(0, Number(currentMatch.runs) || 0) + 1;
    const ok = await applyMatchUpdate(
      {
        target: nextTarget,
        runs: 0,
        wickets: 0,
        legal_balls: 0,
        batting_team: nextTeam,
      },
      { undoLabel: 'Start 2nd Innings' }
    );

    if (ok) {
      closeSecondInningsModal();
      setStatus(`2nd innings started · Target ${nextTarget}`);
    }
  }

  async function evaluateSession(session, { silent = false, force = false } = {}) {
    if (isLockedDown) return;

    if (
      !force &&
      session &&
      session.access_token &&
      lastVerifiedToken === session.access_token &&
      (currentView === 'scorer' || currentView === 'nonMember' || currentView === 'unauthorized')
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
      loadingTextEl.textContent = 'Checking access…';
      showView('loading');
    }

    try {
      const { data: role, error } = await supabaseClient.rpc('my_role');

      if (checkId !== activeCheckId || isLockedDown) return;

      if (error) {
        lastVerifiedToken = null;
        rpcErrorMessageEl.textContent =
          error.message || 'Unable to verify access right now.';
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

      if (roleText !== 'scorer' && roleText !== 'admin') {
        lastVerifiedToken = session.access_token || null;
        showView('unauthorized');
        return;
      }

      lastVerifiedToken = session.access_token || null;
      const wasSameScorerRole =
        currentView === 'scorer' && currentRole === roleText && Boolean(scorerRefs);

      currentRole = roleText;

      if (!wasSameScorerRole) {
        lastMountFromSkeleton = currentView === 'loading';
        showView('scorer');
        currentRole = roleText;
        mountScorerView(roleText, session.user?.email || '');
        if (window.ViewerTracker) {
          stopViewerTracker = window.ViewerTracker.start(
            supabaseClient,
            'scorer',
            () => !isLockedDown && currentView === 'scorer'
          );
        }
        ensureRealtimeSubscribed();
        await fetchLatestMatch();
      }
    } catch (err) {
      if (checkId !== activeCheckId || isLockedDown) return;
      lastVerifiedToken = null;
      rpcErrorMessageEl.textContent =
        (err && err.message) || 'Unable to verify access right now.';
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

  document.addEventListener('keydown', (event) => {
    if (
      event.key === 'Escape' &&
      scorerRefs &&
      !scorerRefs.secondInningsModal.hidden &&
      !isMutating
    ) {
      closeSecondInningsModal();
    }
  });

  signInBtn.addEventListener('click', handleSignIn);
  nonMemberSignOutBtn.addEventListener('click', () =>
    handleSignOut(nonMemberSignOutBtn)
  );
  unauthSignOutBtn.addEventListener('click', () => handleSignOut(unauthSignOutBtn));
  errorSignOutBtn.addEventListener('click', () => handleSignOut(errorSignOutBtn));
  retryRoleBtn.addEventListener('click', () =>
    evaluateSession(activeSession, { force: true })
  );

  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      currentView === 'scorer' &&
      !isMutating &&
      !isLockedDown
    ) {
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
    const isSilentRefresh = event === 'TOKEN_REFRESHED' && currentView === 'scorer';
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
