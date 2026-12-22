CREATE TABLE pending_caption_cleanup (
  call_id TEXT PRIMARY KEY NOT NULL
);
ALTER TABLE follow_ups ADD COLUMN reason TEXT;
