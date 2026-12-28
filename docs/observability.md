# Observability Guide

## Overview

inflect-compliance uses three observability layers:

| Layer | Technology | Purpose |
|---|---|---|
| **Structured Logging** | Pino | Machine-readable JSON logs with requestId |
| **Distributed Tracing** | OpenTelemetry | Spans for request flows and business operations |
| **Error Reporting** | Sentry | 5xx error capture with safe metadata |

All three are **safe by default** — they do nothing when their environment variables are not set. The application works identically with or without observability enabled.

---

## RequestId Model

Every API request and background job gets a unique identifier:

- **API requests**: `requestId` set in `withApiErrorHandling`, stored in AsyncLocalStorage (ALS)
- **Background jobs**: `jobRunId` set by `runJob()`, stored in ALS as `requestId`

The ID propagates automatically to:
- All Pino log lines (`requestId` field)
- OTel span attributes (`request.id`)
- Sentry error tags (`requestId`)

**No manual propagation needed.** Any code running within the request/job context automatically inherits the ID via AsyncLocalStorage.

**Outside a request, the ID is the process name.** The production VM's log
agent ships a container line to Cloud Logging only when its text contains
`requestId`, so a line without one never leaves the host. `log()` stamps
`'unknown'` outside a request, and the worker and the scheduler build their
loggers with `createProcessLogger` (`src/lib/observability/process-logger.ts`),
which stamps the process name on every line (#5022). No other `pino()` call is
allowed (`tests/unit/observability/process-logger.test.ts`). The edge
middleware's page-load and navigation lines carry the request's id too.

**A refused request is a warning.** `withApiErrorHandling` logs a 4xx at `warn`
and only a 5xx at `error` (owner decision, 2026-11-10), so an error line means
a server failure rather than a correct refusal. Every failure still counts in
the request-error metric, Sentry captures 5xx only, and a denial still writes
its `AUTHZ_DENIED` audit row.

---

## Log Field Schema

All logs produced by the structured logger include:

| Field | Source | Always Present |
|---|---|---|
| `level` | Pino | ✅ |
| `time` | Pino | ✅ |
| `msg` | Developer | ✅ |
| `requestId` | ALS auto-enrich | ✅ (in request/job context) |
| `tenantId` | ALS auto-enrich | When available |
| `component` | Developer | ✅ Convention |
| `route` | ALS auto-enrich | ✅ (in request context) |

A value that works as a link credential is recorded as `[token]` in `route`, in the
span and metric `http.route`, and in URLs sent to Sentry. A new route with a
`[token]` segment registers its parent in `CAPABILITY_PARENTS`
(`src/lib/observability/vital-route.ts`).

### Component Convention

| Value | Meaning |
|---|---|
| `api` | Route handler lifecycle (start/end/error) |
| `sso` | SSO identity linking, config, enforcement |
| `mfa` | MFA challenge verification |
| `onboarding` | Onboarding wizard lifecycle |
| `report` | Report generation |
| `file` | File download |
| `job` | Background job execution |

### Redacted Fields

Pino is configured to redact these paths in log objects:

```
authorization, cookie, password, secret, token, mfaCode,
clientSecret, accessToken, refreshToken, idToken, privateKey, totpSecret,
externalUserId, distinguishedName, userPrincipalName, sAMAccountName,
req.headers.authorization, req.headers.cookie
```

The first group is credentials. The second is **directory identifiers**, which
are not credentials — and that is why they were missing: the list was "things
that authenticate", and an objectGUID or a bind DN does not authenticate
anything. It identifies a person, in a line that carries no RLS, no tenant scope
and no retention policy.

**A redacted key is not a redacted line.** Pino matches a bare key at the ROOT
level only, and it does not reach inside a string — so a field like
`error: "Entra refused to disable account <guid>"` still carries the identifier
next to the key that was scrubbed. Any log line whose `error` field can hold a
directory provider's message must pass it through
`redactDirectoryIdentifiers` from `@/lib/security/redact-directory-identifiers`
first. Adding the key alone makes the line *look* sanitised, which is worse than
leaving it visibly unsanitised, because nobody reads it twice.

The same limit is why the worker no longer logs a job's payload. A payload
nested under one key put every redacted name out of pino's reach, and four job
payload fields are free-form records, so no list of names could bound them.
The worker logs `jobPayloadLogFields(payload)` instead
(`src/lib/observability/job-payload-log.ts`, #5635): the payload's top-level
key names, plus the values of an allowlist of opaque ids
(`LOGGABLE_PAYLOAD_KEYS`: `tenantId`, `provider`, `connectionId`, `agentId`,
`runId`, `ruleId`), flat at the root of the line. Adding a key there is a
decision about what reaches centralised logs.

Route labels are the third case. A public link opens its page by its address,
so the secret in that address is written nowhere. `CAPABILITY_PARENTS` in
`src/lib/observability/vital-route.ts` is the one list of link paths (audit
shares, invitations, organization invitations, bookings, quote documents and
trust downloads, pages and APIs), and `maskCapabilitySegments` replaces the
secret with `[token]`. Everything that records a request asks it:

- the API wrapper, once, before it opens the request context, so the log line,
  the span, the metric label and the error report share that one name;
- the page-load and navigation lines and the web-vitals beacon, through
  `normalizeVitalRoute`;
- `urlRedactingSpanProcessor`, which runs before the exporter, for the spans
  the framework and an outgoing request make;
- the error-report hooks in `sentry.ts`;
- the content-security-policy reports, which name the page they came from.

The last three hold a whole URL, so they ask `redactUrl` (`redact-url.ts`),
which also redacts the parameters that carry a secret.

A new public link path is added to that list.
`tests/unit/observability/link-secrets-never-recorded.test.ts` finds the public
routes on disk and fails for one that is missing.

`redactDirectoryIdentifiers` is shared with the leaver notification path deliberately. The rule
is the same in both places, and a log is the weaker surface, not the stronger
one: an email at least has a named recipient and a retention story.

---

## Tracing Setup

### Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `OTEL_ENABLED` | `false` | Master switch — must be `true` to activate |
| `OTEL_SERVICE_NAME` | `inflect-compliance` | Service name in traces |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | OTLP HTTP endpoint |

### How It Works

1. `src/instrumentation.ts` — Next.js `register()` hook calls `initTelemetry()` on server startup
2. `initTelemetry()` creates a `NodeTracerProvider` with `BatchSpanProcessor` → OTLP HTTP exporter
3. `withApiErrorHandling` creates a root span for every API request
4. `traceUsecase(name, ctx, fn)` creates child spans for business operations
5. `traceOperation(name, attrs, fn)` creates spans for generic operations
6. `src/lib/agentic/gen-ai-spans.ts` creates the spans of an agent's work (next section)

### The spans of an agent's work

Every engine that runs an agent (Tool Runner, Managed Agents, Flue) and the
in-app assistant opens the same three spans, under the names of OpenTelemetry's
conventions for generative AI:

| Span | One for each | Attributes beside `gen_ai.operation.name` |
|---|---|---|
| `invoke_agent` | segment of a run, sub-agent, or turn of the assistant | `gen_ai.provider.name`, `gen_ai.agent.id`, `gen_ai.conversation.id` |
| `chat <model>` | call to a model | `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.conversation.id` |
| `execute_tool <tool>` | call of a tool | `gen_ai.tool.name`, `gen_ai.conversation.id` |

- **That is the whole list, and none of it is text.** `gen_ai.conversation.id` is
  the run's id, which `WorkflowRun` has, so what was said is looked up there, by
  somebody who may read it. No prompt, answer, argument, result, error message,
  name of a workspace, a person or an agent is on these spans.
  `tests/guards/flue-telemetry-carries-no-content.test.ts` pins the list, and
  that no other agent code opens a span. Do not use `traceOperation` for such
  work: it records an event with the frames of the error's stack, and takes any
  attribute it is given.
- **How it ended** is the span's status: OK; ERROR, with the error's class in
  `error.type` (`_OTHER` where there is no class); or no status, where the run
  was stopped, aborted or ran into a limit while the span was open.
- **Input tokens** count what was read from and written to a cache too, as the
  convention asks. What a run costs is in the decision log, not here.
- **No agent id** on a sub-agent's span and on the assistant's: neither is a
  registered agent. The assistant has no run either.
- **A module's question to a model** ([module-questions.md](module-questions.md)) is one
  `chat` span alone, with no run and no agent.
- **Managed Agents** runs the model at Anthropic, so its `chat` spans are drawn
  from the session's events. A call read back after a reconnect has its tokens
  and no duration. The SDK's own spans of the session's HTTP calls
  (`anthropic.*`, no content) stand beside them; for every other client they are
  off, because they would count each call twice.
- **Flue** keeps its `flue.*` attributes on the same spans, and has three spans
  of its own around them (`flue.submission`, `flue.task`, `flue.coordinator`).

A span AROUND the work, such as the worker's `execute <job>` (`job-trace.ts`), is
like every other span: an error that escapes an engine leaves its class, its code
and its frames there (next section).

### What a span says of an error

The error's class, its code and the frames of its stack, and never its message,
which can hold what a person or a record said (`src/lib/observability/span-error.ts`):

- `recordSpanError` is how our own code marks a span as failed. The status says the
  code, or the class where there is no code, and the event holds the class and the
  frames. A guard (`tests/unit/observability-guards.test.ts`) keeps every other call of
  `recordException` out of `src/`.
- `withoutErrorMessages` stands round the exporter for the spans of others. Next.js
  opens spans of its own and writes the message and the whole stack of an error on
  them; both are taken out before anything leaves the process, and a status that is
  not a code or a class becomes the class or is left out.

The message is in the log line of the same failure, where the redaction above
applies. The request's or the job's id leads from the trace to it.

### Backend Compatibility

OTLP HTTP export works with: **Jaeger**, **Grafana Tempo**, **Datadog**, **Honeycomb**, **Elastic APM**, **AWS X-Ray (via collector)**.

### Local Development

```bash
# Run Jaeger all-in-one for local trace viewing:
docker run -d --name jaeger \
  -p 16686:16686 \
  -p 4318:4318 \
  jaegertracing/all-in-one:latest

# Enable tracing:
OTEL_ENABLED=true npm run dev

# View traces at http://localhost:16686
```

---

## Error Reporting Setup

### Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `SENTRY_DSN` | — | Sentry project DSN (noop if missing) |
| `SENTRY_ENVIRONMENT` | `NODE_ENV` | Environment tag |
| `SENTRY_TRACES_SAMPLE_RATE` | `0` | Performance monitoring (0 = rely on OTel) |

### What Gets Captured

- **Only 5xx errors** — all 4xx errors are intentionally skipped
- **Server-side**: Captured in `withApiErrorHandling` catch block
- **Client-side**: Captured in `error.tsx` and `global-error.tsx` error boundaries

### What Gets Redacted (beforeSend)

- Authorization headers → `[Filtered]`
- Cookie headers → `[Filtered]`
- Request bodies → `[Filtered]`
- URL query strings → `[Filtered]`
- Sensitive URL parameters (token, secret, password, key, code, session) → `[Redacted]`

### Ignored Errors

- `NEXT_REDIRECT` / `NEXT_NOT_FOUND` — Next.js navigation signals
- `DYNAMIC_SERVER_USAGE` — Next.js build artifact
- `ResizeObserver loop` — Browser noise

---

## Local / Dev vs Production

| Aspect | Development | Production |
|---|---|---|
| **Log format** | Pretty-printed (pino-pretty) | JSON |
| **Log level** | `debug` | `info` (via `LOG_LEVEL`) |
| **OTel** | Off unless `OTEL_ENABLED=true` | On with collector endpoint |
| **Sentry** | Off unless `SENTRY_DSN` set | On with project DSN |
| **Email** | Console sink | Real mailer |

---

## Diagnostics Endpoint

`GET /api/admin/diagnostics` — authenticated by the **platform key**
(`X-Platform-Admin-Key`, the same credential as the other `/api/admin` routes),
not by a tenant role. The payload is server-wide and has no tenant dimension,
so a tenant ADMIN is not the right authority for it. Returns:

```json
{
  "service": { "name": "…", "version": "…", "environment": "…", "uptimeSeconds": 42 },
  "observability": { "otelEnabled": true, "sentryConfigured": true, "logLevel": "info" },
  "runtime": { "nodeVersion": "v20.x", "memoryUsageMB": 128 }
}
```

Returns `503` when `PLATFORM_ADMIN_API_KEY` is unset on the deployment and
`401` when the supplied key does not match — the two are kept distinct so an
operator is not sent to rotate a credential that was never configured.

---

## Maintenance Guide

### Adding observability to a new usecase

```typescript
import { logger } from '@/lib/observability/logger';
import { traceUsecase } from '@/lib/observability/tracing';

export async function myNewUsecase(ctx: RequestContext) {
    logger.info('my operation started', { component: 'my-module' });

    return traceUsecase('my-module.operation', ctx, async () => {
        // ... business logic ...
        logger.info('my operation completed', { component: 'my-module', resultCount: 42 });
        return result;
    });
}
```

### Adding observability to a new background job

```typescript
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';

export async function myNewJob() {
    return runJob('my-job-name', async () => {
        logger.info('processing items', { component: 'job', count: 100 });
        // ... job logic ...
        return { processed: 100 };
    });
}
```

### Console.log Policy

- **Forbidden** in `src/app-layer/` and `src/app/api/` — use `logger.*` instead
- **Allowed** in infrastructure modules (`src/lib/`) with allowlist (mailer dev sink, rate-limit, CSP, Prisma audit middleware)
- **Enforced** by regression guard test: `observability-guards.test.ts`

---

## SLOs, Dashboards & Alerting

The observability stack's files are in `infra/observability/`. That stack is
not recorded as running in production; production's alerts are the GCP Cloud
Monitoring policies in `infra/alerts/` (see
[`observability/03-prometheus-grafana.md`](observability/03-prometheus-grafana.md)).

| Resource | Path | Purpose |
|---|---|---|
| **SLO Definitions** | [`docs/slos.md`](slos.md) | Availability, latency, error rate, health check SLOs |
| **Grafana Dashboards** | `infra/observability/grafana/dashboards/` | API (RED), jobs and queues, business KPIs, stack health |
| **Alert Rules** | `infra/observability/grafana/provisioning/alerting/alert-rules.yml` | Grafana-managed alert rules over Prometheus queries, in five groups (#5238) |
| **OTel Collector** | `infra/otel-collector/config.yml` | Collector config (app → Prometheus + traces) |

See `infra/README.md` for deployment instructions and complete metrics inventory.

---

## Health Probes

The application exposes three health endpoints:

| Endpoint | Purpose | Dependencies | Auth |
|---|---|---|---|
| `GET /api/livez` | Liveness probe — is the process alive? | None | Public |
| `GET /api/readyz` | Readiness probe — can the process accept traffic? | Postgres, Redis | Public |
| `GET /api/health` | **Deprecated** — same as readyz, kept for backward compat | Postgres | Public |

### Kubernetes / Docker configuration

```yaml
# Kubernetes pod spec:
livenessProbe:
  httpGet:
    path: /api/livez
    port: 3000
  initialDelaySeconds: 5
  periodSeconds: 10
readinessProbe:
  httpGet:
    path: /api/readyz
    port: 3000
  initialDelaySeconds: 10
  periodSeconds: 15
```

### When readyz fails

`/api/readyz` returns HTTP 503 with a JSON body describing which dependency is down:
```json
{
  "status": "not_ready",
  "checks": {
    "database": { "status": "error", "error": "Connection refused" },
    "redis": { "status": "ok", "latencyMs": 2 }
  }
}
```

---

## Operational Runbook

### Simulating dependency failures

```bash
# 1. Simulate database outage (readyz should return 503):
docker stop inflect-postgres
curl -s http://localhost:3000/api/readyz | jq .
#   → { "status": "not_ready", "checks": { "database": { "status": "error" } } }

# 2. Simulate Redis outage:
docker stop inflect-redis
curl -s http://localhost:3000/api/readyz | jq .
#   → livez still returns 200, readyz returns 503

# 3. Verify livez is unaffected:
curl -s http://localhost:3000/api/livez | jq .
#   → { "status": "alive" }
```

### Generating error spikes (alert validation)

```bash
# Send 100 requests to a non-existent route (generates 404s — NOT 5xx):
for i in $(seq 1 100); do curl -s -o /dev/null http://localhost:3000/api/nonexistent; done

# Send requests that will 500 (e.g. malformed payload to a POST endpoint):
for i in $(seq 1 50); do
  curl -s -X POST http://localhost:3000/api/t/test/controls \
    -H "Content-Type: application/json" -d '{"invalid": true}' > /dev/null
done
# Check the error rate panel in Grafana — should spike above 1%
```

### Verifying dashboard panels with real data

```bash
OTEL_ENABLED=true npm run dev

# Generate traffic with varied latency:
for i in $(seq 1 20); do curl -s http://localhost:3000/api/livez > /dev/null; done

# Open Grafana → "Inflect — API Overview (RED)" (inflect-api-overview)
# Verify panels show data:
#   ✓ API request rate should show > 0 req/s
#   ✓ Latency percentiles should show p95 / p99 / mean lines
```

### Verifying job metrics

```bash
# Run the health-check job:
npx ts-node -e "
  require('./src/app-layer/jobs/executor-registry');
  const { executorRegistry } = require('./src/app-layer/jobs/executor-registry');
  executorRegistry.execute('health-check', { enqueuedAt: new Date().toISOString() })
    .then(r => console.log(JSON.stringify(r, null, 2)));
"
# Job Execution Rate panel should show a success tick for 'health-check'
```
