# SixStack redesign: Broadcast (Dec 2026)

Status: **design approved by the owner, not built.** These are static mockups and a build plan. Nothing in
`renderer/` or `src/` changed in this branch.

The owner looked at three directions (A clean pro, B esports broadcast, C media-first) and picked **B**, using
the Clips preview in `~/sixstack-brand/redesign-preview/B.png` as the reference. A and C were not built further.
This folder takes B across every screen and says how to apply it to the real renderer.

- Mockup: [`b-broadcast/index.html`](b-broadcast/index.html). Open it in a browser and click around; every screen
  has its own hash route (`#library`, `#clip`, `#watch`, `#share`, `#studio`, `#settings`, `#community`,
  `#leaderboard`, `#signin`, `#account`).
- Shared sample data, icons and placeholder thumbnails: [`shared/core.js`](shared/core.js).
- Screenshots: [`screens/`](screens/), every screen at 1280×800 and 1600×900. To regenerate them, run `./shoot.sh`
  (uses Playwright's headless Chromium).
- All content is **sample data**: handles are `sample_*`, and thumbnails are generated abstract scenes. No game art,
  logos, fonts or key art from Marvel or NetEase are used. Hero and map names appear only as clip metadata, as they do in the app today.

## 1. Screens

| Screen | 1280×800 | 1600×900 | What it shows |
| --- | --- | --- | --- |
| Clips (Library) | [b-library-1280](screens/b-library-1280.png) | [b-library-1600](screens/b-library-1600.png) | Top nav, angled stat bar, filters, gold-edge cards with multikill banners and big italic score |
| Clip detail + Impact Overview | [b-clip-1280](screens/b-clip-1280.png) | [b-clip-1600](screens/b-clip-1600.png) | Player with broadcast lower third, Moments lanes (fight / you / ultimate / team), Impact rating, confidence, why-bullets with timestamps, suggestions |
| Community clip page | [b-watch-1280](screens/b-watch-1280.png) | [b-watch-1600](screens/b-watch-1600.png) | Clip of the Day player, vote and leaderboard actions |
| Share to community | [b-share-1280](screens/b-share-1280.png) | [b-share-1600](screens/b-share-1600.png) | Title / hero / visibility, the two consent boxes, what gets uploaded |
| Studio | [b-studio-1280](screens/b-studio-1280.png) | [b-studio-1600](screens/b-studio-1600.png) | Preview with safe area and lower third, inspector, clip rack, 4-track timeline with Final ticks |
| Settings (auto-save) | [b-settings-1280](screens/b-settings-1280.png) | [b-settings-1600](screens/b-settings-1600.png) | Panel grid with a sticky save ticker at the bottom (“All changes saved”) |
| Community feed | [b-community-1280](screens/b-community-1280.png) | [b-community-1600](screens/b-community-1600.png) | Clip of the Day hero, weekly top 5, staff pick, feed with Hype / GG / Clean reactions |
| Leaderboard | [b-leaderboard-1280](screens/b-leaderboard-1280.png) | [b-leaderboard-1600](screens/b-leaderboard-1600.png) | Podium, standings table, “Ranked by SixStack community votes and views. Not game stats.” |
| Sign in | [b-signin-1280](screens/b-signin-1280.png) | [b-signin-1600](screens/b-signin-1600.png) | Brand panel, “Private beta — all Pro features unlocked”, Continue with Discord / Google, use without an account |
| Account creation | [b-account-1280](screens/b-account-1280.png) | [b-account-1600](screens/b-account-1600.png) | Display name, optional Rivals username (private), age / terms / privacy, beta banner |

## 2. Design language

**Loud accents, calm reading areas.** Each element type gets one of the loud treatments, and the text people
actually read stays plain:

- **Loud:** the 2 px gold rule under the top bar, the active-tab underline, angled stat tiles, the 4 px gold left
  edge on cards and panel headers, angled gold banners (TRIPLE, TEAM WIPE), big italic gold numbers, and the primary button.
- **Calm:** body copy, Impact reasons, settings descriptions and form help, all in the system UI face in sentence
  case on `--p1`. Uppercase is only for labels of 1–4 words, never for sentences.
- **Angles, not curves.** No border radius. Tiles, banners and the primary button use a cut right edge (`clip-path`).
  The cut is dropped on `:focus-visible` so the focus outline is never clipped.
- **One accent.** Gold is for the brand, primary actions, selection and focus. Green, red, blue and purple carry status
  only (won/lost, error, assist, ultimate) and always come with text.

## 3. Tokens: changes to `renderer/style.css`

Keep the semantic names from the 2026-12 design doc, change their values, and add the new ones below.
The legacy aliases (`--bg`, `--panel`, `--line`, `--muted`, `--accent`, …) stay pointed at the semantic tokens
because `renderer/studio/studio.css` reads them (121 uses).

| Token (existing → value) | Old | New | Use |
| --- | --- | --- | --- |
| `--surface-0` | `#0a0b14` | `#070912` | App background |
| `--surface-1` | `#141729` | `#0d1120` | Panels, cards (calm reading surface) |
| `--surface-2` | `#1b1f35` | `#131830` | Raised controls, stat tiles |
| `--surface-overlay` | `#181c33` | `#1b2140` | Menus, toasts, selected rows |
| `--stroke-subtle` | `#262b45` | `#20284a` | Dividers only |
| `--stroke-strong` | `#6b7396` | `#6b7396` (unchanged) | **All** input, select, switch, checkbox and empty-star outlines (mockup: `--control`) |
| `--text-strong` | `#eef0fa` | `#f1f3fb` | Primary text |
| `--text-muted` | `#8e96b5` | `#98a1c3` | Secondary text, labels |
| `--brand` / `--focus` | `#ffc83d` | `#ffc83d` (unchanged) | Accent, focus ring |
| `--danger` | `#ff5d6c` | `#ff6b78` | Errors (higher contrast on the darker surfaces) |
| `--info` | `#5b8cff` | `#78a0ff` | Assists, confidence |
| `--radius`, `--radius-sm` | 14 / 9 px | **0** | Angular shapes everywhere |

New tokens:

```css
--text-2: #c3c9e0;            /* secondary-but-readable: meta lines, row text */
--stroke-mid: #2d3760;        /* decorative card/panel borders (not for controls) */
--ult: #c89bff;               /* ultimate spans and markers */
--top-grad: linear-gradient(90deg, #11142a, #07080f);
--cut: polygon(0 0, 100% 0, calc(100% - 14px) 100%, 0 100%);      /* stat tiles */
--cut-sm: polygon(0 0, 100% 0, calc(100% - 8px) 100%, 0 100%);    /* banners, buttons, chips */
--font-display: "Barlow", "Segoe UI Black", "Segoe UI", system-ui, sans-serif;   /* italic 800/900 */
--font-label: "Barlow Condensed", "Bahnschrift SemiCondensed", "Segoe UI", sans-serif;
```

### Measured contrast (WCAG 2.2, sRGB)

| Foreground | on `--surface-0` | on `--surface-1` | on `--surface-2` | on `--surface-overlay` |
| --- | --- | --- | --- | --- |
| `--text-strong` | 17.9 | 17.0 | 15.8 | 14.2 |
| `--text-2` | 12.1 | 11.4 | 10.6 | 9.5 |
| `--text-muted` | 7.8 | 7.4 | 6.9 | 6.1 |
| `--brand` | 12.9 | 12.2 | 11.3 | 10.2 |
| `--danger` | 7.2 | 6.8 | 6.4 | 5.7 |
| `--success` / `--info` | ≥ 7.8 | ≥ 7.4 | ≥ 6.9 | ≥ 6.2 |
| `--stroke-strong` (control outlines, non-text) | 3.9 | 3.7 | 3.5 | 3.1 |

Brand ink `#1a1200` on gold is 12.0:1, and 8.8:1 on the orange end of the gradient. White on Discord blurple
`#5865f2` is 4.6:1. `--stroke-mid` (1.6:1) and the old `--faint` (2.7–3.4:1) are **decorative only**: they must never
be the only outline of a control. The mockup originally drew switches, checkboxes, dropdowns and empty stars in those colours;
this pass moved them to `--stroke-strong`.

## 4. Typography and licenses

- **Display** (headings, wordmark, big numbers, banners): **Barlow** italic 800/900. **Labels** (nav, buttons, chips,
  uppercase captions): **Barlow Condensed** 600–800. Both are SIL Open Font License 1.1, © 2017 The Barlow Project Authors
  ([shared/fonts/OFL-Barlow.txt](shared/fonts/OFL-Barlow.txt), [OFL-Barlow-Condensed.txt](shared/fonts/OFL-Barlow-Condensed.txt)).
  OFL lets us bundle and embed them in the app. Requirements: ship the license text, don't sell the fonts on their own, and don't use the
  reserved names for modified versions. Add both to `THIRD_PARTY_NOTICES.md` and to the rights inventory, which said
  “no bundled display font until the rights review closes”. **This is the decision the owner needs to confirm.**
- **Body**: the existing system stack (`Segoe UI Variable` on Windows). The mockup sets body text in Barlow 400–600
  so the Linux screenshots look like the app. On Windows, Segoe UI is the better reading face.
- **Fallback if bundling is refused**: `Segoe UI Black` italic for display and `Bahnschrift SemiCondensed` for labels.
  Both ship with Windows 10/11, are not redistributed, and look close (this is what the approved preview used).
- Weights: Barlow 400–800 normal and 600–900 italic, Barlow Condensed 600–800. Latin-subset woff2 is about 20–35 KB
  per face, about 290 KB for all 12 files. The build can drop faces it does not use.

## 5. Component list (build these once and reuse them)

| Component | Notes | Replaces in renderer today |
| --- | --- | --- |
| `TopBar` | Logo tile, italic SIX/STACK wordmark (STACK in gold), uppercase tabs with a 3 px gold inset underline, capture-status pill, account chip | `.sidebar` + `.topbar` (sidebar removed) |
| `StatTile` | Angled (`--cut`), label + italic number + one muted line; gold value for the headline stat | `.stats .stat` (coloured top borders removed) |
| `ClipCard` | 4 px gold left edge, 16:9 thumb, multikill banner, duration, favourite, NEW tag; meta = hero (italic caps), MAP · WHEN, title, big score; band + stars row | `.card` in the clip grid |
| `MultikillBanner` | Gold angled tag + attached dark “UNVERIFIED” segment. Values: Double / Triple / Quad / Penta / Hexa / Team wipe | the “2 HITS (UNVERIFIED)” pill |
| `ImpactBand` | 3 skewed bars + label, gold for positive bands, red for costly, neutral for Limited | new (impact branch) |
| `PanelHeader` | Italic caps title, 4 px gold inset edge, optional right-hand meta | panel `h2`s |
| `Chip` / `Segmented` | Uppercase condensed, gold outline + 12 % gold fill when selected, `aria-selected` / `aria-pressed` | `.chips`, toolbar buttons |
| `Button` | Primary = gold gradient with a cut edge; secondary = surface-2 + stroke; ghost; icon-only (keeps `aria-label` + `title`) | `.primary`, buttons |
| `LowerThird` | Gold hero tag + dark angled name plate; used in the player and in Studio's lower-third style | new |
| `MomentsLanes` | Labelled rows (Time, Fight, You, Ultimate, Team); events are buttons that seek | Impact markers in `impact.js` |
| `ReasonRow` | Signed points (+3 / −1 / i), sentence, ESTIMATE tag, timestamp button | `impact.js` reasons list |
| `SaveTicker` | Sticky bottom bar: “All changes saved” / “Saving…” / error + Retry, `role="status"` | settings sticky save bar |
| `ReactionButton` | Hype / GG / Clean, count, `aria-pressed` | community reactions |
| `Podium` + `StandingsTable` | Top 3 cards (1st has the gold edge) + table; your own row highlighted | community leaderboard |
| `BetaFlag` | Gold-edged notice: “Private beta — all Pro features unlocked” | account badge text |

## 6. Implementation plan (screen by screen)

Order matters. Steps 1–2 change every screen at once, and the rest can land one screen per PR.

1. **Tokens + fonts.** Add Barlow / Barlow Condensed woff2 to `renderer/fonts/`, with `@font-face` in `style.css` (CSP is
   `default-src 'self'`, so local files work). Update the tokens in §3 and set radii to 0. Run the QA suite
   (`scripts/test-shell-qa.py`) and check the screenshots: most screens should already look closer to B.
2. **Shell: sidebar → top bar** (`renderer/index.html`, `style.css`). Replace `<nav class="sidebar">` with the `TopBar`.
   Keep the `.tab` buttons, `data-tab`, `aria-current` and `aria-controls`, because `renderer.js` switches tabs with them.
   Move the account badge (`#accountBadge`) and the status pill (`#status`) into the bar. Remove the narrow-window
   rule that made the sidebar icon-only; below 1100 px, hide the tab icons and keep the labels. Studio no longer needs the sidebar-collapse rule.
3. **Clips.** Restyle `.stats` as `StatTile`s, and `.toolbar` + `.list-head` as one filter row (search, segmented scope,
   dropdowns, sort, New reel). Rebuild the card template in `renderer.js` as a `ClipCard`. The `MultikillBanner` reads
   the existing Finals count (≥2) and wipe tag, and always shows “Unverified” until detection is validated. The grid is
   3 columns at ≥ 960 px and 4 at ≥ 1500 px. The setup checklist (`details.getting-started`) becomes a gold-edged panel above the grid.
4. **Clip player + Impact Overview.** Today the player is a dialog (`#clipPlayer`), and `impact.js` (impact-overview
   branch, not merged) adds its panel there. Make it a full view with the two-column layout:
   player + `LowerThird` + transport + `MomentsLanes` + facts tiles on the left, and the Impact panel on the right (sticky,
   scrolls inside itself). Map `ImpactReport` straight across: `band` → word + 6-step scale, `confidence` →
   3-bar gauge + its reason, `headline`, `fights[0]` → enemies/allies-down card, `reasons` → `ReasonRow`s (show
   `heuristic` as ESTIMATE), `suggestions` → “Try next time” rows, and `unknowns` → the “What the analyser can’t see” disclosure.
   Every timestamp is a button that seeks to `t − 1 s`. The “Separate from the clip score” label stays.
5. **Settings.** Keep the auto-save logic from PR #68. Restyle the sections as `PanelHeader` panels in two columns (one column below
   1100 px), and replace the sticky save bar with the `SaveTicker` at the bottom. Inline field errors stay next to their field.
