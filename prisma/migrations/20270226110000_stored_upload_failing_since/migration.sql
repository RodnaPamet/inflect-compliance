-- When saving a received file first went wrong. Its job is asked for again for
-- days and marks the row each time, so without this a file that cannot be saved
-- would keep its evidence request from being submitted for as long.
--
-- Added only: NULL means no fault was seen, which is what the version before
-- this one leaves on every row.
ALTER TABLE "StoredUpload" ADD COLUMN "failingSince" TIMESTAMP(3);
