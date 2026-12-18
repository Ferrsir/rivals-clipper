# Running the SixStack community server on Aurora (friends beta)

Nothing here is deployed or exposed by the repository: this describes how the owner runs it. Scope: COM-A1..A9
(accounts and first-time account creation, publish/unpublish/delete, feed, views, reactions, comments, up-votes,
Clip of the Day, community clip leaderboards, report/block/takedown, staff web console, thumbnails). Limited
hosting by owner decision: only clips a user explicitly shares, plus the optional off-by-default "auto-share my
top X clips" (default X = 5, Unlisted).

## Owner decisions applied as defaults (2026-12-17)

| Decision | Where it lives | Default |
| --- | --- | --- |
| Storage | `COMMUNITY_TOTAL_QUOTA_GB` / `COMMUNITY_QUOTA_MB` | **45 GB total**, **5 GB per user** (uploads past either are refused: `server_full` / `quota_exceeded`) |
| Auto-share | desktop `DEFAULT_AUTO_SHARE` | off, top **5**, **Unlisted** |
| Shared clip length | `COMMUNITY_MAX_CLIP_SECONDS` (+ desktop check) | **60 s** |
| Account deletion | `COMMUNITY_DELETION_GRACE_DAYS` | clips hidden at once, **30-day grace** (signing in again cancels), then erased by the hourly sweep |
| Approval | server | the uploader self-approves; staff can limit/remove (no pre-approval queue) |
| Sign-in | Discord or Google only | no passwords exist anywhere in SixStack |
| Audience | `COMMUNITY_ALLOW` | owner + friends; anyone else is told they are "not on the private beta list" |

## What it is

`server/`: one Node process, **no npm dependencies** (`node:http`, `node:sqlite`, `node:crypto`). Needs
**Node 22.13+** (built-in SQLite). State lives in one directory (`COMMUNITY_DATA_DIR`): `community.sqlite`
(+WAL) and `objects/*.mp4` (local-disk object storage). Clips are served only through short-lived HMAC-signed
URLs; deleting a clip, removing it as staff, or deleting an account unlinks the file immediately.

```
npm ci && npm run server:build        # produces dist-server/
node dist-server/server/src/main.js   # reads the environment below
```

## Environment (all secrets stay out of the repo)

| Variable | Meaning | Default |
| --- | --- | --- |
| `COMMUNITY_SIGNING_SECRET` | **Required**, 32+ chars (`openssl rand -hex 32`). Signs upload/media URLs. Rotating it invalidates live links only. | none |
| `COMMUNITY_PUBLIC_URL` | Public origin as clients/browsers reach it. **Owner's hosting: `https://aurora-server.tail56439f.ts.net:8443`** (Tailscale Funnel). Used in OAuth redirect and signed URLs. Desktop clients refuse a non-https server URL (plain http only for localhost). | `http://127.0.0.1:PORT` |
| `COMMUNITY_HOST` / `COMMUNITY_PORT` | Bind address / port. Keep `127.0.0.1` and let Tailscale/the tunnel front it. | `127.0.0.1` / `8787` |
| `COMMUNITY_DATA_DIR` | SQLite + objects | `./community-data` |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | Discord OAuth app | unset (provider off) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth client | unset (provider off) |
| `COMMUNITY_ALLOW` | Comma list of who may sign in: `discord:<userId>`, `google:<sub>` or an email. **Set this for the friends beta.** Empty = anyone who can reach the server. | empty |
| `COMMUNITY_ADMINS` | Same format; these accounts get the staff role (takedown/suspend/report queue). Put the owner here. | empty |
| `COMMUNITY_MAX_CLIP_MB` / `COMMUNITY_MAX_CLIP_SECONDS` | Per-clip caps | 100 / 60 |
| `COMMUNITY_QUOTA_MB` / `COMMUNITY_QUOTA_CLIPS` | Per-user stored bytes / clip count | 5120 / 250 |
| `COMMUNITY_TOTAL_QUOTA_GB` | All users together | 45 |
| `COMMUNITY_UPLOADS_PER_DAY` | Uploads one account may start per 24 h | 20 |
| `COMMUNITY_DELETION_GRACE_DAYS` | Undo window after "Delete account" | 30 |
| `COMMUNITY_FFMPEG` | ffmpeg binary for server thumbnails (`apt install ffmpeg`). Missing = a generated placeholder card is shown instead | `ffmpeg` on PATH |
| `COMMUNITY_VOTE_MIN_ACCOUNT_DAYS` | Voter account age before a vote counts for Clip of the Day (weight ramps to full at 14 days) | 3 |
| `COMMUNITY_COTD_MIN_VOTERS` / `COMMUNITY_MAX_VOTES_PER_DAY` | Distinct voters a winner needs / counted votes one account may cast per UTC day | 3 / 3 |
| `COMMUNITY_VOTE_VELOCITY_PER_HOUR` | Votes beyond this per clip per hour stop counting | 40 |
| `COMMUNITY_SESSION_DAYS` | Session lifetime | 30 |
| `COMMUNITY_AUTO_LIMIT_REPORTS` | Distinct reporters that auto-limit a clip pending review | 3 |

