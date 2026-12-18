# Beta code review — December 2026

Scope: SixStack `main` at `ad1c94e`, reviewed for the private beta (owner + 2–3 friends). The review went by risk: Electron shell and IPC, community client and server, updater, AI CLI spawning, beta diagnostics/feedback, then data safety, privacy and packaging. Every finding below was checked against the code and tests. None comes from assumption.

**Counts:** 0 critical · 3 high (all fixed) · 7 medium (3 fixed, 4 open) · 7 low (open).

Fixes are in this branch, with regression tests in `test/security-hardening.test.ts`, `test/community-server.test.ts` and `test/community-client.test.ts`. Line numbers refer to this branch.

## High (fixed)

### H1. App window could be navigated away while it held the privileged preload bridge
- **Where:** `src/main/main.ts:919-939` (`createWindow`). Before this fix there was no `will-navigate`, `setWindowOpenHandler` or permission handler.
- **Failure scenario:** a tester drags a downloaded `.html` file (or any file) onto the window outside a drop zone. Chromium's default action loads it in the top frame, and the same preload runs again. That page then gets `window.clipper`, `studioBridge` and `communityBridge`: it can change `settings:set` (root folder), trash clips with `clip:delete`, import arbitrary files as music, start uploads, and so on. A `target=_blank` link or `window.open` would also open a new Electron window. Electron also grants every permission request (camera, microphone, geolocation, notifications) unless a handler says otherwise.
- **Fix:** `src/main/window-guard.ts` plus the wiring in `createWindow`:
  - `will-navigate` and `will-redirect` are blocked unless the URL is the app's own `renderer/index.html`.
  - New windows are denied. `https:` links go to the system browser.
  - Permissions are limited to `clipboard-sanitized-write` and `fullscreen`, the only two the renderer uses.
  - `sandbox: true` and `webviewTag: false` are now explicit. Electron 45 already sandboxed this renderer by default, and the preload imports only `electron`, so behaviour is unchanged.
  - The Instagram login window uses its own partition and is unaffected.
- **Tests:** `security-hardening: the app window only ever shows its own page`, `main window wiring keeps navigation, popups and permissions locked down`.

### H2. Unverified Discord email could match the allow list or the admin (staff) list
- **Where:** `server/src/oauth.ts:29` (Discord), `:45` (Google). They are consumed in `server/src/app.ts:195-197` by `matches()`.
- **Failure scenario:** `docs/community/deploy-aurora.md` documents emails as valid `COMMUNITY_ALLOW` / `COMMUNITY_ADMINS` entries. Discord's `/users/@me` returns `email` even when `verified` is false. Anyone could register a Discord account with the owner's email and never verify it. Signing in would then pass the beta allow list and get `role='staff'`: takedown, suspend and the report queue. Google mapped a missing `email_verified` claim to "verified".
- **Fix:** email is used only when `verified === true` (Discord) or `email_verified === true` (Google). Otherwise only `provider:subject` entries can match.
- **Test:** `community-server: unverified provider emails never reach the allow or admin list`.

### H3. Speech tools downloaded at runtime were unpacked and executed without an integrity check
- **Where:** `src/main/studio/tools.ts` (`download`, `SpeechTools.whisper/piper`).
- **Failure scenario:** the first time someone uses subtitles or AI voices, the app downloads `whisper-bin-x64.zip` / `piper_windows_amd64.zip` from GitHub release assets, unzips them into the library and runs the `.exe` files. Release assets can be replaced upstream (maintainer error or account compromise). A swapped zip would run with the user's rights. A zip left over from a crash was also reused without any check.
- **Fix:**
  - Both zips now have a pinned SHA-256 (`TOOL_SHA256`). The hash is computed while streaming and a mismatch fails closed: the file is removed and nothing is unpacked.
  - An existing zip is reused only if it still matches.
  - whisper.cpp's pin equals GitHub's own asset digest. Piper's 2023 asset has no GitHub digest, so its value is trust-on-first-pin from the asset as published on 2026-12-17.
  - Tools already unpacked by older builds are not re-verified (see M5).
- **Test:** `security-hardening: downloaded speech tools must match their pinned checksum before they are kept`.

## Medium

### M1. Auto-share re-uploaded a clip the user had just deleted from the community — fixed
- **Where:** `src/main/community/client.ts:179-183` (`deleteShared`), `src/main/community/auto-share.ts:25-28`.
- **Failure scenario:** auto-share is on (top 3). The user deletes one auto-shared clip from the community. `deleteShared` removed the local `shared` record, so on the next `onClipsChanged` (any new clip or rating) `pickAutoShare` saw the clip as unshared and published it again under the stored consent. The user's explicit withdrawal was silently undone.
- **Fix:** `CommunitySettings.withdrawn` (sanitized, capped) records local ids deleted from the community. Auto-share treats them as handled. A later manual share clears the entry.
- **Test:** extended `community-client: auto-share … no resharing` case.

