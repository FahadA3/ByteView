# ByteView

Dental oral health data visualization and storage backend.

## Backend

Stack: Python (Flask), SQLAlchemy, PostgreSQL (Supabase), Supabase Auth (MFA), Fernet encryption.

### Setup

1. Create a virtual environment and install dependencies:

   ```bash
   python -m venv .venv
   source .venv/bin/activate
   pip install -r requirements.txt
   ```

2. Configure environment variables (see `.env.example`). At minimum set:

   - `DATABASE_URL` (or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`)
   - `SUPABASE_URL`
   - `FERNET_KEY` (generate with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`)

3. Create the database schema:

   ```bash
   psql "$DATABASE_URL" -f sql/schema.sql
   ```

   For a database created from an older `schema.sql`, apply the files in `sql/migrations/` in order:

   ```bash
   psql "$DATABASE_URL" -f sql/migrations/001_audit_patient_actions.sql
   psql "$DATABASE_URL" -f sql/migrations/002_missing_tooth_symptom.sql   # "Missing tooth" symptom (colours a tooth black on the main page)
   psql "$DATABASE_URL" -f sql/migrations/003_staged_edit_review_details.sql   # reject reasons and dentist edits (run before deploying)
   ```

   On Supabase the `auth.users` table already exists. For a local Postgres instance create it first:

   ```sql
   CREATE SCHEMA IF NOT EXISTS auth;
   CREATE TABLE IF NOT EXISTS auth.users (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
   ```

4. Seed application users (one row in `users` per Supabase auth user, with matching `auth_id`).

5. Run the server:

   ```bash
   python run.py
   ```

   The API is served on `http://localhost:5000`.

### API overview

- `GET /auth/me` - current user (MFA optional for this route)
- `GET /patients/search` - search by `patient_id`, `dob`, `first_name`, `last_name`
- `POST /patients/register` - register a patient (Dental Assistant)
- `GET/PUT /patients/<id>` - get / update patient
- `POST /patients/<id>/deactivate` - deactivate (Dentist)
- `GET /patients/<id>/history` - patient record timeline
- `GET /symtpoms`, `GET /symtpoms/<shorthand>` - symptom reference data
- `GET /record/<patient_id>` - current tooth records
- `GET /record/<patient_id>/staged` - a patient's staged edits, reviewed or not
- `POST /record/<patient_id>/symptoms` - add record (direct for Dentist, staged for Assistant)
- `GET /record/<patient_id>/tooth/<n>` - current record for a tooth
- `GET /record/<patient_id>/tooth/<n>/history` - tooth history
- `GET /review/staging/queue` - pending staged edits (Dentist)
- `GET/PUT /review/<edit_id>` - view / edit staged edit (Dentist)
- `POST /review/<edit_id>/approve|reject` - approve / reject (Dentist)
- `GET /audit/patient/<id>` - audit log (Dentist)
- `GET /audit/logs` - audit log without PHI, filter by `employee_id`, `patient_id`, `action`, `from`, `to`, `page` (Developer)
- `GET /audit/employees` - employees to filter by (Developer)

PHI fields are Fernet-encrypted at rest; names are hashed for search. All record-modifying actions are audit logged.