A commented template is in `docs/community/sixstack-community.env.example`. Put them in a root-only file, e.g. `~/.config/sixstack-community.env` (`chmod 600`), never in git.

## Unprivileged user service (systemd --user)

`~/.config/systemd/user/sixstack-community.service`:

```ini
[Unit]
Description=SixStack community server (friends beta)
After=network-online.target

[Service]
WorkingDirectory=%h/sixstack
EnvironmentFile=%h/.config/sixstack-community.env
ExecStart=/usr/bin/node dist-server/server/src/main.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=%h/sixstack-community-data
PrivateTmp=true

[Install]
WantedBy=default.target
```

```
systemctl --user daemon-reload && systemctl --user enable --now sixstack-community
loginctl enable-linger "$USER"        # keep it running after logout
```

No root, no open ports on the LAN (binds loopback).

## Reaching it: Tailscale Funnel on port 8443 (owner decision)

Port 443 on the Aurora machine is taken by T3 (tailnet-only), so the community server uses Funnel's second
port. **Not run by this repo; the owner (or the parent session after approval) runs it on Aurora:**

```
tailscale funnel --bg --https=8443 http://127.0.0.1:8787     # public: anyone with the URL can reach it
tailscale funnel status                                       # confirm, and  tailscale funnel --https=8443 off  to stop
```

`COMMUNITY_PUBLIC_URL=https://aurora-server.tail56439f.ts.net:8443` and the OAuth redirect URI is
`https://aurora-server.tail56439f.ts.net:8443/v1/auth/callback`. Funnel is public, so "Public" clips and the
read-only web pages (`/`, `/c/<id>`, `/cotd`) are world-readable; sign-in is still limited to `COMMUNITY_ALLOW`
(owner + friends) and the desktop app only talks https to this URL. Keep the server bound to `127.0.0.1`.

**Client IPs.** Behind Funnel every connection arrives from loopback. The server therefore reads the address the
proxy appended to `X-Forwarded-For` (the last entry) **only when the TCP peer is loopback**; from any other peer
the header is ignored. Per-IP limits (600 requests/min) and anonymous page-view dedupe use that address, and
signed-in requests are additionally limited per account (120/min), so one noisy visitor no longer shares a bucket
with everyone. Do not expose the port on a non-loopback interface without a proxy that sets the header itself.

Fallback for friends only: `tailscale serve --bg --https=443 http://127.0.0.1:8787` keeps it tailnet-only.
Later (open beyond friends): a Cloudflare Tunnel or reverse proxy to the same loopback port plus an edge rate
limit, and the pre-launch items below.

The desktop app finds the server through `SIXSTACK_COMMUNITY_URL` (environment) or `community.json` in the app's
user data folder (`{"serverUrl": "https://..."}`). The Community tab only appears in beta builds with a server
URL (or when `SIXSTACK_COMMUNITY=1`). The URL must be `https://` (plain `http://` is accepted only for
`localhost`/`127.0.0.1`, because it carries the 30-day login token and uploads).

## Deploy checklist (after the owner approves public access)

