// MATCH-02 spike (research: docs/product/match-data-2026-12.md). Typed, provider-namespaced
// "observed match evidence" built from an Overwolf GEP `match_info` snapshot. PURE: no I/O, not wired to
// capture, sidecars or the UI. Disabled by default; nothing here can mark a match "confirmed".

/** Flip only after the owner approvals listed in the research doc. Parsing is a no-op while false. */
export const MATCH_EVIDENCE_IMPORT_ENABLED = false;

export const GEP_NAMESPACE = 'overwolf-gep:marvel-rivals' as const;

/** Only 'observed-unverified' is producible here; promotion needs independent corroboration (not built). */
export type MatchEvidenceStatus = 'observed-unverified';

export type PlayerSlot =
  | { kind: 'hidden' }                 // provider said the name is hidden (e.g. Competitive Diamond 3+ pre-round)
  | { kind: 'unknown' }                // field absent or unusable
  | { kind: 'observed'; uid: string; name?: string };

export interface ObservedPlayer {
  /** Roster slot index from the provider. Slots can move during a match; never use as identity. */
  slot: number;
  team: 'ally' | 'enemy' | 'unknown';
  isLocal: boolean;
  hero?: string;
  identity: PlayerSlot;
}

export interface ObservedMatchEvidence {
  namespace: typeof GEP_NAMESPACE;
  status: MatchEvidenceStatus;
  /** Provider match id exactly as observed, e.g. "5664983_1735659917_267_11001_50". Unverified, namespaced. */
  providerMatchId: string;
  observedAt: number;            // epoch ms, supplied by caller
  providerVersion?: string;      // GEP/game version string if the caller has one
  gameType?: string;
  map?: string;
  outcome?: 'Victory' | 'Defeat' | 'Draw';
  players: ObservedPlayer[];
}

export interface ParseOptions {
  observedAt: number;
  providerVersion?: string;
  /**
   * Other users' uids/names are personal data (the game's Terms of Use forbid harvesting account names).
   * Default false: only the local player keeps an identity; everyone else is reduced to slot/team/hero.
   */
  includeOtherPlayers?: boolean;
}

function maybeJson(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return v; }
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : undefined);

function slotIdentity(raw: Record<string, unknown>, expose: boolean): PlayerSlot {
  if (!expose) return { kind: 'unknown' };
  const name = str(raw.name);
  if (name && name.toLowerCase() === 'hidden') return { kind: 'hidden' };
  const uid = str(raw.uid);
  return uid ? { kind: 'observed', uid, name } : { kind: 'unknown' };
}

/** `matchInfo` is the GEP `match_info` feature's info map (keys roster_0..roster_11, match_id, ...). */
export function parseGepMatchInfo(matchInfo: Record<string, unknown>, opts: ParseOptions): ObservedMatchEvidence | undefined {
  if (!MATCH_EVIDENCE_IMPORT_ENABLED) return undefined;
  const providerMatchId = str(maybeJson(matchInfo.match_id));
  if (!providerMatchId) return undefined; // no id, no evidence record
  const players: ObservedPlayer[] = [];
  for (let slot = 0; slot < 12; slot++) {
    const raw = maybeJson(matchInfo[`roster_${slot}`]);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    const isLocal = bool(r.is_local) === true;
    const mate = bool(r.is_teammate);
    players.push({
      slot, isLocal, hero: str(r.character_name),
      team: mate === undefined ? 'unknown' : mate ? 'ally' : 'enemy',
      identity: slotIdentity(r, isLocal || opts.includeOtherPlayers === true),
    });
  }
  const o = str(maybeJson(matchInfo.match_outcome));
  return {
    namespace: GEP_NAMESPACE, status: 'observed-unverified', providerMatchId,
    observedAt: opts.observedAt, providerVersion: opts.providerVersion,
    gameType: str(maybeJson(matchInfo.game_type)), map: str(maybeJson(matchInfo.map)),
    outcome: o === 'Victory' || o === 'Defeat' || o === 'Draw' ? o : undefined,
    players,
  };
}
