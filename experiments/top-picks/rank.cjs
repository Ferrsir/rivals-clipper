/* Rivals Clipper — local, pure selection. No I/O, user identifiers in outputs, or publication. */
'use strict';
const TopPicks = (() => {
  const DAY = 86400000;
  const token = v => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(v);
  // Complete UTC periods only; weeks start Monday. Never include a partial period.
  function windowFor(asOf, cadence) {
    if (!Number.isSafeInteger(asOf) || asOf < 7 * DAY || asOf > 253402300799999) return null;
    const today = Math.floor(asOf / DAY) * DAY;
    if (cadence === 'daily') return [today - DAY, today];
    if (cadence !== 'weekly') return null;
    const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
    return [monday - 7 * DAY, monday];
  }
  function candidate(c, grant, ownerId, range) {
    return c && grant && token(c.id) && token(c.revision) && token(ownerId)
      && c.ownerId === ownerId && grant.ownerId === ownerId
      && grant.clipId === c.id && grant.revision === c.revision
      && grant.allowTopPicks === true && grant.audience === 'public'
      && c.audience === 'public' && c.available === true && c.blocked === false
      && c.finalHitsVerified === true && Number.isSafeInteger(c.finalHits) && c.finalHits >= 1
      && Number.isSafeInteger(c.createdAt) && c.createdAt >= range[0] && c.createdAt < range[1];
  }
  function indexUnique(list, key) {
    const out = new Map();
    for (const v of list) if (v && token(v[key])) out.set(v[key],out.has(v[key]) ? null : v);
    return out;
  }
  function preview(policy, clips, approvals, asOf) {
    const none = state => ({state, period:null, items:[]});
    if (!policy || policy.enabled !== true) return none('off');
    const period = windowFor(asOf, policy.cadence);
    if (!period || !token(policy.ownerId) || !Number.isInteger(policy.limit) || policy.limit < 1 || policy.limit > 10 || !Array.isArray(clips) || !Array.isArray(approvals)) return none('invalid');
    const assets = indexUnique(clips,'id');
    const grants = indexUnique(approvals,'clipId');
    const items = [];
    for (const [id,c] of assets) if (candidate(c,grants.get(id),policy.ownerId,period))
      items.push({id,finalHits:c.finalHits,createdAt:c.createdAt});
    // Ties: earlier capture first, then ASCII clip ID. Never use engagement as an input.
    items.sort((a,b)=>b.finalHits-a.finalHits || a.createdAt-b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return {state:'ready',period,items:items.slice(0,policy.limit)};
  }
  return Object.freeze({windowFor,preview});
})();
if (typeof module === 'object' && module.exports) module.exports = TopPicks;
