-- Adds a "Missing tooth" symptom so the main page can colour missing teeth
-- black (the colour code on the main page: Black = Missing).
-- Reference data only: no table changes, and the API already accepts any code
-- that is in the symptoms table. Safe to run more than once.

INSERT INTO symptoms (shorthand, formal_name, description)
VALUES ('MISS', 'Missing tooth', 'Tooth is absent: extracted, lost, or never erupted.')
ON CONFLICT (shorthand) DO NOTHING;
