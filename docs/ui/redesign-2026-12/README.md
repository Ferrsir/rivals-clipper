# SixStack Broadcast · direction B

The owner chose B from the Clips preview. The other screens extend that direction for review. This is a design handoff for a separate renderer pass.

[Open the offline prototype](b-broadcast/index.html) from a local checkout. Start with **Clips → Opening pick into a won fight**. Select a Final or a suggestion to move the playhead. Use Edit to inspect Studio, or Share to review the consent flow. The account chip opens the Community sign-in example.

Every name, statistic, capture status, event and frame is synthetic. The [fixture](shared/core.js) uses generated abstract scenes and local fonts. The prototype simulates playback, export, saving, reporting and account flows in memory. It never connects to a provider, reads the clip library or publishes media.

## Compare at 1280 × 800

| Previous shell QA | Broadcast |
| --- | --- |
| [![Previous Clips](../qa-2026-12/after-03-library-1280.png)](../qa-2026-12/after-03-library-1280.png) | [![Broadcast Clips](screens/b-library-1280.png)](screens/b-library-1280.png) |
| [![Previous Studio](../qa-2026-12/after-05-studio-1280.png)](../qa-2026-12/after-05-studio-1280.png) | [![Broadcast Studio](screens/b-studio-1280.png)](screens/b-studio-1280.png) |
| [![Previous Settings](../qa-2026-12/after-04-settings-1280.png)](../qa-2026-12/after-04-settings-1280.png) | [![Broadcast Settings](screens/b-settings-1280.png)](screens/b-settings-1280.png) |

The [earlier QA set](../qa-2026-12/README.md) predates the current brand and uses different fixtures. Compare hierarchy and space. The top bar frees the left edge for larger clips. Angled tiles and large scores help scanning, but compete with long titles. Reserve italic caps for short labels and numbers. Keep explanations, settings and consent in sentence case.

## Review every route

| Hash | 1280 × 800 | 1600 × 900 | Review focus |
| --- | --- | --- | --- |
| `#library` | [Clips](screens/b-library-1280.png) | [Clips](screens/b-library-1600.png) | Gold edge, filter summary, sample banners and score |
| `#clip` | [Impact](screens/b-clip-1280.png) | [Impact](screens/b-clip-1600.png) | Time markers, confidence, reasons, suggestions and unknowns |
| `#studio` | [Studio](screens/b-studio-1280.png) | [Studio](screens/b-studio-1600.png) | Monitor, inspector, rack and timeline |
| `#settings` | [Settings](screens/b-settings-1280.png) | [Settings](screens/b-settings-1600.png) | Capture controls and sticky save status |
| `#community` | [Feed](screens/b-community-1280.png) | [Feed](screens/b-community-1600.png) | Clip of the Day, clips and reactions |
| `#watch` | [Watch](screens/b-watch-1280.png) | [Watch](screens/b-watch-1600.png) | Featured clip and disabled vote on still frames |
| `#leaderboard` | [Rankings](screens/b-leaderboard-1280.png) | [Rankings](screens/b-leaderboard-1600.png) | Period, hero, views and votes |
| `#share` | [Share](screens/b-share-1280.png) | [Share](screens/b-share-1600.png) | Unlisted default, rights and names disclosure |
| `#signin` | [Sign in](screens/b-signin-1280.png) | [Sign in](screens/b-signin-1600.png) | Optional provider and local path |
| `#account` | [Account](screens/b-account-1280.png) | [Account](screens/b-account-1600.png) | Public display name, private username and three confirmations |

## Implementation order and components

