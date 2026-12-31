# Service Level Objectives (SLOs)

> inflect-compliance — Production Operational Standards
>
> Epic 19: Observability & Operational Readiness

---

## Overview

This document defines measurable Service Level Objectives (SLOs) for the inflect-compliance platform. Each SLO specifies:

- **Exact objective** — the target value
- **Measurement formula** — how the SLO is computed
- **Scope** — what traffic/operations count
- **Exclusions** — what is intentionally excluded
- **Time window** — rolling evaluation period
- **Telemetry source** — which metric(s) power the measurement
- **Alert threshold** — when human attention is needed

These SLOs are designed to be immediately measurable using the OTel metrics
emitted by `src/lib/observability/metrics.ts` through `withApiErrorHandling`.

---

## Telemetry Inventory

The following OTel metrics are emitted at every API request completion:

| Metric Name | Type | Labels | Source |
|---|---|---|---|
| `api_request_count` | Counter | `http_method`, `http_route`, `http_status_code` | `metrics.ts` → `withApiErrorHandling` |
| `api_request_duration` | Histogram (ms) | `http_method`, `http_route`, `http_status_code` | `metrics.ts` → `withApiErrorHandling` |
| `api_request_errors` | Counter | `http_method`, `http_route`, `error_code` | `metrics.ts` → `withApiErrorHandling` |

> **Note**: OTel metric names use dots (`api.request.count`) but Prometheus
> convention converts these to underscores (`api_request_count`). All PromQL
> in this document uses the Prometheus-convention names.

### Health probes (separate from API SLO traffic):

| Endpoint | Purpose | Metric Coverage |
|---|---|---|
| `GET /api/livez` | Process liveness | HTTP status only (no OTel metrics) |
| `GET /api/readyz` | Dependency readiness | HTTP status + structured JSON checks |
| `GET /api/health` | Deprecated alias | Same as readyz |

---

## SLO 1: API Availability

### Objective

**≥ 99.9% of API requests return a non-5xx response** (rolling 30-day window).

### Measurement Formula

```
availability = 1 - (
  sum(api_request_count{http_status_code=~"5.."}) /
  sum(api_request_count)
)
```

### Scope

All HTTP requests that pass through `withApiErrorHandling` — this covers:

- All tenant-scoped API routes (`/api/t/[tenantSlug]/*`)
- All legacy API routes (`/api/controls`, `/api/risks`, etc.)
- Admin API routes (`/api/admin/*`)
- Auth API routes (`/api/auth/*`)
- SSO callback routes
- Webhook receivers (`/api/stripe/webhook`)

### Exclusions

| Excluded | Reason |
|---|---|
| `/api/livez` | Infrastructure probe — not user-facing |
| `/api/readyz` | Infrastructure probe — not user-facing |
| `/api/health` | Deprecated infrastructure probe |
| `/api/staging/seed` | Dev/staging-only endpoint |
| Client-side errors (4xx) | Expected application behavior |

### Time Window

**30-day rolling window**, evaluated continuously.

### Telemetry Source

- **Primary**: `api_request_count` counter with `http_status_code` label
- **Exporter**: OTel Collector → Prometheus remote-write
- **Dashboard**: `inflect-api-overview` ("API 5xx %"), in the observability stack, which is not recorded as running in production

### Alert Thresholds

| Severity | Condition | Window | Action |
|---|---|---|---|
| **Warning** | Availability < 99.9% (error rate > 0.1%) | 15 min | Investigate — check error logs |
| **Critical** | Availability < 99.5% (error rate > 0.5%) | 5 min | Page on-call — active incident |

### Error Budget

At 99.9% over 30 days:
- **Allowed downtime**: ~43 minutes/month
- **Allowed error count**: 1 in 1,000 requests

---

## SLO 2: API Latency — Reads (P95)

### Objective

**95th percentile of GET requests < 500ms** (rolling 30-day window).

### Why split read vs write

Reads and writes have fundamentally different cost profiles:
- Reads hit caches, denormalised columns, and read replicas. P95 < 500ms is achievable for the vast majority of read endpoints.
- Writes go through transaction commits, fan out to denormalised columns, sometimes trigger audit log writes + outbound webhook batches. A 500ms write target would be perpetually breached without delivering proportional user-experienced improvement.

OI-3 spec defines the two targets separately for exactly this reason. The previous single P95 SLO is split into SLOs 2a (reads) and 2b (writes); both are evaluated against `api_request_duration` filtered by HTTP method.

### Measurement Formula

```promql
p95_read_latency = histogram_quantile(
  0.95,
  sum by (le) (rate(api_request_duration_bucket{http_method=~"GET|HEAD"}[5m]))
)
```

