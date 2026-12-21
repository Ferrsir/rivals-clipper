"""Headless QA for the Community tab: welcome/sign-in, first-time account creation, feed, clip page, engagement,
leaderboards, Clip of the Day, sharing and account deletion, at 400/900/1280 px.

Runs the REAL community server (in-process, fake OAuth provider, real ffmpeg thumbnails) and the REAL desktop client + IPC
handlers (scripts/qa-community-backend.cjs); Electron and the OAuth browser are stubbed. Needs: npm run build,
npm run server:build, Python Playwright with Chromium, ffmpeg, ffprobe and OpenSSL.
Run: python scripts/test-community-qa.py     Screenshots: SCREENSHOT_DIR=docs/ui/qa-2026-12/community-signin python ...
"""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlparse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from qa_fixtures import CLIPPER_INIT, ROOT, UI, make_clips  # noqa: E402

assert (ROOT / "dist/main/community/client.js").exists(), "Run npm run build first"
assert (ROOT / "dist-server/server/src/app.js").exists(), "Run npm run server:build first"
OUTPUT = os.environ.get("SCREENSHOT_DIR")
WIDTHS = (400, 900, 1280)


class CommunityBackend:
    def __init__(self, root: Path, allow=""):
        env = dict(os.environ, QA_ALLOW=allow, NODE_EXTRA_CA_CERTS=str(root / 'qa.crt'))
        self.proc = subprocess.Popen(["node", str(ROOT / "scripts/qa-community-backend.cjs"), str(root)], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, text=True, bufsize=1, env=env)
        ready = json.loads(self.proc.stdout.readline())
        assert ready.get("ready"), ready
        self.base = ready["base"]
        self.lock, self.next = threading.Lock(), 0

    def call(self, ch, args=None):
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


def run():
    with tempfile.TemporaryDirectory(prefix='sixstack-qa-community-') as folder:
        exercise(Path(folder))


