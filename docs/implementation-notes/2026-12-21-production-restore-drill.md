# 2026-12-21 — The production restore drill

**Commit:** `feat(ops): restore last night's production backup and check it (#6096)`

## Design

Nothing had restored a backup of this database since 2026-10-03. The drill that
did lived in `RodnaPamet/agri-saas`, restored disk snapshots, and was dropped
there on 2026-12-04 after the snapshots themselves were replaced by a nightly
`pg_dump` (2026-10-25, recorded in that repository). The weekly freshness check
is what kept reporting it.

`restore-drill.yml` takes one of two modes and runs `deploy/restore-drill/vm.sh`
on the runner, which stages `remote.sh` on the production VM and runs it there:

```
preflight   read-only: a recent backup with its roles file, disk, memory
drill       preflight → throwaway container → roles → pg_restore → checks → removal
```

The restored copy is compared with the live database, which is read in
read-only transactions only: extensions, migrations, tables, policies, forced
row security, grants to `app_user` and triggers. Then three things are exercised
on the copy: tenant isolation as `app_user`, the append-only audit log from
before the backup, and production's own key opening every workspace's data key.

## Files

| File | Role |
| --- | --- |
| `.github/workflows/restore-drill.yml` | Two named modes, monthly drill, `production` environment, `main` only |
| `deploy/restore-drill/vm.sh` | Runner half: stage, preflight, drill once, always clean up, disk-snapshot report |
| `deploy/restore-drill/remote.sh` | VM half: the restore and its checks |
| `.github/workflows/restore-drill-freshness.yml` | Now watches this repository's drill |
| `tests/guards/restore-drill-workflow.test.ts` | Workflow shape, and both scripts run against fake `docker` and `gcloud` |
| `docs/disaster-recovery.md`, `docs/slos.md` and others | The recovery source is the dump, not a snapshot |

## Decisions

- **It runs on the production VM, not on a GitHub runner.** A runner would need
  a new grant on the backup bucket, would hold every customer's data on a
  machine outside the project, and could not try production's key. The cost is
  load on the VM: the container is capped at 1 GB and one core, and the
  preflight refuses with less than 2 GB of memory available or without room for
  two copies of the database and 2 GB to spare.
- **No network, trust authentication, no log.** The container is reachable only
  through `docker exec`. Postgres logs a failing statement with its data, so its
  log is not kept.
- **The workflow's logs are public**, so a Postgres error message is never
  printed: it can quote a row. A failed `pg_restore` names the last schema
  object it reached.
- **The drill is watched by its job name.** `Restore drill (drill)` and
  `Restore drill (preflight)` differ so that a green preflight never reads as a
  restore.
- **It is scheduled although every run needs an approval.** A drill somebody has
  to remember is how the last one lapsed. An unapproved run does nothing, and
  the freshness check reports it after 45 days.
- **A migration deployed since the backup is INFO, not a failure**, and the
  schema comparison is then skipped and said to be. Otherwise a deploy between
  02:15 and the drill would fail a good backup.
- **Not covered.** Field values under a workspace's data key are not decrypted,
  only the data key itself. The rehearsal used the Debian pgvector image, not
  production's Alpine one. The dump holds no evidence file and no encryption
  key, which the preflight reports beside the count of disk snapshots.
