-- The day's digest, one row per America/New_York date (the cron builds it, see src/digest.ts).
CREATE TABLE digests (
  day TEXT PRIMARY KEY,
  weather TEXT NOT NULL DEFAULT '',
  highlights TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
-- A row exists while an item is checked on that date.
CREATE TABLE checks (
  day TEXT NOT NULL,
  item TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (day, item)
);
ALTER TABLE devices ADD COLUMN morning_time TEXT NOT NULL DEFAULT '07:15';
ALTER TABLE devices ADD COLUMN last_morning_date TEXT;
