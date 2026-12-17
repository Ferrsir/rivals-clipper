# Local match milestone validation — 2026-12-17

Base: PR #54 candidate `e52799c3a82e808c50bd4334aad0555a42cb760d`, including
the separately owned browser selection/playback CI repair. This milestone is a
dependent draft feature, not a stable release or a change to the owner pilot.

## Delivered

- Local user match references through actual Library cards/editor/filter, preload,
  main IPC and atomic sidecar writes; exact grouping, search and paged results.
- Explicit user provenance, unchanged raw game match metadata and preserved
  scores/events/AI fields/media; no inferred identity or automatic association.
- Full authoritative product brief copied byte-for-byte, SHA-256
  `95229c52c8ff218255e93c14c5dd739ce08b3ef9a6cf4cad75a3fd8dc4dc9e03`.
  A file-specific Git whitespace attribute preserves the source's original trailing
  space without weakening whitespace checks for code or other documents.
- Master phase 0–6 gap matrix, executable backlog, design/data contract and dated
  primary-source research. New work can proceed independently of unavailable
  hardware/data without introducing a placeholder community backend.

## Reproduced checks

Locked dependencies installed with `npm ci --ignore-scripts --no-audit --no-fund`.

| Check | Result / scope |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm test` | 477 tests total: 476 passed, one Windows-only skip, zero failures; ~104s; real FFmpeg for existing render/export tests |
| Focused current-source Library/local-match tests | 13 passed after the nullable IPC-filter guard/regression assertion |
| Production Library headless suite | Passed on rebased source with Playwright default Chromium 160.0.8195.19; actual fixture playback advanced with decoded frames; 201 unique clips across nine pages plus all existing stale-response/deletion/retry/summary checks |
| New reference renderer workflow | Real disk-backed production assignment/index code across mocked Electron IPC: add two references, failed save retains input and bytes, busy controls/Escape, escaped HTML-like text, exact filter, page reload, remove one then last, preserved raw metadata/scores; zero external requests |
| Existing shell accessibility suite | Passed: local continuation with unavailable AI, keyboard setup/navigation/focus, save recovery/live feedback, disabled strict rule and reduced motion; zero external requests |
| Static checks | `node --check renderer/renderer.js`, Python syntax compile and `git diff --check` passed |
| Visual inspection | Inspected generated-fixture match-editor screenshot at 900×640; fixed input/help spacing; compact-dialog overflow assertion passes |

Full suite ran on feature source before the final nullable-filter guard; that guard
and its regression assertion were subsequently compiled and checked in the focused
13-test run and the disk-backed renderer suite. Subsequent changes were CSS/docs
and the inherited browser harness repair. No repeated whole-suite run is claimed.

Local logs: `/tmp/sixstack-master-next-tests.log` and
`/tmp/sixstack-master-next-renderer.log`. Synthetic-only screenshots:
`/tmp/sixstack-master-next-screenshots/`. These are ephemeral diagnostics, not user
footage or production benchmark data. Reproduce with the checked-in tests.

## Limitations and next work

CI for this exact draft head is separate from local checks and must be observed
after push. Parent session owns #54's existing CI watch; this session does not
duplicate it. No physical Windows, game capture, real match/player association,
account/provider, public upload, signing/license, owner UX or release acceptance
has been established here. No measured performance improvement is claimed.

Next independent slice: LIBRARY-02 (manual title/description and favorites with
metadata-only writes). ACCEPT-01/DETECT-01/AUDIO-01 still need actual hardware and
consented representative gameplay. MATCH-02 needs permitted observed evidence;
this local grouping field cannot substitute for it. Commercial inference, community
and pricing decisions remain gated as documented in `master-status.md`.

No subagents, merge, release, deployment, expenses, third-party messages, user
footage upload, pilot decryption or global account switch occurred.

## LIBRARY-02 (titles, descriptions, favorites)

Dependent draft on the local-match head `603d486`. Contract and behavior:
[library-details-favorites.md](library-details-favorites.md). Exact-head checks are
recorded in the PR description; CI for that head is observed separately.
Synthetic fixtures only; no gameplay, real-library or Windows acceptance is claimed.

## LIBRARY-03 (Library polish)

Draft on main `477f9a7`. Details: [library-details-favorites.md](library-details-favorites.md#library-03-additions).
Local checks: `npm run typecheck`, `npm run build`, focused `test/library.test.ts`,
`scripts/test-library-paging.py` (headless Chromium, synthetic disk fixtures, playback
assertions retained, header layout verified at 400/900/1280/1600 px and shown to fail on the
pre-fix CSS) and one full `npm test`. Synthetic fixtures only; CI for the pushed head is
observed separately. package.json stays 0.5.1.
