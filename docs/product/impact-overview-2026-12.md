# Impact Overview v1 — December 17, 2026

The owner's top-priority request: *"when you click on a clip and it watches it, rates the impact on the
game … a clip overview that gives suggestions and impact … different than the clip score."* For example:
was this player why a team fight was won or lost, and did they waste their ultimate?

Status: **implemented, local-only, heuristic, not validated against human ratings.** Version 0.5.1 unchanged.

## 1. What it is (and is not)

| | Clip score (`src/main/scoring.ts`) | Impact Overview (`src/main/impact/`) |
| --- | --- | --- |
| Question | How highlight-worthy is this clip? | What did *you* visibly do in the exchange, and what should you review? |
| Inputs | Live events saved with the clip, stars, AI hype | The clip video re-watched locally, plus the saved events |
| Output | One number + tags for sorting | Band + confidence + timestamped reasons + review prompts + unknowns |
| When | Every clip, at save time | On demand, when you open a clip and press **Analyse impact** |

The two never feed each other. Hero, match outcome, score, identities and AI commentary are not inputs to the model.

**Design stance (revised during review, 2026-12-18).** The first draft estimated fight wins and losses from
kill-feed counts, and flagged "wasted" ultimates. Validation showed both claims rest on signals that undercount
or can't see value (healing, saves, zoning). v1 therefore:
- never states a fight result (`result: 'unknown'`);
- treats the ultimate icon only as an *icon change*, never scored;
- scores only your own events backed by local evidence;
- phrases suggestions as timestamped **review prompts** rather than verdicts.

## 2. User flow

Library → click a clip → player opens → **Impact** panel beside the video (below it on smaller screens):

1. No result yet: an explanation and **Analyse impact**. Text reading (names in the feed) is a separate opt-in. It
   needs your player name and screen-text reading turned on in Settings. Analysis runs on this PC, shows progress
   and **Cancel**, and is refused or stops while a match, clip save or clip check is in progress.
2. Result: band (Strong / Helpful / Mixed / Costly / Not enough evidence), confidence (low or medium), and a
   headline of counts. A timeline shows your final hits, assists, deaths and unconfirmed KOs (click to seek),
   icon changes, and team/enemy feed rows.
3. **Evidence** (timestamped observations and labelled estimates), **What to review** (≤4), **What this can't see**,
   **How this was worked out**.
4. **Re-analyse**, and the optional, consented **AI commentary**.

Renderer code is isolated in `renderer/impact.js` and `renderer/impact.css`. It uses `window.impactBridge`, which
allows exactly four invoke channels plus `impact:progress`. `renderer.js` is unchanged.

## 3. Evidence extraction (`evidence.ts`, `hud-signals.ts`)

One pass over the clip at 10 fps through the production HUD mosaic, with one extra region (`ult`):

| Signal | How | Reliability on the owner's library |
| --- | --- | --- |
| Final hits | Only kills carrying strict local feed proof (`isVerifiedFinalHit`: kill-feed row id + victim), from the saved sidecar or the replay. Each feed row counts once. | Strict proof needs your exact player name. The sampled clips lacked qualifying proof (§7). |
| Unconfirmed KOs | Any other KO signal (KO list or banner). Shown, never scored. In hand-checked clips several saved "kills" were really assists: the feed had no row with the player. | — |
| Assists, deaths | Production `DetectionPipeline` (KO-list assist badge, respawn countdown / death card), merged with the saved events (±1.5 s, matched once) | As DETECT-01: unvalidated |
| Team / enemy feed rows | New: every row's name colours. Ally names ≈ (120,140,200), enemy names ≈ (220,120,110) salmon (orange scenery ≈ (150,70,25) is rejected). Scorer on the left. Rows enter at the **top** and push older rows down, so an entry is counted when a new row settles in the top slot and pushes the old top down. Light rows (yours) skipped. | Hand-checked on 3 clips: **12 of 18 entries found, none false**. It undercounts by design: simultaneous entries, look-alike rows and a top row expiring just before a new one are missed. |
| Ultimate icon | New: colour fractions in the icon box, 167 HUD units from the right and 1317 down. Charging = grey see-through plate with a white number (no saturation). Lit = the hero's saturated emblem (ready or active). Hidden = near-black. Lit → charging = an *icon change*. Its start is the ready→active change if one is seen. | Measured on Deadpool, Peni Parker and Rogue clips at 2584×1080. Stylised states (e.g. Deadpool's dimmed "E" icon) read as unknown. One 59 s clip's change was verified by eye. |
| Match bar | Fraction of samples where the production detector saw the match HUD (`hudFraction`) | — |

