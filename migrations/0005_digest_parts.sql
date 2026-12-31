-- Sources today's digest build has read so far, one row each (see runDigest in src/digest.ts). items is null for a source that failed.
CREATE TABLE digest_parts (
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  items TEXT,
  PRIMARY KEY (day, source)
);
