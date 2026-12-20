ALTER TABLE calls ADD COLUMN number_hash TEXT;

CREATE TABLE do_not_call_numbers (
  number_hash TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL
);
