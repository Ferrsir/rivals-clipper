import type { MatchEvidenceStatus } from '../../shared/match-evidence';
import type { OcrResult } from './fusion';
import type { Crop } from './image';
import type { ScreenOcr } from './ocr';
import { exactHero } from '../studio/clip-rules';

/** Display names are observations, never account IDs. No match or cross-user identity is inferred. */
export interface ScreenPlayerEvidence {
  namespace: 'sixstack:local-screen';
  status: MatchEvidenceStatus;
  source: 'kill-feed' | 'scoreboard' | 'end-screen';
  observedAt: number;
  localOnly: true;
  players: Array<{ role: 'attacker' | 'victim' | 'row'; name?: string; hero?: string; identity: 'unknown' | 'observed' }>;
}
export interface TextCell { x: number; y: number; w: number; h: number }
export function cropCell(frame: Crop, cell: TextCell): Crop {
  const { x,y,w,h } = cell;
  if (![x,y,w,h].every(Number.isInteger) || x<0 || y<0 || w<=0 || h<=0 || x+w>frame.w || y+h>frame.h) throw new Error('Text cell outside frame');
  const data = new Uint8Array(w*h);
  for(let row=0;row<h;row++) data.set(frame.data.subarray((y+row)*frame.w+x,(y+row)*frame.w+x+w),row*w);
  return {w,h,data};
}
function visibleName(r?: OcrResult): string | undefined {
  if (!r || !r.words.length || r.words.some(w=>w.conf<85)) return;
  const text = r.text.trim().replace(/\s+/g,' ');
  if (!text || /^(hidden|unknown|anonymous|[?*•-]+)$/i.test(text) || text.length>40 || !/[\p{L}\p{N}]/u.test(text)) return;
  return text;
}
/** Caller supplies measured cells; no guessed splitting across portraits/icons or scoreboard columns. */
export async function readScreenEvidence(ocr: Pick<ScreenOcr,'read'>, frame: Crop, rows: Array<{ name: TextCell; hero?: TextCell; role: 'attacker'|'victim'|'row' }>, source: ScreenPlayerEvidence['source'], observedAt: number, enabled = false): Promise<ScreenPlayerEvidence | undefined> {
  if (!enabled) return;
  const players: ScreenPlayerEvidence['players'] = [];
  for(const row of rows) {
    const name = visibleName(await ocr.read(cropCell(frame,row.name),'light-text'));
    const heroRead = row.hero ? await ocr.read(cropCell(frame,row.hero),'light-text') : undefined;
    const hero = heroRead && heroRead.words.length && heroRead.words.every(w=>w.conf>=85) ? exactHero(heroRead.text) : undefined;
    players.push({role:row.role,name,hero,identity:name?'observed':'unknown'});
  }
  return {namespace:'sixstack:local-screen',status:'observed-unverified',source,observedAt,localOnly:true,players};
}

/** Conservative feed observation: require exactly two separated, confident name tokens. Heroes
 * drawn as icons remain unknown; scoreboard hero text is handled by readScreenEvidence. */
export function feedEvidence(r: OcrResult, observedAt: number, enabled = false): ScreenPlayerEvidence | undefined {
  if (!enabled || r.words.length !== 2) return;
  const [a,b] = [...r.words].sort((a,b)=>a.x0-b.x0);
  if (b.x0-a.x1<20) return;
  const players = [a,b].map((word,i)=> {
    const name = visibleName({text:word.text,words:[word]});
    return {role: i===0?'attacker' as const:'victim' as const,name,identity:name?'observed' as const:'unknown' as const};
  });
  return {namespace:'sixstack:local-screen',status:'observed-unverified',source:'kill-feed',observedAt,localOnly:true,players};
}
