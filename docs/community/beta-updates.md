# Private-beta in-app updates

The repository is public, so a beta installer is never attached to a GitHub release. The beta workflow
produces an age-encrypted artifact; the owner decrypts it and publishes the installer to the private
community server. Beta builds of the app check that server (same signed-in session and allow-list as the
Community tab) and offer **Update available**. Stable builds keep updating from the public GitHub release and
never talk to this endpoint.

## What testers see

Beta 4 and earlier require a one-time manual install of Beta 5. From Beta 5 onward, sign in to Community and use **Check for updates** in Settings.

- With a community session, the app checks 15 seconds after start and every 6 hours (or on **Check for updates**).
- A newer beta shows a banner on every tab and a card in Settings with the release notes.
- Nothing downloads or installs until the person confirms. After the confirmation the app downloads the installer
  from the server, checks its SHA-256 and size against the manifest, waits for the game / a saving clip, closes, and
  a PowerShell helper hashes the file again after the app has exited before it runs the installer silently.
- Signed out, or removed from the allow-list: no update is offered (the app says to sign in).

## Endpoints (server/src/beta-updates.ts)

| Request | Auth | Result |
|---|---|---|
| `GET /v1/beta/manifest` | community session | `{ "manifest": { version, sha256, size, notes, publishedAt } }` or `{ "manifest": null }` |
| `GET /v1/beta/installer?sha256=<hex>` | community session | the installer bytes, only while that hash is the current one (else `409`); 10 downloads per account per hour |

There is no HTTP upload. Publishing is a command on the server host, so only someone who can write the data
directory can change what testers receive.

## Publish a beta (owner)

1. Run the **Private beta artifact** workflow, download `SixStack-private-beta-N` and decrypt it with your age key
   (`age -d -i key.txt SixStack-Beta.zip.age > SixStack-Beta.zip`), then unzip it. Verify against `SHA256SUMS.txt`.
2. Copy the installer (`SixStack-Beta-Setup-<version>.exe`) to the server, e.g.
   `scp SixStack-Beta-Setup-0.5.2-beta.6.exe aurora:~/`.
3. On the server, as the user the service runs as, with the service's data directory:

   ```sh
   cd "$HOME/sixstack"
   npm run server:build
   COMMUNITY_DATA_DIR=/path/to/community-data \
     node dist-server/server/src/publish-beta.js --installer ~/SixStack-Beta-Setup-0.5.2-beta.6.exe \
     --notes "Slow-mo audio stays in sync; mic is off by default."
   ```

   The version is read from the file name, so publish the installer under the name the beta workflow gave it
   (`SixStack-Beta-Setup-0.5.2-beta.N.exe`). A renamed file, a stable `RivalsClipper-Setup-*.exe` or a version that is not
   `0.5.2-beta.N` is refused, and `--version`, if given, must match the name. The tool checks the file looks like a Windows
   executable, computes the SHA-256 and size itself, stores it as `beta-updates/installer-<sha256>.exe`, writes
   `beta-updates/manifest.json` last, and removes older installers. A version that is not newer than the published
   one is refused unless you pass `--allow-older` (rollback).
4. `--status` shows what is published; `--unpublish` withdraws it. **No restart is needed**: the service reads the
   manifest on each request, so do not restart `sixstack-community.service` for a publish.

The data directory is the one in `COMMUNITY_DATA_DIR` of `docs/community/sixstack-community.env.example`.
Files are written `0640`; run the command as the service user so the service can read them.

## Deploying this code

Rebuild (`npm run server:build`) and restart the service once to load the new routes. Until then the existing
service is unaffected and beta apps simply see "no update". `server/src/app.ts` gains two lines
(`import { registerBetaUpdates }` and `registerBetaUpdates(ctx);` after `registerPages`).
