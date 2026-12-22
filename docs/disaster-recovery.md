# Disaster Recovery

Production is a **single GCP VM** (`inflect-compliance`, `europe-west1-b`,
project `hazel-design-419410`) running Docker Compose. The DR posture is
simple to state: **one database dump a night, copied off the VM**, plus a
human-driven restore.

> **Honest scope.** This is NOT warm standby, NOT a read replica, NOT
> active-active, and NOT cross-region in the failover sense. It buys: *if the
> database is lost, last night's copy can be restored.* It does **not** cover
> the uploaded evidence files or the encryption key. See
> [What this does NOT protect against](#what-this-does-not-protect-against).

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
| **RPO (data loss)** | **24h for the database.** `inflect-db-backup.timer` on the VM dumps it at 02:15 UTC every night. There is no PITR: `archive_mode=off`, so there is no WAL chain to roll forward. **Evidence files and the encryption key have no recovery point.** |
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

- the backup is recent, whole and has its roles file;
- `pg_restore` finishes with no error;
- extensions, migrations, tables, row-security policies, grants and triggers
  match the live database;
- `app_user` sees nothing with no workspace set, and one workspace's rows alone
  when one is set;
- every audit-log row from before the backup is there;
- production's own key opens every workspace's data key in the copy;
- the app, worker and database are healthy afterwards.

It runs on the 1st of each month and by hand, and each run waits for the
owner's approval. `mode: preflight` only reads. The weekly
`.github/workflows/restore-drill-freshness.yml` fails when no drill has passed
in 45 days.

> **⚠ No run of this drill against production is recorded on this page.** Its
> runs are the record: read them in the Actions tab. It was rehearsed on
> 2026-12-21 against a local copy of the full schema, with damaged, truncated,
> stale and incomplete backups, each of which it refused.

An earlier drill in `RodnaPamet/agri-saas` restored **disk snapshots** of this
VM on 2026-08-01, 2026-08-21, 2026-09-01 and 2026-10-03. That repository stopped
drilling this database on 2026-12-04. Those runs say nothing about the dump.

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

## What this does NOT protect against

- **Loss of `DATA_ENCRYPTION_KEY`.** The only copy this repository knows of is
  in `/opt/inflect/.env.prod`, on the VM's disk. The dump holds ciphertext, so
  **a restored database without that key has unreadable encrypted columns**
  (`docs/slos.md`, SLO 7). Losing the disk loses both unless the key is also
  kept somewhere else.
- **Loss of uploaded evidence files.** They are on a Docker volume on the same
  disk (`STORAGE_PROVIDER=local`). There is no object store and the dump does
  not hold them. A restored database lists files that are not there.
- **Up to 24 hours of writes.** Everything written after the last dump is lost
  with the database. There is no WAL archive to replay and no replica. The ways
  to shrink that window are in [the DR ladder](#the-dr-ladder); none is built.
- **Loss of the GCP project.** The bucket is in the same project as the VM, so
  a project-level loss or compromise reaches both.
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
the only copy of the evidence files and the encryption key.** Do not delete it.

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

1. Find `DATA_ENCRYPTION_KEY`. With no copy of it, stop and tell the incident
   lead before going on: the encrypted columns cannot be read again.
2. Create a VM with Docker and a new disk, in the zone chosen in step 2, with
   the lost one's machine type, network tags, service account and address (step
   3 says how to read them). `docs/deployment.md` describes the host files it
   needs in `/opt/inflect/`.
3. Recreate `/opt/inflect/.env` and `/opt/inflect/.env.prod`, with the
   original `DATA_ENCRYPTION_KEY`.
4. Start `postgres` alone, then restore the newest dump with the runbook above.
   The backup key was on the lost disk, so download the two objects on the
   operator's machine and copy them over.
5. Start the rest, and go on from step 5. Evidence files are gone; the records
   that name them remain.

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
  Production has no backup until then.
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

- **Where is a second copy of `DATA_ENCRYPTION_KEY` kept?** With none, losing
  the VM's disk makes every encrypted column in every backup unreadable.
- **Where is a second copy of the evidence files kept?** Nothing copies them off
  the VM's disk today.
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
2. **Evidence files and the encryption key off the VM's disk, and Postgres WAL
   archiving** — the first makes a lost disk recoverable, the second brings the
   database's recovery point to minutes (`docs/slos.md`, SLO 6).
3. **A standby database in another zone or region**, fed by continuous WAL
   replication — RPO seconds. It needs a second machine.
4. **Active-active** — not on the roadmap. <!-- docs-accuracy-allow: DR ladder tail listing higher rungs we have deliberately not built -->

Climb a rung only when the RTO/RPO contract demands it; each rung is a
real recurring cost.
