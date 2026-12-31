# 2026-12-26: moving stored files to a bucket

Owner decision of 2026-12-26: uploaded files move from the production VM's disk to
a Google Cloud Storage bucket in the EU.

## Design

- **The bucket is given to the app before anything uses it.** The Compose file
  names it only when `S3_ACCESS_KEY_ID` is in `.env.prod`
  (`${S3_ACCESS_KEY_ID:+…}`), so merging and applying change nothing without a key.
  With it, `storageProvidersInReach` includes the bucket, so deletes reach both
  stores while new files still go to the disk.
- **The switch is a file, not a pull request.** `.env.file-store` is an optional
  second `env_file`, read after `.env.prod`. Only `files-bucket-on` / `-off` write
  it. On proves the bucket first and undoes itself unless `/api/readyz` answers
  with the bucket's own check `ok`. The file says what the next container will do,
  so every action that depends on it also asks the running ones.
- **The copy walks the disk** (`scripts/files-to-bucket.ts`): photos, generated
  reports and exports, and originals whose `FileRecord` was purged are known by
  key alone, so no table lists every file.
- **A record moves on proof, not on the copy's word.** `rows` hashes the bucket's
  object against the row's own SHA-256.
- **30 days are counted twice**: by the day `files-rows` finished, in the action,
  and by the youngest file on the disk, in the program.

## Decisions

- **Reading an object back is the hash check.** Google's multipart objects carry
  no MD5 and an ETag that is no hash of the bytes, so nothing cheaper than a read
  answers "is this the file". It costs about $0.02 a GiB from the EU multi-region.
- **A row whose file is in neither place does not block the move.** It lost its
  bytes earlier (a finished deletion keeps its row 90 days), and removing the disk's
  copies cannot hurt it. It is counted.
- **`pm.StoredFile.provider` was immutable.** The trigger now admits LOCAL to S3,
  alone, on a row with its key, never as `app_user`. S3 to LOCAL stays refused.
- **No audit row per moved record.** Nothing a workspace can see changes: the file,
  its hash and its record are the same. The run's own log carries the counts.
- **Rolling the Compose file back past this change is refused** once the switch
  has been used, because the older file gives the app no bucket.
- **`scripts/migrate-files-to-cloud.ts` was removed.** It paged with a cursor over
  a filter that migrated rows leave, so it could skip a file per batch, saw only
  `FileRecord`, failed over 50 MB, deleted at once and was not in the image.
- **Deleting what a store does not hold succeeds.** Google answers 404 `NoSuchKey`
  where AWS answers 204, and a delete asks every store in reach, so without this a
  photo upload would fail and a queued deletion stick from the first `apply` with a
  key. The name decides, not the status: a missing bucket is a 404 too.
- **A project module file changes store only between two writes, never under one.**
  An allowance, a re-check and the image copies name the store they wrote to in
  their `WHERE`, so a row `files-rows` moved meanwhile is refused or done again.

## Risk and rollback

- **Merging and applying** change nothing without the key. The migration only
  replaces a trigger's function with one that admits a single extra change; the
  running version never makes it, so it needs no order.
- **The highest risk is after the switch**: a deleted bucket or a key turned off
  makes the files there unreadable. The runbook says so where a key is changed.
- **Rolling the image back** to the version just before this one is safe for reads
  and uploads while the bucket is on: it already reads each record's own store. It
  deletes a file from one store only, so a copy in the other stays behind. Turn the
  switch off before going back further than that.
- **Rolling the switch back** is `files-bucket-off`. **Rolling the migration back**
  is a forward fix, and is not needed: the function is a superset of the old one.
