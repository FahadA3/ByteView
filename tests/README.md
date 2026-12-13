# ByteView tests

Short tests tied to the requirements in the SRS. None of them touch the real
database or Supabase, and none need you to sign in.

## Run them

```bash
pip install -r tests/requirements.txt
pytest tests                       # everything that can run on your machine
```

The browser tests also need a browser for Playwright (once):

```bash
python -m playwright install chromium
```

Without it they are skipped, not failed. To check the live site too:

```bash
BYTEVIEW_URL=https://your-site.vercel.app pytest tests/test_deployed.py
```

On Windows PowerShell: `$env:BYTEVIEW_URL="https://your-site.vercel.app"; pytest tests/test_deployed.py`

## What each file checks

| File | Requirements | What it checks |
|---|---|---|
| `test_security.py` | NFR-S1, NFR-S2, NFR-PR1, NFR-PR2, FR-4.2 | Every patient-data endpoint refuses signed-out users and users without MFA; Developer accounts can't reach patient data; assistants can't approve, reject, deactivate or read the audit log; only assistants register patients; dentists and assistants can't open the developers' audit screen, whose entries never include patient details; PHI encryption round-trips and rejects tampering; name search uses hashes |
| `test_schema.py` | FR-2.1, FR-1.4, FR-4.1, FR-4.2, NFR-S2, NFR-PR1, NFR-PR2 | Teeth are 1–32 plus whole mouth; the 15 symptoms match the SRS's symptoms document; the audit log covers every kind of change; nobody can approve their own staged edit, and a dentist's edit keeps the assistant's original; PHI columns (including rejection reasons) only accept encrypted values; only staff roles exist; Row Level Security is on |
| `test_frontend_static.py` | NFR-M1, NFR-S1, NFR-S2, NFR-P2, NFR-C1, FR-2.1, FR-3.2 | The page only talks to the API and every API path it uses exists; no database settings or keys in browser files; nothing loads over plain http; the main page requires login; the 3D model has all 32 teeth and is under 3 MB; pages have a responsive viewport |
| `test_browser.py` | NFR-P1, NFR-P2, NFR-U2, NFR-C1, FR-3.1, FR-3.2 | In a headless browser with a stand-in API: search under 2 s, coloured mouth under 3 s after opening a patient, one click from the list to the mouth, tooth click and whole-mouth toggle open the right form, layout fits 1280×720 to 1920×1080 |
| `test_deployed.py` | NFR-S2, NFR-S1, NFR-P1, NFR-R1 | The live site uses https (http is redirected), is up, answers in under 2 s, only exposes the public sign-in key, and refuses signed-out API calls |
| `uptime_check.py` | NFR-R1 | Not a test: leave it running during clinic hours and it reports whether uptime met 95% |

## Not covered by automated tests

- **NFR-R2 (daily backups):** check the backup settings in the Supabase dashboard.
- **NFR-U1 (under an hour of training):** best checked by watching a classmate use the app for the first time.
- **NFR-M2 (documentation):** reviewed by people, not tests.
- **The review queue, symptom chart and audit screens in a browser:** their server rules and API paths are covered, but `test_browser.py` doesn't click through them yet.
