/* global clipper */
const $ = (id) => document.getElementById(id);
let clips = [];
const displayHero = (c) => c.hero ?? (c.heroGuess ? `${c.heroGuess}?` : 'Unknown hero');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const aiReady = () => !!(ai && ai.provider !== 'none' && ai[ai.provider]?.loggedIn);
// Electron wraps main-process errors; people only need the sentence the handler wrote.
const errorText = (err) => String(err?.message ?? err ?? 'Something went wrong.')
  .replace(/^Error invoking remote method '[^']+': /, '').replace(/^(Error: )+/, '');

/** In-app feedback instead of blocking alert() dialogs. Errors stay longer and are announced assertively. */
function toast(message, kind = 'info', ms = kind === 'error' ? 9000 : 4500) {
  const host = $('toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  if (kind === 'error') el.setAttribute('role', 'alert');
  const text = document.createElement('span');
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '✕';
  close.onclick = () => el.remove();
  el.append(text, close);
  host.append(el);
  while (host.children.length > 3) host.firstElementChild.remove();
  setTimeout(() => el.remove(), ms);
  return el;
}

const fields = ['resolution', 'fps', 'gameAudio', 'recordMic', 'micDeviceId', 'useMicInReelsByDefault', 'clipAssists', 'clipPractice', 'limitAutoClips', 'minimumFinalHits', 'preRollSeconds', 'postRollSeconds', 'chainSeconds', 'manualClipHotkey'];
// Kill detection panel (built-in mode).
// Built-in screen detection is the only engine offered; readForm always saves 'local'.
fields.push('playerName', 'hudScale', 'hudAspect', 'readScreenText', 'detectionFps', 'localEncoder');

function renderStatus(s) {
  const bits = [s.msg];
  if (s.buffer) bits.push(`${s.buffer.width}×${s.buffer.height} @ ${s.buffer.fps}fps${s.buffer.micRecorded ? ' + mic' : ''}`);
  if (s.clipping) bits.push('● clipping');
  $('status').textContent = bits.join('  ·  ');
  $('status').classList.toggle('live', !!s.buffer);
  $('status').classList.toggle('clipping', !!s.clipping);
  $('status').title = bits.join('  ·  ');
  const warn = $('packagesWarning');
  warn.textContent = s.packagesProblem ?? '';
  warn.classList.toggle('hidden', !s.packagesProblem);
  renderDetection(s);
}

/** The kill-detection panel's live line: which engine is on and how detection is doing. */
function renderDetection(s) {
  const el = $('detectionStatus');
  if (!el) return;
  const lines = [];
  if (s.engine === 'overwolf') lines.push('Using Overwolf game events.');
  else if (s.engine === 'local') {
    const d = s.detection;
    if (s.buffer?.encoder) lines.push(`Recording with ${s.buffer.encoder}${s.buffer.gpu ? ` on ${s.buffer.gpu}` : ''}.`);
    if (d?.running) {
      lines.push(`Watching a ${d.width}×${d.height} screen at ${d.fps} checks/s (${d.msPerFrame} ms each${d.framesDropped ? `, ${d.framesDropped} skipped` : ''}).`);
      lines.push(d.inMatch ? 'In a match.' : d.hudVerified ? 'Not in a match (no match bar on screen).' : 'Waiting to see the match bar once.');
    } else if (d?.problem) lines.push(d.problem);
    else lines.push('Built-in mode is on. Detection starts when Marvel Rivals does.');
    if (d?.textReading === 'failed') lines.push(`Text reading is off: ${d.textReadingProblem}`);
    const learned = $('learnedName');
    if (learned) {
      const show = d?.playerName && !$('playerName').value.trim();
      learned.textContent = show ? `Learned from the kill feed: ${d.playerName}` : '';
      learned.classList.toggle('hidden', !show);
    }
  } else lines.push('Checking whether Overwolf is available…');
  el.textContent = lines.join(' ');
}

// Older clips record generic kill signals, not proof of a final hit.
const finalHits = (c) => c.events.filter((e) => e.type === 'kill');
// Beta 5+ clips count a Final only from a `you -> victim` kill-feed row; older clips stay unverified.
const finalsConfirmed = (c) => c.finalsRule === 'feed-row';
// "Finals" are final hits (kills), what SixStack tracks. Screen readers hear "final hits".
// Assists are KOs you took part in without a kill-feed row naming you as the finisher: never counted as Finals.
const assistsOf = (c) => c.events.filter((e) => e.type === 'assist');
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const hitLabel = (n, a = 0) => [n ? plural(n, 'Final', 'Finals') : '', a ? plural(a, 'Assist', 'Assists') : ''].filter(Boolean).join(' · ') || 'No Finals logged';
const hitAria = (n, a = 0) => [n ? plural(n, 'final hit', 'final hits') : '', a ? plural(a, 'assist', 'assists') : ''].filter(Boolean).join(', ') || 'no final hits logged';
// Keep the stored tag and its filter. It is a scoring heuristic, not a confirmed match outcome.
const tagLabel = (tag) => tag === 'team-wipe' ? 'Wipe tag (unverified)' : tag;

// This player stays mounted when a background save or tag refreshes the Library.
function watchClip(c) {
  const dialog = $('clipPlayer'), video = $('clipVideo'), status = $('clipPlaybackStatus');
  playingClip = c;
  status.textContent = 'Loading clip…';
  video.onloadedmetadata = () => { status.textContent = `Recorded duration: ${video.duration.toFixed(1)} seconds`; };
  video.onerror = () => { status.textContent = 'Playback failed. Use Show file to open the original MP4.'; };
  const normalized = c.videoFile.replace(/\\/g, '/');
  video.src = 'file:///' + normalized.split('/').map((part, i) => i === 0 && /^[A-Z]:$/i.test(part) ? part : encodeURIComponent(part)).join('/');
  const hits = finalHits(c);
  const manualTitle = c.userDetails?.title ? `${c.userDetails.title} — ` : '';
  $('clipTitle').textContent = `${manualTitle}${displayHero(c)} · ${hitLabel(hits.length, assistsOf(c).length)}${hits.length && !finalsConfirmed(c) ? ' (unverified)' : ''}${c.match.map ? ` · ${c.match.map}` : ''}`;
  const assistEvents = assistsOf(c);
  const markers = [...hits.map((e, i) => ({ e, label: `Final ${i + 1}${finalsConfirmed(c) ? '' : ' (unverified)'}` })), ...assistEvents.map((e, i) => ({ e, label: `Assist ${i + 1}` }))]
    .sort((a, b) => a.e.at - b.e.at);
  $('clipMarkers').replaceChildren(...markers.map(({ e, label }) => {
    const button = document.createElement('button');
    const seconds = Math.max(0, (e.at - c.startTimeEpoch) / 1000);
    button.textContent = `${label} · ${seconds.toFixed(1)}s`;
    button.onclick = () => { video.currentTime = Math.max(0, seconds - 0.5); void video.play().catch(() => {}); };
    return button;
  }));
  dialog.showModal();
  void video.play().catch(() => { if (!video.error) status.textContent = 'Press play to watch.'; });
}
// Only one clip card menu open at a time; a click elsewhere closes it.
document.addEventListener('click', (e) => {
  for (const d of document.querySelectorAll('details.more[open]')) if (!d.contains(e.target)) d.open = false;
});
// Escape closes an open card menu and returns focus to its button (menus are not modal dialogs).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const open = document.querySelector('details.more[open]');
  if (!open) return;
  open.open = false;
  open.querySelector('summary').focus();
  e.preventDefault();
});
$('closeClipPlayer').onclick = () => $('clipPlayer').close();
let playingClip;
$('showClipFile').onclick = () => { if (playingClip) void Promise.resolve(clipper.show(playingClip.videoFile)).catch((err) => toast(errorText(err), 'error')); };
$('clipPlayer').onclose = () => {
  const video = $('clipVideo');
  video.pause();
  video.removeAttribute('src');
  video.load();
};

