# 2026-12-27 — Deploy and restore review fixes

**Commit:** `fix(deploy): a host waiting for DNS no longer blocks the Caddyfile` and the four after it

## Design

An outside review of the deploy and restore tooling found ten places where the
tooling said something other than what had happened. The behaviour is documented
in `docs/deployment.md` and `docs/disaster-recovery.md`; this note keeps why.

## Files

| File | Role |
| --- | --- |
| `deploy/apply.sh` | `DNS_PENDING`, the added-hostname check, checked restores, the services check, one closing report |
| `deploy/vm-apply/assert-current.sh` | Refuses a late-approved write whose files are not `main`'s |
| `deploy/backup-watch/` | Reports a missed nightly dump on the metric that already alerts |
| `deploy/restore-drill/remote.sh` | 26-hour limit; every table's data is in the dump |

## Decisions

- **`audit.infleqt.io` keeps its site block.** The review proposed removing it
  until its DNS record exists. The owner adds that record, so a list of hosts that
  wait keeps the block ready and needs no second pull request.
- **The lookup runs in the Caddy container (`nslookup`), not `getent`.** `getent`
  exits the same way for "no such name" and "the resolver failed", and only the
  first may leave a host unchecked.
- **`caddy reload --force`.** Re-applying an unchanged file is a no-op to Caddy, so
  a host whose record has just appeared would not ask for its certificate.
- **The dump watch judges the last dump it saw while the bucket is unreadable.**
  Posting nothing would hide a broken key: the policy's absence condition sums
  every container's series, so one silent series is not noticed.
- **The dump watch uses the existing metric and policy.** A policy of its own would
  need the owner to create it in GCP before anybody was told anything.
- **The table-data check compares names, not row counts.** `pg_restore -l` lists a
  data entry for an empty table that was dumped, so an empty table is not a failure.
- **A failed `up -d` is recorded, not fatal.** It is the likeliest real failure, and
  ending the run there hid every other failed part and never asked the containers.
