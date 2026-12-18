// SixStack redesign mockups (Dec 2026): shared SAMPLE data, icons, logo and placeholder thumbnails.
// Everything here is invented for the mockups. No real players, no game art: thumbnails are generated
// abstract scenes, account names are obvious samples. No network or persistent storage.
(() => {
  // ---------- icons (24px, stroke, drawn for this mockup) ----------
  const P = {
    clips: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none"/>',
    studio: '<path d="M4 20h16M6 16l9.5-9.5a2.1 2.1 0 0 1 3 3L9 19H6z"/><path d="M13.5 8.5l2 2"/>',
    community: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.8-3.3 3-5 5.5-5s4.7 1.7 5.5 5"/><circle cx="17" cy="9.5" r="2.4"/><path d="M15.8 14.2c2.3 0 4 1.5 4.7 4.3"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2.2"/><circle cx="10" cy="17" r="2.2"/>',
    home: '<path d="M4 11l8-6.5 8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    heart: '<path d="M12 20s-7.5-4.4-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10z"/>',
    star: '<path d="M12 3.8l2.5 5.2 5.6.8-4.1 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4.1-3.9 5.6-.8z"/>',
    play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M8 5v14M16 5v14" stroke-width="3"/>',
    more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
    share: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/>',
    export: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19.5h14"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    down: '<path d="M6.5 9.5L12 15l5.5-5.5"/>',
    right: '<path d="M9.5 6.5L15 12l-5.5 5.5"/>',
    left: '<path d="M14.5 6.5L9 12l5.5 5.5"/>',
    spark: '<path d="M12 3.5l1.9 5.6 5.6 1.9-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z"/>',
    trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M9.5 17h5"/>',
    flame: '<path d="M12 21c-3.6 0-6-2.4-6-5.7 0-3.6 3-5.3 3.6-8.8 2.1 1.3 3 3.2 3 5 1-.6 1.6-1.6 1.8-2.8C16.7 10.5 18 12.8 18 15.3 18 18.6 15.6 21 12 21z"/>',
    gg: '<path d="M7 11v8H4.5v-8zM7 11l3.5-6.5a1.8 1.8 0 0 1 3.2 1.3L13 10h5.2a1.8 1.8 0 0 1 1.8 2.1l-1.2 5.8a1.8 1.8 0 0 1-1.8 1.4H7"/>',
    clean: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4.3l3 1.8"/>',
    filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.8" cy="6" r="1" fill="currentColor"/><circle cx="4.8" cy="12" r="1" fill="currentColor"/><circle cx="4.8" cy="18" r="1" fill="currentColor"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
    monitor: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    shield: '<path d="M12 3.5l7 2.8v5.2c0 4.3-3 7.6-7 9-4-1.4-7-4.7-7-9V6.3z"/><path d="M9 12l2.2 2.2L15.5 10"/>',
    user: '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c1.2-3.8 4.1-5.7 7.5-5.7s6.3 1.9 7.5 5.7"/>',
    crown: '<path d="M4 17.5L3 7.5l5 4 4-6 4 6 5-4-1 10z"/><path d="M5 20.5h14"/>',
    vote: '<path d="M12 4.5l6.5 7.5H15v7.5H9V12H5.5z"/>',
    comment: '<path d="M4.5 5.5h15a1 1 0 0 1 1 1v9.5a1 1 0 0 1-1 1H10l-4.5 3.5v-3.5h-1a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z"/>',
    flag: '<path d="M5.5 21V4.5M5.5 4.5h11l-2 4 2 4h-11"/>',
    scissors: '<circle cx="6.5" cy="7" r="2.5"/><circle cx="6.5" cy="17" r="2.5"/><path d="M8.6 8.4L20 17M8.6 15.6L20 7"/>',
    undo: '<path d="M9 7.5L4.5 12 9 16.5"/><path d="M4.5 12H15a4.5 4.5 0 0 1 0 9h-2"/>',
    redo: '<path d="M15 7.5l4.5 4.5-4.5 4.5"/><path d="M19.5 12H9a4.5 4.5 0 0 0 0 9h2"/>',
    volume: '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/>',
    full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
    film: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M7.5 4v16M16.5 4v16M3.5 9h4M3.5 15h4M16.5 9h4M16.5 15h4"/>',
    music: '<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    text: '<path d="M5 6.5V5h14v1.5M12 5v14M9 19h6"/>',
    layers: '<path d="M12 4l8.5 4.5L12 13 3.5 8.5z"/><path d="M3.5 12.5L12 17l8.5-4.5M3.5 16.5L12 21l8.5-4.5"/>',
    zap: '<path d="M13 3L5 13.5h6L10.5 21 19 10.5h-6z"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8v.2"/>',
    alert: '<path d="M12 4l9 15.5H3z"/><path d="M12 10v4.5M12 17v.2"/>',
    up: '<path d="M12 19V5M6.5 10.5L12 5l5.5 5.5"/>',
    arrowdown: '<path d="M12 5v14M6.5 13.5L12 19l5.5-5.5"/>',
    target: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>',
    skull: '<path d="M5.5 11a6.5 6.5 0 0 1 13 0v3.5l-1.5 1V19h-10v-3.5l-1.5-1z"/><circle cx="9.3" cy="11.5" r="1.4" fill="currentColor"/><circle cx="14.7" cy="11.5" r="1.4" fill="currentColor"/><path d="M10.5 19v-2M13.5 19v-2"/>',
    bolt: '<path d="M12 2.5l2.4 6.6 7 .4-5.5 4.3 1.9 6.8L12 16.7l-5.8 3.9 1.9-6.8-5.5-4.3 7-.4z"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    logout: '<path d="M14 4.5H6.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5H14M10 12h10.5M17 8.5l3.5 3.5-3.5 3.5"/>',
    wand: '<path d="M4.5 19.5l10-10M13 6l1-2.5 1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1zM18.5 12.5l.6-1.5.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6z"/>',
    rec: '<circle cx="12" cy="12" r="5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="8.5"/>',
    calendar: '<rect x="4" y="5.5" width="16" height="14" rx="2"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
    // Neutral stand-ins. The shipped buttons must use each provider's official mark per its brand guidelines.
    discord: '<path d="M7 7.5c3.2-1.4 6.8-1.4 10 0 1.6 2.4 2.4 5.1 2.3 8.1-1.5 1.1-3 1.8-4.6 2.2l-1-1.6M7 7.5C5.4 9.9 4.6 12.6 4.7 15.6c1.5 1.1 3 1.8 4.6 2.2l1-1.6"/><circle cx="9.5" cy="12.6" r="1.3" fill="currentColor" stroke="none"/><circle cx="14.5" cy="12.6" r="1.3" fill="currentColor" stroke="none"/>',
    google: '<path d="M19.5 12.2c0-.6 0-1.1-.1-1.7H12v3.2h4.2a3.7 3.7 0 0 1-1.6 2.4M19.5 12.2A7.5 7.5 0 1 1 17 6.6l-2.3 2.2A4.3 4.3 0 1 0 14.6 16"/>',
  };
  const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] || ''}</svg>`;

  // ---------- brand ----------
  const logo = (size = 32) => `<img class="logo-tile" width="${size}" height="${size}" src="../shared/sixstack-logo.svg" alt="SixStack">`;

  // ---------- placeholder footage (generated abstract scenes, not game art) ----------
  const PALETTES = [
    ['#1a1240', '#ff8a3d', '#ffd34d', '#3a1f6b'], // dusk
    ['#071a2b', '#1fb6c9', '#8ef0ff', '#0d3550'], // teal night
    ['#1b0a14', '#ff4d6d', '#ffb38a', '#4a1028'], // crimson
    ['#0b1030', '#5b8cff', '#c9d6ff', '#1d2a6b'], // ice
    ['#0a1a12', '#3ee08f', '#d4ffb0', '#123d2a'], // toxic
    ['#1e1408', '#ffb020', '#fff0c2', '#4a2e08'], // amber
  ];
  function rng(seed) { let s = seed * 9301 + 49297; return () => ((s = (s * 9301 + 49297) % 233280) / 233280); }
  function thumbSvg(seed) {
    const r = rng(seed + 7), pal = PALETTES[seed % PALETTES.length];
    const [bg, glow, hi, mid] = pal; const W = 320, H = 180, hz = 92 + r() * 22;
    let sky = '';
    let x = -10; while (x < W) { const w = 14 + r() * 34, h = 18 + r() * 52; sky += `<rect x="${x.toFixed(1)}" y="${(hz - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${mid}" opacity="${(0.55 + r() * 0.35).toFixed(2)}"/>`; x += w + r() * 6; }
    let floor = ''; for (let i = -8; i <= 8; i++) floor += `<path d="M${W / 2} ${hz} L${W / 2 + i * 46} ${H}" stroke="${glow}" stroke-opacity=".12" stroke-width=".8"/>`;
    for (let j = 1; j < 6; j++) { const y = hz + (H - hz) * Math.pow(j / 6, 1.8); floor += `<path d="M0 ${y.toFixed(1)}H${W}" stroke="${glow}" stroke-opacity=".10" stroke-width=".8"/>`; }
    let bokeh = ''; for (let i = 0; i < 7; i++) bokeh += `<circle cx="${(r() * W).toFixed(0)}" cy="${(r() * hz).toFixed(0)}" r="${(2 + r() * 9).toFixed(1)}" fill="${hi}" opacity="${(0.12 + r() * 0.3).toFixed(2)}"/>`;
    const sx = 40 + r() * 200, sy = 70 + r() * 60, ang = -18 + r() * 36;
    const streak = `<g transform="rotate(${ang.toFixed(0)} ${sx} ${sy})"><rect x="${sx}" y="${sy}" width="${(70 + r() * 70).toFixed(0)}" height="3" rx="1.5" fill="${hi}" opacity=".85"/><rect x="${sx - 30}" y="${sy - 4}" width="${(120 + r() * 60).toFixed(0)}" height="11" rx="5" fill="${glow}" opacity=".25"/></g>`;
    const shard = `<path d="M${(r() * W).toFixed(0)} ${hz} l${(12 + r() * 20).toFixed(0)} -${(40 + r() * 50).toFixed(0)} l${(10 + r() * 16).toFixed(0)} ${(40 + r() * 50).toFixed(0)}z" fill="${glow}" opacity=".35"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset=".62" stop-color="${mid}"/><stop offset="1" stop-color="${bg}"/></linearGradient><radialGradient id="g" cx="${(0.3 + r() * 0.4).toFixed(2)}" cy=".52" r=".55"><stop offset="0" stop-color="${glow}" stop-opacity=".75"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient><radialGradient id="v" cx=".5" cy=".5" r=".75"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".6"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#s)"/><rect width="${W}" height="${H}" fill="url(#g)"/>${sky}${shard}<rect y="${hz}" width="${W}" height="${H - hz}" fill="${bg}" opacity=".55"/>${floor}${bokeh}${streak}<rect width="${W}" height="${H}" fill="url(#v)"/></svg>`;
    return `url('data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}')`;
  }
  const thumb = (seed) => `background-image:${thumbSvg(seed)};background-size:cover;background-position:center`;

  // ---------- SAMPLE data ----------
  const clips = [
    { id: 'c1', title: 'Opening pick into a won fight', hero: 'Storm', map: 'Tokyo 2099', mode: 'Competitive', finals: 3, assists: 1, dur: '0:28', score: 86, rating: 5, fav: true, when: 'Today · 9:42 PM', tags: ['multikill'], seed: 1, impact: 'Strong', isNew: true },
    { id: 'c2', title: 'Hold on second point', hero: 'Magik', map: 'Klyntar', mode: 'Competitive', finals: 2, assists: 2, dur: '0:31', score: 74, rating: 4, fav: false, when: 'Today · 9:18 PM', tags: ['clutch'], seed: 2, impact: 'Helpful', isNew: true },
    { id: 'c3', title: 'Ult at the chokepoint', hero: 'Luna Snow', map: 'Yggsgard', mode: 'Quick Match', finals: 4, assists: 1, dur: '0:24', score: 61, rating: 4, fav: true, when: 'Today · 8:55 PM', tags: ['support'], seed: 3, impact: 'Decisive' },
    { id: 'c4', title: 'Flank, two down', hero: 'Psylocke', map: 'Tokyo 2099', mode: 'Quick Match', finals: 2, assists: 0, dur: '0:19', score: 58, rating: 3, fav: false, when: 'Yesterday · 11:02 PM', tags: [], seed: 4, impact: 'Helpful' },
    { id: 'c5', title: 'Overtime push', hero: 'Storm', map: 'Hydra Base', mode: 'Competitive', finals: 4, assists: 1, dur: '0:35', score: 92, rating: 5, fav: true, when: 'Yesterday · 10:40 PM', tags: ['multikill', 'overtime'], seed: 5, impact: 'Decisive' },
    { id: 'c6', title: 'Traded on the bridge', hero: 'Magik', map: 'Klyntar', mode: 'Competitive', finals: 1, assists: 0, dur: '0:22', score: 33, rating: 2, fav: false, when: 'Yesterday · 10:12 PM', tags: [], seed: 6, impact: 'Costly' },
    { id: 'c7', title: 'Backline dive', hero: 'Psylocke', map: 'Yggsgard', mode: 'Quick Match', finals: 3, assists: 0, dur: '0:26', score: 79, rating: 4, fav: false, when: 'Dec 15 · 7:31 PM', tags: ['multikill'], seed: 7, impact: 'Strong' },
    { id: 'c8', title: 'Saved the payload', hero: 'Luna Snow', map: 'Hydra Base', mode: 'Competitive', finals: 0, assists: 5, dur: '0:30', score: 55, rating: 0, fav: false, when: 'Dec 15 · 7:02 PM', tags: ['support'], seed: 8, impact: 'Helpful' },
    { id: 'c9', title: 'Manual clip', hero: 'Storm', map: 'Tokyo 2099', mode: 'Quick Match', finals: 1, assists: 1, dur: '0:15', score: 22, rating: 0, fav: false, when: 'Dec 14 · 9:47 PM', tags: [], seed: 9, impact: null },
    { id: 'c10', title: 'High-ground cleanup', hero: 'Magik', map: 'Hydra Base', mode: 'Competitive', finals: 2, assists: 1, dur: '0:27', score: 67, rating: 3, fav: false, when: 'Dec 14 · 9:20 PM', tags: [], seed: 10, impact: 'Helpful' },
    { id: 'c11', title: 'Last second contest', hero: 'Psylocke', map: 'Klyntar', mode: 'Competitive', finals: 2, assists: 2, dur: '0:33', score: 71, rating: 4, fav: true, when: 'Dec 13 · 8:15 PM', tags: ['clutch'], seed: 11, impact: 'Strong' },
    { id: 'c12', title: 'Spawn-door pick', hero: 'Storm', map: 'Yggsgard', mode: 'Quick Match', finals: 1, assists: 2, dur: '0:18', score: 40, rating: 3, fav: false, when: 'Dec 13 · 7:48 PM', tags: [], seed: 12, impact: 'Limited' },
  ];

  // Illustrative editorial labels only. Never infer a wipe from the number of Finals.
  clips.forEach((c, i) => {
    c.banner = ['Triple', 'Team wipe', 'Quad', '', 'Quad', '', 'Triple', '', '', 'Double'][i];
    c.streak = [3, 2, 4, 2, 4, 1, 3, 0, 1, 2, 2, 1][i];
  });

  // Shaped like src/shared/impact.ts (ImpactReport + ImpactEvidence) on the impact-overview branch.
  const impact = {
    clip: 'c1', duration: 28,
    band: 'strong', bandLabel: 'Strong', bands: ['Very costly', 'Costly', 'Limited', 'Helpful', 'Strong', 'Decisive'],
    confidence: 'medium', confidenceWhy: 'HUD visible for 94% of the clip. Ultimate timing is estimated.',
    headline: 'You opened the fight and stayed alive. Your team likely won.',
    events: [
      { t: 6.2, kind: 'final', label: 'Final (unverified)' },
      { t: 9.0, kind: 'ally-down', label: 'Ally down' },
      { t: 10.5, kind: 'ult', label: 'Ultimate (start estimated)' },
      { t: 11.8, kind: 'final', label: 'Final (unverified)' },
      { t: 14.1, kind: 'assist', label: 'Assist' },
      { t: 19.4, kind: 'final', label: 'Final (unverified)' },
    ],
    fight: { start: 4.0, end: 22.0, result: 'Won', allyDeaths: 1, enemyDeaths: 5, truncated: false },
    reasons: [
      { kind: 'plus', t: 6.2, text: 'You got the first Final in a likely win.', points: 3 },
      { kind: 'plus', t: 11.8, text: '3 finals in one fight (unverified).', points: 2 },
      { kind: 'plus', t: 10.5, text: 'One Final during your ultimate.', points: 2, heuristic: true },
      { kind: 'minus', t: 9.0, text: 'An ally fell before your ultimate.', points: -1, heuristic: true },
      { kind: 'info', text: 'Kill-feed colours suggest the outcome. The scoreboard is unseen.' },
    ],
    suggestions: [
      { t: 8.0, text: 'Could you have used your ultimate before your ally fell?' },
      { t: 22.0, text: 'The fight ends around 22 s. Try trimming the quiet ending.' },
    ],
    unknowns: ['Damage and healing are not visible to the analyser.', 'The game’s own match stats are not read.'],
  };

  const users = {
    nova: { name: 'Nova', handle: 'sample_nova', hue: 32 },
    kite: { name: 'Kite', handle: 'sample_kite', hue: 200 },
    orbit: { name: 'Orbit', handle: 'sample_orbit', hue: 280 },
    ember: { name: 'Ember', handle: 'sample_ember', hue: 4 },
    fjord: { name: 'Fjord', handle: 'sample_fjord', hue: 160 },
    quill: { name: 'Quill', handle: 'sample_quill', hue: 50 },
    you: { name: 'You', handle: 'sample_you', hue: 42 },
  };
  const avatar = (u, size = 32) => {
    const x = users[u] || users.you;
    return `<span class="avatar" style="width:${size}px;height:${size}px;background:hsl(${x.hue} 65% 20%);color:#fff;font-size:${Math.round(size * 0.42)}px" aria-hidden="true">${x.name[0]}</span>`;
  };

  const posts = [
    { id: 'p1', user: 'kite', title: 'Four down before they reached the point', hero: 'Psylocke', ago: '2 h', views: 1240, hype: 86, gg: 41, clean: 33, comments: 18, seed: 21, mine: 'hype', dur: '0:29' },
    { id: 'p2', user: 'orbit', title: 'Wall-to-wall save', hero: 'Luna Snow', ago: '3 h', views: 860, hype: 40, gg: 52, clean: 12, comments: 9, seed: 22, dur: '0:24' },
    { id: 'p3', user: 'ember', title: 'Clean three on the stairs', hero: 'Magik', ago: '5 h', views: 702, hype: 31, gg: 18, clean: 44, comments: 6, seed: 23, dur: '0:21' },
    { id: 'p4', user: 'fjord', title: 'Last second contest, held', hero: 'Storm', ago: '7 h', views: 540, hype: 27, gg: 30, clean: 9, comments: 4, seed: 24, dur: '0:33' },
    { id: 'p5', user: 'quill', title: 'Read the flank early', hero: 'Psylocke', ago: '9 h', views: 410, hype: 12, gg: 15, clean: 21, comments: 3, seed: 25, dur: '0:18' },
    { id: 'p6', user: 'nova', title: 'Overtime, one HP', hero: 'Storm', ago: '11 h', views: 388, hype: 22, gg: 9, clean: 5, comments: 2, seed: 26, dur: '0:27' },
  ];
  const cotd = {
    community: { user: 'nova', title: 'Triple at the gate, then the cap', hero: 'Storm', votes: 41, voters: 41, seed: 31, dur: '0:31', day: 'Dec 16' },
    staff: { user: 'fjord', title: 'Patience on the high ground', hero: 'Luna Snow', by: 'SixStack team', seed: 32, dur: '0:26' },
  };
  const leaderboard = [
    { rank: 1, user: 'nova', title: 'Triple at the gate, then the cap', hero: 'Storm', votes: 41, views: 2210, seed: 31, delta: 0 },
    { rank: 2, user: 'kite', title: 'Four down before they reached the point', hero: 'Psylocke', votes: 37, views: 1240, seed: 21, delta: 2 },
    { rank: 3, user: 'orbit', title: 'Wall-to-wall save', hero: 'Luna Snow', votes: 29, views: 860, seed: 22, delta: -1 },
    { rank: 4, user: 'ember', title: 'Clean three on the stairs', hero: 'Magik', votes: 24, views: 702, seed: 23, delta: 1 },
    { rank: 5, user: 'fjord', title: 'Patience on the high ground', hero: 'Luna Snow', votes: 19, views: 655, seed: 32, delta: -2 },
    { rank: 6, user: 'quill', title: 'Read the flank early', hero: 'Psylocke', votes: 15, views: 410, seed: 25, delta: 0 },
    { rank: 7, user: 'you', title: 'Opening pick into a won fight', hero: 'Storm', votes: 11, views: 233, seed: 1, delta: 4 },
  ];

  const reel = {
    title: 'Friday reel (sample)', format: '16:9 · 1080p', length: '1:14',
    v1: [{ c: 'c5', w: 18 }, { c: 'c1', w: 15 }, { c: 'c7', w: 13 }, { c: 'c3', w: 12 }, { c: 'c11', w: 16 }],
    markers: [6, 14, 21, 33, 38, 47, 55, 62],
  };

  // ---------- helpers ----------
  const fmt = (n) => (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));
  const byId = (id) => clips.find((c) => c.id === id);
  const stars = (n) => [1, 2, 3, 4, 5].map((i) => `<span class="star ${i <= n ? 'on' : ''}" aria-hidden="true">${icon('star')}</span>`).join('');
  const sampleNote = (label = 'Mockup · sample data') => `<div class="sample-flag" role="note">${label}</div>`;

  function router(views, fallback) {
    const go = () => {
      const key = (location.hash || '#' + fallback).slice(1).split('?')[0];
      const fn = views[key] || views[fallback];
      document.getElementById('root').innerHTML = fn();
      document.querySelectorAll('[data-nav]').forEach((a) => {
        const on = a.dataset.nav.split(' ').includes(key);
        a.classList.toggle('active', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
      document.title = `SixStack — ${key} (mockup)`;
      window.scrollTo(0, 0);
      if (window.afterRender) window.afterRender(key);
    };
    window.addEventListener('hashchange', go); go();
  }
  window.SX = { icon, logo, thumb, thumbSvg, clips, impact, users, avatar, posts, cotd, leaderboard, reel, fmt, byId, stars, sampleNote, router };
})();