let editingMatchClip;
let savingMatch = false;
function editLocalMatch(c) {
  editingMatchClip = c;
  $('localMatchReference').value = c.localMatch?.source === 'user' ? c.localMatch.reference : '';
  $('rawMatchReference').textContent = c.match.matchId ? `Recorded match ID (unverified): ${c.match.matchId}` : '';
  $('localMatchStatus').textContent = '';
  $('localMatchEditor').showModal();
  $('localMatchReference').focus();
}
$('closeLocalMatch').onclick = () => $('localMatchEditor').close();
$('localMatchEditor').addEventListener('cancel', (e) => { if (savingMatch) e.preventDefault(); });
$('localMatchEditor').onclose = () => { editingMatchClip = undefined; };
$('localMatchForm').onsubmit = async (e) => {
  e.preventDefault();
  if (savingMatch || !editingMatchClip) return;
  savingMatch = true;
  for (const id of ['saveLocalMatch', 'closeLocalMatch', 'localMatchReference']) $(id).disabled = true;
  $('localMatchStatus').textContent = 'Saving reference…';
  try {
    await clipper.setLocalMatch(editingMatchClip.videoFile, $('localMatchReference').value);
    $('localMatchEditor').close();
    await refreshLibrary();
    $('fLocalMatch').focus();
  } catch {
    $('localMatchStatus').textContent = 'The reference could not be saved. Your entry is still here. Try again.';
  } finally {
    savingMatch = false;
    for (const id of ['saveLocalMatch', 'closeLocalMatch', 'localMatchReference']) $(id).disabled = false;
  }
};

// Focus survives a Library re-render by locating the same clip's control again.
function focusClipControl(videoFile, selector, fallbackId) {
  const card = [...document.querySelectorAll('.clip-card')].find((el) => el.dataset.videoFile === videoFile);
  (card?.querySelector(selector) ?? $(fallbackId)).focus();
}

let editingDetailsClip;
let savingDetails = false;
const DETAIL_CONTROLS = ['restoreDetails', 'saveDetails', 'closeDetails', 'detailsTitle', 'detailsDescription'];
function updateDetailsCounts() {
  $('detailsTitleCount').textContent = `${$('detailsTitle').value.length}/${$('detailsTitle').maxLength}`;
  $('detailsDescriptionCount').textContent = `${$('detailsDescription').value.length}/${$('detailsDescription').maxLength}`;
}
// In-dialog undo: nothing is written until Save, so "restore" only resets the fields to the saved text.
let savedDetails = { title: '', description: '' };
function updateRestore() {
  const changed = $('detailsTitle').value !== savedDetails.title || $('detailsDescription').value !== savedDetails.description;
  $('restoreDetails').hidden = !changed || !(savedDetails.title || savedDetails.description);
}
function editDetails(c) {
  editingDetailsClip = c;
  savedDetails = { title: c.userDetails?.title ?? '', description: c.userDetails?.description ?? '' };
  $('detailsTitle').value = c.userDetails?.title ?? '';
  $('detailsDescription').value = c.userDetails?.description ?? '';
  $('detailsClipName').textContent = `${displayHero(c)}${c.match.map ? ` · ${c.match.map}` : ''}`;
  $('detailsStatus').textContent = '';
  updateDetailsCounts();
  updateRestore();
  $('detailsEditor').showModal();
  $('detailsTitle').focus();
}
$('detailsTitle').addEventListener('input', () => { updateDetailsCounts(); updateRestore(); });
$('detailsDescription').addEventListener('input', () => { updateDetailsCounts(); updateRestore(); });
$('restoreDetails').onclick = () => {
  $('detailsTitle').value = savedDetails.title;
  $('detailsDescription').value = savedDetails.description;
  updateDetailsCounts(); updateRestore();
  $('detailsStatus').textContent = 'Saved text restored. Nothing has been changed yet.';
  $('detailsTitle').focus();
};
$('closeDetails').onclick = () => $('detailsEditor').close();
$('detailsEditor').addEventListener('cancel', (e) => { if (savingDetails) e.preventDefault(); });
$('detailsEditor').onclose = () => { editingDetailsClip = undefined; };
$('detailsForm').onsubmit = async (e) => {
  e.preventDefault();
  if (savingDetails || !editingDetailsClip) return;
  const clip = editingDetailsClip;
  savingDetails = true;
  for (const id of DETAIL_CONTROLS) $(id).disabled = true;
  $('detailsEditor').setAttribute('aria-busy', 'true');
  $('detailsStatus').textContent = 'Saving…';
  try {
    await clipper.setDetails(clip.videoFile, $('detailsTitle').value, $('detailsDescription').value);
    $('detailsEditor').close();
    await refreshLibrary();
    focusClipControl(clip.videoFile, '.more summary', 'q');
  } catch {
    $('detailsStatus').textContent = 'Your changes could not be saved. They are still here. Try again.';
  } finally {
    savingDetails = false;
    $('detailsEditor').removeAttribute('aria-busy');
    for (const id of DETAIL_CONTROLS) $(id).disabled = false;
    if ($('detailsEditor').open && $('detailsStatus').textContent.startsWith('Your changes')) $('saveDetails').focus();
  }
};
// Ctrl/Cmd+Enter saves from the multi-line field without leaving the keyboard.
$('detailsDescription').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('detailsForm').requestSubmit(); }
});

