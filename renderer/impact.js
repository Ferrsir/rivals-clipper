// Impact Overview panel inside the clip player. Self-contained: it watches the player dialog open,
// reads the clip renderer.js is playing (`playingClip`), and talks to the main process only through
// window.impactBridge ("impact:" channels). Separate from the clip score on purpose.
(() => {
  const bridge = window.impactBridge;
  const dialog = document.getElementById('clipPlayer');
  if (!bridge || !dialog) return;
  const video = document.getElementById('clipVideo');

  const BAND = {
    decisive: 'Decisive', strong: 'Strong', helpful: 'Helpful', neutral: 'Limited',
    costly: 'Costly', 'very-costly': 'Very costly', 'not-enough-evidence': 'Not enough evidence',
  };
  const RESULT = { won: 'won', lost: 'lost', even: 'even', unclear: 'result unclear' };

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
  const seek = (t) => { if (typeof t !== 'number') return; video.currentTime = Math.max(0, t - 1); void video.play().catch(() => {}); };
  const timeButton = (t) => typeof t === 'number'
    ? el('button', { type: 'button', class: 'impact-time', 'aria-label': `Play from ${t.toFixed(1)} seconds`, onclick: () => seek(t), text: `${t.toFixed(1)}s` })
    : null;

  const panel = el('section', { class: 'impact', 'aria-labelledby': 'impactHeading' });
  dialog.append(panel);

  let clip;
  let busy = false;
  let busyFile;

  function header(extra) {
    return el('div', { class: 'impact-head' },
      el('h3', { id: 'impactHeading', text: 'Impact' }),
      el('span', { class: 'impact-sub', text: 'Your effect on the fight — separate from the clip score' }),
      extra);
  }

  function renderEmpty(message) {
    panel.replaceChildren(
      header(),
      el('p', { class: 'impact-note', text: message || 'Watch this clip with SixStack’s local analyser: your finals and deaths, the kill feed’s team colours and your ultimate icon. It runs on this PC and takes about as long as the clip. Nothing is uploaded.' }),
      el('div', { class: 'impact-actions' }, el('button', { type: 'button', class: 'impact-primary', onclick: analyse, text: 'Analyse impact' })),
    );
  }

  function renderProgress(fraction) {
    const bar = panel.querySelector('.impact-progress progress');
    if (bar) { bar.value = fraction; return; }
    panel.replaceChildren(
      header(),
      el('div', { class: 'impact-progress', role: 'status' },
        el('span', { text: 'Analysing locally…' }),
        el('progress', { max: '1', value: String(fraction || 0), 'aria-label': 'Analysis progress' }),
        el('button', { type: 'button', onclick: () => void bridge.invoke('impact:cancel'), text: 'Cancel' })),
    );
  }

  function timeline(record) {
    const e = record.evidence, r = record.report;
    const dur = Math.max(1, e.durationSec);
    const pct = (t) => `${Math.min(100, Math.max(0, (t / dur) * 100)).toFixed(2)}%`;
    const track = el('div', { class: 'impact-track', role: 'group', 'aria-label': 'Impact timeline' });
    for (const f of r.fights) track.append(el('span', { class: `fight ${f.result}`, style: { left: pct(f.start - 0.5), width: pct(f.end - f.start + 1) }, title: `Fight ${f.start.toFixed(1)}–${f.end.toFixed(1)}s: ${RESULT[f.result]}` }));
    for (const u of e.ult.uses) track.append(el('span', { class: 'ult', style: { left: pct(u.start), width: pct(Math.max(0.4, u.end - u.start)) }, title: `Ultimate ${u.startSeen ? u.start.toFixed(1) : '≈'}–${u.end.toFixed(1)}s` }));
    for (const f of e.feed.filter((x) => !x.beforeClip)) track.append(el('span', { class: `feed ${f.scorer}`, style: { left: pct(f.t) }, title: `${f.scorer === 'ally' ? 'Your team' : 'Enemy'} got an elimination at ${f.t.toFixed(1)}s` }));
    const mark = (t, kind, label) => track.append(el('button', { type: 'button', class: `mark ${kind}`, style: { left: pct(t) }, 'aria-label': `${label} at ${t.toFixed(1)} seconds`, title: `${label} · ${t.toFixed(1)}s`, onclick: () => seek(t) }));
    const confirmed = new Set(r.confirmedFinals || e.finals);
    for (const t of e.finals) mark(t, confirmed.has(t) ? 'final' : 'ko', confirmed.has(t) ? 'Your final' : 'Your KO (not confirmed as a final)');
    for (const t of e.assists) mark(t, 'assist', 'Your assist');
    for (const t of e.deaths) mark(t, 'death', 'Your death');
    return el('div', { class: 'impact-timeline' }, track,
      el('div', { class: 'impact-legend', 'aria-hidden': 'true' },
        el('span', { class: 'k final', text: 'Final' }), el('span', { class: 'k ko', text: 'Unconfirmed KO' }), el('span', { class: 'k assist', text: 'Assist' }), el('span', { class: 'k death', text: 'Death' }),
        el('span', { class: 'k ult', text: 'Ultimate' }), el('span', { class: 'k ally', text: 'Team elim.' }), el('span', { class: 'k enemy', text: 'Enemy elim.' })));
  }

  function renderRecord(record, note) {
    const r = record.report;
    const reasons = r.reasons.filter((x) => x.kind !== 'info' || x.rule === 'fight-result');
    const ai = record.ai;
    panel.replaceChildren(
      header(),
      el('div', { class: 'impact-summary' },
        el('span', { class: `impact-band ${r.band}`, text: BAND[r.band] || r.band }),
        el('span', { class: `impact-conf ${r.confidence}`, text: `${r.confidence} confidence` }),
        el('p', { class: 'impact-headline', text: r.headline })),
      note ? el('p', { class: 'impact-note', role: 'status', text: note }) : null,
      timeline(record),
      reasons.length ? el('div', { class: 'impact-block' }, el('h4', { text: 'Why' }),
        el('ul', { class: 'impact-why' }, ...reasons.map((x) => el('li', { class: x.kind },
          el('span', { class: 'sign', 'aria-hidden': 'true', text: x.kind === 'plus' ? '+' : x.kind === 'minus' ? '−' : '·' }),
          timeButton(x.t), el('span', { text: x.text }), x.heuristic ? el('span', { class: 'est', text: 'estimate' }) : null)))) : null,
      r.suggestions.length ? el('div', { class: 'impact-block' }, el('h4', { text: 'Suggestions' }),
        el('ul', { class: 'impact-tips' }, ...r.suggestions.map((s) => el('li', {}, timeButton(s.t), el('span', { text: s.text }))))) : null,
      ai ? el('div', { class: 'impact-block impact-ai' }, el('h4', { text: 'AI commentary (your account) — does not change the rating' }),
        ai.error ? el('p', { class: 'impact-note', text: `The AI overview failed: ${ai.error}` }) : el('p', { text: ai.overview }),
        ai.tips && ai.tips.length ? el('ul', {}, ...ai.tips.map((t) => el('li', { text: t }))) : null) : null,
      el('details', { class: 'impact-more' }, el('summary', { text: 'What this can’t see' }), el('ul', {}, ...r.unknowns.map((u) => el('li', { text: u })))),
      el('details', { class: 'impact-more' }, el('summary', { text: 'How this was worked out' }),
        el('p', { class: 'impact-note', text: 'Hand-set rules, not yet validated against rated clips. Each reason adds or removes points; the total picks the band. Confidence is capped at medium for now.' }),
        el('ul', {}, ...r.reasons.filter((x) => x.points).map((x) => el('li', { text: `${x.points > 0 ? '+' : ''}${x.points} · ${x.rule}${x.heuristic ? ' (estimate)' : ''}` }))),
        el('p', { class: 'impact-note', text: `Analysed ${new Date(record.analyzedAt).toLocaleString()} · ${record.analyzer}` })),
      el('div', { class: 'impact-actions' },
        el('button', { type: 'button', onclick: analyse, text: 'Re-analyse' }),
        el('button', { type: 'button', onclick: aiOverview, text: ai && !ai.error ? 'Redo AI overview' : 'AI overview (optional)' })),
    );
  }

  async function analyse() {
    if (!clip || busy) return;
    const target = clip;
    busy = true;
    busyFile = target.videoFile;
    renderProgress(0);
    try {
      const record = await bridge.invoke('impact:analyze', target.videoFile);
      if (clip !== target) return;
      if (record) renderRecord(record);
      else renderEmpty('Analysis cancelled. Nothing was saved.');
    } catch (e) {
      if (clip === target) renderEmpty(errText(e));
    } finally {
      busy = false;
      busyFile = undefined;
    }
  }

  async function aiOverview() {
    if (!clip) return;
    const target = clip;
    const status = el('p', { class: 'impact-note', role: 'status', text: 'Waiting for your AI…' });
    panel.querySelector('.impact-actions')?.before(status);
    try {
      const record = await bridge.invoke('impact:ai', target.videoFile);
      if (clip !== target) return;
      if (record) renderRecord(record);
      else status.textContent = 'AI overview not requested. Nothing was sent.';
    } catch (e) {
      status.textContent = errText(e);
    }
  }

  bridge.on('impact:progress', (p) => {
    if (busy && clip && p && p.videoFile === clip.videoFile && busyFile === clip.videoFile && p.fraction < 1) renderProgress(p.fraction);
  });

  async function onOpen() {
    // renderer.js sets `playingClip` before showing the dialog.
    clip = typeof playingClip !== 'undefined' ? playingClip : undefined; // eslint-disable-line no-undef
    if (!clip) { panel.replaceChildren(); return; }
    const target = clip;
    if (busy && busyFile === target.videoFile) { renderProgress(0); return; }
    try {
      const record = await bridge.invoke('impact:get', target.videoFile);
      if (clip !== target) return;
      if (record) renderRecord(record);
      else renderEmpty();
    } catch (e) {
      if (clip === target) renderEmpty(errText(e));
    }
  }

  new MutationObserver(() => { if (dialog.open) void onOpen(); }).observe(dialog, { attributes: true, attributeFilter: ['open'] });
})();
