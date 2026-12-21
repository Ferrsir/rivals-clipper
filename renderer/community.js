// Community tab: welcome/sign-in, account creation, feed, leaderboards, Clip of the Day, sharing and account.
// Self-contained: it injects its own tab and section, talks only to window.communityBridge ("community:" IPC channels,
// all rules enforced in the main process and on the server), and does nothing unless the main process says the
// community is enabled for this build (beta + a server URL).
(async () => {
  const bridge = window.communityBridge;
  if (!bridge) return;
  let state;
  try { if (!await bridge.invoke('community:enabled')) return; } catch { return; }
  const nav = document.querySelector('nav.sidebar');
  const settingsTab = document.querySelector('.tab[data-tab="settings"]');
  const settingsView = document.getElementById('tab-settings');
  if (!nav || !settingsTab || !settingsView) return;

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k in n && k !== 'list' && k !== 'form') n[k] = v; else n.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== undefined && kid !== null && kid !== false) n.append(kid);
    return n;
  };
  const when = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const mb = (b) => Math.round(b / 1048576);
  const gb = (b) => (b / 1073741824).toFixed(b >= 10 * 1073741824 ? 0 : 1);
  const PROVIDER_LABEL = { discord: 'Discord', google: 'Google' };
  const providerLabel = (p) => PROVIDER_LABEL[p] || p[0].toUpperCase() + p.slice(1);
  const clean = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  // ---------- tab + section ----------
  const tabBtn = el('button', { class: 'tab', type: 'button', title: 'Community', 'aria-controls': 'tab-community' });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', '#i-user'); svg.append(use);
  tabBtn.dataset.tab = 'community';
  tabBtn.append(svg, el('span', { text: 'Community' }));
  settingsTab.before(tabBtn);
  const view = el('section', { id: 'tab-community', class: 'view hidden community-view', 'aria-label': 'Community' });
  settingsView.after(view);
  if (typeof PAGES !== 'undefined') PAGES.community = ['Community', 'Private beta'];
  tabBtn.addEventListener('click', () => { if (typeof showTab === 'function') showTab('community'); void refresh(); });

  // ---------- shared pieces ----------
  const status = el('p', { class: 'community-status', role: 'status', 'aria-live': 'polite' });
  const alertBox = el('div', { class: 'community-alert hidden', role: 'alert' });
  const say = (m) => { status.textContent = m || ''; };
  const fail = (m) => {
    alertBox.textContent = m || '';
    alertBox.classList.toggle('hidden', !m);
    if (m) alertBox.scrollIntoView({ block: 'nearest' });
  };
  const call = async (ch, ...a) => {
    try { fail(''); return await bridge.invoke(ch, ...a); }
    catch (e) {
      const m = clean(e);
      if (/Finish creating your account/.test(m)) { await refresh(); return undefined; }
      fail(m); return undefined;
    }
  };
  let flash = ''; // a message that survives the next full render (e.g. "deletion scheduled")
  let sub = 'feed';
  let openClip = null; // clip id shown in the detail view
  const feedState = { sort: 'new', hero: '' };
  const boardState = { scope: 'week', by: 'votes', hero: '' };

  function betaBadge() {
    const e = state.entitlements;
    if (!e || !e.beta) return null;
    const list = e.proCandidatesUnlocked;
    return el('details', { class: 'community-beta' },
      el('summary', { text: 'Private beta · all Pro features unlocked' }),
      el('p', { class: 'community-note', text: 'All available Pro tools are free during this beta. AI editing requires your own provider account.' }),
      el('ul', { class: 'community-feature-list' }, list.map((f) => el('li', {}, el('strong', { text: f.label }), el('span', { class: 'community-note', text: ` · ${f.description}` })))),
      el('p', { class: 'community-note', text: 'Not built yet · Batch creation, usage tiers and advanced creator analytics.' }));
  }

  const focusHeading = () => { const h = view.querySelector('h2'); if (h) { h.tabIndex = -1; h.focus(); } };

  // ---------- welcome / sign in ----------
  function welcome() {
    const providers = state.providers || [];
    const info = state.info || {};
    const box = el('div', { class: 'community-welcome' },
      el('h2', { text: 'Share your best plays with friends' }),
      el('p', { class: 'community-lead', text: 'A SixStack account lets you publish clips, watch friends\' clips, react, comment and vote for Clip of the Day. You can record and edit without an account. Clips stay on your PC unless you publish them or turn on auto-share.' }),
      betaBadge(),
      el('div', { class: 'community-two' },
        el('div', { class: 'community-card' }, el('h3', { text: 'Shared when you choose' }),
          el('ul', {}, ['A copy of each clip you publish (game audio only, never your microphone)', 'Its title, hero, Finals and Assists, and a thumbnail', 'Your display name']
            .map((t) => el('li', { text: t })))),
        el('div', { class: 'community-card' }, el('h3', { text: 'Stays on your PC' }),
          el('ul', {}, ['Your clip library and original files', 'Scores, AI tags and match data', 'Your microphone', 'Anything you do not publish'].map((t) => el('li', { text: t }))))));
    const disclosure = box.querySelector('.community-two');
    if (flash) box.append(el('p', { class: 'community-ok', role: 'status', text: flash }));
    if (state.online === false) {
      box.append(el('div', { class: 'community-alert', role: 'alert' },
        el('p', { text: 'The community server is not reachable right now. Your clips are unaffected; try again in a moment.' }),
        el('button', { type: 'button', text: 'Retry', onclick: () => refresh() })));
    } else if (!providers.length) {
      box.append(el('p', { class: 'community-note', text: 'Sign-in is unavailable. The beta owner needs to configure Discord or Google.' }), el('button', { type: 'button', text: 'Retry', onclick: () => refresh() }));
    } else {
      box.append(el('div', { class: 'community-signin' },
        providers.map((p) => el('button', { type: 'button', class: 'community-primary community-provider', 'data-provider': p, text: `Continue with ${providerLabel(p)}`, onclick: () => signIn(p) }))));
    }
    box.append(
      el('p', { class: 'community-note' }, 'We never see or store your password. Your provider sends an account ID and may send a verified email. Both stay private.'),
      el('p', { class: 'community-note' }, 'Invited friends only. Read the ',
        el('a', { href: info.termsUrl || state.serverUrl + '/terms', target: '_blank', rel: 'noopener noreferrer', text: 'Terms' }), ' and ',
        el('a', { href: info.privacyUrl || state.serverUrl + '/privacy', target: '_blank', rel: 'noopener noreferrer', text: 'Privacy summary' }), '. You must be ', String((state.limits || {}).minAge || 13), ' or older. SixStack is not affiliated with NetEase or Marvel.'));
    box.append(disclosure);
    return box;
  }

  async function signIn(provider) {
    flash = ''; say(`Finish signing in with ${providerLabel(provider)} in your browser, then come back here.`);
    for (const b of view.querySelectorAll('.community-provider')) b.disabled = true;
    const r = await call('community:signIn', provider);
    say('');
    if (r && r.restored) flash = 'Welcome back. Your scheduled account deletion was cancelled.';
    await refresh();
    if (!r) for (const b of view.querySelectorAll('.community-provider')) b.disabled = false;
    if (!r) view.querySelector('.community-provider')?.focus({ preventScroll: true });
  }

  // ---------- first-time account creation ----------
  function setupForm() {
    const a = state.account || {};
    const lim = state.limits || {};
    const info = state.info || {};
    const name = el('input', { type: 'text', id: 'cNewName', maxLength: 24, autocomplete: 'off', spellcheck: false, value: a.displayName || '', 'aria-describedby': 'cNameHelp' });
    const nameHelp = el('p', { id: 'cNameHelp', class: 'community-note', role: 'status', 'aria-live': 'polite', text: '3-24 letters, numbers, dot, dash or underscore. This is shown on your clips and comments.' });
    const game = el('input', { type: 'text', id: 'cGameName', maxLength: 40, autocomplete: 'off', placeholder: 'Optional' });
    const age = el('input', { type: 'checkbox', id: 'cAge' });
    const terms = el('input', { type: 'checkbox', id: 'cTerms' });
    const priv = el('input', { type: 'checkbox', id: 'cPriv' });
    const go = el('button', { type: 'button', class: 'community-primary', text: 'Create my account', disabled: true });
    let nameOk = false, timer;
    const update = () => { go.disabled = !(nameOk && age.checked && terms.checked && priv.checked); };
    const check = () => {
      clearTimeout(timer); nameOk = false; update();
      const v = name.value.trim();
      name.setAttribute('aria-invalid', 'false');
      if (!/^[A-Za-z0-9_.-]{3,24}$/.test(v)) { nameHelp.textContent = v ? 'Use 3-24 letters, numbers, dot, dash or underscore.' : 'Choose a display name.'; name.setAttribute('aria-invalid', v ? 'true' : 'false'); return; }
      nameHelp.textContent = 'Checking…';
      timer = setTimeout(async () => {
        const r = await call('community:nameAvailable', v);
        if (name.value.trim() !== v || !r) return;
        nameOk = r.available;
        nameHelp.textContent = r.available ? `${v} is available.` : r.problem || 'Not available.';
        name.setAttribute('aria-invalid', String(!r.available));
        update();
      }, 300);
    };
    name.addEventListener('input', check);
    for (const c of [age, terms, priv]) c.addEventListener('change', update);
    go.addEventListener('click', async () => {
      go.disabled = true; say('Creating your account…');
      const r = await call('community:setup', { displayName: name.value.trim(), gameUsername: game.value.trim(), ageConfirmed: age.checked, acceptTerms: terms.checked, acceptPrivacy: priv.checked });
      say('');
      if (r) { flash = ''; await refresh(); } else update();
    });
    if (name.value) queueMicrotask(check);
    return el('div', { class: 'community-setup' },
      el('h2', { text: 'Create your SixStack account' }),
      el('p', { class: 'community-lead', text: `You are signed in${a.provider ? ' with ' + providerLabel(a.provider) : ''}. One last step: choose how you appear to other people.` }),
      el('div', { class: 'community-field' }, el('label', { for: 'cNewName', text: 'Display name' }), name, nameHelp),
      el('div', { class: 'community-field' }, el('label', { for: 'cGameName', text: 'Marvel Rivals username (optional)' }), game,
        el('p', { class: 'community-note', text: 'If entered, this is saved privately on the community server. Leave blank to skip.' })),
      el('label', { class: 'check community-check' }, age, el('span', { text: `I am ${lim.minAge || 13} or older.` })),
      el('label', { class: 'check community-check' }, terms, el('span', {}, 'I accept the ', el('a', { href: info.termsUrl || state.serverUrl + '/terms', target: '_blank', rel: 'noopener noreferrer', text: 'Terms' }), '.')),
      el('label', { class: 'check community-check' }, priv, el('span', {}, 'I have read the ', el('a', { href: info.privacyUrl || state.serverUrl + '/privacy', target: '_blank', rel: 'noopener noreferrer', text: 'Privacy summary' }), '. I agree to show my display name on clips and comments and save my optional username privately.')),
      el('div', { class: 'community-row' }, go,
        el('button', { type: 'button', class: 'link', text: 'Sign out instead', onclick: async () => { await call('community:signOut'); await refresh(); } })));
  }

  // ---------- cards ----------
  const SVGNS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    heart: ['M12 21s-7.5-4.8-9.6-9.6A5.4 5.4 0 0 1 12 5.9a5.4 5.4 0 0 1 9.6 5.5C19.5 16.2 12 21 12 21z'],
    comment: ['M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z'],
    share: ['M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7', 'M16 6l-4-4-4 4', 'M12 2v13'],
    vote: ['M12 2.5l3.1 6.2 6.9 1-5 4.9 1.2 6.8L12 18l-6.2 3.4 1.2-6.8-5-4.9 6.9-1z'],
    more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
    play: ['M8 5v14l11-7z'],
    volume: ['M11 5L6 9H2v6h4l5 4V5z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M19 5a10 10 0 0 1 0 14'],
    muted: ['M11 5L6 9H2v6h4l5 4V5z', 'M23 9l-6 6', 'M17 9l6 6'],
    close: ['M6 6l12 12', 'M18 6L6 18'],
    back: ['M15 5l-7 7 7 7'],
  };
  const icon = (name) => {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'cf-ico');
    for (const d of ICONS[name]) { const p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', d); s.append(p); }
    return s;
  };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const countsOf = (c) => [c.finals ? plural(c.finals, 'Final', 'Finals') : '', c.assists ? plural(c.assists, 'Assist', 'Assists') : ''].filter(Boolean).join(' · ');
  const timeAgo = (t) => {
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
    return when(t);
  };

  function card(c, onOpen) {
    const s = c.stats || { views: 0, votes: 0, comments: 0 };
    const img = el('img', { src: c.thumbUrl || '', alt: '', loading: 'lazy' });
    img.addEventListener('error', () => img.classList.add('broken'));
    return el('button', { type: 'button', class: 'community-clipcard', 'aria-label': `${c.title}, by ${c.owner.displayName}`, onclick: () => onOpen(c) },
      img,
      el('span', { class: 'community-clipbody' },
        el('span', { class: 'community-cliptitle', text: c.title }),
        el('span', { class: 'community-note', text: [c.owner.displayName, c.hero, countsOf(c)].filter(Boolean).join(' · ') }),
        el('span', { class: 'community-note', text: `${s.views} views · ${s.votes} votes · ${s.comments} comments` })));
  }

  const VOTE_REASON = {
    account_too_new: 'Your vote is saved. Accounts count toward Clip of the Day after a few days.',
    velocity: 'Your vote is saved, but this clip is getting votes unusually fast so it is not counted right now.',
  };

  // ---------- the vertical clip feed (one clip at a time) ----------
  const MUTE_KEY = 'sixstack.community.muted';
  const mutedPref = () => { try { return localStorage.getItem(MUTE_KEY) !== '0'; } catch { return true; } };
  const setMutedPref = (m) => { try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* choice just isn't remembered */ } };
  const reducedMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const reported = new Map(); // `${accountId}\0${clipId}` -> seconds already counted, so watch time is per account
  const VIEW_AFTER = 2, VIEW_FULL = 5;
  let current = null; // the live feed/clip viewer, so only one set of videos ever exists
  let lastAccountId = null;

  /**
   * One full-height slide per clip; scroll-snap does the swiping. Only the current clip and the next one have a <video>
   * (the next preloads); everything else is a poster image, and far-away posters are released.
   */
  function viewer({ bar = [], load, single = false, emptyText = '', onBlock }) {
    if (current) current.destroy();
    const root = el('div', { class: 'cf' + (single ? ' cf-single' : '') });
    const barEl = el('div', { class: 'cf-bar' }, bar);
    const scroller = el('div', { class: 'cf-scroller', role: 'feed', 'aria-label': 'Community clips', tabindex: '-1' });
    const emptyEl = el('p', { class: 'cf-empty hidden', text: emptyText });
    const loadingEl = el('p', { class: 'cf-empty', text: 'Loading clips…' });
    const toastEl = el('p', { class: 'cf-toast', role: 'status', 'aria-live': 'polite' });
    const sheetBody = el('div', { class: 'cf-sheet-body' });
    const sheetTitle = el('h3', { text: 'Comments' });
    const sheetClose = el('button', { type: 'button', class: 'cf-sheet-close', 'aria-label': 'Close comments', onclick: () => closeSheet() }, icon('close'));
    const sheet = el('aside', { class: 'cf-sheet hidden', role: 'dialog', 'aria-label': 'Comments', 'aria-modal': 'false' }, el('div', { class: 'cf-sheet-head' }, sheetTitle, sheetClose), sheetBody);
    root.append(barEl, scroller, loadingEl, emptyEl, sheet, toastEl);

    const slides = [];
    let active = -1, cursor, loading = false, done = false, gen = 0, sheetFor = null, sheetOpener = null, dead = false, toastTimer;
    const me = () => state.account && state.account.id;
    const toast = (m) => { toastEl.textContent = m; toastEl.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('on'), 2200); };

    // ----- video lifecycle -----
    function report(s, seconds) {
      const acct = me();
      const id = s.c.id;
      if (!acct || s.c.owner.id === acct) return;
      const key = `${acct}\u0000${id}`;
      const want = seconds >= VIEW_FULL ? VIEW_FULL : seconds >= VIEW_AFTER ? VIEW_AFTER : 0;
      if (!want || (reported.get(key) || 0) >= want) return;
      reported.set(key, want);
      void bridge.invoke('community:view', id, want).catch(() => { if (reported.get(key) === want) reported.set(key, want === VIEW_FULL ? VIEW_AFTER : 0); });
    }
    function mount(s) {
      if (s.video || dead) return;
      const v = el('video', { class: 'cf-video', playsInline: true, loop: true, preload: 'auto', 'aria-label': s.c.title });
      v.muted = mutedPref();
      v.src = s.c.mediaUrl || '';
      v.addEventListener('playing', () => { s.el.classList.add('ready'); s.el.classList.remove('paused'); });
      v.addEventListener('pause', () => { if (s === slides[active]) s.el.classList.add('paused'); });
      v.addEventListener('timeupdate', () => {
        if (v.duration) s.bar.style.width = `${Math.min(100, (v.currentTime / v.duration) * 100)}%`;
        let seconds = 0;
        for (let i = 0; i < v.played.length; i++) seconds += v.played.end(i) - v.played.start(i); // seeking to the end doesn't count
        if (s === slides[active]) report(s, seconds);
      });
      v.addEventListener('error', async () => {
        if (!v.src || s.retried || dead) { s.el.classList.add('failed'); return; }
        s.retried = true; // signed links expire: ask for fresh ones once
        const fresh = await bridge.invoke('community:clip', s.c.id).catch(() => null);
        if (fresh && fresh.mediaUrl && s.video === v) { s.c = { ...s.c, mediaUrl: fresh.mediaUrl, thumbUrl: fresh.thumbUrl }; v.src = fresh.mediaUrl; if (s === slides[active]) play(s); } else s.el.classList.add('failed');
      });
      s.stage.insertBefore(v, s.poster.nextSibling);
      s.video = v;
    }
    function unmount(s) {
      const v = s.video;
      if (!v) return;
      v.pause(); v.removeAttribute('src'); v.load(); v.remove();
      s.video = null; s.retried = false; s.el.classList.remove('ready', 'paused');
    }
    function play(s) {
      const v = s.video;
      if (!v || dead || view.classList.contains('hidden')) return;
      v.muted = mutedPref();
      const p = v.play();
      if (p && p.catch) p.catch(() => { if (!v.muted) { v.muted = true; syncMute(); void v.play().catch(() => undefined); } });
      syncMute();
    }
    function syncMute() {
      const v = slides[active] && slides[active].video;
      const m = v ? v.muted : mutedPref();
      for (const s of slides) { s.mute.setAttribute('aria-pressed', String(!m)); s.mute.setAttribute('aria-label', m ? 'Unmute' : 'Mute'); s.mute.replaceChildren(icon(m ? 'muted' : 'volume')); }
    }
    function setActive(i) {
      if (i === active || !slides[i] || dead) return;
      active = i;
      closeSheet(false);
      slides.forEach((s, j) => {
        if (Math.abs(j - i) <= 1) { mount(s); if (s.poster.dataset.src && !s.poster.src) s.poster.src = s.poster.dataset.src; }
        else { unmount(s); if (Math.abs(j - i) > 6 && s.poster.getAttribute('src')) s.poster.removeAttribute('src'); }
        if (Math.abs(j - i) <= 6 && !s.poster.getAttribute('src') && s.poster.dataset.src) s.poster.src = s.poster.dataset.src;
        s.el.classList.toggle('current', j === i);
        if (j !== i && s.video) s.video.pause();
      });
      play(slides[i]);
      if (!single && !done && i >= slides.length - 4) void more();
    }

    // ----- one slide -----
    function makeSlide(c) {
      const s = { c, video: null };
      s.poster = el('img', { class: 'cf-poster', alt: '', draggable: false });
      s.poster.dataset.src = c.thumbUrl || '';
      if (c.thumbUrl) s.poster.src = c.thumbUrl;
      s.poster.addEventListener('error', () => s.poster.classList.add('broken'));
      s.bar = el('i', {});
      s.mute = el('button', { type: 'button', class: 'cf-mute', 'aria-label': 'Unmute', onclick: toggleMute });
      s.stage = el('div', { class: 'cf-stage', onclick: (e) => { if (e.target.closest('button, a, select, input')) return; togglePlay(s); } }, s.poster, el('span', { class: 'cf-paused', 'aria-hidden': 'true' }, icon('play')), el('p', { class: 'cf-fail', text: 'This clip could not be loaded.' }));
      const mine = c.owner.id === me();
      // rail
      const act = (cls, name, ico, caption) => {
        const count = el('span', { class: 'cf-count' });
        const b = el('button', { type: 'button', class: `cf-btn ${cls}`, 'aria-label': name }, icon(ico), count, caption ? el('span', { class: 'cf-cap', text: caption }) : null);
        return { b, count };
      };
      s.like = act('cf-like', 'Like', 'heart');
      s.cm = act('cf-comments', 'Comments', 'comment');
      s.share = act('cf-share', 'Share', 'share', 'Share');
      s.vote = act('cf-vote', 'Vote for Clip of the Day', 'vote', 'Vote');
      s.moreBtn = act('cf-more', 'More actions', 'more');
      s.rx = el('div', { class: 'cf-rx', role: 'group', 'aria-label': 'Reactions' });
      s.like.b.onclick = async () => {
        const liked = s.like.b.getAttribute('aria-pressed') === 'true';
        const out = await call('community:like', s.c.id, !liked);
        if (out) { s.c = { ...s.c, stats: out.stats }; paint(s); }
      };
      s.cm.b.onclick = () => { if (sheetFor === s) closeSheet(); else void openSheet(s); };
      s.share.b.onclick = () => void copyLink(s);
      s.vote.b.onclick = async () => {
        const r = await call('community:vote', s.c.id);
        if (!r) return;
        toast(r.counted === false ? (VOTE_REASON[r.reason] || 'Saved.') : `Vote counted. ${r.votesLeftToday} left today.`);
        const fresh = await call('community:clip', s.c.id); if (fresh) { s.c = { ...s.c, stats: fresh.stats }; paint(s); }
      };
      s.moreBtn.b.onclick = () => toggleMenu(s);
      s.menu = el('div', { class: 'cf-menu hidden', role: 'dialog', 'aria-label': 'More actions' });
      const rail = el('div', { class: 'cf-rail' }, s.like.b, s.cm.b, s.share.b, s.vote.b, s.moreBtn.b);
      s.title = el('h3', { class: 'cf-title', text: c.title });
      s.meta = el('p', { class: 'cf-meta' },
        el('span', { class: 'cf-by', text: `@${c.owner.displayName}` }),
        c.hero ? el('span', { class: 'cf-hero', text: c.hero }) : null,
        countsOf(c) ? el('span', { class: 'cf-counts', text: countsOf(c) }) : null,
        c.publishedAt || c.createdAt ? el('span', { class: 'cf-ago', text: timeAgo(c.publishedAt || c.createdAt) }) : null,
        el('span', { class: 'cf-views' }));
      s.el = el('section', { class: 'cf-slide', 'aria-roledescription': 'clip', 'aria-label': c.title, 'data-clip': c.id },
        s.stage, s.mute, el('div', { class: 'cf-overlay' }, s.title, s.meta), el('div', { class: 'cf-side' }, rail, s.rx), s.menu, el('div', { class: 'cf-progress', 'aria-hidden': 'true' }, s.bar));
      paint(s);
      return s;
    }
    function paint(s) {
      const c = s.c, st = c.stats || { views: 0, votes: 0, comments: 0, likes: 0, reactions: {} };
      const v = st.viewer || {};
      s.like.b.setAttribute('aria-pressed', String(!!v.liked)); s.like.count.textContent = String(st.likes || 0);
      s.cm.count.textContent = String(st.comments || 0);
      s.vote.count.textContent = String(st.votes || 0);
      s.vote.b.setAttribute('aria-pressed', String(!!v.voted));
      const mine = c.owner.id === me();
      s.vote.b.disabled = mine || !!v.voted || c.visibility !== 'public';
      s.vote.b.title = mine ? 'You cannot vote for your own clip' : v.voted ? 'You voted for this clip' : 'Vote for Clip of the Day (one vote per clip, 3 a day)';
      s.vote.b.setAttribute('aria-label', v.voted ? 'Voted for Clip of the Day' : 'Vote for Clip of the Day');
      s.meta.querySelector('.cf-views').textContent = `${st.views || 0} views`;
      s.rx.replaceChildren(...state.reactions.map((r) => el('button', { type: 'button', class: 'community-react', 'data-kind': r.kind, 'aria-pressed': String(v.reaction === r.kind), onclick: async () => {
        const out = await call('community:react', c.id, v.reaction === r.kind ? null : r.kind);
        if (out) { s.c = { ...s.c, stats: out.stats }; paint(s); }
      } }, r.label, el('b', { text: String((st.reactions || {})[r.kind] || 0) }))));
    }
    function togglePlay(s) {
      const v = s.video; if (!v) return;
      if (v.paused) play(s); else v.pause();
    }
    function toggleMute() {
      const m = !(slides[active] && slides[active].video ? slides[active].video.muted : mutedPref());
      setMutedPref(m);
      for (const s of slides) if (s.video) s.video.muted = m;
      syncMute();
      if (slides[active] && slides[active].video && slides[active].video.paused) play(slides[active]);
    }
    async function copyLink(s) {
      const url = s.c.pageUrl;
      let ok = false;
      try { await navigator.clipboard.writeText(url); ok = true; } catch { /* fall through */ }
      if (!ok) {
        const ta = el('textarea', { value: url, readOnly: true, class: 'cf-offscreen', 'aria-hidden': 'true', tabIndex: -1 });
        root.append(ta); ta.select(); try { ok = document.execCommand('copy'); } catch { ok = false; } ta.remove();
      }
      toast(ok ? 'Link copied' : `Copy this link: ${url}`);
    }

    // ----- more menu: report and block -----
    function toggleMenu(s) {
      const open = s.menu.classList.contains('hidden');
      for (const o of slides) o.menu.classList.add('hidden');
      if (!open) return;
      const c = s.c, mine = c.owner.id === me();
      s.menu.replaceChildren();
      if (mine) { s.menu.append(el('p', { class: 'community-note', text: 'This is your clip. Rename or remove it from My clips.' })); }
      else {
        const reason = el('select', { 'aria-label': 'Report reason' }, ['spam', 'harassment', 'cheating', 'copyright', 'nsfw', 'doxxing', 'other'].map((r) => el('option', { value: r, text: r })));
        const note = el('input', { type: 'text', maxLength: 200, placeholder: 'Optional note', 'aria-label': 'Report note' });
        s.menu.append(el('h4', { text: 'Report this clip' }), reason, note,
          el('div', { class: 'community-row' },
            el('button', { type: 'button', text: 'Send report', onclick: async () => { const r = await call('community:report', { targetType: 'clip', targetId: c.id, reason: reason.value, note: note.value }); if (r) { s.menu.classList.add('hidden'); toast('Thanks. Your report was sent.'); } } }),
            el('button', { type: 'button', class: 'link', text: `Block ${c.owner.displayName}`, onclick: async () => {
              if (!await call('community:block', c.owner.id)) return;
              s.menu.classList.add('hidden');
              const msg = `${c.owner.displayName} is blocked. Their clips and comments are hidden from you.`;
              if (onBlock) { onBlock(c, msg); return; }
              toast(msg);
              await reset();
            } })));
      }
      s.menu.classList.remove('hidden');
    }

    // ----- comments sheet -----
    async function openSheet(s) {
      sheetFor = s; sheetOpener = s.cm.b;
      sheetTitle.textContent = `Comments · ${s.c.title}`;
      sheetBody.replaceChildren(el('p', { class: 'community-note', text: 'Loading…' }));
      sheet.classList.remove('hidden'); root.classList.add('sheet-open');
      s.cm.b.setAttribute('aria-pressed', 'true');
      const sec = await commentsSection(s.c, s.c.owner.id === me(), (delta) => {
        const st = { ...(s.c.stats || {}) }; st.comments = Math.max(0, (st.comments || 0) + delta); s.c = { ...s.c, stats: st }; paint(s);
      });
      if (sheetFor !== s) return;
      sheetBody.replaceChildren(sec);
      sheetClose.focus({ preventScroll: true });
    }
    function closeSheet(focus = true) {
      if (!sheetFor) return;
      const opener = sheetOpener; sheetFor.cm.b.setAttribute('aria-pressed', 'false');
      sheetFor = null; sheetOpener = null;
      sheet.classList.add('hidden'); root.classList.remove('sheet-open');
      if (focus && opener && opener.isConnected) opener.focus({ preventScroll: true });
    }

    // ----- paging -----
    function add(list) {
      for (const c of list) {
        if (slides.some((s) => s.c.id === c.id)) continue;
        const s = makeSlide(c);
        s.el.dataset.i = String(slides.length);
        slides.push(s); scroller.append(s.el); io.observe(s.el);
      }
    }
    async function more() {
      if (loading || done || dead) return;
      loading = true; const mine = gen;
      const r = await load(cursor);
      if (mine !== gen || dead) return;
      loading = false;
      loadingEl.classList.add('hidden');
      if (!r) { done = true; emptyEl.classList.toggle('hidden', slides.length > 0); return; }
      add(r.clips);
      cursor = r.nextCursor; done = !cursor;
      emptyEl.classList.toggle('hidden', slides.length > 0);
      if (slides.length && active < 0) { scroller.scrollTop = 0; }
    }
    async function reset() {
      gen++; cursor = undefined; loading = false; done = false; active = -1; closeSheet(false);
      for (const s of slides) { io.unobserve(s.el); unmount(s); }
      slides.length = 0; scroller.replaceChildren(); emptyEl.classList.add('hidden'); loadingEl.classList.remove('hidden');
      await more();
    }

    // ----- navigation: scroll-snap does the swipe; keys and the wheel step one clip -----
    const io = new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting && e.intersectionRatio >= 0.6) setActive(Number(e.target.dataset.i));
    }, { root: scroller, threshold: [0.6] });
    function go(d) {
      const i = Math.max(0, Math.min(slides.length - 1, (active < 0 ? 0 : active) + d));
      if (i === active) { if (d > 0 && !done) void more(); return; }
      slides[i].el.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
    let lastWheel = 0, lastGo = 0;
    root.addEventListener('wheel', (e) => {
      if (e.target.closest('.cf-sheet, .cf-menu, select, textarea')) return; // those scroll normally
      if (e.ctrlKey) return;
      e.preventDefault();
      const t = performance.now(), fresh = t - lastWheel > 180; lastWheel = t;
      if (Math.abs(e.deltaY) < 4 || !fresh || t - lastGo < 420) return; // one step per wheel gesture, trackpad inertia included
      lastGo = t; go(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    function key(e) {
      const k = e.key;
      if (k === 'ArrowDown' || k === 'PageDown' || k === 'j' || k === 'J') go(1);
      else if (k === 'ArrowUp' || k === 'PageUp' || k === 'k' || k === 'K') go(-1);
      else if (k === 'Home') go(-slides.length);
      else if (k === 'End') go(slides.length);
      else if (k === 'm' || k === 'M') toggleMute();
      else if ((k === ' ' || k === 'Spacebar') && !e.target.closest('button, a, summary')) { if (slides[active]) togglePlay(slides[active]); }
      else if (k === 'Escape') { if (sheetFor) closeSheet(); else for (const s of slides) s.menu.classList.add('hidden'); }
      else return;
      e.preventDefault();
    }
    function sync() { // the tab was hidden or shown again
      const s = slides[active]; if (!s || !s.video) return;
      if (view.classList.contains('hidden') || document.hidden) s.video.pause(); else play(s);
    }
    function destroy() {
      dead = true; gen++; io.disconnect(); clearTimeout(toastTimer);
      for (const s of slides) unmount(s);
      slides.length = 0;
      if (current === api) current = null;
    }
    const api = { root, reset, key, sync, destroy, count: () => slides.length };
    current = api;
    void more();
    return api;
  }
  document.addEventListener('keydown', (e) => {
    if (!current || view.classList.contains('hidden') || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    current.key(e);
  });
  new MutationObserver(() => { if (current) current.sync(); }).observe(view, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', () => { if (current) current.sync(); });

  // ---------- one clip (opened from a leaderboard, Clip of the Day or My clips) ----------
  async function clipDetail(id, back) {
    const c = await call('community:clip', id);
    if (!c) return el('div', {}, el('p', { class: 'community-note', text: 'This clip is no longer available.' }), el('button', { type: 'button', text: 'Back', onclick: back }));
    let initial = c;
    const v = viewer({
      single: true,
      emptyText: 'This clip is no longer available.',
      load: async () => {
        const clip = initial ?? await call('community:clip', id);
        initial = null;
        return { clips: clip ? [clip] : [] };
      },
      onBlock: (_blocked, msg) => { flash = msg; back(); },
      bar: [el('button', { type: 'button', class: 'community-back cf-pill', onclick: back }, icon('back'), 'Back')],
    });
    return v.root;
  }

  async function commentsSection(c, mine, onDelta = () => undefined) {
    const sec = el('section', { class: 'community-comments', 'aria-label': 'Comment thread' });
    const list = el('ul', { class: 'community-list community-commentlist' });
    const more = el('button', { type: 'button', class: 'link hidden', text: 'Load more comments' });
    let cursor;
    const lim = (state.limits || {}).maxComment || 300;
    const draw = (cm) => {
      const li = el('li', { 'data-comment': cm.id });
      const body = el('p', { class: 'community-commentbody', text: cm.body });
      const head = el('span', { class: 'community-note', text: `${cm.author.displayName} · ${when(cm.createdAt)}${cm.editedAt ? ' · edited' : ''}` });
      const actions = el('span', { class: 'community-row' });
      if (cm.mine) actions.append(el('button', { type: 'button', class: 'link', text: 'Edit', onclick: () => {
        const ta = el('textarea', { maxLength: lim, rows: 2, 'aria-label': 'Edit comment', value: cm.body });
        const save = el('button', { type: 'button', text: 'Save', onclick: async () => { const r = await call('community:editComment', cm.id, ta.value); if (r) li.replaceWith(draw(r)); } });
        body.replaceWith(ta); actions.replaceChildren(save, el('button', { type: 'button', class: 'link', text: 'Cancel', onclick: () => li.replaceWith(draw(cm)) })); ta.focus();
      } }));
      if (cm.canDelete) actions.append(el('button', { type: 'button', class: 'link', text: 'Delete', onclick: async () => { if (await call('community:deleteComment', cm.id) !== undefined) { li.remove(); onDelta(-1); } } }));
      if (!cm.mine) actions.append(el('button', { type: 'button', class: 'link', text: 'Report', onclick: async () => { if (await call('community:report', { targetType: 'comment', targetId: cm.id, reason: 'other' })) say('Thanks. Your report was sent.'); } }));
      li.append(head, body, actions);
      return li;
    };
    const page = async () => {
      const r = await call('community:comments', c.id, cursor);
      if (!r) return;
      list.append(...r.comments.map(draw));
      cursor = r.nextCursor; more.classList.toggle('hidden', !cursor);
      if (!list.children.length) list.append(el('li', { class: 'community-note community-empty', text: 'No comments yet.' }));
    };
    more.onclick = page;
    if (c.commentsEnabled === false && !mine) { sec.append(el('p', { class: 'community-note', text: 'The uploader turned comments off for this clip.' })); return sec; }
    const ta = el('textarea', { rows: 2, maxLength: lim, placeholder: 'Add a comment', 'aria-label': 'Add a comment' });
    const count = el('span', { class: 'community-note', text: `0/${lim}` });
    ta.addEventListener('input', () => { count.textContent = `${ta.value.length}/${lim}`; });
    const post = el('button', { type: 'button', text: 'Post', onclick: async () => {
      const r = await call('community:postComment', c.id, ta.value);
      if (r) { ta.value = ''; count.textContent = `0/${lim}`; list.querySelector('.community-empty')?.remove(); list.prepend(draw(r)); onDelta(1); }
    } });
    sec.append(el('div', { class: 'community-composer' }, ta, el('div', { class: 'community-row' }, post, count)), list, more);
    await page();
    return sec;
  }

  // ---------- feed ----------
  async function feedView() {
    const heroes = (await call('community:heroes'))?.heroes || [];
    const sortBtns = [['new', 'Newest'], ['top_day', 'Top today'], ['top_week', 'Top this week']];
    let v;
    const hero = el('select', { id: 'cFeedHero', 'aria-label': 'Hero filter' }, el('option', { value: '', text: 'All heroes' }), heroes.map((h) => el('option', { value: h.hero, text: `${h.hero} (${h.clips})` })));
    hero.value = feedState.hero; if (hero.value !== feedState.hero) { feedState.hero = ''; hero.value = ''; }
    hero.onchange = () => { feedState.hero = hero.value; void v.reset(); };
    const sortRow = el('div', { class: 'cf-seg', role: 'group', 'aria-label': 'Sort feed' }, sortBtns.map(([k, label]) => el('button', { type: 'button', class: 'community-seg', 'data-sort': k, 'aria-pressed': String(feedState.sort === k), text: label, onclick: () => {
      feedState.sort = k; for (const b of sortRow.querySelectorAll('.community-seg')) b.setAttribute('aria-pressed', String(b.dataset.sort === k)); void v.reset();
    } })));
    v = viewer({
      bar: [sortRow, el('label', { class: 'cf-hero-filter', for: 'cFeedHero' }, el('span', { text: 'Hero' }), hero)],
      emptyText: 'No clips here yet. Be the first: share one from "My clips".',
      load: (cursor) => call('community:feed', { sort: feedState.sort, hero: feedState.hero, cursor }),
    });
    return v.root;
  }

  // ---------- leaderboards ----------
  async function boardView() {
    const heroes = (await call('community:heroes'))?.heroes || [];
    const out = el('div', {});
    const scope = el('select', { 'aria-label': 'Period' }, [['week', 'This week'], ['day', 'Last 24 hours'], ['all', 'All time']].map(([v, t]) => el('option', { value: v, text: t })));
    const by = el('select', { 'aria-label': 'Rank by' }, [['votes', 'Votes'], ['views', 'Views']].map(([v, t]) => el('option', { value: v, text: t })));
    const hero = el('select', { 'aria-label': 'Hero' }, el('option', { value: '', text: 'All heroes' }), heroes.map((h) => el('option', { value: h.hero, text: h.hero })));
    scope.value = boardState.scope; by.value = boardState.by; hero.value = boardState.hero;
    const note = el('p', { class: 'community-note' });
    const draw = async () => {
      Object.assign(boardState, { scope: scope.value, by: by.value, hero: hero.value });
      const r = await call('community:leaderboard', boardState);
      if (!r) return;
      note.textContent = r.note;
      out.replaceChildren(r.rows.length ? el('ol', { class: 'community-ranks' }, r.rows.map((row) => el('li', {},
        el('span', { class: 'community-rank', text: String(row.rank) }), card(row.clip, (cc) => { openClip = cc.id; renderSub(); }),
        el('span', { class: 'community-note', text: `${row.votes} votes · ${row.views} views` })))) : el('p', { class: 'community-note', text: 'Nothing ranked yet for this selection.' }));
    };
    for (const s of [scope, by, hero]) s.onchange = draw;
    await draw();
    return el('div', {}, el('div', { class: 'community-row' }, el('label', {}, 'Period ', scope), el('label', {}, 'Rank by ', by), el('label', {}, 'Hero ', hero)), note, out);
  }

  // ---------- Clip of the Day ----------
  async function cotdView() {
    const wrap = el('div', {});
    const cur = await call('community:cotd');
    wrap.append(el('p', { class: 'community-note', text: 'One community-voted clip per UTC day (votes from accounts at least a few days old, one per clip, never your own) plus a staff pick. Totals stay hidden until the day closes.' }));
    wrap.append(cur && cur.featured ? el('div', { class: 'community-cotd' }, el('strong', { text: `${cur.day} · ${cur.source === 'staff' ? 'Staff pick' : 'Community vote'}` }), card(cur.featured, (cc) => { openClip = cc.id; renderSub(); })) : el('p', { class: 'community-note', text: 'No winner yet.' }));
    wrap.append(el('h3', { text: 'Archive' }));
    const list = el('div', { class: 'community-grid' }); const more = el('button', { type: 'button', class: 'hidden', text: 'Load more days' });
    let cursor;
    const page = async () => {
      const r = await call('community:cotdArchive', cursor); if (!r) return;
      list.append(...r.days.map((d) => el('div', { class: 'community-archive' }, el('span', { class: 'community-note', text: `${d.day} · ${d.source === 'staff' ? 'Staff pick' : 'Community vote'}` }), card(d.featured, (cc) => { openClip = cc.id; renderSub(); }))));
      cursor = r.nextCursor; more.classList.toggle('hidden', !cursor);
      if (!list.children.length) list.append(el('p', { class: 'community-note', text: 'No past winners yet.' }));
    };
    more.onclick = page; await page();
    wrap.append(list, more);
    return wrap;
  }

  // ---------- share + my clips + auto-share ----------
  const consentBlock = (copy) => {
    const owns = el('input', { type: 'checkbox' }), names = el('input', { type: 'checkbox' });
    const box = el('div', {},
      el('label', { class: 'check community-check' }, owns, el('span', { text: copy.owns })),
      el('label', { class: 'check community-check' }, names, el('span', { text: copy.names })),
      el('p', { class: 'community-note', text: copy.notice }));
    return { box, value: () => ({ textVersion: copy.version, acceptedAt: Date.now(), ownsContent: owns.checked, understandsNamesVisible: names.checked }) };
  };

  async function shareView() {
    const wrap = el('div', {});
    const maxSec = (state.limits || {}).maxSharedClipSeconds || 60;
    const mine = await mineSection();
    const clips = (await window.clipper.queryClips({ sort: 'new', limit: 100 })).items.filter((c) => !state.shared[c.id]);
    const sec = el('div', { class: 'community-card' }, el('h3', { text: 'Share a clip' }));
    if (!clips.length) sec.append(el('p', { class: 'community-note', text: 'No unshared clips in your library.' }));
    else {
      const pick = el('select', { 'aria-label': 'Clip to share' });
      for (const c of clips) pick.append(el('option', { value: c.videoFile, text: `${c.hero || 'Clip'} · ${new Date(c.createdAt).toLocaleString()}${c.userDetails && c.userDetails.title ? ' · ' + c.userDetails.title : ''}${c.durationMs > maxSec * 1000 ? ' (too long)' : ''}` }));
      const title = el('input', { type: 'text', maxLength: 100, 'aria-label': 'Title', placeholder: 'Name this clip' });
      const hero = el('input', { type: 'text', maxLength: 40, 'aria-label': 'Hero' });
      const lenNote = el('p', { class: 'community-note' });
      const countsNote = el('p', { class: 'community-note share-counts' });
      let drafting = 0;
      const fill = async () => {
        const c = clips.find((x) => x.videoFile === pick.value);
        hero.value = c.hero || '';
        lenNote.textContent = c.durationMs > maxSec * 1000 ? `This clip is ${Math.round(c.durationMs / 1000)} s. Shared clips are limited to ${maxSec} s: trim it in Studio first.` : '';
        const mine = ++drafting;
        const d = await call('community:shareDraft', pick.value); // a sensible default title and the counts that will be shown
        if (mine !== drafting || !d) return;
        title.value = d.title;
        countsNote.textContent = d.counts ? `Shown on the clip: ${d.counts}.` : 'No Finals or Assists are recorded for this clip.';
      };
      pick.onchange = fill; await fill();
      const vis = el('select', { 'aria-label': 'Visibility' }, el('option', { value: 'unlisted', text: 'Unlisted (link only)' }), el('option', { value: 'public', text: 'Public (listed in the feed)' }));
      const consent = consentBlock(state.copy);
      const go = el('button', { type: 'button', class: 'community-primary', text: 'Publish', onclick: async () => {
        go.disabled = true; say('Preparing and uploading a copy…');
        const r = await call('community:publish', { videoFile: pick.value, title: title.value, hero: hero.value, visibility: vis.value, consent: consent.value() });
        go.disabled = false; say('');
        if (r) { state = await bridge.invoke('community:state'); flash = `Shared: ${r.pageUrl}`; await renderSub(); }
      } });
      sec.append(el('label', {}, 'Clip ', pick), el('label', {}, 'Title ', title), el('label', {}, 'Hero ', hero), countsNote, lenNote, el('label', {}, 'Visibility ', vis), consent.box, go);
    }
    wrap.append(sec, mine, autoSection());
    return wrap;
  }

  async function mineSection() {
    const sec = el('div', { class: 'community-card' }, el('h3', { text: 'My shared clips' }));
    const mine = await call('community:mine');
    if (mine) state.shared = Object.fromEntries(mine.clips.filter((c) => c.localClipId && c.uploadState === 'ready').map((c) => [c.localClipId, { cloudId: c.id }]));
    if (!mine || !mine.clips.length) { sec.append(el('p', { class: 'community-note', text: 'Nothing shared yet.' })); return sec; }
    const byCloud = Object.fromEntries(Object.entries(state.shared).map(([local, r]) => [r.cloudId, local]));
    const list = el('ul', { class: 'community-list' });
    for (const c of mine.clips) {
      const local = byCloud[c.id];
      const label = c.moderation === 'removed' ? `Removed: ${c.moderationReason || 'by staff'}` : c.uploadState === 'pending' ? 'Uploading' : `${c.visibility}${c.moderation && c.moderation !== 'approved' ? ' · ' + c.moderation : ''}`;
      const s = c.stats;
      const thumb = el('img', { class: 'community-minethumb', src: c.thumbUrl || '', alt: '', loading: 'lazy' });
      thumb.addEventListener('error', () => thumb.classList.add('broken'));
      const titleEl = el('span', { class: 'community-minetitle', text: `${c.title || '(untitled)'}${countsOf(c) ? ' · ' + countsOf(c) : ''} · ${label}${s ? ` · ${s.views} views · ${s.votes} votes · ${s.comments} comments` : ''}` });
      const li = el('li', {}, thumb, titleEl);
      if (c.uploadState === 'ready' && c.moderation !== 'removed') li.append(el('button', { type: 'button', text: 'Edit title', onclick: () => {
        const input = el('input', { type: 'text', maxLength: 100, value: c.title, 'aria-label': 'Clip title' });
        const save = el('button', { type: 'button', text: 'Save title', onclick: async () => { if (await call('community:renameClip', c.id, input.value)) await renderSub(); } });
        titleEl.replaceWith(input); li.querySelectorAll('button').forEach((b) => { b.hidden = true; });
        li.append(save, el('button', { type: 'button', class: 'link', text: 'Cancel', onclick: () => renderSub() })); input.focus();
      } }));
      if (c.moderation !== 'removed' && c.visibility !== 'private') li.append(el('button', { type: 'button', text: 'Copy link', onclick: () => navigator.clipboard && navigator.clipboard.writeText(c.pageUrl) }));
      if (c.uploadState === 'ready' && c.moderation !== 'removed') li.append(el('button', { type: 'button', text: c.commentsEnabled === false ? 'Turn comments on' : 'Turn comments off', onclick: async () => { await call('community:setCommentsEnabled', c.id, c.commentsEnabled === false); await renderSub(); } }));
      if (local && c.moderation !== 'removed' && c.visibility !== 'private') li.append(el('button', { type: 'button', text: 'Unpublish', onclick: async () => { await call('community:unpublish', local); state = await bridge.invoke('community:state'); await renderSub(); } }));
      if (local) li.append(el('button', { type: 'button', text: 'Delete from community', onclick: async () => { await call('community:delete', local); state = await bridge.invoke('community:state'); await renderSub(); } }));
      list.append(li);
    }
    sec.append(list, el('p', { class: 'community-note', text: `Using ${mb(mine.usage.bytes)} MB of ${gb(mine.usage.quotaBytes)} GB (${mine.usage.n} clips). Deleting removes the cloud copy, its comments and votes; your local file is never touched.` }));
    return sec;
  }

  function autoSection() {
    const a = state.autoShare;
    const sec = el('div', { class: 'community-card' }, el('h3', { text: 'Auto-share' }));
    const on = el('input', { type: 'checkbox', checked: a.enabled });
    const topX = el('input', { type: 'number', min: 1, max: state.maxAutoShare, value: a.topX, 'aria-label': 'How many top clips' });
    const vis = el('select', { 'aria-label': 'Auto-share visibility' }, el('option', { value: 'unlisted', text: 'Unlisted (link only)' }), el('option', { value: 'public', text: 'Public' }));
    vis.value = a.visibility;
    const consent = consentBlock(state.copy);
    sec.append(
      el('label', { class: 'check community-check' }, on, el('span', { text: 'Auto-share my top clips (off by default, shared as Unlisted). Ranked by your star rating, then clip score.' })),
      el('label', {}, 'How many ', topX), el('label', {}, 'Visibility ', vis),
      el('p', { class: 'community-note', text: state.copy.autoShare }), consent.box,
      el('div', { class: 'community-row' },
        el('button', { type: 'button', text: 'Save auto-share', onclick: async () => { const r = await call('community:setAutoShare', { enabled: on.checked, topX: Number(topX.value), visibility: vis.value, consent: consent.value() }); if (r) { state = await bridge.invoke('community:state'); say(r.enabled ? 'Auto-share is on.' : 'Auto-share is off.'); } } }),
        el('button', { type: 'button', text: 'Share now', onclick: async () => { say('Sharing…'); const r = await call('community:autoShareNow'); if (r) { await renderSub(); say(`Shared ${r.shared} clip(s)${r.skipped.length ? `; ${r.skipped.length} skipped: ${r.skipped[0].reason}` : ''}.`); } } })));
    return sec;
  }

  // ---------- account ----------
  async function accountView() {
    const a = state.account;
    const name = el('input', { type: 'text', id: 'cAcctName', maxLength: 24, value: a.displayName || '', autocomplete: 'off' });
    const game = el('input', { type: 'text', id: 'cAcctGame', maxLength: 40, value: a.gameUsername || '', autocomplete: 'off' });
    const help = el('p', { class: 'community-note', role: 'status', 'aria-live': 'polite' });
    const save = el('button', { type: 'button', text: 'Save profile', onclick: async () => {
      const r = await call('community:updateProfile', { displayName: name.value.trim(), gameUsername: game.value.trim() });
      if (r) { state.account = r; help.textContent = 'Saved.'; view.querySelector('.community-header strong').textContent = r.displayName; view.querySelector('.community-avatar').textContent = r.displayName[0].toUpperCase(); }
    } });
    const lim = state.limits || {};
    const del = el('div', { class: 'community-card community-danger' }, el('h3', { text: 'Delete account' }),
      el('p', { class: 'community-note', text: `Your profile, clips, comments and votes disappear right away and are erased for good after ${lim.accountDeletionGraceDays || 30} days. Sign in again within that time to cancel the deletion. Your local clips are never touched.` }));
    const confirmRow = el('div', { class: 'community-row hidden' },
      el('button', { type: 'button', class: 'community-delete', text: `Yes, delete my account (${lim.accountDeletionGraceDays || 30}-day undo)`, onclick: async () => {
        const r = await call('community:deleteAccount');
        if (r) { flash = `Account deletion scheduled for ${when(r.deleteAfter)}. Sign in again before then to cancel it.`; await refresh(); }
      } }),
      el('button', { type: 'button', text: 'Keep my account', onclick: () => confirmRow.classList.add('hidden') }));
    del.append(el('button', { type: 'button', text: 'Delete account…', onclick: () => { confirmRow.classList.remove('hidden'); confirmRow.querySelector('button').focus(); } }), confirmRow);
    return el('div', {},
      el('div', { class: 'community-card' }, el('h3', { text: 'Your account' }),
        el('p', { class: 'community-note' }, 'Signed in with ', providerLabel(a.provider || 'account'), a.email ? ` as ${a.email} (private)` : '', '. Joined ', when(a.createdAt), '.'),
        el('div', { class: 'community-field' }, el('label', { for: 'cAcctName', text: 'Display name' }), name),
        el('div', { class: 'community-field' }, el('label', { for: 'cAcctGame', text: 'Marvel Rivals username (private, optional)' }), game),
        el('div', { class: 'community-row' }, save, el('button', { type: 'button', text: 'Sign out', onclick: async () => { await call('community:signOut'); flash = ''; await refresh(); } })), help),
      del);
  }

  // ---------- layout ----------
  const SUBS = [['feed', 'Feed'], ['board', 'Leaderboards'], ['cotd', 'Clip of the Day'], ['share', 'My clips'], ['account', 'Account']];
  let panelHost, panelGeneration = 0;
  async function renderSub() {
    if (!panelHost) return;
    const generation = ++panelGeneration;
    if (current) current.destroy(); // stop the previous feed's videos before anything else loads
    view.classList.toggle('is-feed', sub === 'feed' || !!openClip);
    panelHost.replaceChildren(el('p', { class: 'community-note', text: 'Loading…' }));
    let node;
    try {
      if (openClip) node = await clipDetail(openClip, () => { openClip = null; void renderSub(); });
      else node = await ({ feed: feedView, board: boardView, cotd: cotdView, share: shareView, account: accountView }[sub])();
    } catch (e) { fail(clean(e)); node = el('p', { class: 'community-note', text: 'Could not load this view.' }); }
    if (!panelHost || generation !== panelGeneration) { if (current && node && current.root === node) current.destroy(); return; }
    panelHost.replaceChildren(...(flash ? [el('p', { class: 'community-ok', role: 'status', text: flash })] : []), node);
    flash = '';
    for (const b of view.querySelectorAll('.community-subtab')) b.setAttribute('aria-selected', String(b.dataset.sub === sub && !openClip));
  }

  function clipLinkForm() {
    const input = el('input', { type: 'text', placeholder: 'Paste clip link', 'aria-label': 'Community clip link', required: true, autocomplete: 'off', spellcheck: false });
    const submit = el('button', { type: 'submit', class: 'cf-pill', text: 'Open link' });
    return el('form', { class: 'community-link-form', onsubmit: async (event) => {
      event.preventDefault();
      const generation = panelGeneration;
      submit.disabled = true;
      const id = await call('community:clipLinkId', input.value);
      submit.disabled = false;
      if (!id) { input.focus(); return; }
      if (!input.isConnected || generation !== panelGeneration) return;
      input.value = '';
      openClip = id;
      await renderSub(); // clipDetail fetches the clip with the current account's permissions.
    } }, input, submit);
  }

  function signedIn() {
    const a = state.account || {};
    const subnav = el('div', { class: 'community-tabs', role: 'tablist', 'aria-label': 'Community sections' }, SUBS.map(([k, label]) => el('button', { type: 'button', role: 'tab', class: 'community-subtab', 'data-sub': k, 'aria-selected': String(sub === k), text: label, onclick: () => { sub = k; openClip = null; fail(''); void renderSub(); } })));
    panelHost = el('div', { class: 'community-panel-host', role: 'tabpanel' });
    const wrap = el('div', { class: 'community-signed' },
      el('div', { class: 'community-header' }, el('span', { class: 'community-avatar', 'aria-hidden': 'true', text: (a.displayName || '?')[0].toUpperCase() }), el('span', {}, el('h2', { text: 'Community' }), el('span', { class: 'community-note' }, 'Signed in as ', el('strong', { text: a.displayName })))),
      betaBadge(), el('div', { class: 'community-subnav' }, subnav, clipLinkForm()), panelHost);
    queueMicrotask(() => void renderSub());
    return wrap;
  }

  async function refresh() {
    if (!state) view.replaceChildren(alertBox, status, el('p', { text: 'Connecting to Community…' }));
    try { state = await bridge.invoke('community:state'); } catch (e) { fail(clean(e)); return; }
    const acctId = state && state.signedIn && state.account ? state.account.id : null;
    if (acctId !== lastAccountId) { reported.clear(); lastAccountId = acctId; }
    view.replaceChildren(alertBox, status);
    panelHost = undefined;
    if (current) current.destroy();
    view.classList.remove('is-feed');
    if (!state.enabled) return;
    if (!state.signedIn) { sub = 'feed'; openClip = null; view.append(welcome()); }
    else if (state.account && state.account.setupDone === false) view.append(setupForm());
    else if (!state.account) { view.append(el('div', { class: 'community-alert', role: 'alert' }, el('p', { text: 'Could not load your account. The server may be unreachable.' }), el('button', { type: 'button', text: 'Retry', onclick: () => refresh() }))); }
    else view.append(signedIn());
    if (!view.classList.contains('hidden')) focusHeading();
  }

  // ---------- settings: a pointer, not a duplicate ----------
  const host = settingsView.querySelector('.settings-col');
  if (host) host.append(el('section', { class: 'panel card community-panel', 'aria-label': 'Community' },
    el('h2', { class: 'card-title', text: 'Community (beta)' }),
    el('p', { class: 'community-note', text: 'Sharing, the feed, voting and your community account now live in the Community tab.' }),
    el('button', { type: 'button', text: 'Open Community', onclick: () => { if (typeof showTab === 'function') showTab('community'); void refresh(); } })));

})();
