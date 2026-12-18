// The Editing Studio. Mounted by the shell into #studio-root (see docs/studio-interface.md).
// State lives here; the main process plans, renders and stores everything (studio:* channels).

import { api } from './api.js';
import { clear, debounce, fileUrl, fmtTime, h, select, slider, toast, toggle } from './dom.js';
import { clipHue, createTimeline } from './timeline.js';
import { PLATFORM_OF_FORMAT, formatOfFile, openAccounts, openFreeSearch, platformLabel, uploadRequest } from './share.js';

const S = {
  init: null,
  project: null,
  projects: [],
  timeline: null,
  library: [],
  tracks: [],
  sel: null,
  leftTab: 'ideas',
  rightTab: 'style',
  job: null,
  preview: null,
  suggest: null,
  aiIdeas: null,
  filters: { q: '', minKills: 0, sort: 'score', hero: '', map: '', gameType: '', minRating: 0 },
  /** Clip ids that match the filters, in order, from the Library index. null until the first answer. */
  clipView: null,
  facets: null,
  busy: {},
  safeZones: true,
  styleUndo: null,
  publish: [],
  uploads: [],
  ideas: null,
  ideaRequest: '',
};
let root;
const E = {};
const audio = new Audio();
let playingTrack = null;

const store = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
};

// ---------- helpers ----------

const fmt = () => S.init.formats.find((f) => f.id === S.project.format) ?? S.init.formats[0];
const vertical = () => fmt().height >= fmt().width;
const trackOf = (id) => S.tracks.find((t) => t.id === id);
const currentTrack = () => (S.project?.music ? trackOf(S.project.music.trackId) : undefined);
const clipByUid = (uid) => S.project.clips.find((c) => c.uid === uid);
const planKey = () => JSON.stringify(S.project?.clips) + JSON.stringify(S.timeline?.segments?.map((s) => [s.src, s.out]) ?? []) + JSON.stringify(S.project?.style) + JSON.stringify(S.project?.mix) + JSON.stringify(S.project?.music) + JSON.stringify([S.project?.fps,S.project?.format,S.project?.targetSeconds,S.project?.order,S.project?.heroUid]) + JSON.stringify(S.project?.captions) + JSON.stringify(S.project?.intro) + JSON.stringify(S.project?.outro ?? null) + JSON.stringify([S.project?.musicCuts ?? null, S.project?.ending ?? null, S.project?.overlays ?? null, S.project?.subtitles ?? null]);
const pct = (v) => `${Math.round(v * 100)}%`;
const x100 = (v) => `${Math.round(v * 100)}`;

function busy(key, on) {
  S.busy[key] = on;
}

async function guarded(key, fn, okMsg) {
  if (S.busy[key]) return;
  busy(key, true);
  renderAll();
  try {
    const r = await fn();
    if (okMsg) toast(root, okMsg);
    return r;
  } catch (err) {
    toast(root, err.message || String(err), 'error', 7000);
  } finally {
    busy(key, false);
    renderAll();
  }
}

// ---------- persistence ----------

// The pending save is bound to the project that was edited, so switching reels can't save the wrong one.
const saveSoon = debounce(async (proj = S.project) => {
  if (!proj) return;
  try {
    const saved = await api.projects.save(proj);
    proj.updatedAt = saved.updatedAt;
    const row = S.projects.find((p) => p.id === saved.id);
    if (row) Object.assign(row, { name: saved.name, updatedAt: saved.updatedAt, clips: saved.clips.length });
  } catch (err) {
    toast(root, `Couldn't save: ${err.message}`, 'error');
  }
}, 600);

const planSoon = debounce(async () => {
  if (!S.project) return;
  try {
    S.timeline = await api.plan(S.project);
  } catch (err) {
    S.timeline = null;
    toast(root, `Couldn't plan the edit: ${err.message}`, 'error');
  }
  renderCenter();
  renderStrip();
  drawTL();
}, 120);

/** Apply a change to the project, then save and re-plan. */
// ---------- undo / redo ----------
// Every edit goes through change(), which keeps a copy of the reel before it.
// Quick bursts (dragging a slider, typing, dragging on the timeline) become one step.
const UNDO_LIMIT = 100;
const MERGE_MS = 700;
const hist = { projectId: null, past: [], future: [], lastAt: 0 };

function resetHistory() {
  hist.projectId = S.project?.id ?? null;
  hist.past = [];
  hist.future = [];
  hist.lastAt = 0;
  undoButtons();
}

function undoButtons() {
  if (E.undoBtn) E.undoBtn.disabled = !hist.past.length;
  if (E.redoBtn) E.redoBtn.disabled = !hist.future.length;
}

function recordUndo() {
  if (hist.projectId !== S.project.id) resetHistory();
  const now = Date.now();
  if (now - hist.lastAt > MERGE_MS || !hist.past.length) {
    hist.past.push(structuredClone(S.project));
    if (hist.past.length > UNDO_LIMIT) hist.past.shift();
  }
  hist.future = [];
  hist.lastAt = now;
  undoButtons();
}

function restore(snapshot) {
  S.project = snapshot;
  const entry = S.projects.find((x) => x.id === snapshot.id);
  if (entry) Object.assign(entry, { name: snapshot.name, clips: snapshot.clips.length });
  if (S.sel && !snapshot.clips.some((c) => c.uid === S.sel)) S.sel = null;
  S.preview = null;
  saveSoon(S.project);
  planSoon.flush();
  renderAll();
  undoButtons();
  renderButtons();
}

function undo() {
  if (hist.projectId !== S.project?.id || !hist.past.length) return;
  hist.future.push(structuredClone(S.project));
  hist.lastAt = 0;
  restore(hist.past.pop());
  toast(root, 'Undone', 'info', 1200);
}

function redo() {
  if (hist.projectId !== S.project?.id || !hist.future.length) return;
  hist.past.push(structuredClone(S.project));
  hist.lastAt = 0;
  restore(hist.future.pop());
  toast(root, 'Redone', 'info', 1200);
}

function change(fn, parts = []) {
  recordUndo();
  fn(S.project);
  saveSoon(S.project);
  planSoon();
  for (const p of parts) p();
  renderButtons();
}

async function openProject(id) {
  if (saveSoon.pending()) saveSoon.flush();
  const p = id ? await api.projects.get(id) : null;
  S.project = p ?? (await api.projects.create({ format: 'tiktok', styleId: 'montage' }));
  if (!S.projects.some((x) => x.id === S.project.id)) S.projects.unshift({ id: S.project.id, name: S.project.name, updatedAt: S.project.updatedAt, clips: S.project.clips.length });
  store.set('studio:last', S.project.id);
  S.sel = null;
  S.preview = null;
  S.suggest = null;
  S.aiIdeas = null;
  S.review = null;
  S.reviewError = null;
  S.revisionStatus = null;
  S.styleUndo = null;
  resetHistory();
  planSoon.flush();
  refreshSuggestions();
  renderAll();
}

// ---------- mount ----------

export async function mount(el) {
  root = el;
  root.classList.remove('panel');
  root.classList.add('st');
  root.closest('.view')?.classList.add('st-view');
  if (!document.querySelector('link[data-studio]')) {
    document.head.append(h('link', { rel: 'stylesheet', href: 'studio/studio.css', 'data-studio': '1' }));
  }
  clear(root, h('div', { class: 'st-loading' }, 'Opening the studio…'));

  try {
    const [init, projects, library, tracks] = await Promise.all([api.init(), api.projects.list(), api.clips(), api.music.list()]);
    Object.assign(S, { init, projects, library, tracks });
    refreshClipView();
  } catch (err) {
    clear(root, h('div', { class: 'st-loading error' }, `The studio couldn't start: ${err.message}`));
    return;
  }
  build();
  api.on('studio:render:progress', onProgress);
  api.on('studio:publish:progress', onUploadProgress);
  S.publish = await api.publish.status().catch(() => []);
  api.on('studio:music:progress', (m) => toast(root, m.message));
  api.on('studio:music:updated', (t) => {
    upsertTrack(t);
    renderLeft();
    drawTL();
  });
  window.clipper?.onClip?.(async () => {
    S.library = await api.clips().catch(() => S.library);
    S.facets = null;
    refreshClipView();
  });
  audio.addEventListener('ended', () => {
    playingTrack = null;
    renderLeft();
  });
  window.addEventListener('resize', debounce(drawTL, 50));
  document.addEventListener('keydown', onKey);
  await openProject(store.get('studio:last'));
  api.music
    .analyzePending()
    .then((t) => {
      S.tracks = t;
      renderLeft();
    })
    .catch(() => undefined);
}

function upsertTrack(t) {
  const i = S.tracks.findIndex((x) => x.id === t.id);
  if (i >= 0) S.tracks[i] = t;
  else S.tracks.unshift(t);
}

function build() {
  E.top = h('div', { class: 'st-top' });
  E.left = h('aside', { class: 'st-left' });
  E.center = h('section', { class: 'st-center' });
  E.right = h('aside', { class: 'st-right' });
  E.tl = createTimeline({
    fileUrl,
    onSelect: (uid) => (uid ? selectClip(uid) : ((S.sel = null), renderRight(), renderStrip(), drawTL())),
    onSeek: (t, at) => seekProgram(t, at),
    onTrim: trimClip,
    onMove: (from, to) => change((p) => {
      const [m] = p.clips.splice(from, 1);
      p.clips.splice(to, 0, m);
      p.order = 'manual';
    }, [renderStrip, renderRight]),
    onSplit: splitClip,
    onSelectJump: () => {
      S.rightTab = 'audio';
      renderRight();
    },
    onMoveJump: (i, at) => change((p) => {
      p.musicCuts[i].at = Math.round(at * 1000) / 1000;
      p.musicCuts.sort((a, b) => a.at - b.at);
    }, [renderRight]),
    onAddJump: (at, length) => change((p) => {
      p.musicCuts = [...(p.musicCuts ?? []).filter((c) => Math.abs(c.at - at) > 0.01), { at: Math.round(at * 1000) / 1000, length }].sort((a, b) => a.at - b.at);
    }, [renderRight]),
    onDelete: (what) => {
      if (what.uid) removeClip(what.uid);
      else if (what.jump !== undefined) change((p) => p.musicCuts.splice(what.jump, 1), [renderRight]);
    },
  });
  E.scrub = h('video', { class: 'st-scrubview hidden', muted: true, preload: 'auto', playsInline: true });
  E.strip = h('div', { class: 'st-strip' });
  E.banner = h('div', { class: 'st-banner hidden' });
  clear(
    root,
    E.banner,
    E.top,
    h('div', { class: 'st-main' }, E.left, E.center, E.right),
    h('div', { class: 'st-bottom' }, E.tl.el, E.strip),
  );
  if (!S.init.ffmpeg.ok) {
    E.banner.classList.remove('hidden');
    E.banner.textContent = `Rendering is unavailable: ${S.init.ffmpeg.problem}`;
  }
}

function renderAll() {
  if (!S.project || !E.top) return;
  renderTop();
  renderLeft();
  renderCenter();
  renderRight();
  renderStrip();
  drawTL();
}

// ---------- top bar ----------

function renderTop() {
  const p = S.project;
  const projSel = h(
    'select',
    {
      class: 'st-project',
      title: 'Your reels',
      onchange: async (e) => {
        if (e.target.value === '__new') {
          if (saveSoon.pending()) saveSoon.flush();
          const created = await api.projects.create({ format: p.format, styleId: p.style.id });
          S.projects.unshift({ id: created.id, name: created.name, updatedAt: created.updatedAt, clips: 0 });
          await openProject(created.id);
        } else if (e.target.value === '__manage') {
          e.target.value = p.id;
          openManageReels();
        } else await openProject(e.target.value);
      },
    },
    S.projects.map((x) => h('option', { value: x.id, selected: x.id === p.id }, reelLabel(x))),
    h('option', { value: '__new' }, '+ New reel'),
    S.projects.length > 1 ? h('option', { value: '__manage' }, 'Remove old reels…') : null,
  );
  const name = h('input', {
    class: 'st-name',
    value: p.name,
    maxlength: 80,
    title: 'Reel name (used in the file name)',
    oninput: (e) =>
      change((pr) => {
        pr.name = e.target.value;
        const row = S.projects.find((x) => x.id === pr.id);
        if (row) row.name = e.target.value;
      }),
    onchange: () => renderTop(),
  });
  const formats = h(
    'div',
    { class: 'st-seg', role: 'group', 'aria-label': 'Format' },
    S.init.formats.map((f) =>
      h(
        'button',
        {
          class: f.id === p.format ? 'on' : '',
          title: `${f.width}×${f.height}, ${f.fps} fps. Best at ${f.idealSeconds[0]}–${f.idealSeconds[1]} s.`,
          onclick: () =>
            change(
              (pr) => {
                pr.format = f.id;
                pr.fps = f.fps;
                S.preview = null;
              },
              [renderTop, renderCenter, renderRight, refreshSuggestions],
            ),
        },
        f.label.replace('Instagram ', '').replace('YouTube ', 'YT '),
      ),
    ),
  );
  clear(
    E.top,
    projSel,
    name,
    formats,
    h('div', { class: 'st-spacer' }),
    h(
      'div',
      { class: 'st-menu' },
      (E.undoBtn = h('button', { title: 'Undo (Ctrl+Z)', 'aria-label': 'Undo', disabled: !hist.past.length, onclick: undo }, 'Undo')),
      (E.redoBtn = h('button', { title: 'Redo (Ctrl+Shift+Z or Ctrl+Y)', 'aria-label': 'Redo', disabled: !hist.future.length, onclick: redo }, 'Redo')),
      // Uploads are optional and parked for now: the button shows once an account has keys.
      S.publish.some((x) => x.configured)
        ? h('button', { title: 'Connect YouTube, TikTok and Instagram for uploading', onclick: () => openAccounts(root, S, () => (renderTop(), renderCenter())) }, `Accounts${S.publish.some((x) => x.connected) ? ` (${S.publish.filter((x) => x.connected).length})` : ''}`)
        : null,
      h('button', { title: 'Duplicate this reel', onclick: async () => {
        if (saveSoon.pending()) saveSoon.flush();
        const d = await api.projects.duplicate(p.id);
        S.projects.unshift({ id: d.id, name: d.name, updatedAt: d.updatedAt, clips: d.clips.length });
        await openProject(d.id);
      } }, 'Duplicate'),
      h('button', { title: 'Delete this reel (your clips and exports stay)', onclick: () => removeReels([p.id]) }, 'Delete'),
    ),
    (E.previewBtn = h('button', { class: 'st-btn', onclick: () => startRender({ preview: true }) }, 'Preview')),
    (E.exportBtn = h('button', { class: 'st-btn primary', onclick: openExport }, 'Export')),
  );
  renderButtons();
}