function clipRow(c) {
  const li = document.createElement('li');
  li.className = 'clip-card';
  li.dataset.videoFile = c.videoFile;
  const kills = finalHits(c).length;
  const when = new Date(c.createdAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const tags = c.tags.filter((t) => !t.includes(':'));
  const hasMic = c.audioTracks.length > 1;
  const tier = kills >= 5 ? 'k5' : kills >= 2 ? `k${kills}` : '';
  const assists = assistsOf(c).length;
  const untalliedClip = c.trigger === 'manual' ? 'Manual clip' : 'No Finals logged';
  const killLabel = kills || assists ? hitLabel(kills, assists) : untalliedClip;
  const clipKind = !kills && assists ? 'assist clip' : !kills && untalliedClip === 'Manual clip' ? 'manual clip' : 'clip';
  const dur = `${Math.floor(c.durationMs / 60000)}:${String(Math.floor(c.durationMs / 1000) % 60).padStart(2, '0')}`;
  li.innerHTML = `
    <button class="watch thumb" title="Watch this clip" aria-label="Watch ${clipKind}, ${hitAria(kills, assists)}, ${dur}">
      <img class="clip-cover" loading="lazy" alt="" src="file:///${esc(c.videoFile.replace(/\\/g, '/').replace(/\.mp4$/i, '.cover.jpg'))}">
      <span class="kills ${tier}">${killLabel}</span>
      <span class="play"><svg><use href="#i-play"/></svg></span>
      <span class="dur">${dur}</span>
    </button>
    <div class="meta">
      <div class="clip-title">
        <span class="score">score <b>${esc(c.score)}</b></span>
        ${c.userDetails?.title
        ? `<strong class="user-title" title="${esc(c.userDetails.title)}">${esc(c.userDetails.title)}</strong>`
        : `<strong>${esc(displayHero(c))}</strong>${c.match.map ? `<span class="map">${esc(c.match.map)}</span>` : ''}`}
        <button class="fav${c.favoritedAt ? ' on' : ''}" aria-pressed="${c.favoritedAt ? 'true' : 'false'}" aria-label="Favorite" title="${c.favoritedAt ? 'Remove from favorites' : 'Add to favorites'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-8-5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 6-8 11-8 11z"/></svg></button></div>
      ${c.userDetails?.title ? `<div class="clip-sub muted small">${esc(displayHero(c))}${c.match.map ? ` · ${esc(c.match.map)}` : ''}</div>` : ''}
      ${c.userDetails?.description ? `<p class="user-description">${esc(c.userDetails.description)}</p>` : ''}
      <p class="card-error small" role="alert" hidden></p>
      <div class="clip-when muted">${esc(when)} · ${(c.durationMs / 1000).toFixed(0)}s</div>
      ${c.localMatch?.source === 'user' ? `<p class="local-match small">Match reference (user-provided): ${esc(c.localMatch.reference)}</p>` : ''}
      ${c.ai?.summary ? `<p class="summary">“${esc(c.ai.summary)}”${c.ai.hype ? `<span class="hype">hype ${esc(c.ai.hype)}/10</span>` : ''}</p>` : ''}
      ${c.ai?.error ? `<div class="muted small">AI tagging failed: ${esc(c.ai.error)}</div>` : ''}
      ${tags.length ? `<div class="tags">${tags.map((t) => `<span class="tag">${esc(tagLabel(t))}</span>`).join('')}</div>` : ''}
      <div class="actions">
        <span class="stars" aria-label="Your rating">${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" class="${(c.rating ?? 0) >= n ? 'on' : ''}" aria-label="${n} star${n === 1 ? '' : 's'}">★</button>`).join('')}</span>
        ${hasMic ? `<label class="check" title="Use my mic track when this clip goes in a reel"><input type="checkbox" class="useMic" ${c.useMic ? 'checked' : ''}><span>Mic</span></label>` : '<span class="no-mic muted">No mic track</span>'}
        <details class="more">
          <summary title="More actions" aria-label="More actions"><svg><use href="#i-more"/></svg></summary>
          <div class="menu">
            ${aiReady() ? `<button class="aiTag">${c.ai && !c.ai.error ? 'Re-tag with AI' : 'Tag with AI'}</button>` : ''}
            <button class="exportGame">Export game audio</button>
            ${hasMic ? '<button class="exportMic">Export with mic</button>' : ''}
            <button class="show">Show file</button>
            <button class="editDetails">${c.userDetails ? 'Edit' : 'Add'} title &amp; description</button>
            <button class="editLocalMatch">${c.localMatch ? 'Edit' : 'Add'} match reference</button>
            <hr>
            <button class="delete danger" title="Move to the Recycle Bin">Delete</button>
          </div>
        </details>
      </div>
    </div>`;
  const cover = li.querySelector('.clip-cover');
  cover.addEventListener('error', () => cover.classList.add('missing'));
  const more = li.querySelector('.more');
  more.addEventListener('click', (e) => { if (e.target.closest('.menu button')) more.open = false; });
  li.querySelector('.watch').addEventListener('click', () => watchClip(c));
  li.querySelectorAll('[data-star]').forEach((b) =>
    b.addEventListener('click', async () => {
      try { await replace(await clipper.rate(c.videoFile, Number(b.dataset.star))); }
      catch (err) { toast(`Rating not saved. ${errorText(err)}`, 'error'); }
    }),
  );
  li.querySelector('.useMic')?.addEventListener('change', async (e) => {
    try { await replace(await clipper.setMic(c.videoFile, e.target.checked)); }
    catch (err) { e.target.checked = !e.target.checked; toast(`Mic choice not saved. ${errorText(err)}`, 'error'); }
  });
  li.querySelector('.delete').addEventListener('click', async () => {
    if (!await sixConfirm({ title: 'Delete this clip?', message: 'The clip moves to the Recycle Bin. You can restore it from there.', confirmLabel: 'Move to Recycle Bin', danger: true })) return;
    try {
      await clipper.deleteClip(c.videoFile);
      toast('Clip moved to the Recycle Bin.');
    } catch (err) { toast(`The clip could not be deleted. ${errorText(err)}`, 'error'); }
    await refreshLibrary();
  });
  const exportClip = async (withMic) => {
    const pending = toast(withMic ? 'Exporting with your mic…' : 'Exporting with game audio…', 'info', 120000);
    try {
      await clipper.exportClip(c.videoFile, withMic);
      pending.remove();
      toast('Export finished. Its folder is open.');
    } catch (err) {
      pending.remove();
      toast(`Export failed. ${errorText(err)}`, 'error');
    }
  };
  li.querySelector('.exportGame').addEventListener('click', () => exportClip(false));
  li.querySelector('.exportMic')?.addEventListener('click', () => exportClip(true));
  li.querySelector('.show').addEventListener('click', () => void Promise.resolve(clipper.show(c.videoFile)).catch((err) => toast(errorText(err), 'error')));
  li.querySelector('.editDetails').addEventListener('click', () => editDetails(c));
  const fav = li.querySelector('.fav');
  fav.setAttribute('aria-label', `Favorite ${c.userDetails?.title ?? c.hero ?? 'clip'}`);
  fav.addEventListener('click', async () => {
    const error = li.querySelector('.card-error');
    fav.disabled = true;
    error.hidden = true;
    try {
      await clipper.setFavorite(c.videoFile, !c.favoritedAt);
    } catch {
      error.textContent = 'Could not update favorite. Select the heart to try again.';
      error.hidden = false;
      fav.disabled = false;
      fav.focus();
      return;
    }
    await refreshLibrary();
    focusClipControl(c.videoFile, '.fav', 'fFavorites');
  });
  li.querySelector('.editLocalMatch').addEventListener('click', () => editLocalMatch(c));
  li.querySelector('.aiTag')?.addEventListener('click', async (e) => {
    const label = e.target.textContent;
    e.target.disabled = true;
    e.target.textContent = 'Tagging…';
    try { await replace(await clipper.aiTag(c.videoFile)); }
    catch (err) { toast(`AI tagging failed. ${errorText(err)}`, 'error'); }
    finally {
      e.target.disabled = false;
      e.target.textContent = label;
    }
  });
  return li;
}

// A clip was saved or changed (rating, mic): refresh counts and re-run the current filters.
async function replace(updated) {
  if (!updated) return;
  await refreshLibrary();
}

// ---------- library filters ----------
const activeTags = new Set();
let facetsGeneration = 0;
const PAGE_SIZE = 24;
const lastPageOffset = (total) => Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE;
let pageOffset = 0;
let pageMatches = 0;
let queryKey = '';
let queryGeneration = 0;

function currentQuery() {
  return {
    text: $('q').value,
    hero: $('fHero').value || undefined,
    map: $('fMap').value || undefined,
    gameType: $('fType').value || undefined,
    localMatchReference: $('fLocalMatch').value || undefined,
    favoritesOnly: $('fFavorites').getAttribute('aria-pressed') === 'true' || undefined,
    minKills: Number($('fKills').value) || undefined,
    minRating: Number($('fRating').value) || undefined,
    tags: [...activeTags],
    sort: $('sort').value,
  };
}

function fillSelect(el, facets, allLabel) {
  const keep = el.value;
  el.replaceChildren(new Option(allLabel, ''), ...facets.map((f) => new Option(`${f.value} (${f.count})`, f.value)));
  el.value = facets.some((f) => f.value === keep) ? keep : '';
}

async function refreshLibrary() {
  const generation = ++facetsGeneration;
  try {
    const f = await clipper.clipFacets();
    if (generation !== facetsGeneration) return;
    renderFacets(f);
  } catch {
    // Facets are supplemental. A failed facet read must not prevent loading the clips.
  }
  if (generation === facetsGeneration) await runQuery();
}

function renderFacets(f) {
  fillSelect($('fHero'), f.heroes, 'All heroes');
  fillSelect($('fMap'), f.maps, 'All maps');
  fillSelect($('fType'), f.gameTypes, 'All modes');
  fillSelect($('fLocalMatch'), f.localMatches ?? [], 'Any match reference');
  $('fFavoritesCount').textContent = String(f.favorites ?? 0);
  for (const t of [...activeTags]) if (!f.tags.some((x) => x.value === t)) activeTags.delete(t);
  $('tagChips').replaceChildren(
    ...f.tags.map((t) => {
      const b = document.createElement('button');
      b.className = `chip${activeTags.has(t.value) ? ' on' : ''}`;
      b.setAttribute('aria-pressed', String(activeTags.has(t.value)));
      b.textContent = `${tagLabel(t.value)} ${t.count}`;
      b.onclick = () => {
        if (activeTags.has(t.value)) activeTags.delete(t.value);
        else activeTags.add(t.value);
        b.classList.toggle('on', activeTags.has(t.value));
        b.setAttribute('aria-pressed', String(activeTags.has(t.value)));
        void runQuery();
      };
      return b;
    }),
  );
}

// Page the indexed query rather than cutting the library off after its first 200 clips.
// New filters start on page one; a background save/rating refresh keeps our current page.
async function runQuery(requestedOffset) {
  clearTimeout(queryTimer);
  const q = currentQuery(), key = JSON.stringify(q);
  const generation = ++queryGeneration;
  pageOffset = key !== queryKey ? 0 : Number.isSafeInteger(requestedOffset) ? Math.max(0, requestedOffset) : pageOffset;
  queryKey = key;
  const list = $('clipList');
  list.setAttribute('aria-busy', 'true');
  try {
    // A deletion can remove the last page while it is open. Fetch its new last page.
    for (;;) {
      const result = await clipper.queryClips({ ...q, offset: pageOffset, limit: PAGE_SIZE });
      if (generation !== queryGeneration) return;
      const lastOffset = lastPageOffset(result.total);
      if (pageOffset > lastOffset) { pageOffset = lastOffset; continue; }
      pageMatches = result.total;
      clips = result.items;
      $('retryLibrary').classList.add('hidden');
      renderClips(pageMatches, result.libraryTotal, result.summary);
      return;
    }
  } catch {
    if (generation !== queryGeneration) return;
    clips = [];
    pageMatches = 0;
    renderClips(0);
    $('retryLibrary').classList.remove('hidden');
  } finally {
    if (generation === queryGeneration) list.removeAttribute('aria-busy');
  }
}

let queryTimer;
function queueQuery() {
  clearTimeout(queryTimer);
  ++queryGeneration; // Invalidate in-flight answers as soon as the user types, even during debounce.
  queryTimer = setTimeout(runQuery, 150);
}

function renderPager(total) {
  const last = lastPageOffset(total);
  const focused = document.activeElement;
  $('libraryPager').classList.toggle('hidden', total === 0);
  $('pageControls').classList.toggle('hidden', total <= PAGE_SIZE);
  $('pageRange').textContent = total > 0
    ? `Showing ${pageOffset + 1}–${pageOffset + clips.length} of ${total} matching clip${total === 1 ? '' : 's'}`
    : '';
  $('firstClipPage').disabled = $('prevClipPage').disabled = pageOffset === 0;
  $('lastClipPage').disabled = $('nextClipPage').disabled = pageOffset >= last;
  // A button disabled at a boundary loses focus in Chromium. Keep keyboard visitors in the pager.
  if ($('pageControls').contains(focused) && (focused.disabled || total <= PAGE_SIZE)) {
    (total <= PAGE_SIZE ? $('q') : pageOffset === 0 ? $('nextClipPage') : $('prevClipPage')).focus({ preventScroll: true });
  }
}

$('firstClipPage').onclick = () => runQuery(0);
$('prevClipPage').onclick = () => runQuery(Math.max(0, pageOffset - PAGE_SIZE));
$('nextClipPage').onclick = () => runQuery(Math.min(pageOffset + PAGE_SIZE, lastPageOffset(pageMatches)));
$('lastClipPage').onclick = () => runQuery(lastPageOffset(pageMatches));
$('retryLibrary').onclick = () => runQuery();

function renderSummary(total, libraryTotal, summary) {
  $('statClips').textContent = libraryTotal === undefined ? '–' : String(total);
  $('statClipsDetail').textContent = libraryTotal === undefined ? '' :
    total === libraryTotal ? 'Across all pages' : String(libraryTotal) + ' in library';
  $('statKills').textContent = String(summary?.hitDetections ?? '–');
  $('statKillsDetail').textContent = !summary ? '' : summary.hitDetections === null ? 'No Finals saved' : 'Unverified clip data';
  const leaders = summary?.topHeroes ?? [];
  $('statHero').textContent = leaders.length === 1 ? leaders[0].value : leaders.length > 1 ? 'Tie (' + leaders.length + ')' : '–';
  $('statHero').title = leaders.map((hero) => hero.value).join(', ');
  $('statHeroDetail').textContent = leaders.length ? String(leaders[0].count) + (leaders[0].count === 1 ? ' clip' : ' clips') +
    (leaders.length > 1 ? ' each' : '') : summary ? 'No hero data' : '';
  $('statBest').textContent = String(summary?.bestRuleScore ?? '–');
  $('statBestDetail').textContent = !summary ? '' : summary.bestRuleScore === null ? 'Not scored' : 'Clip rules only';
}

function renderClips(total, libraryTotal, summary) {
  renderPager(total);
  $('clipList').replaceChildren(...clips.map(clipRow));
  $('count').textContent = libraryTotal === undefined ? '' :
    total === libraryTotal ? String(total) : `${total} of ${libraryTotal}`;
  renderSummary(total, libraryTotal, summary);
  const empty = $('emptyLibrary');
  empty.classList.toggle('hidden', clips.length > 0);
  const firstRun = libraryTotal === 0;
  $('emptyText').textContent = libraryTotal === undefined
    ? 'Your clips couldn’t be loaded. Try again to refresh this view.'
    : libraryTotal ? 'No clips match these filters.'
      : `No clips yet. Start Marvel Rivals and play, or press your manual clip hotkey (${$('manualClipHotkey').value || 'F9'}) during a match.`;
  $('emptyClearFilters').classList.toggle('hidden', !libraryTotal || clips.length > 0);
  $('emptySetup').classList.toggle('hidden', !firstRun);
  // New installs see the setup checklist open; once clips exist it stays as the user left it.
  if (firstRun && !setupShown) { setupShown = true; document.querySelector('.getting-started').open = true; }
}
let setupShown = false;

$('q').addEventListener('input', queueQuery);
$('fFavorites').addEventListener('click', () => {
  $('fFavorites').setAttribute('aria-pressed', String($('fFavorites').getAttribute('aria-pressed') !== 'true'));
  void runQuery();
});
for (const id of ['fHero', 'fMap', 'fType', 'fLocalMatch', 'fKills', 'fRating']) $(id).addEventListener('change', runQuery);
$('aiTagAll').addEventListener('click', async () => {
  if (!aiReady()) return;
  let n;
  try { n = await clipper.aiTagUntagged(); }
  catch (err) { toast(`AI tagging failed. ${errorText(err)}`, 'error'); return; }
  if (n == null) return;
  $('aiTagAll').querySelector('span').textContent = n ? `Tagging ${n} clip${n === 1 ? '' : 's'}…` : 'Every clip is tagged';
  setTimeout(() => ($('aiTagAll').querySelector('span').textContent = 'AI-tag untagged clips'), 4000);
});
$('emptyClearFilters').addEventListener('click', () => $('clearFilters').click());
$('emptySetup').addEventListener('click', () => showTab('settings'));
$('clearFilters').addEventListener('click', () => {
  $('q').value = '';
  for (const id of ['fHero', 'fMap', 'fType', 'fLocalMatch']) $(id).value = '';
  $('fKills').value = '0';
  $('fFavorites').setAttribute('aria-pressed', 'false');
  $('fRating').value = '0';
  activeTags.clear();
  for (const b of $('tagChips').querySelectorAll('.chip.on')) {
    b.classList.remove('on');
    b.setAttribute('aria-pressed', 'false');
  }
  void runQuery(0);
});

async function loadSettingsForm() {
  const s = await clipper.getSettings();
  $('rootFolder').value = s.rootFolder;
  saveUi.savedRoot = s.rootFolder;
  const mics = await clipper.listMics().catch(() => []);
  for (const m of mics) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.name + (m.isDefault ? ' (default)' : '');
    $('micDeviceId').appendChild(o);
  }
  // A saved choice that is not plugged in stays selectable, so merely opening Settings never changes it.
  if (s.micDeviceId && s.micDeviceId !== 'default' && !mics.some((m) => m.id === s.micDeviceId)) {
    const o = document.createElement('option');
    o.value = s.micDeviceId;
    o.textContent = 'Saved microphone (not connected)';
    $('micDeviceId').appendChild(o);
  }
  for (const f of fields) {
    const el = $(f);
    if (el.type === 'checkbox') el.checked = !!s[f];
    else el.value = s[f];
  }
  syncMic(mics.length);
  syncHitRule();
}

/** The microphone choices only matter while the mic is on. */
function syncMic(count) {
  const on = $('recordMic').checked;
  $('micDeviceId').disabled = !on;
  $('useMicInReelsByDefault').disabled = !on;
  if (typeof count === 'number') $('micDeviceId').dataset.devices = String(count);
  const none = $('micDeviceId').dataset.devices === '0';
  $('micHint').textContent = on
    ? (none ? 'No microphone was found. Plug one in or choose it in Windows sound settings; until then clips have no mic track.' : 'Your microphone is recorded on its own track, separate from the game sound. Each clip has its own switch for using it in a reel.')
    : 'Microphone recording is off, so clips have no mic track. Turn it on to record your voice on its own track, separate from the game sound.';
}
$('recordMic').addEventListener('change', () => syncMic());

function syncHitRule() {
  const enabled = $('limitAutoClips').checked;
  $('minimumFinalHits').disabled = !enabled;
  $('clipAssists').disabled = enabled;
  $('assistRuleNote').hidden = !enabled;
}
$('limitAutoClips').addEventListener('change', syncHitRule);

function readForm() {
  const patch = {};
  for (const f of fields) {
    const el = $(f);
    patch[f] = el.type === 'checkbox' ? el.checked : el.type === 'number' || f === 'fps' || 'number' in el.dataset ? Number(el.value) : el.value;
  }
  patch.engine = 'local';
  patch.rootFolder = $('rootFolder').value;
  return patch;
}

// ---------- settings auto-save ----------
// Every control saves itself: choices at once, typed values after a short pause. A value that is not
// valid shows its reason beside the field and is not sent. A failed save says why and offers Retry.
const NUMBER_RULES = {
  preRollSeconds: [3, 4, true], postRollSeconds: [3, 4, true], chainSeconds: [4, 20, true],
  hudScale: [0.5, 1.5, false], hudAspect: [0, 5, false],
};
function fieldProblem(id) {
  const el = $(id);
  if (id === 'manualClipHotkey') return window.sixHotkey.validateHotkey(el.value);
  const rule = NUMBER_RULES[id];
  if (!rule) return '';
  const text = el.value.trim();
  const n = Number(text);
  if (!text || !Number.isFinite(n)) return 'Enter a number.';
  if (n < rule[0] || n > rule[1]) return `Enter a value from ${rule[0]} to ${rule[1]}.`;
  if (rule[2] && !Number.isInteger(n)) return 'Use a whole number.';
  return '';
}
function showFieldProblem(id) {
  const el = $(id), msg = fieldProblem(id);
  let note = $('err-' + id);
  if (msg && !note) {
    note = document.createElement('p');
    note.id = 'err-' + id; note.className = 'field-error'; note.setAttribute('role', 'alert');
    (el.closest('label') ?? el).after(note);
  }
  if (note) note.textContent = msg;
  if (!msg && note) note.remove();
  el.setAttribute('aria-invalid', msg ? 'true' : 'false');
  if (msg) el.setAttribute('aria-describedby', 'err-' + id); else if (el.getAttribute('aria-describedby') === 'err-' + id) el.removeAttribute('aria-describedby');
  return msg;
}
const saveUi = { timer: 0, saving: false, again: false, savedRoot: '' };
function setSaveState(state, text, retry = false) {
  const bar = document.querySelector('.save-bar');
  bar.dataset.state = state;
  const status = $('settingsSaveStatus');
  status.textContent = text;
  status.setAttribute('role', state === 'error' ? 'alert' : 'status');
  $('settingsRetry').classList.toggle('hidden', !retry);
}
async function saveNow() {
  clearTimeout(saveUi.timer);
  if (saveUi.saving) { saveUi.again = true; return; }
  const bad = fields.filter((f) => showFieldProblem(f));
  if (bad.length) { setSaveState('error', 'Not saved. Fix the highlighted setting first.'); return; }
  saveUi.saving = true; saveUi.again = false;
  setSaveState('saving', 'Saving…');
  const patch = readForm();
  const folderChanged = patch.rootFolder !== saveUi.savedRoot;
  try {
    const saved = await clipper.setSettings(patch);
    saveUi.savedRoot = patch.rootFolder;
    if (ai) { ai.tagAuto = saved.tagAuto; renderTagAuto(); }
    setSaveState('saved', folderChanged ? `Saved. Library folder is now ${patch.rootFolder}. Clips in the old folder stay there.` : 'Saved');
    if (folderChanged) void refreshLibrary();
  } catch (err) {
    if (folderChanged) $('rootFolder').value = saveUi.savedRoot; // keep showing the folder that is really in use
    setSaveState('error', `Not saved. ${errorText(err)}${folderChanged ? ' The library folder was not changed.' : ''}`, true);
  } finally {
    saveUi.saving = false;
    if (saveUi.again) void saveNow();
  }
}
function scheduleSave(delay) {
  clearTimeout(saveUi.timer);
  setSaveState('pending', 'Saving soon…');
  saveUi.timer = setTimeout(saveNow, delay);
}
for (const f of fields) {
  const el = $(f);
  if (el.type === 'checkbox' || el.tagName === 'SELECT') el.addEventListener('change', () => scheduleSave(100));
  else {
    el.addEventListener('input', () => { if (showFieldProblem(f)) { clearTimeout(saveUi.timer); setSaveState('error', 'Not saved. Fix the highlighted setting first.'); } else scheduleSave(700); });
    el.addEventListener('change', () => { if (!showFieldProblem(f)) scheduleSave(0); });
  }
}
$('settingsRetry').addEventListener('click', () => saveNow());
$('pickFolder').addEventListener('click', async () => {
  const p = await clipper.pickFolder();
  if (!p || p === $('rootFolder').value) return;
  $('rootFolder').value = p;
  await saveNow();
});
$('openFolder').addEventListener('click', () => clipper.openFolder());
$('sort').addEventListener('change', runQuery);

clipper.onStatus(renderStatus);

// ---------- updates ----------
function renderUpdate(u) {
  if (!u) return;
  if (u.current) $('aboutVersion').textContent = `version ${u.current}`;
  const text = $('updateText'), install = $('updateInstall'), check = $('updateCheck'), cancel = $('updateCancel'), bar = $('updateBar');
  const lines = {
    idle: `You have version ${u.current}.`,
    checking: `You have version ${u.current}. Checking ${u.channel === 'beta' ? 'for beta updates' : 'GitHub'}…`,
    'up-to-date': u.message ? `You have version ${u.current}. ${u.message}` : `You have the latest version (${u.current}).`,
    available: u.channel === 'beta' ? `Beta ${u.latest} is available (you have ${u.current}). It downloads from the private community server and installs only when you say so.` : `Version ${u.latest} is out (you have ${u.current}).`,
    downloading: `Downloading version ${u.latest}…${u.progress != null ? ` ${Math.round(u.progress * 100)}%` : ''}`,
    ready: `Version ${u.latest} is downloaded and ready to install.`,
    waiting: `Version ${u.latest} is ready. ${u.message ?? ''}`,
    installing: u.message ?? 'Installing…',
    error: u.message ?? 'Something went wrong.',
  };
  text.textContent = lines[u.phase] ?? '';
  // Private beta: a banner on every tab, and the release notes beside the button.
  const notes = $('updateNotes');
  notes.textContent = u.channel === 'beta' && u.notes && ['available', 'ready', 'waiting'].includes(u.phase) ? `What's new: ${u.notes}` : '';
  notes.classList.toggle('hidden', !notes.textContent);
  const banner = $('updateBanner');
  const bannerOn = u.channel === 'beta' && ['available', 'ready', 'waiting'].includes(u.phase);
  banner.classList.toggle('hidden', !bannerOn);
  if (bannerOn) {
    $('updateBannerText').textContent = u.phase === 'waiting' ? `Update available: beta ${u.latest} is ready. ${u.message ?? ''}` : `Update available: beta ${u.latest} (you have ${u.current}).`;
    $('updateBannerAction').textContent = u.phase === 'waiting' ? 'Install now anyway' : 'Update…';
    $('updateBannerAction').dataset.force = u.phase === 'waiting' ? '1' : '';
  }
  const busy = ['checking', 'downloading', 'installing'].includes(u.phase);
  check.disabled = busy;
  const canInstall = ['available', 'ready', 'waiting'].includes(u.phase) || (u.phase === 'error' && u.latest && u.latest !== u.current);
  install.classList.toggle('hidden', !canInstall);
  // Waiting on the game or a clip: you can still install right away (e.g. the game is already closed).
  install.textContent = u.phase === 'waiting' ? 'Install now anyway' : `Update to ${u.latest ?? 'latest'}`;
  install.dataset.force = u.phase === 'waiting' ? '1' : '';
  cancel.classList.toggle('hidden', u.phase !== 'waiting');
  bar.classList.toggle('hidden', u.phase !== 'downloading');
  bar.firstElementChild.style.width = `${Math.round((u.progress ?? 0) * 100)}%`;
  // A dot on the Settings tab when there is something new.
  const tab = document.querySelector('.tab[data-tab="settings"]');
  const show = ['available', 'ready', 'waiting'].includes(u.phase);
  let dot = tab.querySelector('.dot');
  if (show && !dot) {
    dot = document.createElement('span'); dot.className = 'dot'; dot.title = 'Update available';
    const label = document.createElement('i'); label.className = 'sr-only'; label.textContent = ' (update available)';
    dot.append(label); tab.append(dot);
  }
  if (!show && dot) dot.remove();
}
const updateAction = (fn) => async () => {
  try { renderUpdate(await fn()); }
  catch (err) { toast(`Update problem: ${errorText(err)}`, 'error'); }
};
$('updateCheck').addEventListener('click', updateAction(() => clipper.update.check()));
async function confirmAndInstall(force) {
  if (!await sixConfirm({ title: 'Install the update?', message: 'SixStack closes, installs the new version and opens again. Your clips stay where they are. A Studio export that is still running gets stopped.', confirmLabel: 'Install and restart' })) return;
  await updateAction(() => clipper.update.install(force))();
}
$('updateInstall').addEventListener('click', () => confirmAndInstall($('updateInstall').dataset.force === '1'));
$('updateBannerAction').addEventListener('click', () => confirmAndInstall($('updateBannerAction').dataset.force === '1'));
$('updateCancel').addEventListener('click', updateAction(() => clipper.update.cancel()));
clipper.update.onStatus(renderUpdate);
clipper.update.status().then(renderUpdate).catch(() => {});
clipper.onClip(replace);

