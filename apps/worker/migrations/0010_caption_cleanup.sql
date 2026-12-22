CREATE TABLE pending_caption_cleanup (
  call_id TEXT PRIMARY KEY NOT NULL,
  queued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX caption_queue ON pending_caption_cleanup(queued_at);
ALTER TABLE follow_ups ADD COLUMN reason TEXT;
