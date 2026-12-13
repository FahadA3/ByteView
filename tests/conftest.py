"""Shared setup for the ByteView tests.

The tests never talk to the real database or Supabase: the settings below
point the app at a database address where nothing listens and at a made-up
Supabase project, and a fresh encryption key is generated for every run.
They are set before the app is imported, and load_dotenv() never overrides
variables that are already set, so your real .env is not used for them.
"""
import os
import pathlib
import sys
import uuid
from types import SimpleNamespace

import pytest
from cryptography.fernet import Fernet

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

os.environ['DATABASE_URL'] = 'postgresql://test:test@127.0.0.1:1/byteview_test'
os.environ['SUPABASE_URL'] = 'https://byteview-test.supabase.co'
os.environ['SUPABASE_ANON_KEY'] = 'test-anon-key'
os.environ['FERNET_KEY'] = Fernet.generate_key().decode()
os.environ.pop('VERCEL', None)


def pytest_configure(config):
    config.addinivalue_line('markers', 'browser: needs Playwright and a browser (skipped if missing)')
    config.addinivalue_line('markers', 'deployed: needs BYTEVIEW_URL pointing at a running site')


@pytest.fixture
def app():
    from app import create_app
    flask_app = create_app()
    flask_app.config['TESTING'] = True
    return flask_app


@pytest.fixture
def client(app):
    return app.test_client()


@pytest.fixture
def sign_in(monkeypatch):
    """Pretend a user is signed in, without Supabase or the database.

        sign_in('Dentist')                  # signed in and passed MFA
        sign_in('Dental Assistant', mfa=False)
        sign_in('Dentist', active=False)    # account switched off
        sign_in(None)                       # no valid token at all
    """
    import app.auth as auth

    def _sign_in(role, mfa=True, active=True):
        if role is None:
            monkeypatch.setattr(auth, '_decode_token', lambda: None)
            return None
        user = SimpleNamespace(id=7, username='test.' + role.split()[-1].lower(), role=role, is_active=active)
        claims = {'sub': str(uuid.uuid4()), 'aal': 'aal2' if mfa else 'aal1', 'email': 'test@example.com'}
        monkeypatch.setattr(auth, '_decode_token', lambda: claims)
        lookup = SimpleNamespace(filter_by=lambda **kw: SimpleNamespace(first=lambda: user))
        monkeypatch.setattr(auth, 'User', SimpleNamespace(query=lookup))
        return user

    return _sign_in


def read(path):
    """Text of a file in the project, e.g. read('sql/schema.sql')."""
    return (ROOT / path).read_text(encoding='utf-8')
