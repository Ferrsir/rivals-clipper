/** OAuth providers (Discord, Google). Client ids/secrets come from the environment; none exist in the repo. */

export interface OAuthIdentity { subject: string; email?: string; name?: string }
export interface OAuthProvider {
  id: string;
  authorizeUrl(opts: { state: string; redirectUri: string }): string;
  exchange(opts: { code: string; redirectUri: string }): Promise<OAuthIdentity>;
}

type Fetch = typeof fetch;

async function json(res: Response, what: string): Promise<Record<string, any>> {
  if (!res.ok) throw new Error(`${what} failed (${res.status})`);
  return (await res.json()) as Record<string, any>;
}

export function discordProvider(clientId: string, clientSecret: string, f: Fetch = fetch): OAuthProvider {
  return {
    id: 'discord',
    authorizeUrl: ({ state, redirectUri }) =>
      'https://discord.com/oauth2/authorize?' + new URLSearchParams({ client_id: clientId, response_type: 'code', scope: 'identify email', redirect_uri: redirectUri, state }),
    async exchange({ code, redirectUri }) {
      const tok = await json(await f('https://discord.com/api/oauth2/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
      }), 'Discord token exchange');
      const me = await json(await f('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${tok.access_token}` } }), 'Discord profile');
      // An unverified Discord email is just a string anyone can type: it must never match the allow or admin list.
      return { subject: String(me.id), email: me.verified === true && typeof me.email === 'string' ? me.email : undefined, name: me.global_name || me.username };
    },
  };
}

export function googleProvider(clientId: string, clientSecret: string, f: Fetch = fetch): OAuthProvider {
  return {
    id: 'google',
    authorizeUrl: ({ state, redirectUri }) =>
      'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: clientId, response_type: 'code', scope: 'openid email profile', redirect_uri: redirectUri, state }),
    async exchange({ code, redirectUri }) {
      const tok = await json(await f('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
      }), 'Google token exchange');
      const me = await json(await f('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tok.access_token}` } }), 'Google profile');
      return { subject: String(me.sub), email: me.email_verified === true && typeof me.email === 'string' ? me.email : undefined, name: me.name };
    },
  };
}

/** Only providers whose credentials are configured are offered. */
export function providersFromEnv(env: NodeJS.ProcessEnv = process.env): OAuthProvider[] {
  const out: OAuthProvider[] = [];
  if (env.DISCORD_CLIENT_ID?.trim() && env.DISCORD_CLIENT_SECRET?.trim()) out.push(discordProvider(env.DISCORD_CLIENT_ID, env.DISCORD_CLIENT_SECRET));
  if (env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()) out.push(googleProvider(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET));
  return out;
}
