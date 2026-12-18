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
 betaState:async()=>({beta:false,accepted:true,enabled:false}),betaConsent:async()=>true,saveFeedback:async()=>false,getSettings:async()=>({rootFolder:'C:/synthetic',manualClipHotkey:'F9',fps:60,preRollSeconds:4,postRollSeconds:3,chainSeconds:8,hudScale:1,hudAspect:0}),listMics:async()=>[],
 setSettings:async p=>{calls.push(['save',p]);if(!window.retrySave)throw Error('read-only fixture');return{}},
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
    expect(page.get_by_role('button', name='Save settings')).to_have_count(0)
    saves=lambda: len([c for c in page.evaluate('calls') if c[0]=='save'])
    page.locator('#fps').select_option('120')
    expect(page.get_by_role('alert').filter(has_text='Not saved. read-only fixture')).to_be_visible()
    expect(page.locator('#settingsRetry')).to_be_visible()
    page.evaluate('window.retrySave=true')
    page.locator('#settingsRetry').focus(); page.keyboard.press('Enter')
    expect(page.locator('#settingsSaveStatus')).to_have_text('Saved')
    # An invalid hotkey is explained beside the field, announced, and never sent.
    n=saves(); hk=page.locator('#manualClipHotkey'); hk.fill('Ctrl+')
    expect(hk).to_have_attribute('aria-invalid','true')
    expect(page.get_by_role('alert').filter(has_text='Use a key such as F9')).to_be_visible()
    page.wait_for_timeout(900); assert saves()==n
    hk.fill('F10')
    expect(page.locator('#settingsSaveStatus')).to_have_text('Saved')
    expect(page.locator('#settingsSaveStatus')).to_be_visible()
    # In-app confirm: Escape cancels and returns focus; no native dialog opens.
    page.evaluate("()=>{window.confirm=()=>{throw Error('native confirm used')}}")
    page.evaluate("()=>{window.sixConfirm({title:'Delete?',message:'x',confirmLabel:'Delete',danger:true}).then(v=>window.confirmed=v)}")
    expect(page.get_by_role('dialog',name='Delete?')).to_be_visible()
    expect(page.get_by_role('button',name='Cancel')).to_be_focused()
    page.keyboard.press('Escape'); expect(page.get_by_role('dialog')).to_have_count(0)
    assert page.evaluate('window.confirmed') is False
    page.get_by_role('button',name='Clips',exact=True).click()
    expect(page.locator('#pageTitle')).to_have_text('Clips')
    assert page.locator('main').evaluate('e=>e.scrollWidth<=e.clientWidth')
    assert not errors, errors
    assert not external, external
    browser.close()
print('PASS: local onboarding with unavailable AI, keyboard setup/navigation/focus, disabled strict rule, auto-save with failure, retry and hotkey validation announced, in-app confirm dialog keyboard handling, reduced motion, no external requests.')
