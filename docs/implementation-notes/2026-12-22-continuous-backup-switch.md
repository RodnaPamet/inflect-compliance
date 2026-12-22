# 2026-12-22 — Continuous backup, behind a switch

**Commit:** the pull request that adds `deploy/continuous-backup/`

The nightly dump loses up to a day of the database and does not hold the
uploaded files at all. The owner's decision (2026-12-22) was to build the
continuous backup now and turn it on with the first customer. So this ships
**off**: merging it changes nothing on the VM.

## Design

```
postgres ──slot──> pg_receivewal ──> spool on the VM ──send, 30 s──> bucket continuous/<id>/wal
postgres ──pg_basebackup, weekly, streamed──────────────────────────> …/base/<time>.tar.gz + .ok
app-uploads volume ──rsync, 5 min───────────────────────────────────> …/files/<14-day period>
bucket + slot ──watch, 1 min──> docker/container_health series ──> the deployed e-mail policy
```

Host systemd units run one script. Only the `continuous-backup-on` action of
`VM apply` installs them, and `continuous-backup-off` removes every trace from
the VM. `restore-to-time.sh` takes the newest whole copy finished before the
chosen time, replays the changes up to it in a throwaway container with no
network, and leaves that container to be read or dumped from. The `Restore
drill` workflow's `continuous` mode runs it and then makes the nightly drill's
own checks.

## Files

| File | Role |
|---|---|
| `deploy/continuous-backup/continuous-backup.sh` | the switch (`preflight`, `on`, `off`) and what the units run (`receive`, `send`, `files`, `base`, `watch`) |
| `deploy/continuous-backup/inflect-continuous-backup-*` | the units and timers |
| `deploy/continuous-backup/restore-to-time.sh` | the restore to a chosen minute |
| `deploy/continuous-backup/rehearse.sh` | both, end to end, on real Postgres 16 with stand-ins for docker, the bucket and systemd |
| `deploy/vm-apply/`, `deploy/vm-check/`, `deploy/restore-drill/` and their workflows | three actions, two checks, one drill mode |

## Decisions

- **A replication slot, not `archive_mode`.** `archive_mode` needs a database
  restart. A slot needs none, and `archive_timeout` and `max_slot_wal_keep_size`
  apply on a reload. The slot is capped before it is created, so a dead receiver
  can never fill production's disk: past the cap the chain breaks instead.
- **A heartbeat every 30 seconds.** Postgres finishes a segment on
  `archive_timeout` only if something was written, so on a quiet night "the
  newest segment is old" would be a false alarm. One `pg_logical_emit_message`
  commit, which changes no table, makes it always mean a fault. Its commit is
  also what lets a restore stop at a chosen time on a quiet database.
- **The receiver reloads the configuration when it starts.** After a restart,
  Postgres 16 does not look at `archive_timeout` until its checkpointer next
  wakes, up to five minutes later. The rehearsal found this; a reload wakes it.
- **`pg_basebackup -X none`.** `-X stream` cannot write a tar to stdout, and
  streaming avoids needing disk for a second copy. The copy is therefore whole
  only with the segments from its start to its end, which its `.ok` file names.
  The `.ok` is written after the bucket confirms the size and hash, and a restore
  looks for nothing else.
- **A fresh full copy of the uploaded files every 14 days.** The key cannot
  overwrite and the bucket deletes after 30 days, so one create-only copy would
  expire while its files are still in use. Changing the bucket's rule instead
  would have needed the owner's console and a second place to get it wrong.
- **The existing alert series, not a new metric.** A new metric needs a new
  policy applied by hand, which is a way for this to be switched on and
  unwatched. `docker/container_health` below 1 for five minutes already e-mails.
- **A hole refuses only what lies past it.** A restore uses the unbroken run of
  segments from the copy it chose. Refusing on any hole made one repaired break
  cost every restore before it, which the rehearsal caught.
- **`on` undoes itself.** Half on holds the database's log and protects nothing.
  A repair of one already on is left running.
- **The nightly dump stays.** It is logical and independent of this chain, so a
  fault in one is not a fault in the other.
- **What was not proved** is listed in `docs/disaster-recovery.md`: the real
  bucket and key, the real container and systemd, the e-mail, and the
  `continuous` drill mode. Each is exercised by `on` or by that drill, which is
  why the drill is part of turning it on.
