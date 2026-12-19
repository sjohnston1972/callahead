ALTER TABLE community_corrections RENAME TO old_corrections;
CREATE TABLE community_corrections (
  id TEXT PRIMARY KEY NOT NULL, venue_id TEXT NOT NULL REFERENCES venues,
  user_id TEXT REFERENCES users, target_type TEXT, target_id TEXT, topic TEXT,
  text TEXT, created_at TEXT, hidden INTEGER DEFAULT 0
);
INSERT INTO community_corrections SELECT * FROM old_corrections;
DROP TABLE old_corrections;
CREATE INDEX corrections_branch ON community_corrections(venue_id, hidden, created_at DESC);

-- A checking row's timestamp is its lease start until completion.
UPDATE website_checks SET status='could_not_check' WHERE status='checking' AND checked_at IS NULL;
CREATE TRIGGER check_started AFTER INSERT ON website_checks
WHEN NEW.status='checking' AND NEW.checked_at IS NULL
BEGIN
  UPDATE website_checks SET checked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;
CREATE VIEW check_status AS
SELECT rowid AS sequence, *, CASE WHEN status='checking' AND unixepoch(checked_at)<=unixepoch()-60
  THEN 'could_not_check' ELSE status END AS effective
FROM website_checks;
