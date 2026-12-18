// Impact Overview panel inside the clip player. Self-contained: it watches the player dialog open,
// reads the clip renderer.js is playing (`playingClip`), and talks to the main process only through
// window.impactBridge ("impact:" channels). Separate from the clip score on purpose.
(() => {
  const bridge = window.impactBridge;
  const dialog = document.getElementById('clipPlayer');
  if (!bridge || !dialog) return;
  const video = document.getElementById('clipVideo');

  const BAND = {
    strong: 'Strong', helpful: 'Helpful', mixed: 'Mixed', costly: 'Costly', 'not-enough-evidence': 'Not enough evidence',
  };

  // replaceChildren would turn a null child into the text "null"; skip empty parts.
  const put = (...kids) => panel.replaceChildren(...kids.filter((k) => k !== undefined && k !== null && k !== false));
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      // CSSOM, not a style attribute: the page CSP (style-src 'self') blocks inline style attributes.
      else if (k === 'style') Object.assign(n.style, v);
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    n.append(...kids.filter((k) => k !== undefined && k !== null && k !== false));
    return n;
  };
  const errText = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const seek = (t) => { if (typeof t !== 'number') return; video.scrollIntoView({ block: 'nearest' }); video.currentTime = Math.max(0, t - 1); void video.play().catch(() => {}); };
  const timeButton = (t) => typeof t === 'number'
    ? el('button', { type: 'button', class: 'impact-time', 'aria-label': `Review event at ${t.toFixed(1)} seconds`, onclick: () => seek(t), text: `${t.toFixed(1)}s` })
    : null;

  const panel = el('section', { class: 'impact', 'aria-labelledby': 'impactHeading' });
  dialog.append(panel);

  let clip, cached;
  let generation = 0;

  function header() {
    return el('div', { class: 'impact-head' },
      el('h3', { id: 'impactHeading', text: 'Impact' }),
      el('span', { class: 'impact-sub', text: 'Local analysis · Separate from clip score' }));
  }

  function actions() {
    const check = el('input', { type: 'checkbox' });
    const local = el('button', { type: 'button', class: 'impact-primary', onclick: () => analyse(check.checked), text: cached ? 'Re-analyse' : 'Analyse impact' });
    const commentary = cached && cached.report.band !== 'not-enough-evidence' && typeof aiReady === 'function' && aiReady()
      ? el('button', { type: 'button', onclick: aiOverview, text: 'AI commentary' }) : null;
    return el('div', { class: 'impact-actions' }, local, commentary,
      el('label', { class: 'impact-note' }, check, ' Read names locally for this pass only. Requires your player name and screen text enabled in Settings.'));
  }

  function renderEmpty(message) {
    put(header(),
      el('p', { class: 'impact-note', role: 'status', text: message || 'Review this clip’s HUD for eliminations, deaths and ultimate icon changes. Analysis runs on this PC. Nothing is uploaded.' }),
      actions());
  }

  function renderProgress(fraction) {
    const bar = panel.querySelector('.impact-progress progress');
    if (bar) { bar.value = fraction; return; }
    put(
      header(),
      el('div', { class: 'impact-progress', role: 'status' },
        el('span', { text: 'Analysing locally…' }),
        el('progress', { max: '1', value: String(fraction || 0), 'aria-label': 'Analysis progress' }),
        el('button', { type: 'button', onclick: () => void bridge.invoke('impact:cancel', clip.videoFile), text: 'Cancel' })),
    );
  }

  function timeline(record) {
    const e = record.evidence, r = record.report;
    const dur = Math.max(1, e.durationSec);
    const pct = (t) => `${Math.min(100, Math.max(0, (t / dur) * 100)).toFixed(2)}%`;
    const track = el('div', { class: 'impact-track', role: 'group', 'aria-label': 'Impact timeline' });
    for (const f of r.fights) track.append(el('span', { class: 'fight', style: { left: pct(f.start), width: pct(f.end - f.start) }, title: `Exchange ${f.start.toFixed(1)}–${f.end.toFixed(1)}s · outcome unknown` }));
    for (const f of e.feed.filter((x) => !x.beforeClip)) track.append(el('span', { class: `feed ${f.scorer}`, style: { left: pct(f.t) }, title: `${f.scorer === 'ally' ? 'Allied' : 'Enemy'} feed row detected at ${f.t.toFixed(1)}s` }));
    const mark = (t, kind, label) => track.append(el('button', { type: 'button', class: `mark ${kind}`, style: { left: pct(t) }, 'aria-label': `${label} at ${t.toFixed(1)} seconds`, title: `${label} · ${t.toFixed(1)}s`, onclick: () => seek(t) }));
    for (const u of e.ult.uses) mark(u.startSeen && !u.throughGap ? u.start : u.end, 'ult', 'Possible ultimate icon change');
    for (const t of e.finals) mark(t, 'final', 'Final hit');
    for (const t of e.unconfirmedKOs) mark(t, 'ko', 'Unconfirmed KO');
    for (const t of e.assists) mark(t, 'assist', 'Your assist');
    for (const t of e.deaths) mark(t, 'death', 'Your death');
    if (!track.childElementCount) return null;
    const legend = { final: 'Final hit', ko: 'Unconfirmed KO', assist: 'Assist', death: 'Death', ult: 'Icon change', ally: 'Allied feed', enemy: 'Enemy feed' };
    return el('div', { class: 'impact-timeline' }, track,
      el('div', { class: 'impact-legend', 'aria-hidden': 'true' },
        ...Object.entries(legend).filter(([k]) => track.querySelector('.' + k)).map(([k, text]) => el('span', { class: 'k ' + k, text }))));
  }

  function renderRecord(record, note) {
    const r = record.report;
    const reasons = r.reasons;
    cached = record;
    const ai = record.ai;
    put(
      header(),
      el('div', { class: 'impact-summary' },
        el('span', { class: `impact-band ${r.band}`, text: BAND[r.band] || r.band }),
        el('span', { class: `impact-conf ${r.confidence}`, text: `${r.confidence} confidence` }),
        el('p', { class: 'impact-headline', text: r.headline })),
      note ? el('p', { class: 'impact-note', role: 'status', text: note }) : null,
      el('p', { class: 'impact-note', text: 'This estimate covers detected events only. Fight outcome and ultimate value are unknown.' }),
      timeline(record),
      reasons.length ? el('div', { class: 'impact-block' }, el('h4', { text: 'Evidence' }),
        el('ul', { class: 'impact-why' }, ...reasons.map((x) => el('li', { class: x.kind },
          el('span', { class: 'sign', 'aria-hidden': 'true', text: x.kind === 'plus' ? '+' : x.kind === 'minus' ? '−' : '·' }),
          timeButton(x.t), el('span', { text: x.text }), x.heuristic ? el('span', { class: 'est', text: 'estimate' }) : null)))) : null,
      r.suggestions.length ? el('div', { class: 'impact-block' }, el('h4', { text: 'What to review' }),
        el('ul', { class: 'impact-tips' }, ...r.suggestions.map((s) => el('li', {}, timeButton(s.t), el('span', { text: s.text }))))) : null,
      ai ? el('div', { class: 'impact-block impact-ai' }, el('h4', { text: 'AI commentary · May be inaccurate' }),
        ai.error ? el('p', { class: 'impact-note', text: `The AI overview failed: ${ai.error}` }) : el('p', { text: ai.overview }),
        ai.tips && ai.tips.length ? el('ul', {}, ...ai.tips.map((t) => el('li', { text: t }))) : null) : null,
      el('details', { class: 'impact-more' }, el('summary', { text: 'What this can’t see' }), el('ul', {}, ...r.unknowns.map((u) => el('li', { text: u })))),
      el('details', { class: 'impact-more' }, el('summary', { text: 'How this was worked out' }),
        el('p', { class: 'impact-note', text: 'The rating estimates visible participation. Final hits and assists add points. Deaths subtract points. Unconfirmed KOs and icon changes have no weight. Confidence is capped at medium pending human review.' }),
        el('ul', {}, ...r.reasons.filter((x) => x.points).map((x) => el('li', { text: `${x.points > 0 ? '+' : ''}${x.points} · ${x.rule}${x.heuristic ? ' (estimate)' : ''}` }))),
        el('p', { class: 'impact-note', text: `Analysed ${new Date(record.analyzedAt).toLocaleString()} · ${record.analyzer}` })),
      actions(),
    );
  }

  function show(message) {
    if (cached) renderRecord(cached, message);
    else renderEmpty(message);
  }

  async function analyse(readNames) {
    const current = ++generation;
    video.pause();
    renderProgress(0);
    try {
      const record = await bridge.invoke('impact:analyze', clip.videoFile, readNames);
      if (generation !== current) return;
      if (record) renderRecord(record);
      else show('Analysis cancelled. Nothing was changed.');
    } catch (e) {
      if (generation === current) show(errText(e));
    }
  }

  async function aiOverview() {
    const current = ++generation;
    panel.querySelector('.impact-actions').replaceWith(el('p', { role: 'status', text: 'Waiting for AI commentary…' }));
    try {
      const record = await bridge.invoke('impact:ai', clip.videoFile);
      if (generation !== current) return;
      if (record) renderRecord(record);
      else show('AI commentary unchanged.');
    } catch (e) {
      if (generation === current) show(errText(e));
    }
  }

  bridge.on('impact:progress', (p) => {
    const bar = panel.querySelector('progress');
    if (bar && p.videoFile === clip?.videoFile) bar.value = p.fraction;
  });

  async function onOpen() {
    const current = ++generation;
    cached = undefined;
    clip = typeof playingClip !== 'undefined' ? playingClip : undefined;
    put();
    if (!clip) return;
    try {
      const record = await bridge.invoke('impact:get', clip.videoFile);
      if (generation !== current) return;
      if (record) renderRecord(record);
      else renderEmpty();
    } catch (e) {
      if (generation === current) renderEmpty(errText(e));
    }
  }

  dialog.classList.add('with-impact');
  new MutationObserver(() => {
    if (dialog.open) void onOpen();
    else {
      generation++;
      if (panel.querySelector('progress')) void bridge.invoke('impact:cancel', clip.videoFile);
      clip = cached = undefined;
    }
  }).observe(dialog, { attributes: true, attributeFilter: ['open'] });
})();