// ---------- tabs ----------
let studioMounted = false;
const PAGES = {
  clipper: ['Clips', 'Review and rank your saved clips.'],
  studio: ['Studio', 'Turn your best clips into reels, TikToks and videos.'],
  settings: ['Settings', 'Recording, Final detection, updates and your AI account.'],
};
function showTab(name) {
  const [title, sub] = PAGES[name] ?? [name, ''];
  $('pageTitle').textContent = title;
  $('pageSub').textContent = sub;
  document.body.dataset.tab = name;
  document.querySelectorAll('.tab').forEach((t) => {
    const active = t.dataset.tab === name;
    t.classList.toggle('active', active);
    if (active) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('hidden', v.id !== `tab-${name}`));
  $('pageTitle').focus();
  if (name === 'studio' && !studioMounted) {
    studioMounted = true;
    // The Studio is a separate ES module (renderer/studio/index.js) that owns #studio-root.
    import('./studio/index.js')
      .then((m) => m.mount($('studio-root')))
      .catch((err) => {
        studioMounted = false;
        console.warn('Studio could not load', err);
        const root = $('studio-root');
        const msg = document.createElement('p');
        msg.textContent = 'The Studio could not open. Your clips are safe. Try again, or restart the app if this keeps happening.';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Try again';
        retry.onclick = () => { root.replaceChildren(); showTab('studio'); };
        root.replaceChildren(msg, retry);
      });
  }
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));