**Not built in v1** (each report lists these as unknowns):
- **Alive counts**: this HUD has no team portraits.
- **Fight outcome**: feed counts are incomplete.
- **Ultimate value**: the icon can't show what an ultimate achieved.
- **Opponent identities and heroes** are excluded from Impact. Opt-in local OCR may process feed names in memory.
- **Tab/end scoreboard**: no automatic layout calibration yet (DETECT-01). Damage and healing also carry policy caution (MATCH-02 §1.1).
- **Teammates' ultimates**: not visible in the HUD.

**Privacy**: Impact stores no player names. Existing clip metadata and settings are unchanged. Feed rows keep only the team colour and time. OCR runs only
on explicit opt-in, and its text stays in memory inside the production detector. Results live in the local sidecar
and do **not** trigger the clip-saved notification, so community auto-share isn't scheduled by an analysis. Clip and
sidecar paths are checked against the library folder, with real paths and no symlinked sidecars.

## 4. Impact model v1 (`model.ts`)

1. **Exchanges**: your events and in-clip feed rows within 7 s of each other. Counts are shown with
   "Outcome unknown". An exchange is *truncated* near the clip edges (2.5 s) or when feed rows were already on screen.
   "First event in this exchange" is only claimed with lead-in: start clear of the clip edge, HUD seen ≥50%, the next event
   ≥0.5 s later, and no unconfirmed KO just before it.
2. **Points**: final hit +3, assist +1.5, death −3. Everything else is information: possible trade (a final within
   3 s of a death), icon change (with finals/assists within 3 s), unconfirmed KO, exchange counts.
3. **Band**: Not enough evidence when there is no final, assist or death. Otherwise ≥6 strong, >0 helpful, <0 costly,
   0 mixed.
4. **Confidence**: medium only with ≥2 supported events, no unconfirmed KOs, HUD seen ≥75%, no notes, and an
   un-truncated exchange containing ≥2 of your events. Otherwise low. There is no "high" until validated against
   human ratings.
5. **Review prompts** (one per rule, ≤4, each timestamped):
   - Death: nearest cover, and whether a support could see you. If you traded, was there a route back?
   - Final: team position and objective pressure after the pick.
   - Assist: the angle or ability that let you focus with a teammate.
   - Icon change: who was in range, and whether it protected a teammate or opened space.
   - Unconfirmed KO: check the feed row for your name, or which allies could follow if an enemy row came just before.

## 5. Optional AI commentary (`ai-overview.ts`)

This only runs with the user's own Claude or ChatGPT account (the existing AI-tagging login), after a dialog. It
receives **event times only**: final hits, assists, deaths and possible icon changes. It gets no names, frames,
audio, video, hero, map, or free text. The prompt forbids inferring cause, results or value, guessing names, and
scoring. The reply (≤600 characters, ≤3 tips) is stored as `impact.ai`. It is shown as commentary, never changes the
band, and is discarded if the clip was re-analysed meanwhile.

## 6. Storage

Sidecar field `impact` (`src/shared/impact.ts`): `{ schema: 1, analyzer: 'local-v1', analyzedAt, evidence, report, ai? }`.
It is written through `editSidecar`, which re-reads the file and keeps unknown fields. A malformed record, or one with
a different schema or analyzer, is ignored and the panel offers a fresh analysis.

## 7. Validation so far

