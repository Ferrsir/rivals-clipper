import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('clipper', {
  betaState: () => ipcRenderer.invoke('beta:state'),
  betaConsent: (enabled: boolean, evidence?: boolean) => ipcRenderer.invoke('beta:consent', enabled, evidence),
  saveFeedback: (data: unknown) => ipcRenderer.invoke('feedback:save', data),
  status: () => ipcRenderer.invoke('status'),
  listClips: () => ipcRenderer.invoke('clips:list'),
  queryClips: (q: unknown) => ipcRenderer.invoke('clips:query', q),
  clipFacets: () => ipcRenderer.invoke('clips:facets'),
  deleteClip: (videoFile: string) => ipcRenderer.invoke('clip:delete', videoFile),
  aiTag: (videoFile: string) => ipcRenderer.invoke('clip:aiTag', videoFile),
  aiTagUntagged: () => ipcRenderer.invoke('clips:aiTagUntagged'),
  setAutomaticTagging: (enabled: boolean) => ipcRenderer.invoke('ai:tagAuto', enabled),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: unknown) => ipcRenderer.invoke('settings:set', patch),
  listMics: () => ipcRenderer.invoke('mics:list'),
  setMic: (videoFile: string, useMic: boolean) => ipcRenderer.invoke('clip:setMic', videoFile, useMic),
  rate: (videoFile: string, rating: number) => ipcRenderer.invoke('clip:rate', videoFile, rating),
  setLocalMatch: (videoFile: string, reference: string) => ipcRenderer.invoke('clip:setLocalMatch', videoFile, reference),
  setDetails: (videoFile: string, title: string, description: string) => ipcRenderer.invoke('clip:setDetails', videoFile, title, description),
  setFavorite: (videoFile: string, favorite: boolean) => ipcRenderer.invoke('clip:setFavorite', videoFile, favorite),
  show: (videoFile: string) => ipcRenderer.invoke('clip:show', videoFile),
  exportClip: (videoFile: string, withMic: boolean) => ipcRenderer.invoke('clip:export', videoFile, withMic),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  openFolder: () => ipcRenderer.invoke('folder:open'),
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    install: (provider: string) => ipcRenderer.invoke('ai:install', provider),
    login: (provider: string) => ipcRenderer.invoke('ai:login', provider),
    use: (provider: string) => ipcRenderer.invoke('ai:use', provider),
    logout: (provider: string) => ipcRenderer.invoke('ai:logout', provider),
    onStatus: (cb: (s: unknown) => void) => ipcRenderer.on('ai-status', (_e, s) => cb(s)),
  },
  paths: () => ipcRenderer.invoke('app:paths'),
  update: {
    status: () => ipcRenderer.invoke('update:status'),
    check: () => ipcRenderer.invoke('update:check'),
    install: (force?: boolean) => ipcRenderer.invoke('update:install', force === true),
    cancel: () => ipcRenderer.invoke('update:cancel'),
    onStatus: (cb: (s: unknown) => void) => ipcRenderer.on('update-status', (_e, s) => cb(s)),
  },
  onStatus: (cb: (s: unknown) => void) => ipcRenderer.on('status', (_e, s) => cb(s)),
  onClip: (cb: (c: unknown) => void) => ipcRenderer.on('clip-saved', (_e, c) => cb(c)),
});

// Generic bridge for the Studio module, so it can add channels without editing this file.
// Only channels starting with "studio:" pass through.
const allowed = (ch: string) => typeof ch === 'string' && ch.startsWith('studio:');
contextBridge.exposeInMainWorld('studioBridge', {
  invoke: (ch: string, ...args: unknown[]) => (allowed(ch) ? ipcRenderer.invoke(ch, ...args) : Promise.reject(new Error(`Blocked channel ${ch}`))),
  on: (ch: string, cb: (...args: unknown[]) => void) => {
    if (allowed(ch)) ipcRenderer.on(ch, (_e, ...args) => cb(...args));
  },
  /** Path of a file dropped onto the page (Electron no longer puts it on File). */
  pathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});

// Community client bridge: only "community:" channels pass through (kept separate to stay out of the main API).
const communityAllowed = (ch: string) => typeof ch === 'string' && ch.startsWith('community:');
contextBridge.exposeInMainWorld('communityBridge', {
  invoke: (ch: string, ...args: unknown[]) => (communityAllowed(ch) ? ipcRenderer.invoke(ch, ...args) : Promise.reject(new Error(`Blocked channel ${ch}`))),
});

// Impact Overview bridge: only "impact:" channels pass through.
const impactAllowed = (ch: string) => ['impact:get', 'impact:analyze', 'impact:cancel', 'impact:ai'].includes(ch);
contextBridge.exposeInMainWorld('impactBridge', {
  invoke: (ch: string, ...args: unknown[]) => (impactAllowed(ch) ? ipcRenderer.invoke(ch, ...args) : Promise.reject(new Error(`Blocked channel ${ch}`))),
  on: (ch: string, cb: (payload: unknown) => void) => { if (ch === 'impact:progress') ipcRenderer.on(ch, (_e, payload) => cb(payload)); },
});

window.addEventListener('error', event => ipcRenderer.send('diagnostics:error', event.error?.stack || event.message));
window.addEventListener('unhandledrejection', event => ipcRenderer.send('diagnostics:error', String(event.reason?.stack || event.reason)));
