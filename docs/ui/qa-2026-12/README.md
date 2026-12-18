# SixStack shell QA audit — 2026-12-17

Scope: every screen of the production renderer (`renderer/index.html`, `renderer.js`, `renderer/studio/*`)
driven headlessly with Playwright Chromium. No shared preview browser was used. Library queries, sidecar writes and the full Studio
IPC surface run on the **production main-process modules**. `scripts/qa-backend.cjs` loads them with
Electron stubbed out, on synthetic clips in a temp folder. Capture hardware, OS dialogs, GitHub and AI providers are inert.
The fixes are covered by `scripts/test-shell-qa.py`. The existing `test-shell-accessibility.py` and `test-library-paging.py`
suites still pass.

Not established here: real Windows/Electron chrome, NVDA, physical capture/hotkeys, real OAuth or GitHub updates, real clips.
Those remain in `docs/release/acceptance.md`.

Status legend: **works**, **broken**, **dead** (does nothing useful), **misleading** (works but tells the user something untrue
or unhelpful), **placeholder**. "→ fixed" means this branch changed it, and the new suite asserts the fix.

## Summary

| Found | Count | Fixed in this branch | Remaining |
| --- | --- | --- | --- |
| Broken | 8 | 8 | 0 |
| Dead | 2 | 2 | 0 |
| Misleading | 6 | 6 | 0 |
| Placeholder | 2 | 2 | 0 |
| Open design/owner items (not defects in code paths) | 8 | – | 8 |

## Welcome / onboarding

| Control | Status | Notes |
| --- | --- | --- |
| Continue locally without AI | works | Focus starts on the title; enters the app with provider `none` |
| Sign in / Install / Use (Claude, ChatGPT) | works (IPC mocked) | A failed install/login IPC was an unhandled rejection with no feedback: **broken → fixed** (inline status) |
| Title focus ring | **misleading → fixed** | Programmatic heading focus drew a large yellow box; headings no longer show a ring (controls still do) |
| Fine print under primary button | **broken → fixed** | Negative margin made the text collide with the button; optional AI now has its own heading and spacing |

## Shell frame

| Control | Status | Notes |
| --- | --- | --- |
| Clips / Studio / Settings nav | works | `aria-current`, focus to page heading |
| Icon-only nav at ≤ 860 px (and Studio ≤ 1180 px) | **broken → fixed** | Labels were `display:none`, so the buttons had no accessible name; now visually hidden + `title` |
| Settings update dot | **broken → fixed** | No text alternative; the tab is now named “Settings (update available)” |
| Sidebar account badge | **misleading → fixed** | Static “Not signed in” read like an error for local users; now “Local mode · AI off” and opens Settings |
| Status pill / packages warning | works | Live status, encoder/detection line and error banner render from status pushes |

## Library (Clips)

| Control | Status | Notes |
| --- | --- | --- |
| Set up your first clip + Review recording settings | works | Now opens automatically on a first run with no clips |
| Stats tiles | works | 3+1 orphan tile at 900 px and coloured first letter (“**T**ie”) → 4-up / 2-up grid, accent bar |
| Search, hero/map/mode/hit/rating filters, Favorites, Clear, tag chips, Sort | works | Covered by the 201-clip paging suite |
| Match-reference filter | works | Label truncated (“All local match refere…”) → “Any match reference” |
| AI-tag untagged clips | **dead → fixed** | In local mode it only raised an alert; hidden unless an AI account is active |
| Pager First/Back/Next/Last | works | |
| Empty state (no clips / filtered / load error) | works | No-clips now names the hotkey and offers Review recording settings; filtered offers Clear filters; error keeps Try again |
| Card: Watch, Favorite, Edit title & description, Match reference | works | Existing suites |
| Card: star rating | **broken → fixed** | 17×17 px target, empty stars at 1.75:1 contrast; now ≥ 24 px and ≥ 3:1 |
| Card: Mic toggle | works | Save failures were unhandled → toast and revert |
| Card ⋯ menu | **broken → fixed** | Escape did not close it and it covered the next card’s thumbnail; Escape closes and returns focus |
| Card: Export game audio / with mic | **misleading → fixed** | No progress; failures showed raw “Error invoking remote method…” in `alert()`. Now progress and result toasts |
| Card: Tag with AI (AI accounts only) | works | Raw alert on failure → toast |
| Card: Show file | works | |
| Card: Delete | works | Failure was a raw alert → toast; success now confirmed |
| Player: close / Escape / hit markers | works | |
| Player: playback-error hint | **misleading → fixed** | “Use Show file…” referred to a control that wasn’t in the player; added Show file there |

