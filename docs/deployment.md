# Deployment Guide

> **Policy twin:** this guide is the *operational how*; the *who-approves-what*
> contract — change classes, approval matrix, emergency bypass, rollback policy —
> lives in [`docs/change-management-policy.md`](change-management-policy.md).

## Quick Start (Local Production)

```bash
# 1. Copy env template
cp .env.production.example .env.production

# 2. Edit .env.production — set ALL secrets:
#    openssl rand -base64 32    (for AUTH_SECRET, JWT_SECRET)
#    Set OAuth credentials, POSTGRES_PASSWORD, NEXTAUTH_URL

# 3. Start
npm run prod:up
# or: docker compose -f docker-compose.prod.yml up -d --build

# 4. Verify
npm run smoke:staging   # works against localhost:3000
curl http://localhost:3000/api/health | jq .
```

## Architecture

```
┌───────────────────────────────────────────────┐
│ docker-compose.prod.yml                       │
│                                               │
│  ┌──────────┐ internal    ┌────────────────┐  │
│  │ db       │◄────────────│ app            │  │
│  │ pg:16    │  network    │ :3000          │  │
│  │ (no port │             │                │  │
│  │  exposed)│             │ entrypoint:    │  │
│  └────┬─────┘             │  1. migrate    │  │
│       │                   │  2. next start │  │
│  [pgdata]                 └──────┬─────────┘  │
│                           [uploads:/data]     │
└───────────────────────────────────────────────┘
```

## Required Environment Variables

