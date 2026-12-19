CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL, email TEXT UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX shared_demo ON users(is_demo) WHERE is_demo = 1;

CREATE TABLE preferences (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users ON DELETE CASCADE,
  needs_json TEXT, spoken_lang TEXT, reading_lang TEXT, text_size TEXT, contrast TEXT, updated_at TEXT
);
CREATE TABLE venues (
  id TEXT PRIMARY KEY NOT NULL, google_place_id TEXT UNIQUE, country_code TEXT, timezone TEXT,
  default_spoken_lang TEXT, do_not_call INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE website_checks (
  id TEXT PRIMARY KEY NOT NULL, venue_id TEXT NOT NULL REFERENCES venues,
  status TEXT NOT NULL, checked_at TEXT, claims_json TEXT, pdf_text_json TEXT
);
CREATE INDEX checks_latest ON website_checks(venue_id, checked_at DESC);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY NOT NULL, user_id TEXT REFERENCES users ON DELETE CASCADE,
  csrf_token TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE sign_in_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL, return_to TEXT NOT NULL,
  expires_at TEXT NOT NULL, used_at TEXT
);
CREATE INDEX tokens_expiry ON sign_in_tokens(expires_at);

CREATE TABLE calls (
  id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES users,
  venue_id TEXT NOT NULL REFERENCES venues, idempotency_key TEXT,
  to_number TEXT, is_demo INTEGER NOT NULL DEFAULT 0,
  session_id TEXT REFERENCES sessions(id_hash) ON DELETE SET NULL,
  spoken_lang TEXT, reading_lang TEXT, question_ids_json TEXT, custom_question TEXT,
  state TEXT NOT NULL, attempt INTEGER DEFAULT 0, scheduled_for TEXT,
  twilio_call_sid TEXT, last_seq INTEGER DEFAULT 0, revision INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT, ended_at TEXT, summary_text TEXT
);
CREATE INDEX calls_owner ON calls(user_id, is_demo, created_at DESC);
CREATE INDEX calls_session ON calls(session_id);
CREATE INDEX calls_global ON calls(is_demo, created_at);
CREATE INDEX calls_number ON calls(to_number, created_at);
CREATE INDEX calls_branch ON calls(venue_id, ended_at);
CREATE INDEX calls_retention ON calls(ended_at);
CREATE INDEX calls_provider ON calls(twilio_call_sid);

CREATE TABLE call_events (
  call_id TEXT NOT NULL REFERENCES calls ON DELETE CASCADE, seq INTEGER NOT NULL,
  at TEXT NOT NULL, type TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY(call_id, seq)
);
CREATE TABLE follow_ups (
  id TEXT PRIMARY KEY NOT NULL, call_id TEXT NOT NULL REFERENCES calls ON DELETE CASCADE,
  client_message_id TEXT NOT NULL, text TEXT, status TEXT NOT NULL, UNIQUE(call_id, client_message_id)
);
CREATE TABLE findings (
  id TEXT PRIMARY KEY NOT NULL, call_id TEXT NOT NULL REFERENCES calls ON DELETE CASCADE,
  venue_id TEXT NOT NULL REFERENCES venues, question_id TEXT, topic TEXT, status TEXT,
  value TEXT, text TEXT, caveats_json TEXT, original_text TEXT, original_lang TEXT,
  source TEXT, observed_at TEXT, eligible_for_sharing INTEGER DEFAULT 0
);
CREATE INDEX findings_call ON findings(call_id);
CREATE INDEX findings_branch ON findings(venue_id, topic);
CREATE TABLE report_previews (
  id TEXT PRIMARY KEY NOT NULL, call_id TEXT NOT NULL REFERENCES calls ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users, finding_ids_json TEXT, call_revision INTEGER,
  sanitised_json TEXT, expires_at TEXT NOT NULL
);
CREATE INDEX previews_expiry ON report_previews(expires_at);
CREATE INDEX previews_call ON report_previews(call_id, user_id);
CREATE TABLE reports (
  id TEXT PRIMARY KEY NOT NULL, venue_id TEXT NOT NULL REFERENCES venues,
  call_id TEXT NOT NULL REFERENCES calls, user_id TEXT NOT NULL REFERENCES users,
  published_json TEXT NOT NULL, observed_at TEXT, published_at TEXT, withdrawn_at TEXT
);
CREATE INDEX reports_branch ON reports(venue_id, withdrawn_at, published_at DESC);
CREATE INDEX reports_call ON reports(call_id);
CREATE INDEX reports_owner ON reports(user_id);
CREATE TABLE community_corrections (
  id TEXT PRIMARY KEY NOT NULL, venue_id TEXT NOT NULL REFERENCES venues,
  user_id TEXT NOT NULL REFERENCES users, target_type TEXT, target_id TEXT, topic TEXT,
  text TEXT, created_at TEXT, hidden INTEGER DEFAULT 0
);
CREATE INDEX corrections_branch ON community_corrections(venue_id, hidden, created_at DESC);
CREATE TABLE idempotency_keys (
  key TEXT NOT NULL, owner TEXT NOT NULL,
  route TEXT NOT NULL, response_json TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(owner, route, key)
);
CREATE INDEX keys_expiry ON idempotency_keys(created_at);
CREATE TABLE rate_limits (
  key TEXT NOT NULL, window_start TEXT NOT NULL, expires_at TEXT NOT NULL, count INTEGER NOT NULL,
  PRIMARY KEY(key, window_start)
);
CREATE INDEX limits_expiry ON rate_limits(expires_at);
