CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tz TEXT NOT NULL DEFAULT 'UTC',
  review_time TEXT NOT NULL DEFAULT '21:00',
  last_review_date TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE setup_links (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
-- status: open | done | someday. rung: 0 new, 1 after first Later (+7d), 2 after second (+30d).
CREATE TABLE dumps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL DEFAULT '',
  image BLOB,
  mime TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  rung INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX dumps_status ON dumps (status, due_at);
CREATE TABLE push_subs (
  endpoint TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);