| Variable | Required | Notes |
|----------|----------|-------|
| `POSTGRES_PASSWORD` | ✅ | Docker Compose DB password |
| `AUTH_SECRET` | ✅ | ≥16 chars, `openssl rand -base64 32`. **Production startup exits 1 while it still holds a value published in an `.env*.example` template** (`src/env.ts`, and `src/instrumentation.ts` in the web process). The same refusal covers `JWT_SECRET` and the password inside `REDIS_URL`, `DATABASE_URL`, `DIRECT_DATABASE_URL` and `DATABASE_READ_URL`. The message names the variable and never prints the value. Replacing it has a cost: see [key rotation caveats](encryption-data-protection.md#key-rotation-caveats). |
| `JWT_SECRET` | ✅ | ≥16 chars, `openssl rand -base64 32` |
| `NEXTAUTH_URL` | ✅ | Canonical URL (e.g. `https://app.example.com`) |
| `AUTH_URL` | ✅ | Same as NEXTAUTH_URL |
| `GOOGLE_CLIENT_ID` | ✅ | OAuth provider |
| `GOOGLE_CLIENT_SECRET` | ✅ | OAuth provider |
| `MICROSOFT_CLIENT_ID` | ✅ | OAuth provider |
| `MICROSOFT_CLIENT_SECRET` | ✅ | OAuth provider |
| `UPLOAD_DIR` | ✅ | Set to `/data/uploads` (Docker) |
| `DATA_ENCRYPTION_KEY` | ✅ **REQUIRED** in production | ≥32 chars, `openssl rand -base64 48`. **Production startup exits 1 if missing, too short, equal to the documented dev fallback, or still the placeholder from an environment template (`CHANGE_ME…`).** Both the Next.js app server and the BullMQ worker enforce this. See [encryption docs](encryption-data-protection.md). |
| `REDIS_URL` | ✅ **REQUIRED** in production (GAP-13) | Connection string. **Must be AUTHENTICATED in production** — carry a non-empty password (`redis://:PASSWORD@HOST:6379`, `redis://user:pw@host`, or `rediss://:token@host` for TLS). A bare `redis://host:6379` is rejected. **Production startup exits 1 if unset OR unauthenticated under `NODE_ENV=production`** (`src/env.ts` schema check + `src/instrumentation.ts` defense-in-depth). The `/api/readyz` and legacy `/api/health` probes also PING Redis on every check; a missing or broken Redis returns 503 → orchestrator stops routing traffic. Hosts: rate limits (login brute-force, invite redemption, email dispatch), BullMQ job queue, session/cache coordination. |
| `REDIS_PASSWORD` | ✅ **REQUIRED** for production-like Compose | The password the bundled Redis container enforces via `--requirepass`. `docker-compose.prod.yml`, `docker-compose.staging.yml`, and `deploy/docker-compose.prod.yml` all use `${REDIS_PASSWORD:?…}` — `docker compose up` **aborts** before the container is created if it is unset. `docker-compose.prod.yml` and `docker-compose.staging.yml` also build `REDIS_URL` from it automatically (`redis://:${REDIS_PASSWORD}@redis:6379`); `deploy/docker-compose.prod.yml` does **not** — that stack's `REDIS_URL` comes from the host's `.env.prod` with the credential already embedded, so the two must be kept consistent (see "The production VM's Compose file is repo-canonical"). Generate with `openssl rand -base64 32`. Not needed when connecting to an external managed Redis (set `REDIS_URL` directly instead). |
| `CORS_ALLOWED_ORIGINS` | Optional | Comma-separated origins |
| `EGRESS_PRIVATE_CIDR_ALLOWLIST` | — | **Self-hosted only.** Comma-separated CIDRs this install may reach despite the SSRF guard refusing private space, e.g. `10.0.0.0/8,192.168.0.0/16`. Inert on hosted Inflect. Cloud metadata (`169.254/16`, `fe80::/10`) and loopback (`127/8`, `::1`) stay refused inside it, so `0.0.0.0/0` is a wide allowlist and still not a metadata primitive. Never tenant-configurable. |
| `NOTIFICATIONS_TZ` | Optional (default `Europe/Sofia`) | IANA timezone (DST-aware) for the daily task-due deadline notification cron. Sets **both** the 08:00 firing time **and** the "due today / tomorrow / in a week" calendar-day classification — one zone, so a task due near local midnight is bucketed by the local calendar day rather than the UTC one. Must be a valid IANA zone name (`src/env.ts` rejects an invalid zone at startup). |
| `ANTHROPIC_WORKSPACE_ID` | Optional | Only for an **organisation-level** `ANTHROPIC_API_KEY` — a key created inside a workspace needs nothing here. Anthropic refuses an organisation-level key's requests with HTTP 400 unless each names its workspace, so when this is set (a `wrkspc_…` identifier, not a secret) every request to the Anthropic API — the posture summary, AI risk suggestions and the Flue runtime's external provider — carries `anthropic-workspace-id: <id>`; unset, none does. It reaches the `app` and `worker` containers the way `ANTHROPIC_API_KEY` does: through the service's `env_file:` (`/opt/inflect/.env.prod` on the production VM). No Compose file lists either key under `environment:`, and none should — a service-level `environment:` entry overrides the env file, so an empty interpolation there would blank the value the container was given. |
| `AGENT_FLUE_MODEL` | Optional (default `claude-sonnet-5-5`) | The model the Flue agent runtime's external provider names, and the default model `npm run skills:evaluate` records skill evaluations against. Its own variable on purpose: the compliance-posture summary and the AI risk suggestions keep `ANTHROPIC_MODEL` (default `claude-haiku-4-5`), and setting one never moves the other. The credential and workspace are still the shared `ANTHROPIC_API_KEY` and `ANTHROPIC_WORKSPACE_ID`. A `LOCAL_ONLY` tenant's run never reads it; its model is `AI_LOCAL_MODEL`. An evaluation record counts for the model it names, so another value closes what a module opened with a record (its drafts, the tools behind its skills) until each has one of the new model; the product's own skills go on, and the start logs both by name ([agent-skill-standard.md](agent-skill-standard.md), "The mount gate"). It reaches the `app` and `worker` containers through the service's `env_file:`, like `ANTHROPIC_API_KEY`. |
| `AGENT_FLUE_WORKER_MODEL` | Optional (unset) | The WORKER role's model (D-L3-1): the model a Flue run's subagents run on, on the same external provider, key and workspace as `AGENT_FLUE_MODEL`. Registered beside it at boot, never instead of it. Unset, blank or equal to `AGENT_FLUE_MODEL`, subagents run on the run's own model, which is the behaviour before the variable existed; each run's opening audit entry records both models and whether the worker's was configured or a fallback. A `LOCAL_ONLY` tenant's run never reads it; both its roles use `AI_LOCAL_MODEL` or are refused. |
| `AUTOMATION_WEB_EVENTS_ENABLED` | Optional (unset = off) | Whether automation events emitted in the **web** process (a task, risk or control created through the UI or the API) reach the job queue and fire automation rules. Off by default; see "Automation rules from web events" below before turning it on. `1` or `true` turns it on; any other value is off. **On in production** since 2026-11-14 (owner decision): `deploy/docker-compose.prod.yml` sets it to `"1"` in the `app` service's `environment:`, which overrides any value in `.env.prod`. |
| `EVALS_CARD_HIDDEN_ORG_SLUGS` | Optional (unset) | The opt-out list for the **Evaluations** card on `/org/<slug>/settings`. Every organization's admins (owner or admin) see the card by default, a newly created organization included; comma-separated organization slugs listed here do not. Unset or empty hides it nowhere. The card shows the three LLM evaluation nightlies (`rag-eval.yml`, `garak.yml`, `agent-evals.yml`) and whether each is switched on; who may switch them is `EVALS_SWITCH_ORG_SLUGS`, not this list. Not a sub-processor. |
| `EVALS_SWITCH_ORG_SLUGS` | Optional (unset = nobody) | The **operator** organizations, comma-separated slugs, whose org owners may switch the LLM evaluation nightlies on and off on the Evaluations card (owner decision 2026-11-27). An allowlist: unset or empty names none, so nobody can switch and every nightly stays as it is (off unless switched on). Everybody else who sees the card reads the state. The same list decides whose workspaces are offered the **Evaluations** tab on `/agents/reports`, the Ragas figures of the committed records: they measure this deployment, so a workspace of any other organization, or of none, is not offered it. See [The evaluation nightlies' switches](#the-evaluation-nightlies-switches-evals_switch_read_token). Not a sub-processor. |
| `EVALS_SWITCH_READ_TOKEN` | Optional (unset = every nightly off) | The bearer token the three nightly workflows present to `GET /api/evals/nightly-switches`; the same value is the GitHub secret `EVALS_SWITCH_READ_TOKEN`. At least 32 characters (`openssl rand -base64 48`); unset or shorter, the endpoint answers 503 and every scheduled nightly stays off. A real secret: never echo it. Not a sub-processor. |

## Docker Compose (Self-hosted / VPS)

### Start

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

### Commands

| Action | Command |
|--------|---------|
| Start | `npm run prod:up` |
| Stop | `npm run prod:down` |
| Logs | `docker compose -f docker-compose.prod.yml logs -f app` |
| DB logs | `docker compose -f docker-compose.prod.yml logs -f db` |
| Rebuild | `docker compose -f docker-compose.prod.yml up -d --build --force-recreate` |
| Shell | `docker compose -f docker-compose.prod.yml exec app sh` |
| Reset data | `docker compose -f docker-compose.prod.yml down -v` |
| Smoke check | `npm run smoke:staging` |

### How it works

1. **DB starts** → Postgres 16 on internal network (no port exposed externally)
2. **App starts** → `entrypoint.sh` runs `prisma migrate deploy` then `next start`
3. **Volumes** → `inflect-prod-pgdata` (DB) + `inflect-prod-uploads` (files) persist across restarts
4. **Health** → Docker checks `/api/health` every 15s

### Redis authentication — per-environment policy

Redis carries sessions, rate-limit counters, and the BullMQ job
queue. An unauthenticated Redis that is ever network-reachable is
wide open. The policy is environment-specific:

| Environment | Redis auth | How |
|-------------|-----------|-----|
| Local dev (`docker-compose.yml`) | **Unauthenticated**, loopback-only | Redis intentionally runs without `--requirepass` for dev ergonomics, but its host port is bound to `127.0.0.1:6379` — not reachable from the dev machine's network. |
| Staging / Production Compose (`docker-compose.staging.yml`, `docker-compose.prod.yml`, `deploy/docker-compose.prod.yml`) | **Required password** | The bundled Redis container runs `redis-server --requirepass "${REDIS_PASSWORD:?…}"`. The `:?` fail-fast syntax aborts `docker compose up` before the container is created if `REDIS_PASSWORD` is unset. The two root compose files build the app's `REDIS_URL` from it (`redis://:${REDIS_PASSWORD}@redis:6379`); `deploy/docker-compose.prod.yml` has no inline `REDIS_URL` and takes it from the host `.env.prod` instead. |

`src/env.ts` enforces the contract from the application side: under
`NODE_ENV=production` it rejects a `REDIS_URL` that is missing **or**
unauthenticated (no password in the URL) — the process exits 1 at
startup. The structural ratchet at
`tests/guards/redis-production-auth.test.ts` locks the compose-file
shape so a future "simplify" PR cannot quietly drop `--requirepass`.

> **Rollout note.** This change is fail-fast by design. Operators
> **MUST set `REDIS_PASSWORD`** in their `.env.production` /
> `.env.staging` (or `deploy/.env.runtime`) **before** deploying this
> change — otherwise `docker compose up` aborts immediately with a
> clear message. Generate one with `openssl rand -base64 32`. Test
> Redis (`docker-compose.test.yml`) is exempt and stays
> unauthenticated.

### Redis — eviction policy (BullMQ durability)

BullMQ stores job state in Redis. If Redis is configured to **evict**
keys under memory pressure, queued jobs are silently dropped — lost
work, no error. The only BullMQ-safe `maxmemory-policy` is
`noeviction`: Redis then rejects new writes with an `OOM` error,
which surfaces loudly and is alertable, instead of discarding job
records.

| Environment | `maxmemory-policy` | How |
|-------------|--------------------|-----|
| Local dev (`docker-compose.yml`) | `noeviction` | `redis-server … --maxmemory-policy noeviction` |
| Staging / Production Compose | `noeviction` | same flag on each `redis` service `command:` |
| Test (`docker-compose.test.yml`) | `noeviction` (Redis default) | no `maxmemory` cap is set, so eviction never triggers |

With `noeviction` **and** a `maxmemory` cap, a Redis at its memory
ceiling rejects writes — workers fail to enqueue and the failure is
visible — rather than silently discarding job records.

Two layers keep this from regressing:

- `tests/guards/redis-eviction-policy.test.ts` — fails CI if any
  Compose `redis` service reverts to a key-evicting policy.
- `verifyRedisEvictionPolicy` (`src/lib/redis.ts`), called at startup
  from `src/instrumentation.ts` — a best-effort `CONFIG GET` check
  that logs loudly (error in production, warning in dev) if the
  connected Redis is evicting. Skipped quietly when `CONFIG` is
  unavailable, as managed Redis services commonly disable it.

### Background worker

The Next.js `app` container serves HTTP only. **Every background
job runs in a separate `worker` container** — the BullMQ worker
(`scripts/worker.ts`) plus the scheduler (`scripts/scheduler.ts`).
Without it, the 12 repeatable crons in `src/app-layer/jobs/schedules.ts`
never run (task-due reminders, evidence-expiry sweeps, retention,
the notification digest, …) and anything the app enqueues piles up
in Redis unprocessed.

How it is wired:

- The Docker image build (`Dockerfile`) runs `npm run build:worker`,
  which esbuild-bundles the two entrypoints into self-contained
  `dist/worker.mjs` + `dist/scheduler.mjs` (the production image is
  dev-dependency-pruned, so it cannot run the TypeScript sources
  via `tsx`).
- Each production-like Compose file (`docker-compose.prod.yml`,
  `docker-compose.staging.yml`, `deploy/docker-compose.prod.yml`)
  declares a `worker` service using the **same image** as `app`,
  with the ENTRYPOINT overridden to
  `node dist/scheduler.mjs && node dist/worker.mjs` — register the
  repeatable schedules (idempotent), then daemonise the worker.
- `tests/guards/worker-deployment.test.ts` fails CI if the `worker`
  service, the build step, or the build script is dropped.

> **Operator note — the `worker` service runs on the GCP VM.** Watchtower
> swaps the *image* only; it never applies Compose structure changes. Structure
> reaches the VM through `deploy/apply.sh` — see the next section.

### A queue of their own for CRM and ERP jobs

Every job uses one queue, `inflect-jobs`. Two settings, both off by default,
let the jobs named `crm-…` and `erp-…` use a second one, `inflect-module-jobs`,
so a long month end never holds a slot another product's job waits for. With
both unset, queues, job ids and order are exactly as before.

| Setting | Values | Read by |
| --- | --- | --- |
| `MODULE_JOB_QUEUE_ENABLED` | `1` or `true` sends new CRM and ERP jobs to the second queue; unset or anything else keeps the one queue | every process: `app`, `worker`, `a2a-grpc` |
| `WORKER_QUEUE` | `main`, `modules` or `all`. Unset: `all` while the second queue is on, else `main`. Any other word stops the worker at start | `worker` and its healthcheck |

- **Turn on:** first start a worker that serves the second queue
  (`WORKER_QUEUE=all`, or a second worker with `WORKER_QUEUE=modules` beside one
  with `main`), then set `MODULE_JOB_QUEUE_ENABLED=1` everywhere. A process that
  does not have it yet keeps using the first queue, which is still served.
- **Jobs already waiting** stay in the first queue and run there: every worker
  can run every job. A job id still held by the first queue is not added to the
  second, so nothing runs twice.
- **Turn off:** unset `MODULE_JOB_QUEUE_ENABLED` first and keep `WORKER_QUEUE=all`
  until `job_queue_depth_ratio{queue_name="inflect-module-jobs"}` has nothing
  waiting, delayed or active; then unset `WORKER_QUEUE`. A job left in a queue
  nobody serves does not run. The second queue's own `health-check` stays among
  its delayed jobs and can be left there. Do not turn the setting on and off in
  quick turns: only the first queue is asked for an id, not the second.
- **Schedules** stay on the first queue. A dispatcher runs there and hands each
  workspace's module job to the second one. A worker with `WORKER_QUEUE=modules`
  registers no schedule but the second queue's health check.
- **Capacity:** each queue served by a worker has its own 5 slots, and each queue
  its own limit of 50 jobs a minute, so `all` can use up to twice the database
  connections of one queue.
- **Health and metrics:** each queue has its own heartbeat, and the healthcheck
  fails when any queue its worker serves stops. Depth is reported per
  `queue_name`. On SIGTERM every queue the worker serves is closed before Redis.

### The A2A gRPC listener (`a2a-grpc`)

The A2A v1.0 gRPC binding (#6124) runs in **its own container**, `a2a-grpc`
in `deploy/docker-compose.prod.yml` (owner decision, 2026-12-06), the same
image as `app` with the ENTRYPOINT overridden to `node dist/a2a-grpc.mjs`. It
serves `lf.a2a.v1.A2AService` in plaintext HTTP/2 on port 50051 inside the
compose network only. Caddy terminates TLS at the public origin and routes
`/lf.a2a.v1.A2AService/*` to it over h2c (`deploy/caddy/Caddyfile`), so a
host consumer dials the same host as the web tier.

- `scripts/build-worker.mjs` bundles `dist/a2a-grpc.mjs` and its healthcheck
  `dist/a2a-grpc-healthcheck.mjs`; the Dockerfile copies the vendored proto
  (`vendor/a2a-proto`), which the listener reads at start.
- The healthcheck is one real call, `GetTask` naming no tenant, which the
  listener refuses INVALID_ARGUMENT before the inbound core is asked. A pass
  proves the socket, the HTTP/2 framing, the contract and the handler, and
  writes nothing.
- `A2A_GRPC_INTERFACE: "1"` on `app` puts the gRPC interface on the A2A card.
  It is set only beside the service: a card naming an interface nothing serves
  sends host consumers to a 502. Remove both together.
- Limits: 512m and half a core (the heap at 288), from a measurement off the VM
  on 2026-12-23: a peak of 396 to 466 MiB, page cache included, at the first
  database call. It was 384m, which that call could exceed. Re-measure from the
  capacity recorder after a week.
- Watchtower updates it with `app` and `worker`. Adding or removing it is a
  structure change: `CONFIRM=1 deploy/apply.sh` (or the `VM apply` workflow's
  `apply` action) for the Compose file, and `CADDY_ONLY=1` for the route.

### The collaboration server (`collab`)

Live editing of the PM module's pages (Islestone module A25) runs in **its own
container**, `collab` in `deploy/docker-compose.prod.yml`, the same image as
`app` with the ENTRYPOINT overridden to `node dist/collab.mjs`. Hocuspocus over
Yjs, documents in memory, so there is **one instance, never two**: a second
would split a page's editors.

- **Two ports, both on the compose network only.** 1234 takes WebSocket
  upgrades; Caddy terminates TLS and routes `/collab` to it at the public
  origin (`deploy/caddy/Caddyfile`). 1235 is private: the app's signed writes
  (`COLLAB_INTERNAL_URL` on `app` and `worker`) and the healthcheck. Caddy
  never routes it.
- **What it admits**: an upgrade whose `Origin` is the app's own (`APP_URL`,
  `AUTH_URL` or `NEXTAUTH_URL`), at most 30 a minute from one address; then a
  signed 60-second token for one page or one item's presence room, checked
  against the session, the workspace's modules, the membership and the page or
  item, again every 45 seconds. A presence room is never read from or written to
  the database. Its limits are in `src/lib/pm/collab/limits.ts`.
- **What it needs**: Postgres, Redis (the module's change notices,
  `pm:notices:*`) and the same encryption key as `app`, or it refuses to start.
- **Without it the app serves everything else.** Nothing depends on it at
  start or in a health check. A page opens read only, with its last stored
  content and a message, and turns editable by itself when the server answers.
  "Here now" shows nobody on an item or a page.
- **A restart loses nothing that was acknowledged.** On SIGTERM it stores every
  page with pending changes within 12 seconds; the container's
  `stop_grace_period` is 20. A crash loses at most the last 10 seconds of
  typing on the server, which each open editor still holds and sends again.
- Limits: 640m and half a core, the heap at 480. Measured on the bundle
  (2026-12-22): 205 MiB of live heap before a page is open, 0.5 MiB more for an
  ordinary open page, about 50 MiB for one at the 4 MB cap. Re-measure from the
  capacity recorder after a week of use.
- Metrics: `pm.collab.connections.open` by kind (a page, an item's presence
  room), `pm.collab.refusals` by reason,
  `pm.collab.store.duration` and `pm.collab.store.state_bytes` by outcome.
  A canvas adds `pm.canvas.records_refused` (records the schema does not take)
  and `pm.canvas.store_refused` by the cap it passed.
- Watchtower updates it with `app` and `worker`. **First deployment, in this
  order**: (1) release the image that carries `dist/collab.mjs` and let
  Watchtower pull it; (2) `CONFIRM=1 deploy/apply.sh` (or the `VM apply`
  workflow's `apply` action) for the Compose file; (3) check that `collab` is
  healthy; (4) `CADDY_ONLY=1 CONFIRM=1 deploy/apply.sh` for the route.
- **Rolling it back**: revert the Compose file and the Caddyfile in the
  repository and apply both the same way. Pages turn read only; their content
  stays in Postgres.
- **Rolling back a release that raised the format of a page or a canvas**
  (`PAGE_SCHEMA_REVISION`, `CANVAS_SCHEMA_REVISION`): the pages and canvases that
  the later release saved open read only in the older one, saying so, and open for
  editing again with the later release. Two releases need more than that:
  - **From a release with canvases to one without them.** The older release does
    not know a canvas: it opens one as an empty text page that can be written in,
    and what is written there replaces the canvas's stored words (its drawing
    stays). So close live editing first: take the `/collab` route out of
    `deploy/caddy/Caddyfile` in the repository and apply it (`CADDY_ONLY=1
    CONFIRM=1 deploy/apply.sh`, or the `VM apply` workflow's `caddy-apply`). Every
    page is read only while the older release runs. Put the route back once the
    later release runs again.
  - **From a release with pictures inside pages and canvases to one without them.**
    The older release lists those pictures among the page's files, where they can be
    removed, and a picture removed there is gone from the page as well. So tell the
    people who write pages not to remove files from a page until the later release
    runs again.

### Automation rules from web events (`AUTOMATION_WEB_EVENTS_ENABLED`)

An automation rule fires when an event it is triggered by is emitted and
dispatched to the queue. Events come from two processes. The **worker** emits
them from jobs and scheduled sweeps, and those have always fired. The **web**
process emits them from requests: a task, risk or control created through the
UI or the API. Until #5541, **no web event ever reached the queue.** Next.js
loaded the code that connects the automation bus to BullMQ and the route
handlers as separate module instances, so every route emitted into a bus that
discarded the event. No rule ever fired from a web event, in production
included.

#5541 fixed the bus and put the fix behind `AUTOMATION_WEB_EVENTS_ENABLED`, off
by default (owner decision, 2026-11-13). **It is on in production** (owner
decision, 2026-11-14), set in the repo-canonical compose file, as below.

- **Off** (unset, or any value but `1` / `true`): web events are not
  dispatched, as before. The app logs `automation-bus.web_events_held` once per
  process, at INFO, when it first holds one back.
- **On** (`1` or `true`): web events are dispatched. **Every ENABLED rule wakes
  for new web events at once**: its notifications, webhooks, task creations and
  agent invocations start acting. Nothing is replayed: an event emitted while
  the switch was off is gone, and only events emitted after the app restarts
  with the switch on are dispatched.
- **The worker never reads it.** Worker-emitted events fire whatever it says.

It was off because turning it on changes what every tenant's enabled rules do,
and nobody had seen those rules act on web events before. In production it is
set in `deploy/docker-compose.prod.yml`, on the `app` service's `environment:`
(`AUTOMATION_WEB_EVENTS_ENABLED: "1"`), not in `/opt/inflect/.env.prod`: it is
a non-secret switch, so it belongs in the repo-canonical file, and an
`environment:` entry overrides whatever `env_file:` carries, so a line in
`.env.prod` no longer decides it. It is set on `app` only; the worker never
reads it. It was turned on after these steps, which are also the steps for any
other deployment:

1. Run the `VM check` workflow with the `automation-rules` check. It counts the
   ENABLED rules, per trigger event and per action type, and the tenants that
   hold one. On 2026-11-14 (run 43596452819) it found 0 enabled rules across 0
   tenants, so turning the switch on woke nothing; rules tenants create from
   then on fire from web events.
2. Decide, from those counts, whether the rules that would wake should.
3. Set the switch in the `app` service's `environment:` in the compose file,
   through a pull request (for production, `deploy/docker-compose.prod.yml`).
4. Apply (`VM apply`, action `preflight`, then `apply`), which recreates the
   app with the new environment. Look for `automation-bus.dispatcher_installed`
   with `webEventsEnabled: true` in the app's log.

To turn it off again, remove the line from the compose file in a pull request,
merge, and apply (`preflight`, then `apply`); the next web event is held again. The switch takes effect at the
next event; executions that have already been queued run to completion.

### The evaluation nightlies' switches (`EVALS_SWITCH_READ_TOKEN`)

The three LLM evaluation nightlies (Ragas `rag-eval.yml`, garak `garak.yml`,
Inspect `agent-evals.yml`) run on GitHub's runners against a throwaway copy of
the app, never against production. Since 2026-11-27 (owner decision) each is
switched **in the product**: an org owner of an operator organization turns it
on or off on the Evaluations card of `/org/<slug>/settings`, the state is a row
of `EvalNightlySwitch` (absent is off), and every change is audited
`ORG_EVAL_NIGHTLY_SWITCHED`. Each scheduled run asks production
`GET /api/evals/nightly-switches` with `Authorization: Bearer <token>`, which
answers `{ "garak": bool, "ragas": bool, "inspect": bool }`, and runs only on
`true` for its own key. Any failure (unset URL or token, network error, a
status other than 200, an answer that is not a boolean) leaves the nightly off
with a warning. A manual dispatch runs once and asks nothing. Production holds
no GitHub credential. A push to `main` that leaves no committed Ragas record
about the retriever revision, the evaluation set or the seed corpus opens an
issue saying that a measurement is due (`rag-eval-on-revision.yml`); it starts
no run.

Setup, once, by the operator:

1. **`.env.prod` on the VM:** `EVALS_SWITCH_READ_TOKEN=<a fresh random value,
   at least 32 characters>` and `EVALS_SWITCH_ORG_SLUGS=<the operator
   organization's slug>`. The app reads `.env.prod` through `env_file:`, so no
   Compose change is needed; recreate the `app` container for it to read them.
2. **GitHub → Settings → Secrets and variables → Actions:** the repository
   **secret** `EVALS_SWITCH_READ_TOKEN`, the same value as in `.env.prod`, and
   the repository **variable** `EVALS_SWITCH_URL`, the full https URL of
   `/api/evals/nightly-switches` on the production host (a URL, not a secret).
   The workflow refuses a plain-http URL.
3. **Delete** the retired repository variables `GARAK_ENABLED`,
   `RAG_EVAL_ENABLED` and `AGENT_EVALS_ENABLED`; nothing reads them.

Until all of step 1 and step 2 are done every scheduled nightly is off and its
run says why in a warning; that is the fail-closed direction, not a fault.
Rotating the token is the same two edits, `.env.prod` first.

**To see which are on**, run the **Evaluation switches** workflow
(`evaluation-switches.yml`, Actions, "Run workflow"). It asks the same endpoint
once and prints on or off for each of the three, starts no evaluation and costs
nothing. It fails when it could not read them. Run it after moving a switch: a
scheduled run that is skipped ends green, so the runs list does not show it.

### The Managed Agents engine (`AGENT_MANAGED_AGENTS`), an operator override

Whether a workspace may run agents on the Managed Agents engine, in its own
connected Anthropic workspace, is **that workspace's owner's decision** (#5964,
owner decisions 2026-11-25): a toggle on Admin → AI features, off by default,
which takes effect at once with no restart. `AGENT_MANAGED_AGENTS` no longer
turns the engine on. It **overrides** the workspaces, read in the same three
states as `AGENT_PROFILES` and `AGENT_DRIVER_TOOL_RUNNER`:

- **Unset** (or blank): each workspace's owner decides. This is production.
- **`1` or `true`**: on for every workspace, whatever its owner chose.
- **Any other value**, `0` and a typo included: off for every workspace, a
  veto.

Off, for whatever reason, refuses new Managed Agents runs by name
(`MANAGED_AGENTS_OFF`), fails a queued run's next segment
(`managed_agents_off: …`), refuses a person's resume of a paused one, and hides
the Anthropic workspace card (saving or testing the connection is refused). It
keeps the connection, the engine choice and what Inflect created in the
customer's workspace, and the clean-ups (connection removal, tenant purge, DSAR
erasure, the session reconciliation) still reach it. The variable is read on
every request; setting it takes the usual restart of the process that reads
it. The `anthropic-workspace` integration provider is registered in every
process whatever the variable says.

### Agent code execution (`AGENT_CODE_EXECUTION`), an operator override

Whether a workspace's agents may run code (the `run_code` tool, on Inflect's
own OpenShell gateway, with no network) is **that workspace's owner's
decision** (Step 4 of `docs/agent-code-execution-design.md`): a toggle on
Admin → AI features, off by default, which takes effect at once with no
restart. `AGENT_CODE_EXECUTION` overrides the workspaces, in the same three
states as `AGENT_MANAGED_AGENTS`:

- **Unset** (or blank): each workspace's owner decides. This is production.
- **`1` or `true`**: on for every workspace, whatever its owner chose.
- **Any other value**, `0` and a typo included: off for every workspace, a
  veto.

Off, for whatever reason, refuses by name (`CODE_EXECUTION_OFF`) a new
`run_code` grant in the agent register, saving, approving or starting a
profile version that names the tool, and every call; a run already moving is
not offered the tool on its next segment. Grants and versions already made are
kept. On is never enough by itself: an agent also needs the grant and an
approved profile version naming the tool, and the source-code brake
`CODE_EXECUTION_ACTIVE` refuses every call until Step 6 turns it on.

### Agent runs at once (`AGENT_DEFAULT_CONCURRENT_RUNS`)

How many agent runs may be at work at once in a workspace whose administrator
set no number on the Agents page. Unset (or blank) it is 2; a whole number from
1 to 1000 changes it for every such workspace. A workspace's own number wins,
also a higher one, and 0 can only be set there. The default is about runs that ask
a model: those that ask none, like the packs of an access review, neither count nor
are refused. Runs that wait for a person do not count either. It is asked when a run
starts, so one that goes on after an approval is not held back by it. It bounds one
workspace. What bounds them all is
in the code: at most 3 of a worker's 5 places hold agent runs
(`src/app-layer/jobs/agent-run-places.ts`), so the other jobs always have two.

### The Islestone module's switches

A part of the PM module that people outside a workspace reach, or that needs
something set up first, is closed in production until the operator opens it with
one line in `/opt/inflect/.env.prod`. The services read that file through
`env_file:`, so no Compose change is needed: add the line and recreate them. To
close a part again, remove its line and recreate them. What was made while it was
open is kept. Each switch opens its part for every workspace that has the module;
what a workspace or a person must then turn on is the last step of each list.

### Public intake forms (`PM_INTAKE_PUBLIC_FORMS`)

Open, a form can be given to anyone who has its link, with no sign-in. Closed,
its page, its submit and the link that confirms an address are all "not found",
and no form can be made public.

1. Check that the deployment sends email (`SMTP_HOST`). A person who asks for
   updates about their request must confirm their address from an email first;
   without outgoing email the form still takes requests, and nobody is told.
2. Set `PM_INTAKE_PUBLIC_FORMS=1` and recreate `app` and `worker`.
3. In the workspace: Settings, Intake, a form's "Anyone with the link", then
   publish it. Send one request from a private window and look for it in Intake.

What bounds it is in the code and not in the environment: 200 requests a day for
a form and 2,000 for a workspace, a proof of work in the browser, and one email a
day to an address for each form. No other company is asked anything.

### Public links (`PM_PUBLIC_LINKS`)

Open, a project's dates and milestones, or one page, can be shown to anyone who has
its address, with no sign-in, until a day somebody chose. Closed, every address answers "not
found", no link can be made, and the pages do not speak of them.

1. **Every container first.** Wait until the release that brings this section, or a
   later one, runs as `app`: an earlier one does not end a link when its project is
   archived.
2. Set `PM_PUBLIC_LINKS=1` and recreate `app` and `worker`.
3. In the workspace: Settings, Public links, turned on by an Owner of the module. Then
   "Share with a link" on a project or a page, and open the address in a private window.

What a link shows is served by this deployment and by nobody else, its pictures
included. It is never cached, indexed or given a referrer, and one address of the
internet asks 120 times a minute at most. Every link made and ended is in the audit
trail by its id; the address is written nowhere.

Closed again, nothing opens from the moment `app` runs without it. The links are kept,
and open again if the switch is set before their last day; to end them for good, turn
public links off in the workspace first.

### Guests of projects (`PM_PROJECT_GUESTS`)

Open, a workspace whose Owner allows it can invite people of other companies to single
projects of the module. Closed, nobody is invited, no such invitation opens anything,
and a guest who is there sees no project.

1. **Every container first.** Wait until the release that brings this section, or a
   later one, runs as `app`, `worker`, `a2a-grpc` and `collab`: an earlier one does not
   know in every place that a guest is no colleague.
2. Outgoing email works. Without it the link of an invitation is shown to whoever
   invites, to be sent by hand.
3. Set `PM_PROJECT_GUESTS=1` and recreate `app` and `worker`.
4. In the workspace: Settings, Guests, turned on by an Owner of the module. Then "Invite
   a guest" on a project's page of its people, with an address of your own, and accept
   it in a private window.

A guest signs in like everybody and always owes a code from an authenticator. An
invitation can be used once, within seven days, by the invited address. No other company
is sent anything new: the emails go by the sender that all others go by.

Closed again, every guest sees nothing from the moment `app` runs without it, and nobody
is removed. Access can still be ended, on the project's page of its people or on the
Members page.

### Intake by email (`PM_INTAKE_EMAIL`)

Open, a project can have an address, and an email to it becomes a request.
Resend receives the mail, so this switch adds a sub-processor.

1. **The agreement.** Sign Resend's data processing agreement and update its row
   in [`docs/sub-processors.md`](./sub-processors.md), which says that it is not
   in use. Ask Resend how long it keeps received mail (30 days, as far as is
   known) and write the answer there.
2. **The domain.** In Resend, add the domain that receives: `in.islestone.cloud`,
   or another one that you then name in `PM_INTAKE_EMAIL_DOMAIN`. Use a subdomain
   that receives no other mail, so the main domain's mail is not touched.
3. **The MX record.** At the domain's DNS, publish the MX record that Resend shows
   for it, with the priority it gives, and wait until Resend says it is verified.
4. **The key.** Create an API key that may read received email (one that may only
   send is not enough) and set `PM_RESEND_API_KEY`.
5. **The webhook.** In Resend, add a webhook for the event `email.received` to
   `https://<the app's host>/api/pm-email/resend`, and set
   `PM_RESEND_WEBHOOK_SECRET` to its signing secret, which starts with `whsec_`.
6. **The sender check.** Send one email from an ordinary mailbox to any address at
   the domain and read the raw message in Resend. If its topmost
   `Authentication-Results` header was written by Resend's receiving server, set
   `PM_INTAKE_EMAIL_AUTHSERV_ID` to that header's first word. Left unset, no sender
   is ever taken as proven: requests arrive, but nobody gets a reply and none is
   put down to a member.
7. **Open it.** Set `PM_INTAKE_EMAIL=1` and recreate `app` and `worker`. A
   production process refuses to start with it when the key or the secret is
   missing, and says which.
8. In the workspace: Settings, Intake, "Take requests by email" for a project. Send
   an email to the address it shows and look for it in Intake.

Closed again, the webhook answers 200 and reads nothing, so an email that arrives
meanwhile is not taken in later. The projects keep their addresses.

### Comments by email (`PM_EMAIL_COMMENTS`)

Open, an email that tells a member about a comment carries the comment's text, and
a reply to that email is posted as the member's own comment. The replies come in
through Resend, by the same domain, key and webhook as intake by email. The two
switches do not depend on each other: either can be open alone.

1. **The receiving side.** Do steps 1 to 6 of
   [Intake by email](#intake-by-email-pm_intake_email) above, unless they are done;
   not its step 7. For the agreement, note that Resend then also receives what
   members write in their replies. Step 6 is not optional here: without
   `PM_INTAKE_EMAIL_AUTHSERV_ID` every reply is refused.
2. **The sending side.** The deployment must send email (`SMTP_HOST`).
3. Set `PM_EMAIL_COMMENTS=1` and recreate `app` and `worker`. A production process
   refuses to start with it when `PM_RESEND_API_KEY` or `PM_RESEND_WEBHOOK_SECRET`
   is missing, and says which.
4. In a workspace, as a member: Inbox, notification preferences, turn on email for
   "Comments on watched work items", which is off for everyone until they choose it.
   Have a colleague comment on an item you watch, reply to the email from the address
   you sign in with, and see your comment on the item.

What bounds it is in the code: 30 replies an hour from one address and 300 a day for
a workspace; a reply address stops working 90 days after the last email that
carried it. A reply's attachments are not kept.

Closed again, the emails say only that there is a comment and carry no reply address,
and a reply that arrives meanwhile is not posted later. The members' choices are kept.

### Calendar sync (`PM_CALENDAR_SYNC`)

Open, a member can have their own open items, and the milestones of their
projects, in the calendar "Inflect" in their Google or Outlook account, beside
their compliance deadlines. It is the same calendar connection, on the sign-in
apps this deployment already has; one of the two is enough. Where the calendar
push is set up already, steps 1 and 2 are done.

1. **Google**, in the Cloud project of `GOOGLE_CLIENT_ID`: enable the Google
   Calendar API, add the redirect URI
   `https://<the app's host>/api/integrations/calendar/callback` to the client, and add the
   scope `https://www.googleapis.com/auth/calendar.app.created` to the consent
   screen. Google may want to review the app before people outside your
   organization can use it.
2. **Microsoft**, in the app registration of `MICROSOFT_CLIENT_ID`: add the same
   address as a Web redirect URI, and the delegated permissions
   `Calendars.ReadWrite` and `offline_access`. An administrator of each workspace
   then authorizes their organization once, in Admin, Integrations.
3. Update the module's row in [`docs/sub-processors.md`](./sub-processors.md),
   which says that it is not in use.
4. Set `PM_CALENDAR_SYNC=1` and recreate `app` and `worker`. A production process
   refuses to start with it when neither sign-in app is complete.
5. In the workspace: Settings, Calendar sync, "Allow members to sync their
   calendars". Each member then connects their own calendar in their notification
   preferences.

**Before closing it**, turn it off in each workspace and wait for the events to go:
that is what takes them out of members' calendars. Once the switch is closed no job
runs, and the events stay where they are.

### Files (`PM_FILES`)

Open, files can be attached in the module. A file is stored only after its type is
read from its bytes and the malware scanner has passed it.

1. **The store and the scanner** are the ones evidence uses: `STORAGE_PROVIDER`
   (with `S3_BUCKET` when it is not `local`) and `CLAMAV_HOST` must be set.
2. **The staging directory**, where an upload waits for its check, is
   `PM_FILE_UPLOAD_STAGING_PATH`. The Compose file sets it, on the volume `app` and
   `worker` share, so apply that file first (`VM apply`, action `preflight`, then
   `apply`). On another deployment, give every service of this image that reads the
   environment file the same path.
3. **The room.** A file may be 100 MB and a workspace may hold 10 GB. Lower either
   with `PM_FILE_MAX_BYTES` and `PM_FILE_WORKSPACE_MAX_BYTES`, in bytes, if the
   disk is short; never set the first above 100 MB, the most the scanner reads.
   With `STORAGE_PROVIDER=local` files are on the uploads volume, and only
   continuous backup copies that volume off the disk
   ([`docs/disaster-recovery.md`](disaster-recovery.md)): check that it is on, or
   move files to the bucket, before people rely on them.
4. Set `PM_FILES=1` and recreate `app`, `worker`, `a2a-grpc` and `collab`. A
   production process refuses to start with it when one of the three is missing, and
   says which.
5. In the workspace: Settings, Files shows the limits and the room used. Attach a
   file to an item and see that it can be opened after its check.

Closed again, every file is "not found" and none is deleted.

### Imports (`PM_IMPORTS`)

Open, an administrator can bring work items in from a CSV file: match the columns,
try it without writing, run it, and undo it for 30 days.

1. `PM_FILE_UPLOAD_STAGING_PATH` must be set, as for the files above. The files'
   own switch may stay closed.
2. Set `PM_IMPORTS=1` and recreate `app` and `worker`.
3. In the workspace: Settings, Import. Try a small file first.

Closed again, an import that is running waits where it is until the switch is
opened.

### The PM module's texts in the knowledge store (`PM_KNOWLEDGE`)

Open, the knowledge store may hold the module's work items, pages and comments as
passages ([`docs/knowledge-store.md`](knowledge-store.md), "A module's sources").
The search page then shows what is related in meaning below what it found by words,
and a work item shows the same at the end of its Links tab. An intake request that somebody
opens to triage is searched for in the same way; its text is stored in no index. How
similar a text must be was read with the real model (`MIN_SIMILARITY` in
`src/lib/pm/search/related.ts`), so the switch may be opened from the release that brings
this sentence.

Opening it does not give the search to agents or to the assistant. Their tool,
`pm_find_related`, also needs a committed evaluation record
([`docs/ai-architecture/ragas.md`](ai-architecture/ragas.md), "The module's own set"),
and no setting stands in for one.

It also needs the store and the embedding service: `VECTOR_STORE_BACKEND=pgvector`
and the `AI_EMBED_LOCAL_*` values. Without them a run indexes nothing and says which
is missing, and a search answers with what its words find. The texts and what people
search for are embedded inside the deployment and sent to nobody. A search waits at most
1.5 seconds for its query's vector; `module_knowledge.search_unanswered` in the log of
`app` says why one was not answered, without the query.

To open it, set `PM_KNOWLEDGE=1` and recreate `app`, `worker`, `a2a-grpc` and `collab`,
since each of them writes the module's texts. The next night finds everything written
before (`pm-knowledge-upkeep`), and `pm-knowledge-index` then embeds it, the newest
first: 200 passages a quarter of an hour by day, and from 22:00 to 06:00
(`NOTIFICATIONS_TZ`) one run after another. The job's result says how a workspace
stands: `COVERED` (nothing is due), `MORE_DUE`, `IN_LINE` (another workspace's run has
the turn), or what is missing or failing, which is also an error in the job's log.

Closed again, nothing more of the module's is read for the index or embedded. What it
holds stays, is still moved and deleted with its records, and goes with the workspace.
A text the index knows is still marked when it changes, so an index that is opened again
brings itself up to date. An image from before this release does not mark: after running
one with the index open, set every row due again once the newer image is back:
`UPDATE pm."KnowledgeSource" SET "dueAt" = now(), "changes" = "changes" + 1`.

### Sending status reports (`PM_STATUS_REPORT_SENDING`)

Open, a project's status report that names a recipient list is sent to that list when a
person files it: a notification and an email with a link, never the report's text or its
PDF. And the draft of each period starts by itself, where the report asks for it, on the
morning after the period ended; the person named to write it is told. Nothing is ever
filed but by a person. One switch opens both.

1. **Every container first.** Wait until the release that brings this section, or a later
   one, runs as `app`, `worker`, `a2a-grpc` and `collab`. Open, it stores two
   notification types (`PM_STATUS_REPORT_DRAFTED`, `PM_STATUS_REPORT_FILED`) that an
   earlier release cannot read: a person who has one could not open their notifications
   in a container that still runs it.
2. Email must work, and `APP_URL` must be set: without it an email has no link.
3. Set `PM_STATUS_REPORT_SENDING=1` and recreate `app` and `worker`.
4. In a project: Status, Status reports, edit a report, choose who it is sent to and
   whether each period's draft starts by itself.

Closed again, nothing is drafted or sent, an email still in the queue does not leave, and
the pages say so. A report filed while it is closed is not sent later. One that was filed
while it was open and not sent yet goes out if the switch is opened again within a week.

**To go back to a release before this one** after it was open: close it, recreate `app`
and `worker`, and delete the rows of the two types before the older image starts:

```sql
DELETE FROM "Notification" WHERE "type" IN ('PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED');
DELETE FROM "NotificationOutbox" WHERE "type" IN ('PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED');
DELETE FROM pm."PmNotificationPreference" WHERE "type" IN ('PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED');
UPDATE "TenantNotificationSettings"
   SET "mutedInAppTypes" = array_remove(array_remove("mutedInAppTypes", 'PM_STATUS_REPORT_DRAFTED'), 'PM_STATUS_REPORT_FILED')
 WHERE "mutedInAppTypes" && ARRAY['PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED']::"NotificationType"[];
```

### Taking a workspace's project data away (`PM_WORKSPACE_EXPORT`)

Open, two doors give a workspace's project data in one piece. "Export everything" in the
module's settings (`admin/pm/export`) is for the module's Owners: once a day, a job makes
zip files of JSON lines, which are fetched through the app and deleted after seven days.
And the workspace owner's records page (`admin/modules`) reads the same pages in the
browser, also after the workspace switched the module off. Both hold what is in every
project; neither holds what was deleted, a person's own drafts and views, or a secret.
Every request, every file fetched and every deletion is in the audit trail.

1. **Every container first.** Wait until the release that brings this section, or a later
   one, runs as `app` and `worker`. Open, the app queues a job (`pm-workspace-export`)
   that an earlier worker does not know and fails.
2. The files go to the store the deployment already uses (`STORAGE_PROVIDER`), under the
   workspace's own prefix. `PM_FILES` does not have to be open.
3. Set `PM_WORKSPACE_EXPORT=1` and recreate `app` and `worker`.

A worker makes one export at a time and holds one part of it in memory: 32 MB of text
and its zip. The module may be sold only once this is open: a workspace whose plan ended
takes its records away through it.

Closed again, nothing is asked for, made or fetched, and the pages say so. The nightly
job (`pm-attachment-purge`) still deletes the files made before, seven days after each.

**To go back to a release before this one** after it was open: close it, recreate `app`
and `worker`, and wait until this gives no row, so that no copy of a workspace's data is
left that nothing deletes. To wait less, set `finishedAt` of the `READY` rows eight days
back and let the nightly job run once.

```sql
SELECT "tenantId", "status" FROM pm."WorkspaceExport" WHERE "removedAt" IS NULL;
```

### The support address (`SUPPORT_EMAIL`)

One address for every product and workspace of the deployment (module map, decisions 855
and 867: `support@infleqt.io`). Named, it is offered as "Contact support" in the account
menu, under the sign-in form, on the "no access" and the error pages, and at the end of the
emails the product itself sends about an account or an invitation. Each is a link that
opens the person's own mail program; an error page puts the error's number into the
subject. Unset, none of these is there. Emails a workspace sends, a digest or a
questionnaire for example, never carry it.

1. Create the mailbox, write to it from an address outside the company, and answer from it.
   A page that names an address nobody reads is worse than one that names none.
2. Register whoever hosts the mailbox in [sub-processors.md](sub-processors.md), under the
   email provider.
3. Set `SUPPORT_EMAIL` to the address alone and recreate `app` and `worker`. The app does
   not start with anything that is not one address.
4. Sign out and look under the sign-in form, sign in and look in the account menu, and
   invite yourself to see the line in the email.

### The status page (`STATUS_PAGE_URL`)

A page outside this server that says whether the product is up (module map, decisions 855
and 870: Better Stack, its free plan). Named, "Service status" stands in the account menu
and beside the support address under the sign-in form, on the "no access" and the error
pages, and opens in a new tab. Unset, it is nowhere. The app sends that page nothing and
asks it nothing: Better Stack looks at our address from outside, as a visitor would.

What its free plan held on 31 December 2026: ten monitors, a look every three minutes, one
page, and a name of our own for it. Two limits to know:

- Its price page heads the plan "for personal projects", and its terms say nothing of
  companies. **Ask them in writing whether a company may stay on it, before step 1.** If
  not, the choice goes back to the owner.
- Telling subscribers of an update needs a paid plan. On the free one, people look.

1. Make the account with the support address and not with a person's own.
2. Monitors → Create monitor: the app's address with `/api/readyz`, by email to the
   support address. Under Configure → Advanced settings set the confirmation period to
   five minutes or the nearest longer one: a release takes the app away for one to three
   ([external-uptime.yml](../infra/alerts/external-uptime.yml)), and that is no outage.
3. Status pages → Create status page: the name customers know, and our own subdomain,
   `status.infleqt.io`. At the DNS provider add a CNAME record, `status`, to
   `statuspage.betteruptime.com`, not proxied.
4. On its Structure tab add the monitor. Give it the public name "The app": the address
   that is watched need not be shown.
5. Open the page signed out, on its own name and over https.
6. Register Better Stack in [sub-processors.md](sub-processors.md): it sees the internet
   address of everybody who opens the page.
7. Set `STATUS_PAGE_URL` to the page's address and recreate `app`. It must be https and
   hold no account, `?` or `#`; the app does not start with one that does.
8. Sign out and press "Service status" under the sign-in form.

During an incident the page is written by hand as well: its Status updates tab, with the
texts of [incident-response.md](incident-response.md). The monitor sees only that the app
does not answer, never that one part of it is wrong. The alerts to us stay where they are,
in Google Cloud; this one is for customers.

### Send feedback (`PM_FEEDBACK_FORM_URL`)

Named, "Send feedback" stands on the module's home for every workspace that has the
module, and opens this address in a new tab. It is a link: the app sends nothing itself
and adds nothing to the address. With none named there is no button.

1. In the workspace that is to receive the feedback, make a public form ("Public intake
   forms" above) with one text field. Do not make a name or an email required: the button
   promises that only what the person writes is sent.
2. Set `PM_FEEDBACK_FORM_URL` to the form's address and recreate `app`. It must be https
   and hold no account, `?` or `#`; the app does not start with one that does.
3. Open it once from the button and look for the request in Intake.

A form somewhere else works too. Whoever keeps it then receives what people write, from
their browsers and not through this deployment.

### Imports from Jira Cloud (`PM_IMPORT_JIRA`)

Open beside `PM_IMPORTS`, an administrator can connect their company's Jira Cloud
site and import one of its projects. The module only reads there.

1. Open `PM_IMPORTS` and `PM_FILES` first: an issue's attachments go through the
   files' store and malware check. A production process refuses to start with
   `PM_IMPORT_JIRA=1` and no files.
2. The server must reach `*.atlassian.net`, `api.atlassian.com` and
   `api.media.atlassian.com` over HTTPS.
3. Set `PM_IMPORT_JIRA=1` and recreate `app` and `worker`.
4. In the workspace: Settings, Import, "Connect Jira", with the account's email and
   an API token made in Atlassian's account settings.

Closed again, a connected site can still be removed, which destroys its token here.
Revoke the token in Atlassian as well.

### Imports from Linear (`PM_IMPORT_LINEAR`)

Open beside `PM_IMPORTS`, an administrator can connect their company's Linear
workspace and import one of its teams. The module only reads there. It does not
depend on the Jira switch.

1. Open `PM_IMPORTS` and `PM_FILES` first: the files an issue names go through the
   files' store and malware check. A production process refuses to start with
   `PM_IMPORT_LINEAR=1` and no files.
2. The server must reach `api.linear.app` and `uploads.linear.app` over HTTPS.
3. Set `PM_IMPORT_LINEAR=1` and recreate `app` and `worker`.
4. In the workspace: Settings, Import, "Connect Linear", with an API key made in
   Linear under Settings, Account, Security & Access. A key that may only read is
   enough. It has never been run against a real Linear workspace, so import a
   small team first and compare the result with Linear.

Closed again, a connected workspace can still be removed, which destroys its key
here. Revoke the key in Linear as well.

### Slack for the PM module (`PM_SLACK`)

Open, an administrator can connect the company's Slack, and a member who links their
own Slack account can create work items from messages; a link to a work item posted
there shows a preview; and automation rules can post to channels. It needs one Slack app of your own, for every workspace of
this deployment.

1. **The app.** At <https://api.slack.com/apps>: Create New App, From a manifest, and
   paste [`deploy/slack/app-manifest.yml`](../deploy/slack/app-manifest.yml) with
   `app.example.com` replaced by the app's host. `APP_URL` must name the same host:
   only its links are previewed. Slack checks the event address when it is saved, so
   it says that it could not be verified until step 4 is done; save it again then.
2. **Distribution.** In the app, Manage Distribution, activate public distribution:
   without it only your own Slack workspace can install it. It need not be listed.
3. **The agreement.** Accept Slack's data processing addendum and update the module's
   row in [`docs/sub-processors.md`](./sub-processors.md), which says that it is not
   in use.
4. Set `PM_SLACK_APP_ID`, `PM_SLACK_CLIENT_ID`, `PM_SLACK_CLIENT_SECRET` and
   `PM_SLACK_SIGNING_SECRET` (Basic Information, App Credentials) and `PM_SLACK=1`,
   and recreate `app` and `worker`. A production process refuses to start with the
   switch when one of the four is missing. Then, in the app, Event Subscriptions,
   save the address again.
5. In the workspace: Admin, Islestone settings, Chat, "Connect Slack". Each member
   then links their own account under Linked accounts, which their notification
   preferences lead to.
6. For automation rules to post to a channel: in Slack, invite the app to it
   (`/invite @Islestone`), then run `/islestone channel add` there, as a member who
   linked their account and manages integrations. A channel shared with another
   organisation is refused. The rule names it under "Notify", Slack channels.

**Before closing it**, disconnect Slack in each workspace: that is what takes the app
out of the customer's Slack and destroys its token here. Closed again, every Slack
address is "not found", Slack is never called, and a rule that posts only to a channel
fails.

---

### Asking an agent (`AGENT_INTERACTIVE_RUNS`)

On (`1` or `true`), a person may put a question to an agent of their workspace, on
the Ask page and in the assistant's window. Any other value is off. The production
Compose file sets it for `app`, the one service that reads it. The question runs with
the person's own rights and can change nothing (`docs/adr/0004-interactive-agent-runs.md`).

A workspace still decides who answers. The window offers its active agents whose
approved behavior allows the Ask page to start them, and the one agent marked for the
Ask page. Each person may ask 20 questions an hour, and each run counts towards the
agent's monthly budget. Switched off, the window offers the assistant alone and the Ask
page refuses by name; runs already started finish.

### The assistant through a module (`AI_ASSISTANT_MODULE_ACCESS`)

Closed, the assistant is for Editors, Admins and Owners of a workspace that has the
compliance product. Open, it is also for a workspace that holds a module and not the
compliance product, and for everyone who may write in the module, whatever their role
in Inflect. That counts for each module that tells the assistant about itself
([`docs/assistant.md`](assistant.md)):

| Module | Who may open it | Who may write in it |
| --- | --- | --- |
| PM | A role in the module | Member and above |
| CRM | `crm.view` | `crm.accounts_manage` |
| ERP | A person an Owner gave the bank key (`erp.bank_view`) | `erp_accounting.accounting_manage` |

Those people ask about the module alone: they are offered its tools and nothing of the
compliance product. The switch is one for all three: opened for PM, it also sends CRM
deals and bank transactions of the workspaces that hold those modules to the model.
Closed, it does not keep them from the model: beside the compliance product, a person
who already has the assistant can ask it about each of the three they may open.

1. **The cost.** More people ask, and what they ask goes to the same model on the
   same key. The bound is unchanged: `AI_RISK_DAILY_QUOTA` requests a day (50 by
   default) for each workspace, shared by all its AI features, and
   `AI_RISK_USER_RPM` a minute for each person. A workspace with many project
   members reaches its day's number sooner, and then its Editors have none left
   either. Raise the first if the budget allows it; it is one number for every
   workspace.
2. Set `AI_ASSISTANT_MODULE_ACCESS=1` and recreate `app`. No other service reads it.
3. A workspace's Owner turns the assistant off, or on again, under Admin, AI
   features, which also says who has it there.

Closed again, the next question of a person who had it this way is refused, and they
are no longer offered it. Nothing they asked for before is undone.

### Drafts a module asks a model for (`AI_MODULE_QUESTIONS`)

Closed, no module can ask a model a question. Open, a person who has the assistant may
have a module draft a text from its own records, on a click
([`docs/module-questions.md`](module-questions.md)). In this release there are two such
questions: the text of a project's status report, and what a request in the project
management queue could be accepted with. A model has passed the evaluation of both, on
27 December 2026, so opening the switch puts both buttons on their pages.

1. **Each question has passed its evaluation.** One without a passing record in the code
   stays closed, whatever this switch says.
2. **What it sends is named** in [`docs/sub-processors.md`](sub-processors.md), entry (i).
3. **The cost.** At most 100 answers a day for each workspace (`ANSWERS_A_DAY` in
   `src/app-layer/usecases/module-answers.ts`), counted apart from `AI_RISK_DAILY_QUOTA`,
   and `AI_RISK_USER_RPM` a minute for each person. One answer is one call of at most
   16,000 tokens written and about 60,000 characters read.
4. Set `AI_MODULE_QUESTIONS=1` and recreate `app`. No other service reads it. A person who
   has only the PM module needs `AI_ASSISTANT_MODULE_ACCESS=1` as well.

Closed again, the next question is refused. Texts that people filed stay.

## The production VM's Compose file is repo-canonical

`deploy/docker-compose.prod.yml` is the source of truth for the structure of
the production stack on the GCP VM (`inflect-compliance`, `europe-west1-b`,
stack root `/opt/inflect/`). It reaches the host through `deploy/apply.sh`,
and divergence is reported by `deploy/check-drift.sh`.

That contract dates from #2849. Before it, the host file was hand-edited and
the repo copy was hand-edited independently, and the two had diverged by about
148 lines with nothing watching. The hazard was not the divergence itself but
its shape: the repo copy *looked* like the deployable artefact, so someone
recovering under time pressure would have reached for version control and got
a file that had never run.

### The two scripts

| | |
| --- | --- |
| `deploy/apply.sh` | Pushes the canonical set to the VM. Preflights first and stops; `CONFIRM=1` applies. `DRY_RUN=1` validates the repo file locally and contacts no VM at all (usable in CI). `HOST_CONFIG_ONLY=1 CONFIRM=1` pushes only the host config set and reloads its service — it recreates no container, so it needs no service window. `ROLLBACK=1` names the newest compose backup whose content differs from the live file (an apply that changes nothing still backs it up) and validates it; with `CONFIRM=1` it restores it, runs `up -d` and health-verifies. `APPLY_PUBLIC_LOG=1` is for a run whose output is a public log (the `VM apply` workflow): what a tool on the VM prints is reduced to shape. |
| `deploy/check-drift.sh` | Compares repo against VM by sha256. Exit 0 in sync, 1 drift in a file `apply.sh` can push, 2 the VM was unreachable (UNKNOWN — never read as "no drift"), 3 only an `UNRECONCILED` file differs: a list that is empty today, so a Caddyfile that differs is ordinary drift, exit 1. |

Run `check-drift.sh` weekly, from an operator's machine or a cron box signed in
to `gcloud`, so a hand-edit on the VM surfaces in days rather than during an
incident. It is not a scheduled workflow. Workflows do reach the VM, through
Workload Identity Federation ([below](#read-only-checks-without-a-key)), but
each of their runs waits for the reviewer's approval, so an unattended weekly
one would wait rather than report.

Without a key, two of them answer the same questions. `VM apply` with
`preflight` prints, for every file of the canonical and host config sets and
the Caddyfile, `unchanged` or `WOULD CHANGE` with both hashes. `VM capacity`
with `mode: snapshot` prints the memory and CPU limit each running container
has, which is how to see that a changed limit is live.

`apply.sh` recreates containers, so run it in a service window: expect a short
502 on `app` and a Redis restart (AOF-persisted, so queued BullMQ jobs
survive). It health-verifies `/api/readyz` on **every** public origin —
`app.inflect.bg`, `app.infleqt.io` ([where the product moves to](runbooks/app-domain-move.md)),
`audit.infleqt.io` (Infleqt Audit, 5a) and the sslip.io
host — because Caddy serves each as its own vhost and checking one would
report another's outage as a clean deploy. One that
[waits for its DNS record](#a-hostname-that-waits-for-its-dns-record) is named
and not asked. It then asks Docker about `worker`, `a2a-grpc` and `collab`,
which no origin answers for, for up to five minutes: each is healthy, still
starting (not known at that point, look again with `VM check` `containers`), or
fails the run by name with its restart count. The last lines name every part
that failed (`docker compose up -d` itself, containers and origins, host config,
Caddyfile) and every host or container it could not judge, before the one exit.
A rollback is advised only when `up -d` failed or a container or an origin is
unwell. A connection to the VM that stays dropped stops the run at once instead.
It uses
`/api/readyz` rather than `/api/livez` deliberately: `livez` is
dependency-free and stays green straight through a Redis or database outage,
which is exactly the failure a deploy causes.

### The canonical set is more than the compose file

The compose file bind-mounts three repo-owned files, so a compose file that is
in sync says nothing about what the containers actually mount. `apply.sh`
pushes, and `check-drift.sh` checks, all of:

```
deploy/docker-compose.prod.yml  → /opt/inflect/docker-compose.prod.yml
deploy/init-roles.sh            → /opt/inflect/init-roles.sh
prisma.config.ts                → /opt/inflect/prisma.config.ts
```

`prisma.config.ts` is mounted into both `app` and `worker` at `/app`: Prisma 7
resolves its config at runtime, and the entrypoint runs `prisma migrate deploy`
before `next start`. That mount has been live since the 2026-05-05 Prisma 7
recovery and was absent from the repo file until #2849 reconciled it back.

### And it is more than the compose project: the host config set

Production config that belongs to a **host service** rather than to the
compose project is pushed from a second array, `HOST_CONFIG_SET`:

```
deploy/ops-agent-config.yaml    → /etc/google-cloud-ops-agent/config.yaml
deploy/capacity/recorder/inflect-capacity-record.sh
                                → /usr/local/lib/inflect-capacity/inflect-capacity-record.sh
deploy/capacity/recorder/inflect-capacity-record.service
                                → /etc/systemd/system/inflect-capacity-record.service
deploy/capacity/recorder/inflect-capacity-record.timer
                                → /etc/systemd/system/inflect-capacity-record.timer
deploy/parser/inflect-parser-window.sh
                                → /usr/local/lib/inflect-parser/inflect-parser-window.sh
deploy/parser/inflect-parser-{start,stop}.{service,timer}
                                → /etc/systemd/system/inflect-parser-{start,stop}.{service,timer}
deploy/images/inflect-prune-unnamed.sh
                                → /usr/local/lib/inflect-images/inflect-prune-unnamed.sh
deploy/images/inflect-prune-unnamed.{service,timer}
                                → /etc/systemd/system/inflect-prune-unnamed.{service,timer}
deploy/backup-watch/inflect-db-backup-watch.sh
                                → /usr/local/lib/inflect-backup-watch/inflect-db-backup-watch.sh
deploy/backup-watch/inflect-db-backup-watch.{service,timer}
                                → /etc/systemd/system/inflect-db-backup-watch.{service,timer}
```

The set has five owners, decided by each file's remote path
(`host_config_owner` in `apply.sh`): the ops agent, the capacity recorder
(see "The capacity recorder" below), the parser window (see "`docling`:
the nightly document parser"), the unnamed-image prune (see "The
unnamed-image prune" below) and the dump watch, which reports a missed nightly
database dump (see
[Disaster recovery](disaster-recovery.md#who-hears-about-a-missed-dump)). A path with no owner is refused in
preflight. Each owner brings its own validation and activation, and every
owner is activated on every host-config apply, whichever file changed.

That file is what ships the app container's logs to Cloud Logging. Until it
was versioned it lived **only on the VM** — the last piece of production config
outside git, which is precisely the class of drift #2849 built these two
scripts to eliminate for the compose file. Its failure mode is also the
quietest in the stack: a wrong filter does not break the app, it stops log
export, and an empty log query reads as "a quiet night".

Four properties differ from the compose set, and each is why it is a separate
array rather than a fourth row of the first:

| | compose set | host config set |
| --- | --- | --- |
| remote path | basename under `/opt/inflect` | absolute, outside it |
| activation | `docker compose up -d` | `systemctl restart <unit>` (ops agent); `daemon-reload`, `enable --now` the timer and one pass (recorder); the live compose file checked for the profiled service, its image pulled, both timers enabled and, outside the window, one stop (parser window); `daemon-reload` and `enable --now` the timer (image prune, and the dump watch, which then runs one pass that must be able to report) |
| validation | `docker compose config -q` | the service's own engine parses it (ops agent); `bash -n`, `systemd-analyze verify` and one trial pass into a throwaway directory (recorder); `bash -n` and `systemd-analyze verify` (parser window, image prune, dump watch) |
| service window | yes — a 502 on `app` | **none**; no container is touched |

The last row is why `HOST_CONFIG_ONLY=1 CONFIRM=1 deploy/apply.sh` exists. Were
the two coupled, a logging fix would have to wait for a maintenance window and
a maintenance window would have to carry a logging change — and a mechanism
nobody can afford to run is a mechanism that goes unused, which is how the
original divergence happened.

Two assertions hold the pieces together. `apply.sh` verifies the restart
actually **compiled** the config it just pushed, by looking for the receiver
path in the generated collector config (`systemctl is-active` goes green for an
agent that restarted while keeping its previous pipeline — ops agent 2.72
compiles logging into `otel.yaml`, not into fluent-bit). And
`tests/guards/deploy-canonical-set-is-watched.test.ts` asserts that everything
`apply.sh` pushes is something `check-drift.sh` watches, in both directions: a
file pushed but unwatched drifts silently, and a file watched but unpushed is a
standing warning nobody can action.

### The capacity recorder

Capacity budget step C1b sized `app` and `worker` from their memory peaks
across the 02:00–05:30 UTC nightly chain and the 00:15–01:45 UTC parser window
(`VM capacity` history run 43566712099, 2026-11-14), and tightening the worker
further waits for history that holds a Sunday and a month start. A `VM
capacity` snapshot cannot give those peaks: Watchtower recreates both containers on
every merge to main, which resets their cgroup `memory.peak`, and a snapshot
runs only when the owner approves it, which is never at night. So a timer on
the VM records them (owner decision 2026-11-13).

`inflect-capacity-record.timer` starts `inflect-capacity-record.service` every
10 minutes on the clock. Each pass appends one tab-separated row per running
container to `/var/lib/inflect-capacity/capacity-<UTC day>.tsv`: the time,
the container's name and `StartedAt` (so a restart is visible), and the cgroup
v2 files the snapshot reads — `memory.current`, `memory.peak`, `anon` and
`file` from `memory.stat`, and `usage_usec` from `cpu.stat`. Names and
numbers only: two docker calls per pass, `docker ps` and one `docker inspect`,
each naming the fields it prints; nothing from a container's environment or
command line, and nothing that touches a container. Docker down means a pass
records nothing and exits 0.

It cannot fill the disk. It keeps today and the eight days before it, by the
date in the file name, and refuses to write when the day's file is 4 MiB, when
the directory is 40 MiB, or when the filesystem has under 1 GiB free. A day is
about 0.3 MB at today's container count. The unit runs at `Nice=10`, idle I/O,
`CPUQuota=20%`, `MemoryMax=64M` and a 60-second timeout, with
`NoNewPrivileges`, `ProtectSystem=full`, `ProtectHome` and a private `/tmp`;
its only write is its systemd state directory (root, 0700).

**Installing it** is the host config path: the `VM apply` action
`host-config-preflight`, then `host-config-apply`. The preflight validates the
three files and runs the staged script once against the VM's real cgroups,
into a throwaway directory, and refuses if that pass writes no row — the cgroup
layout is a fact about the host, and a recorder that cannot find it would
write nothing every ten minutes without saying so. The apply pushes the files,
enables the timer, runs one pass and checks for a row. `check-drift.sh` watches
the three files.

**Reading it** is `VM capacity` with `mode: history` and `hours` (1–192,
default 24), which runs `deploy/capacity/history.sh` on the VM. It prints the
window's coverage (first and last row, passes recorded against passes that
fit, and every run of missed passes, so a gap reads as a gap and never as a
quiet night), then per container the peak `memory.current`, the highest
`memory.peak`, peak anonymous memory, restarts seen and average and peak
10-minute CPU in cores, then the same memory figures for each day's parser and
nightly windows with whether `memory.peak` rose inside the window. It reads the
day files only and calls no docker.

**Removing it** is the `VM apply` action `retire-capacity-recorder`: it stops
and disables the timer, removes the unit files, the script and the recorded
rows, and reloads systemd. Then revert its three `HOST_CONFIG_SET` and
`APPLIABLE` entries, or the next host-config apply reinstalls it and
`check-drift.sh` reports the files as absent.

### The unnamed-image prune

Watchtower replaces the app image on every update. The replaced image loses
its name, and its `--cleanup` does not always remove it: on 2026-12-08 three
such copies held 43 GB of the VM's disk and took it to 88% (#6178). A host
timer now removes them once a day, at 11:47 UTC.

`inflect-prune-unnamed.sh` removes an image only when its repository **and**
tag are both `<none>` and no container, running or stopped, uses it. It
removes by id with a plain `docker image rm`, never `--force` and never
`image prune` / `system prune`; docker refuses an image another image is built
on, and that is counted as refused. If the container list cannot be read it
removes nothing.

It never touches a named image. A pull always names what it pulls, so an image
a deploy has pulled but not started (Watchtower between pull and recreate,
`compose up` between pull and create) is never in its scope, and neither is a
digest-pinned image such as `tei-embed`'s, which lists with tag `<none>` but
keeps its repository. Named images nobody uses are the owner-approved `VM
apply` action `prune-images`'s.

**Installing it** is the host config set: `VM apply` `host-config-preflight`
(`bash -n` and `systemd-analyze verify`), then `host-config-apply`, which
enables the timer and checks it is enabled and active. Nothing is removed at
install; the first pass runs at the next 11:47 UTC.

**Checking it** is the `VM check` action `image-prune`: the timer's enabled,
active, next and last run and the last result, and the script's own
`image-prune:` lines over 8 days (short ids, sizes and counts). It fails when
the timer is not live or the last run failed.

**Stopping it**: `sudo systemctl disable --now inflect-prune-unnamed.timer` on
a signed-in session, then revert its three `HOST_CONFIG_SET` and `APPLIABLE`
entries, or the next host-config apply enables it again.

### Interpolation scope is not `env_file`, and the difference bites

Compose interpolates `${VAR}` from the shell environment and from files named
by `--env-file`. A service-level `env_file:` entry is handed to the *container*
and takes no part in interpolation. The two are easy to conflate, so `apply.sh`
always runs compose as:

```bash
docker compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml up -d
```

| host file | holds | role |
| --- | --- | --- |
| `/opt/inflect/.env` | `POSTGRES_PASSWORD` | interpolation only |
| `/opt/inflect/.env.prod` | `DATA_ENCRYPTION_KEY`, `REDIS_PASSWORD`, the app's runtime config | interpolation **and** the container environment |

Naming `.env.prod` on both sides is deliberate. `app.environment` sets
`DATA_ENCRYPTION_KEY`, and a service-level `environment:` value overrides the
same key coming from `env_file:`. Sourcing the interpolation from the very file
the container reads makes the two agree by construction. Sourcing it from
anywhere else lets compose hand the app a *different* key than `.env.prod`
holds — a failure that surfaces as unreadable ciphertext rather than an error.

Neither host env file is ever written, read for values, or echoed by these
scripts. The preflight checks for the presence of a KEY and prints only
`PRESENT <name>` / `ABSENT <name>`.

### Outstanding operator actions

One thing needs an operator, and `apply.sh` refuses to proceed past it.

-  **`REDIS_PASSWORD` is absent from the host env files.** Redis auth reaches
   the app embedded inside `REDIS_URL`; the compose file needs the credential
   as a standalone variable for `--requirepass` and `REDISCLI_AUTH`. Add
   `REDIS_PASSWORD=` to `/opt/inflect/.env.prod`, set to the credential already
   inside `REDIS_URL` — confirmed byte-identical to the live `--requirepass`
   on 2026-09-24 by comparing digests. These scripts do not write secret files,
   by design; do it by hand. Until then `apply.sh` stops in preflight having
   changed nothing, which is the fail-fast working.

### How the Caddyfile reaches the VM

`deploy/caddy/Caddyfile` is the source of truth for
`/opt/inflect/caddy/Caddyfile`, and `apply.sh` pushes it: with everything else
in a full apply, or alone with `CADDY_ONLY=1 CONFIRM=1 deploy/apply.sh` (the
`VM apply` workflow's `caddy-apply` action). Do not hand-edit the VM's copy.

The preflight validates the file with the running container's own `caddy`, and
compares the hostnames it serves with those served now. The push keeps a backup,
places the file and runs `caddy reload`, which recreates no container and keeps
the listeners and the certificates, so the Caddyfile alone needs no service
window. It then fetches every hostname over public HTTPS, each up to six times
ten seconds apart, so that a hostname the push adds can get its certificate. A
file that did not land whole, a reload that fails, a hostname that does not
answer, or a list of hostnames that cannot be read puts the backup back and
reloads again, and the log says `restored` or `RESTORE FAILED`. Nothing is pushed
when the backup is not a copy of the live file.

#### A hostname that waits for its DNS record

The preflight looks up every hostname the push adds, from the VM, and refuses
before any write one that has no address record, names another machine, or cannot
be looked up. So a record comes first and its site block second.

`DNS_PENDING` in `deploy/apply.sh` is the exception: a short reviewed list of
hostnames in the Caddyfile whose record does not exist, each with the date and
the reason. **`app.infleqt.io` is on it** (2026-12-29); `audit.infleqt.io` left it
that day, when it got its record. While the VM's resolver
answers that a listed host has no address record at all, the preflight says the
host is left unchecked, and the apply goes through without asking it. The entry
excuses nothing else. Once the host has an address it is checked like any other,
the preflight refuses a record that names another machine, and a lookup that
fails for another reason does not count as "no record".

When the record exists, run `caddy-preflight` and then `caddy-apply`. No pull
request is needed first: the reload makes Caddy ask for the certificate again,
and the host is then checked. If the certificate does not arrive within a minute
that run ends red with the same file back in place; run it again. The VM's
resolver can go on answering "no record" for a while after the record is made.
Take the line out of `DNS_PENDING` in the next pull request.

### The pipelock overlay

`deploy/docker-compose.pipelock.yml` holds the optional pipelock MCP mediator.
It lived in the canonical compose file until #2849, and that is what made the
canonical file un-runnable: it bind-mounts `./pipelock-signing.key`, which does
not exist on the VM, and Docker responds to a missing bind-mount source by
creating an empty **directory** rather than by failing. `docker compose config`
validates syntax and `env_file:` presence and says nothing about bind-mount
sources, so the service passed every check short of actually starting it.
Enabling pipelock means satisfying the preconditions listed in that file's
header and adding a second `-f` flag.

**Pipelock reads `/opt/inflect/.env.pipelock`, never `.env.prod`** (#5308,
owner decision 2026-11-14). `env_file:` hands a container every variable in the
file, and `.env.prod` holds `DATA_ENCRYPTION_KEY`, the database and Redis
credentials and `AUTH_SECRET`; loading it would put the whole key hierarchy
into a third-party image's environment. The operator step before enabling:

1. Create the file root-owned, mode 0600:
   `sudo install -m 0600 -o root -g root /dev/null /opt/inflect/.env.pipelock`.
2. Fill it from `deploy/.env.pipelock.example`: the upstream MCP target and the
   API key pipelock posts receipts with, and nothing else. Several variable
   names in that template are marked `UNCONFIRMED__`: nothing in this
   repository says what the pinned release calls them, so confirm each against
   that release's documentation before enabling. Never start the file as a copy
   of `.env.prod`.
3. The receipt route, `POST /api/t/<slug>/agent-receipts`, maps to no API-key
   scope, so only a key with full access (`*`) reaches it today. Mapping it to a
   scope is an open question; settle it before minting a `*` key for a
   third-party daemon.

`deploy/apply.sh` refuses to act on the overlay (exit 2) while the file is
absent from the VM. It reads presence only, never the file. The overlay is in
play only when `apply.sh` is pointed at it (`COMPOSE_BASENAME=docker-compose.pipelock.yml`
with `I_KNOW_THIS_IS_NOT_THE_CANONICAL_COMPOSE=1`); the canonical set never
includes it. `deploy/check-drift.sh` reports `.env.pipelock` as a credential
whenever it is readable beyond root, by its name and whatever it holds, as it
does `.env`, `.env.prod` and `.env.scanner`; the template is public.
`tests/guards/deploy-compose-canonical.test.ts` fails if the overlay names
`.env.prod` or a `DATA_ENCRYPTION_KEY` variable again.

### The other overlays, and what is not an overlay any more

Two more opt-in overlays add services to the same Compose project on the VM.
Neither is in the canonical set: `apply.sh` does not push them and
`check-drift.sh` does not check them.

| overlay | services | how it reaches the VM |
| --- | --- | --- |
| `deploy/docker-compose.harness-scanner.yml` | `harness-scanner`, `harness-egress` | the `Scanner VM` workflow's `configure` action copies it; `start` runs it |
| `deploy/docker-compose.legacy-mcp-proving.yml` | `legacy-mcp-proving` | the `VM apply` workflow's `recreate-legacy-mcp-proving` action validates, installs and recreates it, and `retire-legacy-mcp-proving` removes its container (or by hand: copy it, then `up -d legacy-mcp-proving` with both `-f` files) |

The OrangeHRM lab overlay (`docker-compose.orangehrm-lab.yml`: `orangehrm`,
`orangehrm-db`, `orangehrm-mcp`) was **retired by owner decision on
2026-11-12** and removed from the repo-canonical set, with its two Caddy vhosts.
Removing it from the running VM is the operator runbook's steps 1–2; until they
run, the three containers and both vhosts keep serving there (the `VM check`
workflow's `containers` check shows which). The repository no longer carries
the overlay; the adapter's source stays in
`deploy/orangehrm-mcp/` for a non-production instance. The operator runbook,
including how to bring it back, is in
[`implementation-notes/2026-11-12-capacity-c1.md`](implementation-notes/2026-11-12-capacity-c1.md).

A Caddyfile push that stops serving a hostname is refused unless the hostname
is named in `CADDY_RETIRE_HOSTS` (space-separated, exact names). A lost
hostname the list does not name is still refused.

### Request body limits at the edge

`(app_site)` in `deploy/caddy/Caddyfile` sets two: 110 MB for every request,
sized for the largest upload, and 2 MB for the API paths `@publicApi` lists,
the ones that answer without a sign-in. Caddy answers 413 past either. The
list names paths rather than excluding uploads, so a new upload route is never
held to the small limit by accident;
`tests/guards/edge-body-cap-public-routes.test.ts` fails when a public route
that reads a body is missing from it, and when a listed path takes a file. Like
every Caddyfile change, it is in force only once `apply.sh` has pushed the file.

### Every service declares a memory limit and a CPU cap

Every service in the canonical file and in the two overlays above declares
`mem_limit` and `cpus` — the service-level keys plain `docker compose` honours,
not `deploy.resources`, which is for swarm. The memory limits together stay at
or under 14.5 GB (host memory minus 1.5 GB), and the batch-shaped services
(`clamav`, `worker`, `harness-scanner`) are capped at one CPU with half the CPU
weight, so the request path keeps a core. Inside the nightly parser window the
guard counts each always-on service at its measured peak over the window where
the recorder has read one, and at its limit where it has not (#6124). `tests/guards/deploy-compose-canonical.test.ts`
holds all of it. The figures, their basis and the risk of an out-of-memory kill
are in [`implementation-notes/2026-11-12-capacity-c1.md`](implementation-notes/2026-11-12-capacity-c1.md);
the `app`, `worker` and scanner limits were re-sized from 24 hours of the
capacity recorder's history, the nightly jobs included, in
[`implementation-notes/2026-11-14-capacity-c1b.md`](implementation-notes/2026-11-14-capacity-c1b.md). The `VM capacity` workflow (below) prints each container's
configured limit, its peak memory and its out-of-memory kills.

`app` and `worker` also state their V8 heap ceiling
(`NODE_OPTIONS: "--max-old-space-size=768"` under a 1024m limit), because a memory limit moves
Node's default heap ceiling to about half the limit. A heap overrun is then a
restart with exit code 134 and `Reached heap limit` in the log, which no
out-of-memory counter records. The guard holds the heap between half and three
quarters of `mem_limit`, so the two move together.

A limit change is a structural change: it reaches the VM through
`CONFIRM=1 deploy/apply.sh` for the canonical file, and through each overlay's
own path for the overlays. A container keeps the limits it was created with
until it is recreated.

### `tei-embed`: the in-deployment embedding service

`tei-embed` is Hugging Face Text Embeddings Inference on CPU, serving
`intfloat/multilingual-e5-small` (384 dimensions), the embedder D-L4-3 chose,
as the backend of the embedding seam in `src/lib/ai/embeddings/` (Retriever
Phase 1.1). The production VM runs **a patched copy of the upstream image,
never the upstream image itself** (owner decision, 2026-11-15; D-L4-11 in
`docs/ai-architecture-roadmap.md`).

**The image.** `deploy/tei-embed/Dockerfile` is the upstream CPU release by tag
and digest (`text-embeddings-inference:cpu-1.10.1@sha256:65757d88…718f`; the
D-L4-3 benchmark ran `cpu-1.9.4`; 1.10.0 returned bit-identical embeddings
for the chosen model, recorded on #5977, and 1.10.1 differs from it by at most
2e-8 per component, recorded on #6169) plus `apt-get update && apt-get -y upgrade` and a
cleaned apt cache, and nothing else: no entrypoint, environment or file of
ours. Two workflows build it, with the same smoke test
(`deploy/tei-embed/smoke.sh`: the production limits and hardening, the pinned
model fetched, one embed answered with 384 dimensions) and the same blocking
Trivy gate (CRITICAL,HIGH, fixed only, `.trivyignore`):

| | `ci.yml` → `TEI image` | `tei-embed-image.yml` → `TEI image` |
| --- | --- | --- |
| Runs | on every pull request and push that touches `deploy/tei-embed/`, the publish workflow, `.trivyignore` or `ci.yml` | every Monday at 07:23 UTC, and on dispatch, from `main` only |
| Publishes | nothing | `ghcr.io/rodnapamet/tei-embed:<upstream>-<date>-<commit>`, after the gate, and prints the digest to pin |
| Also reports | — | a newer upstream `cpu-x.y.z` release, if any, read from every page of GHCR's tag list and compared by version (`deploy/tei-embed/newer-upstream.sh`); the pinned image's findings under the same gate |

Dependabot proposes a new upstream release as a change to the `FROM` line, on
Mondays.

**The service and its pin.** The service is in the canonical Compose file,
pinned to a digest the publish workflow printed, as the scanner overlay pins
its image (Retriever 1.1b: run 43715894440 of 2026-11-15, tag
`cpu-1.9.4-20261115-046ef5cc8`; moved by Retriever 2.4 to run 48878915273 of
2026-12-11, tag `cpu-1.10.1-20261211-f683cfef4`, 0 findings under the gate,
where the image it replaced scored 16 HIGH that day). `tei-rerank` runs the
same digest, so the two move together.
The pin moves by pull request, never by a tag. Its definition:

| | |
| --- | --- |
| Image | `ghcr.io/rodnapamet/tei-embed@sha256:f091b2adb8533c189da31cb32bc54c82fd31d0b049fa56afddf94749474d0aba` |
| Model | `--model-id intfloat/multilingual-e5-small --revision 614241f622f53c4eeff9890bdc4f31cfecc418b3` |
| Weights | fetched from the Hugging Face Hub on the first start into the `tei-embed-data` volume (465 MiB: `onnx/model.onnx`, the tokenizer and configs), read from the volume on every later start, with no network needed |
| Network | the project's default network, `http://tei-embed:8080`; no published port, no Caddy site |
| Limits | `mem_limit: 2560m`, `cpus: 1.0`, `cpu_shares: 512` (batch-shaped) |
| Hardening | read-only root, `/tmp` on tmpfs, every capability dropped, `no-new-privileges`, `pids_limit: 256` |
| Secrets | none: no `env_file`, no `environment`, nothing interpolated |
| Updates | not Watchtower's |

`tests/guards/tei-embed-image.test.ts` refuses the upstream image in any
deploy Compose file and a `tei-embed` service that runs anything but
`ghcr.io/rodnapamet/tei-embed` by digest.

**Reaching the VM** is like any structural change, in this order:

1. `VM apply` → `preflight`, approved by the owner in `production`: the staged
   file's diff and `up -d --dry-run`, which should create `tei-embed` and its
   `tei-embed-data` volume and leave every other container as it is.
2. `VM apply` → `apply` (or `CONFIRM=1 deploy/apply.sh` from a signed-in
   session): preflight again, the backup, `up -d`, the health checks.
3. `VM check` → `containers`: `tei-embed` running and healthy, with its
   2,560 MiB limit.
4. After a day, `VM capacity` → history: the recorder's peak for `tei-embed`
   on the VM, which is what the limit is re-sized from.

The image is a public package (`ghcr.io/rodnapamet/tei-embed`; an anonymous
pull of the digest answers 200), so the VM needs no registry login for it.
The first start needs outbound HTTPS to `huggingface.co` and its download host
for about 465 MiB of weights; until it has them the healthcheck's 300 s start
period covers the fetch.

**Running it does not switch anything on.** The app dials it only while
`.env.prod` sets all of:

```
AI_EMBED_LOCAL_BASE_URL=http://tei-embed:8080
AI_EMBED_LOCAL_MODEL=intfloat/multilingual-e5-small
AI_EMBED_LOCAL_DIMENSIONS=384
AI_EMBED_LOCAL_QUERY_PREFIX="query: "
AI_EMBED_LOCAL_PASSAGE_PREFIX="passage: "
```

With them unset, the seam's factory refuses by name and nothing calls the
service. `AI_EMBED_LOCAL_MODEL` must equal `--model-id` exactly: the client
refuses an answer whose `model` field names another model. The base URL is
operator configuration, never tenant-writable, and the client dials only
addresses inside the deployment (`src/lib/ai/in-deployment-service.ts`).

**Removing it** is not a revert alone: `up -d` does not remove a service that
has left the file. Dispatch `VM apply` → `retire-tei-embed`, then revert: the
action stops and removes the one `tei-embed` container (`docker compose rm
--stop --force tei-embed`, or, if the live file no longer defines the service,
`docker rm --force` of the container carrying the project's and the service's
compose labels), keeps the `inflect_tei-embed-data` volume (the weights), and
fails unless no `tei-embed` container is left; with none present it changes
nothing. Then merge the revert and run `VM apply` → `apply`. Never `up -d
--remove-orphans`: the scanner and proving-server overlays run in the same
Compose project, so with only the canonical file named it removes their
containers too. `sudo docker volume rm inflect_tei-embed-data`, from a
signed-in session, removes the weights as well.

The measurements behind the limit and the record of the pins are in
[`implementation-notes/2026-11-15-retriever-tei-embed.md`](implementation-notes/2026-11-15-retriever-tei-embed.md).

### `tei-rerank`: the in-deployment reranker

`tei-rerank` is the same patched TEI image as `tei-embed`, by the same digest,
serving `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`, the cross-encoder D-L4-3
chose as amended on 2026-12-11, as the backend of the rerank seam in
`src/lib/ai/embeddings/` (Retriever Phase 2). Knowledge search asks the vector
store for 30 passages and has this service re-order them. It is a sibling
container rather than a second model in `tei-embed`: TEI serves one model per
router, and its own limit keeps a rerank burst from starving indexing.

| | |
| --- | --- |
| Image | `tei-embed`'s, by the same digest |
| Model | `--model-id cross-encoder/mmarco-mMiniLMv2-L12-H384-v1 --revision 1427fd652930e4ba29e8149678df786c240d8825` |
| Weights | fetched from the Hugging Face Hub on the first start into the `tei-rerank-data` volume (466 MB: `onnx/model.onnx`, the tokenizer and configs) |
| Batch | `--max-client-batch-size 64`: one `/rerank` carries the whole pool, and the seam sends at most 50 (TEI's default of 32 would refuse that) |
| Network | the project's default network, `http://tei-rerank:8080`; no published port, no Caddy site |
| Limits | `mem_limit: 2048m`, `cpus: 2.0`, `cpu_shares: 512` |
| Hardening | `tei-embed`'s: read-only root, `/tmp` on tmpfs, every capability dropped, `no-new-privileges`, `pids_limit: 256` |
| Secrets | none: no `env_file`, no `environment`, nothing interpolated |
| Updates | not Watchtower's |

**The memory limit** (owner, 2026-12-11) is 1.5 times its working set plus the model
file, rounded up: measured on CI runners with these flags at 1.0 CPU, on this
digest, after 30 requests of 50 passages and 50 of 10 at 1,200 characters,
`memory.peak` was 1,592–1,602 MiB, of which 871–880 anonymous and 465 the
model file in the page cache; under a 1,536 MiB limit it held at the limit by
trimming the page cache, at the same speed and with no OOM kill.

**The CPU cap** is two of the host's four cores at half the CPU weight, so the
request path keeps the other two and wins any contest for these. On one core of
the VM, 50 passages took 16.4 s p50 (2026-12-31), past the seam's 15 s deadline,
after which a search keeps its first order. With two cores and a pool of 30 it
takes 3.7 s p50 there, and 11.9 s at the slowest for passages as long as the
model reads. `VM check` → `tei-rerank-timing` times it on the VM. The figures are in
`docs/ai-architecture/nemotron-retriever.md`.

**Reaching the VM** is the `tei-embed` order: `VM apply` → `preflight` (the
diff and `up -d --dry-run`, which should create `tei-rerank` and its volume and
recreate `tei-embed` on the new digest), `VM apply` → `apply`, then `VM check`
→ `containers`. The first start needs outbound HTTPS to `huggingface.co` for
about 466 MB.

**Running it does not switch anything on.** The app dials it only while
`.env.prod` sets both of:

```
AI_RERANK_LOCAL_BASE_URL=http://tei-rerank:8080
AI_RERANK_LOCAL_MODEL=cross-encoder/mmarco-mMiniLMv2-L12-H384-v1
```

Setting them changes the retriever revision, so knowledge search refuses
(the mount gate) until a RAG record measured under the reranked revision is
committed. Set them together with that record, never before. The record comes
from the `RAG eval` workflow with `rerank` ticked, which runs `tei-rerank`
beside the embedder; every scheduled Sunday run reranks (production has set
them since 2026-12-17), and a dispatch does unless `rerank` is unticked. Unset, search
keeps the vector store's order. `AI_RERANK_LOCAL_MODEL` must equal
`--model-id`: the client reads `/info` first and sends no passage to a
reranker that names another model.

**Removing it** is `tei-embed`'s procedure with its own action: unset the two
variables first (search returns to the vector store's order and the revision
without a reranker, whose own record in `evals/rag/records/` the gate reads
again), dispatch `VM apply` →
`retire-tei-rerank`, which stops and removes the one `tei-rerank` container and
keeps the `inflect_tei-rerank-data` volume, then merge the revert and run
`VM apply` → `apply`.

### `docling`: the nightly document parser

Document parsing Phase 1.3 (`docs/ai-architecture/ragflow.md`). docling-serve
on CPU, the backend D-L4-4 chose, is the `docling` service in the canonical
file, pinned to the digest the Parse fidelity workflow measured. It is a
**nightly batch** (owner, 2026-11-13): it exists from 00:15 to 01:45 UTC and at
no other time, and its 3,072 MiB is counted under the capacity budget's window
rule rather than against the standing line.

**Why a plain apply never starts it.** The service carries `profiles:
["parser"]`, and `apply.sh` runs `docker compose up -d` with no profile, so
Compose leaves it alone: not created, not started, not removed.
`tests/guards/deploy-compose-canonical.test.ts` holds the profile, and holds
that a windowed service is the only kind allowed out of the standing sum.

**What starts and stops it** are two host timers in `deploy/parser/`, installed
by the host config path:

| Unit | When | What it does |
| --- | --- | --- |
| `inflect-parser-start.timer` → `.service` | 00:15 UTC, `Persistent=false` | `inflect-parser-window.sh start`: refuses outside 00:15–01:45 (a hand start at noon starts nothing), checks the live file defines `docling` under the profile and not outside it, `up -d --no-deps docling`, waits up to ten minutes for health, and removes a parser that never becomes healthy |
| `inflect-parser-stop.timer` → `.service` | 01:45 UTC, and 02:45–23:45 hourly as a backstop; `Persistent=true` | `inflect-parser-window.sh stop`: `rm --stop --force docling`, so the container and its tmpfs are gone; fails if the container survives |

Every compose call names `docling` and the `parser` profile; nothing in the
script can stop or remove another service, and there is no `down`. Both
service units read `.env` and `.env.prod` with `--env-file`, as `apply.sh`
does, because Compose interpolates the whole file before it acts on one
service. The window sits clear of the 01:53 job and the 02:00–05:30 nightly
chain (`tests/guards/parser-window.test.ts` reads `schedules.ts` for it).

**Where it can reach and be reached.** Its only network is `parser`, which is
`internal: true` and shared with the worker alone: no route out (the models are
in the image, which the Parse fidelity workflow proves by booting and parsing
with no network), and `app` cannot reach it. No published port, no Caddy vhost.

**What sizes its memory** is the number of pages in one request, not the size of
the document. The client asks for a PDF five pages at a time
(`DOCLING_PAGES_PER_REQUEST`), which peaked under 2,650 MiB on scanned pages;
sent whole, a PDF of 120 pages is out-of-memory killed within seconds. A lower
`mem_limit` needs fewer pages in a request first. About 9 s a printed page and
25 to 30 s a scanned one, on its one core, is what a night can hold: some 400
printed pages, or 130 scanned, from 00:30 to 01:45 UTC.

**What it holds: nothing.** A read-only root filesystem, its scratch store and
`/tmp` on tmpfs, no volume, single-use results dropped 10 s after they are
fetched, and the container removed every night. The Parse fidelity workflow
starts the container from this very definition
(`scripts/parse-fidelity/service.ts`) and fails if a parse leaves a file
behind (`holds-nothing.ts`, ragflow.md 1.6).

**Secrets.** None in the file. `DOC_PARSER_API_KEY` is interpolated from
`.env.prod` (`${DOC_PARSER_API_KEY:-}`), and the service's command exports it
as `DOCLING_SERVE_API_KEY` only when it is non-empty: docling-serve reads an
empty `DOCLING_SERVE_*` value as None and fails at import, so an unconditional
`DOCLING_SERVE_API_KEY: ""` crashed it (Parse fidelity run 47098594687).
Unset, the service asks for no key, which is acceptable only because nothing
but the worker can reach it.

**Turning parsing on** is one line in `/opt/inflect/.env.prod`,
`DOC_PARSER_BASE_URL=http://docling:5001`, and optionally
`DOC_PARSER_API_KEY` (then re-apply, so both the worker and `docling` read it).
Unset, as shipped, the parser seam uses its paragraph stub, and nothing calls
the service: it runs its window and parses nothing. Nothing calls `parse()`
until the knowledge index does (ragflow.md Phase 2).

**Installing it** is two `VM apply` runs: `apply` (the compose file: the
service definition and the worker joining `parser`, which recreates the worker)
and the host config path (`host-config-preflight`, `host-config-apply`). A full
`apply` also runs the host config set, so it installs the timers as well; the
host config run is then a no-op re-check. The activation refuses to enable the
timers until the live compose file defines the service under its profile, pulls
the image so the first window does not, and, outside the window, runs the stop
once.

**Checking it** is the `VM check` action `parser-window`: both timers' enabled
and active state, next and last run and last result, any `docling` container
that exists now, and the window script's own journal lines. It fails when a
`docling` container exists outside the window.

**Removing it.** Disable the timers (`systemctl disable --now
inflect-parser-start.timer inflect-parser-stop.timer`), remove any container
with the stop service, then revert the service and its `HOST_CONFIG_SET` /
`APPLIABLE` entries in a pull request and apply.

### `postgres`: the image carries pgvector

The `postgres` service runs `ghcr.io/rodnapamet/postgres-pgvector:16-alpine`:
the official `postgres:16-alpine` plus the pgvector extension, compiled at a
pinned tag and commit (`deploy/postgres/Dockerfile`; vector store Phase 1.1–1.2,
owner decisions D-L4-1 and D-L4-8). Every Postgres in the repository runs the
same image: the root Compose files and every workflow's service container too
(`tests/guards/postgres-pgvector-image.test.ts`).

**Same data directory.** The base is the same Alpine image, so the same musl C
library and the same collation: the existing `pgdata` volume mounts unchanged,
no `REINDEX` and no dump and restore. The Debian `pgvector/pgvector` image is
the fallback only with a planned reindex window, because glibc orders text
differently.

**Patches.** The image is referenced by its moving line tag, as
`postgres:16-alpine` was (the owner's 2026-10-10 rule, kept by D-L4-8).
`.github/workflows/postgres-pgvector-image.yml` republishes it from `main`
every Wednesday, on any day the upstream `16-alpine` digest moves, and on
dispatch, after the same smoke test and Trivy gate as ci.yml's `Postgres
image` job. Each build also gets an immutable tag,
`16-alpine-pgvector<version>-<yyyymmdd>-<commit>`, which the run summary
prints. Watchtower does not manage `postgres`.

**`apply` does not deliver a rebuild.** The service names the line tag and has
no `pull_policy`, so `docker compose up -d` keeps whatever image the VM already
holds under that tag, and `apply.sh` pulls only Docling's. A republished build
therefore never reached the VM through `apply`: on 2026-12-17 production was
still running the image of 2026-11-15, whose `gosu` the image gate had since
refused. An `apply` moves `postgres` only when the compose file's `image:` line
itself changes.

**Reaching the VM.** A rebuild reaches the VM through its own two actions,
which recreate the `postgres` container alone: a few seconds of database
downtime while the new container starts on the same volume, with PgBouncer,
`app` and `worker` reconnecting.

1. `VM apply` → `postgres-refresh-preflight`: the digest the running container
   was started from and the digest the line tag names in the registry now.
   Pulls nothing.
2. `VM apply` → `postgres-refresh`: the same report; if the two digests are
   equal it stops there, otherwise it pulls the `postgres` image, runs
   `up -d --no-deps postgres` and fails unless the container is healthy on the
   digest it pulled within 90 seconds.
3. `VM check` → `containers`: `postgres` running and healthy, and `app` and
   `worker` up.

Run it after each image workflow run that published, which the run summary
reports; the weekly rebuild usually does.

The extension is created by the migration that first needs it,
`20261115190000_knowledge_vector_store`, not by the image. pgvector is not a
`trusted` extension, so that migration needs `prisma migrate deploy` (the
`app` entrypoint, over `DIRECT_DATABASE_URL`, else `DATABASE_URL`) to connect
as a superuser. The only login role this file configures is `postgres`, the
image's superuser; if the VM's `.env.prod` names another role, run
`CREATE EXTENSION IF NOT EXISTS vector;` once as `postgres` before the apply
that carries the migration, and its own statement is then a no-op. Check
which role the URL names before that apply; the repository cannot see it.

**The Bulgarian dictionary.** The image also carries the bgOffice Hunspell
files the PM module's search configuration `pm.pm_bg_en` is made of (Islestone
module A11, owner decision 841). The migration
`20270116100000_pm_search_configuration` refuses a server without them, with a
message naming the two actions above, and a refused migration keeps `app` from
starting. So the VM's Postgres must run an image with the dictionary BEFORE the
release that carries it: run `postgres-refresh-preflight`, then
`postgres-refresh`, then merge. Afterwards the startup checks of `app` and
`worker` and the `search` check of `/api/readyz` ask for it only while a
workspace holds the PM module.

**Rolling back.** Point the line tag at the previous build
(`docker buildx imagetools create -t ghcr.io/rodnapamet/postgres-pgvector:16-alpine
ghcr.io/rodnapamet/postgres-pgvector:<previous build tag>`) and run
`postgres-refresh`, which then sees a registry digest that differs from the
running one, or revert the reference to `postgres:16-alpine` and apply (a
changed `image:` line is one `apply` does act on). Either keeps the volume.
Once a migration has run `CREATE EXTENSION vector`, the official image can
still start on the volume, but any query touching a `vector` column fails until
an image with the extension returns. The same holds for the dictionary: without
it no PM description or comment can be written or searched.

### `deploy/.env.prod.example` describes a different deployment

That template describes the Epic OI-1 AWS model — Secrets Manager, RDS,
ElastiCache, resolved by `scripts/bootstrap-env-from-secrets.sh`. The GCP VM
does not use any of it; its secrets live in the two plaintext host files above.
Read the template as documentation of the AWS path, not of this host.

The VM nevertheless keeps a copy of it at `/opt/inflect/.env.prod.example`.
`check-drift.sh` treats that copy as public only while it is byte-identical to
the repository's, because it carries credential-shaped placeholders. So a change
to the template (its `RATE_LIMIT_MODE` became `memory` in #5308, `redis` being
a value the env schema refuses) makes the VM copy read as an exposed credential
until it is replaced. The `VM apply` action `refresh-env-prod-example` replaces
it with the repository's copy, keeping the previous one root-only.

---

## Railway

### Setup

```bash
# 1. Create project on railway.app, connect your GitHub repo
# 2. Railway auto-detects the Dockerfile

# 3. Add a PostgreSQL plugin:
#    Railway dashboard → New → Database → PostgreSQL
#    This provides DATABASE_URL automatically

# 4. Add environment variables in Railway dashboard:
#    AUTH_SECRET, JWT_SECRET, NEXTAUTH_URL, AUTH_URL,
#    GOOGLE_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET,
#    UPLOAD_DIR=/data/uploads, FILE_STORAGE_ROOT=/data/uploads

# 5. Add a persistent volume:
#    Settings → Volumes → Mount path: /data/uploads
```

### Key points

- Railway provides `DATABASE_URL` via the PostgreSQL plugin — **don't set it manually**
- Set `NEXTAUTH_URL` to your Railway-generated domain (or custom domain)
- Volume mount at `/data/uploads` persists uploaded files across deploys
- The Dockerfile entrypoint automatically runs `prisma migrate deploy` on each deploy

### Railway-specific env vars

```
PORT=3000                    # Railway sets this automatically
DATABASE_URL=                # Provided by PostgreSQL plugin
NEXTAUTH_URL=https://your-app.up.railway.app
AUTH_URL=https://your-app.up.railway.app
AUTH_SECRET=<generated>
JWT_SECRET=<generated>
UPLOAD_DIR=/data/uploads
FILE_STORAGE_ROOT=/data/uploads
```

---

## Fly.io

### Setup

```bash
# 1. Install flyctl
curl -L https://fly.io/install.sh | sh

# 2. Launch (uses existing Dockerfile)
fly launch --no-deploy

# 3. Create Postgres cluster
fly postgres create --name inflect-db
fly postgres attach inflect-db

# 4. Create volume for uploads
fly volumes create uploads --size 1 --region your-region

# 5. Set secrets (never in fly.toml)
fly secrets set \
  AUTH_SECRET=$(openssl rand -base64 32) \
  JWT_SECRET=$(openssl rand -base64 32) \
  NEXTAUTH_URL=https://your-app.fly.dev \
  AUTH_URL=https://your-app.fly.dev \
  GOOGLE_CLIENT_ID=xxx \
  GOOGLE_CLIENT_SECRET=xxx \
  MICROSOFT_CLIENT_ID=xxx \
  MICROSOFT_CLIENT_SECRET=xxx \
  UPLOAD_DIR=/data/uploads \
  FILE_STORAGE_ROOT=/data/uploads

# 6. Deploy
fly deploy
```

### fly.toml additions

```toml
[mounts]
  source = "uploads"
  destination = "/data/uploads"

[http_service]
  internal_port = 3000
  force_https = true

[[http_service.checks]]
  grace_period = "30s"
  interval = "15s"
  method = "GET"
  path = "/api/health"
  timeout = "5s"
```

### Key points

- `fly postgres attach` sets `DATABASE_URL` automatically
- Volume mount persists uploads across deploys and restarts
- Secrets set via `fly secrets set` — never committed
- Health check uses `/api/health` (DB connectivity check)

---

## ⚠️ Hosting Considerations

| Provider | File Storage | Recommended |
|----------|-------------|-------------|
| **VPS + Docker Compose** | ✅ Volumes | ✅ Best for this app |
| **Railway** | ✅ Persistent volumes | ✅ Great |
| **Fly.io** | ✅ Mounted volumes | ✅ Great |
| **Vercel** | ❌ Ephemeral filesystem | ❌ Not suitable |
| **Netlify** | ❌ No server | ❌ Not suitable |

This app uses **local file storage** for evidence uploads. Platforms without persistent filesystems (Vercel, Netlify) require migrating to S3/R2 first — that's a separate effort.

---

## Migrations

- Applied via `prisma migrate deploy` (idempotent, safe to re-run)
- **Docker**: Automatic on every container start via `entrypoint.sh`
- **Manual**: `npm run migrate:deploy`
- **Never** use `db push` in production

## Backup & Restore (self-hosted `docker-compose.prod.yml`)

> These commands are for the self-hosted stack in the root
> `docker-compose.prod.yml`, whose database service is `db`. Production runs
> `deploy/docker-compose.prod.yml` instead, and is backed up by a nightly
> dump to a bucket: see [`docs/disaster-recovery.md`](disaster-recovery.md).

### Database

```bash
# Backup
docker compose -f docker-compose.prod.yml exec db \
  pg_dump -U inflect inflect_production > backup_$(date +%Y%m%d).sql

# Restore
docker compose -f docker-compose.prod.yml exec -i db \
  psql -U inflect inflect_production < backup_20240314.sql
```

### Uploads

```bash
# Backup
docker compose -f docker-compose.prod.yml exec app \
  tar czf /tmp/uploads.tar.gz -C /data/uploads .
docker compose -f docker-compose.prod.yml cp app:/tmp/uploads.tar.gz ./uploads_backup.tar.gz

# Restore
docker compose -f docker-compose.prod.yml cp ./uploads_backup.tar.gz app:/tmp/uploads.tar.gz
docker compose -f docker-compose.prod.yml exec app \
  tar xzf /tmp/uploads.tar.gz -C /data/uploads
```

## Security Checklist

- [x] Secrets via env vars only (never in code/config)
- [x] DB not exposed externally (internal Docker network)
- [x] Non-root container user (`nextjs:nodejs`)
- [x] Auth cookies: `httpOnly`, `secure`, `sameSite: lax`
- [x] HSTS + CSP + X-Frame-Options headers
- [x] Rate limiting on auth endpoints, mutations, and tenant-scoped reads — see [rate-limiting docs](rate-limiting.md) for the three-tier design + exclusions
- [x] Test credentials disabled in production
- [x] File upload: mime/size validation + path traversal protection
- [x] PII column-level encryption (AES-256-GCM) — see [encryption docs](encryption-data-protection.md)
- [ ] Volume/disk encryption enabled (self-hosted) — see [encryption docs](encryption-data-protection.md)
- [ ] Backup encryption (GPG) configured — see [encryption docs](encryption-data-protection.md)

---

## Production: one GCP VM

Production is a single GCP VM running the Compose stack in
[`deploy/docker-compose.prod.yml`](../deploy/docker-compose.prod.yml). How that
file reaches the host is described in
[The production VM's Compose file is repo-canonical](#the-production-vms-compose-file-is-repo-canonical)
above. There is no Kubernetes cluster, Helm chart or Terraform-managed cloud
estate.

This section used to describe one: an EKS path under `infra/helm/inflect/`,
deployed by `.github/workflows/deploy.yml` through staging and production GitHub
Environments, with RDS and S3 backups. None of it ever deployed anything.
`deploy.yml` was removed with the unapplied AWS estate on 2026-09-02 (#2226),
and `infra/helm/` and `infra/terraform/` do not exist.

### How a change reaches the VM

1. A pull request merges to `main` through the merge queue.
2. `.github/workflows/ghcr-publish.yml` builds the image, Trivy-scans it, and
   only on a passing scan pushes it to GHCR as `:latest` and `:sha-<short>`.
   A running publish is never cancelled by the next push (#4280). A push that
   lands while one is building waits, and only the newest waiting push is built.
3. Watchtower on the VM polls `:latest` every 60 seconds and rolls the containers
   that carry its label in `deploy/docker-compose.prod.yml` onto a new image: the
   four that run this repository's image, `app`, `worker`, `a2a-grpc` and `collab`.
   It updates no other. It replaces them one after another, so for a short while
   some run the new image and some the old one. A change to the stack's structure
   goes through `deploy/apply.sh`.
4. The `app` container runs `prisma migrate deploy` when it starts
   (`scripts/entrypoint.sh`), so a merged migration applies when the new image
   first starts.

No approval sits between steps 1 and 3. See
[`docs/change-management-policy.md`](change-management-policy.md) and #4056.

### Rolling back

- **The image.** Every published image keeps its `:sha-<short>` tag in GHCR. To
  run a previous image, pin `app`, `worker`, `a2a-grpc` and `collab` to that tag
  in `deploy/docker-compose.prod.yml`, all four to the same one, and apply it with
  `deploy/apply.sh`, as for any structural change. One left on `:latest` keeps
  running the release you are leaving. A pinned tag never moves, so Watchtower
  finds nothing newer for those four services until the pins are removed. An image
  from before a service existed does not carry its program: when going back that
  far, take the service and its Caddy route out instead of pinning it. Merging a
  revert also works, but builds a new image.
- **The schema does not roll back.** Running an image older than a migration
  runs old code against the new schema, so write migrations
  **expand-and-contract**:
  - **Expand**: add the new column or table, compatible with both versions.
  - **Migrate**: ship the code that uses the new shape.
  - **Contract**: drop the old shape once the new code is stable.

  A rollback past a Contract step loses data, so that pull request should say
  so. A migration that breaks production gets a forward-fix migration.

### Backup, restore and scaling

- **Backup and restore** are a nightly dump of the database to a bucket. It does
  not hold the evidence uploads or the env file. A continuous backup of the
  database and the uploads runs beside it since 2026-12-28. The recovery point, retention,
  restore steps and what the dump does not protect against are
  in [`docs/disaster-recovery.md`](disaster-recovery.md).
- **Scaling** is vertical: one VM and one container of each service (`collab` must
  never be two), with no autoscaling. More capacity means a larger machine type.

### Read-only checks without a key

Four workflows reach the VM as the `scanner-vm-operator` service
account, through Workload Identity Federation, so no key exists to leak. Each
runs in the `production` GitHub environment, whose reviewer approves every run.

| Workflow | What it does |
| --- | --- |
| `Scanner VM` (`scanner-vm.yml`) | Configures, checks and starts the harness scanner (`deploy/harness-scanner/README.md`). |
| `Restore drill` (`restore-drill.yml`) | `mode: preflight` checks that a recent database backup exists and that there is room to restore it; `mode: drill` restores it into a throwaway container on the VM, checks the copy and removes it (`deploy/restore-drill/`). `mode: continuous` restores the database as it was 15 minutes ago from continuous backup, with the same checks, and fails saying so while that is off. It also starts itself on the 1st of each month, in `drill` mode, and waits for the same approval. |
| `VM capacity` (`vm-capacity.yml`) | `mode: snapshot` prints memory, CPU and disk per container now, and the memory and CPU limit each one runs with; `mode: history` prints what the capacity recorder wrote over the last `hours` (`deploy/capacity/`). |
| `VM check` (`vm-check.yml`) | Runs one check from a fixed list that changes nothing on the VM (`deploy/vm-check/remote.sh`): `containers` (names, images and states, plus the image digest and version of the connection pooler, to compare with the release its Compose line names), `library-sync`, `log-errors`, `access-review-dates`, `bcrypt`, `automation-rules`, `posture-provider-names`, `tei-embed-timing`, `tei-rerank-timing`, `migrate-role`, `calendar-observations` (counts of the calendar push's vendor answers, #5957; see `docs/runbooks/calendar-vendor-verification.md`), `managed-agents-workspace-header` (the Managed Agents engine's workspace-header tally lines summed per endpoint, #5962; see `docs/claude-managed-agents-design.md`), `audit-job-writes` (whether a scheduled job's audit row is landing, #2851), `audit-web-writes` (whether a change somebody makes in the application leaves its automatic audit row, #6923), `parser-window`, `disk` (space and inodes per filesystem, what `/tmp` is mounted as, and the sizes of the directories that grow; added when a `VM apply` failed writing to `/tmp`, #6124; and the type of each disk the VM has, which decides how large an import of client data it can take), `images` (every Docker image's repository, tag, short digest, size and age, the containers that use it, running or stopped, and Docker's own disk-use summary; what a prune would take, #6178. It reads `docker images --all`, marks each row the default listing hides, and prints the default count, the `--all` count and Docker's total, so an image neither listing names shows as a gap), `watchtower-cleanup` (what Watchtower's `--cleanup` did since its container started: updates found, image removals tried, and its error lines per day sorted into fixed kinds; counts only, #6178), `image-prune` (the unnamed-image prune's timer and its last 8 days of `image-prune:` lines, #6178; see "The unnamed-image prune"), `knowledge-index` (the evidence PDFs the knowledge index should hold, per size band: indexed, indexed with a page on every passage, and not indexed; plus passages against vectors; counts only, see `docs/ai-architecture/ragflow.md`), `evidence-gap-prevalence` (how often the evidence-gap panel would have something to say: one row counting the tenants and controls that hold current evidence, the ones that lose their last in 30 days or rest on evidence due for review by then, and the tenants with the panel on; see `docs/reasoning/ROADMAP.md`), `evidence-chain-prevalence` (how often CRM's invoice evidence chain would have something to say: per gap code, the finance entries or accepted quotes that could have the gap and how many do, with "NOT ASSESSED" where there are none and "NOT COUNTED" for the one code SQL cannot work out; then, per read of the chain and for two reads of the evidence-gap panel, how many workspaces would be past half its limit and past it, whether or not the panel is on or CRM is released to them; then ERP's invoices that only the audit log has, and entries held for ERP's figures with no notice), `workspace-purge` (whether the nightly purge empties deleted workspaces: how many are within their 90 days and how many past them; it fails if a table of the project module still holds rows of one past them, and names it; see `docs/data-retention.md`, "Proof of a purge"), `pm-without-subscription` (how many organizations hold a live grant of the project module, how many of those have no subscription for it, and how many of those still have a workspace: one row of counts, who is left before its sale is complete; see `docs/inflect-business/islestone-module.md`, "How the module goes on sale"), `backup-sizes` (the database's size, how much change log it writes a day, and the uploaded files' number and size: what continuous backup has to copy), `continuous-backup` (whether continuous backup is on; if it is, how old the newest change, whole copy and file copy in the bucket are, and it fails on a fault; if it is off, whether anything of it is left behind), `app-domain` ([the move to app.infleqt.io](runbooks/app-domain-move.md): the same address questions about that name, and counts of the passkeys, customer sign-in set-ups, connections and waiting emails tied to the old one), `audit-domain` (Infleqt Audit 5a: the A records `audit.infleqt.io` resolves to from the VM and whether they are its address, what HTTPS `/api/readyz` answers on it, the app's settings for the domain and for client files reduced to shapes (the audit hosts, the senders' domains, whether the project module's scanner host is set, the upload limit, how many file types are allowed), and the scanner container's health; see `docs/runbooks/infleqt-audit-first-firm.md`), `firm-leavers` (Infleqt Audit 5H: who still opens a client of an audit firm after leaving the firm, a leftover from before 26 December 2026, plus staff on a client outside the Team panel, API keys and audit pack links whose maker left, and SCIM tokens; one row of counts; what the counts mean and what removes a leftover are in `docs/security/infleqt-audit-security-review.md`), `file-store` (whether the files bucket works from the app's image, step by step; it says so and passes while the bucket is not set up; see `docs/runbooks/files-bucket.md`). |

`VM check` is how a Claude Code session looks at production without holding a
credential: the session dispatches it, the reviewer approves, and the session
reads the job's output. The service account is root on the VM, so the input is
a choice rather than a command, and a new check is a pull request. The
repository is public, and so are the runs' logs: every check prints names,
states, versions and counts, never a log line, a database row or a credential.
`tests/guards/vm-check-workflow.test.ts` holds these properties.

`VM check` runs go one at a time, in the order they were dispatched, and up to
100 wait in line (`queue: max`). A run that waits for approval holds the line, so
GitHub offers the next run's approval only once it ends.

`file-store` is the one check that starts a container and the one that writes
anywhere. The container is a one-off of the `worker` service on the image already
on the VM, removed when it ends, so a key just added to `.env.prod` is seen with
nothing restarted. It writes a few objects of its own under one prefix of the
files bucket and removes them. A run that is killed half way leaves its objects
there, and the next run removes them.

`tei-embed-timing` and `tei-rerank-timing` are the two checks that send a load,
and they are how Retriever Phase 0.5 measures the embedder and the reranker on
this VM. `tei-embed-timing` `docker exec`s the image's own
curl inside the running `tei-embed` container against its loopback port, so it
starts, joins and publishes nothing, and it refuses to send anything unless the
container's healthcheck reads `healthy`. The text is generated by the script
from a fixed word list, never read from the stack: 20 calls of one 20-token
query (`query: ` prefix), then three runs each of 8, 16, 32 and 64 passages of
512 tokens (`passage: ` prefix; the passages are longer and `--auto-truncate`
cuts them), one request at a time, each cut at 60 s. It prints the query's
min/p50/p95/max, a line saying whether its p95 is within the 250 ms limit for
the first step of a search (D-L4-10; "not judged" unless all 20 calls answered,
and no search is refused by it), each batch size's min/median/p95/max, a line
per batch size saying whether its slowest run is within the seam's 15 s deadline
(`TEI_DEADLINE_MS`), and the container's cgroup before and after: `memory.current`,
`memory.peak` (since the container started, so a rise means the load set it),
anon and file memory, OOM kills, and the CPU used and throttled during the load.
No response body is printed; `/tokenize`'s answer is only counted. The load is
bounded: a batch size that fails or times out stops the larger ones, no request
starts after 480 s, and a run normally takes a few minutes. The container is
capped at one core at half CPU weight (`cpus: 1.0`, `cpu_shares: 512`), so while
the batches run they compete with the app and worker for that core: run it at a
quiet hour, and not twice in a row.

`tei-rerank-timing` times the second step of a search, re-ordering the passages
the first step found, in the running `tei-rerank` container. It reaches the
service the same way, with the same generated words and under the same bounds,
so run it at a quiet hour too. Each request has the shape a search sends: one
question and 30 passages (`KNOWLEDGE_RERANK_POOL`). Ten runs use
passages of 1,200 characters, the longest a chunk of text is, and three use
passages the model cuts at its 512 tokens, as a long table is. It prints each
length's min/p50/p95/max, a line saying whether the first length's p50 is within
the 6 s limit (D-L4-10; "not judged" unless all ten runs answered), and a line
per length saying whether its slowest run is within the seam's 15 s deadline.
Past that deadline a search keeps its first order; it does not fail. Scores are
never printed.

`audit-job-writes` answers whether a scheduled job's audit row is landing
(#2851: jobs were losing roughly 71 audit events a day, because a job's row
carried `userId: 'system'` against a nullable FK with no such `User`). It takes
**two measurements, because they answer different questions and neither
substitutes for the other.**

An FK violation REJECTS the insert, so the row never lands and no table query can
ever see one: the postgres log is the only witness, and its horizon is the
container's lifetime, which a deploy resets. The table is the opposite half — it
is the durable record that the rows which were being lost now land, and it spans
every week there has been a `JOB` row.

The log count is printed **with its denominator**, and that is deliberate.
Stderr is merged into the read (the read-only-log rule), so a failed read and a
clean log cannot be told apart by exit status: under `pipefail`, `docker logs`
failing is masked by `grep` exiting 1 for no match. Counting every line does not
fix it either, because a failed read emits its own error text as a line and would
read as "1 line, 0 violations". So the denominator counts only lines SHAPED like a
postgres log line — docker's error text is not — and goes to zero exactly when
there was nothing to measure, at which point the check says the count measures
nothing rather than guessing why. `0 of 90` is a result; `0 of 0` is not.

The table half prints one row per week: `JOB` rows, those with `userId IS NULL`,
and those with a named user. Rows with a named user are expected — four jobs act
for an accountable member and their rows should carry that person. A week with no
row at all is the outage shape (`JOB` rows stopped entirely on 2026-09-12 and
resumed across the fix's deploy on 2026-09-24). Counts and dates only; no tenant,
user or entity identifier is printed.

`audit-web-writes` answers the same question for the web application (#6923).
Every write through the database client leaves an audit row of its own, beside
the entries the use cases write themselves; in the production build the web
application wrote only the second kind. The check matches the two by the
request that wrote them, for the last ten days and for each week of the 45
before: of the requests in which a person did something, how many also left an
automatic row that names a person. A period with requests of people and none of
these is a period of the fault. A request that changes nothing, such as a
refusal, leaves no automatic row, so the second size may be the smaller one. Rows
that name nobody are mostly the background jobs', whose process never had the
fault; a day without any is a day on which the worker did not run. It prints
sizes (`none`, `under 10`, `under 100`, `100 or more`) instead of counts, because
the log is public and how much people do in a week is the customers' own. Its
first run, on 28 December 2026, put the start of the fault in the week of 27
April 2026.

`migrate-role` says which database role `prisma migrate deploy` runs as, and
whether that role is a superuser, which a migration running `CREATE EXTENSION`
needs. It reads the URL from the running `app` container exactly as
`prisma.config.ts` resolves it (`DIRECT_DATABASE_URL` when set, `DATABASE_URL`
otherwise) into a shell variable, and cuts it apart in the shell. The URL and its
password are never printed and never passed to any command: the check prints
which variable supplied it, the role and the database name (each only when it is
a plain lower-case identifier, `unprintable` otherwise) and the host as a class
(`the postgres service`, `pgbouncer` or `other`). It then asks Postgres, as the
image's own `postgres` superuser inside the `postgres` container, in a read-only
transaction, with the role passed as a psql variable rather than written into the
SQL: whether the role is a superuser and can create roles, whether the `vector`
extension is available, and whether it is installed in the app's database. The
last line is the verdict, `migrations run as <role>, superuser: yes/no; vector
available: yes/no; installed: yes/no`. When the role is not a superuser and the
extension is not installed, a migration's `CREATE EXTENSION vector` fails under
it, so the extension is created first, once, as `postgres` in that database
(`CREATE EXTENSION IF NOT EXISTS vector;`), before the image carrying the
migration is released; the migration's own `IF NOT EXISTS` then has nothing to do.
That step is a write, so it is not part of this check.

### Named changes without a key

`VM apply` (`vm-apply.yml`) is the write-side sibling of `VM check`, under the
same identity and the same reviewer (owner decision 2026-11-12). A Claude Code
session that is not signed in to `gcloud` changes production this way:
it dispatches the workflow from `main` with one action, the reviewer approves,
and the session reads the output. The workflow's job-level `if` skips an
unmodified dispatch from any other ref before it asks for approval, because
what it pushes is the checkout and the VM's structure is what merged.

**That `if` is not the security boundary, and neither is the action list.** A
`workflow_dispatch` runs the workflow file and every script it calls from the
ref the dispatcher picks. A branch that deletes the `if`, or rewrites an action
in `deploy/vm-apply/vm.sh`, runs as written, under an identity that is root on
production. The Workload Identity provider admits a token on
`assertion.repository` and `assertion.environment == 'production'` only
(`deploy/harness-scanner/README.md`), not on the ref. So what keeps a branch
off the VM is the `production` environment's protection, and it must be set
this way:

- **Deployment branches: `main` only** (Settings → Environments → production →
  Deployment branches and tags → Selected branches and tags → `main`). A job
  from any other ref then fails before it asks for approval, whatever its file
  says. This is the setting the `if` relies on.
- **Required reviewers.** "Prevent self-review" is **off**, deliberately: a
  session dispatches under the owner's own GitHub account, and the owner is the
  only reviewer, so with it on no run could ever be approved. The approval is
  therefore the owner reading the run, not a second person; a second operator
  would turn it on.
- **The reviewer reads the branch on the pending deployment before approving**,
  and refuses any run not from `main`.

The same holds for `VM check`, `VM capacity` and `Scanner VM`, which take the
same environment and identity.

**As confirmed by the owner on 2026-11-12** (a screenshot of the settings page;
a session cannot read them, because the API path is refused through its proxy),
`production` has **Deployment branches and tags: Protected branches only**, which
applies to one branch, `main`. Two things follow from that setting rather than
from a literal `main`:

- "Prevent self-review" is off (confirmed the same day), for the reason in the
  list above.
- A branch that later gets a branch protection rule becomes deployable to
  `production` too. Keep `main` the only protected branch, or switch the setting
  to *Selected branches and tags* with `main`.
- **Allow administrators to bypass configured protection rules** is on, so an
  administrator can bypass the environment's protection rules. That is the
  owner's own lever, not a path for anyone else.

A second layer is also open: adding
`&& assertion.ref == 'refs/heads/main'` to the provider's attribute condition
would refuse the identity to a branch run even after an approval, and would
limit all four workflows to `main`. It changes a live GCP setting and is the
owner's to make.

| Action | What it runs |
| --- | --- |
| `preflight` | `deploy/apply.sh` (preflight only) |
| `apply` | the preflight, then `CONFIRM=1 deploy/apply.sh` |
| `caddy-preflight` / `caddy-apply` | the same with `CADDY_ONLY=1` |
| `retire-lab-vhosts-preflight` / `retire-lab-vhosts` | the same with `CADDY_RETIRE_HOSTS` set to the OrangeHRM lab's two hostnames, written in `deploy/vm-apply/vm.sh` |
| `host-config-preflight` / `host-config-apply` | the same with `HOST_CONFIG_ONLY=1` |
| `rollback-preflight` / `rollback` | the same with `ROLLBACK=1`: the newest compose backup that differs from the live file, back into service |
| `retire-lab-containers` | `deploy/vm-apply/remote.sh`: `docker compose rm --stop --force` of the lab's three services, volumes kept, never `down` |
| `recreate-legacy-mcp-proving` | `deploy/vm-apply/remote.sh`: checks the bundle and the token are present, validates the repo overlay, keeps the previous one, installs it and recreates that one service |
| `retire-legacy-mcp-proving` | `deploy/vm-apply/remote.sh`: the reverse of the row above. `docker compose rm --stop --force legacy-mcp-proving` with both `-f` files while the overlay is on the VM, or `docker rm --force` of the container carrying the `inflect` project's and the `legacy-mcp-proving` service's compose labels when it is absent or does not interpolate; never `down` or `--remove-orphans`, no `-v`. Only the container goes: the overlay file, the bundle, `LEGACY_MCP_PROVING_TOKEN` and the Caddy vhost stay, so `recreate-legacy-mcp-proving` brings it back. A no-op when no such container exists, and fails if one is left |
| `retire-capacity-recorder` | `deploy/vm-apply/remote.sh`: stops and disables the capacity recorder's timer and removes its units, script and rows (installed by `host-config-apply`) |
| `refresh-env-prod-example` | `deploy/vm-apply/remote.sh`: replaces `/opt/inflect/.env.prod.example`, the VM's copy of the public template, with the repository's, keeping the previous copy root-only; it writes no other file, and prints hashes, never content |
| `retire-tei-embed` | `deploy/vm-apply/remote.sh`: `docker compose rm --stop --force tei-embed`, or, when the live compose file no longer defines it, `docker rm --force` of the container carrying the `inflect` project's and the `tei-embed` service's compose labels; the `inflect_tei-embed-data` volume kept, never `down` or `--remove-orphans`; a no-op when no such container exists, and fails if one is left |
| `retire-tei-rerank` | the same, for the `tei-rerank` service and its `inflect_tei-rerank-data` volume (one function, `retire_tei_service`, carries both) |
| `dsar-erase-preflight` | `deploy/vm-apply/remote.sh`: checks the running app image carries `dist/dsar-erase.mjs`, then `docker compose exec -T app node dist/dsar-erase.mjs --due`: the DSAR erasure's plan for the ONE erasure request the register holds as due, writing nothing but the preflight stamp on that request, and failing unless exactly one is due and the erasure would be admitted (#5940) |
| `dsar-erase` | the same image check, then `--due --check` (the erase's own decision, writing nothing), then — only if it passed — `--due --confirm`: the erasure of that request's subject, which completes the request. Both refuse a request the preflight did not stamp in the last 24 hours. The runbook is `docs/runbooks/dsar-erasure.md` |
| `audit-firm-preflight` | `deploy/vm-apply/remote.sh`: `docker compose exec -T app node dist/audit-firm.mjs`: whether the one organization named in `scripts/audit-firm.ts` can be made an audit firm. Refuses unless it exists, has one member, its owner, and no workspace. Prints its edition, when it was created and the two counts; changes nothing |
| `audit-firm` | the same report, then, only if it passed, the same command with `--confirm`: the organization's edition becomes `AUDIT`, with one row on its audit trail. A firm already set up is left as it is. See `docs/runbooks/infleqt-audit-first-firm.md` |
| `erp-on-preflight` | `deploy/vm-apply/remote.sh`: `docker compose exec -T app node dist/erp-on.mjs`: whether ERP can be switched on for the one workspace named in `scripts/erp-on.ts`. Refuses a workspace with no organization, one of an audit firm, one that switched ERP off for itself, and a plan somebody suspended or ended. Prints states and counts; changes nothing |
| `erp-on` | the same report, then, only if it passed, the same command with `--confirm`: the organization's ERP grant, and the ERP plan where nobody has decided one. ERP opens once `MODULE_PREVIEW_ERP_TENANTS` in the Compose file names the workspace too (`apply`), in either order. To switch it off again, take the workspace out of that variable and run `apply`; the records stay |
| `postgres-refresh-preflight` | `deploy/vm-apply/remote.sh`: the running `postgres` container's image digest (its `RepoDigests`) and the digest `ghcr.io/rodnapamet/postgres-pgvector:16-alpine` names in the registry (`docker buildx imagetools inspect`); pulls nothing, changes nothing |
| `postgres-refresh` | `deploy/vm-apply/remote.sh`: the same report, then, only if the digests differ, `docker compose pull postgres` and `docker compose up -d --no-deps postgres` on the same volume (never `down`, never `-v`); fails unless `postgres` is healthy within 90 s on the digest it pulled. See "Reaching the VM" under the Postgres image |
| `audit-entity-index-preflight` | `deploy/vm-apply/remote.sh` (decision 846): whether `AuditLog_tenantId_entityId_createdAt_idx` exists and is valid, and `AuditLog`'s estimated row count; changes nothing |
| `audit-entity-index` | the same report, then, only if the index is missing or invalid, `CREATE INDEX CONCURRENTLY` on `AuditLog("tenantId", "entityId", "createdAt")` (an invalid leftover dropped CONCURRENTLY first), so no audited write waits on it; fails unless the index ends valid. Run it before the release whose migration adds the index with `IF NOT EXISTS` (the Islestone module's item Activity, A2c): on a database where it has not run, that migration builds the index with a plain CREATE INDEX, which blocks audited writes while it builds |
| `knowledge-backfill-preflight` | `deploy/vm-apply/remote.sh`: `node dist/knowledge-backfill.mjs --all --totals` in a container of its own (`docker compose run --rm --no-deps --pull never` from the `worker` service), because the command and the running worker do not fit in one container's 768 MiB: how many rows of each source (policy versions, controls, saved answers, vault notes, evidence files) the knowledge index does not hold, and for the files the outcome code and day of their last run (`QUEUED` when one is waiting, `NONE_ON_RECORD` when the queue remembers none). One line for the whole deployment, no workspace in it; writes nothing |
| `knowledge-backfill` | the same report, then, only if it was printed, the same command with `--confirm`: one `knowledge-index` job per missing source and one `notes-index` job per workspace with notes missing, files queued for the nightly parser window (00:30 UTC). It removes nothing. See `docs/knowledge-store.md` |
| `prune-images` | `deploy/vm-apply/remote.sh` (#6178): `docker image rm` of each image no container, running or stopped, uses, by its own reference (`repo:tag`, or the id of an untagged image), never `--force` and never `image prune` / `system prune`, so docker refuses one a container took up meanwhile; Docling's image (`ghcr.io/docling-project/docling-serve-cpu`) is kept, because its container exists only in the nightly parser window. It walks `docker images --all`, so images the default listing hides are included: docker refuses one that a used image is built on, and one already removed with the image above it is reported as gone. Prints the disk use before and after and each image's outcome. The `VM check` action `images` lists what it would remove. A removed image is pulled again by the next `up` that names it. Unnamed leftovers are also removed daily by the unnamed-image prune timer; this action is for the named ones |
| `continuous-backup-preflight` | `deploy/continuous-backup/continuous-backup.sh preflight`, through `deploy/vm-apply/remote.sh`: read-only. Whether continuous backup is on, and whether everything it needs holds: Postgres's settings, disk, memory, the bucket key, the bucket's expiry rule and the alert path |
| `continuous-backup-on` | the same preflight, then the switch: two Postgres settings by a reload, a replication slot, and the systemd units. It succeeds only once the first changes, a whole copy of the database and every uploaded file are in the bucket and the alert metric was accepted; otherwise it turns everything off again. Run while on, it repairs. Restarts no service. **Off is the default, and it stays off until this runs** (`docs/disaster-recovery.md`, "Continuous backup") |
| `continuous-backup-off` | stops and removes the units, the receiver, the slot, both settings (by a reload) and its files on the VM. The bucket's objects stay until they expire. Restarts no service |
| `files-copy-preflight` | `deploy/vm-apply/remote.sh`: `node dist/files-to-bucket.mjs copy` in a container of its own (as the knowledge backfill): how many files are on the disk, how many of them the bucket holds with the same size, and how many would be copied. Writes nothing |
| `files-copy` | refuses unless the running `app` and `worker` hold the bucket's settings, then the same report, then the copy: creates what is missing, reads each new object back and compares its SHA-256, overwrites nothing and deletes nothing. At most 15 minutes a run; run it again to go on |
| `files-bucket-on-preflight` | whether new files could go to the bucket: the VM's compose file reads `.env.file-store`, the running app and worker hold the bucket's settings, and `dist/file-store-probe.mjs` passes. Changes nothing |
| `files-bucket-on` | the same, then writes `STORAGE_PROVIDER=s3` into `/opt/inflect/.env.file-store` and runs `docker compose up -d --no-deps --pull never app worker a2a-grpc collab`. It succeeds only once `/api/readyz` says ready with its storage check `ok`, within 3 minutes; otherwise it writes `local` and recreates them again. A run cut off half way is finished by running it again: it asks the running containers which store they use, not only the file. **Off is the default, and it stays off until this runs** |
| `files-bucket-off` | the reverse, at any time: `STORAGE_PROVIDER=local` in the same file and the same recreate. The `S3_*` settings stay, so files in the bucket are still read. It moves nothing back |
| `files-rows-preflight` | how many records could point at the bucket. Refuses while new files go to the disk, from any one of the app's containers. Changes nothing |
| `files-rows` | copies what the disk gained since `files-copy`, then points each record at the bucket where the object has the record's own size and SHA-256. When no record is left it notes the day in `.env.file-store`, once |
| `files-remove-local-preflight` / `files-remove-local` | refused before 30 days after that day, while new files go to the disk, or while a record names a file on it; then reports, and the write deletes each file from the disk after reading both copies and finding them the same |

Every action that writes runs its preflight first in the same run and writes
only if it passed. **A run keeps the commit it was dispatched on**, also when it
is approved days later, so before a write `deploy/vm-apply/assert-current.sh`
compares `deploy/` and `prisma.config.ts` with `main` as it is then, and refuses
when they differ, naming both commits: dispatch a fresh run. The input is a choice, never a command, a path, a host or a
compose argument, so a new action is a pull request. The logs are public:
`apply.sh` runs with `APPLY_PUBLIC_LOG=1`, which lets through only the
resource lines `docker compose` prints, the name of a missing variable, and
error lines from caddy and the ops agent (whose only input is a repository
file), and counts the rest as withheld; the remote script prints names,
states, counts and limits. `tests/guards/vm-apply-workflow.test.ts` holds these
properties, and runs the filters on a stream carrying secret-shaped lines.

**Where files are kept is one line outside the Compose file.** The Compose file
gives the app the bucket's name, address and region, and leaves the name empty
until `S3_ACCESS_KEY_ID` is in `.env.prod`, so applying it changes nothing on a VM
without the key. It never sets `STORAGE_PROVIDER`: `.env.prod` says `local`, and
`.env.file-store`, read after it and absent until `files-bucket-on` runs, may say
`s3`. So the switch is one approved run, not a pull request, and undoing it needs
no merge. Once that file exists, `rollback` refuses a Compose backup that does not
read it, because its containers would have no bucket. The order of the steps, and
what users notice, is in `docs/runbooks/files-bucket.md`;
`tests/guards/files-bucket-switch.test.ts` runs the actions against a fake VM.

**The two DSAR actions take no request id** (owner decision 2026-11-25): an id
input would be the free text the workflow refuses, so they act on the one due
request and refuse otherwise, and the preflight names it for the reviewer to
read before approving `dsar-erase`. The preflight stamps the request it named,
and `dsar-erase` erases only a request stamped in the last 24 hours (third
round), so the approval binds to the request the reviewer read even though the
write selects the due request afresh. Their output is the erasure command's own
lines, which carry ids, statuses, timestamps and counts and start with
`[dsar-erase] `; `dsar_lines` in `remote.sh` lets through exactly those and
counts the rest as withheld, and the command prints a failure from outside the
repository's code as its class and code only.

A compose error line is not simply withheld: both filters (`shape_compose` in
`apply.sh`, `shape` in `remote.sh`, with identical `error_class` and
`error_subject` functions) print it as a fixed class and the container,
service or image it names, and never its text, for example
`Container inflect-postgres-1  error class: no such image`. The classes are
`dependency failed to start`, `container is unhealthy`, `one-shot service
failed`, `no such image`, `manifest unknown`, `pull access denied`, `port is
already allocated`, `no such service`, `invalid env file` and `invalid config`;
any other line carrying an error word is `unclassified`, and a line with none
is counted as withheld. A name is taken only from a resource token (`Container`,
`Network`, `Volume`, `Image`) or a fixed message position, in a narrow character
set. A new class is a pull request to both functions; the test holds them
equal and runs each class on a line compose printed.

**`no such image` under `up -d --dry-run` belongs to the simulation.** The dry
run resolves each image at its registry, so `Image <ref> Pulled` means the
registry answered for that tag, but it downloads nothing, and the simulated
create then inspects the image on the host. A service whose image is new to
the VM therefore reads `Container <name> Error`, class `no such image`, and the
simulation stops there, so the services that wait on it are not simulated. This is what
`VM apply` run 43761627105 printed for postgres on 2026-11-15, after #5719
moved it to `ghcr.io/rodnapamet/postgres-pgvector:16-alpine`, and it reproduces
with compose v5.6.1 against a local daemon. `apply.sh` prints a note when it
sees it. A real `up -d` pulls first. An image the registry does not have fails
at its `Image` line instead, as `manifest unknown` or `pull access denied`. A
recreated service with a healthcheck that dependents wait on is not an
artefact: the dry run reports it `Healthy` and leaves running dependents alone.

## Observability provisioning

The telemetry backend (OTel Collector + Prometheus + Tempo + Grafana) is
packaged as a separate Compose project, to run beside the app on the VM:
`docker compose -f infra/observability/docker-compose.observability.yml up -d`.
It is not part of the canonical set above: `deploy/apply.sh` does not push it
and `deploy/check-drift.sh` does not check it. The repository's record of the
running stack, `infra/alerts/gcp-custom-metrics.yml` (verified 2026-09-24),
lists none of its containers and no `OTEL_*` variable on the app, and
production's alerts are the GCP Cloud Monitoring policies in `infra/alerts/`.
See [`docs/observability/03-prometheus-grafana.md`](observability/03-prometheus-grafana.md#where-it-runs).
The app emits OTLP/HTTP, so pointing it at another backend changes only
`OTEL_EXPORTER_OTLP_ENDPOINT` (and its auth header).
[`docs/observability/01-deployment-topology.md`](observability/01-deployment-topology.md#scale-out-provisioning-beyond-the-single-vm)
describes the two other shapes, a dedicated monitoring VM and a managed
backend. Neither is provisioned, and the repository has no Helm chart or
Terraform module for either.

## Registering a sub-processor

When the operator configures an external service (most commonly the SMTP
provider — SES / SendGrid / Postmark), that provider becomes a
sub-processor and MUST be registered in
[`docs/sub-processors.md`](./sub-processors.md) per the
[change policy](./sub-processor-change-policy.md).