/** Preview/Export follow the reel's clip count after every edit, not only after a full top-bar render. */
function renderButtons() {
  const rendering = !!S.job && !['done', 'error', 'cancelled'].includes(S.job.stage);
  const off = rendering || !S.project?.clips.length || !S.init.ffmpeg.ok;
  for (const b of [E.previewBtn, E.exportBtn]) if (b) b.disabled = off;
}

/** A reel's name in the picker, with its date when another reel has the same name. */
function reelLabel(x) {
  const twin = S.projects.some((y) => y.id !== x.id && y.name.trim() === x.name.trim());
  return twin ? `${x.name} (${new Date(x.updatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })})` : x.name;
}

/** Delete reel projects after one confirm. Clips and exported videos are never touched. */
async function removeReels(ids) {
  if (!ids.length) return false;
  const names = S.projects.filter((x) => ids.includes(x.id)).map((x) => `"${x.name}"`);
  const what = ids.length === 1 ? names[0] ?? 'this reel' : `${ids.length} reels`;
  if (!await window.sixConfirm({ title: `Delete ${what}?`, message: 'Your clips and exported videos are kept.', confirmLabel: 'Delete', danger: true })) return false;
  const current = S.project?.id;
  const unsaved = ids.includes(current) && saveSoon.pending();
  if (ids.includes(current)) saveSoon.cancel();
  else if (saveSoon.pending()) saveSoon.flush();
  for (const id of ids) {
    try {
      await api.projects.remove(id);
      S.projects = S.projects.filter((x) => x.id !== id);
    } catch (err) {
      toast(root, `Couldn't delete a reel: ${err.message}`, 'error', 7000);
    }
  }
  // Only leave the open reel if it really went; otherwise keep it and its unsaved edits.
  if (ids.includes(current) && !S.projects.some((x) => x.id === current)) await openProject(S.projects[0]?.id);
  else {
    if (unsaved) saveSoon();
    renderTop();
  }
  return true;
}

/** A list of every reel with checkboxes, to clear out old ones in one go. */
function openManageReels() {
  const picked = new Set();
  const close = () => wrap.remove();
  const count = h('span', { class: 'st-note' });
  const del = h('button', { class: 'st-btn danger', disabled: true }, 'Delete selected');
  const sync = () => {
    del.disabled = !picked.size;
    del.textContent = picked.size ? `Delete ${picked.size} selected` : 'Delete selected';
    count.textContent = `${S.projects.length} reels`;
  };
  const list = h(
    'div',
    { class: 'st-reel-list' },
    S.projects.map((x) =>
      h(
        'label',
        { class: 'st-reel-row' },
        h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? picked.add(x.id) : picked.delete(x.id), sync()) }),
        h('span', { class: 'st-reel-name' }, x.name, x.id === S.project?.id ? h('em', {}, ' (open now)') : null),
        h('span', { class: 'st-note' }, `${x.clips} clip${x.clips === 1 ? '' : 's'} · ${new Date(x.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`),
      ),
    ),
  );
  del.onclick = async () => {
    if (await removeReels([...picked])) close();
  };
  const wrap = h(
    'div',
    { class: 'st-modal', onclick: (e) => e.target === wrap && close() },
    h(
      'div',
      { class: 'st-dialog' },
      h('div', { class: 'st-row' }, h('h2', {}, 'Remove old reels'), h('div', { class: 'st-spacer' }), h('button', { class: 'st-x', title: 'Close', onclick: close }, '×')),
      h('p', { class: 'st-note' }, 'Only the reel projects are deleted. Your clips and exported videos stay where they are.'),
      list,
      h('div', { class: 'st-row' }, count, h('div', { class: 'st-spacer' }), h('button', { class: 'st-btn', onclick: close }, 'Cancel'), del),
    ),
  );
  sync();
  root.append(wrap);
}

// ---------- left: clips and music ----------

function renderLeft() {
  if (!E.left || !S.project) return;
  const tabs = h(
    'div',
    { class: 'st-tabs' },
    [['ideas', 'Create reel'], ['clips', `Clips (${S.library.length})`], ['music', `Music (${S.tracks.length})`]].map(([id, label]) =>
      h('button', { class: S.leftTab === id ? 'on' : '', onclick: () => ((S.leftTab = id), renderLeft()) }, label),
    ),
  );
  clear(E.left, tabs, S.leftTab === 'clips' ? clipsPanel() : S.leftTab === 'ideas' ? ideasPanel() : musicPanel());
}

const thumbObserver = new IntersectionObserver(
  (entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const v = en.target;
      if (!v.src && v.dataset.src) v.src = v.dataset.src;
      thumbObserver.unobserve(v);
    }
  },
  { rootMargin: '200px' },
);

let clipQuerySeq = 0;
/** Ask the Library index for the clips that match the filters, then redraw the list. */
async function refreshClipView() {
  const f = S.filters;
  const seq = ++clipQuerySeq;
  try {
    const [view, facets] = await Promise.all([
      api.clipQuery({ text: f.q, hero: f.hero, map: f.map, gameType: f.gameType, minKills: f.minKills, minRating: f.minRating, sort: f.sort }),
      S.facets ? Promise.resolve(S.facets) : api.clipFacets(),
    ]);
    if (seq !== clipQuerySeq) return; // a newer query is on its way
    S.clipView = view;
    S.facets = facets;
  } catch {
    S.clipView = null; // fall back to filtering here
  }
  if (S.leftTab === 'clips') {
    const focused = document.activeElement?.matches?.('.st-filters input[type=search]');
    renderLeft();
    if (focused) focusSearch();
  }
}

function filteredClips() {
  const f = S.filters;
  if (S.clipView) {
    const byId = new Map(S.library.map((c) => [c.id, c]));
    return S.clipView.ids.map((id) => byId.get(id)).filter(Boolean);
  }
  const q = f.q.trim().toLowerCase();
  return S.library
    .filter((c) => c.reel.kills >= f.minKills && (!q || [c.hero, c.match?.map, ...(c.tags || [])].filter(Boolean).join(' ').toLowerCase().includes(q)))
    .sort((a, b) => (f.sort === 'new' ? b.createdAt - a.createdAt : f.sort === 'kills' ? b.reel.kills - a.reel.kills || b.score - a.score : b.score - a.score));
}

function clipsPanel() {
  const f = S.filters;
  const list = filteredClips();
  const inReel = new Map();
  for (const c of S.project.clips) inReel.set(c.videoFile, (inReel.get(c.videoFile) ?? 0) + 1);
  const ai = S.init.ai.signedIn;
  const target = fmt().idealSeconds[1];
  const setFilter = (k, v) => {
    f[k] = v;
    refreshClipView();
  };
  const facet = (key, all, items) =>
    select({ value: f[key], options: [['', all], ...(items ?? []).map((x) => [x.value, `${x.value} (${x.count})`])], onChange: (v) => setFilter(key, v) });
  const active = ['hero', 'map', 'gameType'].some((k) => f[k]) || f.minKills || f.minRating || f.q;

  const controls = h(
    'div',
    { class: 'st-filters' },
    h('input', { type: 'search', placeholder: 'Search hero, map, tag', title: 'Search by hero, map, mode, tag or who you eliminated', value: f.q, oninput: debounce((e) => setFilter('q', e.target.value), 200) }),
    facet('hero', 'Any hero', S.facets?.heroes),
    facet('map', 'Any map', S.facets?.maps),
    facet('gameType', 'Any mode', S.facets?.gameTypes),
    select({ value: f.minKills, options: [[0, 'Any Finals'], [2, '2+ Finals'], [3, '3+ Finals'], [4, '4+ Finals'], [6, '6+ Finals']], onChange: (v) => setFilter('minKills', Number(v)) }),
    select({ value: f.minRating, options: [[0, 'Any rating'], [3, '3★ and up'], [4, '4★ and up'], [5, '5★ only']], onChange: (v) => setFilter('minRating', Number(v)) }),
    select({ value: f.sort, options: [['score', 'Best'], ['kills', 'Most Finals'], ['rating', 'Top rated'], ['new', 'Newest']], onChange: (v) => setFilter('sort', v) }),
    active
      ? h('button', { class: 'st-link', onclick: () => {
          Object.assign(f, { q: '', hero: '', map: '', gameType: '', minKills: 0, minRating: 0 });
          refreshClipView();
        } }, `Clear filters (${list.length} of ${S.library.length})`)
      : null,
  );
  const actions = h(
    'div',
    { class: 'st-row' },
    h('button', { class: 'st-btn small', disabled: S.busy.fill, title: `Adds your best unused clips${active ? ' from the filtered list' : ''} until the reel is about ${target} s`, onclick: () => guarded('fill', async () => {
      const add = await api.autoFill(S.project, target, active ? list.map((c) => c.id) : undefined);
      if (!add.length) throw new Error('No more clips to add.');
      change((p) => p.clips.push(...add), [renderLeft, renderStrip]);
    }, null) }, S.busy.fill ? 'Adding…' : `Fill ~${target}s with best`),
    h('button', { class: 'st-btn small', disabled: !ai || S.busy.pick, title: ai ? 'Claude/ChatGPT picks and orders clips for a story' : 'Sign in under Settings, Account to use AI', onclick: () => guarded('pick', async () => {
      const add = await api.ai.pickClips(S.project, target, active ? list.map((c) => c.id) : undefined);
      if (!add.length) throw new Error('The AI did not pick any clips.');
      change((p) => (p.clips = add), [renderLeft, renderStrip]);
    }, 'AI picked your clips') }, S.busy.pick ? 'Thinking…' : 'AI pick'),
  );
  const grid = h('div', { class: 'st-cliplist' });
  if (!S.library.length) {
    grid.append(h('p', { class: 'st-empty' }, 'No clips yet. Leave the clipper running while you play, and every clip shows up here, with its Finals.'));
  } else if (!list.length) grid.append(h('p', { class: 'st-empty' }, 'No clips match.'));
  for (const c of list.slice(0, 200)) {
    const n = inReel.get(c.videoFile) ?? 0;
    const firstKill = c.reel.hits[0] ?? 0;
    const v = h('video', { muted: true, preload: 'metadata', playsInline: true, dataset: { src: `${fileUrl(c.videoFile)}#t=${Math.max(0, firstKill - 0.3).toFixed(2)}` } });
    thumbObserver.observe(v);
    const card = h(
      'div',
      {
        class: 'st-clip' + (n ? ' in' : ''),
        onmouseenter: () => {
          if (!v.src) v.src = v.dataset.src;
          v.currentTime = Math.max(0, firstKill - 1.5);
          v.play().catch(() => undefined);
        },
        onmouseleave: () => v.pause(),
      },
      v,
      h(
        'div',
        { class: 'st-clip-meta' },
        h('div', { class: 'st-clip-title' }, h('span', { 'aria-hidden': 'true' }, `${c.reel.kills} Final${c.reel.kills === 1 ? '' : 's'}`), h('span', { class: 'sr-only' }, `${c.reel.kills} final hit${c.reel.kills === 1 ? '' : 's'}`), h('span', { class: 'muted' }, ` · ${c.hero ?? 'Unknown'}`)),
        h('div', { class: 'st-clip-sub' }, `${fmtTime(c.durationMs / 1000)} · score ${c.score}${c.rating ? ' · ' + '★'.repeat(c.rating) : ''}`),
        h('div', { class: 'st-tags' }, (c.reel.tags || []).slice(0, 4).join(' ')),
      ),
      h('button', { class: 'st-add', title: n ? `In the reel ${n === 1 ? 'once' : n + ' times'}. Add it again` : 'Add to the reel', onclick: () => {
        change((p) => p.clips.push({ ...structuredClone(c.reel), uid: Math.random().toString(36).slice(2, 10) }), [renderLeft, renderStrip]);
      } }, '+'),
    );
    grid.append(card);
  }
  return h('div', { class: 'st-panel' }, controls, actions, grid);
}

// ---------- ideas ----------

