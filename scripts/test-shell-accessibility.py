"""Headless production shell test with synthetic IPC; no shared browser or real profiles.
Requires Python Playwright and its Chromium (playwright install chromium).
"""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

UI = (Path(__file__).resolve().parents[1] / 'renderer/index.html').as_uri()
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={'width': 1000, 'height': 720}, reduced_motion='reduce')
    errors, external = [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('request', lambda r: external.append(r.url) if r.url.startswith(('https:', 'http:')) else None)
    page.add_init_script('''
const noop=()=>{};
window.calls=[];
window.clipper={
 ai:{status:async()=>{throw Error('helper unavailable')},use:async p=>calls.push(['provider',p])},
 status:async()=>({msg:'Waiting for Marvel Rivals',engine:'local'}),onStatus:noop,onClip:noop,
 update:{onStatus:noop,status:async()=>null},
 betaState:async()=>({beta:false,accepted:true,enabled:false}),betaConsent:async()=>true,saveFeedback:async()=>false,getSettings:async()=>({rootFolder:'C:/synthetic',manualClipHotkey:'F9'}),listMics:async()=>[],
 setSettings:async()=>{if(!window.retrySave)throw Error('read-only fixture');return{}},
 clipFacets:async()=>({heroes:[],maps:[],gameTypes:[],tags:[]}),
 queryClips:async()=>({items:[],total:0,libraryTotal:0})
};''')
    page.goto(UI)
    expect(page.locator('#welcomeTitle')).to_be_focused()
    expect(page.locator('#signinStatus')).to_contain_text('continue locally')
    local = page.get_by_role('button', name='Continue locally without AI')
    local.focus(); local.press('Enter')
    expect(page.get_by_role('main')).to_be_visible()
    expect(page.locator('#pageTitle')).to_be_focused()
    assert page.evaluate('calls') == [['provider','none']]
    expect(page.locator('#signin')).to_be_hidden()
    summary=page.locator('.getting-started summary'); summary.focus(); summary.press('Enter')
    page.get_by_role('button', name='Review recording settings').click()
    expect(page.locator('#pageTitle')).to_have_text('Settings')
    expect(page.locator('#pageTitle')).to_be_focused()
    expect(page.locator('.tab[data-tab=settings]')).to_have_attribute('aria-current','page')
    expect(page.locator('.tab[data-tab=clipper]')).not_to_have_attribute('aria-current','page')
    expect(page.locator('#limitAutoClips')).to_be_disabled()
    expect(page.locator('#minimumFinalHits')).to_be_disabled()
    page.locator('#save').click()
    expect(page.get_by_role('status').filter(has_text='could not be saved')).to_be_visible()
    expect(page.locator('#save')).to_be_enabled()
    page.evaluate('window.retrySave=true')
    page.locator('#saveDetection').click()
    expect(page.locator('#settingsSaveStatus')).to_have_text('Settings saved.')
    expect(page.locator('#settingsSaveStatus')).to_be_visible()
    assert page.locator('#saveDetection').evaluate("e=>getComputedStyle(e).transitionDuration") == '0s'
    page.get_by_role('button',name='Clips',exact=True).click()
    expect(page.locator('#pageTitle')).to_have_text('Clips')
    assert page.locator('main').evaluate('e=>e.scrollWidth<=e.clientWidth')
    assert not errors, errors
    assert not external, external
    browser.close()
print('PASS: local onboarding with unavailable AI, keyboard setup/navigation/focus, disabled strict rule, failed save recovery and live feedback, reduced motion, no external requests.')