$('setupRecording').addEventListener('click', () => showTab('settings'));
$('accountBadge').addEventListener('click', () => {
  showTab('settings');
  document.querySelector('#accountList')?.closest('.card')?.scrollIntoView({ block: 'start' });
});

// ---------- sign-in ----------
const LABEL = { claude: 'Claude', codex: 'ChatGPT' };
const CLI = { claude: 'Claude Code', codex: 'Codex' };
let ai = null;

function providerState(s) {
  if (!s.installed) return { text: `Needs the free ${CLI[s.provider]} app first.`, action: `Install ${CLI[s.provider]}`, kind: 'install' };
  if (!s.loggedIn) return { text: 'Installed, not signed in.', action: `Sign in with ${LABEL[s.provider]}`, kind: 'login' };
  return { text: 'Signed in.', action: `Use ${LABEL[s.provider]}`, kind: 'use' };
}

async function doAction(provider, kind, btn, statusEl) {
  if (kind === 'install') {
    await clipper.ai.install(provider);
    statusEl.textContent = 'Installer opened in a PowerShell window. When it finishes, click Check again.';
    btn.textContent = 'Check again';
    btn.onclick = () => refreshAi();
    return;
  }
  if (kind === 'login') {
    btn.disabled = true;
    statusEl.textContent = 'Finish signing in in your browser…';
    const r = await clipper.ai.login(provider);
    btn.disabled = false;
    if (!r.loggedIn) statusEl.textContent = 'Sign-in did not finish. Try again.';
    else enterApp();
    await refreshAi();
    return;
  }
  await clipper.ai.use(provider);
  enterApp();
  await refreshAi();
}