### M2. Generic `ai:ask` IPC let the renderer send any file to the AI provider, past the tagging consent — fixed
- **Where:** `src/main/main.ts` (removed `ipcMain.handle('ai:ask')`), `src/preload/preload.ts` (removed `clipper.ai.ask`).
- **Failure scenario:** `ai:ask` accepted arbitrary `imagePaths`. For Claude this adds `--add-dir <dirname>` with the `Read` tool, so any directory can be read and sent to the provider. No consent prompt or containment check applied, unlike `clip:aiTag` and `confirmTagging`. No renderer code used it. Exploiting it needs renderer script execution (CSP blocks inline script), so the risk was "unused privileged surface".
- **Fix:** the channel and the preload method are removed. Each AI feature keeps its own checks.
- **Test:** `security-hardening: the renderer has no generic AI channel …`.

### M3. Crash-log redaction missed forward-slash Windows profile paths and emails — fixed
- **Where:** `src/main/beta.ts:5-10` (`redact`).
- **Failure scenario:** renderer stack traces use `file:///C:/Users/<name>/AppData/...`. The old pattern covered only `C:\Users\…`, and `split(home)` matches only the backslash form, so the Windows username went into `recent-errors.txt` in the feedback ZIP. The AI account email (from `accountOf`) could also appear in a captured error.
- **Fix:** the pattern now matches either slash, and email addresses become `[EMAIL]`.
- **Test:** `security-hardening: crash log redaction …`.

### M4. Community server URL may be plain `http://` (bearer token and clip upload in cleartext) — open
- **Where:** `src/main/community/settings.ts:56-59` (`resolveServerUrl`), `src/shared/community.ts:134-137`.
- **Failure scenario:** the owner sets `SIXSTACK_COMMUNITY_URL=http://<lan-ip>:8787`. The session token (30-day TTL) and uploads travel unencrypted on the LAN or Wi-Fi. A Tailscale `https://….ts.net` URL, the documented setup, is fine.
- **Fix (todo):** accept only `https:` or loopback `http:` and show an explicit error otherwise. This was left alone because the parallel community session is editing this module. It is a two-line change plus a test update (`community-client` flag test uses `http://aurora:8787`).

### M5. Speech models and Piper voices come from Hugging Face `resolve/main` (mutable), and already-unpacked tools are not re-verified — open
- **Where:** `src/main/studio/tools.ts:16`, `:30`.
- **Failure scenario:** a changed model file is parsed by native whisper/piper code (a memory-safety exposure, not direct execution). Tool binaries unpacked by builds before H3 are trusted as found.
- **Fix (todo):** pin model URLs to a commit revision and add SHA-256 for the `small` model and the eight offered voices. Optionally hash `whisper-cli.exe` / `piper.exe` on first use per build.

### M6. Server rate limits are effectively global behind Tailscale serve or a reverse proxy — open
- **Where:** `server/src/app.ts:521` (`ip:${req.socket.remoteAddress}`).
- **Failure scenario:** behind `tailscale serve`, or a later Cloudflare tunnel, every request arrives from `127.0.0.1`. All testers then share one 600/min bucket: one misbehaving client throttles everyone, and real per-IP abuse limits don't exist. The per-account limit (60/min) still works for signed-in routes. `/v1/auth/start` (inserts `oauth_states`) and the signed `PUT /v1/upload` remain limited only by this shared bucket.
- **Fix (todo):** add an opt-in `COMMUNITY_TRUST_PROXY` that reads the first `X-Forwarded-For` hop. Add a small per-IP limit on `/v1/auth/start`. The docs already say per-IP limits belong at the edge, so this is acceptable for a 3-person beta.

### M7. Stable updater trusts GitHub's own digest only (no publisher signature) — open, not in beta
- **Where:** `src/main/updater.ts:97-103`, `:409`, `:111-129`.
- **Failure scenario:** the installer and its `sha256:` digest come from the same GitHub release. Anyone who can publish a release on the repo can ship a matching installer, and nothing checks Authenticode. Beta builds disable the updater completely (`main.ts` `update:*` handlers), so this does not affect the beta.
- **Fix (todo, before a public stable):** sign installers, and in the elevated helper check `Get-AuthenticodeSignature` status and signer thumbprint before running.

## Low (open)

