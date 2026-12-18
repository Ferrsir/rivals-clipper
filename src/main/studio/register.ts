// The Studio's main-process side: IPC handlers on "studio:*" channels (see docs/studio-interface.md).

import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { AiClient } from '../ai-auth';
import { listClips } from '../clip-store';
import { Library, queryClips, type ClipQuery, type ClipSort } from '../library';
import { Settings, paths } from '../settings';
import type { ClipSidecar } from '../../shared/types';
import type { FormatId, FreeMedia, PublishPlatform, PublishRequest, ReelClip, ReelIdea, ReelProject, RenderRequest, StudioInit } from '../../shared/studio';
import { reviseReel, musicIdeas, pickClips, postCaption, tweakStyle, writeCaptions } from './ai';
import { findFfmpeg } from './ffmpeg-bin';
import { aiIdeas, quickIdeas } from './ideas';
import * as openverse from './openverse';
import { PublishService } from './publish';
import { Vault } from './publish/vault';
import { FORMATS, FORMAT_LIST, getFormat } from './formats';
import { MusicLibrary } from './music-library';
import { findFont, planFor, renderProject } from './pipeline';
import { createProject, newId, ProjectStore, projectFromIdea, reelClipFromSidecar, sanitizeAssets, sanitizeProject, reconcileProjectSources } from './projects';
import { describeFit, duration as reelSeconds, fitToTarget, requestedSeconds } from './fit';
import { locateFace } from './overlay';
import { TRADE_S, scanClip, trimAround, type ClipScan } from './clip-filter';
import { dropWhileDead, ownRows, rowOnsets, withFeedRows } from './feed-rows';
import { classifyRow, judgeHits, learnNames, namesFromSetting, readOwnRow, rowAtOnset, type OnsetRead } from './feed-names';
import { joinStreaks, keepStreaksTogether } from './streaks';
import { faceTargets, sceneCuts, shotCropX, songBreak, splitIntoShots, targetFor } from './shots';
import { externalClip } from './projects';
import { probeMedia } from './assets';
import { ScreenOcr } from '../vision/ocr';
import { findSong, readIntent, styleFromPrompt } from './intent';
import { checkClip, describeRules, filterLibrary, hasRules, heroOf, mergeRules, readClipRules, requireSupportedClipRules, type ClipRules } from './clip-rules';
import { HeroChecks, checkHeroes } from './hero-check';
import { scoreClip } from '../scoring';
import { detectMoments, expandOwnFootage } from './moments';
import { SpeechTools } from './tools';
import { assignSpeakers, hookEnd, linesToSubtitles, transcribe } from './speech';
import { aiCast, autoCast, localSynth } from './voices';
import { IMAGE_EXTS, VIDEO_EXTS, importAssets } from './assets';
import { reviewRenderedReel } from './review';
import { aiMusicPrompt, sourcesFor, suggestFromLibrary } from './suggest';
import { STYLES, clone, getStyle } from './styles';

/** A hook clip's defaults: the song at 16% under it, and its last frame held one beat. */
export const HOOK = { musicLevel: 0.16, holdBeats: 1 };

export interface StudioContext {
  getSettings: () => Settings;
  ffmpegPath: () => string | undefined;
  ai?: AiClient;
}