function renderProviderCards(container, statuses, compact) {
  container.querySelectorAll('.provider').forEach((card) => {
    const p = card.dataset.provider;
    const st = providerState(statuses[p]);
    const statusEl = card.querySelector('.pstatus');
    const btn = card.querySelector('.act');
    const active = ai.provider === p && statuses[p].loggedIn;
    const acct = statuses[p].account ? ` (${statuses[p].account})` : '';
    statusEl.textContent = active ? `Signed in${acct}, active. Uses the ${CLI[p]} login on this PC.` : st.text;
    btn.textContent = active ? 'Active' : st.action;
    btn.disabled = active;
    btn.onclick = () => doAction(p, st.kind, btn, statusEl).catch((err) => {
      btn.disabled = false;
      statusEl.textContent = `That didn’t work: ${errorText(err)}`;
    });
    const out = card.querySelector('.logout');
    if (out) {
      out.classList.toggle('hidden', !statuses[p].loggedIn);
      out.onclick = async () => {
        try { await clipper.ai.logout(p); } catch (err) { toast(`Sign-out failed. ${errorText(err)}`, 'error'); }
        await refreshAi().catch(() => {});
      };
    }
  });
}

function buildAccountList() {
  $('accountList').innerHTML = ['claude', 'codex']
    .map((p) => `<div class="provider" data-provider="${p}"><h2>${LABEL[p]}</h2><p class="pstatus muted"></p><span class="row"><button class="primary act"></button><button class="logout hidden">Sign out</button></span></div>`)
    .join('');
}

