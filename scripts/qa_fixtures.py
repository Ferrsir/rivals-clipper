"""Shared headless QA fixtures: synthetic clips plus the production main-process backend.
Nothing here reads a real profile, account, camera or clip library.
"""
import json
import subprocess
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "renderer/index.html"
BACKEND = ROOT / "scripts/qa-backend.cjs"

HEROES = ["Magik", "Luna Snow", "Storm", "Hela", "Psylocke", None]
MAPS = ["Tokyo 2099", "Yggsgard", "Klyntar", None]


def make_clips(root: Path, count: int = 9):
    """Synthetic 2 s H.264 clips (game + optional mic track) with varied metadata."""
    clips = root / "clips"
    clips.mkdir(parents=True, exist_ok=True)
    media, cover = root / "fixture.mp4", root / "fixture.cover.jpg"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                    "color=0x132836:s=640x360:d=2:r=30,drawgrid=w=40:h=40:t=1:c=0x25485a",
                    "-f", "lavfi", "-i", "sine=f=440:d=2", "-f", "lavfi", "-i", "sine=f=660:d=2",
                    "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(media)], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(media), "-frames:v", "1", str(cover)], check=True)
    for i in range(count):
        when = 1765900000000 + 3600000 * i
        path = clips / f"clip-{i:02}.mp4"
        path.write_bytes(media.read_bytes())
        if i % 4 != 3:  # a few clips without covers exercise the fallback thumbnail
            (clips / f"clip-{i:02}.cover.jpg").write_bytes(cover.read_bytes())
        hits = [0, 1, 2, 3, 4, 5, 2, 1, 0][i % 9]
        data = dict(version=1, id=f"qa-{i}", videoFile=str(path), createdAt=when, startTimeEpoch=when,
                    durationMs=2000, trigger="manual" if i == 0 else "auto",
                    hero=HEROES[i % len(HEROES)],
                    match={k: v for k, v in {"map": MAPS[i % len(MAPS)], "gameType": "Quick Match" if i % 2 else "Competitive"}.items() if v},
                    events=[{"type": "kill", "at": when + 300 + 250 * k} for k in range(hits)] +
                           ([{"type": "assist", "at": when + 500}] if i == 8 else []),
                    ultUsedBeforeKills=False, video={"width": 640, "height": 360, "fps": 30},
                    audioTracks=[{"index": 0, "label": "game"}] + ([{"index": 1, "label": "mic"}] if i % 2 else []),
                    useMic=False, score=10 * hits, tags=(["multikill"] if hits >= 2 else []) + (["team-wipe"] if hits >= 5 else []),
                    scoreBreakdown={"kills": 10 * hits} if hits else {}, rating=(i % 6) or None)
        if i == 2:
            data["userDetails"] = {"title": "Four-hit clutch on Tokyo", "description": "Held the point alone.", "updatedAt": when}
            data["favoritedAt"] = when
        if i == 4:
            data["ai"] = {"tags": ["dive"], "summary": "Clean dive into the backline.", "hype": 8, "provider": "claude", "at": when}
        for key in ("rating", "hero"):
            if data[key] is None:
                del data[key]
        (clips / f"clip-{i:02}.json").write_text(json.dumps(data))
    return clips


class Backend:
    """JSON-lines client for scripts/qa-backend.cjs; serialised because Playwright callbacks may overlap."""

    def __init__(self, root: Path):
        self.proc = subprocess.Popen(["node", str(BACKEND), str(root)], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, text=True, bufsize=1)
        ready = json.loads(self.proc.stdout.readline())
        assert ready.get("ready"), ready
        self.lock, self.next = threading.Lock(), 0

    def call(self, ch, args):
        with self.lock:
            self.next += 1
            self.proc.stdin.write(json.dumps({"id": self.next, "ch": ch, "args": args or []}) + "\n")
            self.proc.stdin.flush()
            while True:
                msg = json.loads(self.proc.stdout.readline())
                if msg.get("id") == self.next:
                    break
        if not msg["ok"]:
            raise Exception(msg["error"])
        return msg["value"]

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(timeout=10)