- **L1** `server/src/storage.ts:23`: two concurrent `PUT`s to the same pending upload share one temp name (`<key>.mp4.<pid>.part`) and can interleave. `complete` re-probes the MP4, so the worst case is a rejected upload. **Fix:** add a random suffix to the temp name.
- **L2** `src/main/community/client.ts:43`: the loopback `/cb` accepts the first `ticket` from any local page. A malicious web page that guesses the port can only make sign-in fail, because PKCE stops token theft. **Fix:** check a client-generated `state` echoed through the server.
- **L3** `src/main/studio/register.ts:871`, `:848`: `studio:openExternal` opens any `https:` URL, and `studio:show` reveals any existing path. These are information or phishing aids only, reachable only from a compromised renderer.
- **L4** `src/main/ai-auth.ts:57-61`: `quoteWinArg` does not neutralise `%VAR%` inside quotes for `.cmd` shims. Only app-chosen paths (`--add-dir` of temp or library folders) reach it, so the impact is a wrong argument. Injection is not possible.
- **L5** `src/main/studio/openverse.ts:131`: with `application/octet-stream` the URL's extension is kept (up to 5 chars). A `.exe` or `.hta` could be stored in the Studio images or music folder. It is never executed by the app. **Fix:** allow-list audio and image extensions.
- **L6** `src/main/clip-store.ts:62-66`: `isClipFile` is lexical. A junction inside the clips folder lets clip actions reach files outside it. This needs local filesystem changes by the user.
- **L7** Renderer-trusted paths: `studio:music:import` file lists, project `external` sources and `settings:set` `rootFolder` all accept arbitrary paths. This is acceptable with CSP `script-src 'self'` and H1, but they are the blast radius if renderer script execution is ever found.

## Areas checked with no finding

- **Electron:** `contextIsolation: true`, `nodeIntegration: false`. The preload exposes narrow APIs plus `studio:`/`community:` prefix bridges. CSP is `default-src 'self'` with no inline script. Renderer `innerHTML` sites escape all clip and AI text (`renderer/renderer.js:243-280`). The Studio uses DOM helpers. Clip IPC goes through `isClipFile` (`main.ts` `clipOnly`, `sidecar-edit.ts`).
- **Process spawning:** every ffmpeg/CLI call uses `execFile`/`spawn` with argument arrays and no shell. drawtext text goes through `textfile=` with `expansion=none` (`render.ts:694-731`). AI prompts go over stdin.
- **Community server:**
  - PKCE S256 is enforced. Single-use state (10 min) and tickets (2 min). Loopback-only redirect. Session tokens are 32 random bytes, stored as SHA-256.
  - Signed URLs use HMAC-SHA256 with `timingSafeEqual` and expiry. Storage keys are regex-validated (no traversal).
  - Uploads are size-capped while streaming, then re-probed as MP4 with duration caps. Byte and count quotas include pending uploads.
  - All SQL is parameterised (the only interpolation is constant fragments). Admin routes check `role='staff'`.
  - Unknown fields are rejected, so no roster or other-player fields can be sent.
- **Community client:** uploads are a game-audio-only copy in a staging folder (path containment checked) that is always removed. The library original is never read for upload or deleted. Consent is re-validated against the current text version on every publish, including auto-share. The token is stored with `safeStorage` only, never in plain text.
- **Data safety:**
  - Sidecars, settings, projects, community and music index all use temp + rename. Sidecar edits re-read before writing (`sidecar-edit.ts`, `updateSidecar`).
  - Death-screen trims write a temp file and rename it. User deletes and rejected clips go to the Recycle Bin.
  - The local recorder refuses to overwrite an existing clip (`local-recorder.ts:432`). The mic-only case is padded so track 0 is always game audio, so share copies never carry the mic.
- **Privacy:** beta logging is off until consent, and turning it off deletes the log. The feedback ZIP holds text, system info and only the parts the tester opted into. The AI tag prompt carries victim heroes, not player names. Uploads carry only id, title, hero, visibility, consent and size.
- **Beta packaging:** `beta.yml` sets a separate appId, product name, installer name and shortcut. `userData` and the default library are separate. `isBetaVersion` keeps beta out of the stable installer matcher (`beta.test.ts`). The updater is disabled in beta.

## Not reviewed in depth (by design or ownership)

- Detection, the community feed and the clip view are being changed in parallel by other sessions, so only security-relevant reading was done there.
- Studio render correctness (`render.ts`, `planner.ts`, `pipeline.ts`) was read for injection and file safety only. Its correctness relies on the existing `studio-*` suites.
- Streak boundaries (`streak.ts`) were read. No defect found, and `streak.test.ts` covers the cap, death-cut and late-report windows.

## Test gaps (checklist)

- [ ] Real-Electron smoke test for H1: drop an `.html` file onto the window and assert the URL is unchanged (today only pure helpers plus a source check are tested).
- [ ] Server: rate limiting when behind a proxy (M6). Concurrent upload PUTs (L1).
- [ ] Community client: refuse non-https server URLs once M4 lands.
- [ ] Speech tools: checksum pins for models and voices (M5).
- [ ] Headless shell suites don't exercise the community panel or the beta consent and feedback dialogs end-to-end with a real main process.