async function refreshAi() {
  ai = await clipper.ai.status();
  renderProviderCards($('signin'), ai, false);
  renderProviderCards($('accountList'), ai, true);
  const active = ai.provider !== 'none' && ai[ai.provider]?.loggedIn ? LABEL[ai.provider] : null;
  const acct = active && ai[ai.provider].account ? ` (${ai[ai.provider].account})` : '';
  $('accountBadge').textContent = active ? `AI: ${active}${acct}` : 'Local mode · AI off';
  // Bulk tagging is an AI action; local-only users never see a control that cannot work.
  $('aiTagAll').classList.toggle('hidden', !aiReady());
  renderTagAuto();
  return ai;
}

function renderTagAuto() {
  const enabled = !!ai?.tagAuto;
  $('tagAuto').textContent = enabled ? 'Turn off automatic tagging' : 'Allow automatic tagging';
  $('tagAuto').disabled = !enabled && !aiReady();
  $('tagAutoStatus').textContent = enabled ? 'Automatic tagging is on for this AI provider and library.' :
    aiReady() ? 'Automatic tagging is off.' : 'Choose a signed-in AI provider in Account to enable tagging.';
}

$('tagAuto').addEventListener('click', async () => {
  $('tagAuto').disabled = true;
  try { ai.tagAuto = await clipper.setAutomaticTagging(!ai.tagAuto); }
  catch (err) {
    // Make a failed durable opt-out visible. The running app already stopped tag jobs.
    ai.tagAuto = false;
    toast(`Automatic tagging setting not saved. ${errorText(err)}`, 'error');
  }
  finally { renderTagAuto(); }
});

function enterApp() {
  $('signin').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('pageTitle').focus();
}

$('skipSignin').addEventListener('click', async () => {
  await clipper.ai.use('none');
  enterApp();
  void refreshAi().catch(showSigninError);
});

function showSigninError() {
  $('signinStatus').textContent = 'AI status is unavailable. You can continue locally or try the account controls again in Settings.';
  $('signinStatus').classList.remove('hidden');
}

// ---------- boot ----------
(async () => {
  buildAccountList();
  // A missing provider helper must not block access to local clips.
  let s;
  try { s = await refreshAi(); }
  catch { showSigninError(); }
  const signedIn = s && s.provider !== 'none' && s[s.provider]?.loggedIn;
  if (s?.onboarded && (signedIn || s.provider === 'none')) enterApp();
  else { $('signin').classList.remove('hidden'); $('welcomeTitle').focus(); }

  renderStatus(await clipper.status());
  // Keep the kill-detection numbers fresh while Settings is open.
  setInterval(async () => {
    if (!$('tab-settings').classList.contains('hidden')) renderDetection(await clipper.status());
  }, 3000);
  await loadSettingsForm();
  await refreshLibrary();
})();
