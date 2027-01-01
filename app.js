(() => {
  'use strict';

  const PAGE_MODE = (document.body && document.body.dataset.page) || 'home';
  const MATCH_COLUMNS =
    'id, title, stream_video_id, batting_team, runs, wickets, legal_balls, target';
  const SITE_SETTINGS_COLUMNS =
    'id, event_kicker, event_title, event_subtitle, event_date, event_time, prize_pool, entry_fee_text, venue_name, venue_address, map_url, registration_url, footer_note, organizers, team_logos, social_links, contact_items';
  const DEFAULT_SITE_SETTINGS = Object.freeze({
    id: 1,
    event_kicker: 'Organised by ISHRAE AIKTC · Powered by ISHRAE Mumbai Chapter',
    event_title: 'ISHRAE Premier League 2K26-27',
    event_subtitle:
      'Underarm Cricket · Chillers & Sixers Edition — live stream, real-time scoreboard, and match highlights.',
    event_date: 'Tue, 26 Jan 2027',
    event_time: '8:30 AM – 7:00 PM',
    prize_pool: '₹20,000',
    entry_fee_text: '₹200 / ₹500',
    venue_name: 'Vasantdada Patil College of Engineering',
    venue_address: '',
    map_url:
      'https://www.google.com/maps/search/?api=1&query=Vasantdada+Patil+College+of+Engineering',
    registration_url: 'https://q.me-qr.com/450gqlci',
    footer_note: 'Chillers & Sixers Edition 2K26-27 · ISHRAE AIKTC × ISHRAE Mumbai Chapter.',
    organizers: [],
    team_logos: [],
    social_links: [],
    contact_items: [
      { label: 'Hanzala Qureshi', value: '91373 69246' },
      { label: 'Huzefa Shaikh', value: '81084 84008' },
    ],
  });

  function mergeSiteSettings(settings) {
    const raw = settings && typeof settings === 'object' ? settings : {};
    const merged = { ...DEFAULT_SITE_SETTINGS, ...raw };
    if (!String(merged.registration_url || '').trim()) {
      merged.registration_url = DEFAULT_SITE_SETTINGS.registration_url;
    }
    if (!Array.isArray(merged.contact_items) || merged.contact_items.length === 0) {
      merged.contact_items = DEFAULT_SITE_SETTINGS.contact_items;
    }
    return merged;
  }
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
  const unauthorizedView = document.getElementById('unauthorized-view');
  const errorView = document.getElementById('error-view');
  const memberTpl = document.getElementById('member-tpl');
  const adminHubTpl = document.getElementById('admin-hub-tpl');
  const adminSiteTpl = document.getElementById('admin-site-tpl');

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
  let latestMatch = null;
  let latestSiteSettings = null;
  let latestAuditLogs = [];
  let activeAuditFilter = 'all';
  let matchChannel = null;
  let isSavingAdmin = false;
  let isSavingSite = false;
  let isRunningSecurityChecks = false;
  let lastLiveScoreSig = null;
  let lastMountFromSkeleton = false;
  let hasLoadedHistoryOnce = false;
  let isLockedDown = false;
  let isAppUpdating = false;

  let memberRefs = null;
  let adminHubRefs = null;
  let adminSiteRefs = null;
  let tamperObserver = null;
  let stopViewerTracker = null;
  let historyRefreshTimer = null;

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

    if (parsed.origin === window.location.origin) {
      return {
        ok: false,
        error: 'External stream URL cannot point to this website itself.',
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
      if (
        parsed.protocol === 'https:' &&
        parsed.hostname &&
        parsed.origin !== window.location.origin
      ) {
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

  function normalizeSafeHttpsUrl(raw, label) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return { ok: true, value: null };

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch (_err) {
      return { ok: false, error: `${label} must be a valid https:// URL.` };
    }

    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      return { ok: false, error: `${label} must start with https://.` };
    }

    const href = parsed.href;
    if (href.length > 500 || /[\s<>"{}|\\^`]/.test(href)) {
      return { ok: false, error: `${label} is too long or contains invalid characters.` };
    }

    return { ok: true, value: href };
  }

  function buildContactHref(rawValue) {
    const trimmed = String(rawValue || '').trim();
    if (!trimmed) return null;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return `mailto:${trimmed}`;
    }
    if (/^[+]?[\d\s()-]{7,20}$/.test(trimmed)) {
      return `tel:${trimmed.replace(/[\s()-]/g, '')}`;
    }
    if (/^https:\/\//i.test(trimmed)) {
      const check = normalizeSafeHttpsUrl(trimmed, 'Contact URL');
      return check.ok ? check.value : null;
    }
    return null;
  }

  function initialsForName(name) {
    const parts = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length === 0) return 'PL';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }

  function setLabelValueLine(el, pairs) {
    const nodes = [];
    pairs.forEach(([label, value, boldLabel = true], idx) => {
      if (idx > 0) nodes.push(document.createTextNode(' · '));
      if (label) {
        if (boldLabel) {
          const strong = document.createElement('strong');
          strong.textContent = label;
          nodes.push(strong);
        } else {
          nodes.push(document.createTextNode(label));
        }
        nodes.push(document.createTextNode(' '));
      }
      nodes.push(document.createTextNode(value));
    });
    el.replaceChildren(...nodes);
  }

  function appendAdminListRow(container, fields, values = {}) {
    const row = document.createElement('div');
    row.className =
      fields.length === 2 ? 'admin-item-row admin-item-row--two' : 'admin-item-row';

    fields.forEach(({ key, label, placeholder, type = 'text', maxLength = 140 }) => {
      const fieldWrap = document.createElement('label');
      fieldWrap.className = 'field';
      const span = document.createElement('span');
      span.className = 'field-label';
      span.textContent = label;
      const input = document.createElement('input');
      input.className = 'input';
      input.type = type;
      input.maxLength = maxLength;
      input.autocomplete = 'off';
      input.placeholder = placeholder || '';
      input.dataset.fieldKey = key;
      input.value = typeof values[key] === 'string' ? values[key] : '';
      fieldWrap.append(span, input);
      row.appendChild(fieldWrap);
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-danger-outline btn-compact';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => {
      withAppMutation(() => row.remove());
    });
    row.appendChild(removeBtn);

    withAppMutation(() => {
      container.appendChild(row);
    });
  }

  function readAdminListRows(container) {
    if (!container) return [];
    const rows = Array.from(container.querySelectorAll('.admin-item-row'));
    return rows
      .map((row) => {
        const entry = {};
        let hasText = false;
        row.querySelectorAll('[data-field-key]').forEach((input) => {
          const val = String(input.value || '').trim();
          entry[input.dataset.fieldKey] = val;
          if (val) hasText = true;
        });
        return hasText ? entry : null;
      })
      .filter(Boolean);
  }

  function unmountAdminHub() {
    if (adminHubRefs) {
      withAppMutation(() => {
        adminHubRefs.card.remove();
      });
      adminHubRefs = null;
    }
    if (adminSiteRefs) {
      withAppMutation(() => {
        adminSiteRefs.card.remove();
      });
      adminSiteRefs = null;
    }
  }

  function mountAdminHub() {
    if (currentRole !== 'admin' || !memberRefs || adminHubRefs) return;

    const fragment = adminHubTpl.content.cloneNode(true);
    const card = fragment.getElementById('admin-hub-card');
    const form = fragment.getElementById('admin-hub-form');
    const errorEl = fragment.getElementById('admin-hub-error');
    const statusEl = fragment.getElementById('admin-hub-status');
    const slotPresetSelect = fragment.getElementById('admin-slot-preset');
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
    const deleteMatchBtn = fragment.getElementById('admin-delete-match-btn');

    const updateOversPreview = () => {
      const val = Number.parseInt(legalBallsInput.value || '0', 10);
      oversPreviewEl.textContent = `(${formatOvers(Number.isFinite(val) ? val : 0)} ov)`;
    };

    if (window.TOURNAMENT_SCHEDULE && slotPresetSelect) {
      window.TOURNAMENT_SCHEDULE.wireMatchSlotPreset(
        slotPresetSelect,
        matchTitleInput,
        battingTeamInput
      );
    }

    legalBallsInput.addEventListener('input', updateOversPreview);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      saveAdminMatch({ createNew: false });
    });
    newMatchBtn.addEventListener('click', () => saveAdminMatch({ createNew: true }));
    clearStreamBtn.addEventListener('click', clearAdminStream);
    deleteMatchBtn.addEventListener('click', deleteAdminMatch);

    withAppMutation(() => {
      memberRefs.grid.appendChild(fragment);
    });

    adminHubRefs = {
      card,
      form,
      errorEl,
      statusEl,
      slotPresetSelect,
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
      deleteMatchBtn,
      updateOversPreview,
    };

    if (adminSiteTpl && !adminSiteRefs) {
      const siteFrag = adminSiteTpl.content.cloneNode(true);
      const siteCard = siteFrag.getElementById('admin-site-card');
      const siteForm = siteFrag.getElementById('admin-site-form');
      const siteErrorEl = siteFrag.getElementById('admin-site-error');
      const siteStatusEl = siteFrag.getElementById('admin-site-status');

      const eventTitleInput = siteFrag.getElementById('site-event-title');
      const eventKickerInput = siteFrag.getElementById('site-event-kicker');
      const eventSubtitleInput = siteFrag.getElementById('site-event-subtitle');
      const eventDateInput = siteFrag.getElementById('site-event-date');
      const eventTimeInput = siteFrag.getElementById('site-event-time');
      const prizePoolInput = siteFrag.getElementById('site-prize-pool');
      const entryFeeInput = siteFrag.getElementById('site-entry-fee');
      const registrationUrlInput = siteFrag.getElementById('site-registration-url');
      const footerNoteInput = siteFrag.getElementById('site-footer-note');
      const venueNameInput = siteFrag.getElementById('site-venue-name');
      const venueAddressInput = siteFrag.getElementById('site-venue-address');
      const mapUrlInput = siteFrag.getElementById('site-map-url');

      const organizersListEl = siteFrag.getElementById('site-organizers-list');
      const addOrganizerBtn = siteFrag.getElementById('add-organizer-btn');
      const teamLogosListEl = siteFrag.getElementById('site-team-logos-list');
      const addTeamLogoBtn = siteFrag.getElementById('add-team-logo-btn');
      const socialsListEl = siteFrag.getElementById('site-socials-list');
      const addSocialBtn = siteFrag.getElementById('add-social-btn');
      const contactsListEl = siteFrag.getElementById('site-contacts-list');
      const addContactBtn = siteFrag.getElementById('add-contact-btn');
      const siteSaveBtn = siteFrag.getElementById('site-save-btn');

      const organizerFields = [
        { key: 'name', label: 'Full Name', placeholder: 'e.g. Prof. S. Khan', maxLength: 80 },
        { key: 'role', label: 'Role / Title', placeholder: 'e.g. Sports In-Charge', maxLength: 80 },
        { key: 'photo_url', label: 'Photo URL (https:// optional)', placeholder: 'https://...', type: 'url', maxLength: 400 },
      ];
      const teamLogoFields = [
        { key: 'team', label: 'Team Name or Slot', placeholder: 'e.g. T1 or Chillers XI', maxLength: 60 },
        { key: 'logo_url', label: 'Logo URL (https://)', placeholder: 'https://...', type: 'url', maxLength: 400 },
      ];
      const socialFields = [
        { key: 'label', label: 'Platform Label', placeholder: 'e.g. WhatsApp, Instagram', maxLength: 50 },
        { key: 'url', label: 'Link URL (https://)', placeholder: 'https://...', type: 'url', maxLength: 400 },
      ];
      const contactFields = [
        { key: 'label', label: 'Label', placeholder: 'e.g. Email, Phone, Desk', maxLength: 40 },
        { key: 'value', label: 'Value', placeholder: 'name@example.com or number', maxLength: 140 },
      ];

      addOrganizerBtn.addEventListener('click', () => {
        if (organizersListEl.children.length >= 30) {
          showAdminSiteError('Maximum 30 organizer entries allowed.');
          return;
        }
        if (adminSiteRefs) adminSiteRefs.isDirty = true;
        appendAdminListRow(organizersListEl, organizerFields);
      });

      if (addTeamLogoBtn && teamLogosListEl) {
        addTeamLogoBtn.addEventListener('click', () => {
          if (teamLogosListEl.children.length >= 30) {
            showAdminSiteError('Maximum 30 team logo entries allowed.');
            return;
          }
          if (adminSiteRefs) adminSiteRefs.isDirty = true;
          appendAdminListRow(teamLogosListEl, teamLogoFields);
        });
      }

      addSocialBtn.addEventListener('click', () => {
        if (socialsListEl.children.length >= 15) {
          showAdminSiteError('Maximum 15 social links allowed.');
          return;
        }
        if (adminSiteRefs) adminSiteRefs.isDirty = true;
        appendAdminListRow(socialsListEl, socialFields);
      });

      addContactBtn.addEventListener('click', () => {
        if (contactsListEl.children.length >= 15) {
          showAdminSiteError('Maximum 15 contact entries allowed.');
          return;
        }
        if (adminSiteRefs) adminSiteRefs.isDirty = true;
        appendAdminListRow(contactsListEl, contactFields);
      });

      siteForm.addEventListener('input', () => {
        if (adminSiteRefs) adminSiteRefs.isDirty = true;
      });
      siteForm.addEventListener('click', (event) => {
        if (
          adminSiteRefs &&
          event.target instanceof Element &&
          event.target.closest('.btn-danger-outline')
        ) {
          adminSiteRefs.isDirty = true;
        }
      });

      siteForm.addEventListener('submit', (e) => {
        e.preventDefault();
        saveSiteSettings();
      });

      withAppMutation(() => {
        memberRefs.grid.appendChild(siteFrag);
      });

      adminSiteRefs = {
        card: siteCard,
        form: siteForm,
        errorEl: siteErrorEl,
        statusEl: siteStatusEl,
        eventTitleInput,
        eventKickerInput,
        eventSubtitleInput,
        eventDateInput,
        eventTimeInput,
        prizePoolInput,
        entryFeeInput,
        registrationUrlInput,
        footerNoteInput,
        venueNameInput,
        venueAddressInput,
        mapUrlInput,
        organizersListEl,
        teamLogosListEl,
        socialsListEl,
        contactsListEl,
        saveBtn: siteSaveBtn,
        organizerFields,
        teamLogoFields,
        socialFields,
        contactFields,
        isDirty: false,
      };

      syncAdminSiteInputs(latestSiteSettings || DEFAULT_SITE_SETTINGS, { rebuildLists: true });
    }
  }

  function stopTrackingAndTimers() {
    if (stopViewerTracker) {
      stopViewerTracker();
      stopViewerTracker = null;
    }
    if (historyRefreshTimer) {
      window.clearInterval(historyRefreshTimer);
      historyRefreshTimer = null;
    }
  }

  function unmountMemberView() {
    lastLiveScoreSig = null;
    hasLoadedHistoryOnce = false;
    stopTrackingAndTimers();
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
    const adminLinkEl = fragment.getElementById('admin-link');
    const historyLinkEl = fragment.getElementById('history-link');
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
    const scoreboardCard = fragment.getElementById('scoreboard-card');
    const scoreboardContentEl = fragment.getElementById('scoreboard-content');
    const matchTitleEl = fragment.getElementById('match-title');
    const matchTeamLogoEl = fragment.getElementById('match-team-logo');
    const matchBattingTeamEl = fragment.getElementById('match-batting-team');
    const matchScoreEl = fragment.getElementById('match-score');
    const matchOversEl = fragment.getElementById('match-overs');
    const matchTargetLineEl = fragment.getElementById('match-target-line');
    const statRunsEl = fragment.getElementById('stat-runs');
    const statWicketsEl = fragment.getElementById('stat-wickets');
    const statOversEl = fragment.getElementById('stat-overs');
    const statTargetEl = fragment.getElementById('stat-target');

    const heroKickerEl = fragment.getElementById('hero-kicker');
    const heroTitleEl = fragment.getElementById('hero-title');
    const heroSubtitleEl = fragment.getElementById('hero-subtitle');
    const heroDateChipEl = fragment.getElementById('hero-date-chip');
    const heroTimeChipEl = fragment.getElementById('hero-time-chip');
    const heroVenueChipEl = fragment.getElementById('hero-venue-chip');
    const heroPrizeChipEl = fragment.getElementById('hero-prize-chip');
    const heroRegisterLinkEl = fragment.getElementById('hero-register-link');

    const infoPrizePoolEl = fragment.getElementById('info-prize-pool');
    const infoEntryFeeEl = fragment.getElementById('info-entry-fee');
    const infoDateTimeEl = fragment.getElementById('info-date-time');
    const infoVenueLineEl = fragment.getElementById('info-venue-line');
    const infoOrganizersLineEl = fragment.getElementById('info-organizers-line');
    const infoRegisterWrapEl = fragment.getElementById('info-register-wrap');
    const infoRegisterLinkEl = fragment.getElementById('info-register-link');

    const organizersSectionEl = fragment.getElementById('organizers-section');
    const organizersEmptyHintEl = fragment.getElementById('organizers-empty-hint');
    const organizersGridEl = fragment.getElementById('organizers-grid');
    const footerNoteEl = fragment.getElementById('footer-note');
    const footerSocialColEl = fragment.getElementById('footer-social-col');
    const footerSocialListEl = fragment.getElementById('footer-social-list');
    const footerContactListEl = fragment.getElementById('footer-contact-list');
    const footerVenueLineEl = fragment.getElementById('footer-venue-line');
    const footerOpenMapsLinkEl = fragment.getElementById('footer-open-maps-link');
    const footerMapIframeEl = fragment.getElementById('footer-map-iframe');

    const viewersLivePillEl = fragment.getElementById('viewers-live-pill');
    const viewersNowCountEl = fragment.getElementById('viewers-now-count');
    const viewersRecentCountEl = fragment.getElementById('viewers-recent-count');
    const viewersErrorEl = fragment.getElementById('viewers-error');
    const viewersEmptyEl = fragment.getElementById('viewers-empty');
    const viewersTableWrapEl = fragment.getElementById('viewers-table-wrap');
    const viewersTbodyEl = fragment.getElementById('viewers-tbody');
    const refreshHistoryBtn = fragment.getElementById('refresh-history-btn');
    const auditCountPillEl = fragment.getElementById('audit-count-pill');
    const auditErrorEl = fragment.getElementById('audit-error');
    const auditEmptyEl = fragment.getElementById('audit-empty');
    const auditListEl = fragment.getElementById('audit-list');
    const auditFilterBtns = Array.from(fragment.querySelectorAll('[data-audit-filter]'));
    const runSecurityChecksBtn = fragment.getElementById('run-security-checks-btn');
    const securityOverallPillEl = fragment.getElementById('security-overall-pill');
    const securityResultsListEl = fragment.getElementById('security-results-list');

    memberRoleEl.textContent = roleText;
    memberEmailEl.textContent = emailText;

    const canScore = roleText === 'scorer' || roleText === 'admin';
    if (scorerLinkEl) {
      if (canScore) {
        scorerLinkEl.hidden = false;
      } else {
        scorerLinkEl.remove();
      }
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

    const scheduleFilterBtns = Array.from(
      fragment.querySelectorAll('[data-schedule-filter]')
    );
    const scheduleStages = Array.from(
      fragment.querySelectorAll('[data-schedule-stage]')
    );
    if (scheduleFilterBtns.length > 0 && scheduleStages.length > 0) {
      scheduleFilterBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.dataset.scheduleFilter || 'all';
          scheduleFilterBtns.forEach((b) => {
            const active = b === btn;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          scheduleStages.forEach((stageEl) => {
            const list = (
              stageEl.dataset.scheduleStages ||
              stageEl.dataset.scheduleStage ||
              ''
            )
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean);
            const visible = target === 'all' || list.includes(target);
            const wasHidden = stageEl.classList.contains('is-stage-hidden');
            stageEl.classList.toggle('is-stage-hidden', !visible);
            if (visible && (wasHidden || target !== 'all') && window.IntroEffects) {
              window.IntroEffects.pulseElement(stageEl, 'is-stage-entering', 860);
            }
          });
        });
      });
    }

    if (refreshHistoryBtn) {
      refreshHistoryBtn.addEventListener('click', () => {
        fetchHistoryData();
      });
    }

    if (auditFilterBtns.length > 0) {
      auditFilterBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
          activeAuditFilter = btn.dataset.auditFilter || 'all';
          auditFilterBtns.forEach((b) => {
            const active = b === btn;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
          renderAuditLogs();
        });
      });
    }

    if (runSecurityChecksBtn) {
      runSecurityChecksBtn.addEventListener('click', () => {
        runSecuritySelfChecks();
      });
    }

    withAppMutation(() => {
      appEl.appendChild(fragment);
    });

    if (window.IntroEffects) {
      const fromSkeleton = lastMountFromSkeleton;
      lastMountFromSkeleton = false;
      window.IntroEffects.playArrival(view, { fromSkeleton });
    }

    memberRefs = {
      view,
      grid,
      scoreboardCard,
      scorerLinkEl: canScore && scorerLinkEl ? scorerLinkEl : null,
      adminLinkEl: isAdmin && adminLinkEl ? adminLinkEl : null,
      historyLinkEl: isAdmin && historyLinkEl ? historyLinkEl : null,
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
      matchTeamLogoEl,
      matchBattingTeamEl,
      matchScoreEl,
      matchOversEl,
      matchTargetLineEl,
      statRunsEl,
      statWicketsEl,
      statOversEl,
      statTargetEl,
      heroKickerEl,
      heroTitleEl,
      heroSubtitleEl,
      heroDateChipEl,
      heroTimeChipEl,
      heroVenueChipEl,
      heroPrizeChipEl,
      heroRegisterLinkEl,
      infoPrizePoolEl,
      infoEntryFeeEl,
      infoDateTimeEl,
      infoVenueLineEl,
      infoOrganizersLineEl,
      infoRegisterWrapEl,
      infoRegisterLinkEl,
      organizersSectionEl,
      organizersEmptyHintEl,
      organizersGridEl,
      footerNoteEl,
      footerSocialColEl,
      footerSocialListEl,
      footerContactListEl,
      footerVenueLineEl,
      footerOpenMapsLinkEl,
      footerMapIframeEl,
      viewersLivePillEl,
      viewersNowCountEl,
      viewersRecentCountEl,
      viewersErrorEl,
      viewersEmptyEl,
      viewersTableWrapEl,
      viewersTbodyEl,
      refreshHistoryBtn,
      auditCountPillEl,
      auditErrorEl,
      auditEmptyEl,
      auditListEl,
      runSecurityChecksBtn,
      securityOverallPillEl,
      securityResultsListEl,
    };

    renderSiteSettings(latestSiteSettings || DEFAULT_SITE_SETTINGS);

    if (PAGE_MODE === 'admin' && roleText === 'admin') {
      mountAdminHub();
    }
  }

  function formatRelativeTime(isoTimestamp) {
    const ms = Date.parse(isoTimestamp || '');
    if (!Number.isFinite(ms)) return 'Unknown';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 15) return 'Just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return `${Math.floor(diffHr / 24)}d ago`;
  }

  function formatPageName(pageKey) {
    const map = {
      home: 'Live Hub',
      schedule: 'Schedule & Info',
      highlights: 'Highlights',
      scorer: 'Scorer',
      admin: 'Admin Console',
      history: 'Activity & Viewers',
    };
    return map[pageKey] || 'Live Hub';
  }

  function renderViewerSessions(rows) {
    if (!memberRefs || !memberRefs.viewersTbodyEl) return;
    const list = Array.isArray(rows) ? rows : [];
    const nowMs = Date.now();
    let watchingNow = 0;

    withAppMutation(() => {
      memberRefs.viewersTbodyEl.replaceChildren();
      if (list.length === 0) {
        memberRefs.viewersEmptyEl.hidden = false;
        memberRefs.viewersTableWrapEl.hidden = true;
      } else {
        memberRefs.viewersEmptyEl.hidden = true;
        memberRefs.viewersTableWrapEl.hidden = false;
      }

      list.forEach((row) => {
        const seenMs = Date.parse(row.last_seen_at || '');
        const isLive = Number.isFinite(seenMs) && nowMs - seenMs <= 90000;
        if (isLive) watchingNow += 1;

        const tr = document.createElement('tr');

        const statusTd = document.createElement('td');
        const statusPill = document.createElement('span');
        statusPill.className = `status-pill ${isLive ? 'status-pill--live' : 'status-pill--idle'}`;
        statusPill.textContent = isLive ? 'Watching Now' : 'Recent';
        statusTd.appendChild(statusPill);

        const emailTd = document.createElement('td');
        emailTd.textContent = row.email || '';

        const roleTd = document.createElement('td');
        roleTd.textContent = row.role || 'viewer';

        const pageTd = document.createElement('td');
        pageTd.textContent = formatPageName(row.current_page);

        const timeTd = document.createElement('td');
        const exact = Number.isFinite(seenMs) ? new Date(seenMs).toLocaleTimeString() : '';
        timeTd.textContent = exact ? `${formatRelativeTime(row.last_seen_at)} (${exact})` : '—';

        tr.append(statusTd, emailTd, roleTd, pageTd, timeTd);
        memberRefs.viewersTbodyEl.appendChild(tr);
      });

      memberRefs.viewersNowCountEl.textContent = String(watchingNow);
      memberRefs.viewersRecentCountEl.textContent = String(list.length);
      memberRefs.viewersLivePillEl.textContent = `${watchingNow} watching now`;
    });

    if (list.length > 0 && window.IntroEffects) {
      window.IntroEffects.pulseElement(memberRefs.viewersTbodyEl, 'is-list-refreshing', 860);
    }
  }

  function renderAuditLogs() {
    if (!memberRefs || !memberRefs.auditListEl) return;
    const filtered =
      activeAuditFilter === 'all'
        ? latestAuditLogs
        : latestAuditLogs.filter((item) => item.table_name === activeAuditFilter);

    withAppMutation(() => {
      memberRefs.auditListEl.replaceChildren();
      memberRefs.auditCountPillEl.textContent = `${filtered.length} entr${filtered.length === 1 ? 'y' : 'ies'}`;

      if (filtered.length === 0) {
        memberRefs.auditEmptyEl.hidden = false;
        return;
      }
      memberRefs.auditEmptyEl.hidden = true;

      const areaLabels = {
        site_settings: 'Site & Info',
        matches: 'Matches & Scores',
        highlights: 'Highlights',
      };

      filtered.forEach((entry) => {
        const card = document.createElement('article');
        card.className = 'audit-item';

        const top = document.createElement('div');
        top.className = 'audit-item-top';

        const badges = document.createElement('div');
        badges.className = 'audit-badges';

        const actionBadge = document.createElement('span');
        const actionLower = String(entry.action || 'UPDATE').toLowerCase();
        actionBadge.className = `action-badge action-badge--${actionLower}`;
        actionBadge.textContent = entry.action || 'UPDATE';

        const areaBadge = document.createElement('span');
        areaBadge.className = 'pill';
        areaBadge.textContent = areaLabels[entry.table_name] || entry.table_name || 'Change';

        badges.append(actionBadge, areaBadge);

        const timeEl = document.createElement('span');
        timeEl.className = 'audit-time';
        const ms = Date.parse(entry.created_at || '');
        timeEl.textContent = Number.isFinite(ms) ? new Date(ms).toLocaleString() : '';

        top.append(badges, timeEl);

        const summaryEl = document.createElement('p');
        summaryEl.className = 'audit-summary';
        summaryEl.textContent = entry.summary || '';

        const actorEl = document.createElement('p');
        actorEl.className = 'audit-actor';
        const rolePart = entry.actor_role ? ` (${entry.actor_role})` : '';
        actorEl.textContent = `By: ${entry.actor_email || 'unknown'}${rolePart}`;

        card.append(top, summaryEl, actorEl);
        memberRefs.auditListEl.appendChild(card);
      });
    });

    if (filtered.length > 0 && window.IntroEffects) {
      window.IntroEffects.pulseElement(memberRefs.auditListEl, 'is-list-refreshing', 880);
    }
  }

  async function fetchHistoryData() {
    if (PAGE_MODE !== 'history' || currentRole !== 'admin' || !memberRefs || isLockedDown) {
      return;
    }

    if (memberRefs.refreshHistoryBtn) memberRefs.refreshHistoryBtn.disabled = true;

    if (
      !hasLoadedHistoryOnce &&
      memberRefs.auditListEl &&
      memberRefs.auditListEl.children.length === 0 &&
      window.IntroEffects
    ) {
      withAppMutation(() => {
        if (memberRefs.auditEmptyEl) memberRefs.auditEmptyEl.hidden = true;
        memberRefs.auditListEl.replaceChildren(window.IntroEffects.buildInlineSkeleton(3));
      });
    }

    try {
      const [viewersRes, auditRes] = await Promise.all([
        supabaseClient
          .from('viewer_sessions')
          .select('email, role, current_page, last_seen_at')
          .order('last_seen_at', { ascending: false })
          .limit(200),
        supabaseClient
          .from('audit_logs')
          .select('id, created_at, actor_email, actor_role, table_name, record_id, action, summary, details')
          .order('created_at', { ascending: false })
          .limit(100),
      ]);

      if (currentView !== 'member' || isLockedDown) return;
      hasLoadedHistoryOnce = true;

      withAppMutation(() => {
        if (viewersRes.error) {
          memberRefs.viewersErrorEl.textContent =
            viewersRes.error.message || 'Unable to load viewer list.';
          memberRefs.viewersErrorEl.hidden = false;
        } else {
          memberRefs.viewersErrorEl.textContent = '';
          memberRefs.viewersErrorEl.hidden = true;
          renderViewerSessions(viewersRes.data);
        }

        if (auditRes.error) {
          if (memberRefs.auditListEl) {
            memberRefs.auditListEl.replaceChildren();
          }
          memberRefs.auditErrorEl.textContent =
            auditRes.error.message || 'Unable to load audit history.';
          memberRefs.auditErrorEl.hidden = false;
        } else {
          memberRefs.auditErrorEl.textContent = '';
          memberRefs.auditErrorEl.hidden = true;
          latestAuditLogs = Array.isArray(auditRes.data) ? auditRes.data : [];
          renderAuditLogs();
        }
      });
    } catch (err) {
      if (currentView !== 'member' || isLockedDown) return;
      withAppMutation(() => {
        if (memberRefs.auditListEl && !hasLoadedHistoryOnce) {
          memberRefs.auditListEl.replaceChildren();
        }
        if (memberRefs.viewersErrorEl) {
          memberRefs.viewersErrorEl.textContent =
            (err && err.message) || 'Unable to refresh activity data.';
          memberRefs.viewersErrorEl.hidden = false;
        }
      });
    } finally {
      if (memberRefs && memberRefs.refreshHistoryBtn) {
        memberRefs.refreshHistoryBtn.disabled = false;
      }
    }
  }

  async function runSecuritySelfChecks() {
    if (
      PAGE_MODE !== 'history' ||
      currentRole !== 'admin' ||
      !memberRefs ||
      !memberRefs.securityResultsListEl ||
      isRunningSecurityChecks ||
      isLockedDown
    ) {
      return;
    }

    isRunningSecurityChecks = true;
    withAppMutation(() => {
      memberRefs.runSecurityChecksBtn.disabled = true;
      memberRefs.securityOverallPillEl.textContent = 'Running…';
      memberRefs.securityResultsListEl.replaceChildren();
    });

    const checks = [];
    const addResult = (title, status, detail) => {
      checks.push({ title, status, detail });
    };

    try {
      const anonHeaders = {
        apikey: config.supabasePublishableKey,
        'Content-Type': 'application/json',
      };

      const anonTableTargets = [
        'matches',
        'highlights',
        'site_settings',
        'audit_logs',
        'viewer_sessions',
        'members',
      ];
      let anonExposure = null;
      const anonStatuses = [];

      for (const tbl of anonTableTargets) {
        const res = await fetch(`${config.supabaseUrl}/rest/v1/${tbl}?select=*&limit=1`, {
          headers: anonHeaders,
        });
        if (res.status === 200) {
          const rows = await res.json();
          if (Array.isArray(rows) && rows.length > 0) {
            anonExposure = `${tbl} returned ${rows.length} row(s) without sign-in`;
            break;
          }
          anonStatuses.push(`${tbl}:200(0 rows)`);
        } else if (res.status === 401 || res.status === 403) {
          anonStatuses.push(`${tbl}:${res.status}`);
        } else {
          anonExposure = `${tbl} returned unexpected HTTP ${res.status}`;
          break;
        }
      }

      const anonRpcRes = await fetch(`${config.supabaseUrl}/rest/v1/rpc/my_role`, {
        method: 'POST',
        headers: anonHeaders,
        body: '{}',
      });
      if (anonRpcRes.status === 200) {
        const rpcData = await anonRpcRes.json();
        if (rpcData !== null) {
          anonExposure = `anon rpc/my_role returned ${JSON.stringify(rpcData)}`;
        }
      }

      addResult(
        'Outsider / Publishable-Key Lockout',
        anonExposure ? 'fail' : 'pass',
        anonExposure || `Blocked across all 6 tables & RPC (${anonStatuses.join(', ')})`
      );

      const membersProbe = await supabaseClient.from('members').select('email').limit(1);
      const membersBlocked =
        Boolean(membersProbe.error) ||
        (Array.isArray(membersProbe.data) && membersProbe.data.length === 0);
      addResult(
        'Members Table Client Lockout',
        membersBlocked ? 'pass' : 'fail',
        membersBlocked
          ? `Protected (${membersProbe.error ? membersProbe.error.message : '0 rows readable by client'})`
          : 'Client was able to read public.members rows!'
      );

      const auditProbe = await supabaseClient.from('audit_logs').insert({
        actor_email: 'security-check@test',
        table_name: 'matches',
        record_id: '0',
        action: 'INSERT',
        summary: 'Probe forgery attempt',
      });
      addResult(
        'Immutable Audit Log Enforcement',
        auditProbe.error ? 'pass' : 'fail',
        auditProbe.error
          ? `Blocked client forgery (${auditProbe.error.code || auditProbe.error.message})`
          : 'WARNING: client insert into audit_logs succeeded!'
      );

      const viewerSpoofProbe = await supabaseClient.from('viewer_sessions').insert({
        email: 'spoof@test',
        role: 'viewer',
        current_page: 'home',
      });
      addResult(
        'Viewer Presence Spoof Lockout',
        viewerSpoofProbe.error ? 'pass' : 'fail',
        viewerSpoofProbe.error
          ? `Blocked direct table write (${viewerSpoofProbe.error.code || viewerSpoofProbe.error.message})`
          : 'WARNING: direct client insert into viewer_sessions succeeded!'
      );

      const roleCheck = await supabaseClient.rpc('my_role');
      addResult(
        'Admin Role RPC Verification',
        !roleCheck.error && roleCheck.data === 'admin' ? 'pass' : 'fail',
        roleCheck.error
          ? roleCheck.error.message
          : `Verified signed-in role: ${String(roleCheck.data)}`
      );

      const jsStreamBlocked = !parseStreamInput('javascript:alert(1)').ok;
      const sameOriginBlocked = !parseStreamInput(`${window.location.origin}/admin.html`).ok;
      const httpMapBlocked = !normalizeSafeHttpsUrl('http://insecure.example/map', 'Map').ok;
      addResult(
        'XSS & Non-HTTPS Link Validation',
        jsStreamBlocked && sameOriginBlocked && httpMapBlocked ? 'pass' : 'fail',
        jsStreamBlocked && sameOriginBlocked && httpMapBlocked
          ? 'Rejected javascript:, same-origin stream, and plain http:// links'
          : 'URL validation check failed'
      );

      const isPublishableKey =
        typeof config.supabasePublishableKey === 'string' &&
        !config.supabasePublishableKey.includes('service_role') &&
        !config.supabasePublishableKey.startsWith('sb_secret_');
      const isHttpsOrLocal =
        window.location.protocol === 'https:' ||
        window.location.hostname === 'localhost' ||
        window.location.hostname === '127.0.0.1';
      addResult(
        'Key Hygiene, Transport & DOM Tamper Guard',
        isPublishableKey && Boolean(tamperObserver) && isHttpsOrLocal ? 'pass' : 'warn',
        `Publishable key only: ${isPublishableKey ? 'Yes' : 'No'} · Tamper guard: ${tamperObserver ? 'Active' : 'Off'} · Origin: ${window.location.origin}`
      );
    } catch (err) {
      addResult('Security Audit Probe Error', 'fail', (err && err.message) || 'Probe failed');
    } finally {
      isRunningSecurityChecks = false;
      if (!memberRefs || isLockedDown) return;

      const failCount = checks.filter((c) => c.status === 'fail').length;
      const warnCount = checks.filter((c) => c.status === 'warn').length;

      withAppMutation(() => {
        memberRefs.runSecurityChecksBtn.disabled = false;
        memberRefs.securityOverallPillEl.textContent =
          failCount > 0
            ? `${failCount} Issue(s)`
            : warnCount > 0
            ? `${checks.length} Checked (${warnCount} Warn)`
            : `All ${checks.length} Passed`;

        checks.forEach((c) => {
          const row = document.createElement('div');
          row.className = 'security-result-row';

          const meta = document.createElement('div');
          meta.className = 'security-result-meta';

          const titleEl = document.createElement('p');
          titleEl.className = 'security-result-title';
          titleEl.textContent = c.title;

          const detailEl = document.createElement('p');
          detailEl.className = 'security-result-detail';
          detailEl.textContent = c.detail;

          meta.append(titleEl, detailEl);

          const badge = document.createElement('span');
          badge.className = `security-badge security-badge--${c.status}`;
          badge.textContent = c.status.toUpperCase();

          row.append(meta, badge);
          memberRefs.securityResultsListEl.appendChild(row);
        });
      });

      if (checks.length > 0 && window.IntroEffects) {
        window.IntroEffects.pulseElement(memberRefs.securityResultsListEl, 'is-list-refreshing', 880);
      }
    }
  }

  function setRealtimeStatus(state, label) {
    if (!memberRefs || !memberRefs.realtimeStatusEl) return;
    withAppMutation(() => {
      memberRefs.realtimeStatusEl.textContent = label;
      memberRefs.realtimeStatusEl.className = `live-pill live-pill--${state}`;
    });
  }

  function showMatchError(message) {
    if (!memberRefs || !memberRefs.matchErrorEl) return;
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

  function showAdminSiteError(message) {
    if (!adminSiteRefs) return;
    withAppMutation(() => {
      if (!message) {
        adminSiteRefs.errorEl.textContent = '';
        adminSiteRefs.errorEl.hidden = true;
      } else {
        adminSiteRefs.errorEl.textContent = message;
        adminSiteRefs.errorEl.hidden = false;
      }
    });
  }

  function setAdminSiteStatus(message) {
    if (!adminSiteRefs) return;
    withAppMutation(() => {
      if (!message) {
        adminSiteRefs.statusEl.textContent = '';
        adminSiteRefs.statusEl.hidden = true;
      } else {
        adminSiteRefs.statusEl.textContent = message;
        adminSiteRefs.statusEl.hidden = false;
      }
    });
  }

  function syncAdminSiteInputs(settings, { rebuildLists = false } = {}) {
    if (currentRole !== 'admin' || !adminSiteRefs) return;
    const s = mergeSiteSettings(settings);
    const active = document.activeElement;

    withAppMutation(() => {
      const bindValue = (input, val) => {
        if (active !== input) input.value = val || '';
      };

      bindValue(adminSiteRefs.eventTitleInput, s.event_title);
      bindValue(adminSiteRefs.eventKickerInput, s.event_kicker);
      bindValue(adminSiteRefs.eventSubtitleInput, s.event_subtitle);
      bindValue(adminSiteRefs.eventDateInput, s.event_date);
      bindValue(adminSiteRefs.eventTimeInput, s.event_time);
      bindValue(adminSiteRefs.prizePoolInput, s.prize_pool);
      bindValue(adminSiteRefs.entryFeeInput, s.entry_fee_text);
      bindValue(adminSiteRefs.registrationUrlInput, s.registration_url);
      bindValue(adminSiteRefs.footerNoteInput, s.footer_note);
      bindValue(adminSiteRefs.venueNameInput, s.venue_name);
      bindValue(adminSiteRefs.venueAddressInput, s.venue_address);
      bindValue(adminSiteRefs.mapUrlInput, s.map_url);

      if (rebuildLists || !adminSiteRefs.isDirty) {
        adminSiteRefs.organizersListEl.replaceChildren();
        const orgs = Array.isArray(s.organizers) ? s.organizers : [];
        orgs.forEach((item) =>
          appendAdminListRow(adminSiteRefs.organizersListEl, adminSiteRefs.organizerFields, item)
        );

        if (adminSiteRefs.teamLogosListEl) {
          adminSiteRefs.teamLogosListEl.replaceChildren();
          const teamLogos = Array.isArray(s.team_logos) ? s.team_logos : [];
          teamLogos.forEach((item) =>
            appendAdminListRow(adminSiteRefs.teamLogosListEl, adminSiteRefs.teamLogoFields, item)
          );
        }

        adminSiteRefs.socialsListEl.replaceChildren();
        const socials = Array.isArray(s.social_links) ? s.social_links : [];
        socials.forEach((item) =>
          appendAdminListRow(adminSiteRefs.socialsListEl, adminSiteRefs.socialFields, item)
        );

        adminSiteRefs.contactsListEl.replaceChildren();
        const contacts = Array.isArray(s.contact_items) ? s.contact_items : [];
        contacts.forEach((item) =>
          appendAdminListRow(adminSiteRefs.contactsListEl, adminSiteRefs.contactFields, item)
        );
      }

      adminSiteRefs.saveBtn.disabled = isSavingSite;
    });
  }

  function renderSiteSettings(settings) {
    const merged = mergeSiteSettings(settings);
    latestSiteSettings = merged;
    if (!memberRefs) return;

    const regCheck = normalizeSafeHttpsUrl(merged.registration_url, 'Registration link');
    const safeRegUrl = regCheck.ok ? regCheck.value : null;
    const mapCheck = normalizeSafeHttpsUrl(merged.map_url, 'Map link');
    const venueName = (merged.venue_name || DEFAULT_SITE_SETTINGS.venue_name).trim();
    const venueAddress = (merged.venue_address || '').trim();
    const venueFull = venueAddress ? `${venueName}, ${venueAddress}` : venueName;
    const fallbackMapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venueFull)}`;
    const safeOpenMapsUrl = (mapCheck.ok && mapCheck.value) || fallbackMapsUrl;
    const embedUrl = `https://maps.google.com/maps?q=${encodeURIComponent(venueFull)}&z=15&output=embed`;

    const organizers = Array.isArray(merged.organizers)
      ? merged.organizers.filter((o) => o && String(o.name || '').trim())
      : [];
    const socialLinks = Array.isArray(merged.social_links)
      ? merged.social_links.filter((l) => {
          if (!l || !String(l.label || '').trim()) return false;
          const res = normalizeSafeHttpsUrl(l.url, 'Social link');
          return res.ok && Boolean(res.value);
        })
      : [];
    const contacts = Array.isArray(merged.contact_items)
      ? merged.contact_items.filter((c) => c && String(c.value || '').trim())
      : [];

    withAppMutation(() => {
      if (memberRefs.heroKickerEl) {
        memberRefs.heroKickerEl.textContent = merged.event_kicker;
      }
      if (memberRefs.heroTitleEl) {
        memberRefs.heroTitleEl.textContent = merged.event_title;
      }
      if (memberRefs.heroSubtitleEl) {
        memberRefs.heroSubtitleEl.textContent = merged.event_subtitle;
      }
      if (memberRefs.heroDateChipEl) {
        memberRefs.heroDateChipEl.textContent = `Date: ${merged.event_date}`;
      }
      if (memberRefs.heroTimeChipEl) {
        memberRefs.heroTimeChipEl.textContent = `Schedule: ${merged.event_time}`;
      }
      if (memberRefs.heroVenueChipEl) {
        memberRefs.heroVenueChipEl.textContent = `Venue: ${venueFull}`;
      }
      if (memberRefs.heroPrizeChipEl) {
        memberRefs.heroPrizeChipEl.textContent = `Prize Pool: ${merged.prize_pool}`;
      }

      if (memberRefs.heroRegisterLinkEl) {
        if (safeRegUrl) {
          memberRefs.heroRegisterLinkEl.href = safeRegUrl;
          memberRefs.heroRegisterLinkEl.hidden = false;
        } else {
          memberRefs.heroRegisterLinkEl.removeAttribute('href');
          memberRefs.heroRegisterLinkEl.hidden = true;
        }
      }

      if (memberRefs.infoRegisterLinkEl && memberRefs.infoRegisterWrapEl) {
        if (safeRegUrl) {
          memberRefs.infoRegisterLinkEl.href = safeRegUrl;
          memberRefs.infoRegisterWrapEl.classList.remove('is-stage-hidden');
        } else {
          memberRefs.infoRegisterLinkEl.removeAttribute('href');
          memberRefs.infoRegisterWrapEl.classList.add('is-stage-hidden');
        }
      }

      if (memberRefs.infoPrizePoolEl) {
        memberRefs.infoPrizePoolEl.textContent = merged.prize_pool;
      }
      if (memberRefs.infoEntryFeeEl) {
        memberRefs.infoEntryFeeEl.textContent = merged.entry_fee_text;
      }
      if (memberRefs.infoDateTimeEl) {
        setLabelValueLine(memberRefs.infoDateTimeEl, [
          ['Date:', merged.event_date],
          ['Schedule:', `${merged.event_time} (Lunch 11:35 AM–12:35 PM)`],
        ]);
      }
      if (memberRefs.infoVenueLineEl) {
        setLabelValueLine(memberRefs.infoVenueLineEl, [
          ['Venue:', `${venueFull} (2 Turfs · 33 Matches)`],
        ]);
      }
      if (memberRefs.infoOrganizersLineEl) {
        setLabelValueLine(memberRefs.infoOrganizersLineEl, [['Event:', merged.event_kicker]]);
      }

      if (memberRefs.organizersSectionEl && memberRefs.organizersEmptyHintEl && memberRefs.organizersGridEl) {
        const showOrganizersBand = organizers.length > 0 || currentRole === 'admin';
        memberRefs.organizersSectionEl.classList.toggle('is-stage-hidden', !showOrganizersBand);
        memberRefs.organizersEmptyHintEl.classList.toggle(
          'is-stage-hidden',
          !(organizers.length === 0 && currentRole === 'admin')
        );

        memberRefs.organizersGridEl.replaceChildren();
        organizers.forEach((person) => {
          const card = document.createElement('article');
          card.className = 'organizer-card';

          const avatar = document.createElement('div');
          avatar.className = 'organizer-avatar';
          avatar.setAttribute('aria-hidden', 'true');
          const initials = initialsForName(person.name);
          const photoCheck = normalizeSafeHttpsUrl(person.photo_url, 'Photo URL');
          if (photoCheck.ok && photoCheck.value) {
            const img = document.createElement('img');
            img.className = 'organizer-photo';
            img.alt = '';
            img.loading = 'lazy';
            img.src = photoCheck.value;
            img.addEventListener('error', () => {
              avatar.textContent = initials;
            });
            avatar.appendChild(img);
          } else {
            avatar.textContent = initials;
          }

          const meta = document.createElement('div');
          meta.className = 'organizer-meta';
          const nameEl = document.createElement('p');
          nameEl.className = 'organizer-name';
          nameEl.textContent = String(person.name).trim();
          meta.appendChild(nameEl);

          if (person.role && String(person.role).trim()) {
            const roleEl = document.createElement('p');
            roleEl.className = 'organizer-role';
            roleEl.textContent = String(person.role).trim();
            meta.appendChild(roleEl);
          }

          card.append(avatar, meta);
          memberRefs.organizersGridEl.appendChild(card);
        });
      }

      if (memberRefs.footerNoteEl) {
        memberRefs.footerNoteEl.textContent = merged.footer_note;
      }

      if (memberRefs.footerSocialListEl && memberRefs.footerSocialColEl) {
        memberRefs.footerSocialListEl.replaceChildren();
        socialLinks.forEach((item) => {
          const linkCheck = normalizeSafeHttpsUrl(item.url, 'Social link');
          if (!linkCheck.ok || !linkCheck.value) return;
          const a = document.createElement('a');
          a.href = linkCheck.value;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = String(item.label).trim();
          memberRefs.footerSocialListEl.appendChild(a);
        });
        memberRefs.footerSocialColEl.classList.toggle(
          'is-stage-hidden',
          memberRefs.footerSocialListEl.children.length === 0
        );
      }

      if (memberRefs.footerContactListEl) {
        memberRefs.footerContactListEl.replaceChildren();
        contacts.forEach((item) => {
          const row = document.createElement('p');
          row.className = 'footer-contact-row';
          const labelText = String(item.label || '').trim();
          const valueText = String(item.value || '').trim();
          if (labelText) {
            row.appendChild(document.createTextNode(`${labelText}: `));
          }
          const href = buildContactHref(valueText);
          if (href) {
            const a = document.createElement('a');
            a.className = 'footer-contact-link';
            a.href = href;
            if (href.startsWith('https://')) {
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
            }
            a.textContent = valueText;
            row.appendChild(a);
          } else {
            row.appendChild(document.createTextNode(valueText));
          }
          memberRefs.footerContactListEl.appendChild(row);
        });
      }

      if (memberRefs.footerVenueLineEl) {
        memberRefs.footerVenueLineEl.replaceChildren(
          document.createTextNode(`${merged.event_date} · ${merged.event_time}`),
          document.createElement('br'),
          document.createTextNode(venueFull)
        );
      }

      if (memberRefs.footerOpenMapsLinkEl) {
        memberRefs.footerOpenMapsLinkEl.href = safeOpenMapsUrl;
      }
      if (memberRefs.footerMapIframeEl && memberRefs.footerMapIframeEl.dataset.mapKey !== venueFull) {
        memberRefs.footerMapIframeEl.dataset.mapKey = venueFull;
        memberRefs.footerMapIframeEl.src = embedUrl;
      }
    });

    renderScheduleTeamLogos(merged.team_logos);
    renderMatchTeamLogo(latestMatch);
    syncAdminSiteInputs(merged, { rebuildLists: false });
  }

  function findSafeTeamLogo(teamName, teamLogos) {
    const target = String(teamName || '').trim().toLowerCase();
    if (!target || !Array.isArray(teamLogos)) return null;
    for (const item of teamLogos) {
      if (!item || !item.team) continue;
      if (String(item.team).trim().toLowerCase() === target) {
        const res = normalizeSafeHttpsUrl(item.logo_url, 'Team logo');
        if (res.ok && res.value) return res.value;
      }
    }
    return null;
  }

  function renderMatchTeamLogo(match) {
    if (!memberRefs || !memberRefs.matchTeamLogoEl) return;
    const teamLogos = (latestSiteSettings || DEFAULT_SITE_SETTINGS).team_logos;
    const logoUrl = match ? findSafeTeamLogo(match.batting_team, teamLogos) : null;

    withAppMutation(() => {
      if (logoUrl) {
        if (memberRefs.matchTeamLogoEl.dataset.logoSrc !== logoUrl) {
          memberRefs.matchTeamLogoEl.dataset.logoSrc = logoUrl;
          memberRefs.matchTeamLogoEl.src = logoUrl;
        }
        memberRefs.matchTeamLogoEl.hidden = false;
      } else {
        delete memberRefs.matchTeamLogoEl.dataset.logoSrc;
        memberRefs.matchTeamLogoEl.removeAttribute('src');
        memberRefs.matchTeamLogoEl.hidden = true;
      }
    });
  }

  function renderScheduleTeamLogos(teamLogos) {
    if (!memberRefs || !memberRefs.view) return;
    const tags = memberRefs.view.querySelectorAll('[data-team-code]');
    if (!tags || tags.length === 0) return;

    withAppMutation(() => {
      tags.forEach((tagEl) => {
        const code = String(tagEl.dataset.teamCode || '').trim();
        const url = findSafeTeamLogo(code, teamLogos);
        if (url) {
          const img = document.createElement('img');
          img.className = 'team-mini-logo';
          img.alt = '';
          img.loading = 'lazy';
          img.src = url;
          img.addEventListener('error', () => img.remove());
          tagEl.replaceChildren(img, document.createTextNode(code));
        } else {
          tagEl.textContent = code;
        }
      });
    });
  }

  function clearStreamPlayer() {
    if (!memberRefs || !memberRefs.streamPlayerWrapEl) return;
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
      if (adminHubRefs.deleteMatchBtn) {
        adminHubRefs.deleteMatchBtn.hidden = !hasMatch;
        adminHubRefs.deleteMatchBtn.disabled = isSavingAdmin;
      }
    });
  }

  function renderStream(match) {
    if (!memberRefs || !memberRefs.streamPlayerWrapEl) return;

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
            ? 'No match created yet — open Admin in the Main Menu to add a stream link or create a match.'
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
    if (!memberRefs.scoreboardContentEl) return;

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
        if (memberRefs.matchTeamLogoEl) {
          delete memberRefs.matchTeamLogoEl.dataset.logoSrc;
          memberRefs.matchTeamLogoEl.removeAttribute('src');
          memberRefs.matchTeamLogoEl.hidden = true;
        }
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

    const nextSig = latestMatch
      ? `${latestMatch.id}|${latestMatch.runs}|${latestMatch.wickets}|${latestMatch.legal_balls}|${latestMatch.target ?? ''}|${latestMatch.batting_team || ''}`
      : 'none';
    if (
      lastLiveScoreSig !== null &&
      nextSig !== lastLiveScoreSig &&
      latestMatch &&
      memberRefs.scoreboardCard &&
      window.IntroEffects
    ) {
      window.IntroEffects.pulseElement(memberRefs.scoreboardCard, 'is-score-pulse', 900);
    }
    lastLiveScoreSig = nextSig;

    renderMatchTeamLogo(latestMatch);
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
      if (shouldInsert && adminHubRefs.slotPresetSelect) {
        adminHubRefs.slotPresetSelect.value = '';
      }
      if (adminHubRefs.battingTeamInput) {
        delete adminHubRefs.battingTeamInput.dataset.fromPreset;
      }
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

  async function deleteAdminMatch() {
    if (currentRole !== 'admin') {
      triggerLocalLockdown();
      return;
    }
    if (!latestMatch || !adminHubRefs || isSavingAdmin || isLockedDown) return;

    const label = latestMatch.title || `Match #${latestMatch.id}`;
    if (!window.confirm(`Delete "${label}"? This removes the active match from Live Hub.`)) {
      return;
    }

    const deletedId = latestMatch.id;
    showAdminHubError('');
    setAdminHubStatus('Deleting match…');
    isSavingAdmin = true;
    syncAdminHubInputs(latestMatch);

    try {
      const { error } = await supabaseClient
        .from('matches')
        .delete()
        .eq('id', deletedId);

      if (error) {
        const msg =
          error.code === '23503'
            ? 'Remove highlight clips linked to this match on Highlights before deleting it.'
            : error.message || 'Unable to delete match.';
        showAdminHubError(msg);
        setAdminHubStatus('');
        return;
      }

      try {
        window.localStorage.removeItem(`cricket_scorer_undo_v1:${deletedId}`);
      } catch (_err) {}

      await fetchLatestMatch();
      setAdminHubStatus(`Deleted ${label}.`);
    } catch (err) {
      showAdminHubError((err && err.message) || 'Unable to delete match.');
      setAdminHubStatus('');
    } finally {
      isSavingAdmin = false;
      syncAdminHubInputs(latestMatch);
    }
  }

  async function fetchSiteSettings() {
    try {
      const { data, error } = await supabaseClient
        .from('site_settings')
        .select(SITE_SETTINGS_COLUMNS)
        .eq('id', 1)
        .maybeSingle();

      if (currentView !== 'member' || isLockedDown) return;
      if (error || !data) {
        renderSiteSettings(DEFAULT_SITE_SETTINGS);
        return;
      }

      renderSiteSettings(data);
    } catch (_err) {
      if (currentView !== 'member' || isLockedDown) return;
      renderSiteSettings(DEFAULT_SITE_SETTINGS);
    }
  }

  async function saveSiteSettings() {
    if (currentRole !== 'admin') {
      triggerLocalLockdown();
      return;
    }
    if (!adminSiteRefs || isSavingSite || isLockedDown) return;

    const venueName = adminSiteRefs.venueNameInput.value.trim();
    if (!venueName) {
      showAdminSiteError('Venue name cannot be empty.');
      adminSiteRefs.venueNameInput.focus();
      return;
    }

    const regUrlCheck = normalizeSafeHttpsUrl(
      adminSiteRefs.registrationUrlInput.value,
      'Registration link'
    );
    if (!regUrlCheck.ok) {
      showAdminSiteError(regUrlCheck.error);
      adminSiteRefs.registrationUrlInput.focus();
      return;
    }

    const mapUrlCheck = normalizeSafeHttpsUrl(
      adminSiteRefs.mapUrlInput.value,
      'Open in Maps link'
    );
    if (!mapUrlCheck.ok) {
      showAdminSiteError(mapUrlCheck.error);
      adminSiteRefs.mapUrlInput.focus();
      return;
    }

    const rawOrganizers = readAdminListRows(adminSiteRefs.organizersListEl);
    const organizers = [];
    for (const item of rawOrganizers) {
      if (!item.name) {
        showAdminSiteError('Every organizer row needs a Name.');
        return;
      }
      const photoCheck = normalizeSafeHttpsUrl(item.photo_url, `Photo URL for ${item.name}`);
      if (!photoCheck.ok) {
        showAdminSiteError(photoCheck.error);
        return;
      }
      organizers.push({
        name: item.name.slice(0, 80),
        role: (item.role || '').slice(0, 80),
        photo_url: photoCheck.value || '',
      });
    }

    const rawTeamLogos = readAdminListRows(adminSiteRefs.teamLogosListEl);
    const teamLogos = [];
    for (const item of rawTeamLogos) {
      if (!item.team || !item.logo_url) {
        showAdminSiteError('Every team logo needs both a Team name/slot and an https:// logo URL.');
        return;
      }
      const logoCheck = normalizeSafeHttpsUrl(item.logo_url, `Logo URL for ${item.team}`);
      if (!logoCheck.ok || !logoCheck.value) {
        showAdminSiteError(logoCheck.error || `Invalid logo URL for ${item.team}.`);
        return;
      }
      teamLogos.push({
        team: item.team.slice(0, 60),
        logo_url: logoCheck.value,
      });
    }

    const rawSocials = readAdminListRows(adminSiteRefs.socialsListEl);
    const socialLinks = [];
    for (const item of rawSocials) {
      if (!item.label || !item.url) {
        showAdminSiteError('Every social link needs both a Label and an https:// URL.');
        return;
      }
      const urlCheck = normalizeSafeHttpsUrl(item.url, item.label);
      if (!urlCheck.ok || !urlCheck.value) {
        showAdminSiteError(urlCheck.error || `Invalid URL for ${item.label}.`);
        return;
      }
      socialLinks.push({
        label: item.label.slice(0, 50),
        url: urlCheck.value,
      });
    }

    const rawContacts = readAdminListRows(adminSiteRefs.contactsListEl);
    const contactItems = [];
    for (const item of rawContacts) {
      if (!item.value) {
        showAdminSiteError('Every contact row needs a Value.');
        return;
      }
      contactItems.push({
        label: (item.label || '').slice(0, 40),
        value: item.value.slice(0, 140),
      });
    }

    const payload = {
      id: 1,
      event_kicker:
        adminSiteRefs.eventKickerInput.value.trim() || DEFAULT_SITE_SETTINGS.event_kicker,
      event_title:
        adminSiteRefs.eventTitleInput.value.trim() || DEFAULT_SITE_SETTINGS.event_title,
      event_subtitle:
        adminSiteRefs.eventSubtitleInput.value.trim() || DEFAULT_SITE_SETTINGS.event_subtitle,
      event_date: adminSiteRefs.eventDateInput.value.trim() || DEFAULT_SITE_SETTINGS.event_date,
      event_time: adminSiteRefs.eventTimeInput.value.trim() || DEFAULT_SITE_SETTINGS.event_time,
      prize_pool: adminSiteRefs.prizePoolInput.value.trim() || DEFAULT_SITE_SETTINGS.prize_pool,
      entry_fee_text:
        adminSiteRefs.entryFeeInput.value.trim() || DEFAULT_SITE_SETTINGS.entry_fee_text,
      venue_name: venueName,
      venue_address: adminSiteRefs.venueAddressInput.value.trim(),
      map_url: mapUrlCheck.value,
      registration_url: regUrlCheck.value,
      footer_note: adminSiteRefs.footerNoteInput.value.trim() || DEFAULT_SITE_SETTINGS.footer_note,
      organizers,
      team_logos: teamLogos,
      social_links: socialLinks,
      contact_items: contactItems,
    };

    showAdminSiteError('');
    setAdminSiteStatus('Saving site settings…');
    isSavingSite = true;
    syncAdminSiteInputs(latestSiteSettings, { rebuildLists: false });

    try {
      const { data, error } = await supabaseClient
        .from('site_settings')
        .upsert(payload, { onConflict: 'id' })
        .select(SITE_SETTINGS_COLUMNS)
        .single();

      if (error) {
        showAdminSiteError(error.message || 'Unable to save site settings.');
        setAdminSiteStatus('');
        return;
      }

      adminSiteRefs.isDirty = false;
      renderSiteSettings(data);
      syncAdminSiteInputs(data, { rebuildLists: true });
      setAdminSiteStatus('Site settings saved and live.');
    } catch (err) {
      showAdminSiteError((err && err.message) || 'Unable to save site settings.');
      setAdminSiteStatus('');
    } finally {
      isSavingSite = false;
      syncAdminSiteInputs(latestSiteSettings, { rebuildLists: false });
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
        stopTrackingAndTimers();
        teardownRealtime();
        unmountMemberView();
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

    stopTrackingAndTimers();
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

    const protectedSet = new Set(
      [loadingView, authView, nonMemberView, unauthorizedView, errorView].filter(Boolean)
    );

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
            if (
              currentView !== 'member' ||
              ((PAGE_MODE === 'admin' || PAGE_MODE === 'history') && currentRole !== 'admin') ||
              m.target.hidden ||
              m.target.hasAttribute('style')
            ) {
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

          if (memberRefs && memberRefs.adminLinkEl && m.target === memberRefs.adminLinkEl) {
            if (currentRole !== 'admin') {
              triggerLocalLockdown();
              return;
            }
          }

          if (memberRefs && memberRefs.historyLinkEl && m.target === memberRefs.historyLinkEl) {
            if (currentRole !== 'admin') {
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

          if (adminSiteRefs && m.target === adminSiteRefs.card) {
            if (currentRole !== 'admin' || m.target.hidden || m.target.hasAttribute('style')) {
              triggerLocalLockdown();
              return;
            }
          }
        }

        if (m.type === 'childList') {
          if (
            (m.target === nonMemberView && currentView === 'nonMember') ||
            (unauthorizedView && m.target === unauthorizedView && currentView === 'unauthorized')
          ) {
            triggerLocalLockdown();
            return;
          }

          if (m.target === appEl) {
            const allowedNodes = new Set(
              [
                loadingView,
                authView,
                nonMemberView,
                unauthorizedView,
                errorView,
                memberTpl,
                adminHubTpl,
                adminSiteTpl,
              ].filter(Boolean)
            );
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
                (unauthorizedView && node === unauthorizedView) ||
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
                (node.id === 'admin-hub-card' ||
                  node.id === 'admin-hub-form' ||
                  node.id === 'admin-site-card' ||
                  node.id === 'admin-site-form') &&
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
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'site_settings' },
        (payload) => {
          if (currentView !== 'member' || isLockedDown) return;
          if ((payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') && payload.new) {
            renderSiteSettings(payload.new);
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
      (currentView === 'member' ||
        currentView === 'nonMember' ||
        currentView === 'unauthorized')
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

      if ((PAGE_MODE === 'admin' || PAGE_MODE === 'history') && roleText !== 'admin') {
        currentRole = null;
        showView('unauthorized');
        return;
      }

      const wasSameMemberRole =
        currentView === 'member' && currentRole === roleText && Boolean(memberRefs);

      currentRole = roleText;

      if (!wasSameMemberRole) {
        lastMountFromSkeleton = currentView === 'loading';
        showView('member');
        currentRole = roleText;
        mountMemberView(roleText, session.user?.email || '');
        if (window.ViewerTracker) {
          stopViewerTracker = window.ViewerTracker.start(
            supabaseClient,
            PAGE_MODE,
            () => !isLockedDown && currentView === 'member'
          );
        }
        ensureRealtimeSubscribed();
        await Promise.all([
          PAGE_MODE === 'schedule' || PAGE_MODE === 'history'
            ? Promise.resolve()
            : fetchLatestMatch(),
          fetchSiteSettings(),
          PAGE_MODE === 'history' ? fetchHistoryData() : Promise.resolve(),
        ]);
        if (PAGE_MODE === 'history' && !historyRefreshTimer) {
          historyRefreshTimer = window.setInterval(() => {
            if (document.visibilityState === 'visible' && currentView === 'member' && !isLockedDown) {
              fetchHistoryData();
            }
          }, 20000);
        }
      } else {
        renderStream(latestMatch);
        renderSiteSettings(latestSiteSettings || DEFAULT_SITE_SETTINGS);
        syncAdminHubInputs(latestMatch);
        if (PAGE_MODE === 'history') {
          fetchHistoryData();
        }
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
  if (unauthSignOutBtn) {
    unauthSignOutBtn.addEventListener('click', () =>
      handleSignOut(unauthSignOutBtn)
    );
  }
  errorSignOutBtn.addEventListener('click', () => handleSignOut(errorSignOutBtn));
  retryRoleBtn.addEventListener('click', () =>
    evaluateSession(activeSession, { force: true })
  );

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentView === 'member' && !isLockedDown) {
      if (PAGE_MODE !== 'schedule' && PAGE_MODE !== 'history') {
        fetchLatestMatch();
      }
      fetchSiteSettings();
      if (PAGE_MODE === 'history') {
        fetchHistoryData();
      }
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
