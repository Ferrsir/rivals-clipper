"""Offline smoke test for the design fixture. Requires Python Playwright and Chromium."""
from pathlib import Path
from struct import unpack
import sys

from playwright.sync_api import expect, sync_playwright

HERE = Path(__file__).resolve().parent
URL = (HERE / "b-broadcast/index.html").as_uri()
ROUTES = "library clip studio settings community leaderboard watch share signin account".split()


def inspect(page, width, height):
    for key in ROUTES:
        page.goto(URL + "#" + key)
        expect(page).to_have_title(f"SixStack — {key} (mockup)")
        page.evaluate("document.fonts.ready")
        expect(page.locator("main")).to_be_visible()
        expect(page.locator(".sample-flag")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), key
        assert page.evaluate("Array.from(document.images).every(img => img.naturalWidth > 0)"), key
        png = HERE / "screens" / f"b-{key}-{width}.png"
        assert unpack(">II", png.read_bytes()[16:24]) == (width, height), key
        if len(sys.argv) > 1:
            page.add_script_tag(path=sys.argv[1])
            issues = page.evaluate("async () => (await axe.run()).violations.map(v => v.id)")
            assert not issues, (key, issues)


def exercise(page):
    find = page.locator
    page.goto(URL + "#library")
    expect(find(".tile")).to_have_count(12)
    page.keyboard.press("Tab")
    assert page.evaluate("document.activeElement.matches(':focus-visible')")
    find(".search input").fill("No results")
    expect(find(".tile")).to_have_count(0)
    find("#reset").click()
    find("#favorites").click()
    expect(find(".tile")).to_have_count(4)
    find(".fav").first.click()
    expect(find(".tile")).to_have_count(3)
    expect(find("#favorites")).to_be_focused()
    find("#reset").click()
    find("#sort").select_option(label="Best score")
    expect(find(".points b").first).to_have_text("92")
    find("#hero").select_option(label="Storm")
    expect(find(".tile")).to_have_count(4)
    find(".tile a").first.click()
    find("a[href='#clip']").click()
    find(".ev.final").first.click()
    expect(find("#clock")).to_have_text("0:06.2")
    find(".tc-btn").last.click()
    expect(find("#clock")).to_have_text("0:22.0")
    find("[data-play]").first.click()
    expect(find("#clock")).not_to_have_text("0:22.0")
    find("[data-play]").first.click()

    find(".review a[href^='#share']").click()
    expect(find("#visibility")).to_have_value("Unlisted (link only)")
    consent = find("#publish input[type=checkbox]")
    consent.first.check()
    expect(find("#publish button")).to_be_disabled()
    consent.last.check()
    find("#publish button").click()
    expect(find("#publish [role=status]")).to_contain_text("Nothing uploaded")
    expect(find("#publish button")).to_be_disabled()

    find(".tab[href='#studio']").click()
    find("[data-group=fmt]").nth(1).click()
    expect(find(".screen")).to_have_css("aspect-ratio", "9 / 16")
    find("[data-group=it]").last.click()
    expect(find("#properties")).to_contain_text("Game audio")
    find("#export").click()
    expect(find(".stbar dialog")).to_be_visible()
    page.keyboard.press("Escape")
    find(".tab[href='#settings']").click()
    mic = find("[aria-label=Microphone]")
    mic.click()
    expect(mic).to_have_attribute("aria-checked", "true")
    expect(find("[data-saved]")).to_have_text("Saving…")
    expect(find("[data-saved]")).to_have_text("All changes saved")

    find(".who").click()
    find(".gg").click()
    expect(find("#setup")).to_contain_text("Google")
    for box in find("#setup input[type=checkbox]").all():
        expect(find("#setup button")).to_be_disabled()
        box.check()
    find("#d").fill("x")
    expect(find("#setup button")).to_be_disabled()
    find("#d").fill("sample_test")
    find("#setup button").click()
    find("[data-reaction=gg]").first.click()
    expect(find(".rx").first.locator("[aria-pressed=true]")).to_have_count(1)
    expect(find("[data-reaction=hype]").first).to_have_attribute("aria-pressed", "false")
    find("[data-safety]").first.click()
    find("#report").click()
    expect(find("#safety [role=status]")).to_contain_text("Nothing sent")
    page.keyboard.press("Escape")
    find(".hero").click()
    expect(find("aside button")).to_be_disabled()
    find("aside a").click()
    find("[data-group=lr]").last.click()
    expect(find(".pod.p1 .v small")).to_have_text("views")
    find("#hero").select_option(label="Storm")
    expect(find(".pod")).to_have_count(2)
    find(".tab[href='#settings']").click()
    expect(mic).to_have_attribute("aria-checked", "true")


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    for w, h in [(1280, 800), (1600, 900)]:
        page = browser.new_page(viewport={"width": w, "height": h}, offline=True)
        page.set_default_timeout(4000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda req: errors.append(req.url) if req.url.startswith("http") else None)
        inspect(page, w, h)
        exercise(page)
        assert not errors, errors
        print(f"{w}×{h} passed all routes and interactions")
        page.close()
    browser.close()