async function makeReel() {
  if (S.busy['make-reel'] || (S.job && !['done','error','cancelled'].includes(S.job.stage))) return;
  if (!S.ideaRequest?.trim()) return toast(root, 'Describe the reel first.', 'error');
  const prompt = S.ideaRequest;
  const format = fmt().id;
  S.busy['make-reel'] = true;
  const step = (index, detail, extra = {}) => { S.creation = { ...(S.creation || {}), step: index, detail, error: undefined, done: false, ...extra }; renderLeft(); };
  S.creation = { step: 0, notes: [] };
  try {
    step(0, `${S.init?.ai?.provider === 'claude' ? 'Claude' : 'ChatGPT / Codex'} is looking at your clips and planning the edit. This can take a couple of minutes.`);
    const ideas = await api.ideas.ai(format, prompt, 1, loadAssets());
    if (!ideas?.length) throw new Error('No usable plan came back. Your prompt is saved, so you can press Make reel again.');
    S.ideas = ideas;
    const idea = ideas[0];
    step(1, idea.concept || idea.title);
    saveSoon.flush(S.project);
    const project = await api.ideas.apply(idea, prompt);
    S.creation.notes = project.buildNotes || [];
    S.projects.unshift({id: project.id, name: project.name, updatedAt: project.updatedAt, clips: project.clips.length});
    await openProject(project.id);
    S.leftTab = 'ideas';
    if (!S.project.music) {
      step(1, 'The clips are lined up. Add a song under Music (import an MP3 or pick a free one), then press Make reel again or Preview.', { needs: true });
      return;
    }
    step(2, `${S.project.clips?.length ?? 0} clips with ${S.project.music.title || "your song"}. Cutting every Final to the beat…`);
    S.autoReview = !!S.init?.ai?.signedIn;
    await startRender({preview: true});
    await waitFor(() => !S.job || ['done', 'error', 'cancelled'].includes(S.job.stage));
    if (S.job?.stage === 'error') throw new Error(S.job.error || S.job.message);
    if (S.job?.stage === 'cancelled') throw new Error('The preview was cancelled.');
    if (S.init?.ai?.signedIn) {
      step(3, 'Your AI is watching frames from the finished preview.');
      await waitFor(() => !S.autoReview && !S.busy.review, 600_000);
      const r = S.review;
      if (r) S.creation.notes = [...(S.creation.notes || []), `Review: ${r.verdict === 'needs-changes' ? 'needs changes' : 'looks ready'}. ${r.summary || ''}`.trim()];
    }
    S.creation = { ...S.creation, step: MAKE_STEPS.length, done: true, detail: 'Preview ready. Watch it, then ask for changes below the preview or export it.' };
  } catch (error) {
    S.creation = { ...(S.creation || { step: 0 }), error: error.message };
  } finally {
    S.busy['make-reel'] = false;
    renderLeft(); renderTop();
  }
}

/** Resolve once `test()` is true (checked a few times a second), or after `ms`. */
function waitFor(test, ms = 3_600_000) {
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const tick = () => (test() || Date.now() > until ? resolve() : setTimeout(tick, 300));
    tick();
  });
}

const MAKE_STEPS = ['Reading your prompt and picking clips', 'Hitting your length and matching the music', 'Rendering the preview', 'Reviewing the result'];

function loadAssets() {
  if (S.assets) return S.assets;
  try { S.assets = JSON.parse(localStorage.getItem('reel-assets') || '[]'); } catch { S.assets = []; }
  if (!Array.isArray(S.assets)) S.assets = [];
  return S.assets;
}
function saveAssets() {
  try { localStorage.setItem('reel-assets', JSON.stringify(S.assets || [])); } catch { /* private mode */ }
}
async function addAssets(files) {
  try {
    const added = files ? await api.assets.import(files) : await api.assets.pick();
    if (!added?.length) return;
    S.assets = [...loadAssets(), ...added];
    saveAssets();
    renderLeft();
  } catch (error) { toast(root, error.message, 'error'); }
}

/** "30 seconds", "30s", "half a minute" -> 30 (mirrors the main process). */
function promptSeconds(text) {
  const t = String(text || '').toLowerCase();
  if (/\bhalf (?:a )?minute\b/.test(t)) return 30;
  const range = t.match(/(\d{1,3}(?:\.\d+)?)\s*(?:-|–|to)\s*(\d{1,3}(?:\.\d+)?)\s*-?\s*(?:s|secs?|seconds?)\b/);
  const sec = range ? range[2] : t.match(/(\d{1,3}(?:\.\d+)?)\s*-?\s*(?:s|secs?|seconds?)\b/)?.[1];
  if (sec && +sec >= 5 && +sec <= 180) return +sec;
  const min = t.match(/(\d(?:\.\d+)?|a|one)\s*-?\s*(?:min|mins|minutes?)\b/);
  if (min) { const v = (min[1] === 'a' || min[1] === 'one' ? 1 : +min[1]) * 60; if (v <= 180) return v; }
  return undefined;
}

function stepsView(c) {
  return h('div', { class: 'st-creation', role: 'status', 'aria-live': 'polite' },
    h('ol', { class: 'st-steps' }, MAKE_STEPS.map((label, i) => {
      const state = c.error && i === c.step ? 'err' : c.needs && i === c.step ? 'needs' : i < c.step || c.done ? 'done' : i === c.step ? 'now' : 'todo';
      return h('li', { class: `st-step ${state}` }, h('span', { class: 'st-step-dot' }, state === 'done' ? '✓' : state === 'err' ? '!' : String(i + 1)), h('span', {}, label));
    })),
    c.detail ? h('p', { class: 'st-note' }, c.detail) : null,
    c.notes?.length ? h('ul', { class: 'st-step-notes' }, c.notes.map((n) => h('li', {}, n))) : null,
    c.error ? h('p', { class: 'st-error' }, c.error) : null,
  );
}

function assetsBox(working) {
  const list = loadAssets();
  return h('div', { class: 'st-assets' },
    h('div', { class: 'st-row' },
      h('span', { class: 'st-label' }, 'Your own clips & pictures'),
      h('div', { class: 'st-spacer' }),
      h('button', { class: 'st-btn small', disabled: working, onclick: () => addAssets() }, '+ Add files')),
    list.length
      ? h('div', { class: 'st-asset-chips' }, list.map((a) => h('span', { class: 'st-chip', title: a.file },
          `${a.kind === 'image' ? 'Picture' : 'Video'} · ${a.name}${a.durationSec ? ` · ${fmtTime(a.durationSec)}` : ''}`,
          h('button', { class: 'st-chip-x', title: 'Remove', disabled: working, onclick: () => { S.assets = list.filter((x) => x !== a); saveAssets(); renderLeft(); } }, '×'))))
      : h('p', { class: 'st-note' }, 'Optional. Drop videos or pictures here, then say what to do with them, e.g. "start with my clip, put the picture over his face, subtitles: ..."'),
  );
}

function ideasPanel() {
  const f = fmt();
  const ai = S.init.ai.signedIn;
  S.ideaRequest ||= localStorage.getItem('reel-prompt') || '';
  const working = !!S.busy['make-reel'];
  const lengthHint = h('span', { class: 'st-note st-length' });
  const showLength = () => {
    const sec = promptSeconds(S.ideaRequest);
    lengthHint.textContent = sec ? `Length: about ${sec} s (from your prompt)` : 'Length: about 30 s (say e.g. "45 seconds" to change it)';
  };
  showLength();
  const req = h('textarea', { class: 'st-reel-prompt', rows: 12, placeholder: 'Describe the reel. Paste as much as you like: the hero, the vibe, the song, which plays to use, what to do with your own clips and pictures…\n\nExample: 30 second Magik edit, best streaks only, phonk with a hard drop, end on the triple Final.\n\nOr add your own clip from any game or anime: here\'s Gojo vs Toji and a Deadpool icon, put the icon on Gojo\'s face, 20-30 seconds to the song Aizo.', maxlength: 20000, value: S.ideaRequest, disabled: working, oninput: (e) => {
    S.ideaRequest = e.target.value;
    localStorage.setItem('reel-prompt', S.ideaRequest);
    showLength();
  } });
  req.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ai && !working) {
      e.preventDefault(); void makeReel();
    }
  });
  const getAi = () => guarded('ideas-ai', async () => {
    S.ideas = await api.ideas.ai(f.id, S.ideaRequest, 5, loadAssets());
  }, null);
  const busyRender = S.job && !['done','error','cancelled'].includes(S.job.stage);
  const head = [
    h('label', { class: 'st-label' }, 'Describe your reel'),
    // Without AI the prompt cannot run: say so before people type, and point at the local tools.
    !ai ? h('p', { class: 'st-note st-ai-needed' }, 'Making a reel from a description needs a Claude or ChatGPT account (Settings → Account). Without one, add clips from the Clips tab and edit by hand.') : null,
    req,
    h('div', { class: 'st-row st-prompt-meta' }, lengthHint, h('span', { class: 'st-note' }, `${S.library.length} clips · ${S.tracks.length} songs · Ctrl+Enter`)),
    assetsBox(working),
    h('button', { class: 'st-btn primary st-make-reel', disabled: !ai || working || !(S.library.length || loadAssets().some((a) => a.kind === 'video')) || busyRender, onclick: makeReel }, working ? 'Making your reel…' : 'Make reel'),
    S.creation ? stepsView(S.creation) : null,
    h('details', { class: 'st-more-ideas' }, h('summary', {}, 'Not sure what to make? Get ideas'),
      h('div', { class: 'st-row' },
        h('button', { class: 'st-btn small', disabled: working || !ai || S.busy['ideas-ai'], onclick: getAi }, 'Suggest ideas'),
        h('button', { class: 'st-btn small', disabled: working || S.busy['ideas-quick'], onclick: () => guarded('ideas-quick', async () => (S.ideas = await api.ideas.quick(f.id)), null) }, 'Quick ideas'))),
  ];
  const list = h('div', { class: 'st-ideas' });
  if (!S.library.length && !loadAssets().some((a) => a.kind === 'video')) list.append(h('p', { class: 'st-empty' }, 'Record some clips first, or add your own clip from any game or show above.'));
  else if (S.ideas && !S.ideas.length) list.append(h('p', { class: 'st-empty' }, 'No ideas from these clips yet. Clips with Finals work best.'));
  for (const idea of S.ideas ?? []) list.append(ideaCard(idea));
  const panel = h('div', { class: 'st-panel st-create' }, head, list);
  panel.addEventListener('dragover', (e) => { e.preventDefault(); panel.classList.add('st-drop'); });
  panel.addEventListener('dragleave', () => panel.classList.remove('st-drop'));
  panel.addEventListener('drop', (e) => {
    e.preventDefault();
    panel.classList.remove('st-drop');
    const files = [...(e.dataTransfer?.files || [])].map((file) => window.studioBridge?.pathForFile?.(file)).filter(Boolean);
    if (files.length) void addAssets(files);
  });
  return panel;
}

function ideaCard(idea) {
  const styleName = S.init.styles.find((x) => x.id === idea.styleId)?.name ?? idea.styleId;
  const track = idea.music.trackId ? trackOf(idea.music.trackId) : null;
  const heroes = [...new Set(idea.clipIds.map((id) => S.library.find((c) => c.id === id)?.hero).filter(Boolean))];
  const redraw = () => renderLeft();
  return h(
    'div',
    { class: 'st-idea-card' },
    h('div', { class: 'st-row' }, h('div', { class: 'st-track-title' }, idea.title), h('div', { class: 'st-spacer' }), h('span', { class: 'st-tagpill' }, idea.source === 'ai' ? 'AI' : 'Quick')),
    idea.concept ? h('p', { class: 'st-idea-concept' }, idea.concept) : null,
    idea.hook ? h('div', { class: 'st-idea-hook' }, idea.hook) : null,
    idea.endText ? h('div', { class: 'st-clip-sub st-wrap' }, `Ends with: “${idea.endText}”`) : null,
    idea.captions.length ? h('div', { class: 'st-clip-sub st-wrap' }, idea.captions.slice(0, 4).map((c) => `“${c}”`).join(' → ') + (idea.captions.length > 4 ? ' …' : '')) : null,
    h('div', { class: 'st-clip-sub st-wrap' }, `${idea.clipIds.length} clip${idea.clipIds.length === 1 ? '' : 's'}${heroes.length ? ' · ' + heroes.slice(0, 3).join(', ') : ''} · ${styleName}`),
    h(
      'div',
      { class: 'st-idea-row' },
      h('span', { class: 'st-label' }, 'Music'),
      h('span', { class: 'st-wrap' }, track ? `${track.title}${track.analysis ? ` · ${Math.round(track.analysis.bpm)} BPM` : ''}` : [idea.music.mood, idea.music.bpm ? `${idea.music.bpm[0]}–${idea.music.bpm[1]} BPM` : null].filter(Boolean).join(' · ') || 'Any'),
      h('button', { class: 'st-link', onclick: () => openFreeSearch(root, { kind: 'audio', query: idea.music.search, onPick: (t) => {
        upsertTrack(t);
        idea.music.trackId = t.id;
        toast(root, `Added "${t.title}" to your music`);
        redraw();
      } }) }, track ? 'Change' : 'Find music'),
    ),
    idea.hook
      ? h(
          'div',
          { class: 'st-idea-row' },
          h('span', { class: 'st-label' }, 'Picture'),
          idea.image ? h('img', { class: 'st-idea-thumb', src: fileUrl(idea.image.file), alt: '' }) : h('span', { class: 'st-wrap muted' }, idea.imageIdea || 'Blurred frame of the first clip'),
          h('button', { class: 'st-link', onclick: () => openFreeSearch(root, { kind: 'image', query: idea.imageSearch || idea.imageIdea, onPick: (img) => {
            idea.image = img;
            redraw();
          } }) }, idea.image ? 'Change' : 'Find picture'),
        )
      : null,
    idea.why ? h('p', { class: 'st-note' }, idea.why) : null,
    h('button', { class: 'st-btn small primary', disabled: S.busy['apply-' + idea.id], onclick: () => guarded('apply-' + idea.id, async () => {
      if (saveSoon.pending()) saveSoon.flush();
      let proj = await api.ideas.apply(idea);
      if (idea.image && proj.intro) {
        proj.intro.image = idea.image.file;
        proj.intro.imageCredit = idea.image.credit || undefined;
        proj = await api.projects.save(proj);
      }
      S.projects.unshift({ id: proj.id, name: proj.name, updatedAt: proj.updatedAt, clips: proj.clips.length });
      await openProject(proj.id);
      S.leftTab = 'clips';
      S.rightTab = 'text';
      renderAll();
    }, `Made "${idea.title}". Check the captions, then press Preview.`) }, S.busy['apply-' + idea.id] ? 'Making it…' : 'Make this reel'),
  );
}

