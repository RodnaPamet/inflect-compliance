-- Infleqt Audit 7e: a test count brought to the day of a stock list it was not counted on.
--
-- 7c made room for the comparison in the runs' tables. A row of one also keeps the day
-- its count was brought to the end of, from the moment it was counted at, so the page
-- and the Excel file can say from which day the movements were taken. Nullable and
-- written only by a comparison; the build before it writes no comparison.

SET lock_timeout = '5s';

ALTER TABLE "AuditInventoryResult" ADD COLUMN "edgeOn" date;

RESET lock_timeout;
