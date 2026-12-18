# Impact Overview v1 — December 17, 2026

The owner's top-priority request: *"when you click on a clip and it watches it, rates the impact on the
game … a clip overview that gives suggestions and impact … different than the clip score."* For example:
was this player why a team fight was won or lost, and did they waste their ultimate?

Status: **implemented, local-only, heuristic, not validated against human ratings.** Version 0.5.1 unchanged.

## 1. What it is (and is not)

| | Clip score (`src/main/scoring.ts`) | Impact Overview (`src/main/impact/`) |
| --- | --- | --- |
| Question | How highlight-worthy is this clip? | What effect did *you* have on the fight in it? |
| Inputs | Live events saved with the clip, stars, AI hype | The clip video re-watched locally, plus the saved events |
| Output | One number + tags for sorting | Band + confidence + timestamped reasons + suggestions + unknowns |
| When | Every clip, at save time | On demand, when you open a clip and press **Analyse impact** |

The two never feed each other: Impact does not change the score, and the score is not an input to Impact.

## 2. User flow

Library → click a clip → player opens → **Impact** panel under the video:

1. No result yet: an explanation and **Analyse impact**. Runs on this PC at roughly real time
   (measured 0.35–0.9× clip length with text reading on). It shows progress and a **Cancel** button. It is refused,
   or stops, while a match or clip save is in progress.
2. Result: the band ("Decisive / Strong / Helpful / Limited / Costly / Very costly / Not enough evidence"),
   the confidence, and a one-line headline. A timeline shows your finals, assists and deaths as markers
   you can click to seek; ultimate spans; team and enemy feed eliminations; and fights shaded won/lost.
3. **Why**: + / − bullets, each with a timestamp button. Bullets that rely on an estimate carry an
   "estimate" chip.
4. **Suggestions**: up to four concrete, timestamped coaching tips.
5. **What this can't see**: the unknowns for this clip, always shown. **How this was worked out**: the
   rule names and points behind the band.
6. **Re-analyse**, and the optional **AI overview**.

Renderer code is isolated in `renderer/impact.js` and `renderer/impact.css`. It talks to the main process
only through `window.impactBridge` (`impact:` channels). `renderer.js` is unchanged.

## 3. Evidence extraction (`evidence.ts`, `hud-signals.ts`)

One pass over the clip at 10 fps through the production HUD mosaic, with one extra region (`ult`):

| Signal | How | Reliability on the owner's library |
| --- | --- | --- |
| Your finals / assists / deaths | Production `DetectionPipeline` (KO list, feed rows with your light plate, death screen). Merged with the events saved in the sidecar (±1.5 s dedupe) | As DETECT-01: unvalidated. **Many saved "kills" are assists**: in hand-checked clips the KO list showed assists and the kill feed had no row with the player. Impact therefore cross-checks each final against a feed row that involves you. |
| Final confirmation | A light-plate feed row (yours) within −2.5 s/+2 s of the final. If the feed was readable and no such row exists, the KO counts like an assist (`ko-unconfirmed`) | Correct in the 3 clips checked by eye |
| Team and enemy eliminations | New: every feed row's name colours. Ally names ≈ (120,140,200) blue, enemy names ≈ (220,120,110) salmon. The scorer is on the left. Rows enter at the **top** and push older rows down, so entries are counted when a new row settles in the top slot. Light rows (yours) are skipped. | Hand-checked on 3 clips: **12 of 18 entries found, none false**. It undercounts by design: simultaneous entries, a top row expiring just before a new one arrives, and look-alike rows (same scorer, same name length) are missed. |
| Ultimate state | New: colour fractions in the icon box, 167 HUD units from the right and 1317 down. **Charging**: a grey plate with a white number, no saturation. **Lit** (ready or active): the hero's saturated emblem. **Hidden**: dead or menus. | Measured on Deadpool, Peni Parker and Rogue clips at 2584×1080. Stylised states such as Deadpool's dimmed "E" icon read as unknown. The icon was readable in ≥80% of frames for most clips (see §7). |
| Ultimate use | Lit → charging, with unknown or hidden spans allowed between. The start is the point where the lit icon's look changes (ready → active), if one is seen; otherwise only the end is known. Ultimate charge survives death, so lit → dead → charging = used before or at death. | The use on the longest clip was found with its start seen (verified by eye). Instant ultimates have no ready/active change, so only the end is known. |
| Died with ultimate ready | Lit 0.6 s before death and lit again after respawn = certain. Lit before death and no view after = probable. | Rule tested on synthetic timelines only |
| Hero, outcome | Production OCR (local) and sidecar | As existing |