/** Credit lines the licences of the song and hook picture ask for. */
function creditsFor(p) {
  const parts = [];
  const t = p.music ? trackOf(p.music.trackId) : null;
  if (t?.credit) parts.push(`Music: ${t.credit}`);
  if (p.intro?.imageCredit) parts.push(`Picture: ${p.intro.imageCredit}`);
  return parts.join('\n');
}

/** Credit lines that aren't in the post caption yet. */
function missingCredits(p) {
  return creditsFor(p).split('\n').filter((line) => line && !(p.caption ?? '').includes(line)).join('\n');
}

function focusSearch() {
  const s = E.left.querySelector('input[type=search]');
  if (s) {
    s.focus();
    s.setSelectionRange(s.value.length, s.value.length);
  }
}

const LICENSES = [
  ['unknown', 'Licence: not sure'],
  ['platform-only', 'TikTok/IG sound only'],
  ['royalty-free', 'Royalty-free'],
  ['own', 'My own / licensed'],
];

function musicPanel() {
  const p = S.project;
  const f = fmt();
  const cur = currentTrack();
  const blocks = [];
  blocks.push(
    h(
      'div',
      { class: 'st-row' },
      h('button', { class: 'st-btn small', disabled: S.busy.import, onclick: () => guarded('import', async () => {
        const added = await api.music.import();
        for (const t of added) upsertTrack(t);
        refreshSuggestions();
        if (added.length && !p.music) useTrack(added[0]);
      }, null) }, S.busy.import ? 'Adding…' : 'Add music'),
      h('button', { class: 'st-btn small', title: 'Search Creative Commons songs you can use in videos', onclick: () => openFreeSearch(root, { kind: 'audio', query: 'phonk', onPick: (t) => {
        upsertTrack(t);
        refreshSuggestions();
        if (!S.project.music) useTrack(t);
        toast(root, `Added "${t.title}"${t.credit ? '. Its credit goes in your post caption' : ''}`);
        renderLeft();
      } }) }, 'Find free music'),
      h('button', { class: 'st-btn small ghost', onclick: () => api.openFolder('music') }, 'Open folder'),
    ),
    h('p', { class: 'st-note' }, f.music.note),
  );
  if (cur || p.music) {
    blocks.push(
      h(
        'div',
        { class: 'st-current' },
        h('div', { class: 'st-label' }, 'In this reel'),
        h('div', { class: 'st-track-title' }, p.music.title),
        cur?.analysis ? h('div', { class: 'st-clip-sub' }, `${Math.round(cur.analysis.bpm)} BPM · ${fmtTime(cur.analysis.durationSec)} · starts at ${fmtTime(S.timeline?.musicStart ?? 0, true)}${p.music.start === 'auto' ? ' (auto)' : ''}`) : h('div', { class: 'st-clip-sub' }, cur?.analysisError ? `Couldn't read it: ${cur.analysisError}` : 'Finding the beat…'),
        h('button', { class: 'st-btn small ghost', onclick: () => change((pr) => (pr.music = null), [renderLeft, renderCenter]) }, 'Remove music'),
      ),
    );
  }
  // Suggestions
  const sug = S.suggest;
  const sugBox = h('div', { class: 'st-section' }, h('h3', {}, `Suggested for ${f.label}`));
  if (!sug) sugBox.append(h('p', { class: 'st-note' }, 'Loading…'));
  else {
    const top = sug.ranked.slice(0, 4);
    if (!top.length) sugBox.append(h('p', { class: 'st-note' }, 'Add some songs and I\'ll rank them for this format and style.'));
    for (const s of top) {
      const t = trackOf(s.trackId);
      if (!t) continue;
      sugBox.append(
        h(
          'div',
          { class: 'st-sug' + (p.music?.trackId === t.id ? ' on' : '') },
          h('div', { class: 'st-track-title' }, t.title, t.artist ? h('span', { class: 'muted' }, ` · ${t.artist}`) : null),
          s.reasons.length ? h('div', { class: 'st-good' }, s.reasons.join(' · ')) : null,
          s.warnings.length ? h('div', { class: 'st-warn' }, s.warnings.join(' ')) : null,
          p.music?.trackId === t.id ? h('span', { class: 'st-badge' }, 'In use') : h('button', { class: 'st-btn small', onclick: () => useTrack(t) }, 'Use'),
        ),
      );
    }
    sugBox.append(h('h3', {}, 'Find more'));
    for (const src of sug.sources) {
      sugBox.append(h('div', { class: 'st-source' }, h('a', { href: '#', onclick: (e) => (e.preventDefault(), api.openExternal(src.url)) }, src.name), h('span', { class: 'muted' }, ` ${src.why}`)));
    }
  }
  const ai = S.init.ai.signedIn;
  sugBox.append(
    h('button', { class: 'st-btn small', disabled: !ai || S.busy.ideas, title: ai ? '' : 'Sign in under Settings, Account to use AI', onclick: () => guarded('ideas', async () => (S.aiIdeas = await api.music.aiIdeas(p)), null) }, S.busy.ideas ? 'Asking…' : 'Ask AI for song ideas'),
  );
  if (S.aiIdeas?.length) {
    for (const idea of S.aiIdeas) {
      sugBox.append(
        h(
          'div',
          { class: 'st-idea' },
          h('div', { class: 'st-track-title' }, idea.title, idea.artist ? h('span', { class: 'muted' }, ` · ${idea.artist}`) : null),
          h('div', { class: 'st-clip-sub' }, [idea.genre, idea.where].filter(Boolean).join(' · ')),
          idea.why ? h('div', { class: 'st-note' }, idea.why) : null,
          h('a', { href: '#', onclick: (e) => (e.preventDefault(), api.openExternal(`https://www.youtube.com/results?search_query=${encodeURIComponent(idea.search)}`)) }, 'Search'),
        ),
      );
    }
  }
  blocks.push(sugBox);

  // Library
  const libBox = h('div', { class: 'st-section' }, h('h3', {}, 'Your music'));
  if (!S.tracks.length) libBox.append(h('p', { class: 'st-note' }, 'Add MP3, WAV, M4A or FLAC files, or drop them into the music folder.'));
  for (const t of S.tracks) {
    const a = t.analysis;
    libBox.append(
      h(
        'div',
        { class: 'st-track' + (p.music?.trackId === t.id ? ' on' : '') },
        h('button', { class: 'st-play', title: playingTrack === t.id ? 'Stop' : 'Play', onclick: () => togglePlay(t) }, playingTrack === t.id ? '■' : '▶'),
        h(
          'div',
          { class: 'st-track-main' },
          h('div', { class: 'st-track-title' }, t.title, t.artist ? h('span', { class: 'muted' }, ` · ${t.artist}`) : null),
          t.credit ? h('div', { class: 'st-clip-sub st-wrap', title: 'Put this in your post caption' }, `Credit: ${t.credit}`) : null,
          h('div', { class: 'st-clip-sub' }, a ? `${Math.round(a.bpm)} BPM · ${fmtTime(a.durationSec)} · energy ${x100(a.energy)}${a.drops.length ? ` · drop ${fmtTime(a.drops[0])}` : ''}` : t.analysisError ? `Couldn't read: ${t.analysisError}` : 'Finding the beat…'),
          select({ value: t.license, options: LICENSES, onChange: async (v) => {
            upsertTrack(await api.music.update(t.id, { license: v }));
            refreshSuggestions();
          } }),
        ),
        h(
          'div',
          { class: 'st-track-actions' },
          p.music?.trackId === t.id ? h('span', { class: 'st-badge' }, 'In use') : h('button', { class: 'st-btn small', disabled: !a, onclick: () => useTrack(t) }, 'Use'),
          h('button', { class: 'st-x', title: 'Remove from library', onclick: async () => {
            if (!await window.sixConfirm({ title: `Remove "${t.title}"?`, message: 'It leaves your music library and the file in the music folder is deleted too.', confirmLabel: 'Remove song', danger: true })) return;
            await api.music.remove(t.id, true);
            S.tracks = S.tracks.filter((x) => x.id !== t.id);
            if (S.project.music?.trackId === t.id) change((pr) => (pr.music = null));
            refreshSuggestions();
            renderLeft();
          } }, '×'),
        ),
      ),
    );
  }
  blocks.push(libBox);
  return h('div', { class: 'st-panel' }, blocks);
}

function useTrack(t) {
  const sug = S.suggest?.ranked.find((s) => s.trackId === t.id);
  change((p) => (p.music = { trackId: t.id, file: t.file, title: t.title, start: 'auto' }), [renderLeft, renderCenter, renderRight]);
  if (sug?.warnings?.length) toast(root, sug.warnings[0], 'warn', 7000);
}

function togglePlay(t) {
  if (playingTrack === t.id) {
    audio.pause();
    playingTrack = null;
  } else {
    audio.src = fileUrl(t.file);
    const drop = t.analysis?.drops?.[0];
    audio.currentTime = drop ? Math.max(0, drop - 6) : 0;
    audio.play().catch((e) => toast(root, `Can't play it: ${e.message}`, 'error'));
    playingTrack = t.id;
  }
  renderLeft();
}

const refreshSuggestions = debounce(async () => {
  if (!S.project) return;
  try {
    S.suggest = await api.music.suggest(S.project);
  } catch {
    S.suggest = { ranked: [], sources: [], note: '' };
  }
  if (S.leftTab === 'music') renderLeft();
}, 300);

// ---------- centre: preview ----------

function renderCenter() {
  if (!E.center || !S.project) return;
  const f = fmt();
  const tl = S.timeline;
  const ar = f.width / f.height;
  const stage = h('div', { class: 'st-stage', style: { aspectRatio: `${f.width} / ${f.height}` } });
  if (S.preview) {
    const v = h('video', { class: 'st-preview', src: fileUrl(S.preview.file), controls: true, autoplay: S.preview.autoplay, playsInline: true });
    v.muted = false;
    v.volume = 1;
    S.preview.autoplay = false;
    v.addEventListener('timeupdate', () => drawTL(v.currentTime));
    stage.append(v);
    if (S.preview.key !== planKey()) stage.append(E.scrub);
  } else {
    stage.append(
      h(
        'div',
        { class: 'st-stage-empty' },
        !S.project.clips.length
          ? [h('h3', {}, 'Start a reel'), h('p', {}, 'Add clips from the left. Pick music under Music. The studio lines up every Final with the beat for you.')]
          : [h('h3', {}, 'Ready to preview'), h('p', {}, 'Renders a quick, low-res version so you can watch the edit. Scrub the timeline below to see each moment now.'), h('button', { class: 'st-btn primary', disabled: !S.init.ffmpeg.ok, onclick: () => startRender({ preview: true }) }, 'Render preview')],
      ),
      E.scrub,
    );
  }
  if (S.safeZones && vertical()) {
    const s = f.safe;
    stage.append(
      h('div', { class: 'st-safe top', style: { height: pct(s.top) } }),
      h('div', { class: 'st-safe bottom', style: { height: pct(s.bottom) } }),
      h('div', { class: 'st-safe right', style: { width: pct(s.right), top: pct(s.top), bottom: pct(s.bottom) } }),
    );
  }
  const job = S.job;
  if (job && !['done', 'error', 'cancelled'].includes(job.stage)) {
    stage.append(
      h(
        'div',
        { class: 'st-progress' },
        h('div', { class: 'st-progress-msg' }, job.message || 'Working…'),
        h('div', { class: 'st-bar' }, h('div', { style: { width: pct(job.pct || 0) } })),
        h('button', { class: 'st-btn small ghost', disabled: !job.jobId, onclick: () => api.cancel(job.jobId) }, 'Cancel'),
      ),
    );
  }

  const killsTotal = tl?.kills.length ?? 0;
  const onBeat = tl ? tl.clips.reduce((n, c) => n + c.onBeat.filter(Boolean).length, 0) : 0;
  const stale = S.preview && S.preview.key !== planKey();
  const info = h(
    'div',
    { class: 'st-info' },
    tl ? h('span', {}, `${fmtTime(tl.duration, true)} · ${S.project.clips.length} clip${S.project.clips.length === 1 ? '' : 's'} · ${killsTotal} Final${killsTotal === 1 ? '' : 's'}${S.project.music && S.project.style.beatSync ? ` · ${onBeat}/${killsTotal} on the beat` : ''}`) : null,
    tl && tl.duration > f.idealSeconds[1] && tl.duration <= f.maxSeconds ? h('span', { class: 'st-warn' }, ` · ${f.label} edits do best under ${f.idealSeconds[1]} s`) : null,
    stale ? h('span', { class: 'st-warn' }, ' · changed since this preview') : null,
    rulesText(S.project.clipRules) ? h('span', { title: 'From your prompt. Every clip in this reel has to follow it, including clips added later. Say "any hero" in Request changes to lift it.' }, ` · Rules: ${rulesText(S.project.clipRules)}`) : null,
    vertical() ? toggle({ label: 'Safe zones', checked: S.safeZones, onChange: (v) => ((S.safeZones = v), renderCenter()), hint: 'Shows where TikTok/Instagram/YouTube put their buttons and captions' }) : null,
  );
  const warn = tl?.warnings?.length ? h('ul', { class: 'st-warnings' }, tl.warnings.map((w) => h('li', {}, w))) : null;
  const done = job?.stage === 'done' && !job.preview && job.files?.length && job.projectId === S.project.id ? exportDone(job) : null;
  const err = job?.stage === 'error' ? h('div', { class: 'st-error' }, h('b', {}, 'Render failed. '), job.error || '') : null;
  const wrap = h('div', { class: 'st-stage-wrap' }, stage);
  wrap.style.setProperty('--ar', String(ar));
  clear(E.center, wrap, info, warn, err, done, reviewPanel(), revisionPanel(), uploadsBox());
}

