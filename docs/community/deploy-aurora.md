# Running the SixStack community server on Aurora (friends beta)

Nothing here is deployed or exposed. This describes how the owner would run it. Scope: COM-A1..A3 (accounts,
publish/unpublish/delete, report/block/takedown). Limited hosting by owner decision: only clips a user
explicitly shares, plus the optional off-by-default "auto-share my top X clips".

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
| `COMMUNITY_PUBLIC_URL` | Public origin as clients/browsers reach it, e.g. `https://aurora.<tailnet>.ts.net`. Used in OAuth redirect and signed URLs. | `http://127.0.0.1:PORT` |
| `COMMUNITY_HOST` / `COMMUNITY_PORT` | Bind address / port. Keep `127.0.0.1` and let Tailscale/the tunnel front it. | `127.0.0.1` / `8787` |
| `COMMUNITY_DATA_DIR` | SQLite + objects | `./community-data` |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | Discord OAuth app | unset (provider off) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth client | unset (provider off) |
| `COMMUNITY_ALLOW` | Comma list of who may sign in: `discord:<userId>`, `google:<sub>` or an email. **Set this for the friends beta.** Empty = anyone who can reach the server. | empty |
| `COMMUNITY_ADMINS` | Same format; these accounts get the staff role (takedown/suspend/report queue). Put the owner here. | empty |
| `COMMUNITY_MAX_CLIP_MB` / `COMMUNITY_MAX_CLIP_SECONDS` | Per-clip caps | 100 / 60 |
| `COMMUNITY_QUOTA_MB` / `COMMUNITY_QUOTA_CLIPS` | Per-user stored bytes / clip count | 1024 / 50 |
| `COMMUNITY_SESSION_DAYS` | Session lifetime | 30 |
| `COMMUNITY_AUTO_LIMIT_REPORTS` | Distinct reporters that auto-limit a clip pending review | 3 |

Put them in a root-only file, e.g. `~/.config/sixstack-community.env` (`chmod 600`), never in git.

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

## Reaching it: Tailscale first, tunnel later

**Friends beta (recommended):** everyone installs Tailscale and the owner shares the Aurora machine with them
(or invites them to the tailnet). Then on Aurora:

```
tailscale serve --bg --https=443 http://127.0.0.1:8787
```

`COMMUNITY_PUBLIC_URL` = the `https://<machine>.<tailnet>.ts.net` name Tailscale prints. Only tailnet members can
connect, public clip pages included, so "Public" in the beta means "visible to the friends". Do **not** use
`tailscale funnel` yet.

**Later (open beyond friends):** a Cloudflare Tunnel (`cloudflared`) or a reverse proxy to the same loopback port,
with a real hostname, an edge per-IP rate limit (the server also limits per account), and the pre-launch items
below. The server trusts no proxy headers, so per-IP limits belong at the edge.

The desktop app finds the server through `SIXSTACK_COMMUNITY_URL` (environment) or `community.json` in the app's
user data folder (`{"serverUrl": "https://..."}`). The community panel only appears in beta builds with a server
URL (or when `SIXSTACK_COMMUNITY=1`).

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

- `GET /health` → `{ok:true, schema:N}` (point an uptime check here).
- Staff API (bearer token of an admin account): `GET /v1/admin/reports`, `POST /v1/admin/reports/:id/resolve`,
  `POST /v1/admin/clips/:id/remove {reason}` (purges the file, shows the reason to the uploader),
  `POST /v1/admin/clips/:id/approve` (un-limit), `POST /v1/admin/accounts/:id/suspend|restore`. Every action is in
  the `mod_actions` table. There is no console UI yet (COM-A7).
- Hourly sweep abandons uploads never completed within 24 h and purges their bytes.
- Moderation model: the uploader approves their own post; reports from 3 distinct accounts auto-limit a clip
  (hidden from feed and pages, still visible to its owner) until the owner reviews it.

## Before anything leaves the friends circle

Terms/Privacy text and the consent wording reviewed (design §9, §13), a takedown contact, backups tested, TLS +
edge rate limits, and a decision on retention and who pays. None of this server is hardened for anonymous public
traffic yet.
