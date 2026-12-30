-- Screenshots live in Workers KV (binding IMAGES), keyed by jot id. mime alone now marks a jot with an image.
-- json() fails on this text, which stops the migration while any screenshot is still in D1: move those to KV first.
SELECT json(CASE WHEN EXISTS (SELECT 1 FROM dumps WHERE image IS NOT NULL) THEN 'screenshots still in D1' ELSE '0' END);
ALTER TABLE dumps DROP COLUMN image;