# The shell's preload API. Library and sidecar writes go to the production backend;
# hardware, OS dialogs and AI providers are inert so nothing leaves the machine.
CLIPPER_INIT = r"""
const noop=()=>{};
window.qa={calls:[],dialogs:[]};
const be=(ch,...a)=>qaInvoke(ch,a);
window.confirm=m=>{qa.dialogs.push(['confirm',String(m)]);return !!window.qaConfirm;}; // native dialogs must never appear: tests assert qa.dialogs stays empty
window.alert=m=>{qa.dialogs.push(['alert',String(m)]);};
const aiState=()=>({provider:window.qaProvider||'none',onboarded:!!window.qaOnboarded,tagAuto:false,
  claude:{provider:'claude',installed:true,loggedIn:false},codex:{provider:'codex',installed:false,loggedIn:false}});
window.clipper={
  ai:{status:async()=>aiState(),use:async p=>{qa.calls.push(['ai:use',p]);window.qaProvider=p;window.qaOnboarded=true;return aiState();},
      install:async p=>qa.calls.push(['ai:install',p]),login:async p=>{qa.calls.push(['ai:login',p]);return {loggedIn:false};},
      logout:async p=>qa.calls.push(['ai:logout',p]),ask:async()=>{throw Error('offline')},onStatus:noop},
  status:async()=>(window.qaStatus||{msg:'Waiting for Marvel Rivals',engine:'local',detection:{running:false}}),
  onStatus:cb=>window.qaPushStatus=cb,onClip:cb=>window.qaClipSaved=cb,
  update:{status:async()=>(window.qaUpdate||{phase:'idle',current:'0.5.1'}),check:async()=>{qa.calls.push(['update:check']);if(window.qaFailUpdate)throw Error("Error invoking remote method 'update:check': Error: GitHub could not be reached.");return window.qaUpdateAfterCheck||{phase:'up-to-date',current:'0.5.1'};},
          install:async f=>{qa.calls.push(['update:install',f]);return {phase:'installing',current:'0.5.1',latest:'0.5.2',message:'Installing…'};},
          cancel:async()=>{qa.calls.push(['update:cancel']);return {phase:'available',current:'0.5.1',latest:'0.5.2'};},onStatus:cb=>window.qaPushUpdate=cb},
  betaState:async()=>({beta:false,accepted:true,enabled:false}),betaConsent:async()=>true,saveFeedback:async()=>false,
  getSettings:async()=>({rootFolder:window.qaRoot,manualClipHotkey:'F9',resolution:'native',fps:60,gameAudio:'game-only',recordMic:false,
     micDeviceId:'default',useMicInReelsByDefault:false,clipAssists:false,clipPractice:false,limitAutoClips:false,minimumFinalHits:2,
     preRollSeconds:4,postRollSeconds:3,chainSeconds:8,engine:'local',playerName:'',hudScale:1,hudAspect:0,readScreenText:true,detectionFps:10,localEncoder:'auto'}),
  setSettings:async p=>{qa.calls.push(['settings:set',p]);if(window.qaFailSave)throw Error("Error invoking remote method 'settings:set': Error: read-only");
    if(window.qaRejectRoot&&p.rootFolder!==window.qaRoot)throw Error("Error invoking remote method 'settings:set': Error: That folder can't be used (EACCES). Your library stays where it was.");return {...p,tagAuto:false};},
  listMics:async()=>[{id:'mic-1',name:'Headset Microphone',isDefault:true}],
  pickFolder:async()=>{qa.calls.push(['folder:pick']);return window.qaPick||null;},openFolder:async()=>qa.calls.push(['folder:open']),
  queryClips:q=>be('clips:query',q),clipFacets:()=>be('clips:facets'),listClips:()=>be('clips:query',{limit:200}).then(r=>r.items),
  setDetails:(f,t,d)=>be('clip:setDetails',f,t,d),setFavorite:(f,v)=>be('clip:setFavorite',f,v),setLocalMatch:(f,r)=>be('clip:setLocalMatch',f,r),
  rate:(f,r)=>be('clip:rate',f,r),setMic:(f,v)=>be('clip:setMic',f,v),deleteClip:f=>be('clip:delete',f),
  show:async f=>qa.calls.push(['clip:show',f]),exportClip:async(f,m)=>{qa.calls.push(['clip:export',f,m]);throw Error("Error invoking remote method 'clip:export': Error: No ffmpeg found to export with.");},
  aiTag:async()=>{throw Error('offline')},aiTagUntagged:async()=>0,setAutomaticTagging:async v=>v,paths:async()=>({}),
};
window.studioBridge={invoke:(ch,...a)=>be(ch,...a),on:noop,pathForFile:()=>''};
"""