## Settings

| Control | Status | Notes |
| --- | --- | --- |
| Library folder Change | **misleading → fixed** | A picked folder silently did nothing until Save; now says to save |
| Library folder Open | works | |
| Resolution, frame rate, game audio, mic, mic-in-reels, assists, Practice Range | works | Saved through `settings:set` |
| Only auto-clip multikills / minimum final hits | works (intentionally disabled) | Gated with an explanation; strict rule waits on DETECT-01 |
| Clip AI tagging toggle | works | Disabled with a reason when no AI account |
| Timing inputs, manual hotkey | works | Hotkey text is not validated (see open items) |
| Save settings (both buttons) | works | Feedback beside the pressed button; failure/retry covered |
| How kills are detected | **placeholder → fixed** | A one-option dropdown; removed, and saving still writes `engine: local` as before |
| In-game name, HUD scale, checks/s, read text, aspect, encoder | works | |
| Updates: Check / Update / Install anyway / Don’t install yet | works | All phases rendered; IPC failures were unhandled → toast |
| Account: Sign in / Use / Sign out | works (IPC mocked) | Failures were unhandled → handled |

## Studio

| Control | Status | Notes |
| --- | --- | --- |
| Tab before the module loads | **placeholder → fixed** | Fallback said “The studio is being built…”; now “Opening the Studio…”, and a load failure shows an error with Try again |
| Preview / Export (top bar) | **broken → fixed** | Stayed disabled after adding clips (and enabled after Undo to empty) until another full re-render |
| Make reel without AI | **dead → fixed** | Disabled CTA with the reason hidden below it; the reason now sits above the prompt |
| Make reel layout | **broken → fixed** | Disabled sticky button was 45 % transparent over the prompt text; now opaque |
| “Team wipe” clip filter | **misleading → fixed** | Wipes are unverified elsewhere in the app; now “6+ kills” |
| Reel picker, name, formats, Undo/Redo, Duplicate, Delete (confirm) | works | Production project store |
| Create reel / Clips / Music tabs, clip filters, + add, Fill with best, music buttons | works | Production handlers; AI buttons disabled without an account |
| Clip / Style / Text / Audio inspector, timeline tools | works (smoke) | |
| Width with full shell sidebar at 900–1180 px | improved | Shell sidebar collapses to icons on the Studio tab ≤ 1180 px |

## Open items (owner taste or larger slices)

1. **Product name** — decided: **SixStack** (2026-12-17). See the design doc §1 for what changed and which identifiers stay.
2. **Studio vocabulary** — decided: “Finals” in Studio and Library; accessible name “final hits”; “(unverified)” stays where detection is unverified.
3. **Studio timeline ruler** — decided: plain seconds (`0s`, `5s`, `1:05` above a minute).
4. **Minimum window size** — decided and applied: 960×640 (the Library and Settings layouts still work down to 400 px in a narrower viewport).
5. **Two Save settings buttons** — replaced by auto-save with a sticky “Saved” / error + Retry bar.
6. **Native `confirm()`** — replaced by an in-app dialog for clip delete, update install, reel delete, song removal and the upload-anyway prompt.
7. **Manual hotkey** — validated (F-key or modifier + one key; unavailable shortcuts are refused).
8. The **Snap** tool glyph (`⌖`) renders as a box with Linux fonts; Windows Segoe needs checking.

## Screenshots

`before-*.png` show defects; `after-*.png` show the shipped state at 400/900/1280/1600 px (2/3 scale, 128 colours).
They are regenerated by `SCREENSHOT_DIR=… python scripts/test-shell-qa.py`.
`owner-decisions/` holds the same screens after the owner-decision pass (SixStack wordmark, Finals wording, auto-save bar, About, plain-seconds ruler) at 400/900/1280/1600 px.
