INSERT INTO venues(id,country_code,timezone,default_spoken_lang,created_at)
VALUES('casa-lima-demo','PT','Europe/Lisbon','pt-PT',strftime('%Y-%m-%dT%H:%M:%fZ','now'));

ALTER TABLE sessions ADD COLUMN demo_preferences TEXT;
ALTER TABLE calls ADD COLUMN updated_at TEXT;
ALTER TABLE reports ADD COLUMN preview_id TEXT;
CREATE UNIQUE INDEX published_preview ON reports(preview_id);
CREATE UNIQUE INDEX one_public_report ON reports(call_id) WHERE withdrawn_at IS NULL AND published_at IS NOT NULL;