**Not feasible / not built in v1** (stated in every report's unknowns):
- **Alive counts**: this HUD has no team portraits at the top (objective bar only), so alive counts are not
  shown. Fight results are estimated from feed counts instead.
- **Eliminated heroes**: feed portraits are icons. The existing OCR does not identify them.
- **Tab and end scoreboard** (names, K/D/A, damage, healing): automatic layout calibration doesn't exist yet
  (see DETECT-01). NetEase's policy is cautious about damage and healing "confidential data" (MATCH-02 §1.1),
  so this is deferred. If built, it will read only what is on the user's own screen and stay local.
- **Team ultimate combos** (e.g. "died 2 s before your team's combo"): teammates' ultimates aren't visible in
  the HUD. A later version could pick them up from voice-line subtitles.

**Privacy**: no player names are stored, not even yours. Feed rows keep only the team colour and time.
OCR names are used in memory by the production detector and dropped. Results stay in the local sidecar,
which community sharing does not upload.

## 4. Impact model v1 (`model.ts`)

1. **Fights**: eliminations (your confirmed finals, team feed rows, enemy feed rows, your deaths) are
   grouped when less than 7 s apart. **Result** is estimated: won if enemy down − ally down ≥ 2, lost if ≤ −2,
   otherwise even, and unclear with fewer than 2 eliminations. A fight is **truncated** if it touches
   the clip edges (2.5 s) or feed rows were already on screen at the start.
2. **Reasons and points** (hand-set, in `RULES`):
   - Final +3. Opening pick (the fight's first elimination) +5. Cleanup final (enemy already lost 3 or more and
     you lead) +1.5 (estimate). Unconfirmed KO +1.5 (estimate). Assist +1.5.
   - Death −3. First one down in a fight that wasn't won −5. A trade (your final within 3 s of your death) +1 back.
   - Ultimate: 2 or more of your finals/assists in its window +3. One of yours, or 2 or more team eliminations, +1.5.
     None −2, "possibly wasted" (estimate: zoning or a save doesn't show in the feed). When the start isn't seen,
     the window is the 6 s before the end.
   - Died with ultimate ready: −2 certain, −1 probable.
   - Won fight with your involvement: +1 (estimate).
3. **Band** from the sum: ≥9 decisive, ≥5 strong, ≥2 helpful, >−2 limited, >−5 costly, else very costly.
   **Not enough evidence** when you had no final, assist, death or ultimate use.
4. **Confidence** starts at 1. It drops when: text reading is off; the ult icon was seen in less than half the
   clip; every fight is truncated or unclear; no feed was read; the HUD was hidden; or a large estimate is used.
   **Capped at medium** until the rules are validated against human ratings.
5. **Suggestions** (rule → tip, each tied to a time):
   - Opening death → hold cover or stay near your team.
   - Untraded death → fall back toward your support earlier.
   - Died with ultimate ready → use it earlier or back off.
   - Ultimate with no eliminations → pair it with a teammate's ultimate, or wait for enemies to group up or use
     their escapes.
   - Ultimate held through a lost fight → even a defensive ultimate might have changed it.
   - Cleanup-only finals → get involved earlier.
   - Opening pick → keep looking for that angle.

## 5. Optional AI overview (`ai-overview.ts`)

This only runs if the user picked their own Claude or ChatGPT account (the existing AI-tagging login) and
accepts a dialog that explains exactly what is sent. The AI receives the structured facts and up to 3 still
frames: your first death, the first ultimate, the first fight. It never gets names, video or audio, though the
frames themselves can show names, as the dialog says. The facts are times, counts, team colours, hero, band,
reasons and unknowns. The reply (≤60-word overview, ≤3 tips) is labelled "AI commentary … does not change
the rating" and stored as `impact.ai`. It is never required.

## 6. Storage

Sidecar field `impact` (`src/shared/impact.ts`): `{ schema: 1, analyzer: 'local-v1', analyzedAt, evidence, report, ai? }`.
It is written through `editSidecar`, which keeps unknown fields. A record with a different schema or analyzer is
ignored (the panel offers a fresh analysis). Nothing else in the sidecar changes.

## 7. Validation so far

- Unit tests (`test/impact.test.ts`, synthetic): ult classification and timelines (ready → active → charging,
  through death, flicker), feed colours and row skipping, top-slot counting, every model rule, the AI-facts
  no-names check and reply clamping, and sidecar caching with unknown-field preservation.
- Local runner (`node dist/tools/impact-eval.js <folder> --n 20 --seed N`). Its output goes outside the repo and
  is never committed. Results on the owner's private library are in §7.1.
- Hand-checked by eye on 3 clips: feed counting (above), ultimate use on a 59 s clip (start and end match the icon),
  and the unconfirmed-KO rule.

### 7.1 Sample run (20 random clips, seed 11; anonymised aggregates)

RESULTS_PLACEHOLDER

## 8. Competitive note (public pages only, read 2026-12-17)

- **RivalsVision** ([site](https://rivalsvision.com/about), [X @RivalsVisionX](https://x.com/RivalsVisionX), account
  joined Nov 2026): a stats and match-analysis site in beta. Its public pages and posts describe full-match top-down replays
  with cooldowns, ults and kill feed, a win-probability curve marking where a game was decided, "damage receipts", a
  per-player "Impact" score with percentiles by role, tier lists and a trainer. Its data comes from whole matches
  (server-side match data), not from your own clip. The site's pages are script-rendered, so the details above come
  from its public posts and navigation, not a full read.
- **Callup.gg AI Coach** ([page](https://callup.gg/ai-coach/marvel-rivals)): samples frames from an uploaded clip and rates
  aim, positioning, ability use, ultimate economy and team-up synergy, with timestamped moments and one assignment.
- **RivalsCoach.app** ([page](https://rivalscoach.app/)): frame-based timestamped coaching from uploads. It says
  plainly that it doesn't review every frame.

**SixStack's difference.** It works on the clip you already have, locally, with no upload. It separates *what
was seen* from *what was estimated*, and lists what it cannot see. Fight results are never shown without
"estimated from the kill feed". We do not copy anyone's wording, UI, branding or scoring formula: band names, rules and
points are our own.

## 9. Limitations

- All thresholds and points are hand-set from a handful of clips by one player at one resolution (mostly 2584×1080,
  default HUD scale). Other HUD scales, colour-blind modes and patches may break the colour tests.
- Feed counting undercounts (see §3), so "even" fights may really be won or lost.
- Most library clips are 8–12 s and start at a kill, so fights are usually **truncated**. A team fight's win or loss
  is rarely fully inside a clip. Longer pre-roll would help.
- Final versus assist depends on DETECT-01 accuracy. The cross-check helps but needs your light feed row to be detected.

## 10. Roadmap

1. **Validate**: owner rates ~50 clips (band + "was the suggestion right?"). Compare and calibrate points and
   thresholds, then lift the confidence cap. Add human labels for feed rows and ult uses to the DETECT-01 label tool.
2. **Coverage**: ult icon variants per hero (stylised states), HUD-scale calibration, and longer pre-roll for impact
   (an analysis window of up to 20 s before the trigger).
3. **Scoreboard (local)**: Tab and end screen reading with calibrated cells, own row only by default.
4. **Team-level impact** (Phase B, blocked on NetEase permission per MATCH-02/COMMUNITY-01): when community clips of the
   *same fight from other perspectives* exist (same match reference plus timestamps), merge their evidence. Then
   alive counts become exact, every ultimate in the fight is known, and "who won the fight for the team"
   can be answered across players. This needs consented sharing of evidence (not names) and a match-association
   rule the owner has to define.
