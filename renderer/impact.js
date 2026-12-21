// Impact Overview panel inside the clip player. Self-contained: it watches the player dialog open,
// reads the clip renderer.js is playing (`playingClip`), and talks to the main process only through
// window.impactBridge ("impact:" channels). Separate from the clip score on purpose.
(() => {
  const bridge = window.impactBridge;
  const dialog = document.getElementById('clipPlayer');
  if (!bridge || !dialog) return;
  const video = document.getElementById('clipVideo');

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

  const secs = (t) => `${t.toFixed(1)}s`;
  const pctOf = (t, dur) => `${Math.min(100, Math.max(0, (t / dur) * 100)).toFixed(2)}%`;

  // The headline: one number out of 100, a bar against your average on the same hero, one line of verdict.
  function scoreBlock(v, supported) {
    const base = v.baseline;
    const fill = el('span', { class: 'fill', style: { width: supported ? `${v.score}%` : '0%' } });
    const meter = el('div', { class: 'impact-meter', role: 'img',
      'aria-label': supported ? `Impact ${v.score} out of 100${base ? `, your average on ${base.hero} is ${base.average}` : ''}` : 'No impact score: not enough evidence' },
      fill,
      base && supported ? el('span', { class: 'avg', style: { left: `${base.average}%` }, title: `Your average on ${base.hero}: ${base.average} (${base.clips} other clips)` }) : null);
    return el('div', { class: 'impact-score' },
      el('div', { class: 'impact-number' },
        el('span', { class: 'big', text: supported ? String(v.score) : '–' }), el('span', { class: 'of', text: '/ 100' }),
        el('span', { class: 'est', text: 'estimate' })),
      meter,
      el('p', { class: 'impact-baseline', text: base && supported
        ? `Your average on ${base.hero}: ${base.average} across ${base.clips} other analysed clips (marker on the bar).`
        : 'No same-hero average yet: it appears once two other clips on this hero are analysed.' }),
      el('p', { class: 'impact-verdict', text: v.verdict }));
  }

  function partsBlock(v) {
    return el('ul', { class: 'impact-parts', 'aria-label': 'Score parts, adding up to the number above' },
      ...v.parts.map((p) => el('li', {},
        el('span', { class: 'label', text: p.label }),
        el('span', { class: 'bar', 'aria-hidden': 'true' }, el('span', { class: `fill ${p.id}`, style: { width: `${p.max ? (p.points / p.max) * 100 : 0}%` } })),
        el('span', { class: 'pts', text: `${p.points}` }),
        el('span', { class: 'detail', text: p.detail }))));
  }

  function coachBlock(v) {
    if (!v.coach.length) return null;
    return el('div', { class: 'impact-block' }, el('h4', { text: 'Coach’s read' }),
      el('ul', { class: 'impact-coach' }, ...v.coach.map((c) => el('li', { class: c.tone },
        timeButton(c.t), el('span', { text: c.text })))),
      el('p', { class: 'impact-note', text: 'Notes come from timing alone (who died, who got KOs and when the ultimate icon changed). They are questions to check against the footage, not verdicts.' }));
  }

  // Ultimate: the icon's state over the clip (charging / ready / HUD hidden), your death windows, then what each use led to.
  function ultimateBlock(e, v) {
    const u = v.ultimate, dur = Math.max(1, e.durationSec);
    const track = el('div', { class: 'impact-ult', role: 'img', 'aria-label': 'Ultimate icon over the clip: charging, ready, or hidden' });
    for (const s of u.spans) track.append(el('span', { class: `st s-${s.state}`, style: { left: pctOf(s.start, dur), width: pctOf(s.end - s.start, dur) }, title: `${{ charging: 'Charging', lit: 'Ready or active', hidden: 'HUD hidden', unknown: 'Unclear' }[s.state] || s.state} ${secs(s.start)}–${secs(s.end)}` }));
    for (const d of u.dead) track.append(el('span', { class: 'st s-dead', style: { left: pctOf(d.start, dur), width: pctOf(d.end - d.start, dur) }, title: `Dead ${secs(d.start)}–${secs(d.end)}` }));
    for (const use of u.uses) track.append(el('button', { type: 'button', class: 'use', style: { left: pctOf(use.t, dur) }, title: `Ultimate icon change ${secs(use.t)}`, 'aria-label': `Ultimate use at ${secs(use.t)}`, onclick: () => seek(use.t) }));
    const lines = [];
    for (const use of u.uses) lines.push(el('li', { class: use.verdict },
      timeButton(use.t),
      el('span', { text: use.verdict === 'unclear' ? 'Icon changed across a gap in the HUD. Timing is unclear.' : `${use.teamKos} team ${use.teamKos === 1 ? 'KO' : 'KOs'} within ${use.windowSec}s${use.verdict === 'paid-off' ? ': paid off' : use.verdict === 'none' ? ': no visible payoff' : ''}` })));
    for (const t of u.diedReady) lines.push(el('li', { class: 'none' }, timeButton(t), el('span', { text: 'Died with the ultimate showing ready' })));
    const summary = u.seen < 0.5 ? 'The ultimate icon was unclear for most of this clip, so treat this section as incomplete.'
      : `Ready for ${u.readySec.toFixed(0)}s of the clip${u.heldSec >= 12 ? `, once for ${u.heldSec.toFixed(0)}s without being used` : ''}. ${u.uses.length ? `${u.uses.length} ${u.uses.length === 1 ? 'use' : 'uses'} seen.` : 'No use seen.'}`;
    return el('div', { class: 'impact-block' }, el('h4', { text: 'Ultimate' }), track,
      el('div', { class: 'impact-legend', 'aria-hidden': 'true' },
        el('span', { class: 'k s-charging', text: 'Charging' }), el('span', { class: 'k s-lit', text: 'Ready / active' }),
        el('span', { class: 'k s-hidden', text: 'HUD hidden' }), el('span', { class: 'k s-dead', text: 'Dead' })),
      el('p', { class: 'impact-note', text: summary }),
      lines.length ? el('ul', { class: 'impact-ult-list' }, ...lines) : null,
      el('p', { class: 'impact-note', text: `Ready vs active is estimated from the icon alone. “Team KOs” counts your Finals, your assists and allied kill-feed rows in the ${u.uses[0]?.windowSec ?? 6}s after a use.` }));
  }

  function foughtBlock(e) {
    if (!e.fought || !e.fought.length) return null;
    return el('div', { class: 'impact-block' }, el('h4', { text: 'Who you fought' }),
      el('table', { class: 'impact-fought' },
        el('thead', {}, el('tr', {}, ...['Opponent', 'Finals', 'Assists', 'Deaths to'].map((h) => el('th', { scope: 'col', text: h })))),
        el('tbody', {}, ...e.fought.map((o) => el('tr', {}, el('th', { scope: 'row', text: o.name }), el('td', { text: String(o.finals) }), el('td', { text: String(o.assists) }), el('td', { text: String(o.deaths) }))))),
      el('p', { class: 'impact-note', text: 'Read from the kill feed on this PC (screen-read, may contain misreads). Names stay in this clip’s local data and are never sent to AI or Community.' }));
  }

  function rawEvidence(e) {
    const list = (label, ts) => el('li', {}, el('span', { class: 'raw-label', text: label }), ts.length ? el('span', { class: 'raw-times' }, ...ts.map((t) => timeButton(t))) : el('span', { text: 'none' }));
    const ally = e.feed.filter((f) => !f.beforeClip && f.scorer === 'ally').length, enemy = e.feed.filter((f) => !f.beforeClip && f.scorer === 'enemy').length;
    return el('ul', { class: 'impact-raw' },
      list('Finals (your name on the left of a feed row)', e.finals),
      list('Assists (KO-list pop-ups without a row of yours)', e.assists),
      list('Deaths', e.deaths),
      e.unconfirmedKOs.length ? list('Unconfirmed KOs (older clip data)', e.unconfirmedKOs) : null,
      el('li', {}, el('span', { class: 'raw-label', text: 'Ultimate icon' }), el('span', { text: e.ult.spans.map((s) => `${{ charging: 'charging', lit: 'ready/active', hidden: 'hidden', unknown: 'unclear' }[s.state]} ${s.start.toFixed(0)}–${s.end.toFixed(0)}s`).join(', ') || 'not read' })),
      el('li', {}, el('span', { class: 'raw-label', text: 'Kill-feed rows not involving you' }), el('span', { text: `${ally} allied, ${enemy} enemy` })),
      el('li', {}, el('span', { class: 'raw-label', text: 'Read quality' }), el('span', { text: `match bar seen ${(e.hudFraction * 100).toFixed(0)}% of samples, ultimate icon ${(e.ult.seenFraction * 100).toFixed(0)}%, text reading ${e.textReading}, ${e.fps} samples/s` })));
  }

  function renderRecord(record, note) {
    const r = record.report, v = r.v2, e = record.evidence;
    cached = record;
    const ai = record.ai;
    const supported = e.finals.length + e.assists.length + e.deaths.length > 0;
    put(
      header(),
      scoreBlock(v, supported),
      supported ? partsBlock(v) : null,
      note ? el('p', { class: 'impact-note', role: 'status', text: note }) : null,
      coachBlock(v),
      ultimateBlock(e, v),
      foughtBlock(e),
      timeline(record),
      ai ? el('div', { class: 'impact-block impact-ai' }, el('h4', { text: 'AI commentary · May be inaccurate' }),
        ai.error ? el('p', { class: 'impact-note', text: `The AI overview failed: ${ai.error}` }) : el('p', { text: ai.overview }),
        ai.tips && ai.tips.length ? el('ul', {}, ...ai.tips.map((t) => el('li', { text: t }))) : null) : null,
      el('details', { class: 'impact-more' }, el('summary', { text: 'What this can’t see' }),
        el('ul', {}, ...[...v.notObservable, ...r.unknowns].map((u) => el('li', { text: u })))),
      el('details', { class: 'impact-more' }, el('summary', { text: 'How this was worked out' }),
        el('p', { class: 'impact-note', text: 'Everything here is an estimate from what the screen shows. The number is the sum of four parts; each part’s rule is in its line above. Raw detections:' }),
        rawEvidence(e),
        r.reasons.length ? el('ul', { class: 'impact-why' }, ...r.reasons.map((x) => el('li', { class: x.kind },
          el('span', { class: 'sign', 'aria-hidden': 'true', text: x.kind === 'plus' ? '+' : x.kind === 'minus' ? '−' : '·' }),
          timeButton(x.t), el('span', { text: x.text }), x.heuristic ? el('span', { class: 'est', text: 'estimate' }) : null))) : null,
        r.suggestions.length ? el('ul', { class: 'impact-tips' }, ...r.suggestions.map((s) => el('li', {}, timeButton(s.t), el('span', { text: s.text })))) : null,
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
