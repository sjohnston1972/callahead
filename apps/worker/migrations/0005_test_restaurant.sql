-- The test restaurant. Its phone number is not here: see src/test-restaurant.ts.
INSERT INTO venues(id,country_code,timezone,default_spoken_lang,created_at)
VALUES('casa-lima-test','GB','Europe/London','en-GB',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
