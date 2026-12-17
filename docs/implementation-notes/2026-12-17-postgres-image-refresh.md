# 2026-12-17 — The Postgres image refresh

## Design

`postgres` names its image by the moving line tag
`ghcr.io/rodnapamet/postgres-pgvector:16-alpine` and has no `pull_policy`.
`docker compose up -d` therefore keeps whatever image the VM already holds
under that tag, and `deploy/apply.sh` pulls only Docling's. The image workflow
republished the image every week and on every upstream move, and none of it
reached production: on 2026-12-17 the VM still ran the build of 2026-11-15,
whose `gosu` (Go 1.27.4) the image gate had refused the day before.
`docs/deployment.md` said the next `apply` delivered each build.

Two `VM apply` actions in `deploy/vm-apply/remote.sh`:

- `postgres-refresh-preflight` prints the digest the running container was
  started from (`RepoDigests` of its image) and the digest the tag names in
  the registry (`docker buildx imagetools inspect --format '{{.Manifest.Digest}}'`).
  It pulls nothing.
- `postgres-refresh` prints the same, stops if they are equal, and otherwise
  pulls the `postgres` service's image, runs `up -d --no-deps postgres`, and
  fails unless the container is healthy within 90 s on the digest it pulled.

The same day the container was moved by hand over `gcloud` with the same two
compose commands (PostgreSQL 16.16 and pgvector 0.8.7 unchanged, `gosu` now
built with Go 1.27.5; healthy after 5 s, `readyz` 200, no database errors in
the app's log). Both actions were then run on the VM from a private stage
directory and reported the two equal digests, changing nothing.

## Files

| File | Role |
| --- | --- |
| `deploy/vm-apply/remote.sh` | `postgres_ids`, `postgres_state` and the two branches |
| `deploy/vm-apply/vm.sh` | accepts the two actions and runs them through `on_vm` |
| `.github/workflows/vm-apply.yml` | the two new choices |
| `tests/guards/vm-apply-workflow.test.ts` | the action lists, the new `buildx` verb and `.RepoDigests` field, and the refresh's own rules |
| `docs/deployment.md` | corrects "apply delivers a rebuild", the steps, the rollback, the action table |

## Decisions

- **Its own action, not a pull in `apply`.** Pulling `postgres` inside every
  `apply` would make any apply after a weekly rebuild take the database down,
  including one run only to change Caddy or a TEI service. Recreating the
  database is a separate, deliberate act with its own approval.
- **Compare digests, never image IDs.** The VM uses the containerd image store,
  where an image's ID is its index digest; under the classic store it is the
  config digest. `RepoDigests` is the registry's own name in both.
- **The preflight never pulls.** A pulled image would sit under the tag, and
  the next unrelated `apply` would recreate `postgres` with it, unannounced.
- **`--no-deps`, never `down` or `-v`.** Only the database container is
  recreated; the `pgdata` volume is the database. The base image keeps the same
  Alpine musl collation, so the data directory mounts unchanged.
- **The image is a literal in `remote.sh`, held equal to the compose file** by
  the guard, so the action cannot be pointed at another image without a
  reviewed change to both.
