# Load tests (k6)

Closes GAP-11. The three scenarios in this directory exercise our
highest-traffic authenticated paths against documented SLOs.

> **Read [`docs/slos.md`](../../docs/slos.md) first** — that doc owns
> the performance targets. Each k6 metric here maps to one of the four
> SLOs defined there; the threshold tables below are the *load-test
> regression gates* (looser than the production SLOs by a calibrated
> margin) not the SLOs themselves. The "Load-Test Validation of SLOs"
> section in `docs/slos.md` is the canonical reference for: the
> scenario→SLO mapping, why the k6 thresholds are looser than
> production, and the operating procedure when a smoke or baseline
> fails.

## Scenarios

| File              | What it measures                                                            |
| ----------------- | --------------------------------------------------------------------------- |
| `auth.js`         | Cold-start NextAuth credentials login throughput + p95 latency.             |
| `lists.js`        | Steady-state authenticated list reads (controls / risks / evidence).        |
| `mutations.js`    | Authenticated mutations: control creation + multipart evidence upload.      |

- `auth.js` opens a fresh cookie jar per iteration so every iteration is
  a real cold login (csrf → callback/credentials → session).
- `lists.js` logs in once per VU and reuses the per-VU jar (it sets
  `noCookiesReset`, because k6 otherwise empties the jar at the start of
  every iteration and the VU is signed out) so we measure
  the list-read path, not the auth path again.