6. **Studio** (`renderer/studio/studio.css`, about 120 token reads). After step 1 most of it inherits the new look. On top of that: an
   italic reel title in the header, segmented format chips, the gold primary Export, a condensed-caps inspector tab
   row with the gold underline, a horizontal clip rack above the timeline, and timeline blocks with a coloured left edge per track
   and gold triangle markers for Finals. Add the `LowerThird` as a text style.
7. **Community + Leaderboard + Share** (`renderer/community.js/.css`, COMMUNITY-01 phase A). Clip of the Day hero
   (community vote, staff pick in the side panel), feed cards = `ClipCard` + `ReactionButton` row + report/block menu,
   `Podium` + `StandingsTable` with the “Not game stats” footer. The Share dialog keeps both consent checkboxes and
   Publish stays disabled until both are ticked.
8. **Sign-in / account.** Split layout: a brand panel on the left (decorative stripes, italic wordmark, three feature
   tiles) and the form on the right. Discord and Google buttons follow each provider's brand guidelines with their
   official marks (the mockup uses neutral stand-in glyphs). The Rivals username is optional and private by default.
   Local use without an account stays a first-class button.

Each step: run `npm run build`, the QA script, and screenshots at 1280 and 1600. Check keyboard-only navigation of the new
controls before merging.

