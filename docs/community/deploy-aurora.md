# SixStack private community on Aurora

The server binds to `127.0.0.1:8787`. The beta client and server default to
`https://aurora-server.tail56439f.ts.net:8443`. Port 443 belongs to T3. The owner manages TLS and
Funnel separately. Installing or testing this code does not enable Funnel.

**Keep `COMMUNITY_PUBLIC_DISCOVERY=0`.** With that default, invited members must finish account setup
before browsing the feed, comments, heroes, clip details, rankings or Clip of the Day. The web root and
archive show an invitation notice. Anonymous visitors can read the policy pages, see which providers
are configured and open the staff login screen. Responses carry a no-index header.

**Anyone with an exact share link can watch**, including people outside the beta. Both Public and Unlisted
links show the clip, display name, title, hero, Finals and aggregate counts. Comments stay inside the app.
Public clips appear in the members' feed. Unlisted clips stay out of lists and rankings. Unpublish or
delete a clip to revoke shared access. No-index directives cannot stop a recipient copying a video.
Only an explicit value of `1` enables anonymous web/API discovery of Public clips and comments.
Leave that switch off for this beta, including after upgrades.

## Provision accounts

1. Create a Discord OAuth app and register exactly
   `https://aurora-server.tail56439f.ts.net:8443/v1/auth/callback`. Use the client ID and secret for
   the authorization code flow with `identify email`. No bot or password is required.
2. Google is optional. A Web application client uses the same redirect and `openid email profile`.
   In testing mode, add Google test users separately. Leave both Google variables blank for Discord-only
   service. Only providers with both values appear.
3. Use Discord Developer Mode to copy numeric user IDs. Prefer `discord:<id>` or `google:<sub>` to
   an email. A verified provider email can also match. Provider accounts remain distinct even when
   emails match. For example, a synthetic owner and two friends would use

   ```ini
   COMMUNITY_ALLOW=discord:100000000000000001,discord:100000000000000002,friend@example.invalid
   COMMUNITY_ADMINS=discord:100000000000000001
   COMMUNITY_PUBLIC_DISCOVERY=0
   ```

4. Put the owner on **both** lists. Empty or missing `COMMUNITY_ALLOW` denies everyone, including staff.
   Restart the service after editing the environment. Removing an invitation also denies existing tokens.
   To remove staff rights, edit the admin list and restart. For immediate moderation use the console's
   Suspend action, which also hides the account's clips and revokes its sessions. Removing an invitation
   alone does not revoke already shared links.
5. In the beta app, open **Community** and choose the configured provider. After browser authorization,
   return to the app. Choose a unique 3–24 character display name, optionally enter a private Rivals
   username, confirm age 13+, accept the terms and acknowledge the privacy summary. The app does not
   automatically publish the provider's name. Sign in again with the same provider to recover the account.
   Signing in during the deletion grace period cancels deletion.

## Install the unprivileged service

Use Node 22.13+ with built-in SQLite, npm and ffmpeg. The runtime has no third-party packages.
Use a dedicated checkout at `~/sixstack`. Back up an existing data directory before starting this version.
Schema 2 ends legacy sessions and clears legacy email claims. Existing members must sign in again and
finish setup before their previous clips become visible.

```sh
cd "$HOME/sixstack"
npm ci --ignore-scripts
npm run server:build
node -e "require('node:sqlite')"
command -v ffmpeg
umask 077
mkdir -p "$HOME/.config/systemd/user" "$HOME/sixstack-community-data"
envfile="$HOME/.config/sixstack-community.env"
if [ ! -e "$envfile" ]; then
  install -m 600 docs/community/sixstack-community.env.example "$envfile"
  sed -i "s|^COMMUNITY_DATA_DIR=.*|COMMUNITY_DATA_DIR=$HOME/sixstack-community-data|" "$envfile"
  sed -i "s|^COMMUNITY_SIGNING_SECRET=.*|COMMUNITY_SIGNING_SECRET=$(openssl rand -hex 32)|" "$envfile"
fi
chmod 600 "$envfile"
unit="$HOME/.config/systemd/user/sixstack-community.service"
sed "s|^ExecStart=/usr/bin/node |ExecStart=$(command -v node) |" docs/community/sixstack-community.service > "$unit"
systemd-analyze --user verify "$unit"
```

Edit the protected environment file locally to fill the OAuth and invitation values. Never commit the
file or include it in screenshots. Set `COMMUNITY_FFMPEG` to an absolute path if the binary is outside
the service PATH. If using a version manager, regenerate the unit when moving Node. The sandboxed unit
allows writes under `~/sixstack-community-data`. Keep the directory and `ReadWritePaths` in sync.

```sh
systemctl --user daemon-reload
systemctl --user enable --now sixstack-community
# On subsequent builds or invitation changes
systemctl --user restart sixstack-community
curl -fsS http://127.0.0.1:8787/health
curl -fsS http://127.0.0.1:8787/v1/providers
curl -sS -o /dev/null -w '%{http_code}\\n' http://127.0.0.1:8787/v1/feed
```

Expect schema 3 (feed v2), the configured providers with `publicDiscovery: false` and HTTP 401. Inspect
`journalctl --user -u sixstack-community` for startup failures. Lingering must be enabled for the user
if the service should survive logout. Only the owner should expose the HTTPS endpoint after these checks
and review of the draft Terms, privacy wording and takedown process.

The local proxy must append or replace `X-Forwarded-For` with the actual client IP. Only loopback peers
are trusted and only the final valid position is used. Limits are 600 requests/min per IP and 120/min
per signed-in account with additional action limits. Keep the underlying HTTP listener on loopback.