Keep [the shell](../../../renderer/index.html), its [handlers](../../../renderer/renderer.js), and module entry points as the integration surface. Land each screen against the merged versions of [Community #73](https://github.com/Ferrsir/rivals-clipper/pull/73) and [Impact #75](https://github.com/Ferrsir/rivals-clipper/pull/75) where applicable. The HTML templates here interpolate trusted fixtures only. Production must use escaped text and existing validated IPC. Preserve [window safeguards #71](https://github.com/Ferrsir/rivals-clipper/pull/71), CSP, isolated preload, navigation restrictions and provider URL checks. Keep inline scripts, styles and mock data out of the renderer.

1. **Shell and tokens.** Move the existing navigation into a 60 px `TopBar` with 28 px gutters, a 2 px gold baseline and a 3 px active underline. Reuse [upright E](../../brand/sixstack-logo.svg) from #70 without a transform. Keep `.tab[data-tab]`, `aria-current`, `aria-controls`, page headings, real capture status, warnings and the AI account badge. Leave a mount for the conditional Community tab. At narrower widths wrap controls, keep status accessible and collapse decorative elements first.
2. **Clips.** Place four angled `StatTile` elements above a compact filter row. Bind the all-page query total, `summary.hitDetections` with an unverified label, `topHeroes` with tie handling, and **Best rule score** from `bestRuleScore`. Use a dash for missing evidence. Best streak is illustrative only. Keep all existing filters, pagination, local match references, tags, empty states and retry. Put less-used filters in a disclosure. Preserve scroll and focus across edits and filtering.
3. **Clip cards.** Use three equal columns at both reference widths, 16 px gaps and a 4 px left edge. The shallow cover is a crop of the thumbnail. Show the full frame in the player. Keep duration, `clip.score`, title, hero, map, date, a separate favorite button, ratings and the existing actions menu. Preserve [title, notes and favorite behavior](../../product/library-details-favorites.md). The gold `MomentBanner` demonstrates visual weight only. Use the current evidence labels such as “3 Finals (unverified)” and “Wipe tag (unverified)” for an explicit tag. Never infer a wipe from a count or promote assists to Finals.
4. **Player and Impact.** Expand `#clipPlayer` into a two-column dialog. Keep `#clipVideo`, its native controls, Escape, focus return and playback error state. Stack the report below the video in narrow windows. Present `MomentsLanes` beside the report and seek via existing timestamp handlers. The first sample clip has a report. Other clips demonstrate the pre-analysis state. Use #75’s local, on-demand Analyse / progress / Cancel / retry flow and busy guard during play or saves. Keep band, confidence explanation, headline, estimated fight outcome, timestamped `ReasonRow` items, suggestions, unknowns, rule details and insufficient evidence. Clip score, user stars and Impact remain independent. AI overview needs its own opt-in.
5. **Studio.** Retain `#studio-root`, the document model, keyboard shortcuts and existing export lifecycle. Restyle the project toolbar, preview, inspector tabs and scrollable clip rack around the existing tracks. Keep marker positions tied to time and reserve space for transport controls. Use the sample lower third only when the chosen style supports it. Disable unavailable actions with reasons. Test empty projects, long timelines, undo, export failure and stale exports after edits.
6. **Settings.** Reuse `PanelHeader` and two columns, stacking below 1100 px. Move `#settingsSaveStatus` and `#settingsRetry` into a sticky `SaveTicker`. Preserve validation, pending writes, error recovery, device selection, updates, About and provider panels. Keep recording, mic-in-reel and AI tagging choices separate. Show the unavailable strict multikill rule with its reason. Read values from settings, including the hotkey. A saved state requires a successful write.
7. **Community and rankings.** Apply the server feature gate before mounting. Show offline, signed-out, empty and no-winner states. Use the server’s featured source (community vote or staff pick), clip counts, hero and period filters. Feed and watch share an exclusive `ReactionButton` group with Hype, GG and Clean. Preserve comments, reporting, blocking, moderation and account controls. The server determines vote eligibility and limits. Rank clips by SixStack votes or views only. Omit movement and secondary picks when absent. Keep the [Phase A data boundary](../../product/community-design-2026-12.md).
8. **Share and identity.** Use current versioned consent copy from the bridge. Default to Unlisted, require both unchecked confirmations, then an explicit Publish action. Upload only the permitted copy with game audio, title and hero. Local references, detector data and mic stay local. Auto-share stays off by default with separate consent. Preserve visibility controls and removal of the cloud copy independently from local files.
9. **Sign-in and setup.** Keep first-run local use and optional AI setup independent from Community. Show only configured providers, use the system browser flow and keep the “Private beta — all Pro features unlocked” notice. The mock uses stand-in provider glyphs. Validate the 3–24 character display name with the server, keep the optional Rivals username private, and use the server age minimum, Terms and Privacy links. Require three separate confirmations. Account creation never enables sharing or AI.

## CSS handoff

Update the semantic variables in [style.css](../../../renderer/style.css) and point the legacy Studio aliases at them. Use a 4 px spacing scale. Keep panels square with small radii for overlays. Cut only the trailing edge of banners and stats. Remove clipping on focused primary buttons. Use a 2 px gold focus ring with a 2 px offset, 24 px minimum targets and at least 36 px primary actions.

| Token (existing → value) | Old | New | Use |
| --- | --- | --- | --- |
| `--surface-0` | `#0a0b14` | `#070912` | App background |
| `--surface-1` | `#141729` | `#0d1120` | Panels, cards (calm reading surface) |
| `--surface-2` | `#1b1f35` | `#131830` | Raised controls, stat tiles |
| `--surface-overlay` | `#181c33` | `#1b2140` | Menus, toasts, selected rows |
| `--stroke-subtle` | `#262b45` | `#20284a` | Dividers only |
| `--stroke-strong` | `#6b7396` | `#6b7396` (unchanged) | **All** input, select, switch, checkbox and empty-star outlines (`--control` in the mockup) |
| `--text-strong` | `#eef0fa` | `#f1f3fb` | Primary text |
| `--text-muted` | `#8e96b5` | `#98a1c3` | Secondary text, labels |
| `--brand` / `--focus` | `#ffc83d` | `#ffc83d` (unchanged) | Accent, focus ring |
| `--danger` | `#ff5d6c` | `#ff6b78` | Errors (higher contrast on the darker surfaces) |
| `--info` | `#5b8cff` | `#78a0ff` | Assists, confidence |
| `--radius`, `--radius-sm` | 14 / 9 px | **0** | Square panels and inputs |

Add secondary text `#c3c9e0`, decorative borders `#2d3760` and ultimate spans `#c89bff`. Keep status colors paired with text or icons. Use dark ink `#1a1200` over gold and orange. Against the lightest solid panel (`#1b2140`), muted text exceeds 6:1. Check text over real footage on a dark backing, including duration and lower thirds. Target 4.5:1 for all text and 3:1 for control boundaries.

The prototype uses system bold italic for the library and wordmark, Barlow for reading text and Barlow Condensed for labels. The local font files include [Barlow](shared/fonts/OFL-Barlow.txt) and [Barlow Condensed](shared/fonts/OFL-Barlow-Condensed.txt) SIL OFL 1.1 notices. Keep [the logo glyph notice](../../../THIRD_PARTY_NOTICES.md). For Windows, start with Segoe UI Variable, Segoe UI Black italic and Bahnschrift SemiCondensed. If shipping Barlow, include only the needed faces, update the rights inventory and package both notices.

## Verification and risks

Run [shoot.sh](shoot.sh) from a checkout with Playwright Chromium installed to regenerate all 20 PNGs. Set `CHROME` to the headless shell executable if needed. With Python Playwright installed, run `python3 check.py` here. An optional path to a local `axe.min.js` as the first argument adds automated accessibility checks to each route at each size. [The checks](check.py) exercise local interactions, dimensions, focus and consent with networking disabled.

The prototype targets 1280 × 800 and 1600 × 900. It does not establish native Windows behavior, screen-reader usability, real capture, authentication, upload, media decoding or export. In the renderer pass run the build and existing shell, accessibility, library paging, Studio, Impact and Community suites. Check keyboard order, Escape and focus return, long or missing metadata, reduced motion, 125–150% display scaling and narrow-window layouts. Watch for hidden controls under sticky bars, cropped focus rings, accidental double submission and reports left visible after switching clips.