## 7. Honest-data rules this design must keep

- The multikill banner always carries **“Unverified”** while Finals come from screen reading. TEAM WIPE needs
  the same, plus the wipe preflight. Remove the suffix only after detection validation ships.
- **“Best streak”** (in the approved preview, labelled “sample” in the mockup) has no data source today. Build it
  only when streaks are tracked; until then use “Most Finals in a clip” or “Best Impact”. **Owner decision.**
- Score tiles say **“Score”** with “rule score” in the tooltip. They are highlight rules, not skill.
- Leaderboards rank SixStack votes/views only, with the footer. No game-stat leaderboards (COMMUNITY-01 phase B).
- Impact keeps its confidence, its ESTIMATE tags and the “can’t see” list, in every layout.

## 8. Accessibility

- Text contrast ≥ 4.5:1 everywhere (table in §3). Control outlines ≥ 3:1 via `--stroke-strong`.
- `:focus-visible` is a 2 px gold outline with 2 px offset on every control. Clipped shapes (`--cut`) drop the clip
  while focused so the ring shows.
- Tabs and segmented controls use `aria-selected` / `aria-pressed`. Switches use `role="switch"` + `aria-checked`.
  Icon-only buttons keep `aria-label` + `title`. Moments events are real buttons with “Final at 6.2 seconds”-style names.
