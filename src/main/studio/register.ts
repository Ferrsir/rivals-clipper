// The Studio's main-process side: IPC handlers on "studio:*" channels (see docs/studio-interface.md).

import { BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { localStudioPath, unavailable } from '../private-pilot';
import { listClips } from '../clip-store';
import { Library, queryClips, type ClipQuery, type ClipSort } from '../library';
import { Settings, paths } from '../settings';
import type { ClipSidecar } from '../../shared/types';
import type { FormatId, ReelClip, ReelIdea, ReelProject, RenderRequest, StudioInit } from '../../shared/studio';
import { findFfmpeg } from './ffmpeg-bin';
import { quickIdeas } from './ideas';
import { FORMATS, FORMAT_LIST, getFormat } from './formats';
import { MusicLibrary } from './music-library';
import { findFont, planFor, renderProject } from './pipeline';
import { createProject, newId, ProjectStore, projectFromIdea, reelClipFromSidecar, sanitizeAssets, sanitizeProject, reconcileProjectSources } from './projects';
import { describeFit, duration as reelSeconds, fitToTarget, requestedSeconds } from './fit';
import { TRADE_S, scanClip, trimAround, type ClipScan } from './clip-filter';
import { dropWhileDead, ownRows, rowOnsets, withFeedRows } from './feed-rows';
import { classifyRow, judgeHits, learnNames, namesFromSetting, readOwnRow, rowAtOnset, type OnsetRead } from './feed-names';
import { joinStreaks, keepStreaksTogether } from './streaks';
import { sceneCuts, songBreak, splitIntoShots } from './shots';
import { externalClip } from './projects';
import { probeMedia } from './assets';
import { ScreenOcr } from '../vision/ocr';
import { findSong, readIntent, styleFromPrompt } from './intent';
import { checkClip, describeRules, filterLibrary, hasRules, heroOf, mergeRules, readClipRules, requireSupportedClipRules, type ClipRules } from './clip-rules';
import { HeroChecks, checkHeroes } from './hero-check';
import { scoreClip } from '../scoring';
import { detectMoments, expandOwnFootage } from './moments';
import { IMAGE_EXTS, VIDEO_EXTS, importAssets } from './assets';
import { sourcesFor, suggestFromLibrary } from './suggest';
import { STYLES, clone, getStyle } from './styles';

/** A hook clip's defaults: the song at 16% under it, and its last frame held one beat. */
export const HOOK = { musicLevel: 0.16, holdBeats: 1 };

export interface StudioContext {
  getSettings: () => Settings;
  ffmpegPath: () => string | undefined;
}

function offlineProject(raw: unknown): ReelProject {
  const p = sanitizeProject(raw);
  const media = [...p.clips.map(c=>c.videoFile), ...(p.assets ?? []).map(a=>a.file),
    ...(p.overlays ?? []).map(o=>o.image), p.music?.file, p.intro?.image].filter(f=>f !== undefined);
  if (media.some(f=>!localStudioPath(f))) throw new Error('Use local video, audio or image files in this pilot.');
  p.voices = null; // Voice services and automatic model downloads are not part of this pilot.
  return p;
}

export function registerStudio(ctx: StudioContext): () => Promise<void> {
  let closing = false;
  const root = () => ctx.getSettings().rootFolder;
  const p = () => paths(root());
  const studioDir = () => path.join(root(), 'studio');
  const musicDir = () => path.join(root(), 'music');
  const defaultReelsDir = () => path.join(root(), 'exports', 'reels');
  // Fixed pilot export destination; never honor settings that point to the regular installation.
  const reelsDir = defaultReelsDir;

  const ffmpeg = async () => {
    const info = await findFfmpeg(ctx.ffmpegPath());
    if (!info.ok || !info.path) throw new Error(info.problem ?? 'ffmpeg not available');
    return info.path;
  };

  // Library and store follow the root folder if it changes.
  let lib: MusicLibrary | undefined;
  let libDir = '';
  const music = () => {
    if (!lib || libDir !== musicDir()) {
      libDir = musicDir();
      lib = new MusicLibrary(libDir, ffmpeg);
    }
    return lib;
  };
  const store = () => new ProjectStore(path.join(studioDir(), 'projects'));
  const analysisFor = (proj: ReelProject) => (proj.music ? music().get(proj.music.trackId)?.analysis ?? null : null);
  const inside = (dir: string, file: string) => {
    const rel = path.relative(path.resolve(dir), path.resolve(file));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  // Files the Studio may open or upload: under the clips folder or the export folder.
  const within = (file: string) => inside(root(), file) || inside(reelsDir(), file);

  const handle = (channel: string, fn: (e: IpcMainInvokeEvent, ...args: any[]) => unknown) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (e, ...args) => {
      try {
        if (closing) throw new Error('The app is closing');
        return await fn(e, ...args);
      } catch (err) {
        // Electron strips custom error fields; keep the message readable.
        throw new Error((err as Error).message || String(err));
      }
    });
  };

  handle('studio:init', async (): Promise<StudioInit> => {
    const ff = await findFfmpeg(ctx.ffmpegPath());
    const ai = { signedIn: false, provider: 'none' as const };
    return {
      formats: FORMAT_LIST,
      styles: clone(STYLES),
      paths: { root: root(), studio: studioDir(), music: musicDir(), reels: reelsDir() },
      ffmpeg: { ok: ff.ok, path: ff.path, version: ff.version, gpuEncoders: ff.gpuEncoders, problem: ff.problem },
      ai,
    };
  });

  // ---------- clips ----------
  // The same index and filters as the Library screen, so both show the same clips.
  const clipIndex = new Library(() => p().clips);
  handle('studio:clips', () => {
    clipIndex.refresh();
    return queryClips(clipIndex.all(), { sort: 'new', limit: 5000 }).items.map((c) => ({ ...c, reel: reelClipFromSidecar(c) }));
  });
  handle('studio:clips:query', (_e, raw: unknown) => {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 100) : undefined);
    const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(99, Number(v)) : undefined);
    const sorts: ClipSort[] = ['new', 'score', 'kills', 'rating'];
    const q: ClipQuery = {
      text: str(r.text),
      hero: str(r.hero),
      map: str(r.map),
      gameType: str(r.gameType),
      minKills: num(r.minKills),
      minRating: num(r.minRating),
      sort: sorts.includes(r.sort as ClipSort) ? (r.sort as ClipSort) : 'score',
      limit: 5000,
    };
    clipIndex.refresh();
    const res = queryClips(clipIndex.all(), q);
    return { ids: res.items.map((c) => c.id), total: res.total };
  });
  handle('studio:clips:facets', () => clipIndex.facets());

  // ---------- clip rules ("only Deadpool clips") ----------
  let heroChecks: HeroChecks | undefined;
  const checks = () => {
    const file = path.join(studioDir(), 'hero-checks.json');
    if (!heroChecks || heroChecks.file !== file) heroChecks = new HeroChecks(file);
    return heroChecks;
  };
  /**
   * The library clips a set of rules allows. With a hero rule, clips saved without a hero are first
   * looked at by your signed-in AI (cached), and any clip whose hero still can't be told is left out.
   */
  const allowedLibrary = async (rules: ClipRules | undefined, signal?: AbortSignal, opts: { killsChecked?: boolean } = {}): Promise<{ clips: ClipSidecar[]; heroes: Map<string, string | null>; unknown: number }> => {
    requireSupportedClipRules(rules);
    const all = listClips(p().clips, 1000).filter((c) => fs.existsSync(c.videoFile) && (c.rating === undefined || c.rating > 2));
    if (!hasRules(rules)) return { clips: all, heroes: new Map(), unknown: 0 };
    let heroes = checks().known(all);
    if (rules.heroes.length || rules.notHeroes.length) {
      heroes = await checkHeroes({ ai: undefined, ffmpeg: await ffmpeg().catch(() => undefined), checks: checks(), clips: all, wanted: rules.heroes.length ? rules.heroes : rules.notHeroes, signal });
    }
    const unknown = all.filter((c) => !heroOf(c, heroes) && c.events.some((e) => e.type === 'kill')).length;
    return { clips: filterLibrary(rules, all, heroes, opts), heroes, unknown };
  };
  /** Library clips limited to the ones you can see in the clip list (its filters), when the renderer sends them. */
  const onlyIds = (ids: unknown) => (Array.isArray(ids) && ids.length ? new Set(ids.filter((x): x is string => typeof x === 'string')) : undefined);

  handle('studio:autoFill', async (_e, proj: unknown, seconds: number, visible?: unknown) => {
    const saved = offlineProject(proj);
    requireSupportedClipRules(saved.clipRules);
    const project = reconcileProjectSources(saved, listClips(p().clips, 1000));
    const used = new Set(project.clips.map((c) => c.videoFile));
    const shown = onlyIds(visible);
    const pool = (await allowedLibrary(project.clipRules)).clips
      .filter((c) => !used.has(c.videoFile) && (!shown || shown.has(c.id)) && c.events.some((e) => e.type === 'kill'))
      .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || b.score - a.score);
    const target = Math.max(5, Math.min(600, Number(seconds) || getFormat(project.format).idealSeconds[1]));
    const fmt = getFormat(project.format);
    const added: ReelClip[] = [];
    for (const c of pool) {
      const trial = { ...project, clips: [...project.clips, ...added, reelClipFromSidecar(c)] };
      const tl = planFor(trial, analysisFor(project), project.fps, fmt.maxSeconds);
      if (tl.duration > target * 1.1 && added.length) break;
      added.push(trial.clips[trial.clips.length - 1]);
      if (tl.duration >= target) break;
    }
    // Weakest first so the best one closes the reel.
    return added.sort((a, b) => a.score - b.score);
  });

  // ---------- projects ----------
  handle('studio:projects:list', () => store().list());
  handle('studio:projects:get', (_e, id: string) => { const project=store().get(id); return project ? reconcileProjectSources(project,listClips(p().clips,1000)) : null; });
  handle('studio:projects:create', (_e, opts: { name?: string; format?: FormatId; styleId?: string }) => store().save(createProject(opts ?? {})));
  handle('studio:projects:save', (_e, proj: unknown) => store().save(offlineProject(proj)));
  handle('studio:projects:delete', (_e, id: string) => store().delete(id));
  handle('studio:projects:duplicate', (_e, id: string) => {
    const src = store().get(id);
    if (!src) throw new Error('Project not found');
    return store().save({ ...src, id: newId(), name: `${src.name} copy`, createdAt: Date.now(), lastExports: [] });
  });
  handle('studio:style', (_e, id: string) => getStyle(id));

  // ---------- planning ----------
  handle('studio:plan', (_e, proj: unknown) => {
    const project = reconcileProjectSources(offlineProject(proj), listClips(p().clips, 1000));
    const fmt = getFormat(project.format);
    return planFor(project, analysisFor(project), project.fps, fmt.maxSeconds);
  });

  // ---------- rendering ----------
  const jobs = new Map<string, { abort: () => void; done: Promise<void> }>();
  handle('studio:render', async (e, proj: unknown, req: RenderRequest) => {
    const project = reconcileProjectSources(offlineProject(proj), listClips(p().clips, 1000));
    const jobId = newId();
    const ac = new AbortController();
    const ff = await findFfmpeg(ctx.ffmpegPath());
    if (!ff.ok || !ff.path) throw new Error(ff.problem ?? 'ffmpeg not available');
    if (closing) throw new Error('The app is closing');
    const formats = (Array.isArray(req?.formats) ? req.formats : [project.format]).filter((f): f is FormatId => f in FORMATS);
    const request: RenderRequest = { preview: !!req?.preview, formats, noMusicCopy: !!req?.noMusicCopy, gpu: !!req?.gpu };
    const enc = request.gpu && ff.gpuEncoders.length ? { name: ff.gpuEncoders[0] as 'h264_nvenc' } : { name: 'libx264' as const };
    const send = (msg: object) => {
      if (!e.sender.isDestroyed()) e.sender.send('studio:render:progress', { jobId, ...msg });
    };
    const done = (async () => {
      try {
        const files = await renderProject({
          ffmpeg: ff.path!,
          project,
          analysis: analysisFor(project),
          req: request,
          studioDir: studioDir(),
          reelsDir: reelsDir(),
          fontFile: findFont(),
          encoder: enc,
          onProgress: (pr) => send(pr),
          signal: ac.signal,
        });
        if (!request.preview) {
          if (project.music) music().markUsed(project.music.trackId);
          const saved = store().get(project.id);
          if (saved) store().save({ ...saved, lastExports: [...(saved.lastExports ?? []), ...files.map((f) => ({ file: f, format: guessFormat(f, formats), at: Date.now() }))] });
        }
        send({ stage: 'done', pct: 1, message: request.preview ? 'Preview ready' : `Saved ${files.length} file${files.length === 1 ? '' : 's'}`, files });
      } catch (err) {
        const msg = (err as Error).message;
        if (ac.signal.aborted) send({ stage: 'cancelled', pct: 0, message: 'Cancelled' });
        else send({ stage: 'error', pct: 0, message: 'Render failed', error: msg });
      } finally {
        jobs.delete(jobId);
      }
    })();
    jobs.set(jobId, { abort: () => ac.abort(), done });
    void done.catch(() => undefined); // shutdown still observes unexpected failures through the stored promise
    return { jobId };
  });
  handle('studio:render:cancel', (_e, jobId: string) => jobs.get(jobId)?.abort());

  // ---------- music ----------
  handle('studio:music:list', () => music().list());
  handle('studio:music:import', async (e, files?: string[]) => {
    let list = Array.isArray(files) ? files.filter((f) => typeof f === 'string') : [];
    if (!list.length) {
      const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
      const r = await dialog.showOpenDialog(win!, {
        title: 'Add music',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'mp4', 'webm'] }],
      });
      if (r.canceled) return [];
      list = r.filePaths;
    }
    return music().import(list.filter(localStudioPath), (msg) => {
      if (!e.sender.isDestroyed()) e.sender.send('studio:music:progress', { message: msg });
    });
  });
  handle('studio:music:analyze', (_e, id: string) => music().analyze(id, true));
  handle('studio:music:analyzePending', async (e) => {
    await music().analyzePending((t) => {
      if (!e.sender.isDestroyed()) e.sender.send('studio:music:updated', t);
    });
    return music().list();
  });
  handle('studio:music:update', (_e, id: string, patch: object) => music().update(id, patch));
  handle('studio:music:remove', (_e, id: string, deleteFile: boolean) => music().remove(id, !!deleteFile));
  handle('studio:music:suggest', (_e, proj: unknown) => {
    const project = reconcileProjectSources(offlineProject(proj), listClips(p().clips, 1000));
    const fmt = getFormat(project.format);
    const tl = planFor(project, null, project.fps, fmt.maxSeconds);
    const seconds = Math.max(fmt.idealSeconds[0], tl.duration || fmt.idealSeconds[1]);
    return { ranked: suggestFromLibrary(music().list(), project.style, fmt, seconds), sources: sourcesFor(fmt, project.style), note: fmt.music.note, seconds };
  });
  for (const channel of ['studio:music:aiIdeas','studio:ai:reviseReel','studio:ai:reviewReel','studio:ai:tweakStyle',
    'studio:ai:captions','studio:ai:postCaption','studio:ai:pickClips','studio:ideas:ai',
    'studio:free:search','studio:free:downloadMusic','studio:free:downloadImage','studio:openExternal',
    'studio:publish:configure','studio:publish:connect','studio:publish:disconnect','studio:publish:upload']) handle(channel, unavailable);
  handle('studio:ai:status', () => ({signedIn:false, provider:'none', offline:true}));
  handle('studio:publish:status', () => []);

  const libraryClips = () => listClips(p().clips, 1000).filter((c) => fs.existsSync(c.videoFile));
  handle('studio:ideas:quick', (_e, format: FormatId) => quickIdeas(libraryClips(), music().list(), getFormat(format)));
  /**
   * Reads the names on each of your new feed rows (a kill, or your death: both are white plates) and learns
   * your names from them. One text read per row; the reads are cached per clip file.
   */
  let feedOcr: ScreenOcr | undefined;
  const readFeedNames = async (ff: string, scans: Map<string, ClipScan>, signal?: AbortSignal): Promise<{ reads: Map<string, OnsetRead[]>; names: string[] }> => {
    const reads = new Map<string, OnsetRead[]>();
    const known = namesFromSetting(ctx.getSettings().playerName);
    feedOcr ??= new ScreenOcr();
    if (!(await feedOcr.init())) return { reads, names: known };
    for (const [file, scan] of scans) {
      if (signal?.aborted) break;
      const rows = ownRows(scan.feed);
      const list: OnsetRead[] = [];
      for (const at of rowOnsets(scan.feed)) {
        const row = rowAtOnset(rows, at);
        if (row) list.push({ at, names: await readOwnRow(ff, feedOcr, file, row, known, signal) });
      }
      reads.set(file, list);
    }
    const names = learnNames([...reads].flatMap(([clip, list]) => list.map((r) => ({ clip, names: r.names }))), known);
    // With your names known, rows that didn't show one get a second look on another frame (a row still sliding in reads as junk).
    if (names.length > known.length) {
      for (const [file, list] of reads) {
        const scan = scans.get(file)!;
        const rows = ownRows(scan.feed);
        for (const r of list) {
          if (classifyRow(r.names, names) !== 'other') continue;
          const row = rowAtOnset(rows, r.at);
          if (row) r.names = await readOwnRow(ff, feedOcr, file, row, names, signal);
        }
      }
    }
    return { reads, names };
  };
  const finishPlan = async (project: ReelProject, request: string, signal?: AbortSignal): Promise<{ project: ReelProject; notes: string[] }> => {
    const rules = mergeRules(project.clipRules, readClipRules(request), request);
    requireSupportedClipRules(rules);
    const notes: string[] = [];
    const fmt = getFormat(project.format);
    const intent = readIntent(request);
    const target = intent.seconds ?? project.targetSeconds ?? 30;
    project.targetSeconds = target;
    // Rules in your words ("only Deadpool clips", "no slow-mo") are hard limits, whatever the AI picked.
    project.clipRules = hasRules(rules) ? rules : undefined;
    const looks = styleFromPrompt(request, project.style);
    if (looks.changes.length) {
      project.style = looks.style;
      notes.push(`Following your prompt: ${looks.changes.join(', ')}.`);
    }
    // "to the song aizo": the song you named, from your music folder, wins over the AI's pick.
    if (intent.song) {
      const named = findSong(music().list(), intent.song);
      if (named) {
        const track = named.analysis ? named : await music().analyze(named.id).catch(() => named);
        if (project.music?.trackId !== track.id) project.music = { trackId: track.id, file: track.file, title: track.title, start: 'auto' };
        notes.push(`Using "${track.title}"${track.analysis ? ` (${Math.round(track.analysis.bpm)} BPM), cut on its beats with the biggest hit on the drop` : ''}.`);
      } else {
        notes.push(`"${intent.song}" isn't in your music yet. Add the song file under Music (or drop it in your music folder) and make the reel again to cut it to that song.`);
      }
    }
    // Your own footage, from any game or show: long videos become excerpts around their best action.
    const ownOnly = project.clips.length > 0 && project.clips.every(c => c.external);
    if (ownOnly) {
      const ex = expandOwnFootage(project, target);
      project = ex.project;
      if (ex.expanded) notes.push(`Cut your footage into ${project.clips.length} excerpts around its biggest moments.`);
    }
    if (!project.music) {
      const best = suggestFromLibrary(music().list(), project.style, fmt, target)[0];
      const track = best && music().get(best.trackId);
      if (track && track.analysis) {
        project.music = { trackId: track.id, file: track.file, title: track.title, start: 'auto' };
        notes.push(`Picked "${track.title}" from your music (${Math.round(track.analysis.bpm)} BPM).`);
      }
    }
    // Never use footage with the Tab scoreboard up: trim around it, or drop the clip.
    const ff0 = await ffmpeg();
    // Never pull Marvel Rivals library clips into an edit of your own footage.
    const allowed = ownOnly ? { clips: [] as ClipSidecar[], heroes: new Map<string, string | null>(), unknown: 0 } : await allowedLibrary(project.clipRules, signal, { killsChecked: true });
    const sources = new Map(listClips(p().clips, 1000).map(c => [c.id, c]));
    const pool = allowed.clips.filter(c => c.events.some(e => e.type === 'kill')).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || b.score - a.score).slice(0, 60);
    const scans = new Map<string, ClipScan>();
    for (const file of new Set([...project.clips.filter(c => !c.external).map(c => c.videoFile), ...pool.map(c => c.videoFile)])) scans.set(file, await scanClip(ff0, file, signal, ctx.getSettings().hudScale));
    // Kill times from when your row appears in the feed (dropping teammates' kills), then trim off the scoreboard.
    // If no scanned clip shows a single row of yours, the feed is somewhere this build doesn't look
    // (another HUD scale or layout): keep the clipper's kills rather than throw everything away.
    const feedReadable = [...scans.values()].some(s => s.feed.some(f => f.own.some(x => x != null)));
    // A white row is your kill only when your name is on its LEFT: your own death is a white row too.
    const feedNames = feedReadable ? await readFeedNames(ff0, scans, signal) : { reads: new Map<string, OnsetRead[]>(), names: [] as string[] };
    const broke = { hero: 0, kills: 0, bots: 0 };
    const prepareRaw = (c: ReelClip, picked = true) => {
      if (c.external) return c;
      const src = sources.get(c.clipId);
      const hero = src ? heroOf(src, allowed.heroes) : c.hero;
      const scan = scans.get(c.videoFile);
      const read = scan && feedReadable ? withFeedRows(c, scan.feed) : c;
      const judged = judgeHits(read.hits, feedNames.reads.get(c.videoFile) ?? [], feedNames.names);
      // Games against bots ("THOR-Normal") stay out unless you asked for them.
      if (judged.bots && !project.clipRules?.bots) {
        if (picked) broke.bots++;
        return null;
      }
      // Kills while you're dead (the "DEFEATED BY" card is up) are spectating, and your death row looks like a kill.
      const alive = dropWhileDead(judged.hits, scan?.dead);
      const own = { ...read, hits: alive, kills: alive.length, ...(judged.bots ? { bots: true, tags: [...new Set([...read.tags, 'bots'])] } : {}) };
      // Not your kill, or it opens straight on the kill with no build-up: leave it out.
      const first = own.hits.find(h => h > own.in);
      if (first === undefined || first - own.in < 1) return null;
      // End before your death, unless a kill lands right as you die (then the dead times end it a moment later).
      const deaths = [...(scan?.deaths ?? []), ...judged.deaths].filter(d => !alive.some(h => h >= d - 0.25 && h <= d + TRADE_S));
      const trimmed = trimAround(own, [...(scan?.scoreboard ?? []), ...(scan?.dead ?? []), ...deaths]);
      if (!trimmed) return null;
      // Score what's really in the clip: kills only count when they're yours (feed rows) and inside the trim.
      return rescore({ ...trimmed, hero: hero ?? trimmed.hero }, src);
    };
    const follows = (c: ReelClip, count = true) => {
      if (c.external || !project.clipRules) return true;
      const check = checkClip(project.clipRules, c);
      if (!check.ok && count) {
        if (check.reason === 'kills' || check.reason === 'tag') broke.kills++;
        else broke.hero++;
      }
      return check.ok;
    };
    // A multi-kill the clipper split into two clips is joined back up by real time, so "doubles and triples
    // only" sees the whole streak. Your picks and the rest of the library are joined together.
    const startOf = (c: ReelClip) => (sources.get(c.clipId)?.startTimeEpoch ?? NaN) / 1000;
    const before = project.clips.length;
    const picked = project.clips.map(c => prepareRaw(c)).filter((c): c is ReelClip => !!c);
    const pickedFiles = new Set(picked.map(c => c.videoFile));
    const spare = pool.filter(c => !pickedFiles.has(c.videoFile) && fs.existsSync(c.videoFile)).map(source => ({ source, clip: prepareRaw(reelClipFromSidecar(source), false) })).filter((x): x is { source: ClipSidecar; clip: ReelClip } => !!x.clip);
    const joined = joinStreaks([...picked, ...spare.map(x => x.clip)].filter(c => !c.external).map(clip => ({ clip, start: startOf(clip) })));
    const byUid = new Map(joined.map(c => [c.uid, c]));
    // Your picks, with the other clips of their streaks pulled in beside them.
    const pickedUids = new Set(picked.map(c => c.uid));
    const streakIds = new Set(joined.filter(c => pickedUids.has(c.uid) && c.streak).map(c => c.streak!.id));
    // keepStreaksTogether puts each streak's clips in the order they happened, wherever its first pick sits.
    project.clips = keepStreaksTogether([
      ...picked.map(c => (c.external ? c : byUid.get(c.uid))).filter((c): c is ReelClip => !!c),
      ...joined.filter(c => !pickedUids.has(c.uid) && c.streak && streakIds.has(c.streak.id)),
    ]).filter(c => follows(c));
    const joinedCount = project.clips.filter(c => c.streak).length;
    if (joinedCount) notes.push(`Joined ${joinedCount} clips back into the multi-kills the clipper had split up.`);
    const ready = spare.map(x => ({ source: x.source, clip: byUid.get(x.clip.uid) })).filter((x): x is { source: ClipSidecar; clip: ReelClip } => !!x.clip && !project.clips.some(c => c.uid === x.clip!.uid) && follows(x.clip!, false));
    const ruled = broke.hero + broke.kills;
    const dropped = Math.max(0, before - project.clips.length - ruled - broke.bots);
    if (ruled) notes.push(`Took out ${ruled} clip${ruled === 1 ? '' : 's'} that broke your rules (${describeRules(project.clipRules!)}).`);
    if (broke.bots) notes.push(`Left out ${broke.bots} clip${broke.bots === 1 ? '' : 's'} from games against bots. Say "include bot games" to use them.`);
    if (feedNames.names.length) notes.push(`Kills are the feed rows that start with your name (${feedNames.names.join(', ')}).`);
    if (!project.clips.length && ready.length) {
      // Every pick had the scoreboard open: start from the best usable kill clip (with its streak) so fitting can fill the rest.
      const first = ready[0].clip;
      project.clips = first.streak ? ready.map(x => x.clip).filter(c => c.streak?.id === first.streak!.id) : [first];
    }
    if (dropped) notes.push(`Left out ${dropped} clip${dropped === 1 ? '' : 's'} with no kill of yours on screen, the scoreboard open, or you already dead.`);
    const fit = fitToTarget(project, pool, analysisFor(project), ownOnly ? { maxAdd: 0 } : { ready: ready.filter(x => !project.clips.some(c => c.uid === x.clip.uid)) });
    project = fit.project;
    const fitNote = describeFit(fit, target);
    if (fitNote) notes.push(fitNote.charAt(0).toUpperCase() + fitNote.slice(1));
    // "start the song at 0:56" / "end the song at 1:12": put the reel on the part of the song you want.
    if (project.music && (intent.songStart !== undefined || intent.songEnd !== undefined)) {
      // A new start moves the beat grid, which can change the reel's length: settle the end by replanning.
      let length = fit.seconds;
      let start = intent.songStart ?? Math.max(0, intent.songEnd! - length);
      for (let i = 0; i < 4; i++) {
        project.music = { ...project.music, start };
        length = reelSeconds(project, analysisFor(project));
        if (intent.songStart !== undefined) break;
        const next = Math.max(0, intent.songEnd! - length);
        if (Math.abs(next - start) < 0.02) break;
        start = next;
      }
      const at = (v: number) => `${Math.floor(v / 60)}:${(v % 60).toFixed(1).padStart(4, '0')}`;
      notes.push(`The song plays from ${at(start)} to ${at(start + length)}.`);
    }
    if (fit.seconds < target - 3) notes.push(ownOnly ? `Your footage gives about ${Math.round(fit.seconds)} s of action; add another clip for a longer reel.` : project.clipRules ? `You only have enough clips that follow your rules (${describeRules(project.clipRules)}) for about ${Math.round(fit.seconds)} s, so the reel is shorter than ${target} s. It never pads with other clips.` : `You only have enough kill clips for about ${Math.round(fit.seconds)} s right now.`);
    if (project.clipRules?.heroes.length && allowed.unknown) notes.push(`${allowed.unknown} clip${allowed.unknown === 1 ? ' has' : 's have'} no usable hero label and ${allowed.unknown === 1 ? 'was' : 'were'} skipped.`);
    // "the anime clip in the middle": a clip that plays mid-song in sync with the song (the song's own video
    // when the sound came from one), with the gameplay before and after it.
    if (intent.cutaway && project.music) {
      const ff = await ffmpeg();
      const track = music().get(project.music.trackId);
      const an = analysisFor(project);
      let cut = project.clips.find(c => c.external && c.videoFile === project.music!.file);
      if (!cut && track) {
        const info = await probeMedia(ff, track.file);
        // Its quiet break is where the cutaway goes. No break found: don't guess (the whole video would go in).
        const brk = an ? songBreak(an, 3) : undefined;
        if (info.width && info.durationSec && brk) {
          cut = externalClip({ id: newId(), kind: 'video', file: track.file, name: track.title, durationSec: info.durationSec, width: info.width, height: info.height, hasAudio: info.hasAudio });
          cut.hits = [];
          cut.in = brk[0];
          cut.out = Math.min(info.durationSec, brk[1]);
        }
      }
      if (cut) {
        cut.songSync = true;
        // The song is this clip's own sound: the song keeps playing at full, the clip's copy is muted.
        if (cut.videoFile === project.music.file) {
          cut.muteGame = true;
          delete cut.musicLevel;
        }
        delete cut.holdBeats;
        // Gameplay before it fills the song up to the clip's moment; the rest comes after.
        const game = project.clips.filter(c => c !== cut);
        let k = 0;
        for (let i = 1; i <= game.length; i++) {
          const before = reelSeconds({ ...project, clips: game.slice(0, i), music: project.music.start === 'auto' ? { ...project.music, start: 0 } : project.music }, an);
          const startAt = typeof project.music.start === 'number' ? project.music.start : 0;
          if (before > cut.in - startAt + 0.3) break;
          k = i;
        }
        if (k === 0 && game.length) k = Math.ceil(game.length / 2);
        project.clips = [...game.slice(0, k), cut, ...game.slice(k)];
        notes.push(`The ${cut.videoFile === project.music.file ? "song's own video" : 'clip'} plays from ${cut.in.toFixed(1)} s to ${cut.out.toFixed(1)} s of the song, in sync with it, between the gameplay.`);
      } else notes.push("Couldn't find the clip for the middle: add the video (or use a song that came from a video, with a quiet break in it) and make the reel again.");
    }
    // Your own clips (a hook, a cutaway) are split at their scene cuts: each shot gets its own crop and pictures.
    {
      const ff = await ffmpeg();
      const ext = project.clips.filter(c => c.external && !c.shotOf && c.songSync);
      let split = 0;
      for (const c of ext) {
        const cuts = await sceneCuts(ff, c.videoFile, c.in, c.out, signal);
        const r = splitIntoShots(c, cuts, project.overlays ?? [], newId);
        if (r.clips.length < 2) continue;
        const at = project.clips.indexOf(c);
        project.clips.splice(at, 1, ...r.clips);
        project.overlays = r.overlays;
        split += r.clips.length;
      }
      if (split) notes.push(`Split your clip into ${split} shots at its scene cuts, each with its own crop and face pictures.`);
    }
    // A hook clip before the gameplay (Ferris's style): its own sound levelled up, the song a quiet bed under it,
    // and its last frame held for a beat so the line finishes before the montage hits.
    const hookClip = project.clips[0]?.external && !project.clips[0].songSync && project.clips.some(c => !c.external) ? project.clips[0] : undefined;
    if (hookClip && project.music) {
      hookClip.musicLevel ??= HOOK.musicLevel;
      hookClip.normalize ??= true;
      hookClip.holdBeats ??= HOOK.holdBeats;
      notes.push(`The hook keeps its own sound with the song quiet underneath (${Math.round(HOOK.musicLevel * 100)}%), and holds its last frame for a beat before the montage.`);
    }
    if (intent.playOut) {
      project.ending = { mode: 'play-out', fade: project.ending?.fade ?? 1.8 };
      notes.push('The last clip plays out and fades with the song.');
    }
    if (intent.faceOverlay && !(project.overlays ?? []).length) notes.push(!(project.assets ?? []).some(a => a.kind === 'image') ? 'Add the picture you want on their face (drop it in with your clip) and make the reel again.' : "The AI didn't place your picture; try naming who it goes on, e.g. \"put the Deadpool icon on Gojo's face\".");
    return { project, notes };
  };
  handle('studio:ideas:apply', async (_e, idea: ReelIdea, request?: string) => {
    const rules = readClipRules(String(request ?? ''));
    requireSupportedClipRules(rules);
    if (idea?.source !== 'quick') unavailable();
    const built = offlineProject(projectFromIdea(idea, libraryClips(), music().list()));
    if (hasRules(rules)) built.clipRules = rules;
    const { project, notes } = await finishPlan(built, String(request ?? ''));
    return { ...store().save(project), buildNotes: notes };
  });
  handle('studio:assets:pick', async (e, kind?: 'video' | 'image' | 'any') => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const filters = kind === 'image' ? [{ name: 'Pictures', extensions: IMAGE_EXTS }] : kind === 'video' ? [{ name: 'Videos', extensions: VIDEO_EXTS }] : [{ name: 'Videos and pictures', extensions: [...VIDEO_EXTS, ...IMAGE_EXTS] }];
    const r = await dialog.showOpenDialog(win!, { title: 'Add your clips or pictures', properties: ['openFile', 'multiSelections'], filters });
    return r.canceled ? [] : importAssets(await ffmpeg(), r.filePaths.filter(localStudioPath));
  });
  handle('studio:assets:import', async (_e, files: unknown) =>
    importAssets(await ffmpeg(), (Array.isArray(files) ? files : []).filter((f): f is string => localStudioPath(f) && fs.existsSync(f))),
  );

  handle('studio:assets:asClip', async (_e, raw: unknown) => {
    const [a] = sanitizeAssets([raw]);
    if (!a || a.kind !== 'video' || !localStudioPath(a.file) || !fs.existsSync(a.file)) throw new Error('Choose a local video first.');
    return externalClip(a);
  });

  // ---------- files ----------
  handle('studio:pickImage', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, { title: 'Intro image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
    return r.canceled || !localStudioPath(r.filePaths[0]) ? undefined : r.filePaths[0];
  });
  handle('studio:show', (_e, file: string) => {
    if (localStudioPath(file) && within(file) && fs.existsSync(file)) shell.showItemInFolder(file);
  });
  handle('studio:open', (_e, file: string) => {
    if (typeof file === 'string' && within(file) && fs.existsSync(file)) return shell.openPath(file);
  });
  handle('studio:openFolder', (_e, which: 'reels' | 'music') => {
    const dir = which === 'music' ? musicDir() : reelsDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  handle('studio:exportDir:choose', () => reelsDir());
  handle('studio:exportDir:reset', () => reelsDir());
  return async () => {
    closing = true;
    const active = [...jobs.values()];
    for (const job of active) job.abort();
    await Promise.allSettled(active.map(job => job.done));
  };
}

function guessFormat(file: string, formats: FormatId[]): FormatId {
  const m = path.basename(file).match(/_(tiktok|reels|shorts|youtube1440|youtube)(?:_nomusic)?\.mp4$/);
  return (m?.[1] as FormatId) ?? formats[0];
}

/**
 * Score a reel clip by what it really shows: only the kills still marked inside its trim (teammates'
 * kills are gone once the feed rows are read), with the clip's rating and AI hype kept.
 */
export function rescore(c: ReelClip, src: ClipSidecar | undefined): ReelClip {
  if (!src || c.external) return c;
  const hits = c.hits.filter((h) => h > c.in + 0.05 && h < c.out - 0.02);
  const original = src.events.filter((e) => e.type === 'kill');
  const kills = hits.map((h) => {
    const at = src.startTimeEpoch + h * 1000;
    const near = original.reduce<typeof original[number] | undefined>((best, e) => (Math.abs(e.at - at) < 1500 && (!best || Math.abs(e.at - at) < Math.abs(best.at - at)) ? e : best), undefined);
    return { ...(near ?? { type: 'kill' as const }), at };
  });
  const events = [...src.events.filter((e) => e.type !== 'kill'), ...kills];
  const { score } = scoreClip({ ...src, events });
  return { ...c, kills: kills.length, score };
}
