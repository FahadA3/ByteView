"""Quick checks against the running site (e.g. your Vercel deployment).

NFR-S2  Traffic is encrypted in transit (https, and http is sent to https).
NFR-S1  The live API refuses requests that aren't signed in.
NFR-P1  The server answers in under 2 seconds.
NFR-R1  The site is up (for uptime over a whole day, see uptime_check.py).

Skipped unless you say where the site is:
    BYTEVIEW_URL=https://your-site.vercel.app  pytest tests/test_deployed.py
Only reads public pages; never signs in or changes anything.
"""
import json
import os
import time
import urllib.error
import urllib.request

import pytest

pytestmark = pytest.mark.deployed
BASE = os.environ.get('BYTEVIEW_URL', '').rstrip('/')
if not BASE:
    pytest.skip('set BYTEVIEW_URL to check a running site', allow_module_level=True)


def get(path, base=BASE):
    """(status, body, seconds, final_url) without raising on 4xx/5xx."""
    start = time.perf_counter()
    try:
        with urllib.request.urlopen(base + path, timeout=15) as res:
            return res.status, res.read(), time.perf_counter() - start, res.geturl()
    except urllib.error.HTTPError as e:
        return e.code, e.read(), time.perf_counter() - start, e.geturl()


def test_site_uses_https():
    assert BASE.startswith('https://'), 'BYTEVIEW_URL should be the https address'


def test_plain_http_is_sent_to_https():
    status, _, _, final = get('/', base='http://' + BASE.split('://', 1)[1])
    assert final.startswith('https://') and status == 200


def test_login_page_is_up_and_fast():
    status, body, seconds, _ = get('/')
    assert status == 200 and b'Sign in' in body
    assert seconds < 2, f'{seconds:.2f}s'


def test_main_page_is_served():
    status, body, _, _ = get('/homePage.html')
    assert status == 200 and b'mouthViewer' in body


def test_sign_in_settings_only_expose_the_public_key():
    status, body, _, _ = get('/auth/config')
    assert status == 200
    cfg = json.loads(body)
    assert set(cfg) == {'supabase_url', 'supabase_anon_key'}
    assert cfg['supabase_url'].startswith('https://')


@pytest.mark.parametrize('path', ['/patients/search', '/record/1', '/symptoms', '/review/staging/queue'])
def test_live_api_refuses_signed_out_requests_quickly(path):
    status, _, seconds, _ = get(path)
    assert status == 401
    assert seconds < 2, f'{seconds:.2f}s'