function exportDone(job) {
  const startAt = S.timeline?.musicStart ?? 0;
  return h(
    'div',
    { class: 'st-done' },
    h('b', {}, 'Exported. '),
    job.files.map((f) => {
      const { format, noMusic } = formatOfFile(f);
      const platform = PLATFORM_OF_FORMAT[format];
      const st = S.publish.find((x) => x.platform === platform);
      return h(
        'div',
        { class: 'st-row st-done-row' },
        h('a', { href: '#', onclick: (e) => (e.preventDefault(), api.show(f)) }, f.split(/[\\/]/).pop()),
        h('div', { class: 'st-spacer' }),
        st
          ? st.connected
            ? h('button', { class: 'st-btn small', disabled: S.uploads.some((u) => u.file === f && u.platform === platform && !['done', 'error'].includes(u.stage)), onclick: () => startUpload(S.project, f, platform) }, platform === 'tiktok' && st.tiktokMode !== 'direct' ? 'Send to TikTok drafts' : `Upload to ${st.label}`)
            : h('button', { class: 'st-btn small ghost', title: `Opens ${st.label}'s upload page, shows the file and copies your caption`, onclick: () => postByHand(f, st) }, `Post on ${st.label}`)
          : null,
        noMusic ? h('span', { class: 'st-note' }, 'no music') : null,
      );
    }),
    job.files.some((f) => f.includes('_nomusic')) && S.project.music ? h('p', { class: 'st-note' }, `For the no-music copy: add "${S.project.music.title}" in the app and set the sound to start at ${fmtTime(startAt, true)}.`) : null,
    h('div', { class: 'st-row' }, h('span', { class: 'st-note st-wrap' }, `In ${S.init.paths.reels}`), h('div', { class: 'st-spacer' }), h('button', { class: 'st-btn small ghost', onclick: () => api.openFolder('reels') }, 'Open folder')),
  );
}

function uploadsBox() {
  if (!S.uploads.length) return null;
  return h(
    'div',
    { class: 'st-uploads' },
    S.uploads.slice(-6).map((u) =>
      h(
        'div',
        { class: 'st-upload ' + u.stage },
        h('div', { class: 'st-row' }, h('b', {}, platformLabel(u.platform)), h('span', { class: 'st-clip-sub' }, u.file.split(/[\\/]/).pop()), h('div', { class: 'st-spacer' }), u.url ? h('a', { href: '#', onclick: (e) => (e.preventDefault(), api.openExternal(u.url)) }, 'Open') : null),
        u.stage === 'error' ? h('div', { class: 'st-warn' }, u.error || u.message) : h('div', { class: 'st-clip-sub' }, u.message),
        ['uploading', 'processing'].includes(u.stage) ? h('div', { class: 'st-bar' }, h('div', { style: { width: pct(u.pct || 0) } })) : null,
      ),
    ),
  );
}

async function startUpload(project, file, platform) {
  const st = S.publish.find((x) => x.platform === platform);
  const t = project.music ? trackOf(project.music.trackId) : null;
  if (platform !== 'tiktok' && t && !['own', 'royalty-free'].includes(t.license) && !file.includes('_nomusic')) {
    if (!await window.sixConfirm({ title: 'Upload anyway?', message: `"${t.title}" isn't marked as royalty-free or yours, so ${st?.label ?? platform} may mute or block the upload.`, confirmLabel: 'Upload anyway' })) return;
  }
  try {
    const { uploadId } = await api.publish.upload(uploadRequest(project, file, platform, missingCredits(project)));
    S.uploads.push({ uploadId, platform, file, stage: 'uploading', pct: 0, message: 'Starting upload' });
  } catch (err) {
    toast(root, err.message, 'error', 8000);
  }
  renderCenter();
}

async function autoUploadAfterExport(job, files) {
  const proj = job.snapshot;
  for (const platform of job.autoUpload) {
    const mine = files.filter((f) => PLATFORM_OF_FORMAT[formatOfFile(f).format] === platform);
    if (!mine.length) {
      toast(root, `Nothing to upload to ${platformLabel(platform)}: export its format too.`, 'warn', 7000);
      continue;
    }
    const st = S.publish.find((x) => x.platform === platform);
    // TikTok drafts: the no-music copy, so you can add the official sound in the app.
    const pick = platform === 'tiktok' && st?.tiktokMode !== 'direct' ? mine.find((f) => f.includes('_nomusic')) ?? mine[0] : mine.find((f) => !f.includes('_nomusic')) ?? mine[0];
    await startUpload(proj, pick, platform);
  }
}

function onUploadProgress(p) {
  const u = S.uploads.find((x) => x.uploadId === p.uploadId);
  if (!u) return;
  Object.assign(u, p);
  if (p.stage === 'done') toast(root, p.message);
  if (p.stage === 'error') toast(root, `${platformLabel(p.platform)}: ${p.error}`, 'error', 9000);
  renderCenter();
}

function postByHand(file, st) {
  api.show(file);
  const caption = [S.project.caption?.trim(), missingCredits(S.project)].filter(Boolean).join('\n\n');
  if (caption) navigator.clipboard?.writeText(caption).catch(() => undefined);
  api.openExternal(st.uploadPageUrl);
  toast(root, `Opened ${st.label}. Drag the highlighted file in${caption ? ' and paste your caption (it\'s copied)' : ''}.`, 'info', 8000);
}

// ---------- right: inspector ----------

function renderRight() {
  if (!E.right || !S.project) return;
  const tabs = [
    ['clip', 'Clip'],
    ['style', 'Style'],
    ['text', 'Text'],
    ['audio', 'Audio'],
  ];
  const body = S.rightTab === 'clip' ? clipInspector() : S.rightTab === 'style' ? stylePanel() : S.rightTab === 'text' ? textPanel() : audioPanel();
  clear(E.right, h('div', { class: 'st-tabs' }, tabs.map(([id, label]) => h('button', { class: S.rightTab === id ? 'on' : '', onclick: () => ((S.rightTab = id), renderRight()) }, label))), h('div', { class: 'st-panel' }, body));
}

function selectClip(uid) {
  S.sel = uid;
  S.rightTab = 'clip';
  renderRight();
  renderStrip();
  drawTL();
}

function clipInspector() {
  const c = clipByUid(S.sel);
  if (!c) return h('p', { class: 'st-empty' }, 'Click a clip in the strip below to trim it, move its Final markers, set the crop and switch its mic on or off.');
  const idx = S.project.clips.indexOf(c);
  const f = fmt();
  const v = h('video', { src: fileUrl(c.videoFile), controls: true, preload: 'auto', playsInline: true });
  const wrap = h('div', { class: 'st-src' }, v);
  const crop = h('div', { class: 'st-crop' });
  wrap.append(crop);
  const bar = h('div', { class: 'st-scrub' });
  const timeLbl = h('span', { class: 'st-val' }, '0:00.0');

  const placeCrop = () => {
    const vw = v.videoWidth || c.width || 16;
    const vh = v.videoHeight || c.height || 9;
    const box = wrap.getBoundingClientRect();
    const scale = Math.min(box.width / vw, box.height / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const ox = (box.width - dw) / 2;
    const oy = (box.height - dh) / 2;
    const ar = f.width / f.height;
    const z = c.cropZoom || 1;
    const clean = f.height >= f.width && c.preserveKillFeed !== false;
    const top = clean ? .11 : 0;
    const availableH = clean ? .79 : 1;
    const cw = Math.min(1, (vh * availableH * ar) / vw) / z;
    const ch = Math.min(availableH, vw / ar / vh) / z;
    Object.assign(crop.style, {
      left: `${ox + (1 - cw) * c.cropX * dw}px`,
      top: `${oy + (top + (availableH - ch) * c.cropY) * dh}px`,
      width: `${cw * dw}px`,
      height: `${ch * dh}px`,
      display: cw >= 0.999 && ch >= 0.999 ? 'none' : 'block',
    });
    crop._geom = { ox, oy, dw, dh, cw, ch, availableH };
  };
  v.addEventListener('loadedmetadata', () => {
    placeCrop();
    v.currentTime = Math.max(0, (c.hits[0] ?? c.in) - 1.5);
  });
  new ResizeObserver(placeCrop).observe(wrap);
  crop.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    crop.setPointerCapture(e.pointerId);
    recordUndo(); // keep the crop as it was before the drag
    const g = crop._geom;
    const startX = e.clientX;
    const startY = e.clientY;
    const cx0 = c.cropX;
    const cy0 = c.cropY;
    const move = (ev) => {
      const dx = (ev.clientX - startX) / (g.dw * (1 - g.cw) || 1);
      const dy = (ev.clientY - startY) / (g.dh * (g.availableH - g.ch) || 1);
      c.cropX = Math.min(1, Math.max(0, cx0 + dx));
      c.cropY = Math.min(1, Math.max(0, cy0 + dy));
      placeCrop();
    };
    const up = () => {
      crop.removeEventListener('pointermove', move);
      // The drag already changed the clip; save it without a second undo step.
      saveSoon(S.project);
      planSoon();
    };
    crop.addEventListener('pointermove', move);
    crop.addEventListener('pointerup', up, { once: true });
  });

  const drawBar = () => {
    clear(bar);
    const d = c.durationSec || 1;
    bar.append(h('div', { class: 'st-scrub-off', style: { left: 0, width: pct(c.in / d) } }), h('div', { class: 'st-scrub-off', style: { left: pct(c.out / d), right: 0 } }));
    c.hits.forEach((t, i) => bar.append(h('div', { class: 'st-scrub-kill', style: { left: pct(t / d) }, title: `Final ${i + 1} at ${fmtTime(t, true)}` })));
    bar.append(h('div', { class: 'st-scrub-head', style: { left: pct((v.currentTime || 0) / d) } }));
  };
  v.addEventListener('timeupdate', () => {
    timeLbl.textContent = fmtTime(v.currentTime, true);
    const head = bar.querySelector('.st-scrub-head');
    if (head) head.style.left = pct(v.currentTime / (c.durationSec || 1));
  });
  bar.addEventListener('click', (e) => {
    const r = bar.getBoundingClientRect();
    v.currentTime = ((e.clientX - r.left) / r.width) * c.durationSec;
  });
  drawBar();

  const killList = h('div', { class: 'st-kills' });
  const drawKills = () => {
    clear(killList);
    if (!c.hits.length) killList.append(h('p', { class: 'st-note' }, 'No Final marked. Play to the moment and press Mark Final, so the studio can land it on a beat.'));
    c.hits.forEach((t, i) => {
      const nudge = (d) => change((p) => {
        const cl = p.clips.find((x) => x.uid === c.uid);
        cl.hits[i] = Math.max(0, Math.min(cl.durationSec, cl.hits[i] + d));
        cl.hits.sort((a, b) => a - b);
      }, [drawKills, drawBar]);
      killList.append(
        h(
          'div',
          { class: 'st-kill' },
          h('button', { class: 'st-link', onclick: () => ((v.currentTime = Math.max(0, t - 1)), v.play()) }, `Final ${i + 1} · ${fmtTime(t, true)}`),
          h('button', { title: '0.1 s earlier', onclick: () => nudge(-0.1) }, '−0.1'),
          h('button', { title: '0.1 s later', onclick: () => nudge(0.1) }, '+0.1'),
          h('button', { class: 'st-x', title: 'Remove marker', onclick: () => change((p) => p.clips.find((x) => x.uid === c.uid).hits.splice(i, 1), [drawKills, drawBar]) }, '×'),
        ),
      );
    });
  };
  drawKills();

  const setNum = (key, val) => change((p) => {
    const cl = p.clips.find((x) => x.uid === c.uid);
    cl[key] = val;
  });
  return h(
    'div',
    { class: 'st-inspector' },
    h('div', { class: 'st-clip-title' }, `Clip ${idx + 1}: ${c.kills} kill${c.kills === 1 ? '' : 's'} · ${c.hero ?? 'Unknown'}`, c.map ? h('span', { class: 'muted' }, ` · ${c.map}`) : null),
    wrap,
    toggle({ label: 'Follow character', checked: c.followCharacter !== false, onChange: value => change(p => p.clips[idx].followCharacter = value, [renderCenter,renderRight]) }),
    toggle({ label: 'Keep kill feed visible', checked: c.preserveKillFeed !== false, onChange: value => change(p => p.clips[idx].preserveKillFeed = value, [renderCenter,renderRight]) }),
    bar,
    h(
      'div',
      { class: 'st-row' },
      timeLbl,
      h('button', { class: 'st-btn small', onclick: () => change((p) => {
        const cl = p.clips.find((x) => x.uid === c.uid);
        cl.hits.push(v.currentTime);
        cl.hits.sort((a, b) => a - b);
      }, [drawKills, drawBar]) }, 'Mark Final'),
      h('button', { class: 'st-btn small ghost', title: 'Nothing before this point is used', onclick: () => (setNum('in', Math.min(v.currentTime, c.out - 0.5)), drawBar()) }, 'Start here'),
      h('button', { class: 'st-btn small ghost', title: 'Nothing after this point is used', onclick: () => (setNum('out', Math.max(v.currentTime, c.in + 0.5)), drawBar()) }, 'End here'),
    ),
    killList,
    vertical() || c.cropZoom > 1 ? h('p', { class: 'st-note' }, 'Follow character asks your selected AI to locate the player in sampled frames. Occluded moments hold the last position. Moving this crop box overrides automatic framing.') : null,
    slider({ label: 'Punch in', min: 1, max: 2, step: 0.05, value: c.cropZoom, format: (z) => `${z.toFixed(2)}×`, onInput: (z) => {
      setNum('cropZoom', z); // through change(), so Undo gets the zoom from before
      placeCrop();
    }, hint: 'Zooms into the middle of the crop, like the reference edits' }),
    c.hasMic
      ? toggle({ label: 'Use my mic in this clip', checked: c.useMic, onChange: (on) => setNum('useMic', on), hint: 'Your mic is on its own track, so it can be left out per clip' })
      : h('p', { class: 'st-note' }, 'This clip has no mic track.'),
    toggle({ label: 'Mute game sound', checked: !!c.muteGame, onChange: (on) => setNum('muteGame', on) }),
    toggle({ label: 'Land this clip on the drop', checked: S.project.heroUid === c.uid || (!S.project.heroUid && isTopScore(c)), onChange: (on) => change((p) => (p.heroUid = on ? c.uid : undefined)), hint: 'Its first Final hits the song\'s drop. By default that is your highest-scoring clip.' }),
    editControls(c),
    h(
      'div',
      { class: 'st-row' },
      h('button', { class: 'st-btn small ghost', disabled: idx === 0, onclick: () => moveClip(idx, -1) }, '← Earlier'),
      h('button', { class: 'st-btn small ghost', disabled: idx === S.project.clips.length - 1, onclick: () => moveClip(idx, 1) }, 'Later →'),
      h('button', { class: 'st-btn small danger', onclick: () => removeClip(c.uid) }, 'Remove'),
    ),
  );
}

