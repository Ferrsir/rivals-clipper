// Wraps Overwolf's recorder package: a rolling replay buffer of the game window,
// game audio on track 1 and (optionally) your mic on track 2.

import { app } from 'electron';
import path from 'node:path';
import { Settings, defaultBitrate, resolveResolution } from './settings';
import type { BufferInfo, ClipRecorder, GameProcess, MicDevice, SavedVideo } from './capture/types';

export type { BufferInfo, GameProcess } from './capture/types';

type RecorderApi = Electron.App['overwolf']['packages']['recorder'];
type ActiveReplay = Awaited<ReturnType<RecorderApi['captureReplay']>>;
type ReplayVideo = Parameters<NonNullable<Parameters<RecorderApi['captureReplay']>[1]>>[0];

/** AudioTracks is a bitmask: track 1 = 1, track 2 = 2. */
const TRACK_GAME = 1;
const TRACK_MIC = 2;

export class Recorder implements ClipRecorder {
  readonly kind = 'overwolf' as const;
  private active?: ActiveReplay;
  private opening = false;
  private stopWhenOpen = false;
  private replayGeneration = 0;
  info?: BufferInfo;

  constructor(private log: (msg: string, extra?: unknown) => void) {}

  get api(): RecorderApi {
    return app.overwolf.packages.recorder;
  }

  get ffmpegPath(): string | undefined {
    try {
      return this.api.ffmpegPath;
    } catch {
      return undefined;
    }
  }

  async listMics(): Promise<MicDevice[]> {
    const info = await this.api.queryInformation();
    return info.audio.inputDevices.map((d) => ({ id: d.id, name: d.name, isDefault: d.isDefault }));
  }

  async start(settings: Settings, game: GameProcess, clipsFolder: string): Promise<BufferInfo> {
    if (await this.api.isReplayActive()) await this.api.stopReplays();

    const info = await this.api.queryInformation();
    const primary = info.monitors.find((m) => m.isPrimary) ?? info.monitors[0];
    const native = primary ? { width: primary.rect.width, height: primary.rect.height } : { width: 1920, height: 1080 };
    const res = resolveResolution(settings.resolution, native);

    const builder = await this.api.createSettingsBuilder({ includeDefaultAudioSources: false });
    builder.videoSettings.baseWidth = res.width;
    builder.videoSettings.baseHeight = res.height;
    builder.videoSettings.outputWidth = res.width;
    builder.videoSettings.outputHeight = res.height;
    builder.videoSettings.fps = settings.fps;
    builder.videoEncoderSettings.bitrate = settings.bitrateKbps || defaultBitrate(res.height, settings.fps);
    // 1-second keyframes so clips start close to the moment we ask for.
    builder.videoEncoderSettings.keyint_sec = 1;

    // Prefer capturing the game itself. If we only know the game is running (no process info),
    // fall back to capturing the primary monitor, which also works for borderless fullscreen.
    const gameProcess = game.pid ?? (game.fullPath ? path.basename(game.fullPath) : undefined);
    if (gameProcess !== undefined) builder.addGameSource({ gameProcess, captureCursor: false });
    else if (primary) builder.addScreenSource({ monitorId: primary.id, captureCursor: false });
    else throw new Error('No game process and no monitor found to capture');

    if (settings.gameAudio === 'game-only' && game.fullPath) {
      builder.addApplicationAudioCapture({ processName: path.basename(game.fullPath) }, { tracks: TRACK_GAME });
    } else {
      builder.addAudioDefaultCapture('output', undefined, { tracks: TRACK_GAME });
    }

    let micRecorded = false;
    if (settings.recordMic) {
      const mics = info.audio.inputDevices;
      const chosen = settings.micDeviceId === 'default' ? undefined : mics.find((m) => m.id === settings.micDeviceId);
      if (chosen) builder.addAudioCapture({ id: chosen.id, name: chosen.name }, { tracks: TRACK_MIC });
      else builder.addAudioDefaultCapture('input', undefined, { tracks: TRACK_MIC });
      micRecorded = true;
    }

    const capture = builder.build();
    await this.api.startReplays(
      {
        bufferSecond: settings.bufferSeconds,
        rootFolder: clipsFolder,
        fileFormat: 'mp4',
        audioTrack: micRecorded ? TRACK_GAME | TRACK_MIC : TRACK_GAME,
        autoShutdownOnGameExit: true,
      },
      capture,
    );
    this.info = { width: res.width, height: res.height, fps: settings.fps, micRecorded, engine: 'overwolf', encoder: String(capture.videoEncoderSettings.type ?? '') || undefined };
    this.log('replay buffer started', { ...this.info, source: gameProcess ?? 'primary monitor', encoder: capture.videoEncoderSettings.type });
    return this.info;
  }

  async stop(): Promise<void> {
    this.stopClip();
    ++this.replayGeneration;
    this.opening = this.stopWhenOpen = false;
    this.active = undefined;
    this.info = undefined;
    if (await this.api.isReplayActive()) await this.api.stopReplays();
  }

  /** Start saving a clip that includes the last `pastDurationMs`. Keeps recording until stopClip(). */
  async startClip(fileName: string, pastDurationMs: number, onDone: (v: SavedVideo) => void): Promise<void> {
    if (this.clipInProgress) throw new Error('The previous Overwolf replay is still busy.');
    const generation = ++this.replayGeneration;
    this.opening = true;
    this.stopWhenOpen = false;
    let completed = false;
    try {
      const replay = await this.api.captureReplay({ fileName, pastDuration: pastDurationMs }, (video) => {
        if (completed) return;
        completed = true;
        if (generation === this.replayGeneration) {
          this.active = undefined;
          this.opening = this.stopWhenOpen = false;
        }
        onDone(toSaved(video));
      });
      if (completed) return; // some SDK completions can arrive before the launch promise resolves
      if (generation !== this.replayGeneration) { replay.stop(); return; }
      this.opening = false;
      this.active = replay;
      if (this.stopWhenOpen) replay.stop();
    } catch (err) {
      if (generation === this.replayGeneration) {
        this.active = undefined;
        this.opening = this.stopWhenOpen = false;
      }
      throw err;
    }
  }

  stopClip(): void {
    if (this.opening) this.stopWhenOpen = true;
    else this.active?.stop();
  }

  get clipInProgress(): boolean {
    return this.opening || this.active !== undefined;
  }
}

function toSaved(v: ReplayVideo): SavedVideo {
  return { filePath: v.filePath, duration: v.duration, startTimeEpoch: v.startTimeEpoch, error: v.error };
}
