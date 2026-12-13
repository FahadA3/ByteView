"""Frontend checks that need no browser.

NFR-M1   The frontend is decoupled from the database: it only talks to the
         Flask API, every API path it uses exists, and no database settings
         or keys are in the browser files.
NFR-S1   The main page sends signed-out users to the login page.
NFR-S2   Nothing is loaded over plain http (encryption in transit).
NFR-P2   The 3D model is small enough to load quickly.
NFR-C1   Pages set a viewport for responsive layout.
FR-2.1 / FR-3.2  The 3D model has all 32 teeth, individually selectable.
"""
import json
import re
import struct

import pytest

from conftest import ROOT, read

FRONTEND = ROOT / 'frontend'
WEB_FILES = sorted(p for p in FRONTEND.iterdir() if p.suffix in ('.html', '.js', '.css'))
HOME_JS = read('frontend/homePage.js')


# ---------------------------------------------------------------- NFR-M1 ----

def api_calls():
    """(method, path) for every api(...) / apiFetch(...) call in the frontend's JavaScript.
    Paths keep their ${...} parts, e.g. `/review/${edit.edit_id}/${decision}`."""
    calls = set()
    for file in FRONTEND.glob('*.js'):
        for line in file.read_text(encoding='utf-8').splitlines():
            m = re.search(r"\b(?:api|apiFetch)\(\s*[`'\"](/[^`'\"]*)", line)
            if not m:
                continue
            method = re.search(r"method:\s*'(\w+)'", line)
            calls.add((method.group(1) if method else 'GET', m.group(1).split('?')[0]))
    return sorted(calls)


def as_regex(path, variable):
    """'/review/${id}/${decision}' or '/review/<int:edit_id>/approve' as a regex."""
    parts = re.split(variable, path)
    return re.compile('^' + '[^/]+'.join(re.escape(p) for p in parts) + '$')


def route_exists(app, method, path):
    page_regex = as_regex(path, r'\$\{[^}]+\}')
    page_sample = re.sub(r'\$\{[^}]+\}', '1', path)
    for rule in app.url_map.iter_rules():
        if rule.endpoint == 'static' or method not in rule.methods:
            continue
        rule_sample = re.sub(r'<[^>]+>', '1', rule.rule)
        if as_regex(rule.rule, r'<[^>]+>').match(page_sample) or page_regex.match(rule_sample):
            return True
    return False


def test_page_uses_the_api():
    paths = {p for _, p in api_calls()}
    assert {'/patients/search', '/symptoms', '/record/${p.patient_id}', '/record/${pid}/symptoms'} <= paths


@pytest.mark.parametrize('method,path', api_calls())
def test_every_api_path_the_page_calls_exists(app, method, path):
    assert route_exists(app, method, path), f'no Flask route for {method} {path}'


def test_api_check_catches_a_missing_route(app):
    # the check above must fail for a route that doesn't exist
    assert not route_exists(app, 'GET', '/patients/${id}/xrays')
    assert not route_exists(app, 'DELETE', '/record/${pid}')


@pytest.mark.parametrize('file', WEB_FILES, ids=lambda p: p.name)
def test_no_database_access_or_secrets_in_browser_files(file):
    text = file.read_text(encoding='utf-8')
    for bad in ('DATABASE_URL', 'FERNET', 'SUPABASE_JWT_SECRET', 'service_role', 'postgres://', 'postgresql://', 'DB_PASSWORD'):
        assert bad not in text, f'{bad} found in {file.name}'
    # supabase-js is only for signing in, never for reading tables directly
    assert not re.search(r"\.from\(\s*['\"](patients|tooth_records|staged_edits|audit_logs|users|symptoms)", text)


def test_symptom_codes_used_by_the_page_exist_in_the_database():
    sql = read('sql/schema.sql') + read('sql/migrations/002_missing_tooth_symptom.sql')
    known = set(re.findall(r"\('([A-Z]{4})',", sql))
    config = HOME_JS.split('const STATUS_RULES', 1)[1].split('const CLINICAL_ROLES', 1)[0]
    used = set(re.findall(r"'([A-Z]{4})'", config))
    assert used and used <= known, f'unknown codes: {used - known}'


# ---------------------------------------------------------------- NFR-S1 ----

def test_main_page_requires_login():
    assert 'await requireLogin()' in HOME_JS
    html = read('frontend/homePage.html')
    # requireLogin() comes from auth.js, so auth.js must load before the page script
    assert html.index('<script src="auth.js">') < html.index('<script type="module" src="homePage.js">')


def test_patient_data_is_never_inserted_as_html():
    # names and notes are added as text, so they can't inject scripts
    assert not re.search(r'\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write', HOME_JS)


# ---------------------------------------------------------------- NFR-S2 ----

@pytest.mark.parametrize('file', WEB_FILES, ids=lambda p: p.name)
def test_nothing_loads_over_plain_http(file):
    text = file.read_text(encoding='utf-8')
    insecure = re.findall(r'http://(?!www\.w3\.org)[^\s\'")]+', text)
    assert not insecure, insecure


# ---------------------------------------------------------------- NFR-C1 ----

@pytest.mark.parametrize('file', sorted(FRONTEND.glob('*.html')), ids=lambda p: p.name)
def test_pages_are_set_up_for_responsive_layout(file):
    html = file.read_text(encoding='utf-8')
    assert re.search(r'<meta name="viewport" content="width=device-width, initial-scale=1">', html)
    assert '<html lang="en">' in html


# ------------------------------------------------- FR-2.1 / FR-3.2 / P2 ----

def gltf_json(path):
    data = path.read_bytes()
    magic, _version, _length = struct.unpack_from('<4sII', data, 0)
    assert magic == b'glTF'
    chunk_len, chunk_type = struct.unpack_from('<I4s', data, 12)
    assert chunk_type == b'JSON'
    return json.loads(data[20:20 + chunk_len])


def test_mouth_model_has_all_32_teeth_gums_and_tongue():
    names = {n.get('name') for n in gltf_json(FRONTEND / 'models' / 'mouth.glb')['nodes']}
    assert {f'tooth_{n}' for n in range(1, 33)} <= names
    assert {'gum_upper', 'gum_lower', 'tongue'} <= names


def test_mouth_model_is_small_enough_to_load_fast():
    size_mb = (FRONTEND / 'models' / 'mouth.glb').stat().st_size / 1e6
    assert size_mb < 3, f'mouth.glb is {size_mb:.1f} MB; keep it under 3 MB for the 3-second target'