1. On Aurora: `git clone`/pull this repo to `~/sixstack`, `npm ci && npm run server:build`, `sudo apt install ffmpeg` if missing (thumbnails).
2. Create the Discord (and optionally Google) OAuth app with the redirect URI above; fill `~/.config/sixstack-community.env` from `docs/community/sixstack-community.env.example` (`chmod 600`), set `COMMUNITY_ALLOW` and `COMMUNITY_ADMINS`.
3. Install `docs/community/sixstack-community.service` as a user unit, `systemctl --user enable --now sixstack-community`, `loginctl enable-linger "$USER"`.
4. Check `curl http://127.0.0.1:8787/health` → `{"ok":true,"schema":2}`.
5. Only then (public exposure): `tailscale funnel --bg --https=8443 http://127.0.0.1:8787`, open `/admin`, sign in, and set the desktop beta's `SIXSTACK_COMMUNITY_URL` (or `community.json`) to the https URL.

## What the owner must create

1. **Discord app**: <https://discord.com/developers/applications> → New Application → OAuth2. Add redirect
   `<COMMUNITY_PUBLIC_URL>/v1/auth/callback`. Copy Client ID/Secret into the env file. Scopes used: `identify email`.
2. **Google OAuth client** (optional): Google Cloud console → APIs & Services → Credentials → OAuth client ID
   (type *Web application*), same redirect URI. Consent screen in *Testing* mode with your friends listed as test
   users is enough for the beta. Scopes: `openid email profile`.
3. Find each friend's Discord user id (Developer Mode → right-click → Copy User ID) or email and list them in
   `COMMUNITY_ALLOW`; put yours in `COMMUNITY_ADMINS`.
4. A data directory with enough disk (a 30 s clip is about 20 MB; quota is 1 GB per user by default) and a backup
   of `COMMUNITY_DATA_DIR` (`sqlite3 community.sqlite ".backup ..."` plus `objects/`). The restore drill from
   the design doc (COM-A1) is still to do.

## Operating it

- `GET /health` → `{ok:true, schema:N}` (point an uptime check here; schema is 2 for this release).
- **Staff console (web): `<COMMUNITY_PUBLIC_URL>/admin`.** Sign in with the same Discord/Google account listed in
  `COMMUNITY_ADMINS` (a normal OAuth round trip that ends in an HttpOnly, SameSite=Strict cookie; every console
  request also sends a custom header, so other sites cannot ride the cookie). It shows: overview (accounts, clips,
  storage used vs. the 45 GB cap, open reports, vote-velocity alerts), the report queue (dismiss / remove clip /
  remove comment / suspend), clips (limit, approve, remove with a reason shown to the uploader, disqualify from
  Clip of the Day, void votes), accounts (suspend/restore), Clip of the Day (set/clear the staff pick, recompute a
  closed day after voiding votes, archive) and the audit log (`mod_actions`).
- Staff API (same data, bearer token of an admin account): `GET /v1/admin/{overview,reports,clips,accounts,audit,cotd}`,
  `POST /v1/admin/reports/:id/resolve`, `…/clips/:id/{remove,limit,approve,disqualify}`, `…/comments/:id/remove`,
  `…/accounts/:id/{suspend,restore}`, `…/votes/void`, `…/cotd`, `…/cotd/:day/recompute`. Every action is in `mod_actions`.
- Hourly sweep: abandons uploads never completed within 24 h, expires sessions, **finishes account deletions whose
  30 days are up** (clips, comments, votes, views, consents erased; the row is kept as an anonymous tombstone),
  freezes finished Clip-of-the-Day days, and makes thumbnails for clips that lack one.
- Moderation model: the uploader approves their own post; reports from 3 distinct accounts auto-limit a clip
  (hidden from feed and pages, still visible to its owner) until staff review it. Comments can be reported too.
- Clip of the Day: one community-voted clip per UTC day, frozen by the sweep shortly after midnight (also computed
  lazily when someone asks for a finished day) plus an optional staff pick that overrides it; community totals are
  hidden until the day closes. Rules: no self-votes, voters must watch 5 s, account age ≥ 3 days (weight ramps to
  full at 14 days), one vote per clip, 3 counted votes per voter per UTC day, ≥ 3 distinct voters, per-clip hourly
  velocity cap, staff can void votes and disqualify a clip, then recompute.
- Backups: `sqlite3 community.sqlite ".backup …"` plus `objects/` (videos `*.mp4`, thumbnails `*.jpg`).

## Before anything leaves the friends circle

Terms/Privacy text and the consent wording reviewed (design §9, §13), a takedown contact, backups tested, TLS +
edge rate limits, and a decision on retention and who pays. None of this server is hardened for anonymous public
traffic yet.
