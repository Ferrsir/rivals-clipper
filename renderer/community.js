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
          el('ul', {}, ['A copy of each clip you publish (game audio only, never your microphone)', 'Its title, hero and Finals count', 'Your display name']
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

  // ---------- cards and clip detail ----------
  function card(c, onOpen) {
    const s = c.stats || { views: 0, votes: 0, comments: 0 };
    const b = el('button', { type: 'button', class: 'community-clipcard', 'aria-label': `${c.title}, by ${c.owner.displayName}`, onclick: () => onOpen(c) },
      el('img', { src: c.thumbUrl || '', alt: '', loading: 'lazy' }),
      el('span', { class: 'community-clipbody' },
        el('span', { class: 'community-cliptitle', text: c.title }),
        el('span', { class: 'community-note', text: `${c.owner.displayName}${c.hero ? ' · ' + c.hero : ''}${c.finals != null ? ` · ${c.finals} ${c.finals === 1 ? 'Final' : 'Finals'}` : ''}` }),
        el('span', { class: 'community-note', text: `${s.views} views · ${s.votes} votes · ${s.comments} comments` })));
    return b;
  }

  const VOTE_REASON = {
    account_too_new: 'Your vote is saved. Accounts count toward Clip of the Day after a few days.',
    velocity: 'Your vote is saved, but this clip is getting votes unusually fast so it is not counted right now.',
  };

  async function clipDetail(id, back) {
    const c = await call('community:clip', id);
    const box = el('div', { class: 'community-detail' });
    if (!c) { box.append(el('p', { class: 'community-note', text: 'This clip is no longer available.' }), el('button', { type: 'button', text: 'Back', onclick: back })); return box; }
    const mine = state.account && c.owner.id === state.account.id;
    const stats = c.stats || {};
    const video = el('video', { controls: true, playsInline: true, preload: 'metadata', poster: c.thumbUrl || '', src: c.mediaUrl || '', 'aria-label': c.title });
    let reported = -1;
    // Count played ranges, so seeking directly to the end doesn't satisfy the watch requirement.
    video.addEventListener('timeupdate', () => {
      let seconds = 0;
      for (let i = 0; i < video.played.length; i++) seconds += video.played.end(i) - video.played.start(i);
      if (seconds <= 0 || reported >= 5 || (reported >= 0 && seconds < 5)) return;
      reported = Math.floor(seconds);
      void bridge.invoke('community:view', c.id, reported).catch(() => { reported = -1; });
    });
    const countsEl = el('p', { class: 'community-note', 'aria-live': 'polite' });
    const setCounts = (s) => { countsEl.textContent = `${s.views} views · ${s.votes} votes · ${s.comments} comments`; };
    setCounts(stats);
    // reactions
    const rx = el('div', { class: 'community-reactions', role: 'group', 'aria-label': 'Reactions' });
    let mineRx = stats.viewer && stats.viewer.reaction;
    const drawRx = (s) => {
      rx.replaceChildren(...state.reactions.map((r) => el('button', { type: 'button', class: 'community-react', 'aria-pressed': String(mineRx === r.kind), onclick: async () => {
        const out = await call('community:react', c.id, mineRx === r.kind ? null : r.kind);
        if (out) { mineRx = out.stats.viewer && out.stats.viewer.reaction; drawRx(out.stats); setCounts(out.stats); }
      }, text: `${r.label} ${s.reactions[r.kind] || 0}` })));
    };
    drawRx(stats);
    // vote
    const voteNote = el('p', { class: 'community-note', role: 'status', 'aria-live': 'polite' });
    const voteBtn = el('button', { type: 'button', class: 'community-vote', 'aria-pressed': String(!!(stats.viewer && stats.viewer.voted)), text: stats.viewer && stats.viewer.voted ? 'Voted for Clip of the Day' : 'Vote for Clip of the Day', disabled: mine || !!(stats.viewer && stats.viewer.voted) || c.visibility !== 'public' });
    voteBtn.addEventListener('click', async () => {
      const r = await call('community:vote', c.id);
      if (!r) return;
      voteBtn.setAttribute('aria-pressed', 'true'); voteBtn.disabled = true; voteBtn.textContent = 'Voted for Clip of the Day';
      voteNote.textContent = r.counted === false ? (VOTE_REASON[r.reason] || 'Saved.') : `Vote counted. You have ${r.votesLeftToday} vote${r.votesLeftToday === 1 ? '' : 's'} left today.`;
      const fresh = await call('community:clip', c.id); if (fresh) setCounts(fresh.stats);
    });
    if (mine) voteNote.textContent = 'You cannot vote for your own clip.';
    // report / block
    const reportRow = el('div', { class: 'community-row' });
    if (!mine) {
      const reason = el('select', { 'aria-label': 'Report reason' }, ['spam', 'harassment', 'cheating', 'copyright', 'nsfw', 'doxxing', 'other'].map((r) => el('option', { value: r, text: r })));
      const note = el('input', { type: 'text', maxLength: 200, placeholder: 'Optional note', 'aria-label': 'Report note' });
      const form = el('div', { class: 'community-row hidden' }, reason, note, el('button', { type: 'button', text: 'Send report', onclick: async () => { const r = await call('community:report', { targetType: 'clip', targetId: c.id, reason: reason.value, note: note.value }); if (r) { form.classList.add('hidden'); say('Thanks. Your report was sent.'); } } }));
      reportRow.append(el('button', { type: 'button', class: 'link', text: 'Report clip', onclick: () => form.classList.toggle('hidden') }),
        el('button', { type: 'button', class: 'link', text: `Block ${c.owner.displayName}`, onclick: async () => { if (await call('community:block', c.owner.id)) { say(`${c.owner.displayName} is blocked. Their clips and comments are hidden from you.`); back(); } } }), form);
    }
    box.append(
      el('button', { type: 'button', class: 'community-back', text: '‹ Back', onclick: back }),
      video,
      el('h3', { text: c.title }),
      el('p', { class: 'community-note', text: `by ${c.owner.displayName}${c.hero ? ' · ' + c.hero : ''}${c.finals != null ? ` · ${c.finals} ${c.finals === 1 ? 'Final' : 'Finals'} (unverified)` : ''}${c.publishedAt ? ' · ' + when(c.publishedAt) : ''}` }),
      countsEl, rx, el('div', { class: 'community-row' }, voteBtn), voteNote, reportRow, await commentsSection(c, mine));
    return box;
  }

  async function commentsSection(c, mine) {
    const sec = el('section', { class: 'community-comments', 'aria-label': 'Comments' }, el('h3', { text: 'Comments' }));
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
      if (cm.canDelete) actions.append(el('button', { type: 'button', class: 'link', text: 'Delete', onclick: async () => { if (await call('community:deleteComment', cm.id) !== undefined) li.remove(); } }));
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
      if (r) { ta.value = ''; count.textContent = `0/${lim}`; list.querySelector('.community-empty')?.remove(); list.prepend(draw(r)); }
    } });
    sec.append(el('div', { class: 'community-composer' }, ta, el('div', { class: 'community-row' }, post, count)), list, more);
    await page();
    return sec;
  }

  // ---------- feed ----------
  async function feedView() {
    const wrap = el('div', {});
    const heroes = (await call('community:heroes'))?.heroes || [];
    const sortBtns = [['new', 'Newest'], ['top_day', 'Top today'], ['top_week', 'Top this week']];
    const grid = el('div', { class: 'community-grid' });
    const sentinel = el('div', { class: 'community-sentinel', 'aria-hidden': 'true' });
    const moreBtn = el('button', { type: 'button', class: 'hidden', text: 'Load more' });
    const empty = el('p', { class: 'community-note hidden', text: 'No clips here yet. Be the first: share one from "My clips".' });
    let cursor, loading = false, done = false, gen = 0;
    const reset = () => { gen++; cursor = undefined; loading = false; done = false; grid.replaceChildren(); empty.classList.add('hidden'); moreBtn.classList.add('hidden'); void load(); };
    async function load() {
      if (loading || done) return;
      loading = true; const mine = gen;
      const r = await call('community:feed', { sort: feedState.sort, hero: feedState.hero, cursor });
      if (mine !== gen) return;
      loading = false;
      if (!r) return;
      grid.append(...r.clips.map((c) => card(c, (cc) => { openClip = cc.id; renderSub(); })));
      cursor = r.nextCursor; done = !cursor;
      moreBtn.classList.toggle('hidden', done);
      empty.classList.toggle('hidden', grid.children.length > 0);
      if (!done && 'IntersectionObserver' in window) io.observe(sentinel);
    }
    const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.unobserve(sentinel); void load(); } }, { rootMargin: '300px' }) : null;
    moreBtn.onclick = load;
    const hero = el('select', { id: 'cFeedHero', 'aria-label': 'Hero filter' }, el('option', { value: '', text: 'All heroes' }), heroes.map((h) => el('option', { value: h.hero, text: `${h.hero} (${h.clips})` })));
    hero.value = feedState.hero; if (hero.value !== feedState.hero) { feedState.hero = ''; hero.value = ''; }
    hero.onchange = () => { feedState.hero = hero.value; reset(); };
    const sortRow = el('div', { class: 'community-row', role: 'group', 'aria-label': 'Sort feed' }, sortBtns.map(([k, label]) => el('button', { type: 'button', class: 'community-seg', 'data-sort': k, 'aria-pressed': String(feedState.sort === k), text: label, onclick: () => {
      feedState.sort = k; for (const b of sortRow.querySelectorAll('.community-seg')) b.setAttribute('aria-pressed', String(b.dataset.sort === k)); reset();
    } })), el('label', { class: 'community-inline', for: 'cFeedHero' }, 'Hero ', hero));
    wrap.append(await cotdBanner(), sortRow, grid, empty, moreBtn, sentinel);
    void load();
    return wrap;
  }

  async function cotdBanner() {
    const d = await call('community:cotd');
    if (!d || !d.featured) return el('p', { class: 'community-note community-cotd-empty', text: 'Clip of the Day: no winner yet. Vote for clips you like (one vote per clip, 3 a day).' });
    return el('div', { class: 'community-cotd' }, el('strong', { text: 'Clip of the Day' }), el('span', { class: 'community-note', text: ` ${d.day} · ${d.source === 'staff' ? 'Staff pick' : 'Community vote'}` }),
      card(d.featured, (cc) => { openClip = cc.id; renderSub(); }));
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
      const title = el('input', { type: 'text', maxLength: 100, 'aria-label': 'Title' });
      const hero = el('input', { type: 'text', maxLength: 40, 'aria-label': 'Hero' });
      const lenNote = el('p', { class: 'community-note' });
      const fill = () => { const c = clips.find((x) => x.videoFile === pick.value); title.value = (c.userDetails && c.userDetails.title) || `${c.hero || 'Clip'} highlight`; hero.value = c.hero || ''; lenNote.textContent = c.durationMs > maxSec * 1000 ? `This clip is ${Math.round(c.durationMs / 1000)} s. Shared clips are limited to ${maxSec} s: trim it in Studio first.` : ''; };
      pick.onchange = fill; fill();
      const vis = el('select', { 'aria-label': 'Visibility' }, el('option', { value: 'unlisted', text: 'Unlisted (link only)' }), el('option', { value: 'public', text: 'Public (listed in the feed)' }));
      const consent = consentBlock(state.copy);
      const go = el('button', { type: 'button', class: 'community-primary', text: 'Publish', onclick: async () => {
        go.disabled = true; say('Preparing and uploading a copy…');
        const r = await call('community:publish', { videoFile: pick.value, title: title.value, hero: hero.value, visibility: vis.value, consent: consent.value() });
        go.disabled = false; say('');
        if (r) { state = await bridge.invoke('community:state'); flash = `Shared: ${r.pageUrl}`; await renderSub(); }
      } });
      sec.append(el('label', {}, 'Clip ', pick), el('label', {}, 'Title ', title), el('label', {}, 'Hero ', hero), lenNote, el('label', {}, 'Visibility ', vis), consent.box, go);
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
      const li = el('li', {}, el('span', { text: `${c.title || '(untitled)'} · ${label}${s ? ` · ${s.views} views · ${s.votes} votes · ${s.comments} comments` : ''}` }));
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
    panelHost.replaceChildren(el('p', { class: 'community-note', text: 'Loading…' }));
    let node;
    try {
      if (openClip) node = await clipDetail(openClip, () => { openClip = null; void renderSub(); });
      else node = await ({ feed: feedView, board: boardView, cotd: cotdView, share: shareView, account: accountView }[sub])();
    } catch (e) { fail(clean(e)); node = el('p', { class: 'community-note', text: 'Could not load this view.' }); }
    if (!panelHost || generation !== panelGeneration) return;
    panelHost.replaceChildren(...(flash ? [el('p', { class: 'community-ok', role: 'status', text: flash })] : []), node);
    flash = '';
    for (const b of view.querySelectorAll('.community-subtab')) b.setAttribute('aria-selected', String(b.dataset.sub === sub && !openClip));
  }

  function signedIn() {
    const a = state.account || {};
    const subnav = el('div', { class: 'community-subnav', role: 'tablist', 'aria-label': 'Community sections' }, SUBS.map(([k, label]) => el('button', { type: 'button', role: 'tab', class: 'community-subtab', 'data-sub': k, 'aria-selected': String(sub === k), text: label, onclick: () => { sub = k; openClip = null; fail(''); void renderSub(); } })));
    panelHost = el('div', { class: 'community-panel-host', role: 'tabpanel' });
    const wrap = el('div', {},
      el('div', { class: 'community-header' }, el('span', { class: 'community-avatar', 'aria-hidden': 'true', text: (a.displayName || '?')[0].toUpperCase() }), el('span', {}, el('h2', { text: 'Community' }), el('span', { class: 'community-note' }, 'Signed in as ', el('strong', { text: a.displayName })))),
      betaBadge(), subnav, panelHost);
    queueMicrotask(() => void renderSub());
    return wrap;
  }

  async function refresh() {
    if (!state) view.replaceChildren(alertBox, status, el('p', { text: 'Connecting to Community…' }));
    try { state = await bridge.invoke('community:state'); } catch (e) { fail(clean(e)); return; }
    view.replaceChildren(alertBox, status);
    panelHost = undefined;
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
