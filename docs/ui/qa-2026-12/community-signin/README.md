# Community sign-in, account creation and feed QA (2026-12-18)

Produced by `scripts/test-community-qa.py` (`SCREENSHOT_DIR=docs/ui/qa-2026-12/community-signin python scripts/test-community-qa.py`, after `npm run build && npm run server:build`).
It drives the real `renderer/index.html` in headless Chromium at 400, 900 and 1280 px against the **real community server** (Discord and Google adapters with synthetic responses, a loopback HTTPS proxy, real ffmpeg thumbnails and an invitation list) and the **real desktop client and IPC handlers**. Electron and the OAuth browser are stubbed. Only the local server may be reached; any other request, native dialog or page error fails the run. No horizontal scrolling at any width.

| Shot | What it shows |
| --- | --- |
| `00-beta-consent` | First launch with explicit choices for saving local kill-feed names |
| `01-both-providers` | Both configured provider buttons. The main run uses Discord alone. |
| `01-welcome` | Signed-out welcome: what an account is for, shared vs stays local, "never see or store your password", Terms/Privacy links, private-beta badge, Continue with provider |
| `02-error-server-unreachable` | Server down: message + Retry, local clips unaffected |
| `03-error-not-on-allow-list` | Not on the beta list: explicit message, can retry (cancelled sign-in is also tested) |
| `04-create-account` | First-time step: display name (live validation/uniqueness), optional private game username, 13+, Terms, Privacy |
| `05`/`06` | Feed (20/page, infinite scroll to 30, hero filter, Top this week) |
| `07-clip-page` | Player, reactions, vote, comments (edit/delete/report), report/block |
| `08`–`10` | Leaderboards (not game stats), Clip of the Day + archive, My clips/share/auto-share (default 5, Unlisted) |
| `11`–`13` | Account, delete with 30-day undo, "deletion scheduled" then cancelled by signing in again |
| `browser-*`, `web-*` | The pages seen in a browser: signed-in page, not-allowed, expired link, terms and restricted landing page |
| `11-returning-user` | Returning Discord user with the renamed account and no repeated setup |
| `staff-reports-1280` | Authenticated staff console with a synthetic clip report |

The script plays a synthetic eight-second MP4 and checks the five-second voting gate. It tries to publish
with one missing consent, then shares an Unlisted two-track fixture through the desktop export path.
ffprobe verifies a single audio track in the server copy. Unpublishing and deleting remove access.
The staff test signs in, dismisses a report and signs out. The profile, certificate, browser state,
media and database are temporary. No provider or Aurora credentials are used.