def exercise(root):
    make_clips(root)
    # Chromium can decode VP9 in MP4 without platform H.264 support. Local publish still uses H.264 + game/mic.
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=12:d=8',
                    '-c:v', 'libvpx-vp9', '-speed', '6', '-threads', '2', str(root / 'feed.mp4')], check=True)
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
                    '-keyout', str(root / 'qa.key'), '-out', str(root / 'qa.crt')], stderr=subprocess.PIPE, check=True)
    key = subprocess.check_output(['openssl', 'pkey', '-in', str(root / 'qa.key'), '-pubout', '-outform', 'DER'])
    pin = base64.b64encode(hashlib.sha256(key).digest()).decode()
    be = CommunityBackend(root)
    errors, external, dialogs = [], [], []
    try:
        seeded = be.call("qa:seed")
        assert seeded["clips"] == 30, seeded
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True, args=["--allow-file-access-from-files", "--ignore-certificate-errors-spki-list=" + pin])
            ctx = browser.new_context(viewport={"width": 1280, "height": 900}, reduced_motion="reduce", bypass_csp=True)  # Playwright evaluates strings; page CSP is covered by assertions on src hosts
            # Only the local community server may be reached; everything else is blocked and recorded.
            def gate(route):
                if route.request.url.startswith(be.base):
                    return route.continue_()
                external.append(route.request.url)
                return route.abort()
            ctx.route(lambda url: url.startswith(("http:", "https:")), gate)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("dialog", lambda d: (dialogs.append(d.message), d.dismiss()))
            page.expose_function("qaInvoke", lambda ch, a: be.call(ch, a))
            page.add_init_script(f"window.qaRoot={json.dumps(str(root))};window.qaOnboarded=true;" + CLIPPER_INIT +
                                 "window.clipper.betaState=async()=>({beta:true,accepted:false,enabled:false});"
                                 "window.clipper.betaConsent=async(logs,names)=>window.qa.choice=[logs,names];"
                                 "window.communityBridge={invoke:(ch,...a)=>qaInvoke(ch,a)};")
            page.set_default_timeout(10000)
            page.goto(UI.as_uri())

            def shots(name):
                if not OUTPUT:
                    return
                out = Path(OUTPUT); out.mkdir(parents=True, exist_ok=True)
                for w in WIDTHS:
                    page.set_viewport_size({"width": w, "height": 900}); page.wait_for_timeout(250)
                    page.screenshot(path=str(out / f"{name}-{w}.png"))
                page.set_viewport_size({"width": 1280, "height": 900})

            def no_sideways_scroll(label):
                for w in WIDTHS:
                    page.set_viewport_size({"width": w, "height": 900}); page.wait_for_timeout(120)
                    assert page.evaluate("""() => {
                        const title = document.querySelector('#pageTitle').getBoundingClientRect();
                        const status = document.querySelector('#status').getBoundingClientRect();
                        return title.right <= status.left || title.bottom <= status.top;
                    }"""), f"{label} status overlaps title at {w}px"
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), f"{label} scrolls sideways at {w}px"
                page.set_viewport_size({"width": 1280, "height": 900})

            def login(code=None, cancel=False):
                be.call("qa:login", [{"cancel": True} if cancel else {"code": code}])

            consent = page.get_by_role("dialog", name="Private beta consent")
            expect(consent).to_be_visible()
            expect(consent.get_by_text("Local kill-feed names")).to_be_visible()
            shots("00-beta-consent")
            consent.get_by_role("button", name="Continue without saving names").click()
            assert page.evaluate("window.qa.choice") == [False, False]
            page.reload()
            consent.get_by_role("button", name="Allow local names and continue").click()
            assert page.evaluate("window.qa.choice") == [False, True]
            view = page.locator("#tab-community")
            tab = page.locator('.tab[data-tab="community"]')
            expect(tab).to_be_visible()
            tab.click()
            expect(view).to_be_visible()

            print('welcome', flush=True)
            # ---------- welcome ----------
            expect(page.get_by_role("heading", name="Share your best plays with friends")).to_be_visible()
            expect(view.get_by_text("We never see or store your password")).to_be_visible()
            expect(view.get_by_text("Stays on your PC")).to_be_visible()
            expect(view.locator("summary")).to_have_text("Private beta · all Pro features unlocked")
            view.locator("summary").click()
            expect(view.get_by_text("Advanced AI editing")).to_be_visible()
            expect(view.get_by_text("Not built yet").first).to_be_visible()
            btn = view.locator(".community-provider")
            expect(btn).to_have_text("Continue with Discord")
            expect(view.get_by_text("Continue with Google")).to_have_count(0)
            assert view.get_by_role("link", name="Terms").get_attribute("href").endswith("/terms")
            assert view.get_by_role("link", name="Privacy summary").get_attribute("href").endswith("/privacy")
            no_sideways_scroll("welcome")
            view.locator("summary").click()
            shots("01-welcome")
            be.call("qa:google", [True])
            tab.click()
            expect(btn).to_have_text(["Continue with Discord", "Continue with Google"])
            shots("01-both-providers")
            be.call("qa:google", [False])

            print('errors: server unreachable, allow-list rejection, cancelled', flush=True)
            # ---------- errors: server unreachable, allow-list rejection, cancelled ----------
            be.call("qa:serverUrl", ["https://127.0.0.1:9"])
            tab.click()
            expect(view.get_by_text("community server is not reachable")).to_be_visible()
            shots("02-error-server-unreachable")
            be.call("qa:serverUrl", [be.base])
            view.get_by_role("button", name="Retry").click()
            expect(btn).to_be_visible()

            be.call("qa:allow", [["discord:friend"]])
            login("fake:stranger:Stranger:s@example.com")
            btn.click()
            expect(page.locator("#tab-community .community-alert")).to_contain_text("not on the private beta list")
            expect(btn).to_be_enabled()  # can retry
            shots("03-error-not-on-allow-list")
            login(cancel=True)
            btn.click()
            expect(page.locator("#tab-community .community-alert")).to_contain_text("cancelled")
            be.call("qa:allow", [[]])  # back to the default invitation list

            print('first time: OAuth -> account creation', flush=True)
            # ---------- first time: OAuth -> account creation ----------
            login("fake:me:Meeee:m@example.com")
            btn.click()
            expect(page.get_by_role("heading", name="Create your SixStack account")).to_be_visible(timeout=15000)
            create = view.get_by_role("button", name="Create my account")
            expect(create).to_be_disabled()
            name = page.locator("#cNewName")
            expect(name).to_have_value("")
            name.fill("ab")
            expect(page.locator("#cNameHelp")).to_contain_text("3-24 letters")
            name.fill("Aria")  # taken by a seeded user (case-insensitive)
            expect(page.locator("#cNameHelp")).to_contain_text("taken")
            name.fill("shit_head")
            expect(page.locator("#cNameHelp")).to_contain_text("different display name")
            name.fill("NovaStorm")
            expect(page.locator("#cNameHelp")).to_contain_text("NovaStorm is available")
            page.locator("#cGameName").fill("NovaStorm#99")
            expect(create).to_be_disabled()  # age + terms + privacy still unticked
            page.locator("#cAge").check(); page.locator("#cTerms").check()
            expect(create).to_be_disabled()
            page.locator("#cPriv").check()
            expect(create).to_be_enabled()
            shots("04-create-account")
            no_sideways_scroll("create-account")
            create.click()

            print('signed in: feed', flush=True)
            # ---------- signed in: the vertical feed ----------
            expect(view.locator(".community-subtab").first).to_be_visible(timeout=15000)
            slides = view.locator(".cf-slide")
            current = view.locator(".cf-slide.current")
            expect(slides.first).to_be_visible(timeout=15000)
            expect(current).to_have_count(1)
            assert slides.count() == 20, slides.count()
            assert page.evaluate("document.querySelector('#tab-community').classList.contains('is-feed')")
            # Full-height, one clip at a time.
            vh = page.evaluate("({s: document.querySelector('.cf-scroller').clientHeight, h: document.querySelector('.cf-slide').getBoundingClientRect().height})")
            assert abs(vh["s"] - vh["h"]) <= 1 and vh["s"] > 400, vh
            expect(view.locator(".cf-title").first).to_have_text("Triple with a twist 3")  # newest first
            # Every shared clip shows a real thumbnail (the sharer's cover or the server's frame), not a placeholder icon.
            page.wait_for_function("[...document.querySelectorAll('#tab-community .cf-poster[src]')].length >= 7 && [...document.querySelectorAll('#tab-community .cf-poster[src]')].every(i => i.complete && i.naturalWidth > 0)", timeout=15000)
            # The current clip autoplays, muted until the person unmutes; only the current and next clips hold a video.
            page.wait_for_function("(() => { const v = document.querySelector('.cf-slide.current video'); return v && v.currentTime > 0.4 && !v.paused; })()", timeout=15000)
            assert page.evaluate("document.querySelector('.cf-slide.current video').muted") is True
            assert page.evaluate("document.querySelectorAll('#tab-community video').length") <= 2
            assert page.evaluate("document.querySelector('.cf-slide.current').getAttribute('data-i')") == "0"
            # A view is counted after about 2 s of play, once.
            first_id = page.evaluate("document.querySelector('.cf-slide.current').dataset.clip")
            page.wait_for_function("(() => { const v = document.querySelector('.cf-slide.current video'); return v && v.currentTime > 2.4; })()", timeout=15000)
            page.wait_for_timeout(400)
            assert be.call('community:clip', [first_id])['stats']['views'] == 1
            # The overlay: title, @sharer, hero, Finals / Assists, time ago.
            overlay = current.locator(".cf-overlay")
            expect(overlay.locator(".cf-by")).to_have_text(re.compile("^@[A-Z]"))
            expect(overlay.locator(".cf-hero")).to_be_visible()
            expect(overlay.locator(".cf-counts")).to_have_text(re.compile(r"^\d+ Finals?( · \d+ Assists?)?$|^\d+ Assists?$"))
            expect(overlay.locator(".cf-ago")).to_have_text(re.compile("ago$|just now$|^[A-Z][a-z]{2} "))
            assert "(unverified)" not in view.inner_text()
            # Keyboard: arrows step one clip; the previous one pauses and its video is released.
            def idx():
                return int(page.evaluate("document.querySelector('.cf-slide.current').dataset.i"))
            page.keyboard.press("ArrowDown")
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '1'")
            page.wait_for_function("(() => { const v = document.querySelector('.cf-slide.current video'); return v && v.currentTime > 0.2; })()", timeout=15000)
            assert page.evaluate("[...document.querySelectorAll('#tab-community video')].filter(v => !v.paused).length") == 1
            assert page.evaluate("document.querySelectorAll('#tab-community video').length") <= 3
            page.keyboard.press("ArrowUp")
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '0'")
            # Mouse wheel: one step per gesture.
            page.mouse.move(640, 450)
            page.mouse.wheel(0, 240)
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '1'")
            page.wait_for_timeout(500)
            page.mouse.wheel(0, -240)
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '0'")
            # Unmute is remembered and applies to the next clip.
            page.get_by_role("button", name="Unmute").first.click()
            assert page.evaluate("localStorage.getItem('sixstack.community.muted')") == "0"
            page.keyboard.press("ArrowDown")
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '1'")
            page.wait_for_function("(() => { const v = document.querySelector('.cf-slide.current video'); return v && v.currentTime > 0.2; })()", timeout=15000)
            assert page.evaluate("document.querySelector('.cf-slide.current video').muted") is False
            page.get_by_role("button", name="Mute", exact=True).first.click()
            assert page.evaluate("localStorage.getItem('sixstack.community.muted')") == "1"
            page.keyboard.press("ArrowUp")
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '0'")
            # Reaching the end loads the next page (30 clips in all).
            for _ in range(17):
                page.keyboard.press("ArrowDown"); page.wait_for_timeout(120)
            expect(slides).to_have_count(30, timeout=15000)
            page.keyboard.press("End")
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '29'", timeout=15000)
            assert page.evaluate("document.querySelectorAll('#tab-community video').length") <= 3
            page.keyboard.press("Home")
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '0'", timeout=15000)
            shots("05-feed")
            no_sideways_scroll("feed")

            print('filters: one active state, Hero label, hero + top', flush=True)
            # ---------- top bar: compact filters share one active-state system ----------
            def style_of(sel):
                return page.evaluate("(sel) => { const c = getComputedStyle(document.querySelector(sel)); return [c.backgroundColor, c.borderTopColor, c.color].join('|'); }", sel)
            assert style_of('.cf-bar .community-seg[aria-pressed="true"]') == style_of('.community-subtab[aria-selected="true"]'), "active sort and active tab must look the same"
            for w in WIDTHS:
                page.set_viewport_size({"width": w, "height": 900}); page.wait_for_timeout(150)
                geo = page.evaluate("""() => { const l = document.querySelector('.cf-hero-filter span').getBoundingClientRect(), s = document.querySelector('#cFeedHero').getBoundingClientRect();
                    return { lh: l.height, lw: l.width, dy: Math.abs((l.top + l.height / 2) - (s.top + s.height / 2)), text: document.querySelector('.cf-hero-filter span').textContent }; }""")
                assert geo["text"] == "Hero" and geo["lh"] < 20 and geo["dy"] < 3, (w, geo)
            page.set_viewport_size({"width": 1280, "height": 900})
            view.locator("#cFeedHero").select_option("Storm")
            expect(view.locator(".cf-slide.current .cf-hero")).to_have_text("Storm")
            heroes = set(view.locator(".cf-slide .cf-hero").all_inner_texts())
            assert heroes == {"Storm"}, heroes
            view.locator("#cFeedHero").select_option("")
            view.get_by_role("button", name="Top this week").click()
            expect(view.locator('.community-seg[aria-pressed="true"]')).to_have_text("Top this week")
            expect(view.locator(".cf-slide").first.locator(".cf-title")).to_have_text("Last-second hold")  # 4 counted votes, L's subtract
            page.wait_for_function("document.querySelector('.cf-slide.current')?.dataset.i === '0'")
            shots("06-feed-top-week")

            print('the action rail: like, reactions, vote, comments, share, report', flush=True)
            # ---------- the action rail on the current clip ----------
            page.evaluate("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.qaCopied = t; } }, configurable: true })")
            expect(current.locator(".cf-title")).to_have_text("Last-second hold")
            expect(current.locator(".cf-by")).to_have_text("@Dax")
            expect(current.locator(".cf-hero")).to_have_text("Luna Snow")
            expect(current.locator(".cf-counts")).to_have_text("3 Finals · 3 Assists")
            rx = current.locator(".cf-rx button")
            assert [" ".join(t.split()) for t in rx.all_inner_texts()] == ["HYPE 2", "GG 2", "L 2"], rx.all_inner_texts()
            hype, gg, ell = rx.nth(0), rx.nth(1), rx.nth(2)
            hype.click()
            expect(hype).to_have_attribute("aria-pressed", "true")
            expect(hype).to_have_text(re.compile(r"^HYPE\s*3$"))
            gg.click()
            expect(hype).to_have_attribute("aria-pressed", "false")  # one reaction per account: switched
            expect(gg).to_have_attribute("aria-pressed", "true")
            gg.click()
            expect(gg).to_have_attribute("aria-pressed", "false")  # clicking the active one clears it
            expect(gg).to_have_text(re.compile(r"^GG\s*2$"))
            ell.click()
            expect(ell).to_have_attribute("aria-pressed", "true")
            expect(ell).to_have_text(re.compile(r"^L\s*3$"))
            ell.click()
            expect(ell).to_have_text(re.compile(r"^L\s*2$"))
            like = current.get_by_role("button", name="Like")
            like.click()
            expect(like).to_have_attribute("aria-pressed", "true")
            expect(like.locator(".cf-count")).to_have_text("1")
            like.click()
            expect(like.locator(".cf-count")).to_have_text("0")
            vote = current.get_by_role("button", name="Vote for Clip of the Day")
            vote.click()
            expect(page.locator("#tab-community .community-alert")).to_contain_text("Watch at least 5 seconds")
            page.wait_for_function("""(() => { const v = document.querySelector('.cf-slide.current video'); if (!v) return false; let s = 0;
                for (let i = 0; i < v.played.length; i++) s += v.played.end(i) - v.played.start(i); return s > 5.6; })()""", timeout=20000)
            page.wait_for_timeout(500)
            vote.click()
            expect(view.locator(".cf-toast")).to_contain_text("Accounts count toward Clip of the Day after a few days")
            expect(current.get_by_role("button", name="Voted for Clip of the Day")).to_be_disabled()
            # Comments open in a sheet with the thread and composer.
            current.get_by_role("button", name="Comments").click()
            sheet = view.get_by_role("dialog", name="Comments")
            expect(sheet).to_be_visible()
            expect(sheet.locator(".community-commentlist li").first).to_be_visible()
            box = sheet.get_by_label("Add a comment")
            box.fill("x" * 300)
            expect(sheet.get_by_text("300/300")).to_be_visible()
            box.fill("Great flank!")
            sheet.get_by_role("button", name="Post", exact=True).click()
            expect(sheet.locator(".community-commentlist li").first).to_contain_text("Great flank!")
            expect(current.locator(".cf-comments .cf-count")).to_have_text("3")
            sheet.locator(".community-commentlist li").first.get_by_role("button", name="Edit").click()
            sheet.get_by_label("Edit comment").fill("Great flank, GG!")
            sheet.get_by_role("button", name="Save", exact=True).click()
            expect(sheet.locator(".community-commentlist li").first).to_contain_text("Great flank, GG!")
            expect(sheet.locator(".community-commentlist li").first).to_contain_text("edited")
            other = sheet.locator(".community-commentlist li", has_text="That dive at the end")
            expect(other.get_by_role("button", name="Report")).to_be_visible()
            shots("07-comments-sheet")
            no_sideways_scroll("comments sheet")
            sheet.locator(".community-commentlist li").first.get_by_role("button", name="Delete").click()
            expect(sheet.get_by_text("Great flank, GG!")).to_have_count(0)
            expect(current.locator(".cf-comments .cf-count")).to_have_text("2")
            page.keyboard.press("Escape")
            expect(sheet).to_be_hidden()
            # Share copies the clip's restricted link.
            current.get_by_role("button", name="Share").click()
            expect(view.locator(".cf-toast")).to_have_text("Link copied")
            assert page.evaluate("window.qaCopied").startswith(be.base + "/c/"), page.evaluate("window.qaCopied")
            # More: report.
            current.get_by_role("button", name="More actions").click()
            view.get_by_role("button", name="Send report").click()
            expect(view.locator(".cf-toast")).to_contain_text("report was sent")
            shots("07-clip-rail")

            print('one clip from a leaderboard', flush=True)
            print('leaderboards, Clip of the Day', flush=True)
            # ---------- leaderboards, Clip of the Day ----------
            view.get_by_role("tab", name="Leaderboards").click()
            expect(view.locator("ol.community-ranks li").first).to_be_visible()
            expect(view.get_by_text("Not game stats")).to_be_visible()
            expect(view.locator("summary")).to_have_text("Private beta · all Pro features unlocked")
            page.wait_for_function("[...document.querySelectorAll('#tab-community ol.community-ranks img')].every(i => i.complete && i.naturalWidth > 0)", timeout=15000)
            # Paste a copied share URL and open it with the current member's permissions.
            copied = page.evaluate("window.qaCopied")
            view.get_by_label("Community clip link").fill(copied)
            view.get_by_role("button", name="Open link").click()
            expect(view.locator(".cf-single .cf-slide.current")).to_have_attribute("data-clip", copied.rsplit("/", 1)[1])
            view.get_by_role("button", name="Back").click()
            view.locator("ol.community-ranks .community-clipcard").first.click()
            expect(view.locator(".cf-single .cf-slide.current")).to_be_visible()
            expect(view.locator(".cf-single .cf-rx button")).to_have_count(3)
            view.get_by_role("button", name="Back").click()
            expect(view.locator("ol.community-ranks li").first).to_be_visible()
            # Blocking from a single-clip viewer exits back to the list, stops playback, and hides the blocked owner's clips.
            blocked_card = view.locator("ol.community-ranks .community-clipcard").last
            blocked_title = blocked_card.locator(".community-cliptitle").inner_text()
            blocked_card.click()
            expect(view.locator(".cf-single .cf-slide.current")).to_be_visible()
            view.locator(".cf-single").get_by_role("button", name="More actions").click()
            view.locator(".cf-single .cf-menu").get_by_role("button", name=re.compile("^Block ")).click()
            expect(view.locator(".cf-single")).to_have_count(0)
            expect(view.get_by_text("is blocked. Their clips and comments are hidden from you.")).to_be_visible()
            expect(view.locator("ol.community-ranks .community-cliptitle", has_text=blocked_title)).to_have_count(0)
            assert page.evaluate("document.querySelectorAll('#tab-community video').length") == 0
            view.get_by_label("Rank by").select_option("views")
            expect(view.locator("ol.community-ranks li").first).to_be_visible()
            shots("08-leaderboards")
            no_sideways_scroll("leaderboards")
            view.get_by_role("tab", name="Clip of the Day").click()
            expect(view.get_by_text("Archive")).to_be_visible()
            expect(view.locator(".community-archive").first).to_be_visible()
            shots("09-clip-of-the-day")

            print('my clips / sharing', flush=True)
            # ---------- my clips / sharing ----------
            view.get_by_role("tab", name="My clips").click()
            expect(view.get_by_role("heading", name="Share a clip")).to_be_visible()
            expect(view.get_by_text("off by default, shared as Unlisted")).to_be_visible()
            assert page.locator("#tab-community input[type=number]").input_value() == "5"
            shots("10-my-clips")
            share = view.locator('.community-card').first
            publish = share.get_by_role('button', name='Publish')
            expect(share.get_by_label('Visibility')).to_have_value('unlisted')
            # The share dialog is pre-filled from the clip: hero + result, editable.
            expect(share.get_by_label('Title')).to_have_value('Storm · 1 Assist', timeout=10000)
            expect(share.get_by_text('Shown on the clip: 1 Assist.')).to_be_visible()
            share.get_by_label('Title').fill('')
            share.get_by_label('Title').fill('Synthetic upload')
            share.get_by_role('checkbox').first.check()
            publish.click()
            expect(view.get_by_role('alert')).to_contain_text('Confirm the publishing statements')
            assert not be.call('community:mine')['clips']
            share.get_by_role('checkbox').last.check()
            publish.click()
            expect(view.get_by_text(re.compile('Synthetic upload · 1 Assist · unlisted'))).to_be_visible()
            shared = be.call('community:mine')['clips'][0]
            assert shared['pageUrl'].startswith(be.base + '/c/')
            assert (shared['title'], shared['hero'], shared.get('finals'), shared['assists']) == ('Synthetic upload', 'Storm', 0, 1), shared
            # The clip's own cover was uploaded with the share (not the server's frame) and shows in the list.
            cover = (root / 'clips' / 'clip-08.cover.jpg').read_bytes()
            assert shared['hasThumb'] is True
            assert any(p.read_bytes() == cover for p in (root / 'server' / 'objects').glob('*.jpg')), 'the sharer cover was not stored'
            page.wait_for_function("[...document.querySelectorAll('#tab-community .community-minethumb')].every(i => i.complete && i.naturalWidth > 0)", timeout=15000)
            # Rename after sharing.
            view.get_by_role('button', name='Edit title').click()
            view.get_by_label('Clip title').fill('Storm clutch')
            view.get_by_role('button', name='Save title').click()
            expect(view.get_by_text(re.compile('Storm clutch · 1 Assist · unlisted'))).to_be_visible()
            assert be.call('community:mine')['clips'][0]['title'] == 'Storm clutch'
            copies = [p for p in (root / 'server' / 'objects').glob('*.mp4') if p.stat().st_size != (root / 'feed.mp4').stat().st_size]
            assert len(copies) == 1
            tracks = subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
                                              '-of', 'csv=p=0', str(copies[0])]).splitlines()
            assert len(tracks) == 1, tracks
            view.get_by_role('button', name='Unpublish').click()
            expect(view.get_by_text(re.compile('Storm clutch · 1 Assist · private'))).to_be_visible()
            view.get_by_role('button', name='Delete from community').click()
            expect(view.get_by_text('Nothing shared yet.')).to_be_visible()
            assert not copies[0].exists()

            print('account: rename, sign out, returning user', flush=True)
            # ---------- account: rename, sign out, returning user ----------
            view.get_by_role("tab", name="Account").click()
            view.get_by_label("Display name").fill("NovaStorm2")
            view.get_by_role("button", name="Save profile").click()
            expect(view.get_by_text("Saved.")).to_be_visible()
            shots("11-account")
            view.get_by_role("button", name="Sign out").click()
            expect(btn).to_be_visible()
            login("fake:me:Meeee:m@example.com")
            btn.click()
            expect(view.locator(".community-subtab").first).to_be_visible(timeout=15000)  # returning user: no setup step
            assert page.get_by_role("heading", name="Create your SixStack account").count() == 0
            expect(slides.first).to_be_visible()
            shots("11-returning-user")

            print('delete account with 30-day grace, then cancel by signing in', flush=True)
            # ---------- delete account with 30-day grace, then cancel by signing in ----------
            view.get_by_role("tab", name="Account").click()
            view.get_by_role("button", name="Delete account…").click()
            expect(view.get_by_text("Yes, delete my account")).to_be_visible()
            shots("12-delete-account")
            view.get_by_role("button", name=re.compile("^Yes, delete my account")).click()
            expect(view.get_by_text(re.compile("Account deletion scheduled for"))).to_be_visible(timeout=15000)
            expect(btn).to_be_visible()
            shots("13-deletion-scheduled")
            btn.click()
            expect(view.get_by_text("scheduled account deletion was cancelled")).to_be_visible(timeout=15000)

            print('the pages a person sees in their browser', flush=True)
            # ---------- the pages a person sees in their browser ----------
            pages = be.call("qa:pages")
            for key, name_ in (("ok", "browser-signed-in"), ("denied", "browser-not-allowed"), ("expired", "browser-link-expired"), ("terms", "web-terms"), ("page", "web-feed")):
                w = browser.new_context(viewport={"width": 900, "height": 700})
                w.route(lambda url: url.startswith(("http:", "https:")), lambda route: route.continue_() if route.request.url.startswith(be.base) else route.abort())
                pg = w.new_page()
                pg.set_content(pages[key].replace("<head>", f'<head><base href="{be.base}/">', 1) if "<head>" in pages[key] else pages[key])
                if OUTPUT:
                    for width in WIDTHS:
                        pg.set_viewport_size({"width": width, "height": 700}); pg.wait_for_timeout(150)
                        pg.screenshot(path=str(Path(OUTPUT) / f"{name_}-{width}.png"))
                        assert pg.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), f"{name_} scrolls sideways at {width}px"
                w.close()

            # Google can be configured independently. A separate provider account needs its own consent.
            views_before = be.call('community:clip', [first_id])['stats']['views']
            view.get_by_role('tab', name='Account').click()
            be.call('qa:google', [True])
            view.get_by_role('button', name='Sign out').click()
            view.get_by_role('button', name='Continue with Google').click()
            expect(view.get_by_text('You are signed in with Google', exact=False)).to_be_visible()
            expect(page.locator('#cNewName')).to_have_value('')
            view.get_by_role('button', name='Sign out instead').click()
            expect(view.get_by_role('button', name='Continue with Discord')).to_be_visible()
            # Watch time is scoped per signed-in account: a second account in the same session still records views and 5s vote eligibility.
            view.get_by_role('button', name='Continue with Google').click()
            page.locator('#cNewName').fill('SecondTester')
            expect(page.locator('#cNameHelp')).to_contain_text('SecondTester is available')
            page.locator('#cAge').check(); page.locator('#cTerms').check(); page.locator('#cPriv').check()
            view.get_by_role('button', name='Create my account').click()
            expect(current).to_have_count(1, timeout=15000)
            view.get_by_role('button', name='Newest').click()
            page.wait_for_function(f"document.querySelector('.cf-slide.current')?.dataset.clip === {json.dumps(first_id)}", timeout=15000)
            page.wait_for_function("""(() => { const v = document.querySelector('.cf-slide.current video'); if (!v) return false; let s = 0;
                for (let i = 0; i < v.played.length; i++) s += v.played.end(i) - v.played.start(i); return s > 5.6; })()""", timeout=20000)
            page.wait_for_timeout(400)
            assert be.call('community:clip', [first_id])['stats']['views'] == views_before + 1
            view.locator('.cf-slide.current').get_by_role('button', name='Vote for Clip of the Day').click()
            expect(view.locator('.cf-toast')).to_contain_text('Accounts count toward Clip of the Day after a few days')
            view.get_by_role('tab', name='Account').click()
            view.get_by_role('button', name='Sign out').click()
            be.call('qa:google', [False])
            staff = ctx.new_page()
            staff.goto(be.base + '/admin')
            expect(staff.get_by_role('link', name='Continue with Discord')).to_be_visible()
            # Perform the same synthetic OAuth round trip with a Secure, HttpOnly staff cookie.
            start = ctx.request.get(be.base + '/admin/login?provider=discord', max_redirects=0, ignore_https_errors=True)
            state = parse_qs(urlparse(start.headers['location']).query)['state'][0]
            staff.goto(be.base + '/v1/auth/callback?code=fake:boss:Admin&state=' + state)
            staff.get_by_role('button', name='Reports').click()
            expect(staff.get_by_text('Last-second hold', exact=False).first).to_be_visible()
            expect(staff.get_by_role('button', name='Sign out')).to_be_visible()
            expect(staff.locator('table')).not_to_contain_text('null')
            if OUTPUT:
                staff.screenshot(path=str(Path(OUTPUT) / "staff-reports-1280.png"))
            staff.get_by_role('button', name='Dismiss').first.click()
            expect(staff.get_by_text('No open reports.')).to_be_visible()
            staff.get_by_role('button', name='Sign out').click()
            expect(staff.get_by_role('link', name='Continue with Discord')).to_be_visible()
            staff.close()
            browser.close()
        assert not errors, errors
        assert not dialogs, dialogs
        assert not external, f"requests left the machine: {external[:3]}"
        print("community QA ok")
    finally:
        be.close()


if __name__ == "__main__":
    run()
