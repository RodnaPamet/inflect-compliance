# Production Sizing Playbook

Production is one GCP VM running the Compose stack in
[`deploy/docker-compose.prod.yml`](../deploy/docker-compose.prod.yml). It runs
one `app` container and one `worker` container. Nothing autoscales. More
capacity means a larger machine type, or a setting changed in that compose file
and applied with `deploy/apply.sh`. [`docs/deployment.md`](deployment.md)
describes how the VM is deployed.

This doc lists what shares the machine, which settings bound its capacity, the
signal that says each one is short, and what to change first.

> **What is measured.** No load test has been run against the production VM,
> so this doc gives no capacity figure for it. The load data in the repo
> is the nightly k6 smoke ([below](#the-k6-baseline)) and the weekly launch day
> of the project module (`PM launch load`; what it found stands in the
> [module map](inflect-business/islestone-module.md), "As built (9.2c, …)").
> Both run on a CI runner, without most of the production stack, and as of
> 2026-10-25 the k6 smoke crosses its own thresholds. Where the repo has no figure, this doc says what to measure.

## What runs on the VM

The services in `deploy/docker-compose.prod.yml`:

| Service | Image | Role | Limits set in the compose file |
|---|---|---|---|
| `caddy` | `caddy:2.11-alpine` | TLS and reverse proxy. Publishes the only host ports, 80 and 443. | 256 MB, 1.0 CPU |
| `app` | `ghcr.io/rodnapamet/inflect-compliance:latest` | Next.js web server. Runs `prisma migrate deploy` when it starts. | 2 GB with a 1.25 GB V8 heap, 1.5 CPU (1 GB until 2026-12-27, too little for the app as it has grown) |
| `worker` | the same image | BullMQ worker and scheduler (`scripts/worker.ts`, `scripts/scheduler.ts`). | 1 GB with a 576 MB V8 heap, 1.0 CPU, half CPU weight (768 MB from 2026-12-03 to 2026-12-26, too little for several file jobs at once) |
| `pgbouncer` | `edoburu/pgbouncer:v1.26.2-p0`, by digest | Transaction-mode pool between `app`/`worker` and Postgres. | 128 MB, 1.0 CPU; `DEFAULT_POOL_SIZE` 25, `MAX_DB_CONNECTIONS` 50, `MAX_CLIENT_CONN` 200 |
| `postgres` | `ghcr.io/rodnapamet/postgres-pgvector:16-alpine` (`postgres:16-alpine` plus pgvector) | The database. | 2 GB, 1.5 CPU; `max_connections` is not set |
| `redis` | `redis:7-alpine` | BullMQ job queue, rate limits, cache. AOF persistence on. | 768 MB, 1.0 CPU; `--maxmemory 256mb`, `--maxmemory-policy noeviction` |
| `clamav` | `clamav/clamav:1.4.7`, by digest | Malware check of the project module's files. | 3 GB, 1.0 CPU, half CPU weight |
| `watchtower` | `containrrr/watchtower:latest` | Rolls `app` and `worker` onto a new image. | 128 MB, 0.25 CPU |

Four more things share the machine:

- **Every service sets `mem_limit` and `cpus`** (capacity budget C1,
  2026-11-12). A container that reaches its memory limit is killed and
  restarted on its own, rather than the kernel choosing a process anywhere on
  the VM. A limit takes effect when the container is recreated from the file
  (`CONFIRM=1 deploy/apply.sh`, or the overlay's own path); a container created
  before that keeps running without one, and the `VM capacity` workflow's
  "Mem limit" column shows which. The limits of the canonical file and the two running overlays sum to
  9,216 MiB, under the 14,848 MiB (14.5 GB) budget of host memory minus
  1.5 GB, with about 5.5 GB of the budget unallocated. The basis
  for each figure, and the risk of a kill at the limit, are in
  [`implementation-notes/2026-11-12-capacity-c1.md`](implementation-notes/2026-11-12-capacity-c1.md)
  and, for `app`, `worker` and the scanner's re-sizing from 24 hours of
  measured peaks, [`implementation-notes/2026-11-14-capacity-c1b.md`](implementation-notes/2026-11-14-capacity-c1b.md);
  `tests/guards/deploy-compose-canonical.test.ts` holds the budget.
- **The observability stack** is packaged as a separate Compose project to
  run on the same VM (`infra/observability/docker-compose.observability.yml`).
  The repository's record of the running stack lists none of its containers
  ([`docs/observability/03-prometheus-grafana.md`](observability/03-prometheus-grafana.md#where-it-runs)).
  Where it runs, its four containers carry caps: collector 512 MB / 1 CPU,
  Prometheus 1 GB / 1 CPU, Tempo 1 GB / 1 CPU, Grafana 512 MB / 0.75 CPU. See
  `docs/observability/01-deployment-topology.md`.
- **Opt-in overlays** in `deploy/` add services to the same VM when an
  operator starts them. `docker-compose.harness-scanner.yml` (the scanner,
  256 MB / 1.0 CPU, and its egress proxy, 256 MB / 0.5 CPU) and
  `docker-compose.legacy-mcp-proving.yml` (256 MB / 0.5 CPU) run there and are
  counted in the budget. `docker-compose.pipelock.yml` is not enabled and
  carries no limits yet. The OrangeHRM lab overlay was retired on 2026-11-12 and
  is outside the budget; its containers leave the VM when the operator runs
  the retirement runbook in
  [`implementation-notes/2026-11-12-capacity-c1.md`](implementation-notes/2026-11-12-capacity-c1.md).
- **One disk holds everything**: the OS, Docker images, the Postgres and Redis
  data, evidence uploads, container logs and the observability volumes. Each
  container's log is capped at three 10 MB files (`x-logging` in the compose
  file). The disk's size and backups are in
  [`docs/disaster-recovery.md`](disaster-recovery.md).

## The machine type

The VM is an `e2-highmem-4` (4 vCPUs, 32 GB) since 2026-12-19, resized from
an `e2-highmem-2` (2 vCPUs, 16 GB) by the owner's decision that day (capacity
budget C2, [the note](implementation-notes/2026-12-19-vm-resize-e2-highmem-4.md)).
Nothing in this repository sets the machine type. Check the current one in the
Compute Engine console before planning. The memory limits together stay under
30.5 GB (host memory minus 1.5 GB), which
`tests/guards/deploy-compose-canonical.test.ts` holds.

Changing the machine type needs the VM stopped, which stops
the whole stack rather than restarting `app`, so it needs a service window. The
containers start again on boot (`restart: unless-stopped`). Take a manual disk
snapshot before the stop.

A larger machine type does not give a container more memory on its own: each
one is held to its `mem_limit`. Raise the limits that are short in the same
change, within the new budget (host memory minus 1.5 GB).

## Signals and what to change first

Find the constraint before changing anything. Each change below fixes one kind
of shortage and does nothing for the others.

| Signal | Where to read it | First change |
|---|---|---|
| Host CPU or memory near its limit | `sudo docker stats --no-stream` on the VM; the VM's CPU graph in the Compute Engine console | A larger machine type. |
| A container at its memory limit, or restarted with out-of-memory kills | The `VM capacity` workflow: each container's limit, peak memory and OOM kills | Raise that container's `mem_limit`, within the budget, if its peak is real rather than page cache. |
| `app` or `worker` restarting with exit code 134 and `Reached heap limit` in its log, and no OOM kill | `sudo docker inspect -f '{{.State.ExitCode}} {{.RestartCount}}'` on the container; its log | The V8 heap ceiling (`--max-old-space-size` in the service's `NODE_OPTIONS`) was reached before the memory limit. Raise both together, within the budget. |
| API p95 near the SLO: reads 500 ms, writes 1000 ms (`docs/slos.md`, SLO 2 and 2b) | Recording rule `job:api_request_duration_ms:p95`; alert `ApiLatencySloBreach` (p95 above 750 ms for 15 minutes); the `inflect-api-overview` dashboard | If host CPU is high, a larger machine type. If it is not, find the slow route or query first. |
| Clients waiting for a database connection | PgBouncer's admin console (`SHOW POOLS`, the `cl_waiting` column); one stats line a minute in the `pgbouncer` log (`STATS_PERIOD: 60`) | [Raise the PgBouncer pool](#database-connections), within Postgres `max_connections`. |
| Jobs waiting | `redis-cli LLEN bull:inflect-jobs:wait`, as in the Redis triage in `docs/incident-response.md`. Where the observability stack runs: recording rule `job:job_queue_depth:max`, whose `waiting` and `prioritized` states are the backlog; alert `JobQueueDepthGrowing` (backlog above 500 and growing for 20 minutes); the `inflect-jobs-and-queues` dashboard. The worker reports them only with `OTEL_ENABLED=true` | See [worker throughput](#worker-throughput). |
| Redis near 256 MB, or `OOM` errors in the `app` or `worker` log | `redis-cli INFO memory` (`used_memory` against `maxmemory`) | [Raise `--maxmemory`](#redis-memory), if the host has memory to give. |
| Disk filling | `df -h` on the VM | A larger disk. |

The metric names come from `infra/observability/prometheus/rules/` and the
dashboards from `infra/observability/grafana/dashboards/`. The alerts and
dashboards are described in `docs/observability/03-prometheus-grafana.md`.
They exist only where the observability stack runs, and the repository's
record of production lists no such stack; production's alerts are the GCP
Cloud Monitoring policies in `infra/alerts/policies/`.

Every setting below is in `deploy/docker-compose.prod.yml` or in source. A
change is a pull request, then `deploy/apply.sh` (`CONFIRM=1` applies) for a
compose change, or a merge for a source change. `apply.sh` recreates
containers, so run it in a service window.

### Database connections

- The `app` and the `worker` each hold a node-postgres pool of up to
  `DB_POOL_MAX` (25) connections to PgBouncer. It is a constant in
  `src/lib/db/concurrency-limits.ts`, which explains why it is 25. A second
  pool of the same size exists when `DATABASE_READ_URL` is set.
- PgBouncer runs in transaction mode. It maps those clients onto at most
  `DEFAULT_POOL_SIZE` (25) server connections per database and user pair, and
  at most `MAX_DB_CONNECTIONS` (50) to the database in total. It accepts at most
  `MAX_CLIENT_CONN` (200) clients.
- The compose file does not set Postgres's `max_connections`, so it is the
  value `initdb` chose. Read it with `SHOW max_connections`. Connections made
  through `DIRECT_DATABASE_URL`, which bypasses PgBouncer, count against it
  too.

To raise the pool, edit the `pgbouncer` environment in the compose file. Keep
`MAX_DB_CONNECTIONS` plus any direct connections below `max_connections`.
Going past `max_connections` also needs a change to the `postgres` service.

### Worker throughput

One `worker` container runs every background job. Its BullMQ settings are
constants in `scripts/worker.ts`: `concurrency: 5`, and a `limiter` of 50 jobs
per 60 seconds. No environment variable changes either.

- If more than 50 jobs a minute arrive for long, the queue grows whatever the
  machine's size. Raising the limiter is a code change.
- If jobs wait while host CPU is idle, raise `concurrency`, also in code.
- At most 3 of the 5 places hold agent runs (`AGENT_RUN_PLACES`,
  `src/app-layer/jobs/agent-run-places.ts`). A run beyond them waits its turn in
  the queue. Raise the two together, and leave places for the other jobs.
- If jobs wait and host CPU is busy, the machine is the constraint.

The compose file defines one `worker` and has no replica setting.

### An import of client data

An audit firm's largest import (3,000,000 rows of CSV, or 200,000 of Excel) runs in
the `worker`, one at a time for all firms and never from 00:00 to 05:30 UTC. Measured
with the containers' own limits on a test machine, not on the VM
([the note](implementation-notes/2026-12-28-audit-dataset-hardening.md)):

| What it takes | For 3,000,000 rows |
|---|---|
| Time, from the start to its summaries | 7 to 9 minutes |
| `worker` memory | At most 627 MB of its 1,024 alone, 904 beside other large jobs |
| `app` memory, to show a workbook before it is imported | At most 68 MB more, one workbook at a time |
| Disk for good | About 1 GB: 287 bytes a row and 59 for its summaries. The import asks for 1,500 a row, which leaves room for the nightly copy and the restore drill's |
| The database's change log | About 2 GB |

The rest of the product stayed inside its limits meanwhile, with 40 reads and 5 writes
a second beside it. How long they waited depends on what else the machine does:

| p95 while an import runs, on 4 CPUs | Reads (limit 500 ms) | Writes (limit 1,000 ms) |
|---|---|---|
| Nothing else running | At most 49 ms | At most 139 ms |
| Other work too, a load of 2.5 to 9 | At most 201 ms | At most 835 ms, in the 20 seconds of the summaries |

The VM has other containers on its 4 vCPUs, so expect the second line. A workspace holds at
most 10,000,000 rows, so about 3.5 GB. The limits are in
`src/lib/audit-datasets/limits.ts`; measure again with `scripts/dataset-memory/machine.sh`
before raising one.

### Redis memory

`redis` runs with `--maxmemory 256mb` and `--maxmemory-policy noeviction`. At
the cap Redis refuses writes with an `OOM` error rather than dropping keys, so
an enqueue fails loudly instead of losing a job. `docs/deployment.md`, section
"Redis — eviction policy", explains why. Raise `--maxmemory` in the `redis`
service's `command:`. Applying it restarts Redis; the AOF keeps queued jobs.
Raise the service's `mem_limit` (768 MB) with it: an AOF rewrite forks, and the
copy-on-write pages can briefly double the resident data, so the limit is kept
at about twice `--maxmemory` plus the process.

## Load tiers

The four tiers are load bands, each paired with the change that serves it.
Only the first rests on a measurement, and that measurement is the CI smoke,
not the VM.

| Tier | Load | What serves it | Provenance |
|------|------|----------------|------------|
| **small** | Up to the smoke's 25 concurrent virtual users | Today's VM and compose settings | observed¹ |
| **medium** | More than that, while today's machine type stays within the SLOs | Today's VM, with whichever setting its signal names | extrapolated² |
| **large** | More than today's machine type carries | A larger machine type, same compose file | extrapolated² |
| **enterprise** | More than one VM carries | Nothing in this repository: the stack is one Compose project on one host | extrapolated² |

¹ **observed** — the nightly smoke runs at this concurrency, on a CI runner
rather than the VM. `src/lib/db/concurrency-limits.ts` sizes the database pool
to it. Its recent runs do not show this tier healthy; see below.
² **extrapolated and untested** — no load test has measured where one band
ends and the next begins.

<!-- sizing-provenance
small: observed — nightly k6 smoke at 25 VUs via load-test.yml, on a GitHub-hosted runner, not on the VM; crossing its own thresholds in every run checked from 2026-09-26 to 2026-10-25
medium: extrapolated — untested; today's VM with setting changes; where the band ends is unmeasured
large: extrapolated — untested; a larger machine type running the same compose file
enterprise: extrapolated — untested; more than one VM; no deployment shape for it in this repo
-->

### People at work in Islestone

The project module has a load test of its own, because its screens ask more of the server than a list does:
200 people at once in 50 workspaces, each taking a turn every ten seconds or so (owner decision 871). It was
measured on 31 December 2026 with the app held to production's own limits (1.5 CPUs, 2 GB, a 1280 MB heap) on
a test machine, not on the VM, with Postgres beside it and no PgBouncer:

| What they wait for | 95 of 100 within | Limit |
|---|---:|---:|
| A page: My Work, a board, a project, an item | 561 ms | 2,000 ms |
| A list, the Inbox, a search | 270 ms | 1,000 ms |
| A change | 239 ms | 1,000 ms |
| A sign-in, while people arrive over five minutes | 482 ms | 3,000 ms |

The app's memory stayed near 1.3 GB. What runs out first is the one thread that runs the app's JavaScript. It
was busy for 55 to 66 % of the time, and above about 85 % waits grow from tenths of a second to seconds. Its
work is mostly the number of database statements a screen needs, not their weight, so a larger machine helps
little; fewer statements, or a second `app` container, do. Signing in is the exception: a password check takes
close to half a second of a CPU on purpose. When the same 200 people signed in within one minute, half of them
waited nine seconds or longer, and pages were slow until the last was in.

`PM launch load` (`.github/workflows/pm-launch-load.yml`) repeats the test every Sunday on a GitHub-hosted
runner, without the container limits. That machine is slower, so everything is closer to its limit there: on 31
December 2026 pages took up to 1,474 ms, lists 571 ms and changes 973 ms (95 of 100), and all of it was in time.
`npm run perf:pm-launch` runs it against any server that holds the seed.

## The k6 baseline

`tests/load/` holds three k6 scenarios: `auth.js`, `lists.js` and
`mutations.js`. `tests/load/README.md` documents them, and `docs/slos.md` maps
them to the SLOs. `.github/workflows/load-test.yml` runs `auth.js` and
`lists.js` every night at 25 virtual users for one minute of steady state. It
can also be started by hand with another scenario, VU count and duration.

Three things limit what it says about production:

- **It is not the production stack.** It runs on a GitHub-hosted
  `ubuntu-latest` runner, against `next start`, with Postgres and Redis as
  service containers. There is no PgBouncer, worker, ClamAV or Caddy, and
  nothing else shares the machine.
- **A green run proves the scenarios measured something, not that they met
  their budgets.** Each k6 step is `continue-on-error`, so latency thresholds
  are reported, not enforced. A gate step (`scripts/k6-summary-gate.mjs`)
  fails the run when under 95% of a scenario's checks or list requests
  succeed, when a thresholded metric has no samples, or when k6 wrote no
  summary. Read latency in the job log or in the `k6-results-<run id>`
  artifact, which is kept for 7 days.
- **Its list numbers before 2026-10-26 measured nothing.** About 99.7% of the
  list requests in `lists.js` failed (`list_success_rate` about 0.3%) in the
  runs of 2026-09-26, 2026-10-11 and 2026-10-25. k6 empties a virtual user's
  cookie jar at the start of every iteration, so each one was signed out after
  its first, and the list latencies from those runs are of 401 responses. That
  is fixed (#4307). The login step was unaffected: its p95 in the same runs was
  7.3 to 8.5 s, against a 1.5 s threshold.

The smoke's thresholds are wider than the SLOs on purpose: `p(95)<800` ms for
list reads, against the 500 ms read SLO. A capacity figure for the VM needs a
run against the VM's own stack, at rising VU counts, with a warm-up, while
watching the signals above. Tenants load the system in different ways, so
re-measure when the mix of tenants changes.
