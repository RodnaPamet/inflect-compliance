-- `Evidence.fileSize`, the copy of its file's `sizeBytes`: the same change as
-- `20270223130000_file_record_size_double`, for the same reasons and with the
-- same lock and recovery. Measured: 14 ms for 1,000 rows, 1.1 s for 100,000.
SET lock_timeout = '60s';

-- No writer stores a negative size, but this column had no CHECK: one found
-- would stop the deployment, and is no size, so it becomes NULL.
ALTER TABLE "Evidence"
    ALTER COLUMN "fileSize" TYPE DOUBLE PRECISION USING (CASE WHEN "fileSize" >= 0 THEN "fileSize" END),
    ADD CONSTRAINT "Evidence_fileSize_whole_bytes"
        CHECK ("fileSize" >= 0 AND "fileSize" <= 9007199254740991 AND "fileSize" = floor("fileSize"));

RESET lock_timeout;
