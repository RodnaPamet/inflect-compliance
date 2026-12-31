-- Islestone module 6.5b2: how many index runs in a row failed on a source, so
-- that each failure puts it off for longer.
--
-- A run takes what is due, newest first. A source that always fails (a text the
-- embedding service refuses) would stand first at every run and hold back the
-- others; with this count its next turn is a quarter of an hour away, then half
-- an hour, up to a day.
--
-- One column with a constant default: the table is not rewritten, and a
-- container of the build before this one reads and writes its rows as it did.
-- The lock is ACCESS EXCLUSIVE for milliseconds, on a table no container
-- writes yet.
ALTER TABLE "pm"."KnowledgeSource" ADD COLUMN "failures" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "pm"."KnowledgeSource" ADD CONSTRAINT "KnowledgeSource_failures_not_negative"
    CHECK ("failures" >= 0);
