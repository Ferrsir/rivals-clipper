# SixStack master status and executable backlog

Updated 2026-12-17. Requirements: [complete authoritative brief](master-product-brief.md).
This is an incremental code-backed gap map, building on the Dec 17 recovery audit
and [candidate lineage](../release/2026-12-17-lineage.md), not another initial audit.

## Evidence and release boundaries

- Shipping stable remains `main` / v0.5.1, base `20cd7a7`.
- This milestone starts at PR #54's committed `4142e58` plus CI playback repair
  `e52799c`; its changes remain draft,
  not released. #54 owns capture/provenance/consent/paging/updater fixes,
  local onboarding/accessibility and hosted upgrade acceptance.
- The orphan offline owner pilot `0a57154` remains separate. Its encrypted artifact
  is preserved outside Git in the owner's private local artifact directory. This
  branch does not alter that profile, binary or capture policy.
- No physical Windows/gameplay acceptance, approved complete visual redesign,
  permitted commercial game-data service, or functioning community backend has
  been established. CI and synthetic tests do not establish those facts.
- `implemented` below means an actual production code path exists; it is not a
  claim of release, real-world accuracy or owner acceptance. `partial` means some
  requested behavior exists with material missing evidence or functionality.

## Master gap matrix

| Phase / brief sections | Requirement group | Actual code and test evidence | Gap / next acceptance |
| --- | --- | --- | --- |
| 0 / 1–2, 16–20 | Vision, architecture, inventory, roadmap | Complete brief saved here; this matrix; `docs/local-mode.md`, `docs/studio-interface.md`, release acceptance docs | Keep matrix current per slice; original recovery audit reused, not rerun wholesale |
| 0 / 8, 14–15 | API, competitor, commercial AI and rights research | [Dated primary-source findings](research-2026-12-17.md) | Limited findings, not comprehensive competitor audit or commercial authorization; benchmark demand and permitted data access |
| 1 / 3 | Replay buffer, manual hotkey, event capture and recovery | `capture/local-recorder.ts`, `ts-buffer.ts`, `watchdog.ts`, `recovery.ts`, `recorder.ts`, `main.ts`; local-capture, recovery, lifecycle, resize/startup tests | Implemented with synthetic/process tests; actual game crash/alt-tab/resolution/HDR/FPS/resource measurements pending |
| 1 / 3 | Final hits vs assists, streak merging, clip boundaries and rules | `vision/fusion.ts`, `screen-detector.ts`, `streak.ts`, `highlight-rule.ts`; provenance, screen, streak and highlight-rule tests | Partial: strict minimum-hit rule remains gated pending labeled held-out precision/recall; no unsupported verified wipes; assists/ult detection not comprehensively validated |
| 1 / 3 | GPU video and configurable resolution/FPS/quality | `capture/encoder.ts`, `settings.ts`, local recorder; encoder/capture tests | Actual NVENC/AMF/CPU performance, ordinary-PC cost and audio/video sync pending |
| 1 / 3, 14 | Game/mic tracks and source controls | `audio-streams.ts`, `capture/audio-helper.ts`, native Windows audio helper, `settings.ts`; audio recovery tests | Real Discord/music isolation, mic sync, hot-plug/device changes pending; offline pilot deliberately has mic disabled |
| 1 / 3–4 | Local storage, cleanup, duplicates | Atomic sidecars in `clip-store.ts`, in-memory filesystem index in `library.ts`; tests use disposable media/sidecars | No user-facing storage quota/cleanup or duplicate-management workflow; retain originals by default |
| 1 / 4 | Browse/search/filter/rank, covers, playback, deletion and export | `library.ts`, shell renderer/preload/main IPC; disk-backed 201-clip headless suite, Library unit tests | Implemented paged production path; real library/NVDA/Windows usability still pending |
| 1 / 4 | Manual titles/descriptions, favorites, collections | **This slice:** `shared/clip-details.ts`, `main/clip-details.ts`, `sidecar-edit.ts`, `library.ts`, `clip:setDetails`/`clip:setFavorite`, Library editor/heart/filter; [contract](library-details-favorites.md); unit and disk-backed renderer tests | Titles, descriptions and favorites implemented locally. Favorites-first sort and in-dialog undo for cleared text added in LIBRARY-03. Collections, batch edit, tag editing and post-save undo remain missing; real-library/NVDA usability pending |
| 1, 5 / 4–5 | Personal match grouping | **This slice:** `shared/local-match.ts`, `main/local-match.ts`, `library.ts`, `clip:setLocalMatch`, Library editor/filter; local-match tests and disk-backed renderer workflow | Implemented local user reference only; no confirmation, participant identification, cross-user matching or uploads |
| 1 / 11 | Consumer shell, onboarding, feedback, accessibility | Existing dark shell; #54 local continuation, setup, focus/current-page/live-feedback/reduced-motion; headless shell suite. **Dec 17 design/QA pass:** [design direction + tokens/IA](../ui/sixstack-design-2026-12.md), [control-by-control QA audit](../ui/qa-2026-12/README.md) (18 defects fixed), `scripts/test-shell-qa.py` on production main-process modules | Partial: not an accepted complete redesign; product name, Studio vocabulary/timecode and window minimum need owner decisions; hardware keyboard/NVDA/scaling/real clips remain open |
| 1, 6 / 14 | Install/update, package reliability and distribution | `updater.ts`, updater tests; #54 manual higher-version NSIS upgrade workflow and receipt collector | Hosted current-head result must be checked separately; native updater handoff, signing/reputation, FFmpeg source/notices and wider redistribution remain gates |
| 2 / 3–4, 9 | Hero/event metadata and summaries | `vision/portrait.ts`, `match-state.ts`, `ai-tagger.ts`, sidecars; hero/evidence/tagger tests | Partial: metadata coverage and gameplay accuracy unmeasured; per-user AI consent does not establish commercial inference rights |
| 2 / 9 | Gameplay Impact / Content Score, summaries, recommendations | `scoring.ts` uses rule weights plus rating/AI hype; Library exposes saved rules separately from raw combined score | **Impact Overview v1 (2026-12-17, [design](impact-overview-2026-12.md))**: per-clip, on-demand local analysis (ult icon states, team-coloured kill feed, fights, band + confidence + timestamped reasons/suggestions, optional consented AI commentary), separate from the clip score, cached in sidecar `impact` (schema 1). Current scores are heuristics; distinct validated Gameplay Impact and Content scores, hero/rank normalization and consented human-rating benchmark missing |
| 3 / 10 | Timeline, trim, multiple clips, effects, text, transitions, formats and export | `studio/projects.ts`, `planner.ts`, `pipeline.ts`, `render.ts`, `formats.ts`, `renderer/studio`; FFmpeg planner/render/edit tests | Existing real implementation; no rewrite needed. Validate representative user project end-to-end and rendered quality on actual hardware |
| 3 / 10 | Gameplay framing, action/face tracking, HUD and streak preservation | `tracking.ts`, `facetrack.ts`, `feed-rows.ts`, `streaks.ts`, `clip-filter.ts`, evidence preflight; framing/evidence/streak tests | Partial heuristics and fixtures; held-out action-aware crop/HUD/last-hit/multikill quality not established |
| 3 / 10 | Beats/music, templates, montage, natural language, captions/voice/assets | `beats.ts`, `styles.ts`, `ideas.ts`, `intent.ts`, `speech.ts`, asset/music modules, Studio UI; beat/intent/speech tests | Partial; provider-dependent paths need real account acceptance, licensed assets and caption quality checks; advanced batch/branding/hooks not uniformly delivered |
| 3 / 10 | Automated rendered-video review | `studio/review.ts`, output-review tests; sampled output frames and measured duration/audio | Partial: sampled frames cannot certify motion/sound/every final hit; human playback acceptance remains required |
| 3–4 / 4, 10 | Direct publishing | `studio/publish/*` and Studio share UI; offline share tests | Integration code exists; developer credentials/platform approvals/real upload tests not established; do not confuse this with SixStack community uploads |
| 4 / 6–7 | Accounts, profiles, linked game accounts, visibility and public clips | No central product auth/profile/UGC backend in this tree; AI-provider login is a different feature | Missing; design in [community-design](community-design-2026-12.md) (Phase A COM-A2/A3); no code yet |
| 4 / 7–8 | Feed, reactions, comments, public clip pages, follows, notifications and community rankings | No working production community service; PR #51 Top Picks is an isolated synthetic experiment | Missing; no placeholder navigation; validate small consented pilot demand first |
| 4 / 6–7, 14 | Moderation, blocking/reporting, privacy, spam/security and retention | Local boundaries and independent tagging consent exist; no community safety system | Local controls partial; central upload/delete/report/block/abuse workflows required before community launch |
| 5 / 5, 8 | Canonical matches, all participants, IDs, outcomes, heroes, stats/rank/history | `MatchContext` / `match-state.ts` accept raw context; no central DB/history API or permission-backed roster pipeline | Missing reliable cross-user model; game-data permission, actual payload availability, namespace and provenance evidence required |
| 5 / 6 | Clips You're In, same-match discovery and multiple perspectives | No implemented public clip/player-presence search; this slice provides only personal local grouping | Missing; presence within a clip must be distinct from participation in its match; never infer identity from reused display names |
| 5 / 8 | Player/hero/rank leaderboards and live stats | No supported production stats service; personal Library sorting is local only | Missing; separate official/permitted data, calculated personal heuristics and community counts |
| 6 / 12–14 | Cost model, pricing, free/Pro split, ads/payments | No implemented billing/ad system; [estimated economics](economics-2026-12.md) from public prices and assumptions, not measured | Options only; estimate registered/MAU/DAU/paying separately at 100 through 1M; no finalized price, service purchases or intrusive gameplay ads |
| 6 / 13, 19 | Infrastructure, Aurora/JAGGER integration, queues/CDN/ops | Local-first Electron/file-based capture/render; this work in a SixStack project session | No approved scaled public deployment; Aurora capacity, auth, observability, backups/deletion/support and workload costs require measurement |
| 6 / 11–14, 18–20 | Public beta, onboarding, analytics, marketing, launch | Owner-only pilot and documented acceptance protocol; source changes in draft PRs | Blocked on actual Windows/user evidence, distribution/rights review and explicit launch approval; no merge/release/deploy here |