export function registerStudio(ctx: StudioContext): () => Promise<void> {
  let closing = false;
  const root = () => ctx.getSettings().rootFolder;
  const p = () => paths(root());
  const studioDir = () => path.join(root(), 'studio');
  const musicDir = () => path.join(root(), 'music');
  const defaultReelsDir = () => path.join(root(), 'exports', 'reels');
  // Studio's own preferences (the export folder), kept next to the projects.
  const prefsFile = () => path.join(studioDir(), 'prefs.json');
  const readPrefs = (): { exportDir?: string } => {
    try {
      const j = JSON.parse(fs.readFileSync(prefsFile(), 'utf8'));
      return j && typeof j === 'object' ? j : {};
    } catch {
      return {};
    }
  };
  const writePrefs = (patch: { exportDir?: string }) => {
    fs.mkdirSync(studioDir(), { recursive: true });
    fs.writeFileSync(prefsFile(), JSON.stringify({ ...readPrefs(), ...patch }, null, 2));
  };
  /** Where exports go: the folder you picked, or <clips folder>\exports\reels. */
  const reelsDir = () => {
    const d = readPrefs().exportDir;
    return typeof d === 'string' && path.isAbsolute(d) ? d : defaultReelsDir();
  };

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
    let ai = { signedIn: false, provider: 'none' };
    try {
      if (ctx.ai) ai = await ctx.ai.status();
    } catch {
      /* not signed in */
    }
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
      heroes = await checkHeroes({ ai: ctx.ai, ffmpeg: await ffmpeg().catch(() => undefined), checks: checks(), clips: all, wanted: rules.heroes.length ? rules.heroes : rules.notHeroes, signal });
    }
    const unknown = all.filter((c) => !heroOf(c, heroes) && c.events.some((e) => e.type === 'kill')).length;
    return { clips: filterLibrary(rules, all, heroes, opts), heroes, unknown };
  };
  /** Library clips limited to the ones you can see in the clip list (its filters), when the renderer sends them. */
  const onlyIds = (ids: unknown) => (Array.isArray(ids) && ids.length ? new Set(ids.filter((x): x is string => typeof x === 'string')) : undefined);

  handle('studio:autoFill', async (_e, proj: unknown, seconds: number, visible?: unknown) => {
    const saved = sanitizeProject(proj);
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
  handle('studio:projects:save', (_e, proj: unknown) => store().save(proj));
  handle('studio:projects:delete', (_e, id: string) => store().delete(id));
  handle('studio:projects:duplicate', (_e, id: string) => {
    const src = store().get(id);
    if (!src) throw new Error('Project not found');
    return store().save({ ...src, id: newId(), name: `${src.name} copy`, createdAt: Date.now(), lastExports: [] });
  });
  handle('studio:style', (_e, id: string) => getStyle(id));

  // ---------- planning ----------
  handle('studio:plan', (_e, proj: unknown) => {
    const project = reconcileProjectSources(sanitizeProject(proj), listClips(p().clips, 1000));
    const fmt = getFormat(project.format);
    return planFor(project, analysisFor(project), project.fps, fmt.maxSeconds);
  });

  // ---------- rendering ----------
  const jobs = new Map<string, { abort: () => void; done: Promise<void> }>();
  handle('studio:render', async (e, proj: unknown, req: RenderRequest) => {
    const project = reconcileProjectSources(sanitizeProject(proj), listClips(p().clips, 1000));
    const jobId = newId();
    const ac = new AbortController();
    const ff = await findFfmpeg(ctx.ffmpegPath());
    if (!ff.ok || !ff.path) throw new Error(ff.problem ?? 'ffmpeg not available');
    if (closing) throw new Error('The app is closing');
    const formats = (Array.isArray(req?.formats) ? req.formats : [project.format]).filter((f): f is FormatId => f in FORMATS);
    const request: RenderRequest = { preview: !!req?.preview, formats, noMusicCopy: !!req?.noMusicCopy, gpu: !!req?.gpu };
    const enc = request.gpu && ff.gpuEncoders.length ? { name: ff.gpuEncoders[0] as 'h264_nvenc' } : { name: process.platform === 'win32' ? 'h264_mf' as const : 'libx264' as const };
    const send = (msg: object) => {
      if (!e.sender.isDestroyed()) e.sender.send('studio:render:progress', { jobId, ...msg });
    };
    const done = (async () => {
      try {
        const files = await renderProject({
          ffmpeg: ff.path!,
          project,
          analysis: analysisFor(project),
          ai: ctx.ai,
          req: request,
          studioDir: studioDir(),
          reelsDir: reelsDir(),
          fontFile: findFont(),
          encoder: enc,
          onProgress: (pr) => send(pr),
          signal: ac.signal,
          synth: project.voices?.on ? localSynth({ ffmpeg: ff.path!, tools: speechTools(), progress: (m, pct) => send({ stage: 'assemble', pct: pct ?? 0.99, message: m }) }) : undefined,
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
    return music().import(list, (msg) => {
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
    const project = reconcileProjectSources(sanitizeProject(proj), listClips(p().clips, 1000));
    const fmt = getFormat(project.format);
    const tl = planFor(project, null, project.fps, fmt.maxSeconds);
    const seconds = Math.max(fmt.idealSeconds[0], tl.duration || fmt.idealSeconds[1]);
    return { ranked: suggestFromLibrary(music().list(), project.style, fmt, seconds), sources: sourcesFor(fmt, project.style), note: fmt.music.note, seconds };
  });
  handle('studio:music:aiIdeas', async (_e, proj: unknown) => {
    const project = reconcileProjectSources(sanitizeProject(proj), listClips(p().clips, 1000));
    const fmt = getFormat(project.format);
    const tl = planFor(project, null, project.fps, fmt.maxSeconds);
    const prompt = aiMusicPrompt({
      format: fmt,
      style: project.style,
      reelSeconds: Math.max(fmt.idealSeconds[0], tl.duration),
      heroes: project.clips.map((c) => c.hero).filter((h): h is string => !!h),
      tags: project.clips.flatMap((c) => c.tags),
      library: music()
        .list()
        .map((t) => ({ title: t.title, artist: t.artist, bpm: t.analysis?.bpm })),
    });
    return musicIdeas(ctx.ai, prompt);
  });

  // ---------- AI ----------
  handle('studio:ai:reviseReel', async (_e, proj: unknown, request: string, assets?: unknown) => {
    const text = String(request ?? '');
    const saved = sanitizeProject(proj);
    const rules = mergeRules(saved.clipRules, readClipRules(text), text);
    requireSupportedClipRules(rules);
    const current = reconcileProjectSources(saved, listClips(p().clips, 1000));
    const extra = sanitizeAssets(assets).filter(a => fs.existsSync(a.file) && !(current.assets ?? []).some(b => b.file === a.file));
    current.assets = [...(current.assets ?? []), ...extra];
    current.clipRules = hasRules(rules) ? rules : undefined;
    const allowed = await allowedLibrary(current.clipRules);
    const revised = await reviseReel(ctx.ai, current, text, allowed.clips);
    const { project, notes } = await finishPlan(revised.project, text);
    return { project, summary: [revised.summary, ...notes].join(' ') };
  });
  handle('studio:ai:reviewReel', async (_e, proj: unknown, file: string, request: string) => {
    if (typeof file !== 'string' || !within(file) || !fs.existsSync(file) || !/\.mp4$/i.test(file)) throw new Error('Select an existing rendered reel inside your clips or export folder.');
    const project = reconcileProjectSources(sanitizeProject(proj), listClips(p().clips, 1000));
    return reviewRenderedReel({ ai:ctx.ai, ffmpeg:await ffmpeg(), file, project, analysis:analysisFor(project), request:String(request ?? ''), reviewDir:path.join(studioDir(), 'reviews'), referenceImages:['style-feed.jpg','style-gameplay.jpg'].map(name=>path.join(studioDir(),'references',name)) });
  });
  handle('studio:ai:status', async () => (ctx.ai ? ctx.ai.status() : { signedIn: false, provider: 'none' }));
  handle('studio:ai:tweakStyle', (_e, proj: unknown, request: string) => tweakStyle(ctx.ai, sanitizeProject(proj).style, String(request ?? '')));
  handle('studio:ai:captions', (_e, proj: unknown, request: string, lines: number) => writeCaptions(ctx.ai, sanitizeProject(proj), String(request ?? ''), Math.max(2, Math.min(20, Number(lines) || 6))));
  handle('studio:ai:postCaption', (_e, proj: unknown) => {
    const project = reconcileProjectSources(sanitizeProject(proj), listClips(p().clips, 1000));
    return postCaption(ctx.ai, project, getFormat(project.format));
  });
  handle('studio:ai:pickClips', async (_e, proj: unknown, seconds: number, visible?: unknown) => {
    const saved = sanitizeProject(proj);
    requireSupportedClipRules(saved.clipRules);
    const project = reconcileProjectSources(saved, listClips(p().clips, 1000));
    const fmt = getFormat(project.format);
    const shown = onlyIds(visible);
    const all = (await allowedLibrary(project.clipRules)).clips.filter((c) => !shown || shown.has(c.id));
    if (!all.length) throw new Error(project.clipRules ? `No clips follow this reel's rules (${describeRules(project.clipRules)}).` : 'No clips match your filters.');
    const ids = await pickClips(ctx.ai, all, fmt, project.style.name, Number(seconds) || fmt.idealSeconds[1]);
    const byId = new Map<string, ClipSidecar>(all.map((c) => [c.id, c]));
    return ids.map((id) => reelClipFromSidecar(byId.get(id)!));
  });

  // ---------- ideas ----------
  const libraryClips = () => listClips(p().clips, 1000).filter((c) => fs.existsSync(c.videoFile));
  handle('studio:ideas:quick', (_e, format: FormatId) => quickIdeas(libraryClips(), music().list(), getFormat(format)));
  handle('studio:ideas:ai', async (_e, format: FormatId, request: string, count?:number, assets?: unknown) => {
    const text = String(request ?? '');
    const rules = readClipRules(text);
    requireSupportedClipRules(rules);
    const ff = await ffmpeg();
    const own = sanitizeAssets(assets).filter(a => fs.existsSync(a.file));
    // Videos added before moment detection existed get their action moments now.
    for (const a of own) if (a.kind === 'video' && a.moments === undefined && a.durationSec) a.moments = await detectMoments(ff, a.file, a.durationSec, a.hasAudio !== false);
    const allowed = await allowedLibrary(rules);
    if (hasRules(rules) && !allowed.clips.some((c) => c.events.some((e) => e.type === 'kill')) && !own.some((a) => a.kind === 'video')) {
      throw new Error(`None of your clips follow "${describeRules(rules)}".${rules.heroes.length && allowed.unknown ? ` ${allowed.unknown} clip${allowed.unknown === 1 ? ' has' : 's have'} no usable hero label and ${allowed.unknown === 1 ? 'was' : 'were'} skipped.` : ''}`);
    }
    return aiIdeas(ctx.ai, { clips: allowed.clips, rules: hasRules(rules) ? rules : undefined, tracks: music().list(), format: getFormat(format), request: text, count:count===1 ? 1 : 5, ffmpeg:ff, assets: own });
  });
  /**
   * Everything after the AI's plan that makes it a finished edit: a song from your library when none was
   * picked, the length you asked for (pulling in more kill clips or dropping weak ones), and faces located
   * for picture overlays. Returns notes for the "current step" display.
   */
  const speechTools = () => new SpeechTools(path.join(studioDir(), 'tools'));
  /**
   * "make them have subtitles": what's said in the clips, as English lines, with who says each one
   * (from the AI). "ai voices for them talking": a voice per character reads those lines.
   */
  const addSpeech = async (project: ReelProject, request: string, wantSubs: boolean, wantVoices: boolean, notes: string[], signal?: AbortSignal, untilWord?: string) => {
    const ff = await ffmpeg();
    const keepLanguage = /\b(original|japanese|native) (language|audio|subtitles?|subs)\b|\bdon'?t translate\b/i.test(request);
    // A hook (your own clip before the gameplay) ends just after its last word, never mid-word.
    const hook = project.clips[0]?.external && !project.clips[0].songSync && project.clips.some(c => !c.external) ? project.clips[0] : undefined;
    if (wantSubs || wantVoices || hook) {
      // Only transcribe when the plan has no lines of its own (your words win).
      const sources = [...new Set(project.clips.map(c => c.videoFile))].filter(file => file === hook?.videoFile || !(project.subtitles ?? []).some(t => project.clips.find(c => c.uid === t.clipUid)?.videoFile === file));
      let whisper: { bin: string; model: string } | undefined;
      for (const file of sources) {
        const used = project.clips.filter(c => c.videoFile === file);
        const from = Math.max(0, Math.min(...used.map(c => c.in)) - 0.5);
        // Look a little past the hook's end, in case it cuts in before the word you named.
        const to = Math.min(Math.max(...used.map(c => c.durationSec)), Math.max(...used.map(c => c.out)) + (file === hook?.videoFile && untilWord ? 4 : 0.5));
        try {
          whisper ??= await speechTools().whisper(undefined, 'small', signal);
          const heard = await transcribe({ ffmpeg: ff, whisper, clip: used[0], from, to, keepLanguage, signal });
          if (hook && file === hook.videoFile) {
            const end = hookEnd(heard.words, hook, untilWord);
            if (end !== undefined && end > hook.in + 0.3 && Math.abs(end - hook.out) > 0.02) {
              notes.push(`Ended the hook at ${end.toFixed(2)} s, just after ${untilWord ? `"${untilWord}"` : 'its last word'}, so the line finishes.`);
              hook.out = end;
            }
          }
          if (!wantSubs && !wantVoices) continue;
          if (file === hook?.videoFile && (project.subtitles ?? []).some(t => t.clipUid === hook.uid)) continue;
          let lines = heard.lines;
          if (lines.length && ctx.ai) lines = await assignSpeakers({ ai: ctx.ai, ffmpeg: ff, clip: used[0], lines, request, signal }).catch(() => lines);
          if (!lines.length) continue;
          project.subtitles = [...(project.subtitles ?? []), ...linesToSubtitles(lines, project.clips, file)];
          notes.push(`Subtitled ${lines.length} spoken line${lines.length === 1 ? '' : 's'}${heard.language && heard.language !== 'en' && !keepLanguage ? ` (translated from ${heard.language})` : ''}.`);
        } catch (error) {
          notes.push(wantSubs || wantVoices ? `Couldn't make subtitles (${(error as Error).message}).` : `Couldn't check where the hook's last word ends (${(error as Error).message}).`);
          break;
        }
      }
      if ((wantSubs || wantVoices) && !(project.subtitles ?? []).length) notes.push('No speech was found for subtitles. Write the lines in your prompt (e.g. Gojo: "Throughout heaven and earth...") and they will be used.');
    }
    if (wantVoices) {
      // Lines you wrote without a speaker are read by one voice.
      project.subtitles = (project.subtitles ?? []).map(t => (t.speaker ? t : { ...t, speaker: 'Narrator' }));
      const speakers = [...new Set(project.subtitles.map(t => t.speaker!))];
      if (speakers.length) {
        const cast = ctx.ai ? await aiCast(ctx.ai, speakers, request) : autoCast(speakers, project.voices?.cast);
        project.voices = { on: true, cast, duck: project.voices?.duck ?? 0.25, volume: project.voices?.volume ?? 1.1 };
        notes.push(`AI voices: ${cast.map(r => `${r.speaker} (${r.voice.replace(/^piper:[a-z]{2}_[A-Z]{2}-/, '').replace(/-\w+$/, '')})`).join(', ')}. They're made on your PC with Piper; the first render downloads each voice once.`);
      }
    }
  };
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
    const targets = faceTargets(request);
    const faces = (project.overlays ?? []).filter(o => o.anchor === 'face' && !o.track?.length);
    if (faces.length && ctx.ai) {
      const ff = await ffmpeg();
      // One search per picture and moment, shared by every excerpt cut from the same video.
      const found = new Map<string, Awaited<ReturnType<typeof locateFace>>>();
      let ok = 0;
      let failed = '';
      for (const ov of faces) {
        const clip = project.clips.find(c => c.uid === ov.clipUid);
        if (!clip) continue;
        // Only the part of the clip that is used, so the AI looks closely where it matters.
        const from = Math.max(ov.from, clip.in);
        const to = Math.min(ov.to, clip.out);
        if (to - from < 0.1) continue;
        const key = [clip.videoFile, ov.image, from, to].join('|');
        try {
          // Who this picture goes on ("magik icon on maki"), so each picture finds its own person.
          // A picture whose file name doesn't say who it is ("download.png") takes the next unclaimed name, in prompt order.
          const all = project.overlays ?? [];
          const freeTargets = targets.filter(t => !all.some(o => targetFor(o.image, targets) === t.who));
          const freeImages = [...new Set(all.filter(o => !targetFor(o.image, targets)).map(o => o.image))];
          const who = targetFor(ov.image, targets) ?? freeTargets[freeImages.indexOf(ov.image)]?.who;
          const what = who ? `${who}'s face (the person called ${who}). ${request.slice(0, 300)}` : request.slice(0, 400);
          if (!found.has(key)) found.set(key, await locateFace(ff, ctx.ai, clip, { ...ov, from, to }, what, signal, !!clip.shotOf));
          ov.track = found.get(key);
          ok++;
        } catch (error) {
          failed = (error as Error).message;
        }
      }
      // A shot where that person isn't on screen drops the picture; the crop of each shot follows its faces.
      project.overlays = (project.overlays ?? []).filter(o => !(o.track && !o.track.length));
      for (const c of project.clips) {
        if (!c.shotOf) continue;
        const x = shotCropX(project.overlays, c.uid);
        if (x !== undefined) c.cropX = x;
      }
      if (ok) notes.push('Found the face for your picture overlay.');
      if (failed) notes.push(`Couldn't find the face for your picture (${failed}); it sits where the AI first placed it.`);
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
    if (intent.subtitles || intent.voices || hookClip) await addSpeech(project, request, intent.subtitles, intent.voices, notes, signal, intent.untilWord);
    if (intent.faceOverlay && !(project.overlays ?? []).length) notes.push(!(project.assets ?? []).some(a => a.kind === 'image') ? 'Add the picture you want on their face (drop it in with your clip) and make the reel again.' : "The AI didn't place your picture; try naming who it goes on, e.g. \"put the Deadpool icon on Gojo's face\".");
    return { project, notes };
  };
  handle('studio:ideas:apply', async (_e, idea: ReelIdea, request?: string) => {
    const rules = readClipRules(String(request ?? ''));
    requireSupportedClipRules(rules);
    const built = projectFromIdea(idea, libraryClips(), music().list());
    if (hasRules(rules)) built.clipRules = rules;
    const { project, notes } = await finishPlan(built, String(request ?? ''));
    return { ...store().save(project), buildNotes: notes };
  });
  handle('studio:assets:pick', async (e, kind?: 'video' | 'image' | 'any') => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const filters = kind === 'image' ? [{ name: 'Pictures', extensions: IMAGE_EXTS }] : kind === 'video' ? [{ name: 'Videos', extensions: VIDEO_EXTS }] : [{ name: 'Videos and pictures', extensions: [...VIDEO_EXTS, ...IMAGE_EXTS] }];
    const r = await dialog.showOpenDialog(win!, { title: 'Add your clips or pictures', properties: ['openFile', 'multiSelections'], filters });
    return r.canceled ? [] : importAssets(await ffmpeg(), r.filePaths);
  });
  handle('studio:assets:import', async (_e, files: unknown) =>
    importAssets(await ffmpeg(), (Array.isArray(files) ? files : []).filter((f): f is string => typeof f === 'string' && path.isAbsolute(f) && fs.existsSync(f))),
  );

  // ---------- royalty-free music and pictures ----------
  const imagesDir = () => path.join(studioDir(), 'images');
  handle('studio:free:search', (_e, kind: 'audio' | 'image', q: string) => openverse.search(kind === 'image' ? 'image' : 'audio', String(q ?? ''), { pageSize: 20, minSeconds: kind === 'image' ? undefined : 20 }));
  const freeItem = (m: FreeMedia, kind: FreeMedia['kind']): FreeMedia => {
    if (!m || typeof m !== 'object' || typeof m.url !== 'string' || !/^https:\/\//i.test(m.url)) throw new Error('Not a download');
    return { ...m, kind, credit: openverse.creditFor(m) };
  };
  handle('studio:free:downloadMusic', async (e, item: FreeMedia) => {
    const m = freeItem(item, 'audio');
    if (!e.sender.isDestroyed()) e.sender.send('studio:music:progress', { message: `Downloading ${m.title}` });
    const file = await openverse.download(m, musicDir());
    return music().addDownloaded(file, { title: m.title, artist: m.creator, credit: m.credit, sourceUrl: m.landingUrl ?? m.url, tags: ['free', m.license] });
  });
  handle('studio:free:downloadImage', async (_e, item: FreeMedia) => {
    const m = freeItem(item, 'image');
    const file = await openverse.download(m, imagesDir());
    return { file, credit: m.credit };
  });

  // ---------- publishing ----------
  const vault = new Vault(path.join(app.getPath('userData'), 'studio-accounts.bin'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptString(t),
    decrypt: (b) => safeStorage.decryptString(b),
  });
  const publisher = new PublishService({
    vault,
    openBrowser: (url) => void shell.openExternal(url),
    loginWindow: (url, isDone) =>
      new Promise((resolve, reject) => {
        const win = new BrowserWindow({ width: 520, height: 720, title: 'Connect Instagram', autoHideMenuBar: true, webPreferences: { partition: 'persist:studio-meta-login', sandbox: true } });
        let finished = false;
        const check = (u: string) => {
          if (finished || !isDone(u)) return;
          finished = true;
          resolve(u);
          win.close();
        };
        win.webContents.on('will-redirect', (_ev, u) => check(u));
        win.webContents.on('did-navigate', (_ev, u) => check(u));
        win.webContents.on('did-redirect-navigation', (_ev, u) => check(u));
        win.on('closed', () => !finished && reject(new Error('Sign-in window was closed.')));
        void win.loadURL(url);
      }),
  });
  const platformOf = (x: unknown): PublishPlatform => {
    if (x === 'youtube' || x === 'tiktok' || x === 'instagram') return x;
    throw new Error('Unknown platform');
  };
  handle('studio:publish:status', () => publisher.status());
  handle('studio:publish:configure', (_e, pl: string, cfg: object) => publisher.configure(platformOf(pl), (cfg ?? {}) as never));
  handle('studio:publish:connect', (_e, pl: string) => publisher.connect(platformOf(pl)));
  handle('studio:publish:disconnect', (_e, pl: string, forget: boolean) => publisher.disconnect(platformOf(pl), !!forget));
  handle('studio:publish:upload', (e, req: PublishRequest) => {
    const platform = platformOf(req?.platform);
    const file = String(req?.file ?? '');
    if (!within(file) || !/\.mp4$/i.test(file)) throw new Error('Only exported reels can be uploaded.');
    const clean: PublishRequest = {
      platform,
      file,
      title: String(req.title ?? '').slice(0, 200),
      description: String(req.description ?? '').slice(0, 5000),
      tags: (Array.isArray(req.tags) ? req.tags : []).filter((t) => typeof t === 'string').slice(0, 30),
      privacy: req.privacy === 'private' || req.privacy === 'unlisted' ? req.privacy : 'public',
      shorts: !!req.shorts,
    };
    const uploadId = newId();
    const send = (msg: object) => {
      if (!e.sender.isDestroyed()) e.sender.send('studio:publish:progress', { uploadId, platform, ...msg });
    };
    void (async () => {
      send({ stage: 'uploading', pct: 0, message: 'Starting upload' });
      try {
        const r = await publisher.upload(clean, (pr) => send(pr));
        send({ stage: 'done', pct: 1, message: r.message, url: r.url });
      } catch (err) {
        send({ stage: 'error', pct: 0, message: 'Upload failed', error: (err as Error).message });
      }
    })();
    return { uploadId };
  });

  // ---------- files ----------
  handle('studio:pickImage', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, { title: 'Intro image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
    return r.canceled ? undefined : r.filePaths[0];
  });
  handle('studio:show', (_e, file: string) => {
    if (typeof file === 'string' && fs.existsSync(file)) shell.showItemInFolder(file);
  });
  handle('studio:open', (_e, file: string) => {
    if (typeof file === 'string' && within(file) && fs.existsSync(file)) return shell.openPath(file);
  });
  handle('studio:openFolder', (_e, which: 'reels' | 'music') => {
    const dir = which === 'music' ? musicDir() : reelsDir();
    fs.mkdirSync(dir, { recursive: true });
    return shell.openPath(dir);
  });
  handle('studio:exportDir:choose', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showOpenDialog(win!, { title: 'Save reels to', defaultPath: reelsDir(), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return reelsDir();
    fs.mkdirSync(r.filePaths[0], { recursive: true });
    writePrefs({ exportDir: r.filePaths[0] });
    return reelsDir();
  });
  handle('studio:exportDir:reset', () => {
    writePrefs({ exportDir: undefined });
    return reelsDir();
  });
  handle('studio:openExternal', (_e, url: string) => {
    if (typeof url === 'string' && /^https:\/\/[^\s]+$/i.test(url)) return shell.openExternal(url);
  });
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
