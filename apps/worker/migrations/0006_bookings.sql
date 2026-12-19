CREATE TABLE bookings (
  call_id TEXT PRIMARY KEY NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  status TEXT NOT NULL, reason TEXT,
  date TEXT NOT NULL, time TEXT NOT NULL, party_size INTEGER NOT NULL,
  condition TEXT, first_name TEXT, last_name TEXT, phone_number TEXT,
  note TEXT, note_confirmed INTEGER, late_warning INTEGER,
  email_status TEXT, email_started_at TEXT, created_at TEXT NOT NULL
);

-- Covers local cancellation and abandoned calls too. Checked results are
-- written before the call advances, so only outstanding requests match.
CREATE TRIGGER close_booking AFTER UPDATE OF state ON calls
WHEN NEW.state IN ('complete','busy','no_answer','declined','failed','cancelled')
BEGIN
  UPDATE bookings SET status='not_booked', reason='call_ended',
    first_name=NULL, last_name=NULL, phone_number=NULL, note=NULL
    WHERE call_id=NEW.id AND status='requested';
END;
