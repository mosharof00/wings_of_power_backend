-- Moved from 20261119110626_add_page_read, which ran before StoryTheme existed
-- on a fresh database (T-BE-039). DROP DEFAULT is a no-op where already applied.
ALTER TABLE "StoryTheme" ALTER COLUMN "updated_at" DROP DEFAULT;