All relative implementation paths above are under `src/main/` unless qualified.
Tests are under `test/`; renderer workflow tests under `scripts/`. Broad historical
test counts are not substituted for feature-specific evidence.

## Prioritized executable backlog

| Order / ID | Phase | Next deliverable | Done when / blocker |
| --- | --- | --- | --- |
| P0 ACCEPT-01 | 1, 6 | Accept exact owner pilot on physical Windows/game hardware using `docs/release/acceptance.md` | Owner-supplied receipt + representative capture/playback/export and isolation; physical hardware/owner unavailable in this session |
| P0 DETECT-01 | 1–2 | Label consented held-out matches and Practice Range cases; report final-hit vs assist/death/trade precision/recall/latency and boundaries | Reproducible labels/evaluation, no guessed metrics; strict rule stays off until evidence supports it |
| P0 CI-01 | 1 | Finish #54 current-head Windows/Linux/manual-upgrade evidence | Parent owns #54 CI/focused browser fix; this milestone must carry its final source fix before review; native updater acceptance remains separate |
| DONE LOCAL-MATCH-01 | 1, 5 | Assign/edit/remove exact local user references and filter all clips by reference | Production sidecar write + renderer + persistence/filter/retry tests; documented provenance boundaries, no backend dependency |
| DONE LIBRARY-02 | 1, 4 | Manual title/description and favorites with search/filter | Metadata-only sidecar edits, preserved evidence/scores/media, disk-backed reload, save-error/retry and concurrency tests; no upload requirement |
| DONE LIBRARY-03 | 1, 4 | 900 px chip/Sort overlap fixed; Favorites-first sort (rating sort already existed); in-dialog undo for cleared text | Draft PR; [details](library-details-favorites.md#library-03-additions). Real-library/NVDA/Windows usability still pending |
| P1 LIBRARY-04 | 1, 4 | Collections or batch edit/tag editing; optional post-save undo | Only if owner wants them; local sidecar writes through `editSidecar`, no backend |
| P1 STUDIO-01 | 3 | One repeatable real-clips Studio acceptance project, source/plan/output quality receipt | Local authorized footage + licensed music, verify every final hit and complete streak, aspect/HUD/audio/duration; synthetic fixtures remain separate |
| PARTIAL MATCH-02 | 0, 5 | **Research delivered 2026-12-17:** [options, recommendation, spike plan](match-data-2026-12.md); disabled typed adapter `src/shared/match-evidence.ts` | Recommended: stay on local vision + user refs; GEP spike only after owner gets Overwolf whitelisting/monetization terms and a written NetEase position on third-party/identity data. No persisted import, no UI, no confirmed-match promotion built |
| P1 AUDIO-01 | 1 | Physical game-only/Discord/music/mic sync and encoder matrix | Measure drift/isolation/FPS/frame times/resources across hardware, resolution/HDR/device changes |
| P1 RIGHTS-01 | 0, 3, 6 | **Inventory delivered 2026-12-17** (`docs/release/rights-inventory.md`, `THIRD_PARTY_NOTICES.md`, `scripts/generate-license-inventory.cjs`); owner decisions pending | Owner decisions: FFmpeg GPLv3 source offer vs LGPL build; drop GPL `ffmpeg-static`; signing route (Artifact Signing vs Store vs unsigned pilot); written NetEase/Marvel position for a clip tool and marketing; bundled OFL font and icon. Windows run needed for `ffmpeg -version` and package check |
| P2 AI-01 | 0, 2–3, 6 | Compare deterministic/local/API-assisted editing on consented clips | Named model/version/license, quality and latency/cost measurements, privacy/budget controls; existing consumer login never assumed a resale backend |
| P2 SCORE-01 | 2 | Separate impact/content prototypes behind evaluation | Human-rated consented benchmark, baseline comparison/calibration and explanation of uncertainty; no arbitrary branded scores |
| PARTIAL COMMUNITY-01 | 0, 4–5 | **Design delivered 2026-12-17:** [community design](community-design-2026-12.md) splits Phase A (opt-in accounts, own-clip upload, feed, Clip of the Day, SixStack-data leaderboards, moderation, deletion; buildable now) from Phase B (Clips You're In, match pages, player stats, benchmarked impact, match review; blocked on NetEase written permission). Typed rules in `shared/community.ts` + tests, unwired | No backend/UI built. Owner decisions in the doc §13; first slice COM-A3 (publish/unpublish/delete own clip with consent + human approval) after COM-A0 gate; closed beta 2–3 testers before any wider launch |
| PARTIAL ECON-01 | 6 | Measured economics and competitor table before pricing or vendors | [Delivered as estimates](economics-2026-12.md) with `scripts/econ-model.py`: dated competitor table (several rows secondary-source), unit costs, 100–1M scenarios, three Free/Pro options. Not measured SixStack usage; owner decisions and ad/vendor quotes outstanding; expenses gated |

Next independent implementation slice is STUDIO-01 (larger; LIBRARY-04 optional);
STUDIO-01 is the next larger slice and needs authorized real footage. Both remain
useful while physical gameplay and external permissions are unavailable. No subagents were used
for this milestone. New work belongs in a new SixStack project session, per owner.

## Private beta kit (draft, 2026-12-17)

Manual Actions-only beta artifacts use an isolated app/profile/library and beta version; stable updater distribution remains separate. First-run beta consent, optional bounded redacted error capture and local feedback ZIP export are implemented. See [tester guide](../beta/tester-guide.md) and [owner checklist](../beta/owner-checklist.md). A written FFmpeg source offer is included in notices, with source retention/fulfillment required before binary sharing. Windows packaging, physical tester acceptance and source availability remain gates; no public release or hardware success is implied.
