"""Security and privacy: who can reach what.

NFR-S1   MFA is enforced before anyone reaches patient data.
NFR-S2   PHI is encrypted at rest (Fernet) - see also test_schema.py.
NFR-PR1  Only authorised dental staff can change data.
NFR-PR2  Role-based permissions (dentist vs assistant vs developer); the
         developers' audit log shows IDs and actions, never patient details.
FR-4.2   Only a dentist reviews, approves or rejects staged edits.

None of these touch the database: every request below is stopped by the
login/role checks before any query runs.
"""
import pytest

from app.encryption import decrypt, encrypt, hash_name

# (method, path) for every endpoint that holds or changes patient data
CLINICAL = [
    ('GET', '/patients/search'),
    ('POST', '/patients/register'),
    ('GET', '/patients/1'),
    ('PUT', '/patients/1'),
    ('POST', '/patients/1/deactivate'),
    ('GET', '/patients/1/history'),
    ('GET', '/record/1'),
    ('POST', '/record/1/symptoms'),
    ('GET', '/record/1/tooth/3'),
    ('GET', '/record/1/tooth/3/history'),
    ('GET', '/record/1/staged'),
    ('GET', '/review/staging/queue'),
    ('GET', '/review/1'),
    ('PUT', '/review/1'),
    ('POST', '/review/1/approve'),
    ('POST', '/review/1/reject'),
    ('GET', '/audit/patient/1'),
]
# the developers' audit screen (auditLog.html)
DEVELOPER_ONLY = [
    ('GET', '/audit/employees'),
    ('GET', '/audit/logs'),
]
SIGNED_IN_ONLY = CLINICAL + DEVELOPER_ONLY + [('GET', '/symptoms')]
DENTIST_ONLY = [
    ('POST', '/patients/1/deactivate'),
    ('GET', '/review/staging/queue'),
    ('GET', '/review/1'),
    ('PUT', '/review/1'),
    ('POST', '/review/1/approve'),
    ('POST', '/review/1/reject'),
    ('GET', '/audit/patient/1'),
]


def call(client, method, path):
    return client.open(path, method=method, json={} if method in ('POST', 'PUT') else None,
                       headers={'Authorization': 'Bearer test-token'})


# ---------------------------------------------------------------- NFR-S1 ----

@pytest.mark.parametrize('method,path', SIGNED_IN_ONLY)
def test_signed_out_users_are_refused(client, sign_in, method, path):
    sign_in(None)
    assert call(client, method, path).status_code == 401


@pytest.mark.parametrize('method,path', SIGNED_IN_ONLY)
def test_mfa_is_required_for_patient_data(client, sign_in, method, path):
    sign_in('Dentist', mfa=False)               # password only, no second factor
    res = call(client, method, path)
    assert res.status_code == 401
    assert res.get_json()['error'] == 'MFA required'


def test_me_reports_whether_mfa_is_done(client, sign_in):
    sign_in('Dentist', mfa=False)
    assert call(client, 'GET', '/auth/me').get_json()['mfa_complete'] is False
    sign_in('Dentist', mfa=True)
    me = call(client, 'GET', '/auth/me').get_json()
    assert me['mfa_complete'] is True and me['role'] == 'Dentist'


def test_garbage_token_is_refused(client):
    # the real token check, not the stand-in: a made-up token never gets in
    res = client.get('/patients/search', headers={'Authorization': 'Bearer not-a-real-token'})
    assert res.status_code == 401


def test_switched_off_account_is_refused(client, sign_in):
    sign_in('Dentist', active=False)
    assert call(client, 'GET', '/patients/search').status_code == 403


# ------------------------------------------------------- NFR-PR1 / PR2 ----

@pytest.mark.parametrize('method,path', CLINICAL)
def test_developer_accounts_cannot_see_or_change_patient_data(client, sign_in, method, path):
    sign_in('Developer')
    assert call(client, method, path).status_code == 403


@pytest.mark.parametrize('method,path', DENTIST_ONLY)
def test_assistants_cannot_use_dentist_only_actions(client, sign_in, method, path):
    sign_in('Dental Assistant')
    assert call(client, method, path).status_code == 403


@pytest.mark.parametrize('role', ['Dentist', 'Dental Assistant'])
@pytest.mark.parametrize('method,path', DEVELOPER_ONLY)
def test_clinical_staff_cannot_open_the_developer_audit_screen(client, sign_in, role, method, path):
    sign_in(role)
    assert call(client, method, path).status_code == 403


def test_only_assistants_register_new_patients(client, sign_in):
    sign_in('Dentist')
    assert call(client, 'POST', '/patients/register').status_code == 403


def test_developer_audit_log_never_includes_patient_details():
    from types import SimpleNamespace
    from datetime import datetime
    from app.routes.audit_routes import audit_log_without_phi
    log = SimpleNamespace(timestamp=datetime(2026, 12, 1, 9, 30), action='UPDATE', patient_id=4, record_id=9, edit_id=None,
                          action_description='Updated patient fields: first_name',
                          user=SimpleNamespace(username='dr.rivera', role='Dentist'),
                          patient=SimpleNamespace(first_name=encrypt('Jane'), last_name=encrypt('Smith')))
    out = audit_log_without_phi(log)
    assert set(out) == {'timestamp', 'employee', 'role', 'action', 'patient_id', 'record_id', 'edit_id'}
    assert 'Jane' not in str(out) and 'Smith' not in str(out)


@pytest.mark.parametrize('role', ['Patient', 'Admin', 'dentist', ''])
def test_unknown_roles_get_nothing(client, sign_in, role):
    sign_in(role or 'Nobody')
    assert call(client, 'GET', '/patients/search').status_code == 403


# ---------------------------------------------------------------- NFR-S2 ----

def test_phi_is_encrypted_and_comes_back_unchanged():
    secret = 'Jane Smith, 555-0100'
    token = encrypt(secret)
    assert secret not in token
    assert token.startswith('gAAAAA')            # what the database CHECKs for
    assert decrypt(token) == secret


def test_same_value_encrypts_differently_each_time():
    assert encrypt('Jane') != encrypt('Jane')     # no patterns leak from equal names


def test_tampered_or_foreign_ciphertext_is_rejected():
    from cryptography.fernet import Fernet
    other_key = Fernet(Fernet.generate_key())
    assert decrypt(other_key.encrypt(b'Jane').decode()) is None
    assert decrypt(encrypt('Jane')[:-4] + 'AAAA') is None


def test_name_search_hash_ignores_case_and_spaces():
    assert hash_name('  Jane ') == hash_name('jane') == hash_name('JANE')
    assert len(hash_name('jane')) == 64 and hash_name('jane') != hash_name('jean')
    assert 'jane' not in hash_name('jane')


def test_api_returns_patients_decrypted(app):
    from datetime import date
    from app.models import Patient
    from app.utils import patient_to_dict
    with app.app_context():
        p = Patient(patient_id=1, first_name=encrypt('Jane'), last_name=encrypt('Smith'),
                    first_name_hash=hash_name('Jane'), last_name_hash=hash_name('Smith'),
                    dob=date(2002, 2, 2), email=encrypt('jane@example.com'), phone=None, is_active=True)
        out = patient_to_dict(p)
    assert (out['first_name'], out['last_name'], out['email'], out['dob']) == ('Jane', 'Smith', 'jane@example.com', '2002-02-02')