### Scope

GET + HEAD requests through `withApiErrorHandling`. Per-route exclusions identical to the write SLO below.

### Exclusions

| Excluded | Reason |
|---|---|
| `/api/livez`, `/api/readyz`, `/api/health` | Infrastructure probes — trivially fast (would dominate the histogram and skew P95 down) |
| Report generation endpoints (`/api/t/*/reports/export`) | Expected to be slow (PDF generation on demand) |
| File upload endpoints (`/api/t/*/files`) | POST-only, but if a HEAD lands here it's bound by upload size |

### Telemetry Source

- **Primary**: `api_request_duration` histogram, filtered by `http_method=~"GET|HEAD"`
- **Dashboard**: `inflect-api-overview` ("Latency percentiles (p95 / p99 / mean)")
- **Alert**: none in production. `ApiLatencySloBreach` in `infra/observability/grafana/provisioning/alerting/alert-rules.yml` fires when p95 over all requests is above 750ms for 15 minutes: looser than this SLO, and not split by method. The stack that would evaluate it is not recorded as running; see [`observability/03-prometheus-grafana.md`](observability/03-prometheus-grafana.md).

---

## SLO 2b: API Latency — Writes (P95)

### Objective

**95th percentile of state-mutating requests < 1000ms** (rolling 30-day window).

### Measurement Formula

```promql
p95_write_latency = histogram_quantile(
  0.95,
  sum by (le) (rate(api_request_duration_bucket{http_method=~"POST|PUT|PATCH|DELETE"}[5m]))
)
```

### Scope

All POST/PUT/PATCH/DELETE through `withApiErrorHandling`.

### Exclusions

Same as SLO 2 (reads), plus:

| Excluded | Reason |
|---|---|
| `/api/auth/*` | NextAuth flows — bound by external IdP redirect, not server latency |
| `/api/stripe/webhook` | Inbound webhook receiver — bound by sender retry, not server latency |

### Telemetry Source

- **Primary**: `api_request_duration` histogram, filtered by `http_method=~"POST|PUT|PATCH|DELETE"`
- **Dashboard**: `inflect-api-overview` ("Latency percentiles (p95 / p99 / mean)"), which does not split by method
- **Alert**: none in production. The same `ApiLatencySloBreach` rule as SLO 2, which does not split by method.

---

## SLO 3: API Error Rate

### Objective

**< 1% of API requests result in a 5xx error** (rolling 30-day window).

### Measurement Formula

```
error_rate = (
  sum(rate(api_request_count{http_status_code=~"5.."}[5m])) /
  sum(rate(api_request_count[5m]))
) * 100
```

### Scope

Same as SLO 1.

### Exclusions

Same as SLO 1.

### Time Window

**30-day rolling window**, evaluated over 5-minute rate windows.

### Telemetry Source

- **Primary**: `api_request_count` counter, partitioned by `http_status_code`
- **Secondary**: `api_request_errors` counter for error-code breakdown
- **Dashboard**: `inflect-api-overview` ("API 5xx %", "5xx ratio by service")

### Alert Thresholds

| Severity | Condition | Window | Action |
|---|---|---|---|
| **Warning** | Error rate > 1% | 10 min sustained | Investigate error logs |
| **Critical** | Error rate > 5% | 5 min sustained | Page on-call — significant breakage |

---

## SLO 4: Health Check Availability

### Objective

**Readiness probe (`/api/readyz`) returns 200 at least 99.95% of the time** (rolling 7-day window).

### Measurement Formula

```
readyz_availability = (
  sum(probe_success{instance="inflect-compliance", job="readyz"}) /
  count(probe_success{instance="inflect-compliance", job="readyz"})
)
```

If using synthetic monitoring (e.g., Grafana Synthetic Monitoring, Blackbox Exporter):

```
readyz_availability = avg_over_time(probe_success{job="readyz"}[7d])
```

### Scope

- `GET /api/readyz` — checks PostgreSQL and Redis (when configured)
- `GET /api/livez` — checks process responsiveness

### Exclusions

None — if the probe fails, the service is unhealthy.

### Time Window

**7-day rolling window** — tighter window because probe failures indicate infrastructure problems, not traffic-dependent issues.

### Telemetry Source

- **Primary**: External synthetic monitoring (Blackbox Exporter or platform probe)
- **Secondary**: Container orchestrator health check results (K8s, Docker, Fly.io)
- **Dashboard**: none. The GCP uptime check on `/api/readyz` keeps its own history in Cloud Monitoring; see `infra/alerts/external-uptime.yml`

### Alert Thresholds

