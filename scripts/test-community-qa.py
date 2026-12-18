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
            # ---------- signed in: feed ----------
            expect(view.get_by_text("Signed in as")).to_contain_text("NovaStorm", timeout=15000)
            expect(view.locator("summary")).to_have_text("Private beta · all Pro features unlocked")
            cards = view.locator(".community-grid .community-clipcard")
            expect(cards.first).to_be_visible(timeout=15000)
            expect(view.locator(".community-cotd")).to_contain_text("Clip of the Day")
            assert cards.count() == 20, cards.count()
            # Thumbnails really load (server-made JPEGs).
            page.wait_for_function("[...document.querySelectorAll('#tab-community .community-grid img')].every(i => i.complete && i.naturalWidth > 0)", timeout=15000)
            # Infinite paging: scroll the sentinel into view and the next page arrives (30 clips total).
            page.locator(".community-sentinel").scroll_into_view_if_needed()
            expect(cards).to_have_count(30, timeout=15000)
            page.locator("#tab-community h2").first.scroll_into_view_if_needed(); page.evaluate("document.querySelectorAll('.content, #mainContent').forEach(e => e.scrollTo(0, 0)); window.scrollTo(0, 0)")
            shots("05-feed")
            no_sideways_scroll("feed")
            # Hero filter, then Top this week (ordered by votes).
            view.locator("#cFeedHero").select_option("Storm")
            expect(cards.first).to_be_visible()
            heroes = {t for t in view.locator(".community-grid .community-clipcard .community-clipbody span:nth-child(2)").all_inner_texts()}
            assert all("Storm" in t for t in heroes), heroes
            view.locator("#cFeedHero").select_option("")
            view.get_by_role("button", name="Top this week").click()
            expect(view.locator('.community-seg[aria-pressed="true"]')).to_have_text("Top this week")
            expect(cards.first.locator(".community-cliptitle")).to_have_text("Last-second hold")  # 5 voters today
            shots("06-feed-top-week")

            print('clip page: play, react, vote, comment', flush=True)
            # ---------- clip page: play, react, vote, comment ----------
            cards.first.click()
            expect(view.locator("video")).to_be_visible()
            assert page.locator("#tab-community video").get_attribute("src").startswith(be.base + "/media/")
            expect(view.get_by_role("heading", name="Last-second hold")).to_be_visible()
            hype = view.get_by_role("button", name=re.compile("^Hype"))
            hype.click()
            expect(hype).to_have_attribute("aria-pressed", "true")
            view.get_by_role("button", name=re.compile("^GG")).click()
            expect(hype).to_have_attribute("aria-pressed", "false")  # one reaction per account: switched
            vote = view.get_by_role("button", name="Vote for Clip of the Day")
            vote.click()
            expect(page.locator("#tab-community .community-alert")).to_contain_text("Watch at least 5 seconds")
            video = view.locator('video')
            video.evaluate('v => { v.muted = true; return v.play(); }')
            page.wait_for_function("document.querySelector('#tab-community video').currentTime > 5.6")
            video.evaluate('v => v.pause()')
            vote.click()
            expect(view.get_by_text("Your vote is saved. Accounts count toward Clip of the Day after a few days.")).to_be_visible()
            expect(view.get_by_role("button", name="Voted for Clip of the Day")).to_be_disabled()
            box = view.get_by_label("Add a comment")
            box.fill("x" * 300)
            expect(view.get_by_text("300/300")).to_be_visible()
            box.fill("Great flank!")
            view.get_by_role("button", name="Post", exact=True).click()
            expect(view.locator(".community-commentlist li").first).to_contain_text("Great flank!")
            view.locator(".community-commentlist li").first.get_by_role("button", name="Edit").click()
            view.get_by_label("Edit comment").fill("Great flank, GG!")
            view.get_by_role("button", name="Save", exact=True).click()
            expect(view.locator(".community-commentlist li").first).to_contain_text("Great flank, GG!")
            expect(view.locator(".community-commentlist li").first).to_contain_text("edited")
            other = view.locator(".community-commentlist li", has_text="That dive at the end")
            expect(other.get_by_role("button", name="Report")).to_be_visible()
            shots("07-clip-page")
            no_sideways_scroll("clip page")
            view.locator(".community-commentlist li").first.get_by_role("button", name="Delete").click()
            expect(view.get_by_text("Great flank, GG!")).to_have_count(0)
            view.get_by_role("button", name="Report clip").click()
            view.get_by_role("button", name="Send report").click()
            expect(view.locator(".community-status")).to_contain_text("report was sent")
            view.get_by_role("button", name="‹ Back").click()
            expect(cards.first).to_be_visible()

            print('leaderboards, Clip of the Day', flush=True)
            # ---------- leaderboards, Clip of the Day ----------
            view.get_by_role("tab", name="Leaderboards").click()
            expect(view.locator("ol.community-ranks li").first).to_be_visible()
            expect(view.get_by_text("Not game stats")).to_be_visible()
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
            share.get_by_label('Title').fill('Synthetic upload')
            share.get_by_role('checkbox').first.check()
            publish.click()
            expect(view.get_by_role('alert')).to_contain_text('Confirm the publishing statements')
            assert not be.call('community:mine')['clips']
            share.get_by_role('checkbox').last.check()
            publish.click()
            expect(view.get_by_text('Synthetic upload · unlisted', exact=False)).to_be_visible()
            shared = be.call('community:mine')['clips'][0]
            assert shared['pageUrl'].startswith(be.base + '/c/')
            copies = [p for p in (root / 'server' / 'objects').glob('*.mp4') if p.stat().st_size != (root / 'feed.mp4').stat().st_size]
            assert len(copies) == 1
            tracks = subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
                                              '-of', 'csv=p=0', str(copies[0])]).splitlines()
            assert len(tracks) == 1, tracks
            view.get_by_role('button', name='Unpublish').click()
            expect(view.get_by_text('Synthetic upload · private', exact=False)).to_be_visible()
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
            expect(view.get_by_text("Signed in as")).to_contain_text("NovaStorm2", timeout=15000)  # returning user: no setup step
            assert page.get_by_role("heading", name="Create your SixStack account").count() == 0
            expect(cards.first).to_be_visible()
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
            view.get_by_role('tab', name='Account').click()
            be.call('qa:google', [True])
            view.get_by_role('button', name='Sign out').click()
            view.get_by_role('button', name='Continue with Google').click()
            expect(view.get_by_text('You are signed in with Google', exact=False)).to_be_visible()
            expect(page.locator('#cNewName')).to_have_value('')
            view.get_by_role('button', name='Sign out instead').click()
            expect(view.get_by_role('button', name='Continue with Discord')).to_be_visible()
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
