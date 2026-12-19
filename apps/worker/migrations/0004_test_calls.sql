-- Which test calls there were, so that the test page can list them. What was said stays in each call's own log.
CREATE TABLE test_calls (
  id TEXT PRIMARY KEY NOT NULL,
  -- "phone", or "robot" with the name of the scene, such as "robot menu"
  who TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX test_calls_newest ON test_calls(created_at DESC);