| Severity | Condition | Window | Action |
|---|---|---|---|
| **Warning** | 2 consecutive readyz failures | 30s interval | Check DB/Redis connectivity |
| **Critical** | 3+ consecutive readyz failures | 45s | Page on-call — service degraded |
| **Critical** | Any livez failure | Immediate | Container should be restarted |

---

## SLO 5: Repository latency (Epic OI-3)

### Objective

**Repository-method P95 < 100ms** for all OI-3-instrumented methods (rolling 7-day window).

### Why

Repository methods are the dominant cost in API latency. A repo P95 over 100ms typically explains a corresponding API P95 spike. Tracking the repo SLO independently lets us catch DB-side regressions (slow query, missing index, lock contention) before they break the API SLO.

### Measurement Formula

```promql
repo_p95 = histogram_quantile(
  0.95,
  sum by (le, repo_method) (rate(repo_method_duration_bucket[5m]))
)
```

### Scope

All methods wrapped with `traceRepository(...)` from `src/lib/observability/repository-tracing.ts`. Today: 12 methods across `RiskRepository`, `ControlRepository`, `EvidenceRepository`. Future PRs extend coverage.

### Telemetry Source

- **Metric**: `repo_method_duration` histogram (Epic OI-3 part 2)
- **Dashboard**: none. The `inflect-database` dashboard that charted these was in `infra/dashboards/`, which no Grafana loaded and which was deleted on 2026-10-26
- **Alert**: none

---

## SLO 6: RPO — Recovery Point Objective

### Objective

**Maximum 24 hours of data loss** in a worst-case recovery scenario.

### Why 24 hours

