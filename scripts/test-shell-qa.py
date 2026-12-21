"""Design/QA regression suite for the production renderer (Dec 2026 design pass).
Requires a built tree (npm run build), Python Playwright with Chromium, Node and FFmpeg.
Run from the repo: python scripts/test-shell-qa.py
Library, sidecar writes and Studio handlers are the production main-process modules
(scripts/qa-backend.cjs) on synthetic clips in a temp folder; OS dialogs, capture and AI are inert.
Optional SCREENSHOT_DIR saves the QA screenshots (welcome/clips/settings/studio at 400–1600 px).
"""
import re
import json
import os
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from qa_fixtures import CLIPPER_INIT, ROOT, UI, Backend, make_clips  # noqa: E402

assert (ROOT / "dist/main/studio/register.js").exists(), "Run npm run build first"
OUTPUT = os.environ.get("SCREENSHOT_DIR")
WIDTHS = (400, 900, 1280, 1600)


def run():
    clips_root = Path(tempfile.mkdtemp(prefix="sixstack-qa-")); make_clips(clips_root)
    empty_root = Path(tempfile.mkdtemp(prefix="sixstack-qa-empty-")); (empty_root / "clips").mkdir()
    backends = {"clips": Backend(clips_root), "empty": Backend(empty_root)}
    errors, external = [], []
    try:
        with sync_playwright() as p:
            # Electron loads renderer/ from file:// and allows its ES module imports (the Studio).
            browser = p.chromium.launch(headless=True, args=["--allow-file-access-from-files"])

            def open_app(which, width=1280, onboarded=True):
                ctx = browser.new_context(viewport={"width": width, "height": 800}, reduced_motion="reduce")
                ctx.route(lambda url: url.startswith(("http:", "https:")), lambda route: (external.append(route.request.url), route.abort()))
                page = ctx.new_page()
                page.on("pageerror", lambda e: errors.append(str(e)))
                page.expose_function("qaInvoke", lambda ch, a: backends[which].call(ch, a))
                root = clips_root if which == "clips" else empty_root
                page.add_init_script(f"window.qaRoot={json.dumps(str(root))};window.qaOnboarded={str(onboarded).lower()};" + CLIPPER_INIT +
                                     "window.impactBridge = {invoke: be, on: noop};")
                page.goto(UI.as_uri())
                return page

            def shots(page, name):
                if not OUTPUT:
                    return
                out = Path(OUTPUT); out.mkdir(parents=True, exist_ok=True)
                for w in WIDTHS:
                    page.set_viewport_size({"width": w, "height": 800}); page.wait_for_timeout(200)
                    page.screenshot(path=str(out / f"{name}-{w}.png"))
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"{name} scrolls sideways at {w}px"
                page.set_viewport_size({"width": 1280, "height": 800})

            # ---------- first run: welcome, empty library ----------
            page = open_app("empty", onboarded=False)
            expect(page.locator("#welcomeTitle")).to_be_focused()
            assert page.locator("#welcomeTitle").evaluate("e => getComputedStyle(e).outlineStyle") == "none"
            expect(page.get_by_role("heading", name="Optional: connect an AI account")).to_be_visible()
            expect(page.get_by_role("heading", name="SixStack", level=1)).to_be_visible()
            assert page.title() == "SixStack" and "Rivals Clipper" not in page.content()
            shots(page, "01-welcome")
            page.get_by_role("button", name="Continue locally without AI").click()
            expect(page.locator("#emptyText")).to_contain_text("No clips yet")
            expect(page.locator("#emptyText")).to_contain_text("F9")
            expect(page.locator(".getting-started")).to_have_attribute("open", "")
            expect(page.locator("#aiTagAll")).to_be_hidden()  # no AI action without an AI account
            expect(page.locator("#accountBadge")).to_have_text("Local mode · AI off")
            shots(page, "02-first-run-empty")
            page.locator("#emptySetup").click()
            expect(page.locator("#pageTitle")).to_have_text("Settings")
            page.get_by_role("button", name="Clips", exact=True).click()
            page.locator("#accountBadge").click()
            expect(page.locator("#pageTitle")).to_have_text("Settings")
            page.context.close()

            # ---------- library with clips ----------
            page = open_app("clips")
            cards = page.locator(".clip-card")
            expect(cards).to_have_count(9)
            expect(page.locator(".getting-started")).not_to_have_attribute("open", "")
            expect(page.locator("#fLocalMatch option").first).to_have_text("Any match reference")
            star = cards.first.locator("[data-star='1']")
            box = star.bounding_box(); assert box["width"] >= 24 and box["height"] >= 24, box
            shots(page, "03-library")

            # Card menu: Escape closes it and returns focus to its button.
            more = cards.first.locator(".more")
            more.locator("summary").click(); expect(more.locator(".menu")).to_be_visible()
            page.keyboard.press("Escape")
            expect(more.locator(".menu")).to_be_hidden(); expect(more.locator("summary")).to_be_focused()
            # Export failure: in-app error with the handler's own words, never alert().
            more.locator("summary").click(); more.locator(".exportGame").click()
            toast = page.locator(".toast.error")
            expect(toast).to_have_text("Export failed. No ffmpeg found to export with.✕")
            toast.get_by_role("button", name="Dismiss").click(); expect(toast).to_have_count(0)
            # Delete through the production sidecar backend, with visible confirmation.
            dialog = page.locator(".confirm-dialog")
            more.locator("summary").click(); more.locator(".delete").click()
            expect(dialog).to_be_visible(); expect(dialog.get_by_role("heading")).to_have_text("Delete this clip?")
            expect(dialog.get_by_role("button", name="Cancel")).to_be_focused()
            page.keyboard.press("Escape"); expect(dialog).to_be_hidden(); expect(cards).to_have_count(9)  # Escape keeps the clip
            more.locator("summary").click(); more.locator(".delete").click()
            dialog.get_by_role("button", name="Move to Recycle Bin").click()
            expect(page.locator(".toast", has_text="Recycle Bin")).to_be_visible()
            expect(cards).to_have_count(8)
            assert not page.evaluate("qa.dialogs"), page.evaluate("qa.dialogs")  # no native confirm() or alert()
            # Finals wording: visible label and the accessible name both use it.
            expect(page.locator(".stat-label", has_text="Finals")).to_be_visible()
            expect(page.locator(".kills", has_text="Finals").first).to_be_visible()
            expect(page.locator(".watch[aria-label*='final hit']").first).to_be_visible()
            # Badges carry no "(unverified)"; an assist-only clip reads as Assists and never as Finals.
            expect(page.locator(".kills", has_text="(unverified)")).to_have_count(0)
            labels = page.evaluate("[hitLabel(1, 4), hitLabel(0, 3), hitLabel(0, 1), hitLabel(5, 0), hitLabel(0, 0)]")
            assert labels == ["1 Final · 4 Assists", "3 Assists", "1 Assist", "5 Finals", "No Finals logged"], labels
            expect(page.locator("#fKills option").nth(1)).to_have_text("2+ Finals")
            # Filtered empty state offers to clear the filters.
            page.locator("#q").fill("no-such-clip")
            expect(page.locator("#emptyText")).to_have_text("No clips match these filters.")
            page.locator("#emptyClearFilters").click()
            expect(cards).to_have_count(8); expect(page.locator("#q")).to_have_value("")
            # Player: Show file is available where the playback error points to it.
            cards.first.locator(".watch").click()
            expect(page.locator("#clipPlaybackStatus")).to_contain_text("Recorded duration")
            page.locator("#showClipFile").click()
            assert page.evaluate("qa.calls.at(-1)[0]") == "clip:show"
            panel = page.locator(".impact")
            expect(panel.get_by_role("checkbox")).not_to_be_checked()
            expect(panel.get_by_text("AI commentary", exact=True)).to_have_count(0)
            panel.get_by_role("button", name="Analyse impact").click()
            expect(panel.locator(".impact-verdict")).to_contain_text("Not enough on screen to rate", timeout=15000)
            expect(panel.locator(".impact-number .big")).to_have_text("–")  # no invented number without evidence
            expect(panel.locator(".impact-parts")).to_have_count(0)
            expect(panel.get_by_role("heading", name="Ultimate")).to_be_visible()
            expect(panel.locator(".impact-number .est")).to_have_text("estimate")
            assert "null" not in panel.inner_text()
            shots(page, "impact-unconfirmed")
            page.keyboard.press("Escape"); expect(page.locator("#clipPlayer")).to_be_hidden()
            cards.first.locator(".watch").click()
            expect(panel.get_by_role("button", name="Re-analyse")).to_be_visible()
            panel.get_by_text("How this was worked out").click()  # raw detections, each with a seek button
            panel.locator(".impact-time:visible").first.click()
            expect(page.locator("#clipVideo")).to_have_js_property("paused", False)
            page.keyboard.press("Escape")

            # ---------- settings ----------
            page.get_by_role("button", name="Settings", exact=True).click()
            assert page.locator("#engine").get_attribute("type") == "hidden"  # no one-option dropdown
            expect(page.get_by_role("button", name="Save settings")).to_have_count(0)  # auto-save only
            expect(page.locator("#aboutVersion")).to_have_text("version 0.5.1")
            expect(page.get_by_text("not affiliated with", exact=False)).to_be_visible()
            sets = lambda: page.evaluate("qa.calls.filter(c=>c[0]==='settings:set').length")
            status = page.locator("#settingsSaveStatus")
            # Folder: a rejected folder is not shown as applied; a good one saves at once.
            page.evaluate("window.qaPick='/tmp/bad-library';window.qaRejectRoot=true")
            page.locator("#pickFolder").click()
            expect(status).to_contain_text("That folder can't be used"); expect(page.locator("#settingsRetry")).to_be_visible()
            expect(page.locator("#rootFolder")).to_have_value(str(clips_root))
            page.evaluate("window.qaPick='/tmp/new-library';window.qaRejectRoot=false;window.qaRoot='/tmp/new-library'")
            page.locator("#pickFolder").click()
            expect(status).to_contain_text("Library folder is now /tmp/new-library")
            saved = page.evaluate("qa.calls.filter(c=>c[0]==='settings:set').at(-1)[1]")
            assert saved["engine"] == "local" and saved["rootFolder"] == "/tmp/new-library", saved
            # Choices save immediately; typed values wait for a pause and are validated per field.
            before = sets()
            page.locator("#fps").select_option("120"); expect(status).to_have_text("Saved"); assert sets() == before + 1
            hotkey = page.locator("#manualClipHotkey")
            hotkey.fill("k"); expect(page.locator("#err-manualClipHotkey")).to_contain_text("F-key"); expect(hotkey).to_have_attribute("aria-invalid", "true")
            page.locator("#preRollSeconds").fill("9"); expect(page.locator("#err-preRollSeconds")).to_have_text("Enter a value from 3 to 4.")
            page.wait_for_timeout(1000); assert sets() == before + 1, "invalid values must not be sent"
            expect(status).to_contain_text("Fix the highlighted")
            page.locator("#preRollSeconds").fill("4"); hotkey.fill("Ctrl+Shift+K")
            expect(page.locator(".field-error")).to_have_count(0)
            expect(status).to_have_text("Saved", timeout=5000)
            saved = page.evaluate("qa.calls.filter(c=>c[0]==='settings:set').at(-1)[1]")
            assert saved["manualClipHotkey"] == "Ctrl+Shift+K" and saved["preRollSeconds"] == 4 and saved["fps"] == 120, saved
            assert sets() == before + 2, "a burst of typing is one debounced save"
            # A failed save keeps the input, says why and retries on demand.
            page.evaluate("window.qaFailSave=true")
            page.locator("#recordMic").check()
            expect(status).to_have_text("Not saved. read-only"); expect(page.locator("#recordMic")).to_be_checked()
            page.evaluate("window.qaFailSave=false"); page.locator("#settingsRetry").click()
            expect(status).to_have_text("Saved"); expect(page.locator("#settingsRetry")).to_be_hidden()
            # The mic is opt-in: its device and reel choices only matter while it is on.
            expect(page.locator("#micDeviceId")).to_be_enabled()
            page.locator("#recordMic").uncheck()
            expect(page.locator("#micDeviceId")).to_be_disabled(); expect(page.locator("#useMicInReelsByDefault")).to_be_disabled()
            expect(page.locator("#micHint")).to_contain_text("Microphone recording is off")
            expect(status).to_have_text("Saved", timeout=5000)
            page.evaluate("window.qaFailUpdate=true")
            page.locator("#updateCheck").click()
            expect(page.locator(".toast.error")).to_contain_text("Update problem: GitHub could not be reached.")
            page.evaluate("qaPushUpdate({phase:'available',current:'0.5.1',latest:'0.5.2'})")
            expect(page.get_by_role("button", name="Settings (update available)")).to_be_visible()
            expect(page.locator("#updateInstall")).to_have_text("Update to 0.5.2")
            page.locator("#updateInstall").click()
            expect(dialog.get_by_role("heading")).to_have_text("Install the update?")
            dialog.get_by_role("button", name="Cancel").click()
            expect(page.locator("#updateInstall")).to_be_focused()  # focus returns to the trigger
            assert not [c for c in page.evaluate("qa.calls") if c[0] == "update:install"]
            page.locator("#updateInstall").click(); dialog.get_by_role("button", name="Install and restart").click()
            expect(dialog).to_be_hidden()
            assert [c for c in page.evaluate("qa.calls") if c[0] == "update:install"]
            assert not page.evaluate("qa.dialogs")
            # Private beta: the same update also shows as a banner on every tab; stable builds never show it.
            page.evaluate("qaPushUpdate({channel:'beta',phase:'available',current:'0.5.2-beta.5',latest:'0.5.2-beta.6',notes:'Sound fix'})")
            expect(page.locator("#updateBanner")).to_contain_text("Update available: beta 0.5.2-beta.6")
            expect(page.locator("#updateNotes")).to_contain_text("Sound fix")
            page.evaluate("qaPushUpdate({phase:'available',current:'0.5.1',latest:'0.5.2'})")
            expect(page.locator("#updateBanner")).to_be_hidden()
            shots(page, "04-settings")

            # ---------- studio (production handlers) ----------
            page.get_by_role("button", name="Studio", exact=True).click()
            studio = page.locator("#studio-root")
            expect(studio.get_by_role("button", name="Create reel")).to_be_visible(timeout=15000)
            expect(studio.locator(".st-ai-needed")).to_be_visible()
            make = studio.locator(".st-make-reel")
            expect(make).to_be_disabled()
            assert make.evaluate("e => getComputedStyle(e).opacity") == "1"  # opaque over the prompt
            shots(page, "05-studio")
            preview = studio.get_by_role("button", name="Preview", exact=True)
            export = studio.get_by_role("button", name="Export", exact=True)
            expect(preview).to_be_disabled(); expect(export).to_be_disabled()
            studio.get_by_role("button", name="Clips (8)").click()
            studio.locator(".st-left button", has_text="+").first.click()
            expect(preview).to_be_enabled(); expect(export).to_be_enabled()
            studio.get_by_role("button", name="Undo").click()
            expect(preview).to_be_disabled(); expect(export).to_be_disabled()
            # Ruler labels are plain seconds, with m:ss from one minute.
            labels = page.evaluate("""async()=>{const m=await import('./studio/timeline.js');return [0,5,12.5,59,65,605].map(t=>m.plainSeconds(t,t%1?1:0))}""")
            assert labels == ["0s", "5s", "12.5s", "59s", "1:05", "10:05"], labels
            assert studio.locator("option", has_text="2+ Finals").count() >= 1 and studio.locator("option", has_text="kills").count() == 0
            # Narrow windows: icon-only navigation keeps accessible names.
            page.set_viewport_size({"width": 1000, "height": 800})
            assert page.locator(".tab[data-tab=clipper] span").evaluate("e => getComputedStyle(e).position") == "absolute"
            expect(page.get_by_role("button", name="Clips", exact=True)).to_be_visible()
            page.set_viewport_size({"width": 820, "height": 800})
            page.get_by_role("button", name="Settings (update available)").click()
            expect(page.locator("#pageTitle")).to_have_text("Settings")
            page.context.close()
            browser.close()
    finally:
        for be in backends.values():
            be.close()
    assert not errors, errors
    assert not external, external
    print("PASS: first-run empty library and setup routing, local-only AI controls hidden, card menu Escape, "
          "in-app export/delete feedback and confirm dialogs (no native confirm), Finals wording, SixStack name and About note, auto-saved settings with per-field validation, retry and safe folder change, plain-seconds ruler, "
          "filtered empty recovery, player Show file, "
          "update error toast and badge name, Studio Preview/Export follow clip edits and undo, opaque disabled Make reel, "
          "named icon navigation, no horizontal scroll at 400–1600 px, zero external requests.")


run()