/** Premiere-style "Effect Controls" for one clip: what Claude set, and what you can change by hand. */
function editControls(c) {
  const set = (fn, parts = [renderRight]) => change((p) => fn(p.clips.find((x) => x.uid === c.uid)), parts);
  const opt = (v, d) => (v === undefined ? d : v);
  return h(
    'div',
    { class: 'st-effects' },
    h('h3', {}, 'Edit'),
    slider({ label: 'Music under this clip', min: 0, max: 1, step: 0.02, value: opt(c.musicLevel, 1), format: pct, onInput: (v) => set((x) => (v >= 0.999 ? delete x.musicLevel : (x.musicLevel = v)), []), hint: 'Keep the song as a quiet bed under a hook (16% is a good start). It comes back to full when the next clip starts.' }),
    slider({ label: 'Clip volume', min: 0, max: 2.5, step: 0.05, value: opt(c.gain, 1), format: pct, onInput: (v) => set((x) => (Math.abs(v - 1) < 1e-3 ? delete x.gain : (x.gain = v)), []) }),
    toggle({ label: 'Level the sound up (TikTok loudness)', checked: !!c.normalize, onChange: (on) => set((x) => (on ? (x.normalize = true) : delete x.normalize)), hint: 'For a quiet anime hook or voice line' }),
    select({ label: 'Hold the last frame', value: String(opt(c.holdBeats, 0)), options: [['0', 'Off'], ['0.5', '½ beat'], ['1', '1 beat'], ['2', '2 beats']], onChange: (v) => set((x) => (Number(v) ? (x.holdBeats = Number(v)) : delete x.holdBeats)), hint: 'Freeze on the last frame so a line finishes before the next cut, then cut on the beat' }),
    slider({ label: 'Fade in', min: 0, max: 1.5, step: 0.05, value: opt(c.fadeIn, 0), format: (v) => (v ? `${v.toFixed(2)} s` : 'off'), onInput: (v) => set((x) => (v ? (x.fadeIn = v) : delete x.fadeIn), []) }),
    slider({ label: 'Fade out', min: 0, max: 1.5, step: 0.05, value: opt(c.fadeOut, 0), format: (v) => (v ? `${v.toFixed(2)} s` : 'off'), onInput: (v) => set((x) => (v ? (x.fadeOut = v) : delete x.fadeOut), []) }),
    toggle({ label: 'Cut out the wait between Finals', checked: c.jumpCut !== false, onChange: (on) => set((x) => (on ? delete x.jumpCut : (x.jumpCut = false))), hint: 'A slow double becomes two quick cuts instead of speeding through the walk between them' }),
    c.external ? toggle({ label: 'Play in sync with the song', checked: !!c.songSync, onChange: (on) => set((x) => (on ? (x.songSync = true) : delete x.songSync)), hint: "Second t of this clip plays when the song is at second t. For the song's own video (an anime edit), cut in mid-song: the gameplay before it is fitted to meet it." }) : null,
    c.streak ? h('p', { class: 'st-hint' }, `Part of a ${c.streak.kills}-Final streak the clipper split over clips; its clips play back to back.`) : null,
    c.bots ? h('p', { class: 'st-hint' }, 'From a game against bots.') : null,
    toggle({ label: 'Keep my trim exactly', checked: !!c.manualTrim, onChange: (on) => set((x) => (on ? (x.manualTrim = true) : delete x.manualTrim)), hint: 'On after you drag an edge on the timeline. Off lets the style pick the lead-in and tail.' }),
  );
}

function isTopScore(c) {
  return S.project.clips.every((x) => x.score <= c.score) && S.project.clips.findIndex((x) => x.score === c.score) === S.project.clips.indexOf(c);
}

function moveClip(i, d) {
  change((p) => {
    const j = i + d;
    if (j < 0 || j >= p.clips.length) return;
    const [c] = p.clips.splice(i, 1);
    p.clips.splice(j, 0, c);
    p.order = 'manual';
  }, [renderRight, renderStrip]);
}

function removeClip(uid) {
  change((p) => (p.clips = p.clips.filter((c) => c.uid !== uid)), [renderLeft, renderStrip]);
  if (S.sel === uid) {
    S.sel = null;
    renderRight();
  }
}

function stylePanel() {
  const p = S.project;
  const st = p.style;
  const set = (fn) => change((pr) => fn(pr.style), [renderCenter]);
  // Toggles and selects can show or hide other controls, so they redraw the panel. Sliders don't (it would drop the drag).
  const setR = (fn) => change((pr) => fn(pr.style), [renderCenter, renderRight]);
  const ai = S.init.ai.signedIn;
  const req = h('input', { placeholder: 'e.g. more shake, slower intro, no flashes', maxlength: 300 });
  const aiBox = h(
    'div',
    { class: 'st-ai' },
    h('div', { class: 'st-label' }, 'Change it in plain English'),
    h(
      'div',
      { class: 'st-row' },
      req,
      h('button', { class: 'st-btn small', disabled: !ai || S.busy.tweak, title: ai ? '' : 'Sign in under Settings, Account to use AI', onclick: () => {
        const text = req.value.trim();
        if (!text) return;
        guarded('tweak', async () => {
          const r = await api.ai.tweakStyle(p, text);
          S.styleUndo = JSON.parse(JSON.stringify(p.style));
          change((pr) => (pr.style = r.style));
          toast(root, r.summary);
        }, null);
      } }, S.busy.tweak ? 'Working…' : 'Apply'),
    ),
    S.styleUndo ? h('button', { class: 'st-link', onclick: () => (change((pr) => (pr.style = S.styleUndo)), (S.styleUndo = null), renderRight()) }, 'Undo AI change') : null,
  );
  req.addEventListener('keydown', (e) => e.key === 'Enter' && aiBox.querySelector('button').click());

  return [
    select({
      label: 'Edit style',
      value: st.id,
      options: S.init.styles.map((s) => [s.id, s.name]),
      onChange: (id) => {
        const base = S.init.styles.find((s) => s.id === id);
        change((pr) => {
          pr.style = JSON.parse(JSON.stringify(base));
          pr.mix = { ...base.mix };
        }, [renderRight, renderCenter, refreshSuggestions]);
      },
    }),
    h('p', { class: 'st-note' }, st.description),
    aiBox,
    h('h3', {}, 'Timing'),
    toggle({ label: 'Cut to the beat', checked: st.beatSync, onChange: (v) => setR((s) => (s.beatSync = v)), hint: 'Finals and cuts land on beats, and the best Final on the drop' }),
    select({ label: 'Clip order', value: p.order, options: [['manual', 'My order'], ['build-up', 'Build up (best last)']], onChange: (v) => change((pr) => (pr.order = v), [renderStrip]) }),
    slider({ label: 'Run-up before the first Final', min: 0.5, max: 6, step: 0.1, value: st.leadIn[1], format: (v) => `up to ${v.toFixed(1)} s`, onInput: (v) => set((s) => (s.leadIn = [Math.min(s.leadIn[0], v), v])) }),
    slider({ label: 'Speed-ups between Finals', min: 1, max: 3, step: 0.05, value: st.speedRange[1], format: (v) => `up to ${v.toFixed(2)}×`, onInput: (v) => set((s) => {
      s.speedRange = [s.speedRange[0], v];
      s.cruiseSpeed = Math.min(s.cruiseSpeed, v);
    }) }),
    h('h3', {}, 'Slow-mo'),
    toggle({ label: 'Slow-mo on Finals', checked: st.slowmo.on, onChange: (v) => setR((s) => (s.slowmo.on = v)) }),
    select({ label: 'Which Finals', value: st.slowmo.scope, options: [['all', 'Every Final'], ['hero', 'Only the big moment']], onChange: (v) => setR((s) => (s.slowmo.scope = v)) }),
    slider({ label: 'Slow-mo speed', min: 0.2, max: 0.8, step: 0.05, value: st.slowmo.speed, format: (v) => `${Math.round(v * 100)}%`, onInput: (v) => set((s) => (s.slowmo.speed = v)) }),
    select({ label: 'Smoothing', value: st.slowmo.smooth, options: [['none', 'None (fastest)'], ['blend', 'Blend frames'], ['motion', 'Motion (smoothest, slow export)']], onChange: (v) => setR((s) => (s.slowmo.smooth = v)), hint: 'Record at 120 fps for the smoothest slow-mo' }),
    toggle({ label: 'Afterimage trails', checked: st.echo.on, onChange: (v) => setR((s) => (s.echo.on = v)), hint: 'The "Sandevistan" look' }),
    st.echo.on ? slider({ label: 'Trail strength', min: 0.1, max: 0.95, step: 0.05, value: st.echo.strength, format: x100, onInput: (v) => set((s) => (s.echo.strength = v)) }) : null,
    h('h3', {}, 'Finals'),
    toggle({ label: 'Zoom punch', checked: st.zoom.on, onChange: (v) => setR((s) => (s.zoom.on = v)) }),
    st.zoom.on ? slider({ label: 'Punch', min: 1.02, max: 1.4, step: 0.01, value: st.zoom.amount, format: (v) => `${Math.round((v - 1) * 100)}%`, onInput: (v) => set((s) => (s.zoom.amount = v)) }) : null,
    st.zoom.on ? select({ label: 'Pulse on the beat', value: st.zoom.onBeats, options: [['none', 'Off'], ['downbeats', 'Every bar'], ['all', 'Every beat']], onChange: (v) => setR((s) => (s.zoom.onBeats = v)) }) : null,
    toggle({ label: 'Shake', checked: st.shake.on, onChange: (v) => setR((s) => (s.shake.on = v)) }),
    st.shake.on ? slider({ label: 'Shake amount', min: 0.002, max: 0.03, step: 0.001, value: st.shake.amount, format: (v) => `${Math.round(v * 1000)}`, onInput: (v) => set((s) => (s.shake.amount = v)) }) : null,
    toggle({ label: 'Flash on Finals', checked: st.flash.on && st.flash.onKills, onChange: (v) => setR((s) => {
      s.flash.onKills = v;
      if (v) s.flash.on = true;
    }) }),
    toggle({ label: 'Flash on the drop', checked: st.flash.on && st.flash.onDrop, onChange: (v) => setR((s) => {
      s.flash.onDrop = v;
      if (v) s.flash.on = true;
    }) }),
    st.flash.on ? slider({ label: 'Flash strength', min: 0.1, max: 1, step: 0.05, value: st.flash.strength, format: x100, onInput: (v) => set((s) => (s.flash.strength = v)) }) : null,
    toggle({ label: 'Colour split on Finals', checked: st.rgbSplit.on, onChange: (v) => setR((s) => (s.rgbSplit.on = v)) }),
    toggle({ label: 'Motion blur on speed-ups', checked: st.motionBlur.on, onChange: (v) => setR((s) => (s.motionBlur.on = v)) }),
    h('h3', {}, 'Look'),
    toggle({ label: 'Border around the kill feed', checked: !!S.project.feedBorder, onChange: (v) => change((pr) => (pr.feedBorder = v)), hint: 'A thin dark frame around the kill-feed box. Off shows the game\'s feed corner as it is.' }),
    select({ label: 'Between clips', value: st.transition, options: [['cut', 'Hard cut'], ['flash', 'White flash'], ['dip', 'Dip to black'], ['whip', 'Whip (zoom + shake)']], onChange: (v) => setR((s) => (s.transition = v)) }),
    slider({ label: 'Contrast', min: 0.8, max: 1.4, step: 0.01, value: st.grade.contrast, format: (v) => v.toFixed(2), onInput: (v) => set((s) => (s.grade.contrast = v)) }),
    slider({ label: 'Saturation', min: 0.5, max: 1.6, step: 0.01, value: st.grade.saturation, format: (v) => v.toFixed(2), onInput: (v) => set((s) => (s.grade.saturation = v)) }),
    slider({ label: 'Vignette', min: 0, max: 1, step: 0.05, value: st.grade.vignette, format: x100, onInput: (v) => set((s) => (s.grade.vignette = v)) }),
    slider({ label: 'Fade out at the end', min: 0, max: 3, step: 0.1, value: st.fadeOut, format: (v) => `${v.toFixed(1)} s`, onInput: (v) => set((s) => (s.fadeOut = v)) }),
  ];
}