- Unit tests (`test/impact.test.ts`, synthetic, 17 tests):
  - ult classification and timelines (ready → active → charging, gap, flicker);
  - feed colours, light-row and scenery rejection, top-slot counting;
  - strict-proof merging (one count per feed row);
  - every model rule, including "never a fight result" and "icon never scored";
  - AI facts limited to times, no frames, reply clamping;
  - sidecar caching with unknown-field preservation and path checks,
  - zero-time events and missing feed proof,
  - a generated MP4 with an icon transition visible only in the pixels, cancellation during decode and immediate retry.
- The headless shell suite exercises the player through the production IPC handlers, checks an unrated
  result, reopens it from cache and seeks via an evidence timestamp.
- Local runner: `node dist/tools/impact-eval.js <folder> [n] [seed]`. No OCR. It prints only aggregate counts and
  writes nothing.
- Hand checks by eye on 3 private clips: feed counting (above), one icon change on a 59 s clip, and that several
  saved "kills" were assists.

### 7.1 Sample run (20 random clips, seed 11; aggregates only)

Final code (no OCR), owner's private library, 20 random clips (mostly 8–12 s, 2584×1080):

| Measure | Count |
| --- | --- |
| Strict-proof final hits | 0 (no qualifying saved proof in this sample) |
| Unconfirmed KOs | 45 |
| Assists / deaths | 2 / 1 |
| In-clip team + enemy feed rows | 28 |
| Ultimate icon changes | 1 |
| Clips with at least one review prompt | 20 |
| Bands | 17 not enough evidence · 2 helpful · 1 costly |
| Confidence | 20 low |

No event at zero received opening credit. The preceding OCR-enabled draft counted 42 kill signals,
including 29 without a nearby player feed row, and returned medium confidence on every clip.
The rerun disabled OCR to avoid reading names. The two runs exercise different inputs and do
not measure accuracy. Human-labelled events are needed to measure precision and recall.

## 8. Competitive note (public pages checked 2026-12-18)

- [RivalsVision](https://rivalsvision.com/about) links to competitive rankings, hero information,
  training and insights. Its [hero pages](https://rivalsvision.com/heroes/hela?section=stats)
  group statistics, tactics, counterplay and team combinations. These are broader contexts than
  a local fragment of one player's perspective can support.
- [Callup.gg AI Coach](https://callup.gg/ai-coach/marvel-rivals) describes sampling uploaded clips
  to review positioning, role execution and ability timing. Its review includes timestamped moments.

SixStack starts with a saved local clip, links each prompt to an observation, and keeps the
uncertainty visible alongside its own participation rules.

## 9. Limitations

- All thresholds and points are hand-set from a handful of clips by one player at one resolution (mostly 2584×1080,
  default HUD scale). Other HUD scales, colour-blind modes and patches may break the colour tests.
- Feed counting undercounts (see §3), so counts are incomplete and can also include false positives.
- Most library clips are 8–12 s and start at a kill, so exchanges are usually **truncated**. Longer pre-roll would help.
- Final hits need strict proof (your exact name), and most existing clips lack it, so impact on older clips leans on
  unconfirmed KOs and lands at "Not enough evidence" or low confidence. That is the honest result.
- What the owner asked for — "was I why the fight was won or lost, did I waste my ult" — is **not answered** in v1.
  It needs fight outcomes and ultimate value, which this evidence can't establish (see roadmap).

## 10. Roadmap

1. **Validate**: owner rates ~50 clips (band + "was the suggestion right?"). Compare and calibrate points and
   thresholds, then consider estimated fight outcomes and ultimate value, behind clear labels. Add human labels for feed rows and ult uses to the DETECT-01 label tool.
2. **Coverage**: ult icon variants per hero (stylised states), HUD-scale calibration, and longer pre-roll for impact
   (an analysis window of up to 20 s before the trigger).
3. **Scoreboard (local)**: Tab and end screen reading with calibrated cells, own row only by default.
4. **Team-level impact** (Phase B, blocked on NetEase permission per MATCH-02/COMMUNITY-01): when community clips of the
   *same fight from other perspectives* exist (same match reference plus timestamps), compare their evidence. More views could
   help check feed gaps, event order and objective changes. Overlapping views still cannot prove
   causality or complete coverage. This needs explicit consent, a way to match clips without
   player names, and separate validation before use.
