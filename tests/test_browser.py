"""The main page in a real (headless) browser, with a stand-in API.

NFR-P1  Patient search shows results in under 2 seconds.
NFR-P2  Opening a patient draws the coloured 32-tooth mouth in under 3 seconds.
NFR-U2  One click from the patient list to the patient's 3D mouth (limit: 3).
NFR-C1  The layout fits common clinic desktop screens without sideways scrolling.
FR-3.1  The whole-mouth toggle opens the form for general (whole-mouth) symptoms.
FR-3.2  Clicking a tooth opens data entry for that exact tooth.

The API answers come from a small stand-in below (same shapes as the Flask
routes), so no login or database is needed. The 2 s / 3 s limits therefore
measure the page itself; server time is covered by test_deployed.py.

Needs:  pip install playwright  &&  python -m playwright install chromium
Skipped automatically if Playwright or its browser is missing.
Optional: BYTEVIEW_BROWSER=/path/to/chrome to use a browser you already have,
          BYTEVIEW_THREE_DIR=node_modules/three to run without internet.
"""
import functools
import http.server
import re
import json
import os
import threading
import time
from urllib.parse import urlparse

import pytest

sync_api = pytest.importorskip('playwright.sync_api')
from conftest import ROOT  # noqa: E402

pytestmark = pytest.mark.browser
FRONTEND = ROOT / 'frontend'

# ---------------------------------------------------------------------------
# Stand-in API: three patients; John Doe has caries on #3, gingivitis on #19
# ---------------------------------------------------------------------------
PATIENTS = [
    {'patient_id': 1, 'first_name': 'John', 'last_name': 'Doe', 'dob': '2000-01-01', 'email': None, 'phone': None, 'is_active': True},
    {'patient_id': 2, 'first_name': 'Jane', 'last_name': 'Smith', 'dob': '2002-02-02', 'email': None, 'phone': None, 'is_active': True},
    {'patient_id': 3, 'first_name': 'Alice', 'last_name': 'Johnson', 'dob': '2003-03-03', 'email': None, 'phone': None, 'is_active': True},
]
RECORDS = [
    {'record_id': 1, 'patient_id': 1, 'tooth_number': 3, 'symptom_codes': ['CARS'], 'gum_decay': None,
     'symptom_notes': None, 'user_id': 1, 'edit_id': None, 'start_date': '2026-11-20T15:00:00+00:00', 'change_date': None, 'is_current': True},
    {'record_id': 2, 'patient_id': 1, 'tooth_number': 19, 'symptom_codes': ['GING'], 'gum_decay': 3.5,
     'symptom_notes': None, 'user_id': 1, 'edit_id': None, 'start_date': '2026-11-21T15:00:00+00:00', 'change_date': None, 'is_current': True},
]
SYMPTOMS = [{'shorthand': c, 'formal_name': n, 'description': n} for c, n in [
    ('CARS', 'Caries'), ('GING', 'Gingivitis'), ('SENS', 'Sensitivity'), ('BADB', 'Halitosis')]]
AUTH_STUB = """
async function apiFetch(path, options = {}) { return fetch(path, options); }
async function requireLogin() { return (await fetch('/auth/me')).json(); }
async function signOut() {}
"""


def answer(path, query):
    if path == '/auth/me':
        return {'id': 1, 'username': 'test.dentist', 'role': 'Dentist', 'mfa_complete': True}
    if path == '/symptoms':
        return SYMPTOMS
    if path == '/patients/search':
        return PATIENTS
    if path == '/review/staging/queue' or path.endswith('/staged'):
        return []                                   # nothing waiting for review
    if path.startswith('/record/') or path.endswith('/history'):
        pid = int(path.split('/')[2])
        return [r for r in RECORDS if r['patient_id'] == pid]
    return None


def route_api(route):
    url = urlparse(route.request.url)
    data = answer(url.path, url.query)
    if data is None:
        route.fulfill(status=404, body='{"error": "Not found"}', content_type='application/json')
    else:
        route.fulfill(status=200, body=json.dumps(data), content_type='application/json')


# ---------------------------------------------------------------------------
# Fixtures: a local web server for frontend/, one browser, a fresh page per test
# ---------------------------------------------------------------------------
@pytest.fixture(scope='module')
def site():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(FRONTEND)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{server.server_address[1]}'
    server.shutdown()


@pytest.fixture(scope='module')
def browser():
    with sync_api.sync_playwright() as p:
        try:
            b = p.chromium.launch(
                executable_path=os.environ.get('BYTEVIEW_BROWSER') or None,
                args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])   # WebGL without a GPU
        except sync_api.Error as e:
            pytest.skip(f'No browser for Playwright (run: python -m playwright install chromium): {e}')
        yield b
        b.close()