- Uppercase is set in CSS, never typed in the markup, so screen readers read normal words.
- Motion: only hover/press transitions (≤ 150 ms), all off under `prefers-reduced-motion`.
- Pointer targets ≥ 24 px; primary actions ≥ 36 px.

## 9. Risks

| Risk | Mitigation |
| --- | --- |
| Bundled fonts not cleared by the rights review | The Segoe UI Black / Bahnschrift fallback is already in the stack (§4). Swapping costs one `@font-face` block |
| Sidebar → top bar breaks tab logic or tests | Keep the `.tab[data-tab]` markup and ARIA. Update `scripts/test-shell-qa.py` selectors in the same PR |
| Heavy italic caps hurt readability | Limited to labels and numbers. Sentences stay sentence case in the body face (§2) |
| Angled `clip-path` hides focus rings and hover borders | Remove the clip on `:focus-visible`. Hover uses an inset shadow, not an outer border |
| Banners overclaim (“TRIPLE”) before detection is validated | The “Unverified” segment is part of the component, not optional (§7) |
| Studio (361 lines of CSS) regresses on narrow windows | Studio's ≥ 900 px rule is unchanged. Screenshot it at 960×640 (the window minimum) in QA |
| Impact panel depends on the unmerged impact-overview work | Build the layout with a static fixture first and wire `impact:` IPC when that branch merges |
| Clip player moving from a dialog to a view changes Escape/back behaviour | Escape and the breadcrumb both go back to the grid, and focus returns to the card that was opened |

## 10. Open owner decisions

1. Bundle Barlow + Barlow Condensed (OFL), or use the Windows-font fallback?
2. Fourth stat tile: drop “Best streak” for now, or track streaks?
3. Rivals username: private-only (as mocked), or optionally shown on the profile?
