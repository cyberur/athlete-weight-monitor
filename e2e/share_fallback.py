"""Regression: Android Chrome refuses navigator.share for .json ("Permission denied").
The app must fall back to a normal download with an info notice, never an error."""
import os, sys, tempfile, json
sys.path.insert(0, os.path.dirname(__file__))
import acceptance as A
from playwright.sync_api import sync_playwright, expect

STUB = """
navigator.canShare = () => true;
navigator.share = (d) => (d.files && d.files[0].name.endsWith('.json'))
  ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))
  : Promise.resolve();
"""
ok = True
with sync_playwright() as pw:
    A.start_server()
    try:
        ctx = A.launch(pw, tempfile.mkdtemp(), viewport=(1200, 800))
        ctx.add_init_script(STUB)
        p = ctx.pages[0]
        p.goto(A.URL); p.get_by_test_id('setup-name').fill('Ac1'); p.get_by_test_id('setup-create').click()
        p.get_by_test_id('camp-title').wait_for()
        p.goto(A.URL + '#/settings')
        with p.expect_download() as dl:
            p.get_by_role('button', name='Share / Save to Files…').click()
        f = os.path.join(tempfile.mkdtemp(), 'b.json'); dl.value.save_as(f)
        assert json.load(open(f))['format'] == 'athlete-weight-monitor-backup'
        expect(p.locator('.toast-info')).to_contain_text("doesn't allow sharing JSON files — saved to Downloads instead")
        assert p.locator('.toast-error').count() == 0, 'error toast shown'
        # CSV share (allowed type) goes through share sheet, no download
        expect(p.get_by_role('button', name='Share CSV…')).to_be_disabled()  # no weigh-ins yet
        print('PASS share fallback: JSON share refused -> downloaded, info notice, no error')
        ctx.close()
    except Exception as e:
        ok = False; print('FAIL', repr(e)[:300])
    finally:
        A.stop_server()
sys.exit(0 if ok else 1)
