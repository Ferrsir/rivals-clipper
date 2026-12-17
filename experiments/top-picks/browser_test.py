"""Verify the actual standalone HTML entry point offline in Chromium with generated examples."""
from pathlib import Path
import os, shutil, tempfile
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parent
scratch=tempfile.TemporaryDirectory(prefix='rivals-picks-ui-')
evidence=Path(os.environ.get('TOP_PICKS_EVIDENCE',scratch.name))
evidence.mkdir(exist_ok=True)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('TEST_BROWSER') or shutil.which('chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
    for width,height in [(1280,900),(390,844)]:
        print('Chromium '+browser.version)
        ctx=browser.new_context(viewport={'width':width,'height':height},offline=True)
        page=ctx.new_page()
        errs=[];net=[]
        page.on('pageerror',lambda err: errs.append(str(err)))
        page.on('request',lambda req: net.append(req.url))
        page.goto((root/'Top-Picks.html').as_uri())
        enable=page.get_by_role('checkbox',name='Enable local preview')
        assert not enable.is_checked()
        page.keyboard.press('Tab')
        assert enable.evaluate('(e)=>document.activeElement===e')
        page.keyboard.press('Space')
        assert enable.is_checked()
        page.keyboard.press('Space')
        assert not enable.is_checked()
        assert page.get_by_role('status').inner_text()=='Preview off. No picks selected.'
        assert page.locator('#approve-lift').is_disabled()
        enable.check()
        assert page.get_by_role('status').inner_text().startswith('No eligible picks')
        for uid in ['private','link','assist']:assert page.locator('#approve-'+uid).is_disabled()
        for uid in ['bridge','lift','flank','anchor']:page.locator('#approve-'+uid).check()
        assert page.locator('#list li').count()==3
        assert [x.inner_text() for x in page.locator('#list li > span:nth-child(2)').all()]==['Last stand on the lift','The side-door flank','The bridge retake']
        page.locator('#limit').select_option('2')
        assert page.locator('#list li').count()==2
        page.locator('#cadence').select_option('weekly')
        assert page.locator('#list li').first.inner_text().find('Overtime anchor')>=0
        assert 'UTC' in page.locator('#period').inner_text()
        page.screenshot(path=str(evidence/('preview-'+str(width)+'.png')),full_page=True)
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
        assert page.locator('#approve-lift').is_checked()
        enable.uncheck()
        assert page.locator('#list li').count()==0
        enable.check()
        assert not page.locator('#approve-lift').is_checked()
        page.reload()
        assert not enable.is_checked()
        assert not errs,errs
        assert all(u.startswith('file:') for u in net),net
        assert len(set(net))==1,net
        print(f'{width}×{height}: off → approve → rank → change N → switch week → revoke → reload; no egress, horizontal overflow or page errors.')
        ctx.close()
    browser.close()