function textPanel() {
  const p = S.project;
  const st = p.style;
  const ai = S.init.ai.signedIn;
  const area = h('textarea', {
    rows: 7,
    placeholder: 'One line per caption, e.g.\nThey said Deadpool was a support\nThey were wrong',
    value: p.captions.map((c) => c.text).join('\n'),
    oninput: (e) => change((pr) => (pr.captions = e.target.value.split('\n').map((text) => ({ text })).filter((c, i, arr) => c.text.trim() || i < arr.length - 1))),
  });
  const idea = h('input', { placeholder: 'Idea for the AI (optional)', maxlength: 300 });
  const post = h('textarea', { rows: 3, placeholder: 'Post caption and hashtags', value: p.caption ?? '', oninput: (e) => change((pr) => (pr.caption = e.target.value)) });
  const intro = p.intro;
  return [
    h('h3', {}, 'Hook card'),
    toggle({ label: 'Open with a hook card', checked: !!intro, onChange: (on) => change((pr) => (pr.intro = on ? { text: '', seconds: 4, layout: 'band' } : null), [renderRight]), hint: 'A picture with big text before the gameplay, like the reference edits. The cut into gameplay lands on the drop.' }),
    intro
      ? [
          h(
            'label',
            { class: 'st-field' },
            h('span', { class: 'st-label' }, 'Hook lines'),
            h('textarea', {
              rows: 3,
              value: intro.text,
              maxlength: 330,
              placeholder: "One line, or a short back-and-forth, one per line:\nWho's stronger?\nHim?\nOr you?",
              oninput: (e) => change((pr) => (pr.intro.text = e.target.value)),
            }),
            h('span', { class: 'st-note' }, 'Up to 4 lines. Each one shows in turn, so give each about 1.5 s.'),
          ),
          select({
            label: 'Layout',
            value: intro.layout ?? 'band',
            options: [['band', 'Picture across the middle, text under it'], ['full', 'Picture fills the screen']],
            onChange: (v) => change((pr) => (pr.intro.layout = v)),
          }),
          h(
            'div',
            { class: 'st-row' },
            h('button', { class: 'st-btn small', onclick: async () => {
              const img = await api.pickImage();
              if (img) change((pr) => ((pr.intro.image = img), delete pr.intro.imageCredit), [renderRight]);
            } }, intro.image ? 'Change image' : 'Pick image'),
            h('button', { class: 'st-btn small', title: 'Search free Creative Commons pictures', onclick: () => openFreeSearch(root, { kind: 'image', query: intro.text, onPick: (img) => change((pr) => {
              pr.intro.image = img.file;
              pr.intro.imageCredit = img.credit || undefined;
            }, [renderRight]) }) }, 'Find a picture'),
            intro.image ? h('span', { class: 'st-note' }, intro.image.split(/[\\/]/).pop()) : h('span', { class: 'st-note' }, 'No picture: uses a frame of your first clip'),
            intro.image ? h('button', { class: 'st-x', onclick: () => change((pr) => (delete pr.intro.image, delete pr.intro.imageCredit), [renderRight]) }, '×') : null,
          ),
          slider({ label: 'Length', min: 1, max: 12, step: 0.5, value: intro.seconds, format: (v) => `about ${v} s`, onInput: (v) => change((pr) => (pr.intro.seconds = v)), hint: 'Snaps to the beat, ideally ending on the drop' }),
        ]
      : null,
    h('h3', {}, 'Captions'),
    area,
    h(
      'div',
      { class: 'st-row' },
      idea,
      h('button', { class: 'st-btn small', disabled: !ai || S.busy.caps, title: ai ? '' : 'Sign in under Settings, Account to use AI', onclick: () => guarded('caps', async () => {
        const lines = await api.ai.captions(p, idea.value, Math.max(4, Math.min(12, Math.round((S.timeline?.duration ?? 20) / 3))));
        change((pr) => (pr.captions = lines.map((text) => ({ text }))), [renderRight]);
      }, null) }, S.busy.caps ? 'Writing…' : 'Write with AI'),
    ),
    select({ label: 'Position', value: st.captions.position, options: [['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']], onChange: (v) => change((pr) => (pr.style.captions.position = v)) }),
    slider({ label: 'Size', min: 0.035, max: 0.11, step: 0.005, value: st.captions.size, format: (v) => `${Math.round(v * 1000)}`, onInput: (v) => change((pr) => (pr.style.captions.size = v)) }),
    slider({ label: 'Beats per line', min: 1, max: 16, step: 1, value: st.captions.beatsPerLine, format: (v) => `${v}`, onInput: (v) => change((pr) => (pr.style.captions.beatsPerLine = v)) }),
    toggle({ label: 'ALL CAPS', checked: st.captions.uppercase, onChange: (v) => change((pr) => (pr.style.captions.uppercase = v)) }),
    h('h3', {}, 'End text'),
    toggle({ label: 'Text over the last seconds', checked: !!p.outro, onChange: (on) => change((pr) => (pr.outro = on ? { text: 'Follow for part 2', seconds: 3 } : null), [renderRight]), hint: 'e.g. "Follow for part 2" or "Rate it 1-10". Shown big at the top while the reel fades out.' }),
    p.outro
      ? [
          h('label', { class: 'st-field' }, h('span', { class: 'st-label' }, 'Text'), h('input', { value: p.outro.text, maxlength: 100, oninput: (e) => change((pr) => (pr.outro.text = e.target.value)) })),
          slider({ label: 'Length', min: 1, max: 8, step: 0.5, value: p.outro.seconds, format: (v) => `${v} s`, onInput: (v) => change((pr) => (pr.outro.seconds = v)) }),
        ]
      : null,
    h('h3', {}, 'Post caption'),
    post,
    creditsFor(p)
      ? h(
          'div',
          { class: 'st-credit' },
          h('div', { class: 'st-note' }, 'Your song or picture needs a credit in the post:'),
          creditsFor(p).split('\n').map((line) => h('div', { class: 'st-clip-sub st-wrap' }, line)),
          creditsFor(p).split('\n').every((line) => (p.caption ?? '').includes(line)) ? h('span', { class: 'st-good' }, 'In the caption') : h('button', { class: 'st-btn small', onclick: () => change((pr) => (pr.caption = [pr.caption?.trim(), creditsFor(pr)].filter(Boolean).join('\n\n')), [renderRight]) }, 'Add to caption'),
        )
      : null,
    h(
      'div',
      { class: 'st-row' },
      h('button', { class: 'st-btn small', disabled: !ai || S.busy.post, onclick: () => guarded('post', async () => {
        const c = await api.ai.postCaption(p);
        change((pr) => (pr.caption = c), [renderRight]);
      }, null) }, S.busy.post ? 'Writing…' : 'Write with AI'),
      h('button', { class: 'st-btn small ghost', onclick: () => navigator.clipboard.writeText(post.value).then(() => toast(root, 'Copied')) }, 'Copy'),
    ),
  ];
}

function audioPanel() {
  const p = S.project;
  const m = p.mix;
  const set = (fn) => change((pr) => fn(pr.mix));
  const t = currentTrack();
  const micClips = p.clips.filter((c) => c.hasMic);
  return [
    h('h3', {}, 'Mix'),
    slider({ label: 'Game', min: 0, max: 1.5, step: 0.05, value: m.game, format: x100, onInput: (v) => set((x) => (x.game = v)) }),
    slider({ label: 'Mic', min: 0, max: 2, step: 0.05, value: m.mic, format: x100, onInput: (v) => set((x) => (x.mic = v)) }),
    slider({ label: 'Music', min: 0, max: 1.5, step: 0.05, value: m.music, format: x100, onInput: (v) => set((x) => (x.music = v)) }),
    toggle({ label: 'Lower the music while I talk', checked: m.duck, onChange: (v) => set((x) => (x.duck = v)) }),
    slider({ label: 'Impact sound on Finals', min: 0, max: 1, step: 0.05, value: p.style.impactSound, format: x100, onInput: (v) => change((pr) => (pr.style.impactSound = v)) }),
    slider({ label: 'Game volume in slow-mo', min: 0, max: 1, step: 0.05, value: p.style.slowmo.gameVolume, format: x100, onInput: (v) => change((pr) => (pr.style.slowmo.gameVolume = v)) }),
    h('h3', {}, 'Song start'),
    p.music && t?.analysis
      ? [
          toggle({ label: 'Pick automatically (best Final on the drop)', checked: p.music.start === 'auto', onChange: (on) => change((pr) => (pr.music.start = on ? 'auto' : S.timeline?.musicStart ?? 0), [renderRight]) }),
          p.music.start !== 'auto'
            ? slider({ label: 'Starts at', min: 0, max: Math.max(1, t.analysis.durationSec - 5), step: 0.05, value: p.music.start, format: (v) => fmtTime(v, true), onInput: (v) => change((pr) => (pr.music.start = v)) })
            : h('p', { class: 'st-note' }, `Starts at ${fmtTime(S.timeline?.musicStart ?? 0, true)}.`),
        ]
      : h('p', { class: 'st-note' }, 'Pick a song under Music on the left.'),
    h('h3', {}, 'Ending'),
    select({ label: 'How the reel ends', value: p.ending?.mode ?? 'cut', options: [['cut', 'Cut on the beat after the last Final'], ['play-out', 'Let the last clip play out and fade']], onChange: (v) => change((pr) => (pr.ending = { mode: v, fade: pr.ending?.fade ?? (v === 'play-out' ? 1.8 : 0.3) }), [renderRight]) }),
    p.ending ? slider({ label: 'Fade at the end', min: 0, max: 4, step: 0.1, value: p.ending.fade, format: (v) => `${v.toFixed(1)} s`, onInput: (v) => change((pr) => (pr.ending.fade = v)) }) : null,
    h('h3', {}, 'Audio jumps'),
    h('p', { class: 'st-note' }, 'The song drops out for a moment and slams back in. Put the playhead where you want one and press Audio jump (J) on the timeline.'),
    (p.musicCuts ?? []).map((cut, i) => h('div', { class: 'st-kill' },
      h('span', {}, `At ${fmtTime(cut.at, true)}`),
      select({ value: String(cut.length), options: [...new Set([cut.length, ...[0.5, 1, 2].map((k) => Math.round(k * 60000 / (currentTrack()?.analysis?.bpm || 120)) / 1000)])].map((v) => [String(v), `${v.toFixed(2)} s`]), onChange: (v) => change((pr) => (pr.musicCuts[i].length = Number(v)), [renderRight]) }),
      h('button', { class: 'st-x', title: 'Remove', onclick: () => change((pr) => pr.musicCuts.splice(i, 1), [renderRight]) }, '×'),
    )),
    h('h3', {}, 'Mic per clip'),
    micClips.length
      ? micClips.map((c) => toggle({ label: `Clip ${p.clips.indexOf(c) + 1} · ${c.hero ?? ''} ${c.kills} Finals`, checked: c.useMic, onChange: (on) => change((pr) => (pr.clips.find((x) => x.uid === c.uid).useMic = on), [renderStrip]) }))
      : h('p', { class: 'st-note' }, 'None of these clips has a mic track. Turn on "Record my mic" in Settings to get one.'),
  ];
}

// ---------- bottom: strip ----------

function renderStrip() {
  if (!E.strip || !S.project) return;
  const tl = S.timeline;
  const chips = S.project.clips.map((c, i) => {
    const tc = tl?.clips.find((x) => x.uid === c.uid);
    const chip = h(
      'div',
      {
        class: 'st-chip' + (S.sel === c.uid ? ' on' : ''),
        draggable: true,
        style: { borderColor: `hsl(${clipHue(i)} 55% 45%)` },
        onclick: () => selectClip(c.uid),
        ondragstart: (e) => e.dataTransfer.setData('text/plain', String(i)),
        ondragover: (e) => e.preventDefault(),
        ondrop: (e) => {
          e.preventDefault();
          const from = Number(e.dataTransfer.getData('text/plain'));
          if (Number.isFinite(from) && from !== i) {
            change((p) => {
              const [m] = p.clips.splice(from, 1);
              p.clips.splice(i, 0, m);
              p.order = 'manual';
            }, [renderStrip, renderRight]);
          }
        },
      },
      h('span', { class: 'st-chip-n' }, i + 1),
      h('span', {}, `${c.hero ?? 'Clip'} · ${c.kills}k`),
      tc ? h('span', { class: 'muted' }, ` ${(tc.out[1] - tc.out[0]).toFixed(1)}s`) : null,
      c.hasMic
        ? h('button', { class: 'st-mic' + (c.useMic ? ' on' : ''), title: c.useMic ? 'Mic on in this clip (click to turn off)' : 'Mic off in this clip (click to turn on)', onclick: (e) => {
            e.stopPropagation();
            change((p) => (p.clips[i].useMic = !p.clips[i].useMic), [renderStrip, renderRight]);
          } }, c.useMic ? 'mic on' : 'mic off')
        : null,
      h('button', { class: 'st-x', title: 'Remove', onclick: (e) => (e.stopPropagation(), removeClip(c.uid)) }, '×'),
    );
    return chip;
  });
  clear(E.strip, chips.length ? chips : h('span', { class: 'st-note' }, 'Your reel\'s clips appear here. Drag to reorder.'));
}

function drawTL(playhead) {
  if (!E.tl || !S.project) return;
  E.tl.update({ timeline: S.timeline, project: S.project, track: currentTrack(), sel: S.sel });
  if (Number.isFinite(playhead)) E.tl.setPlayhead(playhead);
}

/**
 * The program monitor: a fresh preview jumps to the playhead; without one (or after edits) the clip's own
 * frame at that moment shows, framed roughly like the export, so you can see what's there without rendering.
 */
function seekProgram(t, at) {
  const v = E.center?.querySelector('video.st-preview');
  const fresh = S.preview && S.preview.key === planKey();
  if (v && fresh) {
    v.currentTime = t;
    E.scrub.classList.add('hidden');
    return;
  }
  const c = at && clipByUid(at.uid);
  if (!c) {
    E.scrub.classList.add('hidden');
    return;
  }
  const url = fileUrl(c.videoFile);
  if (E.scrub.dataset.src !== url) {
    E.scrub.dataset.src = url;
    E.scrub.src = url;
  }
  const go = () => (E.scrub.currentTime = Math.max(0, at.src));
  E.scrub.readyState >= 1 ? go() : E.scrub.addEventListener('loadedmetadata', go, { once: true });
  E.scrub.style.objectFit = c.external ? 'contain' : 'cover';
  E.scrub.style.objectPosition = `${Math.round((c.cropX ?? 0.5) * 100)}% 50%`;
  E.scrub.classList.remove('hidden');
}

