# Disaster Recovery

Production is a **single GCP VM** (`inflect-compliance`, `europe-west1-b`,
project `hazel-design-419410`) running Docker Compose. The DR posture is
simple to state: **one database dump a night, copied off the VM**, plus a
human-driven restore. Since 2026-12-28 a [continuous backup](#continuous-backup) of
the database and the uploaded files runs beside it, and a restore from it passed
its drill the same day.

> **Honest scope.** This is NOT warm standby, NOT a read replica, NOT
> active-active, and NOT cross-region in the failover sense. It buys: *if the
> database is lost, last night's copy can be restored*, and since continuous backup
> is on, very likely a much later one, with the uploaded files. It does **not**
> hold the encryption key, which has a copy of its own. See
> [The copy of the encryption key](#the-copy-of-the-encryption-key).

> **⚠ Corrected on 2026-12-21.** Until then this page described a daily
> snapshot of the VM's whole disk. The backup tooling's own record
> (`docs/backup-restore.md` in `RodnaPamet/agri-saas`) says that schedule and
> its snapshots were deleted on 2026-10-12, that nothing backed this database up
> for 13 days, and that a nightly database dump replaced it on 2026-10-25. That
> record has not been re-checked against the live project from this repository.
> The restore drill's preflight prints how many disk snapshots exist.

## DR posture: a nightly database dump

| | |
|---|---|
| **RPO (data loss)** | **24h for the database.** `inflect-db-backup.timer` on the VM dumps it at 02:15 UTC every night, and the dump holds no uploaded file. Continuous backup, on since 2026-12-28, is about 2 minutes behind for the database and 5 for the uploaded files; a restore from it passed its drill on 2026-12-28. **Neither holds the encryption key, which is kept in Google Secret Manager.** |
| **RTO (time to restore)** | **~2–4h, an estimate, never performed under incident conditions.** |
| **What is stored** | Two objects a night: `inflect/YYYY/MM/DD/inflect-<UTC>.dump` (`pg_dump -Fc`) and `inflect-<UTC>.globals.sql` beside it. The second holds the database roles, which `pg_dump` leaves out; without it every grant to `app_user` fails. |
| **Where** | `gs://inflect-db-backups-hazel`, private, `eu` multi-region, 30-day retention. It survives loss of the VM, its disk and `europe-west1-b`. |
| **Written by** | A script and timer that live in `RodnaPamet/agri-saas`, `deploy/backup/`. Its key can read the bucket and add to it, not delete or overwrite. |
| **Coverage** | The Postgres database, and nothing else. |

### Restore evidence

The drill is the `Restore drill` workflow
(`.github/workflows/restore-drill.yml`, `deploy/restore-drill/`). It restores
the newest dump into a throwaway container on the VM, with no network, and
checks the copy:

- the backup is less than 26 hours old, so last night's, and has its roles file;
- every table has its data in the dump, not only its definition;
- `pg_restore` finishes with no error;
- extensions, migrations, tables, row-security policies, grants and triggers
  match the live database. Migrations deployed since the backup are applied to
  the copy first, as the app would when it starts on a restored database, so
  they are compared whatever was deployed in between. A migration that does not
  apply fails the drill. If the app's image does not hold one, the drill says
  the comparison was not made;
- `app_user` sees nothing with no workspace set, and one workspace's rows alone
  when one is set;
- every audit-log row from before the backup is there;
- each table of the project module (schema `pm`) that held rows before the backup
  holds rows in the copy, and the drill says how many of the copy's tables are the
  module's;
- production's own key opens every workspace's data key in the copy;
- the app's container is running afterwards (it has no healthcheck of its own),
  and the worker and database report healthy.

It runs on the 1st of each month and by hand, and each run waits for the
owner's approval. `mode: preflight` only reads. The weekly
`.github/workflows/restore-drill-freshness.yml` fails when no drill has passed
in 45 days.

**First pass against production: 2026-12-24**
([run 51026755548](https://github.com/RodnaPamet/inflect-compliance/actions/runs/51026755548)),
on the dump of 02:19 UTC that day. `pg_restore` took 22 seconds, and every
check it made passed. It did **not** compare tables, policies, grants and
triggers: 24 migrations had been deployed since the backup, and the drill then
skipped the comparison in that case. Later runs are in the Actions tab. The
drill was also rehearsed on a local copy of the full schema, with damaged,
truncated, stale and incomplete backups, each of which it refused.

An earlier drill in `RodnaPamet/agri-saas` restored **disk snapshots** of this
VM on 2026-08-01, 2026-08-21, 2026-09-01 and 2026-10-03. That repository stopped
drilling this database on 2026-12-04. Those runs say nothing about the dump.

**First pass of a restore from continuous backup: 2026-12-28**
([run 52345993603](https://github.com/RodnaPamet/inflect-compliance/actions/runs/52345993603)).
It restored the database as it was at 17:09:07 UTC, from the whole copy of 08:34
and 526 segments of changes, in under three minutes with the download. Every
check passed, and every uploaded file the copy lists was in the bucket at its
full size. The project module held no row from before the backup, so its records
were not compared.

The run of 2026-12-24 is the only drill of the nightly dump so far (as of
2026-12-28). It is older than two of the
checks above (every table's data, a dump under 26 hours old) and than the tables
added since, among them the data sets of an audit and the uploads in pieces. The
next one is due on 2027-01-01 and makes all of them.

The drill restores the database only. It does not build a VM, start the Compose
stack or move DNS, so the runbooks below have never been run end to end.

### What was designed and never built

An AWS cross-region snapshot-copy DR posture was designed for this product —
EventBridge on snapshot creation, a Lambda copying to a second region under a
multi-region CMK, a retention Lambda pruning old copies. **It was never
applied.** Every `terraform apply` run failed (13 attempts, 0 successes, no
state file, no configured credentials), and the design was `count`-gated off by
default (`db_dr_region = ""` → zero DR resources) even in intent. There is no
RDS, no S3 and no cross-region copy in the recovery path. Do not plan against
it; see [#2226](https://github.com/RodnaPamet/inflect-compliance/issues/2226).

## Who hears about a missed dump

Nothing in this repository reported a missed dump until this watch; the job
itself lives in `RodnaPamet/agri-saas`. `inflect-db-backup-watch.timer` on the
VM (`deploy/backup-watch/`) reads the bucket every 15 minutes and reports every
minute whether the newest dump with its roles file is less than 26 hours old.
When it is not, the container-health policy e-mails the operator, naming the
container `inflect-db-backup`: for a dump missed at 02:15 UTC, at about 04:25.
There is no container of that name; it is the dump. If the watch cannot read the
bucket it goes on judging the last dump it saw, so a backup key that stays broken
raises the same e-mail within 26 hours.

It is part of the host config set. **It runs only once the owner has approved
`VM apply` `host-config-apply` from `main`** (`host-config-preflight` first shows
what changes); a full `apply` installs it too. The apply runs one pass and fails
if the bucket could not be read or the report was not accepted.

One gap stays: if the watch itself stops, nothing says so. The policy notices
silence only when every container's report stops. The monthly restore drill
refuses a dump that is 26 hours old, whatever the watch says.

To stop it: `sudo systemctl disable --now inflect-db-backup-watch.timer`, then
take its three entries out of `HOST_CONFIG_SET` in `deploy/apply.sh` and
`APPLIABLE` in `deploy/check-drift.sh`, or the next apply enables it again.

## What the backups hold of the client exchange

Checked on 2026-12-28 for Infleqt Audit (#6249), from the scripts, a rehearsal and
a dump of the full schema. It holds for every upload of both products.

| What | Nightly dump | Continuous backup | Who checks it |
|---|---|---|---|
| **The rows**: audits, evidence requests and everything on them, the list of client files and templates, uploads in progress, imported data sets | Yes. A dump of the whole database holds all of its tables; none is named one by one, so a new table is in the next dump | Yes | Both drill modes compare the list of tables with the live database. `drill` also fails when a table's data is missing from the dump |
| **The files**, on the VM's disk | **No** | Yes, every 5 minutes, whatever the size: one above 25 MB is copied whole once its last piece has come | The `continuous` drill: every file the database lists is there **at its full size** |
| **The pieces of a file still being sent**, and a file still being written | No | No, on purpose: they are not a file yet. After a restore its sender sends it again | Nobody; nothing is lost that anybody was told was saved |
| **The files, once they are in the files bucket** | **No** | **No**: it copies the disk | **Nobody.** Neither drill mode looks into that bucket. See [Files in the bucket](#files-in-the-bucket) |

Four things to know:

- A deleted file stays in the backup bucket for up to 30 days, as a deleted row
  stays in a dump. See `docs/data-retention.md`, "Deleted files in the backups".
- **A restore brings back what was deleted after the moment it returns to.** What a
  period deletes goes again at the next nightly run. A person who was erased does
  not: find the erasures done since that moment and repeat them
  (`docs/runbooks/dsar-erasure.md`).
- A copy that takes more than 30 minutes (many gigabytes uploaded at once, or the
  fresh copy every 14 days) makes the watch report a fault until it ends. That
  e-mail is then about a slow copy, not a stopped one.
- Leaving the pieces out was added on 2026-12-28, after the switch-on, and so was
  copying a file whose own name holds `.tmp.` (`report.tmp.xlsx`), which was skipped
  as if it were still being written. The next copy brings those along. **The VM
  runs the script it was switched on with until `continuous-backup-on` is run
  again**, which is safe while it is on. Until then a large upload in progress
  costs its size twice in the bucket and can fail one copy; the next one succeeds.

## Continuous backup

**On since 2026-12-28** ([run 52248929442](https://github.com/RodnaPamet/inflect-compliance/actions/runs/52248929442)),
when the owner approved the switch: the first changes, a whole copy of the
database and a copy of every uploaded file were in the bucket, and the alert
metric was accepted. The `VM check` check `continuous-backup` says whether it
still is. While it is off nothing of it exists on the VM: no process, no timer, no
setting, no cost. `deploy/continuous-backup/` holds all of it.

| | Off | On (today) |
|---|---|---|
| **Database** | The 02:15 UTC dump | Every change, about 2 minutes behind; restorable to any second since the oldest whole copy kept |
| **Uploaded files** | No copy | Copied every 5 minutes |
| **Encryption key** | No copy | No copy: nothing here reads or stores it |
| **Nightly dump** | Runs | Runs, unchanged. It is the second, independent way back |

**How it works when on.** `pg_receivewal` streams the database's change log
from a replication slot to a spool directory. Every 30 seconds the finished
segments go to the bucket, and each leaves the VM only once the bucket reports
the same size and hash. A quiet database still finishes a segment every minute.
A whole copy of the database is taken at switch-on and weekly, and changes are
replayed onto it. Everything goes under
`gs://inflect-db-backups-hazel/continuous/<database id>/`, with the nightly
dump's key, which can add and read but not delete or overwrite. The bucket's
own 30-day expiry removes old objects; because of it, a fresh full copy of the
uploaded files starts every 14 days.

**No restart.** Turning it on or off changes two Postgres settings by a reload,
`archive_timeout` and `max_slot_wal_keep_size`. No service of the product is
restarted.

**What it costs when on.** On a quiet database, about 1,440 segments a day of
some 75 KB each: about 3 GB in the bucket over 30 days, plus four or five weekly copies
of the database and up to three copies of the uploaded files. On the VM, about
23 GB of extra disk writes a day (each segment is 16 MB before compression),
part of one core for the upload commands, and up to 256 MB of memory for the
receiver. These are estimates from a rehearsal, not measurements of production.
The `VM check` check `backup-sizes` prints production's own sizes.

**It cannot fill the disk.** If the bucket is out of reach, the spool stops at 2
GB and Postgres then keeps at most 4 GB of log for it. Past that Postgres
gives the slot up, the chain has a gap, and running `continuous-backup-on`
again starts it afresh. A restore refuses a time that lies past a gap.

**One large import can use up that room.** Loading 3,000,000 rows of client data
(Infleqt Audit, Phase 6) wrote 2.45 GB of change log when it was measured. With
the bucket in reach it is uploaded as it is written. With the bucket out of reach,
one such import fills the 2 GB spool by itself. Its summaries
(6d) add up to 1.8 GB more, for data of nearly 3,000,000 different items.

### Turning it on

All four were done on 2026-12-28, and the drill of step 4 passed. The owner had
decided on 2026-12-26 to turn it on then, rather than with the first customer as
decided on 2026-12-22.

Each is a run of the `VM apply` workflow from `main`, and waits for the owner's
approval.

1. `continuous-backup-preflight` only reads. It checks the database's settings,
   disk, memory, the bucket key, the bucket's expiry rule and the alert path.
2. `continuous-backup-on` runs the same preflight, turns it on, and does not
   report success until the first changes, a whole copy of the database and
   every uploaded file are in the bucket and the alert metric was accepted. If
   any step fails it turns everything off again.
3. The `VM check` check `continuous-backup` shows whether it is on, and how old
   the newest change, whole copy and file copy are.
4. After 20 minutes, run the `Restore drill` workflow with `mode: continuous`.
   It restores the database as it was 15 minutes earlier into a throwaway
   container and makes the nightly drill's checks, and checks that every
   uploaded file the copy lists is in the bucket. It passed on
   2026-12-28 ([Restore evidence](#restore-evidence)).

`continuous-backup-off` stops and removes all of it from the VM, slot and
settings included. What is in the bucket stays until it expires. It is safe to
run at any time, also when a switch-on was cut short.

### When it stops working

A watch runs every minute. It asks the bucket how old its newest change is, and
reports 0 as one more `docker/container_health` series, named
`inflect-continuous-backup`, when that is over 10 minutes, the slot is missing
or lost, more than 1 GB waits, the uploaded files were last copied over 30
minutes ago, or the whole copy is over 8 days old. The container-health policy
e-mails when a series stays below 1 for 5 minutes, so a stop reaches a person
about 15 minutes after it starts. The sender reports the same fault if the watch
itself stops. If both stop at once, nothing reports it; the `continuous-backup`
check does show it.

### What is not proved

The rehearsal (`deploy/continuous-backup/rehearse.sh`, about a minute, also run
in CI) uses real Postgres 16 and the shipped scripts, and compares each restore
row for row and a 30 MB file byte for byte. It stands in for the rest. The
switch-on of 2026-12-28 proved the real bucket and key, the receiver in its real
container and one run of each unit. These are still **not** proved:

- the alert e-mail;
- a copy of many gigabytes: production held 17 uploaded files, 3 MB, that day;
- how long a restore of a week's changes takes, the most one needs. The drill of
  2026-12-28 had half a day of them, 526 segments: about a minute to fetch and
  check, and 66 seconds to replay, on a database that small.

An uploaded file changed in place under the same name is not copied again until
the next 14-day copy. The product writes each upload once, under a new name.

## Files in the bucket

Files can be moved from the VM's disk to a Google Cloud Storage bucket
(`docs/runbooks/files-bucket.md`). It is an operator's act, and it has not been
done: production keeps its files on the disk. This is what holds for a file once
it is in the bucket.

- **Losing the VM, its disk or its zone does not lose it.** The bucket is in the
  EU multi-region, so its files are kept in more than one place. A rebuilt VM reads
  them with the key in `.env.prod`, or with a new key.
- **A rebuilt VM sends NEW files to its own disk until it is told again.** That
  choice is one line in `/opt/inflect/.env.file-store`, on the lost disk and in no
  backup. Nothing says so on a screen. Run the `VM apply` actions
  `files-bucket-on`, then `files-rows`, which also starts the 30 days of
  `files-remove-local` again.
- **There is no second copy.** Neither the nightly dump nor continuous backup
  copies the bucket: continuous backup copies the uploads volume, which holds only
  what is still on the disk.
- **A file deleted by mistake or by an attacker can be brought back for 30 days**,
  by a person with rights on the project, because the bucket has soft delete. That
  is the whole of its protection against deletion. The app's own key can delete and
  overwrite files; it cannot change the bucket, shorten the 30 days or empty what
  soft delete keeps.
- **Losing the Google Cloud project loses the database, its backups and the files
  together.**
- **The database and the bucket are restored apart.** A database restored to an
  earlier day names files deleted since; those are in soft delete for 30 days. A
  file added after that day stays in the bucket with no record naming it.

## The copy of the encryption key

`DATA_ENCRYPTION_KEY` is in `/opt/inflect/.env.prod` on the VM's disk and, since
2026-12-29, in Google Secret Manager as `inflect-compliance-data-encryption-key`,
in `europe-west4`, a different region from the VM's. The owner saved it, and the
command that did so read the copy back and compared it with the key the running
app uses. No database has been restored with the copy itself yet: the drills use
the key on the VM.

**Nothing keeps the copy up to date.** Save it again after every key rotation, or
the copy opens only the backups from before it. A new value is a new version of
the same secret. Keep the old version until every kept backup is newer than the
rotation (30 days).

Two other keys are lost with the disk in the same way when they are set
(`docs/epic-b-encryption.md`): `LOOKUP_HASH_KEY`, without which nobody is found by
email address, and `DERIVED_SUBKEY_KEY`. Their secrets are named
`inflect-compliance-lookup-hash-key` and `inflect-compliance-derived-subkey-key`,
and exist only if the keys were set when the copy was made.

A project owner can read a copy back. This prints the key, so run it only where
it is going to be used, and never in a shared terminal, a log or a chat:

```bash
gcloud secrets versions access latest --secret inflect-compliance-data-encryption-key
```

## What this does NOT protect against

- **Loss of both copies of `DATA_ENCRYPTION_KEY`.** The dump holds ciphertext, so
  **a restored database without that key has unreadable encrypted columns**
  (`docs/slos.md`, SLO 7). One copy is on the VM's disk and one in
  [Secret Manager](#the-copy-of-the-encryption-key). The second one is only as
  new as the last time somebody saved it.
- **Loss of uploaded files on the VM's disk**, if continuous backup is off or
  does not restore. Until files are moved to the bucket (`STORAGE_PROVIDER=local`,
  today's setting) they are all on a Docker volume on the same disk, and the dump
  does not hold them: a database restored from it alone lists files that are not
  there. See "Files in the bucket" above for what the move changes.
- **Up to 24 hours of writes**, in the same case. Everything written after the last
  dump is lost with the database. There is no replica.
- **Loss of the GCP project.** The bucket is in the same project as the VM, so
  a project-level loss or compromise reaches both. Continuous backup writes to
  the same bucket, so this holds with it on too, and the files bucket and the
  copy of the encryption key are in the same project again.
- **Redis state.** The dump does not hold it. After a rebuild the queue is
  empty: jobs that were waiting are gone, and scheduled ones are registered
  again when the worker starts.
- **Effects outside the VM.** Emails sent, audit-stream batches delivered to
  tenants' SIEMs and identity-directory writes made after the dump stay done.
  The restored database has no record of them, and a job that runs again can
  repeat them.

## Runbook: the database is lost or damaged, the VM is fine

> Never run on production. The drill exercises the same download, roles and
> `pg_restore` steps into a throwaway container. Write down anything that
> differs. It needs SSH to the VM through IAP and the incident lead's approval:
> it loses every write since the dump.

Run this on the VM, as root (`sudo -i`):

```bash
umask 077
WORK=$(mktemp -d /var/tmp/restore-XXXXXX); cd "$WORK"
PG=$(docker ps -qf label=com.docker.compose.service=postgres | head -n 1)
compose() { docker compose --project-directory /opt/inflect --env-file /opt/inflect/.env \
  --env-file /opt/inflect/.env.prod -f /opt/inflect/docker-compose.prod.yml "$@"; }
```

1. **Stop everything that writes, then keep what is there.** The damaged
   database holds the writes the restore will not have.

   ```bash
   compose stop watchtower app worker a2a-grpc collab pgbouncer
   docker exec "$PG" pg_dump -U postgres -Fc inflect_compliance > damaged.dump
   ```

   If that dump fails, snapshot the disk instead
   ([`docs/incident-response.md`](incident-response.md), common first steps,
   step 5).

2. **Download the newest backup and its roles.**

   ```bash
   export CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE=/etc/inflect-db-backup/sa-key.json
   DUMP=$(gcloud storage ls 'gs://inflect-db-backups-hazel/inflect/**.dump' | sort | tail -n 1)
   echo "$DUMP"    # the time in the name is the recovery point: record it
   gcloud storage cp "$DUMP" db.dump
   gcloud storage cp "${DUMP%.dump}.globals.sql" globals.sql
   ```

3. **Restore beside the damaged database, never over it.** Roles first. On a
   cluster that still has them, `role ... already exists` is the only error to
   expect.

   ```bash
   docker exec -i "$PG" psql -X -q -U postgres -d postgres < globals.sql
   docker exec "$PG" createdb -U postgres -T template0 restored
   docker exec -i "$PG" pg_restore --no-owner --exit-on-error -U postgres -d restored < db.dump
   ```

4. **Swap the names and start the stack.**

   ```bash
   docker exec "$PG" psql -X -U postgres -d postgres \
     -c 'ALTER DATABASE inflect_compliance RENAME TO damaged' \
     -c 'ALTER DATABASE restored RENAME TO inflect_compliance'
   compose up -d
   ```

   A rename is refused while a connection is open; step 1 closed them. The app
   applies any migration newer than the dump when it starts.

5. **Verify** as in [step 6 below](#6-verify). Then remove `$WORK`, which holds
   customer data, and drop the `damaged` database once the incident review no
   longer needs it.

## Runbook: restore the database to a chosen minute

> It works only for a time when continuous backup was on. Never run on
> production. It needs SSH to the VM through IAP and the incident lead's
> approval: it loses every write after the chosen time.

Use it when the moment of the damage is known, such as a bad deploy or a
mistaken bulk delete. Times are UTC. Run it on the VM, as root, in the same
shell as the runbook above, whose first block sets `WORK`, `PG` and `compose`.

1. **Stop everything that writes, and keep what is there**: step 1 above. Leave
   continuous backup on; it goes on copying.

2. **Restore that minute into a throwaway container.** It takes no traffic and
   has no network, so a wrong guess costs only time: run it again with another
   `--at`. It refuses rather than restore some other time.

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/RodnaPamet/inflect-compliance/main/deploy/continuous-backup/restore-to-time.sh
   bash restore-to-time.sh --at '2026-12-22 10:14:00'
   docker exec -it time-restore-pg psql -U postgres inflect_compliance   # look before going on
   ```

   For a time in the last few minutes, wait until the `continuous-backup` check
   shows a newer change in the bucket.

3. **Take a dump and the roles out of it, and remove the container.**

   ```bash
   docker exec time-restore-pg pg_dump -U postgres -Fc inflect_compliance > db.dump
   docker exec time-restore-pg pg_dumpall -U postgres --globals-only > globals.sql
   docker rm -f -v time-restore-pg
   ```

4. **Restore it beside the damaged database, swap the names and verify**: steps 3
   to 5 above. Continuous backup carries on through it, because the database
   cluster is the same one.

Uploaded files stay on their volume, so nothing is done to them. If some were
lost too, step 2 with `--files-to <empty directory>` downloads every copied
file; copy the missing ones into the `app-uploads` volume, keeping their paths
and the owner of the files beside them.

## Runbook: the VM, its disk or its zone is lost

> Written for an on-call engineer doing this for the first time. It needs a
> Google account with Compute Engine admin rights on project
> `hazel-design-419410`, and `gcloud` authenticated on an operator's machine.
> Run the commands from the repository root and replace every `<...>`. The
> whole runbook has never been run (see [Restore evidence](#restore-evidence)),
> so write down anything that differs.

```bash
PROJECT=hazel-design-419410
gcloud config set project "$PROJECT"   # deploy/apply.sh and deploy/check-drift.sh read the project from here
ZONE=<a zone that is up>               # chosen in step 2
```

### 0. Restore, or wait?

Restore only if all of these hold. Otherwise wait.

- The VM, its disk or `europe-west1-b` is down, confirmed in the Compute
  Engine console or on Google Cloud's service health page, and recovery is more
  than 2 hours away or unknown.
- `/api/readyz` has failed for more than 15 minutes, and the cause is not a
  deploy or a config change. A bad image is a rollback (`docs/deployment.md`,
  "Rolling back"), not a restore.
- The on-call lead has approved the restore in the incident channel. Record the
  decision and the time.

If the disk survives, waiting for the zone loses no data, and **the disk may be
the only copy of the newest evidence files.** Do not delete it.

### 1. Is there a disk snapshot?

```bash
gcloud compute snapshots list --project "$PROJECT" \
  --filter="sourceDisk~/disks/inflect-compliance\$ AND status=READY" \
  --sort-by=~creationTimestamp --limit=3 \
  --format="table(name,creationTimestamp,sourceDisk.basename(),status)"
```

**If it lists one**, take the newest and follow steps 2 to 8. A snapshot brings
back the files, the key and the stack as they were when it was taken. If the
newest nightly dump is newer than the snapshot, restore that dump on the new VM
after step 4, with the runbook above. Evidence files added after the snapshot
stay lost.

**If it lists none**, the VM is rebuilt from nothing:

1. Check that `DATA_ENCRYPTION_KEY` is in Secret Manager
   ([The copy of the encryption key](#the-copy-of-the-encryption-key)). With no
   copy of it, stop and tell the incident lead before going on: the encrypted
   columns cannot be read again.
2. Create a VM with Docker and a new disk, in the zone chosen in step 2, with
   the lost one's machine type, network tags, service account and address (step
   3 says how to read them). `docs/deployment.md` describes the host files it
   needs in `/opt/inflect/`.
3. Recreate `/opt/inflect/.env` and `/opt/inflect/.env.prod`, with the
   original `DATA_ENCRYPTION_KEY`, and the original `LOOKUP_HASH_KEY` and
   `DERIVED_SUBKEY_KEY` if Secret Manager holds them.
4. Start `postgres` alone, then restore the newest dump with the runbook above.
   The backup key was on the lost disk, so download the two objects on the
   operator's machine and copy them over.

   **If continuous backup was on**, restore a minute instead of the dump. Sign
   in on the new VM with a Google account that can read the bucket (`gcloud auth
   login`), then follow the runbook above from its step 2, with the time just
   before the loss, `--image ghcr.io/rodnapamet/postgres-pgvector:16-alpine` and
   `--files-to <empty directory>`. Copy the files into the `app-uploads` volume.
   If files had been moved to the bucket, put its key back first
   (`docs/runbooks/files-bucket.md`, step 5 of its part 1).
5. Start the rest, and go on from step 5. If continuous backup was off, the
   files that were on the disk are gone; the records that name them remain.
   **If files had been moved to the bucket**, run `VM apply` → `files-bucket-on`,
   then `files-rows`, before people work again.

### 2. Create a disk from it in another zone

Choose the zone:

- **Zone lost:** another zone of `europe-west1`, i.e. `europe-west1-c` or
  `europe-west1-d`.
- **Region lost:** a zone in another EU region. The dumps are stored in the
  `eu` multi-region. `docs/sub-processors.md` names `europe-west1` as the
  hosting region, so a move to another region is recorded there.

```bash
SNAPSHOT=<name from step 1>
DISK=inflect-compliance-restore-$(date -u +%Y%m%d)

gcloud compute disks create "$DISK" --project "$PROJECT" --zone "$ZONE" \
  --source-snapshot "$SNAPSHOT"
```

Add `--type <type>` to match the lost disk's type, which the console shows.

### 3. Create a VM on that disk

The disk is a boot disk. It holds the OS, Docker, the Ops Agent, `/opt/inflect/`
and every Docker volume.

```bash
gcloud compute instances create inflect-compliance-restore \
  --project "$PROJECT" --zone "$ZONE" \
  --machine-type <the lost VM's machine type> \
  --disk "name=$DISK,boot=yes,auto-delete=no"
```

Give the new VM what the lost one had. Read it from the console, or with
`gcloud compute instances describe inflect-compliance --zone europe-west1-b`
if the API still answers for it:

- **Network tags** (`--tags`), so the firewall rules that admit ports 80 and
  443, and SSH through IAP, apply to it.
- **Service account and scopes** (`--service-account`, `--scopes`), so the Ops
  Agent can write to Cloud Logging.
- **External address.** The VM gets a new address unless a reserved static
  address that is free in the same region is attached (`--address`). Plan for a
  new one.

### 4. Check that the stack came up

The restored disk carries `/opt/inflect/` as it was at snapshot time: the
compose file, both host env files and the volumes. Docker starts on boot and
every service is `restart: unless-stopped`, so the stack that was running at
snapshot time starts again by itself. Postgres replays its WAL first.

```bash
gcloud compute ssh inflect-compliance-restore --zone "$ZONE" --tunnel-through-iap \
  --command "sudo docker ps --format '{{.Names}}\t{{.Status}}'"
```

Expect the eight services of `deploy/docker-compose.prod.yml`, plus the
observability stack's four if it was running. `worker` reports `healthy` only
after its 300-second start period. If a service is missing, start the stack
with the command `deploy/apply.sh` itself uses:

```bash
gcloud compute ssh inflect-compliance-restore --zone "$ZONE" --tunnel-through-iap \
  --command "cd /opt/inflect && sudo docker compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml up -d"
```

### 5. Repoint DNS

Point the A record for `app.inflect.bg` at the new VM's external address. The
record is held by the DNS provider for `inflect.bg`; nothing in this repository
manages it.

```bash
gcloud compute instances describe inflect-compliance-restore --zone "$ZONE" \
  --format="value(networkInterfaces[0].accessConfigs[0].natIP)"
```

Caddy's certificate for `app.inflect.bg` is in the restored `caddy-data`
volume, so TLS works as soon as the record resolves to the new address. The
`*.34-140-180-255.sslip.io` hostnames in `deploy/caddy/Caddyfile` encode the old
address and no longer reach this VM.

Sign-in redirects follow `NEXTAUTH_URL` and `AUTH_URL`. If either names an
sslip.io host, OAuth sign-in breaks until it names `app.inflect.bg`. This counts
the matching lines without printing a value:

```bash
gcloud compute ssh inflect-compliance-restore --zone "$ZONE" --tunnel-through-iap \
  --command "sudo grep -cE '^(NEXTAUTH_URL|AUTH_URL)=.*sslip' /opt/inflect/.env.prod"
```

### 6. Verify

```bash
curl -fsS https://app.inflect.bg/api/livez    # 200
curl -fsS https://app.inflect.bg/api/readyz   # 200: the database and Redis answer
```

Then a one-tenant smoke test: sign in, open the dashboard, create a Risk and
read it back, and check that the audit log shows the new entry. Confirm that
`worker` is `healthy` and `watchtower` is running, so scheduled jobs run and the
next merge reaches the VM.

### 7. Bring the host in line with `main`

The snapshot's compose file is whatever the VM ran that day. Once the service
is back, apply the canonical set from the repository, in a service window:

```bash
export VM_NAME=inflect-compliance-restore VM_ZONE="$ZONE"
export HEALTH_ORIGINS="https://app.inflect.bg"
deploy/check-drift.sh        # what differs from the repo
deploy/apply.sh              # preflight only
CONFIRM=1 deploy/apply.sh    # apply
```

`HEALTH_ORIGINS` leaves out the sslip.io origin, which no longer reaches this
VM. `apply.sh` stops in preflight while `REDIS_PASSWORD` is absent from the host
env files (`docs/deployment.md`, "Outstanding operator actions"). That stop
changes nothing, and the stack from step 4 keeps running.

### 8. Make the restored VM the production VM

- **Backups.** The nightly dump runs from a timer and a key on the VM. Check
  that both came with the disk (`systemctl list-timers inflect-db-backup.timer`),
  or install them again from `RodnaPamet/agri-saas`, `deploy/backup/`.
  Production has no backup until then. If continuous backup was on, run
  `continuous-backup-on` again: a rebuilt database is a new chain, kept apart from
  the old one.
- **The drill.** `deploy/restore-drill/vm.sh` reaches the VM by name and zone
  (`VM_NAME`, `VM_ZONE`). Point it at the new VM, run the preflight, then the
  drill.
- **Names of the old VM.** `deploy/apply.sh` and `deploy/check-drift.sh`
  default to VM `inflect-compliance` in `europe-west1-b`. `HEALTH_ORIGINS` in
  `apply.sh` and the Caddyfile name the old sslip.io address. This doc,
  `docs/deployment.md`, `docs/slos.md`, `docs/sub-processors.md` and
  `CLAUDE.md` name the VM and its zone. Change them in one pull request.
- **The old VM.** If it comes back, its stack starts with it. Stop it at once:
  `gcloud compute instances stop inflect-compliance --zone europe-west1-b`.
  Otherwise two workers each run every scheduled job, each against its own
  database, and both reach tenants' directories, SIEMs and mailboxes. The old
  disk holds the writes made between the recovery point and the outage, and nothing
  merges them into the restored database. Snapshot the old disk and keep it
  until the incident review decides what to do with it.

## Open operational questions

These block raising the customer SLA above "RTO 4h"; decide explicitly:

- **Which region for a region loss?** The dumps are in the `eu` multi-region,
  and `docs/sub-processors.md` names `europe-west1` as the hosting region. A
  restore outside the EU moves tenant data out of the EU. A restore to another
  EU region changes the declared hosting location. Pick the region before it is
  needed.
- **Who can perform the restore?** The runbooks need a person with Compute
  Engine admin rights on the project and SSH access through IAP. The drill runs
  as a service account and does not exercise a person's access. Name the
  people, and decide how break-glass access is granted and audited.
- **What is the contracted RTO with enterprise customers?** `docs/slos.md`
  SLO 7 states 4 hours, and the full runbook has never been timed. If a
  contract says 1 hour, this posture does not meet it.

## The DR ladder

1. **Nightly database dump off the VM** *(today)* — RPO 24 hours for the
   database, RTO 2–4 hours, never timed end to end. Cold.
2. **[Continuous backup](#continuous-backup)** *(on since 2026-12-28, its restore drilled that day)* —
   RPO about 2 minutes for the database and 5 for the evidence files
   (`docs/slos.md`, SLO 6). A lost disk also needs the
   [copy of the encryption key](#the-copy-of-the-encryption-key).
3. **A standby database in another zone or region**, fed by continuous WAL
   replication — RPO seconds. It needs a second machine.
4. **Active-active** — not on the roadmap. <!-- docs-accuracy-allow: DR ladder tail listing higher rungs we have deliberately not built -->

Climb a rung only when the RTO/RPO contract demands it; each rung is a
real recurring cost.
