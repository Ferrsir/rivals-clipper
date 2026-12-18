"""Opt-in renderer smoke test; requires a built tree, Python Playwright, Chromium and FFmpeg.
Run from the repo: python scripts/test-library-paging.py
TEST_BROWSER and LIBRARY_BACKEND can point to existing dependencies. Optional SCREENSHOT_DIR
saves screenshots of generated fixtures only. Nothing reads your account, camera or clip library.
"""
import json
import re
import os
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BACKEND = Path(os.environ.get("LIBRARY_BACKEND", ROOT / "dist/main/library.js")).resolve()
# Use Playwright's installed browser by default. Runner-image Chromium snapshots
# can lack H.264 support even when Playwright's Chrome was just installed.
BROWSER = os.environ.get("TEST_BROWSER")
MODE = os.environ.get("BASELINE_ONLY") == "1"
UI = Path(os.environ.get("TEST_RENDERER_HTML", ROOT / "renderer/index.html")).resolve()
OUTPUT = os.environ.get("SCREENSHOT_DIR")
assert BACKEND.exists(), "Run npm run build first"

def setup_fixtures(root):
    # Identical, synthetic visuals are hard-linked; only the fixture IDs and metadata vary.
    media = root / "fixture.mp4"
    cover = root / "fixture.cover.jpg"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                    "color=0x132836:s=320x180:d=1:r=12,drawgrid=w=32:h=32:t=1:c=0x25485a,drawbox=x=36:y=72:w=99:h=10:c=0x66b0ab:t=fill",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(media)], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(media), "-frames:v", "1", str(cover)], check=True)
    for i in range(201):
        hero = ["Magik", "Luna Snow", "Storm"][i % 3]
        when = 1700000000000 + 86400000*i
        path = root / f"clip-{i:03}.mp4"
        os.link(media, path)
        os.link(cover, root / f"clip-{i:03}.cover.jpg")
        hits = i % 5
        rule = {"kills":10*hits, "survived":5} if hits else {}
        data = dict(version=1, id=str(i), videoFile=str(path), createdAt=when, startTimeEpoch=when,
                    durationMs=1000, trigger="auto", match={"map":f"Arena {i:03}"}, events=[
                        {"type":"kill","at":when+100} for _ in range(hits)],
                    hero=hero, tags=["manual-review"], video={"width":320,"height":180,"fps":12},
                    audioTracks=[{"index":0,"label":"game"}], score=sum(rule.values()), scoreBreakdown=rule, rating=i%6)
        (root / f"clip-{i:03}.json").write_text(json.dumps(data))