This is what today's architecture delivers, not what a compliance SaaS should
aim for. Production is one GCP VM whose database is dumped to a bucket once a
night at 02:15 UTC; the recovery point is the most recent dump. **The objective
covers the database.** `DATA_ENCRYPTION_KEY` has had a copy off the VM since
2026-12-29, as new as the last time somebody saved it
([`docs/disaster-recovery.md`](disaster-recovery.md#the-copy-of-the-encryption-key)).
Uploaded evidence files are copied by the continuous backup alone.

Tightening it does **not** require cross-region replication. A continuous backup
of the database and the evidence files has been **on** since 2026-12-28: the
database is about 2 minutes behind and the files 5. See
[`docs/disaster-recovery.md`](disaster-recovery.md#continuous-backup).
Its restore drill passed the same day. This objective stays at 24 hours all the
same: tightening it is the owner's decision, and it has not been made.

Earlier revisions of this document claimed **1 hour**, on the strength of "RDS
continuous transaction log shipping". There is no RDS. See
[#2226](https://github.com/RodnaPamet/inflect-compliance/issues/2226). Later
ones described a daily snapshot of the whole disk; the backup tooling's record
in `RodnaPamet/agri-saas` says that schedule was deleted on 2026-10-12 and
replaced by the dump on 2026-10-25
([`docs/disaster-recovery.md`](disaster-recovery.md)).

### How it's met

| Layer | Mechanism | Recoverable to |
|---|---|---|
| Postgres (`postgres-pgvector:16-alpine` container) | Nightly `pg_dump -Fc` plus the roles, to `gs://inflect-db-backups-hazel` (`eu` multi-region, 30-day retention). No replica. Continuous backup of the change log beside it, on since 2026-12-28, its restore drilled that day. | The 02:15 UTC dump, ≤ 24h old |
| Encrypted column data | In the same dump, as ciphertext. Readable only with `DATA_ENCRYPTION_KEY`, which the dump does not hold. | Same, if the key survives |
| Evidence / uploaded files | Continuous backup, every 5 minutes, on since 2026-12-28 and its restore drilled that day; the dump holds none. `STORAGE_PROVIDER=local`; the files live on a Docker volume on the VM's disk. Once moved to the files bucket they are in the `eu` multi-region with 30 days of soft delete ([`docs/disaster-recovery.md`](disaster-recovery.md)). | About 5 minutes, once a restore has been shown to work |
| Secrets | **None.** `/opt/inflect/.env.prod` on the same disk. There is no managed secret store. | Not recoverable if the disk is lost |

### Verification

The `Restore drill` workflow (`.github/workflows/restore-drill.yml`) restores
the newest dump into a throwaway container on the VM and checks the copy:
schema, grants, row security, tenant isolation, the audit log, and that
production's key opens the restored data keys. It runs on the 1st of each month
and by hand, and each run waits for the owner's approval.
[`docs/disaster-recovery.md`](disaster-recovery.md#restore-evidence) says what
has been observed.

`.github/workflows/restore-drill-freshness.yml` asks weekly whether it still
passes, and fails if no `Restore drill (drill)` job has succeeded within
`MAX_AGE_DAYS` (45). An approval nobody gives is otherwise silent.

### Risk

All production data — database, evidence uploads and secrets — is on a single
50 GB persistent disk in `europe-west1-b`, and only the database is copied off
it. Recovery is manual and has never been performed under incident conditions.

## SLO 7: RTO — Recovery Time Objective

### Objective

**Service restored within 4 hours** of a critical incident.

### Why 4 hours

It aligns with the 4-hour MTTR most enterprise SaaS contracts allow for
critical incidents, and it is a realistic floor for this topology: detect,
triage, restore the newest database dump, bring the Compose stack up, smoke
test.

### Recovery scenarios mapped to RTO

Production is a single VM running Docker Compose, deployed by Watchtower pulling
`ghcr.io/rodnapamet/inflect-compliance:latest`. There is no Kubernetes, no
multi-AZ failover and no load balancer in front of it, so the scenarios below
are the real ones.

| Scenario | Mechanism | Estimated RTO |
|---|---|---|
| Container crash | Compose `restart` policy | seconds |
| Bad image | Pin the previous GHCR tag and `docker compose up -d` | 5–15 minutes |
| App bug requiring a patched build | Merge, wait for `ghcr-publish`, let Watchtower pull (60 s poll) | 20–40 minutes |
| Database corruption | Restore the newest dump beside the damaged database, swap the names, verify | 60–120 minutes, **untested under incident conditions** |
| VM loss, disk intact | Create a new VM on the old disk, start the stack | 2–4 hours |
| VM and disk loss | Build a new VM, recreate `/opt/inflect/`, put the encryption key back from Secret Manager, restore the newest dump, start the stack. From the dump alone, evidence files are lost; the continuous backup holds them. | 2–4 hours for the database |
| Zone loss (`europe-west1-b`) | As VM and disk loss, in another zone, or wait for the zone. The dumps are `eu` multi-region, so they remain readable. | 2–4 hours for the database |
| Loss of `DATA_ENCRYPTION_KEY` | Put it back from its copy in Google Secret Manager (`docs/disaster-recovery.md`, "The copy of the encryption key"). **Unrecoverable if both copies are lost**, or if the key was rotated and the copy was not saved again. | minutes with the copy, never timed |

### Verification

- **Detection** is by the GCP Cloud Monitoring policies in `infra/alerts/`:
  the uptime check on `/api/readyz`, and the container-health and disk
  policies. They email; there is no PagerDuty integration — earlier revisions
  claimed one.
- **The database restore** is what the drill described under SLO 6 exercises.
  It does not replace the live database, build a VM, recreate `/opt/inflect/`
  or bring the stack up.
- **The runbooks** are [`docs/incident-response.md`](incident-response.md) and
  [`docs/disaster-recovery.md`](disaster-recovery.md).

### Risk

The RTO assumes an operator is available. There is no on-call rotation tooling
and no paging path, so out-of-hours detection depends on somebody looking. The
end-to-end VM-rebuild path has never been walked.

## SLO 8: Project module latency (P95)

### Objective

What a person at work in the project module (Islestone) waits for, in a workspace
of 10,000 work items and in one of 100,000. SLO 2 and 2b hold for the module's
routes as for every other; these are tighter, because a list or a board is opened
all day.

| What a person waits for | 10,000 items | 100,000 items | Name in the budget file |
|---|---|---|---|
| A project's list of work items | < 200ms | < 250ms | `list-project` |
| The workspace's list, two filters, by due date | < 300ms | < 450ms | `list-workspace-due` |
| A list sorted by a custom field | < 350ms | < 600ms | `list-custom-field-sort` |
| A list with words to search for | < 270ms | < 320ms | `list-q` |
| A board: one column, and the whole of it with its page | < 200ms, < 500ms | < 250ms, < 700ms | `board-column`, `board-load` |
| Search, over work items and over file names | < 250ms | < 330ms | `search`, `search-files` |
| A new item, a changed one, a moved one, one put in another place | < 400ms | < 400ms | `create`, `edit`, `move`, `reorder` |
| A change, until another open tab hears of it | < 500ms | < 500ms | `notice-delivery` |

The figures are Islestone's hardening gate H2, and `scripts/pm-perf/budgets.json`
holds them with those of the module's other pages. Change them there first.

### What measures it

| Where | What | On a miss |
|---|---|---|
| `PM perf`, every night, job `PM latency` | The built app on the 10,000-item seed, one person at a time, 100 or 200 samples of each | Fails, past a quarter over the target and one re-run |
| The same job, after that | Ten people at once: `tests/load/pm-list.js`, `pm-board.js`, `pm-search.js`, `pm-writes.js` | A warning on a time; fails when under 95% of the answers hold what was asked for |
| `PM launch load`, every Sunday | A launch day in small: two hundred people at once in fifty workspaces of 1,000 items (`scripts/pm-perf/launch.mjs`). 95 of 100 pages within 2 seconds, lists and changes within 1 second, sign-ins within 3 | Fails, and when more than one answer in two hundred is not what was asked for |
| `PM perf`, every night, job `PM plan checks` | How many pages of the database each query reads, which does not depend on the machine | Fails |
| Production | `api_request_duration` with `http_route=~"/api/t/:tenantSlug/pm/.*"` | Nothing: the metrics stack is not recorded as running |

The 100,000-item figures are measured only when somebody dispatches `PM perf` with
that shape.

### Not covered

- **How soon a change is heard of in production.** `pm.live.notices` counts the
  notices sent, dropped and failed there, not their delay.
- **Email in, calendars, imports and agents' runs.** They are jobs, and wait for
  other companies' servers.
- **Alerts.** None is the module's own. What reaches a person today is the outside
  probe and the container alerts (`infra/alerts/`), for the whole app.

---

## SLO Summary Table

| SLO | Target | Window | Primary Metric / Mechanism |
|---|---|---|---|
| API Availability | ≥ 99.9% | 30 days | `api_request_count` |
| API Latency — Reads (P95) | < 500ms | 30 days | `api_request_duration` (GET/HEAD) |
| API Latency — Writes (P95) | < 1000ms | 30 days | `api_request_duration` (POST/PUT/PATCH/DELETE) |
| API Error Rate | < 1% | 30 days | `api_request_count` |
| Health Check Availability | ≥ 99.95% | 7 days | Synthetic probe of `/api/livez` |
| Repository Latency (P95) | < 100ms | 7 days | `repo_method_duration` (OI-3 part 2) |
| RPO (Recovery Point) | ≤ 24 hours | continuous | Nightly database dump off the VM; `Restore drill` workflow. Evidence files and secrets are not covered |
| RTO (Recovery Time) | ≤ 4 hours | per incident | Re-pin GHCR tag / restore the newest dump / runbook |
| Project module latency (P95) | 200ms to 500ms by what is waited for, at 10,000 items | nightly run | `scripts/pm-perf/budgets.json`, `PM perf` workflow |

---

## Load-Test Validation of SLOs

The four SLOs above are **production targets** measured against live OTel
telemetry. The k6 scenarios in `tests/load/` are **synthetic validators**
that exercise the same code paths under controlled load to surface
regressions *before* they reach production. Together they form the
performance-governance loop:

```
production OTel  ──→  SLOs (this doc)  ──→  k6 thresholds  ──→  CI smoke
       ↑                                                              ↓
       └──────────── monthly full-baseline runs ←────────────────────┘
```

### Critical user journeys → k6 scenarios → SLOs

| Critical journey                   | k6 scenario             | Validates SLO        |
|------------------------------------|-------------------------|----------------------|
| Cold credentials login             | `tests/load/auth.js`    | SLO 1, 2, 3          |
| Authenticated controls/risks/evidence list reads | `tests/load/lists.js`   | SLO 1, 2, 3          |
| Control creation + evidence upload | `tests/load/mutations.js` | SLO 1, 2, 3        |
| Project module: lists, board, search, item writes | `tests/load/pm-list.js`, `pm-board.js`, `pm-search.js`, `pm-writes.js` | SLO 8 |

`/api/livez` and `/api/readyz` (SLO 4) are not k6-tested — they're the
job of synthetic probes (Blackbox Exporter or platform health checks).

### Per-scenario metric → SLO mapping

| k6 scenario      | k6 metric (tagged)                                    | Maps to        | What it tells you                        |
|------------------|-------------------------------------------------------|----------------|------------------------------------------|
| auth.js          | `http_req_duration{step:csrf}`                        | SLO 2          | CSRF endpoint p95.                       |
| auth.js          | `http_req_duration{step:login}`                       | SLO 2 (write)  | bcrypt-bound login latency.              |
| auth.js          | `http_req_duration{step:session}`                     | SLO 2          | Session-verify latency.                  |
| auth.js          | `auth_full_login_ms` (custom Trend)                   | SLO 2 (E2E)    | End-to-end login transaction.            |
| auth.js          | `http_req_failed{step:*}`                             | SLO 1, 3       | Per-step error rate.                     |
| lists.js         | `http_req_duration{endpoint:controls\|risks\|evidence}` | SLO 2 (read) | Per-endpoint read p95.                   |
| lists.js         | `http_req_failed{type:list}`                          | SLO 1, 3       | Aggregate read error rate.               |
| lists.js         | `list_success_rate` (custom Rate)                     | SLO 1          | Aggregate availability across reads.     |
| mutations.js     | `http_req_duration{op:create_control}`                | SLO 2 (write)  | Control INSERT + audit p95.              |
| mutations.js     | `http_req_duration{op:upload_evidence}`               | SLO 2 (write)  | File-write + 2 INSERTs + audit p95.      |
| mutations.js     | `http_req_failed{op:*}`                               | SLO 1, 3       | Per-op error rate.                       |
| mutations.js     | `mutation_loop_ms` (custom Trend)                     | SLO 2 (E2E)    | Full create + upload transaction.        |

The project module's scripts tag each request `endpoint:<name>` with the name in
the table of SLO 8, and `pm_board_load` (custom Trend) is the whole board. Their
limits are that table's figures and a quarter.

### Why k6 thresholds are not identical to production SLOs

The production p95 SLO is **< 500ms across ALL API requests**. The k6
thresholds are intentionally **looser**:

| Reason                                                                                    | Effect                                            |
|-------------------------------------------------------------------------------------------|---------------------------------------------------|
| k6 runs against a single CI runner (4 vCPU, 16 GB RAM); production runs multi-replica.    | ~2× absolute latency floor.                       |
| k6 hits a freshly seeded DB with cold caches; production has warm caches + connection pools. | First-iteration latency dominated by cold paths. |
| Mutations write to RLS + audit log + encryption — all serialized at the row level.        | Mutation budget naturally wider than read budget. |
| The smoke profile (10 VUs × 30s) yields ~200 samples per op; production p95 is computed over millions. | A single retry can move a k6 rate noticeably.    |

The k6 budgets are calibrated as **regression detectors**, not as the
SLO itself: a breach implies a 2–3× regression that will *also* breach
the production SLO once the change ships and the cache warms up. They
are deliberately not a substitute for the production SLO measurement.

### CI smoke vs full-baseline thresholds

There are two performance gates with different jobs:

#### CI smoke — runs on every push to main

`Load Smoke (k6)` job in `.github/workflows/ci.yml`. **10 VUs × 30s**.
Runs `tests/load/mutations.js` only — that's where regressions are most
likely (RLS + audit + encryption + storage all interact on the write
path). Auth and read-path baselines stay in the on-demand workflow.

| Metric                                       | CI smoke gate    | Behavior on breach  |
|----------------------------------------------|------------------|---------------------|
| `http_req_failed{op:create_control}`         | rate < 20%       | **main's CI fails** |
| `http_req_failed{op:upload_evidence}`        | rate < 20%       | **main's CI fails** |
| `http_req_duration{op:create_control}`       | p95 < 5000ms     | **main's CI fails** |
| `http_req_duration{op:create_control}`       | p99 < 8000ms     | **main's CI fails** |
| `http_req_duration{op:upload_evidence}`      | p95 < 5000ms     | **main's CI fails** |
| `http_req_duration{op:upload_evidence}`      | p99 < 8000ms     | **main's CI fails** |
| `mutation_loop_ms`                           | p95 < 8000ms     | **main's CI fails** |
| `checks{probe:create_control}`               | rate > 80%       | **main's CI fails** |
| `checks{probe:upload_evidence}`              | rate > 80%       | **main's CI fails** |
| any thresholded metric with no samples       | —                | **main's CI fails** |

The values are `tests/load/mutations.js`'s own thresholds, which that file
explains. The last row is `scripts/k6-summary-gate.mjs`: k6 passes a threshold
that no sample matched. The job runs on pushes to `main`, the weekly schedule
and manual runs, not on pull requests (`ci.yml`'s `load-smoke` condition). It
adds about 5 minutes and ~200 samples per op (enough for p95 to be meaningful
without flaking).

#### Full baselines — manual `workflow_dispatch` + nightly main smoke

`Load Test (k6)` workflow at `.github/workflows/load-test.yml`. Runs
all three scenarios. The script-level thresholds in each scenario apply;
they are tighter than the CI smoke because the sample size is larger.

| Scenario     | Profile          | Tightest threshold                              | Closest production SLO                |
|--------------|------------------|-------------------------------------------------|---------------------------------------|
| auth.js      | 50 / 100 / 200 VUs × 2m | `http_req_duration{step:login}` p95 < 1500ms | SLO 2 (write — bcrypt is the floor)   |
| auth.js      | "                | `auth_full_login_ms` p95 < 2000ms                | SLO 2 (E2E)                           |
| auth.js      | "                | `http_req_failed{step:*}` rate < 1%              | SLO 1 + 3                             |
| lists.js     | 50 / 100 / 200 VUs × 2m | `http_req_duration{endpoint:*}` p95 < 800ms   | SLO 2 (read — looser than 500ms ceiling because of cold-cache + tenant RLS overhead in test env) |
| lists.js     | "                | `http_req_failed{type:list}` rate < 1%          | SLO 1 + 3                             |
| mutations.js | 50 / 100 / 200 VUs × 2m | `http_req_duration{op:create_control}` p95 < 1500ms | SLO 2 (write)                  |
| mutations.js | "                | `http_req_duration{op:upload_evidence}` p95 < 2000ms | SLO 2 (write — multipart + storage) |
| mutations.js | "                | `http_req_failed{op:*}` rate < 2%                | SLO 1 + 3                             |

Run cadence:
- **PR**: CI smoke (mutations only, 10 VUs × 30s) — automatic.
- **Nightly main**: 25 VUs × 1m smoke across both auth + lists for trend tracking — automatic via cron in `load-test.yml`. Latency thresholds are reported, not enforced. The run fails when a scenario did not measure what it claims: under 95% of its checks or list requests succeeded, a thresholded metric has no samples, or k6 wrote no summary (`scripts/k6-summary-gate.mjs`). It blocks no deploy either way.
- **On-demand**: 50/100/200 VU baselines via manual `workflow_dispatch`. Run before a release, after a major hot-path change, or when investigating a production p95 drift.

### How to read a k6 result

A k6 run produces three things you care about:

1. **Pass/fail status** — exit code 0 if every threshold held; non-zero if any breached. CI keys off this. The console output ends with either nothing (pass) or `error msg="thresholds on metrics '...' have been crossed"`.

2. **Per-metric stats** — for each metric the run prints `avg / min / med / max / p(90) / p(95) / p(99)`. Read **p(95)** for SLO comparison; p(99) is your tail-latency regression detector. Don't trust avg — it's pulled around by outliers in either direction.

3. **req/s and VUs** — `http_reqs / iterations` rate at the end shows sustained throughput. Compare against the previous baseline run for the same VU count: a drop of >15% req/s under the same VU is a throughput regression even if latency thresholds pass.

| Number you see       | What it means                                                  | Compare to                              |
|----------------------|----------------------------------------------------------------|-----------------------------------------|
| `p(95)` per metric   | 95th-percentile latency under the test load                    | The threshold for that metric.          |
| `http_req_failed`    | Fraction of requests that returned ≥ 4xx OR network-failed     | The error-rate threshold (1% or 2%).    |
| `checks` rate        | Fraction of correctness assertions that passed                 | Should be ~100%; <98% means broken.     |
| `http_reqs/s`        | Sustained throughput over the steady-state window              | Previous baseline run at same VU count. |
| `iterations/s`       | VU-loop completion rate                                        | Same.                                   |

The `tests/load/results/*-summary.json` files written by `handleSummary`
carry the full structured output for diff-against-baseline tooling.

### Operating procedure

#### When CI smoke fails on a PR

The Load Smoke job exited non-zero. Open the artifact at
`load-smoke-results-<run_id>` and the GitHub Actions log:

1. Identify the breached threshold from the trailing `error msg=...` line.
2. Pull `mutations-summary.json` from the artifact; the metric structure
   gives you avg/p95/p99 directly.
3. Compare against the most recent successful main-branch run's artifact
   (retention is 14 days). Look for the same metric.
4. Decide:
   - **Real regression** — the PR introduced a slower path. Fix or revert. Latency-cliff regressions usually trace to: a new sync DB call inside a loop, a missing index, a serialised audit-log write, or unintended encryption of a hot field.
   - **Flake** — single attempt only, no other CI signal. Re-run the job. Two failures in a row = treat as real.
   - **Infra noise** — the runner was on a slow shared VM. Check the same job's runtime: if `Wait for /api/health` took >30s, the runner was congested. Re-run.

If you must merge a PR with the smoke job failing (e.g. the regression is upstream of your change), document the reason in the PR description and open an issue tagged `slo:investigate`.

#### When the full baseline misses an SLO

The 50/100/200 VU `workflow_dispatch` run breached a threshold tighter than the CI smoke:

1. Re-run the same scenario against staging or another runner to rule out CI variance.
2. Pull production OTel data (`api_request_duration` histogram for the same `http_route`) for the prior week. If production p95 is also drifting → real regression in the running deploy. If production is healthy → CI-environment-only issue.
3. Open an SLO-watch ticket. Decide: tighten the k6 threshold (and fix the cause), refactor the hot path, or escalate the SLO target if user-facing expectations have shifted.

#### Updating thresholds

**Loosening a k6 threshold is a regression signal.** Don't do it to make a red CI green. The flow:

1. If the threshold is unrealistic for the workload, change the *production SLO* in this doc first. The k6 threshold then follows.
2. If the threshold is realistic but the code regressed, fix the code.
3. If neither — investigate before relaxing. A loosened threshold without an SLO update silently hides regressions from future PRs.

The k6 thresholds are calibrated as a >2× margin against the production
SLO. Tightening them as the codebase improves (and the absolute latency
floor drops) is the long-term direction; loosening them is a last resort.

### Cross-references

- **k6 runbook**: [`tests/load/README.md`](../tests/load/README.md) — install, env, run commands, threshold tables.
- **Workflows**:
  - PR smoke: `Load Smoke (k6)` job in `.github/workflows/ci.yml`.
  - Manual + nightly: `.github/workflows/load-test.yml`.
- **Production telemetry**: see SLO 1–3 above for the OTel metric names and PromQL.

---

## Metric Dependencies

### Available Today (Phase 1)

| Metric | Status | Source |
|---|---|---|
| `api_request_count` | ✅ Emitted | `metrics.ts` via `withApiErrorHandling` |
| `api_request_duration` | ✅ Emitted | `metrics.ts` via `withApiErrorHandling` |
| `api_request_errors` | ✅ Emitted | `metrics.ts` via `withApiErrorHandling` |
| Structured JSON logs | ✅ Emitted | Pino logger → stdout |

### Required Infrastructure

| Component | Purpose | Status |
|---|---|---|
| OTel Collector | Receives OTLP metrics/traces from the app | ⏳ Deploy alongside app |
| Prometheus | Stores metrics from OTel Collector | ⏳ Deploy alongside app |
| Grafana | Dashboard visualization and alerting | ⏳ Deploy alongside app |
| Blackbox Exporter | Synthetic health probe monitoring | ⏳ Optional |

### Pipeline

```
App (metrics.ts)
  → OTLP HTTP (:4318)
    → OTel Collector
      → Prometheus remote-write
        → Grafana (dashboards + alerts)
```

---

## Revision History

| Date | Change |
|---|---|
| 2026-04-18 | Initial SLO definitions (Epic 19 Phase 2) |
| 2026-04-27 | Epic OI-3: split SLO 2 into reads (<500ms) and writes (<1000ms); add SLO 5 (repository P95 from `repo_method_*` metrics); add SLO 6 (RPO 1h, met by RDS PITR + monthly `restore-test.sh`); add SLO 7 (RTO 4h, met by `helm rollback` / `restore-db-instance` paths documented in `docs/incident-response.md`) |
| 2026-04-28 | Added Load-Test Validation section: k6 scenario → SLO mapping, CI smoke vs full-baseline thresholds, operating procedure (GAP-11 closure). |
| 2026-09-02 | Rewrote SLO 6 and SLO 7 against measured production (#2226). RPO corrected **1h → 24h**: the 1-hour figure rested on RDS PITR and there is no RDS — production is one GCP VM with a daily crash-consistent disk snapshot, `archive_mode=off`, `pg_stat_archiver.archived_count` 0. RTO scenarios rewritten from Kubernetes/RDS/Secrets-Manager to the actual Compose-on-a-VM topology, including that loss of `DATA_ENCRYPTION_KEY` is unrecoverable. Verification now names the drill that actually runs — `RodnaPamet/agri-saas`, leg `Restore Test (inflect-compliance)` — with the three observed restores, and records that no *scheduled* run of it has ever succeeded. |
| 2026-12-21 | SLO 6 and SLO 7 corrected again (#6096): the recovery source is the nightly database dump, not a daily disk snapshot, so evidence files and `DATA_ENCRYPTION_KEY` have no recovery point. Verification moved to this repository's own `Restore drill` workflow; the targets are unchanged. |
| 2026-12-28 | SLO 6 records that the continuous backup is on. The target is unchanged until its restore drill has passed. |
| 2026-12-29 | SLO 6 records that the restore drill of the continuous backup passed on 2026-12-28. The target is unchanged. |
| 2026-12-22 | SLO 6 records that a continuous backup of the database and the evidence files is built and off. The target is unchanged. |
| 2026-12-26 | Added SLO 8, the project module's latency (Islestone module H8): the budgets the nightly `PM perf` run enforces, four k6 scripts for ten people at once, and what is not measured. |
| 2026-12-29 | SLO 6 and SLO 7 record that `DATA_ENCRYPTION_KEY` has a copy in Google Secret Manager. The targets are unchanged. |
