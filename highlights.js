(() => {
  'use strict';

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
  const highlightsTpl = document.getElementById('highlights-tpl');
  const addClipTpl = document.getElementById('add-clip-tpl');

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
  let isSavingClip = false;
  let isLockedDown = false;
  let isAppUpdating = false;
  let tamperObserver = null;
  let stopViewerTracker = null;

  let highlightsRefs = null;
  let addClipRefs = null;
  let latestMatches = [];
  let lastMountFromSkeleton = false;

  function withAppMutation(fn) {
    isAppUpdating = true;
    try {
      return fn();
    } finally {
      if (tamperObserver) tamperObserver.takeRecords();
      isAppUpdating = false;
    }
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

  function showClipError(message) {
    if (!addClipRefs) return;
    withAppMutation(() => {
      if (!message) {
        addClipRefs.clipErrorEl.textContent = '';
        addClipRefs.clipErrorEl.hidden = true;
      } else {
        addClipRefs.clipErrorEl.textContent = message;
        addClipRefs.clipErrorEl.hidden = false;
      }
    });
  }

  function setClipStatus(message) {
    if (!addClipRefs) return;
    withAppMutation(() => {
      if (!message) {
        addClipRefs.clipStatusEl.textContent = '';
        addClipRefs.clipStatusEl.hidden = true;
      } else {
        addClipRefs.clipStatusEl.textContent = message;
        addClipRefs.clipStatusEl.hidden = false;
      }
    });
  }

  function showHighlightsError(message) {
    if (!highlightsRefs) return;
    withAppMutation(() => {
      if (!message) {
        highlightsRefs.highlightsErrorEl.textContent = '';
        highlightsRefs.highlightsErrorEl.hidden = true;
      } else {
        highlightsRefs.highlightsErrorEl.textContent = message;
        highlightsRefs.highlightsErrorEl.hidden = false;
      }
    });
  }

  function unmountAddClipCard() {
    if (!addClipRefs) return;
    withAppMutation(() => {
      addClipRefs.card.remove();
    });
    addClipRefs = null;
  }

  function mountAddClipCard() {
    if (currentRole !== 'admin' || !highlightsRefs || addClipRefs) return;

    const fragment = addClipTpl.content.cloneNode(true);
    const card = fragment.getElementById('add-clip-card');
    const form = fragment.getElementById('add-clip-form');
    const clipErrorEl = fragment.getElementById('clip-error');
    const clipStatusEl = fragment.getElementById('clip-status');
    const clipMatchSelect = fragment.getElementById('clip-match-select');
    const clipTitleInput = fragment.getElementById('clip-title-input');
    const clipUrlInput = fragment.getElementById('clip-url-input');
    const addClipBtn = fragment.getElementById('add-clip-btn');

    form.addEventListener('submit', handleAddClip);

    withAppMutation(() => {
      highlightsRefs.container.prepend(fragment);
    });

    addClipRefs = {
      card,
      form,
      clipErrorEl,
      clipStatusEl,
      clipMatchSelect,
      clipTitleInput,
      clipUrlInput,
      addClipBtn,
    };
  }

  function unmountHighlightsView() {
    if (stopViewerTracker) {
      stopViewerTracker();
      stopViewerTracker = null;
    }

    if (window.IntroEffects && typeof window.IntroEffects.releaseCurtain === 'function') {
      window.IntroEffects.releaseCurtain();
    }
    unmountAddClipCard();
    if (!highlightsRefs) return;
    withAppMutation(() => {
      highlightsRefs.view.remove();
    });
    highlightsRefs = null;
  }

  function mountHighlightsView(roleText, emailText) {
    unmountHighlightsView();

    const fragment = highlightsTpl.content.cloneNode(true);
    const view = fragment.getElementById('highlights-view');
    const highlightsRoleEl = fragment.getElementById('highlights-role');
    const highlightsEmailEl = fragment.getElementById('highlights-email');
    const navMenuToggle = fragment.getElementById('nav-menu-toggle');
    const navMenu = fragment.getElementById('nav-menu');
    const scorerLinkEl = fragment.getElementById('scorer-link');
    const adminLinkEl = fragment.getElementById('admin-link');
    const historyLinkEl = fragment.getElementById('history-link');
    const signOutBtn = fragment.getElementById('sign-out-btn');
    const container = fragment.getElementById('highlights-container');
    const highlightsErrorEl = fragment.getElementById('highlights-error');
    const noHighlightsCard = fragment.getElementById('no-highlights-card');
    const highlightsGroupsEl = fragment.getElementById('highlights-groups');

    highlightsRoleEl.textContent = roleText;
    highlightsEmailEl.textContent = emailText;

    const canScore = roleText === 'scorer' || roleText === 'admin';
    if (canScore) {
      scorerLinkEl.hidden = false;
    } else {
      scorerLinkEl.remove();
    }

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

    highlightsRefs = {
      view,
      scorerLinkEl: canScore ? scorerLinkEl : null,
      adminLinkEl: isAdmin ? adminLinkEl : null,
      historyLinkEl: isAdmin && historyLinkEl ? historyLinkEl : null,
      container,
      highlightsErrorEl,
      noHighlightsCard,
      highlightsGroupsEl,
    };

    if (roleText === 'admin') {
      mountAddClipCard();
    }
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

      if (name !== 'highlights') {
        currentRole = null;
        unmountHighlightsView();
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

    if (stopViewerTracker) {
      stopViewerTracker();
      stopViewerTracker = null;
    }

    if (window.IntroEffects && typeof window.IntroEffects.releaseCurtain === 'function') {
      window.IntroEffects.releaseCurtain();
    }

    if (tamperObserver) {
      tamperObserver.disconnect();
      tamperObserver = null;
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

          if (highlightsRefs && m.target === highlightsRefs.view) {
            if (currentView !== 'highlights' || m.target.hidden || m.target.hasAttribute('style')) {
              triggerLocalLockdown();
              return;
            }
          }

          if (highlightsRefs && highlightsRefs.scorerLinkEl && m.target === highlightsRefs.scorerLinkEl) {
            if (currentRole !== 'scorer' && currentRole !== 'admin') {
              triggerLocalLockdown();
              return;
            }
          }

          if (highlightsRefs && highlightsRefs.adminLinkEl && m.target === highlightsRefs.adminLinkEl) {
            if (currentRole !== 'admin') {
              triggerLocalLockdown();
              return;
            }
          }

          if (highlightsRefs && highlightsRefs.historyLinkEl && m.target === highlightsRefs.historyLinkEl) {
            if (currentRole !== 'admin') {
              triggerLocalLockdown();
              return;
            }
          }

          if (addClipRefs && m.target === addClipRefs.card) {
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
              highlightsTpl,
              addClipTpl,
            ]);
            if (highlightsRefs && currentView === 'highlights') {
              allowedNodes.add(highlightsRefs.view);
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
                (highlightsRefs && node === highlightsRefs.view && currentView === 'highlights')
              ) {
                triggerLocalLockdown();
                return;
              }
            }
          }

          if (m.target === highlightsRefs?.container) {
            for (const node of m.addedNodes) {
              if (node.nodeType === 1 && node.id === 'add-clip-card' && currentRole !== 'admin') {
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
    return window.location.origin + window.location.pathname;
  }

  function populateMatchSelect(matches) {
    if (!addClipRefs) return;
    const select = addClipRefs.clipMatchSelect;
    const previousValue = select.value;

    withAppMutation(() => {
      select.replaceChildren();

      matches.forEach((match) => {
        const option = document.createElement('option');
        option.value = String(match.id);
        const title = (match.title || '').trim() || `Match #${match.id}`;
        option.textContent = `${title} (#${match.id})`;
        select.appendChild(option);
      });

      const unassigned = document.createElement('option');
      unassigned.value = '';
      unassigned.textContent = 'General (no specific match)';
      select.appendChild(unassigned);

      if (
        previousValue &&
        Array.from(select.options).some((opt) => opt.value === previousValue)
      ) {
        select.value = previousValue;
      } else if (matches.length > 0) {
        select.value = String(matches[0].id);
      } else {
        select.value = '';
      }
    });
  }

  function buildClipCard(clip) {
    const item = document.createElement('div');
    item.className = 'clip-item';

    const header = document.createElement('div');
    header.className = 'clip-header';

    const titleEl = document.createElement('h3');
    titleEl.className = 'clip-title';
    titleEl.textContent = (clip.title || '').trim() || 'Highlight clip';
    header.appendChild(titleEl);

    let editForm = null;

    if (currentRole === 'admin') {
      const actions = document.createElement('div');
      actions.className = 'clip-actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-compact';
      editBtn.textContent = 'Edit';

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn btn-secondary btn-compact';
      deleteBtn.textContent = 'Remove';
      let confirmArmed = false;

      editBtn.addEventListener('click', () => {
        if (currentRole !== 'admin') {
          triggerLocalLockdown();
          return;
        }
        if (editForm) {
          withAppMutation(() => {
            editForm.hidden = !editForm.hidden;
          });
        }
      });

      deleteBtn.addEventListener('click', async () => {
        if (currentRole !== 'admin') {
          triggerLocalLockdown();
          return;
        }

        if (!confirmArmed) {
          confirmArmed = true;
          deleteBtn.textContent = 'Confirm?';
          window.setTimeout(() => {
            if (deleteBtn.isConnected) {
              confirmArmed = false;
              deleteBtn.textContent = 'Remove';
            }
          }, 3000);
          return;
        }

        deleteBtn.disabled = true;
        deleteBtn.textContent = 'Removing…';
        showHighlightsError('');

        try {
          const { error } = await supabaseClient
            .from('highlights')
            .delete()
            .eq('id', clip.id);

          if (error) {
            showHighlightsError(error.message || 'Unable to remove clip.');
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Remove';
            confirmArmed = false;
            return;
          }

          await loadHighlightsData();
        } catch (err) {
          showHighlightsError((err && err.message) || 'Unable to remove clip.');
          deleteBtn.disabled = false;
          deleteBtn.textContent = 'Remove';
          confirmArmed = false;
        }
      });

      actions.append(editBtn, deleteBtn);
      header.appendChild(actions);

      // Inline edit form (admin only)
      editForm = document.createElement('form');
      editForm.className = 'setup-form clip-edit-form';
      editForm.noValidate = true;
      editForm.hidden = true;

      const editErr = document.createElement('p');
      editErr.className = 'error-banner';
      editErr.hidden = true;

      const matchField = document.createElement('label');
      matchField.className = 'field';
      const matchLbl = document.createElement('span');
      matchLbl.className = 'field-label';
      matchLbl.textContent = 'Match';
      const matchSel = document.createElement('select');
      matchSel.className = 'input';

      latestMatches.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = String(m.id);
        opt.textContent = ((m.title || '').trim() || `Match #${m.id}`) + ` (#${m.id})`;
        matchSel.appendChild(opt);
      });
      const noneOpt = document.createElement('option');
      noneOpt.value = '';
      noneOpt.textContent = 'General (no specific match)';
      matchSel.appendChild(noneOpt);
      matchSel.value =
        clip.match_id !== null && clip.match_id !== undefined ? String(clip.match_id) : '';
      matchField.append(matchLbl, matchSel);

      const titleField = document.createElement('label');
      titleField.className = 'field';
      const titleLbl = document.createElement('span');
      titleLbl.className = 'field-label';
      titleLbl.textContent = 'Clip title';
      const titleInput = document.createElement('input');
      titleInput.className = 'input';
      titleInput.type = 'text';
      titleInput.maxLength = 120;
      titleInput.value = (clip.title || '').trim();
      titleField.append(titleLbl, titleInput);

      const urlField = document.createElement('label');
      urlField.className = 'field';
      const urlLbl = document.createElement('span');
      urlLbl.className = 'field-label';
      urlLbl.textContent = 'YouTube link or video ID';
      const urlInput = document.createElement('input');
      urlInput.className = 'input';
      urlInput.type = 'text';
      urlInput.maxLength = 200;
      urlInput.value = clip.video_id ? String(clip.video_id).trim() : '';
      urlField.append(urlLbl, urlInput);

      const btnRow = document.createElement('div');
      btnRow.className = 'action-row';
      const saveEditBtn = document.createElement('button');
      saveEditBtn.type = 'submit';
      saveEditBtn.className = 'btn btn-primary btn-compact';
      saveEditBtn.textContent = 'Save';
      const cancelEditBtn = document.createElement('button');
      cancelEditBtn.type = 'button';
      cancelEditBtn.className = 'btn btn-secondary btn-compact';
      cancelEditBtn.textContent = 'Cancel';
      btnRow.append(saveEditBtn, cancelEditBtn);

      cancelEditBtn.addEventListener('click', () => {
        withAppMutation(() => {
          editErr.textContent = '';
          editErr.hidden = true;
          editForm.hidden = true;
        });
      });

      editForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (currentRole !== 'admin') {
          triggerLocalLockdown();
          return;
        }

        const nextTitle = titleInput.value.trim();
        if (!nextTitle) {
          editErr.textContent = 'Enter a clip title.';
          editErr.hidden = false;
          titleInput.focus();
          return;
        }

        const nextVideoId = extractYouTubeVideoId(urlInput.value);
        if (!nextVideoId) {
          editErr.textContent = 'Enter a valid YouTube link or 11-character video ID.';
          editErr.hidden = false;
          urlInput.focus();
          return;
        }

        const rawMatch = matchSel.value.trim();
        const nextMatchId = rawMatch ? Number.parseInt(rawMatch, 10) : null;

        editErr.textContent = '';
        editErr.hidden = true;
        saveEditBtn.disabled = true;
        saveEditBtn.textContent = 'Saving…';

        try {
          const { error } = await supabaseClient
            .from('highlights')
            .update({
              match_id: Number.isFinite(nextMatchId) ? nextMatchId : null,
              title: nextTitle,
              video_id: nextVideoId,
            })
            .eq('id', clip.id);

          if (error) {
            editErr.textContent = error.message || 'Unable to update clip.';
            editErr.hidden = false;
            saveEditBtn.disabled = false;
            saveEditBtn.textContent = 'Save';
            return;
          }

          await loadHighlightsData();
        } catch (err) {
          editErr.textContent = (err && err.message) || 'Unable to update clip.';
          editErr.hidden = false;
          saveEditBtn.disabled = false;
          saveEditBtn.textContent = 'Save';
        }
      });

      editForm.append(editErr, matchField, titleField, urlField, btnRow);
    }

    item.appendChild(header);

    const videoId = clip.video_id ? String(clip.video_id).trim() : '';
    if (YOUTUBE_ID_RE.test(videoId)) {
      const frameWrap = document.createElement('div');
      frameWrap.className = 'video-frame-wrap';

      const iframe = document.createElement('iframe');
      iframe.src = `https://www.youtube-nocookie.com/embed/${videoId}?rel=0`;
      iframe.title = titleEl.textContent;
      iframe.loading = 'lazy';
      iframe.allow =
        'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      iframe.referrerPolicy = 'strict-origin-when-cross-origin';
      iframe.allowFullscreen = true;

      frameWrap.appendChild(iframe);
      item.appendChild(frameWrap);
    } else {
      const invalidMsg = document.createElement('p');
      invalidMsg.className = 'muted';
      invalidMsg.textContent = 'Invalid YouTube video ID.';
      item.appendChild(invalidMsg);
    }

    if (editForm) {
      item.appendChild(editForm);
    }

    return item;
  }

  function renderGroupedHighlights(matches, clips) {
    if (!highlightsRefs) return;

    withAppMutation(() => {
      highlightsRefs.highlightsGroupsEl.replaceChildren();

      if (!clips || clips.length === 0) {
        highlightsRefs.noHighlightsCard.hidden = false;
        return;
      }

      highlightsRefs.noHighlightsCard.hidden = true;

      const groups = new Map();
      const otherClips = [];

      matches.forEach((m) => {
        groups.set(Number(m.id), { match: m, clips: [] });
      });

      clips.forEach((clip) => {
        const mid =
          clip.match_id !== null && clip.match_id !== undefined
            ? Number(clip.match_id)
            : null;
        if (mid !== null && groups.has(mid)) {
          groups.get(mid).clips.push(clip);
        } else {
          otherClips.push(clip);
        }
      });

      groups.forEach((group) => {
        if (group.clips.length === 0) return;

        const card = document.createElement('article');
        card.className = 'card';

        const header = document.createElement('div');
        header.className = 'card-header';

        const heading = document.createElement('h2');
        const matchTitle = (group.match.title || '').trim();
        heading.textContent = matchTitle || `Match #${group.match.id}`;
        header.appendChild(heading);

        const countPill = document.createElement('span');
        countPill.className = 'pill';
        countPill.textContent = `${group.clips.length} clip${group.clips.length === 1 ? '' : 's'}`;
        header.appendChild(countPill);

        card.appendChild(header);

        const list = document.createElement('div');
        list.className = 'clips-list';
        group.clips.forEach((clip) => list.appendChild(buildClipCard(clip)));
        card.appendChild(list);

        highlightsRefs.highlightsGroupsEl.appendChild(card);
      });

      if (otherClips.length > 0) {
        const card = document.createElement('article');
        card.className = 'card';

        const header = document.createElement('div');
        header.className = 'card-header';

        const heading = document.createElement('h2');
        heading.textContent = 'General Clips';
        header.appendChild(heading);

        const countPill = document.createElement('span');
        countPill.className = 'pill';
        countPill.textContent = `${otherClips.length} clip${otherClips.length === 1 ? '' : 's'}`;
        header.appendChild(countPill);

        card.appendChild(header);

        const list = document.createElement('div');
        list.className = 'clips-list';
        otherClips.forEach((clip) => list.appendChild(buildClipCard(clip)));
        card.appendChild(list);

        highlightsRefs.highlightsGroupsEl.appendChild(card);
      }
    });

    if (clips && clips.length > 0 && window.IntroEffects) {
      window.IntroEffects.pulseElement(highlightsRefs.highlightsGroupsEl, 'is-list-refreshing', 900);
    }
  }

  async function loadHighlightsData() {
    if (!highlightsRefs || isLockedDown) return;
    showHighlightsError('');

    if (
      highlightsRefs.highlightsGroupsEl &&
      highlightsRefs.highlightsGroupsEl.children.length === 0 &&
      window.IntroEffects
    ) {
      withAppMutation(() => {
        highlightsRefs.noHighlightsCard.hidden = true;
        highlightsRefs.highlightsGroupsEl.replaceChildren(
          window.IntroEffects.buildInlineSkeleton(2)
        );
      });
    }

    try {
      const [matchesRes, clipsRes] = await Promise.all([
        supabaseClient
          .from('matches')
          .select('id, title')
          .order('id', { ascending: false }),
        supabaseClient
          .from('highlights')
          .select('id, match_id, title, video_id')
          .order('id', { ascending: false }),
      ]);

      if (currentView !== 'highlights' || isLockedDown) return;

      if (matchesRes.error) {
        withAppMutation(() => {
          highlightsRefs.highlightsGroupsEl.replaceChildren();
        });
        showHighlightsError(matchesRes.error.message || 'Unable to load matches.');
        return;
      }

      if (clipsRes.error) {
        withAppMutation(() => {
          highlightsRefs.highlightsGroupsEl.replaceChildren();
        });
        showHighlightsError(clipsRes.error.message || 'Unable to load highlights.');
        return;
      }

      const matches = matchesRes.data || [];
      const clips = clipsRes.data || [];
      latestMatches = matches;

      if (currentRole === 'admin') {
        populateMatchSelect(matches);
      }

      renderGroupedHighlights(matches, clips);
    } catch (err) {
      if (currentView !== 'highlights' || isLockedDown) return;
      withAppMutation(() => {
        highlightsRefs.highlightsGroupsEl.replaceChildren();
      });
      showHighlightsError((err && err.message) || 'Unable to load highlights.');
    }
  }

  async function handleAddClip(event) {
    event.preventDefault();
    if (currentRole !== 'admin') {
      triggerLocalLockdown();
      return;
    }
    if (isSavingClip || !addClipRefs || isLockedDown) return;

    const title = addClipRefs.clipTitleInput.value.trim();
    if (!title) {
      showClipError('Enter a title for the highlight clip.');
      addClipRefs.clipTitleInput.focus();
      return;
    }

    const videoId = extractYouTubeVideoId(addClipRefs.clipUrlInput.value);
    if (!videoId) {
      showClipError(
        'Invalid YouTube URL or video ID. Use a youtube.com, youtu.be, or 11-character ID.'
      );
      addClipRefs.clipUrlInput.focus();
      return;
    }

    const rawMatchId = addClipRefs.clipMatchSelect.value.trim();
    const matchId = rawMatchId ? Number.parseInt(rawMatchId, 10) : null;

    showClipError('');
    setClipStatus('Saving clip…');
    isSavingClip = true;
    addClipRefs.addClipBtn.disabled = true;

    try {
      const { error } = await supabaseClient.from('highlights').insert({
        match_id: Number.isFinite(matchId) ? matchId : null,
        title,
        video_id: videoId,
      });

      if (error) {
        showClipError(error.message || 'Unable to save highlight clip.');
        setClipStatus('');
        return;
      }

      addClipRefs.clipTitleInput.value = '';
      addClipRefs.clipUrlInput.value = '';
      setClipStatus('Clip added.');
      await loadHighlightsData();
    } catch (err) {
      showClipError((err && err.message) || 'Unable to save highlight clip.');
      setClipStatus('');
    } finally {
      isSavingClip = false;
      if (addClipRefs) addClipRefs.addClipBtn.disabled = false;
    }
  }

  async function evaluateSession(session, { silent = false, force = false } = {}) {
    if (isLockedDown) return;

    if (
      !force &&
      session &&
      session.access_token &&
      lastVerifiedToken === session.access_token &&
      (currentView === 'highlights' || currentView === 'nonMember')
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
      const wasSameHighlightsRole =
        currentView === 'highlights' && currentRole === roleText && Boolean(highlightsRefs);

      currentRole = roleText;

      if (!wasSameHighlightsRole) {
        lastMountFromSkeleton = currentView === 'loading';
        showView('highlights');
        currentRole = roleText;
        mountHighlightsView(roleText, session.user?.email || '');
        if (window.ViewerTracker) {
          stopViewerTracker = window.ViewerTracker.start(
            supabaseClient,
            'highlights',
            () => !isLockedDown && currentView === 'highlights'
          );
        }
        await loadHighlightsData();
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

  window.addEventListener('pageshow', () => {
    if (currentView === 'auth' && !isLockedDown) {
      signInBtn.disabled = false;
    }
  });

  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (isLockedDown) return;
    initialAuthHandled = true;
    const isSilentRefresh =
      event === 'TOKEN_REFRESHED' && currentView === 'highlights';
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
