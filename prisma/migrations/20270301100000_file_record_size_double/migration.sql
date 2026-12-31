-- `FileRecord.sizeBytes` holds a size over 2 GiB: INTEGER to double precision,
-- exact for every whole number of bytes to 2^53 - 1 (9 PB).
--
-- Safe while the previous version still runs: its client declares an Int, and
-- reads, writes, filters and sums the new column unchanged.
--
-- The change of type rewrites the table and its indexes under an exclusive
-- lock, once: the CHECK is added by the same statement and checked in the same
-- pass. Measured on PostgreSQL 16: 11 ms for 1,000 rows, 0.8 s for 100,000.
--
-- While it waits for the lock, every later reader waits behind it, so it gives
-- up after 60 seconds (a running pg_dump holds the table that long). One
-- table and one ALTER per migration: a timeout leaves nothing applied, and
-- neither lock is held while waiting for the other. To recover, end what holds
-- the table, `prisma migrate resolve --rolled-back <this migration>`, deploy.
--
-- SET, not SET LOCAL: `migrate deploy` runs each statement in a transaction of
-- its own, where SET LOCAL has no effect on the next one.
SET lock_timeout = '60s';

-- The upper bound also refuses NaN and Infinity, which sort above every number.
ALTER TABLE "FileRecord"
    ALTER COLUMN "sizeBytes" TYPE DOUBLE PRECISION,
    ADD CONSTRAINT "FileRecord_sizeBytes_whole_bytes"
        CHECK ("sizeBytes" >= 0 AND "sizeBytes" <= 9007199254740991 AND "sizeBytes" = floor("sizeBytes"));

RESET lock_timeout;
