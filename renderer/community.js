// Community panel (settings). Does nothing unless the main process says community is enabled for this build.
(async () => {
  const bridge = window.communityBridge;
  if (!bridge) return;
  let state;
  try { state = await bridge.invoke('community:state'); } catch { return; }
  if (!state || !state.enabled) return;
  const host = document.querySelector('#tab-settings .settings-col');
  if (!host) return;

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k in n) n[k] = v; else n.setAttribute(k, v); }
    n.append(...kids.filter(Boolean));
    return n;
  };
  const panel = el('section', { class: 'panel card community-panel', 'aria-label': 'Community' });
  host.append(panel);
  const status = el('p', { class: 'community-status', role: 'status', 'aria-live': 'polite' });
  const say = (m) => { status.textContent = m || ''; };
  const call = async (ch, ...a) => { try { say(''); return await bridge.invoke(ch, ...a); } catch (e) { say(String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return undefined; } };

  const consentBlock = (copy) => {
    const owns = el('input', { type: 'checkbox' }), names = el('input', { type: 'checkbox' });
    const box = el('div', {},
      el('label', { class: 'community-check' }, owns, el('span', { text: copy.owns })),
      el('label', { class: 'community-check' }, names, el('span', { text: copy.names })),
      el('p', { class: 'community-note', text: copy.notice }));
    return { box, owns, names, value: () => ({ textVersion: copy.version, acceptedAt: Date.now(), ownsContent: owns.checked, understandsNamesVisible: names.checked }) };
  };

  async function render() {
    state = await bridge.invoke('community:state');
    panel.replaceChildren(el('h2', { class: 'card-title', text: 'Community (beta)' }));
    if (!state.enabled) return;
    if (!state.signedIn) {
      panel.append(el('p', { text: 'SixStack works fully without an account. Join to share clips with friends. We keep your sign-in email private; shared clips can be removed at any time.' }));
      if (state.online === false) panel.append(el('p', { class: 'community-note', text: 'The community server is not reachable right now. Your clips are unaffected.' }));
      const row = el('div', { class: 'community-row' });
      for (const p of state.providers) row.append(el('button', { text: 'Sign in with ' + p[0].toUpperCase() + p.slice(1), onclick: async () => { say('Finish signing in in your browser…'); if (await call('community:signIn', p)) await render(); } }));
      if (!state.providers.length && state.online !== false) row.append(el('span', { class: 'community-note', text: 'No sign-in provider is configured on the server yet.' }));
      panel.append(row, status);
      return;
    }
    const acct = state.account || {};
    panel.append(
      el('div', { class: 'community-row' },
        el('strong', { text: acct.displayName || 'Signed in' }),
        el('button', { text: 'Sign out', onclick: async () => { await call('community:signOut'); await render(); } }),
        el('button', { text: 'Delete account', onclick: async (ev) => {
          if (ev.target.dataset.sure !== '1') { ev.target.dataset.sure = '1'; ev.target.textContent = 'Click again to delete account and all shared clips'; return; }
          if (await call('community:deleteAccount') !== undefined) await render();
        } })),
      await shareSection(), await mineSection(), autoSection(), status);
  }

  async function shareSection() {
    const clips = (await window.clipper.queryClips({ sort: 'new', limit: 100 })).items.filter((c) => !state.shared[c.id]);
    const sec = el('div', {}, el('h3', { text: 'Share a clip' }));
    if (!clips.length) { sec.append(el('p', { class: 'community-note', text: 'No unshared clips in your library.' })); return sec; }
    const pick = el('select', { 'aria-label': 'Clip to share' });
    for (const c of clips) pick.append(el('option', { value: c.videoFile, text: `${c.hero || 'Clip'} · ${new Date(c.createdAt).toLocaleString()}${c.userDetails && c.userDetails.title ? ' · ' + c.userDetails.title : ''}` }));
    const title = el('input', { type: 'text', maxLength: 100, 'aria-label': 'Title' });
    const hero = el('input', { type: 'text', maxLength: 40, 'aria-label': 'Hero' });
    const fill = () => { const c = clips.find((x) => x.videoFile === pick.value); title.value = (c.userDetails && c.userDetails.title) || `${c.hero || 'Clip'} highlight`; hero.value = c.hero || ''; };
    pick.onchange = fill; fill();
    const vis = el('select', { 'aria-label': 'Visibility' }, el('option', { value: 'unlisted', text: 'Unlisted (link only)' }), el('option', { value: 'public', text: 'Public (listed in the feed)' }));
    const consent = consentBlock(state.copy);
    const go = el('button', { text: 'Publish', onclick: async () => {
      go.disabled = true; say('Preparing and uploading a copy…');
      const r = await call('community:publish', { videoFile: pick.value, title: title.value, hero: hero.value, visibility: vis.value, consent: consent.value() });
      go.disabled = false;
      if (r) { await render(); say('Shared: ' + r.pageUrl); }
    } });
    sec.append(el('label', {}, 'Clip ', pick), el('label', {}, 'Title ', title), el('label', {}, 'Hero ', hero), el('label', {}, 'Visibility ', vis), consent.box, go);
    return sec;
  }

  async function mineSection() {
    const sec = el('div', {}, el('h3', { text: 'My shared clips' }));
    const mine = await call('community:mine');
    if (!mine || !mine.clips.length) { sec.append(el('p', { class: 'community-note', text: 'Nothing shared yet.' })); return sec; }
    const byCloud = Object.fromEntries(Object.entries(state.shared).map(([local, r]) => [r.cloudId, local]));
    const list = el('ul', { class: 'community-list' });
    for (const c of mine.clips) {
      const local = byCloud[c.id];
      const label = c.moderation === 'removed' ? `Removed: ${c.moderationReason || 'by staff'}` : c.uploadState === 'pending' ? 'Uploading' : `${c.visibility}${c.moderation && c.moderation !== 'approved' ? ' · ' + c.moderation : ''}`;
      const li = el('li', {}, el('span', { text: `${c.title || '(untitled)'} · ${label}` }));
      if (c.moderation !== 'removed' && c.visibility !== 'private') li.append(el('button', { text: 'Copy link', onclick: () => navigator.clipboard && navigator.clipboard.writeText(c.pageUrl) }));
      if (local && c.moderation !== 'removed' && c.visibility !== 'private') li.append(el('button', { text: 'Unpublish', onclick: async () => { await call('community:unpublish', local); await render(); } }));
      if (local) li.append(el('button', { text: 'Delete from community', onclick: async () => { await call('community:delete', local); await render(); } }));
      list.append(li);
    }
    sec.append(list, el('p', { class: 'community-note', text: `Using ${Math.round(mine.usage.bytes / 1048576)} MB of ${Math.round(mine.usage.quotaBytes / 1048576)} MB, ${mine.usage.n} of ${mine.usage.quotaClips} clips. Deleting removes the cloud copy; your local file is never touched.` }));
    return sec;
  }

  function autoSection() {
    const a = state.autoShare;
    const sec = el('div', {}, el('h3', { text: 'Auto-share' }));
    const on = el('input', { type: 'checkbox', checked: a.enabled });
    const topX = el('input', { type: 'number', min: 1, max: state.maxAutoShare, value: a.topX, 'aria-label': 'How many top clips' });
    const vis = el('select', { 'aria-label': 'Auto-share visibility' }, el('option', { value: 'unlisted', text: 'Unlisted (link only)' }), el('option', { value: 'public', text: 'Public' }));
    vis.value = a.visibility;
    const consent = consentBlock(state.copy);
    sec.append(
      el('label', { class: 'community-check' }, on, el('span', { text: 'Auto-share my top clips (off by default). Ranked by your star rating, then clip score.' })),
      el('label', {}, 'How many ', topX), el('label', {}, 'Visibility ', vis),
      el('p', { class: 'community-note', text: state.copy.autoShare }), consent.box,
      el('div', { class: 'community-row' },
        el('button', { text: 'Save auto-share', onclick: async () => { const r = await call('community:setAutoShare', { enabled: on.checked, topX: Number(topX.value), visibility: vis.value, consent: consent.value() }); if (r) { say(r.enabled ? 'Auto-share is on.' : 'Auto-share is off.'); } } }),
        el('button', { text: 'Share now', onclick: async () => { say('Sharing…'); const r = await call('community:autoShareNow'); if (r) { await render(); say(`Shared ${r.shared} clip(s)${r.skipped.length ? `; ${r.skipped.length} skipped: ${r.skipped[0].reason}` : ''}.`); } } })));
    return sec;
  }

  await render();
})();