- `mutations.js` does a single global login in `setup()` and shares the
  session cookie across all VUs via the data channel; bcrypt is paid
  once, the iteration loop is purely write-path work. Every created
  row carries a `[loadtest-<runId>-vu<N>-it<M>]` tag prefix so cleanup
  is straightforward (see [Cleanup after local runs](#cleanup-after-local-runs)).

## Prerequisites

### Install k6

k6 is a Go binary, not an npm package. Pick one:

```bash
# macOS
brew install k6

# Debian / Ubuntu
sudo gpg -k && sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt update && sudo apt install k6

# No-install — static binary
curl -sSL https://github.com/grafana/k6/releases/download/v0.55.0/k6-v0.55.0-linux-amd64.tar.gz | tar xz
./k6-v0.55.0-linux-amd64/k6 version
```

CI installs k6 via `grafana/setup-k6-action` — see
`.github/workflows/load-test.yml`.

### Bring up a target server

The scripts default to `http://localhost:3006` (the port `npm start`
uses with the production build, matching Playwright's E2E config).

```bash
# Reset the DB to known seed state (4 controls, 4 risks, etc.)
npm run db:reset

# Start the server with the load-test escape hatches enabled.
# AUTH_TEST_MODE=1 disables the progressive lockout policy (3/5/10
# fail tiers) so bcrypt can stay the bottleneck.
# RATE_LIMIT_ENABLED=0 disables the API rate-limit middleware so
# endpoint latency reflects the auth + DB path, not the limiter.
AUTH_TEST_MODE=1 RATE_LIMIT_ENABLED=0 PORT=3006 npm start
```

Wait until `curl -fsS http://localhost:3006/api/health` returns 200.

## Running the baselines

The standard 50 / 100 / 200 VU runs:

```bash
# auth scenario
npm run load:auth:50
npm run load:auth:100
npm run load:auth:200

# list scenario
npm run load:lists:50
npm run load:lists:100
npm run load:lists:200

# mutation scenario
npm run load:mutations:50
npm run load:mutations:100
npm run load:mutations:200

# CI smoke profile (10 VUs, 30s — same shape PR CI runs)
npm run load:mutations:smoke

# quick sanity check (5 VUs, 30s, auth + lists)
npm run load:smoke
```

Or directly:

```bash
k6 run -e VUS=100 -e DURATION=2m tests/load/auth.js
k6 run -e VUS=100 -e DURATION=2m tests/load/lists.js
```

Override host or credentials:

```bash
k6 run \
  -e BASE_URL=https://staging.example.com \
  -e LOAD_TEST_EMAIL=loadtest@example.com \
  -e LOAD_TEST_PASSWORD='…' \
  -e LOAD_TEST_TENANT=loadtest-corp \
  -e VUS=200 -e DURATION=2m \
  tests/load/lists.js
```

## Thresholds

A run **fails** (non-zero exit) if any of these are crossed.

### `auth.js`

| Metric                                | Budget          | Why                                         |
| ------------------------------------- | --------------- | ------------------------------------------- |
| `http_req_failed{step:csrf}`          | `rate < 1%`     | CSRF is a flat read; should never 5xx.      |
| `http_req_failed{step:login}`         | `rate < 1%`     | Login SLO ceiling.                          |
| `http_req_failed{step:session}`       | `rate < 1%`     | Session check must be reliable.             |
| `http_req_duration{step:csrf}`        | `p95 < 500ms`   | Flat read.                                  |
| `http_req_duration{step:login}`       | `p95 < 1500ms`  | Bcrypt bound — wider budget.                |
| `http_req_duration{step:login}`       | `p99 < 3000ms`  | Tail latency under contention.              |
| `http_req_duration{step:session}`     | `p95 < 500ms`   | JWT verify only.                            |
| `auth_full_login_ms`                  | `p95 < 2000ms`  | E2E login transaction.                      |
| `auth_full_login_ms`                  | `p99 < 4000ms`  | Tail latency for the full transaction.      |
| `checks{probe:csrf}`                  | `rate > 99%`    |                                             |
| `checks{probe:login}`                 | `rate > 99%`    |                                             |
| `checks{probe:session}`               | `rate > 99%`    |                                             |

### `mutations.js`

| Metric                                       | Budget          | Why                                  |
| -------------------------------------------- | --------------- | ------------------------------------ |
| `http_req_failed{op:create_control}`         | `rate < 20%`    | Catches "everything is failing".     |
| `http_req_failed{op:upload_evidence}`        | `rate < 20%`    |                                      |
| `http_req_duration{op:create_control}`       | `p95 < 5000ms`  | One INSERT + audit log.              |
| `http_req_duration{op:create_control}`       | `p99 < 8000ms`  |                                      |
| `http_req_duration{op:upload_evidence}`      | `p95 < 5000ms`  | File write + 2 INSERTs + audit.      |
| `http_req_duration{op:upload_evidence}`      | `p99 < 8000ms`  |                                      |
| `mutation_loop_ms`                           | `p95 < 8000ms`  | Full create+upload+sleep loop.       |
| `checks{probe:create_control}`               | `rate > 80%`    |                                      |
| `checks{probe:upload_evidence}`              | `rate > 80%`    |                                      |

Mutation thresholds are slightly looser than read thresholds because
RLS + audit + encryption add real variance, and the smoke profile
(10 VUs × 30s) yields ~200 samples per op — a single retry can move
the rate noticeably.

### `lists.js`

| Metric                                       | Budget          | Why                                  |
| -------------------------------------------- | --------------- | ------------------------------------ |
| `http_req_failed{type:list}`                 | `rate < 1%`     | Read-path error budget.              |
| `http_req_duration{endpoint:controls}`       | `p95 < 800ms`   | Paginated list w/ auth + RLS.        |
| `http_req_duration{endpoint:controls}`       | `p99 < 2000ms`  |                                      |
| `http_req_duration{endpoint:risks}`          | `p95 < 800ms`   |                                      |
| `http_req_duration{endpoint:risks}`          | `p99 < 2000ms`  |                                      |
| `http_req_duration{endpoint:evidence}`       | `p95 < 800ms`   |                                      |
| `http_req_duration{endpoint:evidence}`       | `p99 < 2000ms`  |                                      |
| `list_success_rate`                          | `rate > 99%`    | Aggregate.                           |
| `checks{probe:controls}`                     | `rate > 99%`    |                                      |
| `checks{probe:risks}`                        | `rate > 99%`    |                                      |
| `checks{probe:evidence}`                     | `rate > 99%`    |                                      |
| `http_req_failed{step:login}`                | `rate < 5%`     | Once-per-VU warm-up; 5% is generous. |

These are starting budgets calibrated for the seed dataset (~4 controls,
~4 risks). When running against a heavier seed or a populated tenant
expect the list p95 to drift up — re-baseline before tightening.

> **Dev server vs production build.** The thresholds are calibrated
> for `npm start` against a production build (the same shape CI runs).
> If you point the scripts at `npm run dev` you'll see p95 latency
> 5-10× higher because Next.js compiles each route on its first hit;
> that's a property of dev mode, not a regression. For a sanity-only
> smoke against the dev server, expect threshold breaches on
> `http_req_duration{*}` while every check still passes (200 OK,
> JSON shape valid). The error shape will look like:
> `error msg="thresholds on metrics 'http_req_duration{...}' have
> been crossed"` — that's the SUT, not the script.

## Cleanup after local runs

`mutations.js` writes real rows. Every one is tagged with
`[loadtest-<runId>-...]` in the title/name field so you can identify
and bulk-delete them.

In CI this is a non-issue — the postgres service container is
recreated per workflow run, so tagged rows never accumulate across
runs. For repeated local runs, either:

```bash
# Clean reset (also reseeds — slow but bullet-proof):
npm run db:reset

# Or surgical delete via raw SQL (skip Prisma's soft-delete middleware
# which would only set deletedAt):
psql "$DATABASE_URL" <<'SQL'
DELETE FROM "Evidence"   WHERE title LIKE '[loadtest-%';
DELETE FROM "Control"    WHERE name  LIKE '[loadtest-%';
DELETE FROM "FileRecord" WHERE "pathKey" LIKE '%loadtest-%';
SQL
```

`/controls/[id]` and `/evidence/[id]` don't expose HTTP DELETE
handlers (and `/purge` requires `deletedAt` first), so HTTP-only
cleanup isn't possible. The SQL above is the supported path.

## The project module

`pm-list.js`, `pm-board.js`, `pm-search.js` and `pm-writes.js` ask what several
people at work in the project module (Islestone) ask at once: lists of work items,
a board with all its columns, the search box, and new items that are edited and
moved. The nightly `PM perf` workflow times the same things for one person at a
time and enforces their budgets (`scripts/pm-perf/`); these say whether they hold
with ten, and it runs them after that, for a minute each.

They have a seed of their own, and it is the only thing they work on: 10,000 work
items in each of two workspaces, with one account that signs in.

```bash
export MODULE_PREVIEW_PM_TENANTS=pm-perf-10k,pm-perf-10k-sib
npm run seed:pm-scale -- --shape 10k          # into the empty database of DATABASE_URL
PM_FILES=1 AUTH_TEST_MODE=1 RATE_LIMIT_ENABLED=0 PORT=3006 npm start
npm run load:pm:list                          # and :board, :search, :writes
```

**Never at production.** `pm-writes.js` makes work items and removes none, so run it
on a database you will drop. The scripts refuse any host but this machine's own
unless it is named twice, in `BASE_URL` and in `PM_LOAD_HOST`, and they take no
account but the seed's.

| Script         | One turn of one person                                                            | Limits at 10,000 items (`p95`)                                   |
| -------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `pm-list.js`   | One of four lists: a project's, by due date, by a custom field, with words        | 250 ms, 375 ms, 438 ms, 338 ms                                   |
| `pm-board.js`  | The board's page, then the first cards of every column in one request             | 625 ms for the columns, and for the page with them (`pm_board_load`) |
| `pm-search.js` | Work items and files for a word, in English or Bulgarian                          | 313 ms each                                                      |
| `pm-writes.js` | A new item, its title changed, moved to another column, put beside another        | 500 ms each                                                      |

A limit is the budget in `scripts/pm-perf/budgets.json` with that file's tolerance of
a quarter, read when the script starts, so there is one place to change it. Beside
it, under 1% of requests may fail, and over 99% of answers must hold what was asked
for: a signed-out or empty answer is quick, and no measurement.

| env                | default | what it does                                             |
| ------------------ | ------- | -------------------------------------------------------- |
| `PM_LOAD_SHAPE`    | `10k`   | The seed behind the server, `10k` or `100k`              |
| `PM_LOAD_HOST`     | none    | The host of `BASE_URL`, when it is not this machine      |
| `VUS`              | `10`    | People at once                                           |
| `THINK_SECONDS`    | `1`     | How long each waits between turns                        |
| `DURATION`, `RAMP_UP`, `RAMP_DOWN` | `2m`, `15s`, `5s` | As above                       |

### A launch day

What all customers together may ask on the first day is another question: many small
workspaces, and people who look at what they open. `scripts/pm-perf/launch.mjs` asks it
without k6, because each of its people also keeps the stream open that tells a page of
changes. It needs a seed of its own, the shape `launch`.

```bash
export MODULE_PREVIEW_PM_TENANTS=$(seq -s, -f 'pm-perf-launch-%g' 1 50)
npm run seed:pm-scale -- --shape launch --workspaces 50
PM_FILES=1 AUTH_TEST_MODE=1 RATE_LIMIT_ENABLED=0 PORT=3006 npm start
npm run perf:pm-launch -- --base-url http://localhost:3006 --workspaces 50 --people 200
```

Every Sunday `PM launch load` (`.github/workflows/pm-launch-load.yml`) runs it. What they
do and how long they may wait stands in `scripts/pm-perf/launch-lib.mjs`.

## Result artifacts

Each run writes a JSON summary to `tests/load/results/`:

- `auth-summary.json`
- `lists-summary.json`
- `mutations-summary.json`
- `pm-list-summary.json`, `pm-board-summary.json`, `pm-search-summary.json`,
  `pm-writes-summary.json`

The directory is gitignored; the CI workflow uploads it as an artifact.

## Configuration knobs

| env / flag              | default                  | what it does                                     |
| ----------------------- | ------------------------ | ------------------------------------------------ |
| `BASE_URL`              | `http://localhost:3006`  | Target host.                                     |
| `LOAD_TEST_EMAIL`       | `admin@acme.com`         | Login email.                                     |
| `LOAD_TEST_PASSWORD`    | _(see `prisma/seed.ts`)_ | Login password — matches the seeded demo users.  |
| `LOAD_TEST_TENANT`      | `acme-corp`              | Tenant slug for `/api/t/<slug>/…`.               |
| `VUS`                   | `50`                     | Target concurrency.                              |
| `DURATION`              | `2m`                     | Steady-state duration.                           |
| `RAMP_UP`               | `30s`                    | 0 → VUS ramp.                                    |
| `RAMP_DOWN`             | `15s`                    | VUS → 0 ramp.                                    |
| `RUN_ID`                | `local-<timestamp>`      | Tag prefix on `mutations.js` rows for cleanup.   |

## Adding a new scenario

1. Drop `tests/load/<name>.js`. Reuse `lib/config.js` and `lib/auth.js`.
2. Define a single scenario in `options.scenarios` with `executor:
   'ramping-vus'` and the same stage shape (`rampUp`, `duration`,
   `rampDown`) so the suite stays consistent.
3. Add real thresholds. **No script ships without thresholds** — a
   "load test" with no pass/fail gates is just a benchmark, not a
   regression detector.
4. Add a `load:<name>` script to `package.json` mirroring the existing
   `load:auth` / `load:lists` entries.
5. Add it to the `scenario` choice list in
   `.github/workflows/load-test.yml`.

## Why these scenarios

GAP-11 called out `auth` and `lists` as the highest-leverage starting
points: every authenticated user hits both on every session. The auth
scenario gates regressions in the credentials path (most common
production load: thundering-herd login at the start of the workday).
The lists scenario gates regressions in the three highest-traffic
read endpoints.

The mutations scenario closes the second half of GAP-11 — control
creation and multipart evidence upload are the two write paths most
likely to introduce a latency cliff (RLS, audit trail, encryption,
storage). It runs at three scales (50/100/200 VUs) for full baselines
plus the **10 VUs × 30s smoke profile that PR CI executes on every
pull request** via the `Load Smoke (k6)` job in
`.github/workflows/ci.yml`. The smoke profile is sized to fit a PR
budget (~5 min job total) while still producing ~200 samples per op —
enough for p95 to be meaningful and catch obvious regressions before
merge without being flaky.

For the full SLO framing — which production SLO each k6 metric
validates, why the k6 budgets are deliberately looser than the
production p95 < 500ms target, what to do when a CI smoke or full
baseline breaches a threshold — see the **Load-Test Validation of
SLOs** section in [`docs/slos.md`](../../docs/slos.md).
