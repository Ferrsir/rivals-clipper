/** Staff API + web console: reports, takedowns, suspensions, Clip of the Day override, audit log (COM-A7). */
import { ApiError, DAY, dayKey, sha, type AppCtx, type Row } from './kit';
import { renderAdminShell } from './page';
import type { Social } from './social';
import { ADMIN_JS } from './admin-ui';

export function registerAdmin(c0: AppCtx, o: { providers: string[]; social: Social }) {
  const { q, add, now, readJson, exact, str, audit, purgeClip, config, htmlOut } = c0;
  const { social } = o;

  // ---------- web console shell ----------
  add('GET', '/admin', 'none', (c) => htmlOut(c.res, 200, renderAdminShell()));
  add('GET', '/admin/app.js', 'none', (c) => {
    c.res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(ADMIN_JS);
  });
  add('POST', '/admin/logout', 'none', (c) => {
    const tok = /(?:^|;\s*)sixstack_admin=([\w-]+)/.exec(String(c.req.headers.cookie ?? ''))?.[1];
    if (c.req.headers['x-sixstack-admin'] !== '1') throw new ApiError(403, 'forbidden', 'Missing header.');
    if (tok) q.run('DELETE FROM sessions WHERE token_hash=?', sha(tok));
    c.res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sixstack_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0', 'cache-control': 'no-store' }).end('{"ok":true}');
  });
  add('GET', '/v1/admin/me', 'admin', (c) => ({ id: c.account!.id, displayName: c.account!.display_name, providers: o.providers }));

  // ---------- overview ----------
  add('GET', '/v1/admin/overview', 'admin', () => {
    const one = (sql: string, ...a: any[]) => (q.get(sql, ...a) as Row).n as number;
    const bytes = (q.get(`SELECT COALESCE(SUM(size_bytes),0) b FROM clips WHERE upload_state IN ('pending','ready')`) as Row).b as number;
    return {
      accounts: one(`SELECT COUNT(*) n FROM accounts WHERE status='active'`),
      pendingDeletion: one(`SELECT COUNT(*) n FROM accounts WHERE status='pending_deletion'`),
      suspended: one(`SELECT COUNT(*) n FROM accounts WHERE status='suspended'`),
      clips: one(`SELECT COUNT(*) n FROM clips WHERE upload_state='ready'`),
      limitedClips: one(`SELECT COUNT(*) n FROM clips WHERE moderation='limited' AND upload_state='ready'`),
      openReports: one(`SELECT COUNT(*) n FROM reports WHERE state='open'`),
      comments: one('SELECT COUNT(*) n FROM comments'),
      votesToday: one('SELECT COUNT(*) n FROM votes WHERE at >= ?', now() - DAY),
      storage: { usedBytes: bytes, totalBytes: config.totalQuotaBytes, perUserBytes: config.quotaBytes },
      velocityFlags: social.velocityFlags(),
    };
  });

  // ---------- reports ----------
  add('GET', '/v1/admin/reports', 'admin', (c) => {
    const reports = q.all(`SELECT * FROM reports WHERE state=? ORDER BY created_at LIMIT 200`, c.url.searchParams.get('state') ?? 'open').map((r) => {
      let target: Row = {};
      if (r.target_type === 'clip') { const k = q.get('SELECT title, owner_id, moderation, upload_state FROM clips WHERE id=?', r.target_id); if (k) target = { title: k.title, owner: c0.ownerName(k.owner_id), ownerId: k.owner_id, moderation: k.moderation, state: k.upload_state }; }
      else if (r.target_type === 'comment') { const k = q.get('SELECT body, account_id, clip_id FROM comments WHERE id=?', r.target_id); target = k ? { body: k.body, author: c0.ownerName(k.account_id), authorId: k.account_id, clipId: k.clip_id } : { gone: true }; }
      else target = { owner: c0.ownerName(r.target_id), ownerId: r.target_id };
      return { ...r, reporter: c0.ownerName(r.reporter_id), target };
    });
    return { reports };
  });
  add('POST', '/v1/admin/reports/:id/resolve', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['state'], ['state']);
    if (b.state !== 'actioned' && b.state !== 'dismissed') throw new ApiError(400, 'bad_state', 'state must be actioned or dismissed.');
    const r = q.run('UPDATE reports SET state=?, handled_by=?, handled_at=? WHERE id=?', b.state, c.account!.id, now(), c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'Report not found.');
    audit(c.account!.id, 'report', c.params[0], b.state);
    return { ok: true };
  });

  // ---------- clips ----------
  add('GET', '/v1/admin/clips', 'admin', (c) => {
    const filter = c.url.searchParams.get('filter') ?? 'recent';
    const term = (c.url.searchParams.get('q') ?? '').slice(0, 60);
    const where = filter === 'limited' ? `c.moderation='limited'` : filter === 'removed' ? `c.moderation='removed'` : `c.upload_state='ready'`;
    const rows = q.all(`SELECT c.id, c.title, c.hero, c.visibility, c.moderation, c.moderation_reason, c.upload_state, c.owner_id, c.created_at, c.size_bytes, c.cotd_blocked,
      (SELECT COUNT(*) FROM reports r WHERE r.target_type='clip' AND r.target_id=c.id AND r.state='open') reports
      FROM clips c WHERE ${where} ${term ? `AND (c.title LIKE ? ESCAPE '\\' OR c.id=?)` : ''} ORDER BY c.created_at DESC LIMIT 100`,
      ...(term ? [`%${term.replace(/[%_\\]/g, '\\$&')}%`, term] : []));
    return { clips: rows.map((r) => ({ ...r, owner: c0.ownerName(r.owner_id), title: r.upload_state === 'deleted' ? '(removed)' : r.title })) };
  });
  add('POST', '/v1/admin/clips/:id/remove', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['reason'], ['reason']);
    const reason = str(b.reason, 'reason', 300, 1);
    if (!q.get('SELECT 1 x FROM clips WHERE id=?', c.params[0])) throw new ApiError(404, 'not_found', 'Clip not found.');
    purgeClip(c.params[0], { removed: reason }); // takedown purges the stored copy too
    audit(c.account!.id, 'clip', c.params[0], 'remove', reason);
    return { ok: true };
  });
  add('POST', '/v1/admin/clips/:id/limit', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['reason'], ['reason']);
    const r = q.run(`UPDATE clips SET moderation='limited', moderation_reason=? WHERE id=? AND moderation='approved'`, str(b.reason, 'reason', 300, 1), c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'No approved clip with that id.');
    audit(c.account!.id, 'clip', c.params[0], 'limit', b.reason);
    return { ok: true };
  });
  add('POST', '/v1/admin/clips/:id/approve', 'admin', (c) => {
    const r = q.run(`UPDATE clips SET moderation='approved', moderation_reason=NULL WHERE id=? AND moderation='limited'`, c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'No limited clip with that id.');
    audit(c.account!.id, 'clip', c.params[0], 'approve');
    return { ok: true };
  });
  add('POST', '/v1/admin/clips/:id/disqualify', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['on']);
    const on = b.on !== false;
    if (!q.run('UPDATE clips SET cotd_blocked=? WHERE id=?', on ? 1 : 0, c.params[0]).changes) throw new ApiError(404, 'not_found', 'Clip not found.');
    audit(c.account!.id, 'clip', c.params[0], on ? 'cotd-disqualify' : 'cotd-requalify');
    return { ok: true };
  });

  // ---------- comments ----------
  add('POST', '/v1/admin/comments/:id/remove', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['reason']);
    if (!q.run('DELETE FROM comments WHERE id=?', c.params[0]).changes) throw new ApiError(404, 'not_found', 'Comment not found.');
    audit(c.account!.id, 'comment', c.params[0], 'remove-comment', typeof b.reason === 'string' ? b.reason.slice(0, 300) : undefined);
    return { ok: true };
  });

  // ---------- accounts ----------
  add('GET', '/v1/admin/accounts', 'admin', (c) => {
    const term = (c.url.searchParams.get('q') ?? '').slice(0, 40).toLowerCase();
    const rows = q.all(`SELECT id, display_name, provider, status, role, created_at, delete_after,
      (SELECT COUNT(*) FROM clips k WHERE k.owner_id=accounts.id AND k.upload_state='ready') clips FROM accounts
      WHERE status != 'deleted' ${term ? `AND (display_name_ci LIKE ? ESCAPE '\\' OR id=?)` : ''} ORDER BY created_at DESC LIMIT 100`,
      ...(term ? [`%${term.replace(/[%_\\]/g, '\\$&')}%`, term] : []));
    return { accounts: rows };
  });
  add('POST', '/v1/admin/accounts/:id/suspend', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['reason'], ['reason']);
    const reason = str(b.reason, 'reason', 300, 1);
    const r = q.run(`UPDATE accounts SET status='suspended' WHERE id=? AND status='active' AND role!='staff'`, c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'No active account with that id.');
    q.run('DELETE FROM sessions WHERE account_id=?', c.params[0]);
    audit(c.account!.id, 'account', c.params[0], 'suspend', reason);
    return { ok: true };
  });
  add('POST', '/v1/admin/accounts/:id/restore', 'admin', (c) => {
    const r = q.run(`UPDATE accounts SET status='active' WHERE id=? AND status='suspended'`, c.params[0]);
    if (!r.changes) throw new ApiError(404, 'not_found', 'No suspended account with that id.');
    audit(c.account!.id, 'account', c.params[0], 'restore');
    return { ok: true };
  });

  // ---------- votes and Clip of the Day ----------
  add('POST', '/v1/admin/votes/void', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['clipId', 'voterId'], ['clipId']);
    const r = b.voterId === undefined
      ? q.run('UPDATE votes SET voided=1 WHERE clip_id=? AND voided=0', str(b.clipId, 'clipId', 100, 1))
      : q.run('UPDATE votes SET voided=1 WHERE clip_id=? AND voter_id=? AND voided=0', str(b.clipId, 'clipId', 100, 1), str(b.voterId, 'voterId', 100, 1));
    audit(c.account!.id, 'clip', b.clipId, 'void-votes', b.voterId ? `voter ${b.voterId}` : 'all');
    return { voided: Number(r.changes) };
  });
  add('POST', '/v1/admin/cotd', 'admin', async (c) => {
    const b = await readJson(c.req); exact(b, ['day', 'clipId'], ['day', 'clipId']);
    if (typeof b.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.day) || b.day > dayKey(now() + DAY)) throw new ApiError(400, 'bad_day', 'day must be YYYY-MM-DD, today or earlier.');
    if (b.clipId !== null && typeof b.clipId !== 'string') throw new ApiError(400, 'bad_field', 'clipId must be a clip id or null.');
    social.setStaffPick(b.day, b.clipId, c.account!.id);
    return social.cotdFor(b.day, c.account!.id);
  });
  add('POST', '/v1/admin/cotd/:day/recompute', 'admin', (c) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.params[0])) throw new ApiError(400, 'bad_day', 'day must be YYYY-MM-DD.');
    if (c.params[0] >= dayKey(now())) throw new ApiError(400, 'not_closed', 'That day is not over yet.');
    social.recomputeDay(c.params[0]);
    audit(c.account!.id, 'cotd', c.params[0], 'recompute');
    return social.cotdFor(c.params[0], c.account!.id);
  });
  add('GET', '/v1/admin/cotd', 'admin', (c) => social.cotdFor(c.url.searchParams.get('day') ?? dayKey(now()), c.account!.id));

  add('GET', '/v1/admin/audit', 'admin', () => ({
    actions: q.all('SELECT * FROM mod_actions ORDER BY at DESC, rowid DESC LIMIT 100').map((r) => ({ ...r, actor: r.actor_id ? c0.ownerName(r.actor_id) : 'system' })),
  }));
}