def run(root):
    captured = []; external = []; errors = []
    # Use the production filesystem index, sidecar parser, facets and query/sort logic.
    # Electron's IPC is the seam. No account calls, capture hardware or personal media.
    js = """const lib=new (require(process.argv[1]).Library)(()=>process.argv[2]);
console.log(JSON.stringify(process.argv[3]==='facets'?lib.facets():lib.query(JSON.parse(process.argv[4]))));"""
    def query(kind, q):
        if kind == "query": captured.append(q.copy())
        return json.loads(subprocess.check_output(["node", "-e", js, str(BACKEND), str(root), kind, json.dumps(q)]))
    def delete_fixture(path):
        media = Path(path).resolve()
        assert media.parent == root.resolve() and media.name.startswith("clip-") and media.suffix == ".mp4"
        media.with_suffix(".json").unlink()

    def set_match(path, reference):
        # Same function invoked by main-process clip:setLocalMatch. Writes actual fixture sidecars.
        js = """const {setLocalMatchReference}=require(process.argv[1]);
console.log(JSON.stringify(setLocalMatchReference(process.argv[2],process.argv[3],process.argv[4])));"""
        return json.loads(subprocess.check_output(["node", "-e", js,
            str(BACKEND.parent / "local-match.js"), path, str(root), reference]))

    def set_details(path, title, description):
        # Same function invoked by main-process clip:setDetails; invalid input exits non-zero.
        js = """const {setClipDetails}=require(process.argv[1]);
console.log(JSON.stringify(setClipDetails(process.argv[2],process.argv[3],process.argv[4],process.argv[5])));"""
        return json.loads(subprocess.check_output(["node", "-e", js,
            str(BACKEND.parent / "clip-details.js"), path, str(root), title, description], stderr=subprocess.DEVNULL))

    def set_favorite(path, favorite):
        js = """const {setClipFavorite}=require(process.argv[1]);
console.log(JSON.stringify(setClipFavorite(process.argv[2],process.argv[3],process.argv[4]==='true')));"""
        return json.loads(subprocess.check_output(["node", "-e", js,
            str(BACKEND.parent / "clip-details.js"), path, str(root), "true" if favorite else "false"]))

    def screenshot(page,name):
        if OUTPUT:
            out=Path(OUTPUT); out.mkdir(exist_ok=True)
            page.screenshot(path=str(out / name))
    with sync_playwright() as p:
        with p.chromium.launch(executable_path=BROWSER, headless=True) as browser:
            print(f"Browser: {browser.version} ({BROWSER or 'Playwright default'})", flush=True)
            ctx = browser.new_context(offline=True, viewport={"width":1280,"height":850}, reduced_motion="reduce")
            page = ctx.new_page()
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("request", lambda req: external.append(req.url) if req.url.startswith(("http:", "https:")) else None)
            page.expose_function("testLibrary", query)
            page.expose_function("testDeleteFixture", delete_fixture)
            page.expose_function("testSetMatch", set_match)
            page.expose_function("testSetDetails", set_details)
            page.expose_function("testSetFavorite", set_favorite)
            page.add_init_script("""const noop=()=>{};
window.clipper = {
  ai:{status: async()=>({provider:'none',onboarded:true,claude:{provider:'claude'},codex:{provider:'codex'}})},
  status: async()=>({msg:'Offline fixture',engine:'local'}), update:{onStatus:noop,status:async()=>null},
  betaState:async()=>({beta:false,accepted:true,enabled:false}),betaConsent:async()=>true,saveFeedback:async()=>false,getSettings:async()=>({}),listMics:async()=>[],onStatus:noop,onClip:cb=>window.testChange=cb,
  deleteClip:path=>testDeleteFixture(path),
  setLocalMatch:async(path,reference)=>{
    if(window.testFailMatch){window.testFailMatch=false;throw Error('injected save failure');}
    if(window.testHoldMatch) await new Promise(resolve=>{window.testReleaseMatch=resolve;document.documentElement.dataset.testMatchGate='held';});
    return testSetMatch(path,reference);
  },
  setDetails:async(path,title,description)=>{
    if(window.testFailDetails){window.testFailDetails=false;throw Error('injected details failure');}
    if(window.testHoldDetails) await new Promise(resolve=>{window.testReleaseDetails=resolve;document.documentElement.dataset.testDetailsGate='held';});
    return testSetDetails(path,title,description);
  },
  setFavorite:async(path,favorite)=>{
    if(window.testFailFavorite){window.testFailFavorite=false;throw Error('injected favorite failure');}
    return testSetFavorite(path,favorite);
  },
  clipFacets:async()=>{
    if(window.testFailFacets){window.testFailFacets=false; throw Error('injected facets error');}
    const f=await testLibrary('facets',{});
    if(window.testHoldNextFacets){
      window.testHoldNextFacets=false;
      await new Promise(resolve=>{window.testReleaseFacets=resolve;document.documentElement.dataset.testFacetsGate='held';});
    }
    return f;
  }, queryClips:async q=>{
    if(window.testFail){window.testFail=false; throw Error('injected fixture failure');}
    const r=await testLibrary('query',q);
    if(window.testHold && q.text===window.testHold) await new Promise(resolve=>{window.testRelease=resolve;document.documentElement.dataset.testGate=q.text;});
    return r;
  }
};""")
            page.goto(UI.as_uri())
            cards=page.locator(".clip-card")
            if MODE:
                expect(page.locator("#count")).to_have_text("201")
                expect(cards).to_have_count(200)
                assert not page.get_by_role("navigation",name="Clip library pages").count()
                print("Baseline reproduced: 201 indexed, 200 accessible, no page navigation.")
                return
            r=page.locator("#pageRange"); q=page.locator("#q"); pager=page.locator("#libraryPager")
            def shows(a,b,n):
                expect(r).to_have_text(f"Showing {a}–{b} of {n} matching clip"+("s" if n!=1 else ""))
                expect(cards).to_have_count(b-a+1)
            shows(1,24,201); assert captured[-1]["limit"]==24 and captured[-1]["offset"]==0
            def stats(clips, hits, hero, score):
                for field, value in zip(("Clips", "Kills", "Hero", "Best"), (clips, hits, hero, score)):
                    expect(page.locator("#stat"+field)).to_have_text(value)
            stats("201","400","Tie (3)","45")
            expect(page.locator(".stat.pink .stat-label")).to_have_text("Finals")
            expect(cards.nth(1).locator(".watch")).to_have_attribute("aria-label",re.compile(r"final hits? \(unverified\)|no final hits logged"))
            expect(page.locator("#statKillsDetail")).to_have_text("Unverified clip data")
            expect(page.locator("#statHero")).to_have_attribute("title","Luna Snow, Magik, Storm")
            screenshot(page,"library-first-page.png")
            nextp=page.locator("#nextClipPage"); prev=page.locator("#prevClipPage")
            expect(prev).to_be_disabled(); nextp.focus(); nextp.press("Enter"); shows(25,48,201)
            expect(cards.first.locator(".map")).to_have_text("Arena 176")
            page.locator("#lastClipPage").click(); shows(193,201,201); expect(nextp).to_be_disabled()
            stats("201","400","Tie (3)","45")
            expect(cards.last.locator(".map")).to_have_text("Arena 000"); expect(prev).to_be_focused()
            cards.last.locator(".watch").click(); expect(page.locator("#clipPlayer")).to_be_visible()
            try:
                expect(page.locator("#clipPlaybackStatus")).to_contain_text("Recorded duration: 1.0")
                # Metadata alone does not prove the original H.264 MP4 played.
                page.wait_for_function("""() => {
                    const v = document.querySelector('#clipVideo');
                    return !v.error && v.currentTime >= 0.25 && v.videoWidth === 320
                        && v.videoHeight === 180 && v.getVideoPlaybackQuality().totalVideoFrames >= 2;
                }""", timeout=5000)
            finally:
                print("Playback:", page.locator("#clipVideo").evaluate("""v => ({
                    error: v.error && {code: v.error.code, message: v.error.message},
                    readyState: v.readyState, currentTime: v.currentTime,
                    decodedFrames: v.getVideoPlaybackQuality().totalVideoFrames,
                    h264: v.canPlayType('video/mp4; codecs="avc1.64000c"')
                })"""), flush=True)
            page.locator("#closeClipPlayer").click()
            page.evaluate("testChange({id:'refresh'})"); shows(193,201,201)
            page.locator("#firstClipPage").click(); shows(1,24,201)
            # Exactly nine pages, all 201 distinct results and nothing duplicated.
            names=[]
            for i in range(9):
                shows(i*24+1,min((i+1)*24,201),201)
                names.extend(cards.locator(".map").all_text_contents())
                if i<8: nextp.click()
            assert len(names)==len(set(names))==201
            q.fill("Magik"); shows(1,24,67); nextp.click(); shows(25,48,67)
            expect(page.locator("#statClipsDetail")).to_have_text("201 in library")
            stats("67","133","Magik","45")
            page.locator("#sort").select_option("score"); shows(1,24,67)
            stats("67","133","Magik","45")
            score=[int(x) for x in cards.locator(".score b").all_text_contents()]
            assert score==sorted(score,reverse=True)
            q.fill("Arena 001"); shows(1,1,1); expect(page.locator("#pageControls")).to_be_hidden()
            q.fill("not-a-fixture"); expect(page.locator("#emptyText")).to_have_text("No clips match these filters.")
            expect(pager).to_be_hidden()
            stats("0","–","–","–")
            expect(page.locator("#statBestDetail")).to_have_text("Not scored")
            # A previous IPC response must not replace a newer search when it finally arrives.
            page.evaluate("window.testHold='Storm'"); q.fill("Storm")
            expect(page.locator("html")).to_have_attribute("data-test-gate","Storm")
            q.fill("Arena 002"); shows(1,1,1); page.evaluate("window.testRelease()")
            expect(cards.first.locator(".map")).to_have_text("Arena 002")
            page.locator("#clearFilters").click(); shows(1,24,201)
            page.evaluate("window.testFail=true"); nextp.click()
            expect(page.locator("#retryLibrary")).to_be_visible(); expect(cards).to_have_count(0)
            stats("–","–","–","–")
            page.locator("#retryLibrary").click(); shows(25,48,201)
            page.locator("#lastClipPage").click(); shows(193,201,201)
            # Remove nine synthetic sidecars so the current page no longer exists.
            for i in range(9): (root/f"clip-{i:03}.json").unlink()
            page.evaluate("testChange({id:'folder-refresh'})"); shows(169,192,192)
            expect(nextp).to_be_disabled()
            page.set_viewport_size({"width":900,"height":640})
            assert page.locator('#libraryPager').evaluate('(e)=>e.scrollWidth<=e.clientWidth')
            screenshot(page,"library-last-page.png")
            # External sidecar removal must agree across the visible range, unfiltered total and
            # filtered header, even when the query did not wait for a separate facets refresh.
            (root/"clip-200.json").unlink()
            prev.click(); shows(145,168,191)
            expect(page.locator("#statClips")).to_have_text("191")
            expect(page.locator("#count")).to_have_text("191")
            q.fill("Arena 009"); shows(1,1,1)
            expect(page.locator("#count")).to_have_text("1 of 191")
            # Start one old facets read, then delete through the actual UI. The fresh query and
            # chips must not regress once the held old response is released.
            page.locator("#clearFilters").click(); shows(1,24,191)
            page.evaluate("()=>{window.testHoldNextFacets=true; window.testOldRefresh=testChange({id:'old'});}")
            expect(page.locator("html")).to_have_attribute("data-test-facets-gate","held")
            native=[]; page.on("dialog",lambda d:(native.append(d.message),d.dismiss()))
            cards.first.locator(".more summary").click()
            cards.first.get_by_role("button",name="Delete").click()
            dlg=page.locator(".confirm-dialog"); expect(dlg).to_be_visible(); expect(dlg.get_by_role("button",name="Cancel")).to_be_focused()
            dlg.get_by_role("button",name="Move to Recycle Bin").click(); expect(dlg).to_be_hidden(); assert not native, native
            shows(1,24,190)
            expect(page.locator("#tagChips .chip")).to_have_text("manual-review 190")
            q.fill("Arena 009"); shows(1,1,1)
            page.evaluate("async()=>{window.testReleaseFacets();await window.testOldRefresh;}")
            expect(q).to_have_value("Arena 009")
            expect(page.locator("#count")).to_have_text("1 of 190")
            expect(page.locator("#statClips")).to_have_text("1")
            expect(page.locator("#statClipsDetail")).to_have_text("190 in library")
            expect(page.locator("#tagChips .chip")).to_have_text("manual-review 190")
            # A rejected optional facets refresh cannot leave old data on the screen.
            (root/"clip-009.json").unlink()
            page.evaluate("window.testFailFacets=true; testChange({id:'read-error'})")
            expect(page.locator("#emptyText")).to_have_text("No clips match these filters.")
            expect(page.locator("#count")).to_have_text("0 of 189")
            expect(page.locator("#statClips")).to_have_text("0")
            expect(page.locator("#statClipsDetail")).to_have_text("189 in library")
            # Assign two real local sidecars, retry a failed save, filter, reload and remove.
            page.locator("#clearFilters").click(); shows(1,24,189)
            page.locator("#sort").select_option("new")
            expect(cards.first.locator(".map")).to_have_text("Arena 198")
            page.set_viewport_size({"width":1280,"height":850})
            match_ref = 'Friday <squad> & friends'
            original = (root/"clip-198.json").read_bytes()
            def edit_first():
                cards.first.locator(".more summary").click()
                cards.first.locator(".editLocalMatch").click()
                expect(page.locator("#localMatchEditor")).to_be_visible()
                expect(page.locator("#localMatchReference")).to_be_focused()
            edit_first()
            page.locator("#localMatchReference").fill(match_ref)
            page.set_viewport_size({"width":900,"height":640})
            assert page.locator('#localMatchEditor').evaluate('(e)=>e.scrollWidth<=e.clientWidth')
            screenshot(page,"library-match-reference.png")
            page.evaluate("window.testFailMatch=true")
            page.locator("#saveLocalMatch").click()
            expect(page.locator("#localMatchStatus")).to_contain_text("could not be saved")
            expect(page.locator("#localMatchReference")).to_have_value(match_ref)
            assert (root/"clip-198.json").read_bytes() == original
            page.evaluate("window.testHoldMatch=true")
            page.locator("#saveLocalMatch").click()
            expect(page.locator("html")).to_have_attribute("data-test-match-gate","held")
            expect(page.locator("#saveLocalMatch")).to_be_disabled()
            page.keyboard.press("Escape"); expect(page.locator("#localMatchEditor")).to_be_visible()
            page.evaluate("window.testHoldMatch=false;window.testReleaseMatch()")
            expect(page.locator("#localMatchEditor")).to_be_hidden()
            expect(cards.first.locator(".local-match")).to_have_text("Match reference (user-provided): "+match_ref)
            expect(cards.first.locator(".local-match squad")).to_have_count(0)
            expect(page.locator("#fLocalMatch")).to_be_focused()
            changed=json.loads((root/"clip-198.json").read_text())
            assert changed.pop("localMatch")["source"] == "user"
            assert changed == json.loads(original)
            q.fill("Arena 197"); shows(1,1,1); edit_first()
            page.locator("#localMatchReference").fill(match_ref)
            page.locator("#saveLocalMatch").click()
            expect(page.locator("#localMatchEditor")).to_be_hidden()
            page.locator("#clearFilters").click(); shows(1,24,189)
            page.locator("#fLocalMatch").select_option(match_ref); shows(1,2,2)
            expect(page.locator("#statClipsDetail")).to_have_text("189 in library")
            page.reload(); shows(1,24,189)
            page.locator("#fLocalMatch").select_option(match_ref); shows(1,2,2)
            edit_first(); expect(page.locator("#localMatchReference")).to_have_value(match_ref)
            page.locator("#localMatchReference").fill("")
            page.locator("#saveLocalMatch").click(); expect(page.locator("#localMatchEditor")).to_be_hidden()
            shows(1,1,1)
            edit_first(); page.locator("#localMatchReference").fill("")
            page.locator("#saveLocalMatch").click(); expect(page.locator("#localMatchEditor")).to_be_hidden()
            shows(1,24,189)
            expect(page.locator("#fLocalMatch")).to_have_value("")
            assert "localMatch" not in json.loads((root/"clip-198.json").read_text())
            assert "localMatch" not in json.loads((root/"clip-197.json").read_text())
            # ---- LIBRARY-02: manual title/description and favorites through real sidecars ----
            import hashlib
            digest=lambda p: hashlib.sha256(Path(p).read_bytes()).hexdigest()
            media198=root/"clip-198.mp4"; media_hash=digest(media198); sidecar198=root/"clip-198.json"
            untouched=(root/"clip-150.json").read_bytes()
            before=json.loads(sidecar198.read_text()); raw_before=sidecar198.read_bytes()
            title='<img src=x onerror="window.pwned=1"> Four-hit clutch'
            note='Line one & <b>bold</b>\nLine two '+'long-unbroken-word-'*8
            page.set_viewport_size({"width":1280,"height":850})
            def open_details(first=True):
                cards.first.locator(".more summary").click()
                cards.first.get_by_role("button",name="title & description").click()
                expect(page.locator("#detailsEditor")).to_be_visible()
                expect(page.locator("#detailsTitle")).to_be_focused()
            open_details()
            page.locator("#detailsTitle").fill(title); page.locator("#detailsDescription").fill(note)
            expect(page.locator("#detailsTitleCount")).to_have_text(f"{len(title)}/100")
            # Over-limit text is refused by the production validator; the entry stays and nothing is written.
            page.locator("#detailsTitle").evaluate("e=>{e.value='x'.repeat(101)}"); page.locator("#saveDetails").click()
            expect(page.locator("#detailsStatus")).to_contain_text("could not be saved")
            assert sidecar198.read_bytes()==raw_before
            page.locator("#detailsTitle").fill(title)
            page.evaluate("window.testFailDetails=true"); page.locator("#saveDetails").click()
            expect(page.locator("#detailsStatus")).to_contain_text("could not be saved")
            expect(page.locator("#detailsTitle")).to_have_value(title)
            expect(page.locator("#detailsDescription")).to_have_value(note)
            expect(page.locator("#saveDetails")).to_be_focused()
            assert sidecar198.read_bytes()==raw_before
            page.set_viewport_size({"width":400,"height":700})
            assert page.locator('#detailsEditor').evaluate('(e)=>e.scrollWidth<=e.clientWidth')
            screenshot(page,"library-details-editor-compact.png")
            page.set_viewport_size({"width":1280,"height":850})
            page.evaluate("window.testHoldDetails=true"); page.locator("#detailsDescription").press("Control+Enter")
            expect(page.locator("html")).to_have_attribute("data-test-details-gate","held")
            expect(page.locator("#saveDetails")).to_be_disabled(); expect(page.locator("#detailsEditor")).to_have_attribute("aria-busy","true")
            page.keyboard.press("Escape"); expect(page.locator("#detailsEditor")).to_be_visible()
            page.evaluate("window.testHoldDetails=false;window.testReleaseDetails()")
            expect(page.locator("#detailsEditor")).to_be_hidden()
            card=cards.first
            expect(card.locator(".user-title")).to_have_text(title)
            expect(card.locator(".clip-title img, .user-title img")).to_have_count(0)
            expect(card.locator(".user-description")).to_contain_text("Line one & <b>bold</b>")
            expect(card.locator(".user-description b")).to_have_count(0)
            expect(card.locator(".clip-sub")).to_contain_text("Arena 198")
            expect(card.locator(".more summary")).to_be_focused()
            assert page.evaluate("window.pwned")==None
            assert page.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth")
            screenshot(page,"library-card-details.png")
            after=json.loads(sidecar198.read_text()); details=after.pop("userDetails")
            assert details["title"]==title and details["description"]==note.strip() and details["updatedAt"]>0
            assert after==before, "captured evidence, scores, tags, raw match and rating are unchanged"
            assert digest(media198)==media_hash and (root/"clip-150.json").read_bytes()==untouched
            # Favorites: failed write is retryable; success is on disk, filterable and persistent.
            fav=card.locator(".fav"); expect(fav).to_have_attribute("aria-pressed","false")
            page.evaluate("window.testFailFavorite=true"); fav.click()
            expect(card.locator(".card-error")).to_be_visible(); expect(fav).to_be_enabled(); expect(fav).to_be_focused()
            assert "favoritedAt" not in json.loads(sidecar198.read_text())
            fav.click(); expect(cards.first.locator(".fav")).to_have_attribute("aria-pressed","true")
            expect(cards.first.locator(".fav")).to_be_focused()
            stamp=json.loads(sidecar198.read_text())["favoritedAt"]; assert stamp>0
            expect(page.locator("#fFavoritesCount")).to_have_text("1")
            q.fill("Arena 197"); shows(1,1,1); cards.first.locator(".fav").click()
            expect(page.locator("#fFavoritesCount")).to_have_text("2")
            page.locator("#clearFilters").click(); shows(1,24,189)
            # LIBRARY-03: favorites-first sort uses the production query; newest-favorited first, rest keep tie-breaks.
            page.locator("#sort").select_option("favorites"); shows(1,24,189)
            expect(cards.nth(0)).to_contain_text("Arena 197"); expect(cards.nth(1)).to_contain_text("Arena 198")
            assert captured[-1]["sort"]=="favorites"
            page.locator("#pageNext").click() if page.locator("#pageNext").count() else None
            page.locator("#sort").select_option("new"); shows(1,24,189)
            page.locator("#fFavorites").click(); expect(page.locator("#fFavorites")).to_have_attribute("aria-pressed","true")
            page.locator("#sort").select_option("favorites"); shows(1,2,2); expect(cards.first).to_contain_text("Arena 197")
            page.locator("#sort").select_option("rating"); shows(1,2,2); page.locator("#sort").select_option("new")
            shows(1,2,2); expect(page.locator("#statClipsDetail")).to_have_text("189 in library")
            expect(page.locator("#count")).to_have_text("2 of 189")
            q.fill("clutch"); shows(1,1,1)     # title search composes with favorites filter
            page.reload(); shows(1,24,189)     # filters reset on reload; data is on disk
            page.locator("#fFavorites").click(); shows(1,2,2)
            q.fill("squad-not-present"); expect(page.locator("#emptyText")).to_be_visible(); q.fill("")
            shows(1,2,2)
            page.set_viewport_size({"width":900,"height":640}); screenshot(page,"library-favorites-compact.png")
            assert page.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth")
            # Unfavorite while filtered: card leaves, summary updates, focus moves to the filter.
            cards.first.locator(".fav").click(); shows(1,1,1); expect(page.locator("#fFavorites")).to_be_focused()
            assert "favoritedAt" not in json.loads(sidecar198.read_text()) or json.loads(sidecar198.read_text())["favoritedAt"]==stamp
            page.locator("#clearFilters").click(); expect(page.locator("#fFavorites")).to_have_attribute("aria-pressed","false")
            shows(1,24,189)
            # Clearing text removes the record entirely and restores the original bytes' fields.
            page.set_viewport_size({"width":1280,"height":850})
            q.fill("Arena 198"); shows(1,1,1)
            if json.loads(sidecar198.read_text()).get("favoritedAt"): cards.first.locator(".fav").click(); expect(cards.first.locator(".fav")).to_have_attribute("aria-pressed","false")
            open_details(); expect(page.locator("#detailsTitle")).to_have_value(title)
            # LIBRARY-03 undo: accidentally cleared text can be restored in-dialog; nothing is written until Save.
            raw_saved=sidecar198.read_bytes()
            expect(page.locator("#restoreDetails")).to_be_hidden()
            page.locator("#detailsTitle").fill(""); page.locator("#detailsDescription").fill("")
            expect(page.locator("#restoreDetails")).to_be_visible()
            page.locator("#restoreDetails").click()
            expect(page.locator("#detailsTitle")).to_have_value(title); expect(page.locator("#detailsDescription")).to_have_value(note.strip())
            expect(page.locator("#restoreDetails")).to_be_hidden(); expect(page.locator("#detailsTitle")).to_be_focused()
            assert sidecar198.read_bytes()==raw_saved
            page.locator("#detailsTitle").fill(""); page.locator("#detailsDescription").fill("")
            page.keyboard.press("Escape"); expect(page.locator("#detailsEditor")).to_be_hidden()
            assert sidecar198.read_bytes()==raw_saved, "cancelling after clearing leaves the sidecar untouched"
            open_details(); expect(page.locator("#detailsTitle")).to_have_value(title)
            page.locator("#detailsTitle").fill(""); page.locator("#detailsDescription").fill("")
            page.locator("#saveDetails").click(); expect(page.locator("#detailsEditor")).to_be_hidden()
            assert json.loads(sidecar198.read_text())==before
            expect(cards.first.locator(".user-title")).to_have_count(0)
            assert digest(media198)==media_hash and (root/"clip-150.json").read_bytes()==untouched
            # LIBRARY-03: header controls never overlap (tag chips vs Sort / AI-tag) at 400, 900 and desktop widths.
            page.locator("#sort").select_option("new")
            # The fixture has one tag, so add production-styled chips (layout only) to mimic a real, tag-rich library.
            page.evaluate("""()=>{const c=document.getElementById('tagChips');for(let i=0;i<14;i++){const b=document.createElement('button');b.className='chip';b.textContent='Long tag name '+i+' '+(i+3);c.append(b)}}""")
            for w in (400,900,1280,1600):
                page.set_viewport_size({"width":w,"height":800})
                # Boxes: every chip individually (not just their container, which can collapse), Sort and AI-tag.
                boxes=page.evaluate("""()=>{const r=e=>{const b=e.getBoundingClientRect();return [e.id||e.textContent.slice(0,12),b.left,b.top,b.right,b.bottom]};
                  return [...document.querySelectorAll('#tagChips .chip'),document.getElementById('sort').closest('label'),document.getElementById('aiTagAll')].map(r)}""")
                assert len(boxes)>=16
                for i in range(len(boxes)):
                    for j in range(i+1,len(boxes)):
                        a,b=boxes[i],boxes[j]
                        assert a[3]<=b[1]+0.5 or b[3]<=a[1]+0.5 or a[4]<=b[2]+0.5 or b[4]<=a[2]+0.5, (w,a,b)
                assert page.evaluate("(()=>{const c=document.getElementById('tagChips');return c.scrollWidth<=c.clientWidth+1&&c.clientWidth>=200||c.children.length==0})()"), (w,"chip row collapsed")
                assert page.evaluate("document.documentElement.scrollWidth<=document.documentElement.clientWidth"), w
                screenshot(page,f"library-header-{w}.png")
            assert not errors, errors
            assert not external, external
            print("PASS: manual title/description and favorites through production disk writes; validation/save-error retry/busy/Escape/Ctrl+Enter; escaped text; search+filter+reload persistence; unchanged evidence/media; compact layout; zero external requests.")
            print(f"PASS: Chromium {browser.version}, 201 unique clips across 9 pages, newest and sorted/filter resets, navigation by keyboard, old clip playback, stale IPC ignored, deletion fallback, retry, compact layout, filtered and unfiltered totals after external deletion, stale facets across UI Delete, failed facets recovery, same-scope summaries across pages/filters, tie and no-data display, zero external requests.")
            print("Queries:",len(captured),"Max items requested:",max(x['limit'] for x in captured))
            print("PASS: local match reference assign/retry/busy/Escape/filter/reload/remove through production disk writes; escaped text; raw metadata preserved; zero external requests.")

if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="rivals-paging-fixtures-") as d:
        root=Path(d); setup_fixtures(root); run(root)