/** Dragging a clip's edge on the timeline: the edit then uses the clip from exactly there. */
function trimClip(uid, edge, src) {
  change((p) => {
    const c = p.clips.find((x) => x.uid === uid);
    if (!c) return;
    if (edge === 'in') c.in = Math.round(Math.max(0, Math.min(src, c.out - 0.3)) * 1000) / 1000;
    else c.out = Math.round(Math.min(c.durationSec, Math.max(src, c.in + 0.3)) * 1000) / 1000;
    c.manualTrim = true;
  }, [renderRight, renderStrip]);
}

/** Razor: one clip becomes two at `src` (clip seconds). Final markers, pictures and lines go with their half. */
function splitClip(uid, src) {
  const c = clipByUid(uid);
  if (!c || src <= c.in + 0.1 || src >= c.out - 0.1) {
    toast(root, 'Too close to the clip\'s edge to split there.', 'info', 2000);
    return;
  }
  const newUid = (crypto.randomUUID?.() ?? String(Math.random()).slice(2)).replace(/-/g, '').slice(0, 12);
  change((p) => {
    const i = p.clips.findIndex((x) => x.uid === uid);
    const a = p.clips[i];
    const b = structuredClone(a);
    b.uid = newUid;
    a.out = src;
    b.in = src;
    a.hits = a.hits.filter((t) => t < src);
    b.hits = b.hits.filter((t) => t >= src);
    a.kills = a.hits.length;
    b.kills = b.hits.length;
    a.manualTrim = b.manualTrim = true;
    // The first half keeps the fade in, the second the hold and fade out.
    delete a.holdBeats;
    delete a.fadeOut;
    delete b.fadeIn;
    p.clips.splice(i + 1, 0, b);
    p.order = 'manual';
    p.overlays = [...(p.overlays ?? []), ...(p.overlays ?? []).filter((o) => o.clipUid === uid && o.to > src).map((o) => ({ ...structuredClone(o), clipUid: newUid }))];
    p.subtitles = [...(p.subtitles ?? []), ...(p.subtitles ?? []).filter((t) => t.clipUid === uid && t.to > src).map((t) => ({ ...t, clipUid: newUid }))];
  }, [renderRight, renderStrip]);
  toast(root, 'Split the clip in two.', 'info', 1500);
}

// ---------- rendering ----------

/** "Saved to <folder>" with buttons to pick another folder on this PC, open it, or go back to the default. */
function exportFolderRow() {
  const label = h('span', { class: 'st-wrap' }, S.init.paths.reels);
  const isDefault = () => /[\\/]exports[\\/]reels$/i.test(S.init.paths.reels) && S.init.paths.reels.startsWith(S.init.paths.root);
  const reset = h('button', { class: 'st-btn small ghost', hidden: isDefault(), onclick: async () => update(await api.exportDir.reset()) }, 'Use default');
  const update = (dir) => {
    S.init.paths.reels = dir;
    label.textContent = dir;
    reset.hidden = isDefault();
  };
  return h(
    'div',
    { class: 'st-export-folder' },
    h('div', { class: 'st-note' }, 'Saved to ', label),
    h(
      'div',
      { class: 'st-row' },
      h('button', { class: 'st-btn small', onclick: async () => update(await api.exportDir.choose()) }, 'Change folder'),
      h('button', { class: 'st-btn small ghost', onclick: () => api.openFolder('reels') }, 'Open folder'),
      reset,
    ),
  );
}

async function startRender(req) {
  if (S.job && !['done', 'error', 'cancelled'].includes(S.job.stage)) return;
  saveSoon.flush(S.project);
  const request = { preview: !!req.preview, formats: req.formats ?? [S.project.format], noMusicCopy: !!req.noMusicCopy, gpu: !!req.gpu };
  const snapshot = structuredClone(S.project);
  const job = { jobId: undefined, autoUpload: req.autoUpload ?? [], snapshot, projectId: snapshot.id, projectName: snapshot.name, stage: 'clips', pct: 0, message: 'Starting…', preview: request.preview, key: planKey() };
  S.job = job;
  renderTop();
  renderCenter();
  try {
    // Uploads use the reel as it was rendered, even if it is edited while the export runs.
    const { jobId } = await api.render(snapshot, request);
    job.jobId = jobId;
  } catch (err) {
    job.stage = 'error';
    job.message = err.message;
    job.error = err.message;
    toast(root, err.message, 'error', 7000);
  }
  renderTop();
  renderCenter();
}

function onProgress(p) {
  if (!S.job || p.jobId !== S.job.jobId) return;
  Object.assign(S.job, p);
  if (p.stage === 'done') {
    // The job belongs to the reel it was started from, which may not be the one open now.
    // The main process has already recorded the export on that reel's history.
    const here = S.job.projectId === S.project.id;
    if (!S.job.preview && S.job.autoUpload?.length && p.files?.length) autoUploadAfterExport(S.job, p.files);
    if (S.job.preview) {
      if (here && p.files?.[0]) {
        S.preview = { file: p.files[0], key: S.job.key, autoplay: true };
        if (S.autoReview) { S.autoReview = false; void runReelReview(); }
      }
    } else if (here) {
      const proj = S.project;
      api.projects
        .get(proj.id)
        .then((saved) => saved && (proj.lastExports = saved.lastExports))
        .catch(() => undefined);
      toast(root, 'Export finished');
    } else {
      toast(root, `Export of "${S.job.projectName}" finished`);
    }
    renderTop();
  }
  if (p.stage === 'error' || p.stage === 'cancelled') {
    if (S.creation) { S.creation = {step: p.stage === 'cancelled' ? 'Preview cancelled' : 'Preview failed', error: p.error || p.message}; renderLeft(); }
    renderTop();
  }
  renderCenter();
}

async function runReelReview() {
  if (S.busy.review || !S.preview || S.preview.key !== planKey()) return;
  const preview = {...S.preview}, project = structuredClone(S.project);
  S.busy.review = true; S.reviewError = null; renderCenter();
  try {
    const result = await api.ai.reviewReel(project, preview.file, S.ideaRequest || 'Clean gameplay, centered player, readable kill feed, musical cuts.');
    if (S.project.id === project.id && S.preview?.file === preview.file && planKey() === preview.key) S.review = {...result, key:preview.key};
  } catch(error) { S.reviewError = error.message; }
  finally { S.busy.review = false; renderCenter(); }
}

function reviewPanel() {
  const fresh = S.review && S.review.key === planKey();
  const review = fresh ? S.review : null;
  return h('section', {class:'st-review'},
    h('div',{class:'st-row'},h('strong',{},'Review the rendered edit'),
      h('button',{class:'st-btn small',disabled:!S.init.ai.signedIn || S.busy.review || !S.preview || S.preview.key !== planKey(),onclick:runReelReview},S.busy.review?'Reviewing rendered frames…':'Run AI review')),
    h('p',{class:'st-note'},'Checks exported frames and audio level. Sampled-frame review cannot verify every movement or how the music sounds.'),
    review ? h('p',{class:review.verdict==='needs-changes'?'st-warn':'st-note'},`${review.provider} · ${review.frames} frames · ${review.verdict==='needs-changes'?'Needs changes':'Ready for your playback review'}`) : null,
    review ? h('p',{},review.summary) : null,
    review?.issues?.length ? h('ul',{},review.issues.map(issue=>h('li',{},issue))) : null,
    review?.limits?.length ? h('details',{},h('summary',{},'Review limits'),h('ul',{},review.limits.map(limit=>h('li',{},limit)))) : null,
    S.reviewError ? h('p',{class:'st-error',role:'status'},S.reviewError) : null);
}

function revisionPanel() {
  const text = h('textarea', {class:'st-revision-prompt', rows:3, maxlength:20000, placeholder:'What should change? e.g. make it closer to 30 seconds with more clips, end every clip right after the Final, put my picture over his face…',value:S.revisionRequest || '',oninput:e=>S.revisionRequest=e.target.value});
  return h('div',{class:'st-revision'}, h('label',{class:'st-label'},'Request changes'),text,
    h('button',{class:'st-btn primary',disabled:!S.init.ai.signedIn || S.busy.revise || (S.job && !['done','error','cancelled'].includes(S.job.stage)),onclick:async()=>{
      if (!S.revisionRequest?.trim() || S.busy.revise) return;
      S.busy.revise=true; S.revisionStatus='Applying your changes…'; renderCenter();
      const id=S.project.id, originalKey=planKey();
      try {
        const result=await api.ai.reviseReel(structuredClone(S.project),S.revisionRequest,loadAssets());
        if (S.project.id!==id || planKey()!==originalKey) throw new Error('The reel changed while the AI was working. Your edits were kept; request the revision again.');
        change(project=>Object.assign(project,result.project));
        S.revisionStatus=result.summary+' Rendering a new preview…';
        await startRender({preview:true});
      } catch(error) { S.revisionStatus=error.message; }
      finally { S.busy.revise=false; renderCenter(); }
    }},S.busy.revise?'Applying changes…':'Apply changes & preview'),
    S.revisionStatus?h('p',{class:'st-note',role:'status'},S.revisionStatus):null);
}

function openExport() {
  const p = S.project;
  const t = currentTrack();
  const chosen = new Set([p.format]);
  const gpuOk = S.init.ffmpeg.gpuEncoders.length > 0;
  let noMusic = !!p.music && fmt().music.inAppLibrary;
  let gpu = false;
  const autoUpload = new Set();
  const connected = S.publish.filter((x) => x.connected);
  const close = () => modal.remove();
  const rows = S.init.formats.map((f) => {
    const warn = p.music && t && !['own', 'royalty-free'].includes(t.license) && f.platform === 'YouTube';
    return h(
      'label',
      { class: 'st-toggle' },
      h('input', { type: 'checkbox', checked: chosen.has(f.id), onchange: (e) => (e.target.checked ? chosen.add(f.id) : chosen.delete(f.id)) }),
      h('span', {}, `${f.label} `, h('span', { class: 'muted' }, `${f.width}×${f.height} · ${f.id === p.format ? p.fps : f.fps} fps`), warn ? h('span', { class: 'st-warn' }, ' · song may get claimed') : null),
    );
  });
  const modal = h(
    'div',
    { class: 'st-modal', onclick: (e) => e.target === modal && close() },
    h(
      'div',
      { class: 'st-dialog' },
      h('h2', {}, 'Export'),
      exportFolderRow(),
      rows,
      h('hr'),
      p.music ? toggle({ label: 'Also save a copy without music', checked: noMusic, onChange: (v) => (noMusic = v), hint: 'Add the same song in TikTok or Instagram for full reach and no mute' }) : null,
      fmt().fpsOptions.length > 1
        ? select({ label: `Frame rate for ${fmt().label}`, value: p.fps, options: fmt().fpsOptions.map((x) => [x, `${x} fps`]), onChange: (v) => change((pr) => (pr.fps = Number(v))) })
        : null,
      h('hr'),
      connected.length
        ? [
            h('div', { class: 'st-label' }, 'Upload when it\'s done'),
            connected.map((st) => toggle({ label: st.platform === 'tiktok' && st.tiktokMode !== 'direct' ? `Send to TikTok drafts (${st.account ?? 'TikTok'})` : `Upload to ${st.label} (${st.account ?? st.label})`, checked: false, onChange: (v) => (v ? autoUpload.add(st.platform) : autoUpload.delete(st.platform)), hint: 'Uses the matching export: TikTok for TikTok, Reels for Instagram, Shorts or YouTube for YouTube' })),
          ]
        : h('p', { class: 'st-note' }, h('a', { href: '#', onclick: (e) => (e.preventDefault(), close(), openAccounts(root, S, () => (renderTop(), renderCenter()))) }, 'Upload accounts'), ' (optional, for later)'),
      toggle({ label: gpuOk ? `Faster export on the graphics card (${S.init.ffmpeg.gpuEncoders[0].replace('h264_', '').toUpperCase()})` : 'Faster export on the graphics card (not available)', checked: gpu, disabled: !gpuOk, onChange: (v) => (gpu = v) }),
      h(
        'div',
        { class: 'st-row end' },
        h('button', { class: 'st-btn ghost', onclick: close }, 'Cancel'),
        h('button', { class: 'st-btn primary', onclick: () => {
          if (!chosen.size) return;
          close();
          startRender({ preview: false, formats: [...chosen], noMusicCopy: noMusic, gpu, autoUpload: [...autoUpload] });
        } }, 'Export'),
      ),
    ),
  );
  root.append(modal);
}

function onKey(e) {
  if (!root?.isConnected || root.closest('.hidden')) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable) return;
  if (document.querySelector('.st-modal')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
    return;
  }
  if (mod && !e.altKey && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redo();
    return;
  }
  if (e.code === 'Space') {
    const v = E.center?.querySelector('video.st-preview');
    if (v) {
      e.preventDefault();
      v.paused ? v.play() : v.pause();
    }
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel) removeClip(S.sel);
}

/** "only Deadpool clips, no Magik clips, 3+ Finals" for the reel's rule line. */
function rulesText(r) {
  if (!r) return '';
  const parts = [];
  if (r.heroes?.length) parts.push(`only ${r.heroes.join(' / ')}`);
  if (r.notHeroes?.length) parts.push(`no ${r.notHeroes.join(' / ')}`);
  if (r.minKills) parts.push(`${r.minKills}+ Finals`);
  if (r.needTags?.includes('team-wipe')) parts.push('confirmed team wipes (not available yet)');
  return parts.join(', ');
}
