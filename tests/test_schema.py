"""The database design in sql/schema.sql (+ migrations) matches the requirements.

FR-2.1   32 adult teeth (Universal 1-32) plus whole-mouth records, and the
         15 symptoms from the SRS's "Symptoms, Acronyms, and References" document.
FR-1.4   Every change is audit logged.
FR-4.1/2 Staged edits: Staged/Approved/Rejected, and nobody approves their own.
NFR-S2   PHI columns only accept Fernet-encrypted values (encryption at rest),
         including a dentist's reason for rejecting a staged edit.
NFR-PR1  Only dental staff roles exist (no patient accounts that could edit data).
NFR-PR2  Row Level Security blocks Supabase's public Data API from the tables.
"""
import re

from conftest import read

SCHEMA = read('sql/schema.sql')
MIGRATIONS = ''.join(read(f'sql/migrations/{name}') for name in (
    '001_audit_patient_actions.sql', '002_missing_tooth_symptom.sql', '003_staged_edit_review_details.sql'))

# The 15 symptoms in the SRS's linked document (Shorthand-Ver column)
SRS_SYMPTOMS = ['TACH', 'SENS', 'PAIN', 'CARS', 'FRAC', 'LOOS', 'LOST', 'DISC',
                'SWEL', 'BLED', 'GING', 'POCK', 'BADB', 'DRYM', 'JAWP']


def table(name):
    """The CREATE TABLE statement for one table."""
    m = re.search(rf'CREATE TABLE {name} \((.*?)\n\);', SCHEMA, re.S)
    assert m, f'table {name} not found in schema.sql'
    return m.group(1)


def symptom_codes(sql):
    # rows look like:    ('TACH', 'Toothache', 'Pain in or around a tooth; record ...'),
    block = sql.split('INSERT INTO symptoms', 1)[1].split('CREATE TABLE', 1)[0]
    return re.findall(r"^\s*\('([A-Z]{4})',", block, re.M)


# ---------------------------------------------------------------- FR-2.1 ----

def test_tooth_numbers_are_the_32_adult_teeth():
    for name in ('tooth_records', 'staged_edits'):
        assert re.search(r'tooth_number INT CHECK \(tooth_number BETWEEN 1 (AND|and) 32\)', table(name)), name


def test_one_current_record_per_tooth_including_whole_mouth():
    assert re.search(r'UNIQUE INDEX tooth_records_one_current_idx\s+ON tooth_records \(patient_id, COALESCE\(tooth_number, 0\)\)\s+WHERE change_date IS NULL', SCHEMA)


def test_symptom_list_matches_the_srs_document():
    codes = symptom_codes(SCHEMA)
    assert codes == SRS_SYMPTOMS
    assert all(len(c) == 4 for c in codes)       # "a recognizable 4-char version of the formal name"


def test_missing_tooth_migration_is_safe_to_rerun():
    assert "'MISS'" in MIGRATIONS and 'ON CONFLICT (shorthand) DO NOTHING' in MIGRATIONS


def test_record_history_dates_are_kept_in_order():
    tr = table('tooth_records')
    assert 'start_date TIMESTAMPTZ NOT NULL' in tr
    assert 'CHECK (change_date IS NULL OR change_date >= start_date)' in tr


# ---------------------------------------------------------------- FR-1.4 ----

def test_audit_log_records_who_and_when_for_every_kind_of_change():
    audit = table('audit_logs')
    assert 'user_id INT NOT NULL' in audit and 'timestamp TIMESTAMPTZ NOT NULL' in audit
    for action in ('CREATE', 'UPDATE', 'ARCHIVE', 'STAGE_EDIT', 'APPROVE_EDIT', 'REJECT_EDIT'):
        assert f"'{action}'" in audit, action


# ------------------------------------------------------------- FR-4.1/4.2 ----

def test_staged_edits_have_a_review_state_and_no_self_approval():
    staged = table('staged_edits')
    assert "CHECK (status IN ('Staged', 'Approved', 'Rejected'))" in staged
    assert 'CHECK (reviewed_by <> user_id)' in staged


def test_dentist_edits_keep_the_assistants_original_version():
    staged = table('staged_edits')
    assert 'original_payload JSONB' in staged and 'edited_by INT REFERENCES users(id)' in staged


# ---------------------------------------------------------------- NFR-S2 ----

def test_phi_columns_only_accept_encrypted_values():
    patients = table('patients')
    for col in ('first_name', 'last_name', 'phone', 'email'):
        assert re.search(rf"\b{col} TEXT[^,\n]*CHECK \({col} LIKE 'gAAAAA%'\)", patients), col
    assert "CHECK (symptom_notes LIKE 'gAAAAA%')" in table('tooth_records')
    assert "reject_reason TEXT CHECK (reject_reason LIKE 'gAAAAA%')" in table('staged_edits')
    assert "reject_reason TEXT CHECK (reject_reason LIKE 'gAAAAA%')" in MIGRATIONS     # same rule for existing databases


def test_names_are_searched_by_hash_not_plain_text():
    patients = table('patients')
    assert re.search(r"first_name_hash CHAR\(64\) NOT NULL CHECK \(first_name_hash ~ '\^\[0-9a-f\]\{64\}\$'\)", patients)


# ------------------------------------------------------- NFR-PR1 / PR2 ----

def test_only_dental_staff_roles_exist():
    users = table('users')
    assert "CHECK (role IN ('Dentist', 'Dental Assistant', 'Developer'))" in users


def test_row_level_security_is_on_for_every_table_with_patient_data():
    for name in ('users', 'patients', 'staged_edits', 'tooth_records', 'audit_logs'):
        assert f'ALTER TABLE {name} ENABLE ROW LEVEL SECURITY;' in SCHEMA, name
