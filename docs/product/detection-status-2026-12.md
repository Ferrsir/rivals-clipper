# DETECT-01 — December 17, 2026

Hero and final-hit detection are **implemented, not finished or accuracy validated**. No real owner footage has been evaluated in this slice. The strict minimum-final-hit rule remains gated/off by default. Synthetic success is not gameplay accuracy.

## Reproduce and label

Open `tools/detection/label.html` directly in a browser. Select a local recording, pause at the first visible evidence, add final-hit/assist/death times, hero intervals, feed entries and desired clip spans. Arrow keys step 100 ms. Hero/boundary spans take two clicks. Import JSON to resume; download after each clip (there is no autosave). Video and labels never upload. Keep each downloaded `NAME.labels.json` beside `NAME.mp4`.

Run `npm run harness -- NAME.mp4 --json report.json` (multiple videos supported). Use `FFMPEG_PATH` if needed. Existing legacy kills/deaths labels still work. Version 1 requires all six arrays and streakConfig; empty means reviewed negatives, not unreviewed. Times are seconds relative to the original first frame, not epoch timestamps. Version 1 rejects --from/--for to avoid silently misaligned scoring. Set playerName to the exact visible local name; strict final proof deliberately cannot come from an inferred name.

`npm run harness -- --synthetic --json report.json` generates a one-second black video, runs the production pixel pipeline and scores a reviewed negative fixture. Unit tests additionally replay positive feed/assist observations through production fusion, and exercise OCR preprocessing/cell extraction with a fake recognizer. These establish wiring and scoring behavior, **not actual Tesseract name recognition accuracy**.

## What is measurable now

- Per clip final-hit (only kills carrying production strict proof), assist and death precision/recall/F1, false/missed timestamps, and matched screen timestamp latency (1.5 second tolerance). Empty negative clips score 1 when no event is emitted; always inspect counts.
- Emission delay from backdated event timestamp to the frame where production fusion emitted it, separately from timestamp error. Offline awaited OCR is deterministic but does not measure live processing load or dropped frames. Reports flag OCR disabled/failed.
- Own-hero accuracy in 100 ms samples across reviewed intervals, including startup unknowns and stale hero predictions. Built-in portrait coverage is Magik; other portraits are learned from local clean text. No pretrained complete hero catalog or held-out gameplay accuracy claim.
- Exact attacker/victim (and optional hero) feed match counts within tolerance. Current fusion often emits only local involvement and cannot recover every on-screen row or portrait hero; labels deliberately reveal those misses.
- Clip start/end signed errors, missed and extra clips using the production StreakTracker with the label file's settings. This is ordinary KO streak policy, including death cuts; it does not simulate strict FinalHitGate qualification, all main-process lifecycle conditions, replay-buffer availability or encoder seek/keyframe errors. Label actual exported boundaries separately when evaluating the recorder.

Do not aggregate legacy KO scores and call them final-hit accuracy. Current JSON reports per-clip results; evaluate held-out footage separately from tuning data.

## Local screen evidence beta

Set `localScreenEvidence: true` in local settings JSON to opt in; default is false, with existing readScreenText also required. No renderer setting was added during parallel UI work. The production feed OCR path writes conservative two-token, separated high-confidence name observations to `screen-evidence.jsonl` in the detector data directory. Delete that file to erase these beta records. It is separate from clip sidecars, AI prompts and sharing/export paths. It is not yet attached to Library clips; retention/rotation and a visible beta control remain future work.

`readScreenEvidence` supports calibrated rectangular name/hero text cells from scoreboard/Tab and end screens, with independent cell preprocessing and confidence filtering. Automatic screen selection/layout calibration and live scoreboard scanning are **not implemented**. Feed icons cannot be converted into hero text: those heroes stay unknown. Multiword feed names are conservatively rejected pending real frames. Synthetic frame tests check crop boundaries, confidence gating, hidden-name handling and hero canonicalization, not real OCR accuracy.

Records reuse MatchEvidenceStatus (`observed-unverified`) with a separate `sixstack:local-screen` namespace. Display names are never fabricated account IDs or provider match IDs. Hidden/anonymous/unknown text produces unknown identity, including Diamond 3+ Competitive hidden names. No recovery of hidden identities. Only pixels in the user's screen/recording: no game memory, packets, injection, private endpoints or external identity lookup. Other players' observations remain local to this user's library; no upload/sharing path is added. Overwolf is not required or enabled by this work.

## Owner footage needed

Provide 10–20 original, unedited local recordings (prefer 30–90 seconds each), with 5+ seconds before the first event and 5+ after the last. Include:

- Clear final hits, assists with someone else taking the final hit, deaths and projectile trades; multi-kill chains and gaps near the configured chain cutoff.
- Negative play/no events, Practice Range, spectator/death replay, respawn, Tab scoreboard opening/closing and end-of-match screens.
- Several own heroes/skins and hero switches; legible full feed with both names; hidden-name examples left unknown. Keep the original resolution, HUD scale/aspect, frame rate, game patch and recording settings in a companion note.

For every clip, review all visible events and label finalHits/assists/deaths at first screen evidence, ownHero intervals, all readable killFeed rows (attacker/victim and visible text heroes only), desired boundary spans and exact streakConfig. Add playerName if visible. Distinguish ambiguous footage in a note rather than invent labels; keep it out of scored intervals/files until adjudicated. Keep several clips held out before tuning. Owner should keep originals and names local; no cloud footage submission is required.

Next acceptance: run held-out clips, inspect disagreements, publish counts/precision/recall/latency by case and hero, then decide whether strict-rule acceptance is supported. There are no measured real-game rates or approved accuracy thresholds yet.

## Real-library replay fixes (December 17, 2026)

A replay of 752 auto clips from a real v0.5.x library (private; nothing from it is committed) found these data-quality problems; the cleaning is `src/main/clip-clean.ts`, applied when a sidecar is written and again when one is read (old sidecars migrate on read, the files on disk are not rewritten).

- **Hero id:** one canonical roster name ("Deadpool", "Magik"). Raw reads ("DEADPOOL", "IE NM  ND DEADPOOL") map to it; unrecognisable text becomes unknown rather than a fake hero. The `hero:` tag follows.
- **Hero-less clips:** a clip saved before the hero was read takes the hero known at save time, and a hero read later in the same match back-fills earlier hero-less clips (15 minute limit). Hero evidence is still sparse: the local reader depends on voice-line subtitles or portraits learned from clean reads.
- **Short clips:** the local recorder clamped a new clip's start to the previous clip's end ("never reach back into the previous clip"), so a kill soon after a clip lost its pre-roll (kill at or before the clip's first frame). Clips now always keep the full pre-roll; footage may overlap the previous clip. Clips that are short because of a death or round/match end are by design.
- **Assist-only clips:** with Clip assists on, an assist starts a clip; these are not false triggers.
- **Victim noise and repeats:** bot rows are snapped to `HERO-Difficulty`; human names are only trimmed. The same victim again inside 8 s, or two victim-less kills with the same timestamp, count once.
- **Ultrawide:** HUD regions are anchored to the screen edges and scale with height only; 2584x1080 and 1920x1080 produce the same detector input (unit test), checked against real frames.