@pytest.fixture
def page(browser, site):
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    three = os.environ.get('BYTEVIEW_THREE_DIR')
    if three:
        pg.route('https://cdn.jsdelivr.net/npm/three@*/**', lambda r: r.fulfill(
            path=os.path.join(three, r.request.url.split('/three@', 1)[1].split('/', 1)[1]),
            content_type='application/javascript'))
    pg.route('**/auth.js', lambda r: r.fulfill(body=AUTH_STUB, content_type='application/javascript'))
    for pattern in ('**/auth/me', '**/symptoms', '**/patients/**', '**/record/**', '**/review/**'):
        pg.route(pattern, route_api)
    pg.goto(site + '/homePage.html')
    pg.wait_for_function("window.byteviewMouth && document.querySelector('.m3d-overlay').hidden", timeout=30000)
    pg.wait_for_selector('.patient-row')
    yield pg
    ctx.close()
    assert not errors, f'JavaScript errors on the page: {errors}'


def open_patient(page, name):
    start = time.perf_counter()
    page.locator('.patient-row', has_text=name).click()
    page.wait_for_function(
        """name => document.getElementById('mouthPatient').textContent.includes(name)
                  && document.querySelector('#patientCard .summary')""", arg=name, timeout=10000)
    return time.perf_counter() - start


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------
def test_search_shows_results_within_2_seconds(page):          # NFR-P1
    start = time.perf_counter()
    page.fill('#searchName', 'smith')
    page.click('#searchForm button[type=submit]')
    page.wait_for_function("document.querySelectorAll('.patient-row').length === 1")
    elapsed = time.perf_counter() - start
    assert 'Jane Smith' in page.inner_text('#patientList')
    assert elapsed < 2, f'search took {elapsed:.2f}s'


def test_opening_a_patient_draws_the_mouth_within_3_seconds(page):   # NFR-P2
    elapsed = open_patient(page, 'John Doe')
    assert elapsed < 3, f'took {elapsed:.2f}s'
    card = page.inner_text('#patientCard')
    # the colours came from the records: one damaged tooth (#3), one plaque/gum tooth (#19)
    assert '1 damaged' in card.lower() and re.search(r'\b1 [^\n]*plaque', card.lower())


def test_one_click_from_patient_list_to_their_mouth(page):    # NFR-U2
    clicks = 0
    page.locator('.patient-row', has_text='John Doe').click(); clicks += 1
    page.wait_for_function("document.getElementById('mouthPatient').textContent.includes('John Doe')")
    assert page.locator('.m3d-stage canvas').is_visible()
    assert clicks <= 3


def test_clicking_a_tooth_opens_entry_for_that_tooth(page):    # FR-3.2
    open_patient(page, 'John Doe')
    spot = page.evaluate('byteviewMouth.toothScreenPosition(8)')
    page.mouse.click(spot['x'], spot['y'])
    page.click('#addChangeBtn')
    assert page.locator('#changeDialog').is_visible()
    assert page.inner_text('#changeTarget').startswith('#8 Upper right central incisor')


def test_whole_mouth_toggle_opens_the_general_symptom_form(page):   # FR-3.1
    open_patient(page, 'John Doe')
    assert page.locator('.m3d-whole').is_visible()
    page.click('.m3d-whole')
    page.click('#addChangeBtn')
    assert page.inner_text('#changeTarget').startswith('Whole mouth')


def test_reset_puts_the_mouth_back_where_it_started(page):        # usability
    open_patient(page, 'John Doe')
    start = page.evaluate('byteviewMouth.toothScreenPosition(8)')
    page.mouse.click(start['x'], start['y'])                    # select #8: reset must keep this
    # move everything: rotate, zoom, open the jaw, hide the tongue, switch view
    box = page.locator('.m3d-stage').bounding_box()
    cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    page.mouse.move(cx, cy); page.mouse.down(); page.mouse.move(cx + 150, cy + 60, steps=8); page.mouse.up()
    page.mouse.wheel(0, -400)
    page.fill('.m3d-open input', '100'); page.dispatch_event('.m3d-open input', 'input')
    page.uncheck('.m3d-tongue input')
    page.click('[data-view=lower]')
    page.wait_for_timeout(700)
    page.click('.m3d-reset')
    page.wait_for_timeout(700)                                 # the camera glides back
    back = page.evaluate('byteviewMouth.toothScreenPosition(8)')
    assert abs(back['x'] - start['x']) < 2 and abs(back['y'] - start['y']) < 2, (start, back)
    assert page.input_value('.m3d-open input') == '0' and page.is_checked('.m3d-tongue input')
    assert page.get_attribute('[data-view=front]', 'aria-pressed') == 'true'
    assert page.evaluate('byteviewMouth.getSelection().teeth') == [8]


@pytest.mark.parametrize('width,height', [(1280, 720), (1366, 768), (1920, 1080)])
def test_layout_fits_common_desktop_screens(page, width, height):   # NFR-C1
    page.set_viewport_size({'width': width, 'height': height})
    open_patient(page, 'John Doe')
    assert page.evaluate('document.documentElement.scrollWidth') <= width, 'page scrolls sideways'
    stage = page.locator('.m3d-stage').bounding_box()
    assert stage['width'] >= 300 and stage['height'] >= 300
    for selector in ('#searchForm', '#patientList', '#addChangeBtn', '#legend'):
        box = page.locator(selector).bounding_box()
        assert box and box['x'] >= 0 and box['x'] + box['width'] <= width, f'{selector} is off screen'