## Operating limits

| Setting | Default and effect |
| --- | --- |
| `COMMUNITY_SIGNING_SECRET` | Required, at least 32 characters. Rotation invalidates signed media and upload URLs. |
| `COMMUNITY_HOST`, `COMMUNITY_PORT` | `127.0.0.1`, `8787` |
| `COMMUNITY_DATA_DIR` | Defaults to `./community-data`. The unit uses the absolute directory above. |
| `COMMUNITY_TOTAL_QUOTA_GB`, `COMMUNITY_QUOTA_MB`, `COMMUNITY_QUOTA_CLIPS` | 45 GB total, 5120 MB and 250 clips per member, including pending reservations. Allow extra disk for thumbnails, SQLite and backups. |
| `COMMUNITY_MAX_CLIP_SECONDS`, `COMMUNITY_MAX_CLIP_MB` | 60 seconds, 100 MB. The uploader approves their own post. |
| `COMMUNITY_UPLOADS_PER_DAY` | 20 starts per rolling 24 hours |
| `COMMUNITY_SESSION_DAYS`, `COMMUNITY_DELETION_GRACE_DAYS` | 30 days each. Shared access ends immediately on deletion. The hourly sweep purges data after the grace period. |
| `COMMUNITY_AUTO_LIMIT_REPORTS` | 3 distinct reporters hide a clip pending review |
| `COMMUNITY_VOTE_MIN_ACCOUNT_DAYS`, `COMMUNITY_COTD_MIN_VOTERS` | 3 days, 3 distinct voters. One vote per account per clip, 5 seconds watched, no self-votes. |
| `COMMUNITY_MAX_VOTES_PER_DAY`, `COMMUNITY_VOTE_VELOCITY_PER_HOUR` | 3 votes per UTC day per member, 40 per clip per hour |
| `COMMUNITY_FFMPEG` | `ffmpeg`. Since feed v2 the app uploads each clip's own cover, so thumbnails no longer depend on it; it is still the fallback for clips shared without a cover, and the hourly sweep keeps retrying clips with no thumbnail. |

The desktop beta uses the Aurora URL automatically. `SIXSTACK_COMMUNITY_URL` overrides the setting in
`community/community.json` under Electron user data. Packaged builds require HTTPS. Development builds
also accept loopback HTTP for API tests. Stable builds retain the existing explicit development override
`SIXSTACK_COMMUNITY=1` with a configured server. Auto-share starts off, top five, Unlisted. Sign-out clears
auto-share consent. Every new manual upload requires both publishing confirmations.

At `/admin`, use an invited staff account to review reports, remove or limit clips, suspend and restore
accounts, void votes, recompute a finished day, override a pick or inspect the audit log. The browser uses
a 12-hour HttpOnly, Secure (HTTPS), SameSite=Strict session. Make consistent backups of `community.sqlite`
and `objects/` together while stopped, or use the SQLite backup API and coordinate media changes.
Test restoration separately before relying on backups.

## Local verification without provider credentials

Run `npm test` for invitation, verification, moderation, ranking, consent, storage and anonymous-access
tests. For the full desktop flow, install Python Playwright with Chromium, OpenSSL, ffmpeg and ffprobe.
Run `npm run build && npm run server:build`, then `python3 scripts/test-community-qa.py`.
The harness uses temporary SQLite and media, a local TLS proxy and synthetic OAuth responses.
See [QA evidence](../ui/qa-2026-12/community-signin/README.md). This covers local operation only.
Real provider configuration, Windows browser handoff and the deployed proxy need an owner smoke test.

## Upgrading to community feed v2 (schema 3)

Deploy order (nothing here is automatic; the service is restarted by the owner):

1. Back up `community.sqlite` and `objects/` while the service is stopped (see above).
2. `git pull`, `npm ci --ignore-scripts`, `npm run server:build`, then `systemctl --user restart sixstack-community`.
   The first start applies **migration 3** in one transaction: `clips.assists` (nullable), a `likes` table, and
   `reactions.kind='clean'` rows become `gg`. No existing clip, comment, vote or view is touched.
3. `curl -fsS http://127.0.0.1:8787/health` must report `"schema":3`.
4. No new environment variables. Quotas are unchanged (45 GB total, 5 GB and 250 clips per member). Thumbnails (at most 1 MB each)
   are not counted against quota, as before.
5. Install the matching beta build on every tester PC. Older clients keep working: they just do not send assists, covers or likes.
   Clips shared with beta 4 get their thumbnail the next time their sharer opens **My clips** in the new build (the app uploads the
   local cover once). If the owner's PC no longer has a clip, the hourly ffmpeg sweep (if ffmpeg is installed) or the placeholder card is used.

New endpoints: `PUT /v1/clips/:id/thumb` (sharer only, `image/jpeg`, 1 MB), `PUT|DELETE /v1/clips/:id/like`.
Changed: clip objects gain `assists` and `hasThumb`; `stats` gains `likes` and `viewer.liked`; reactions are `hype`, `gg`, `l`.

Ranking with reactions: Top today / Top this week add each clip's reaction score to its vote weight, community Clip of the Day
adds the day's reaction score after the three-distinct-voter rule, and vote leaderboards rank by votes plus reaction score
(view leaderboards are unchanged). HYPE = +0.5, GG = +0.25, L = -0.5 (one L cancels one HYPE); a vote is worth up to 1. A reaction on
your own clip and reactions from inactive accounts never count. Likes (the heart) are social only and never affect ranking.
