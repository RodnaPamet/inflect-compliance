# API Rate Limiting

Inflect Compliance has **three distinct rate-limit tiers**, each scoped
to a different traffic class, `/api/mcp` replaces the mutation tier
with a pair of budgets of its own (see *The MCP endpoint*), and inbound
provider webhooks have a ceiling of their own (see *Inbound webhooks*). None of
them share a budget — a runaway
script that exhausts the read tier can still log in, and a credential
spray attack does not consume the read budget for legitimate users.

## Tiers

| Tier | Preset | Budget | Applied at | Key shape |
|------|--------|--------|------------|-----------|
| **Auth** | tiered (10/30/60 per min) | 10/min for sign-in callbacks; 30/min for session probes; 60/min for `/csrf` and `/providers` | Edge middleware | `(IP, ua-hash)`, behind a per-`(IP)` ceiling of ten times each number — see *Bucketing* below |
| **Mutation** | `API_MUTATION_LIMIT` | 60 per minute | Node route handlers via `withApiErrorHandling` | `(IP, userId)` |
| **A2A gRPC** (the `a2a-grpc` service) | the mutation preset | 60 calls per minute | The gRPC listener, before a call is decoded | `(IP)` — see *The A2A doors* below |
| **A2A HTTP+JSON reads** (`GET /api/a2a/<tenant>/rest/...`) | the read preset | 120 per minute | Node route handler | `(IP)` — see *The A2A doors* below |
| **Read** | `API_READ_LIMIT` | 120 per minute | Edge middleware | `(IP, userId, tenantSlug)` for a browser session; **`(IP, key-digest)` plus a shared `(IP)` bucket for an `iflk_` API-key request** — see *API-key callers* below |
| **MCP** (`/api/mcp` only, in place of the mutation tier) | `MCP_PER_KEY_LIMIT` + `MCP_IP_CEILING_LIMIT` | 60 JSON-RPC messages per minute per key; 600 requests per minute per IP | Node route handler | `(apiKeyId)` after authentication; `(IP)` before it — see *The MCP endpoint* below |
| **Reads together** (`GET /api/t/<slug>/pm/together`, beside the read tier) | `PM_READS_TOGETHER_LIMIT` | 600 reads per minute, charged by the number of reads a request carries | Node route handler | `(IP, tenantId, userId)` — see *Several reads in one request* below |
| **Webhook** (inbound provider webhooks, which the mutation tier does not wrap) | `WEBHOOK_INBOUND_LIMIT` | 600 per minute per IP | Node route handler, before the body is read | `(scope, IP)` — see *Inbound webhooks* below |

All numbers are sized for normal interactive use — a real user filling
forms or paginating lists is well below every threshold. Scripts and
tests that need higher throughput should use a dedicated API key with
its own rate plan (future work) rather than share the interactive
budget.

## Where each tier lives

| Tier | Source of truth (preset) | Enforcement module | Storage |
|------|--------------------------|--------------------|---------|
| Auth | `src/lib/rate-limit/authRateLimit.ts` | same file | Upstash + memory fallback |
| Mutation | `src/lib/security/rate-limit.ts` (`API_MUTATION_LIMIT`) | `src/lib/security/rate-limit-middleware.ts::withRateLimit` | in-process Map (Node runtime) |
| A2A gRPC | `src/lib/security/rate-limit.ts` (the mutation preset) | `src/lib/agentic/a2a/grpc-server.ts` | in-process Map (the `a2a-grpc` process) |
| A2A HTTP+JSON reads | `src/lib/security/rate-limit.ts` (the read preset) | `src/app/api/a2a/[tenantSlug]/rest/[...path]/route.ts` via `enforceRateLimit` | in-process Map (Node runtime) |
| Read | `src/lib/security/rate-limit.ts` (`API_READ_LIMIT`) | `src/lib/rate-limit/apiReadRateLimit.ts` | Upstash + memory fallback |
| MCP | `src/lib/security/rate-limit.ts` (`MCP_PER_KEY_LIMIT`, `MCP_IP_CEILING_LIMIT`) | `src/app/api/mcp/route.ts` via `enforceApiKeyRateLimit` and `withApiErrorHandling` | in-process Map (Node runtime) |
| Reads together | `src/lib/security/rate-limit.ts` (`PM_READS_TOGETHER_LIMIT`) | `src/app/api/t/[tenantSlug]/pm/together/route.ts` via `enforceRateLimit` | in-process Map (Node runtime) |
| Webhook | `src/lib/security/rate-limit.ts` (`WEBHOOK_INBOUND_LIMIT`) | `src/lib/security/webhook-admission.ts` | in-process Map (Node runtime) |

The **read** tier was added as part of GAP-17 closure. Pre-GAP-17 the
codebase had only auth + mutation tiers; tenant-scoped GETs were
unprotected. The new tier mirrors `authRateLimit.ts`'s edge-runtime
shape so it works inside the Next.js middleware (which runs on the
Edge runtime and can't import the Node-only `withApiErrorHandling`
wrapper).

## Read-tier scope

The read tier matches **only**:

- **GET method** — mutations have their own tier. POST/PUT/PATCH/DELETE
  on the same path go through `API_MUTATION_LIMIT` instead. **This is true
  of session-authenticated requests only**; an API-key request is metered
  here on every method — see *API-key callers* below.
- **Path starts with `/api/t/`** — i.e. tenant-scoped API routes. Auth
  routes (`/api/auth/*`) have their own Upstash limiter; admin / org
  routes are not currently throttled at this layer.

### Exclusions

The following paths are **never** read-throttled, even when they would
otherwise match (`GET /api/...`):

| Path | Reason |
|------|--------|
| `/api/health` | Legacy health probe — operators must keep monitoring access during attacks. |
| `/api/livez` | Modern Kubernetes liveness probe (sibling of `/api/health`). |
| `/api/readyz` | Modern Kubernetes readiness probe. |
| `/api/docs` | Per GAP-17 spec — not a current route, but listing it here means a future docs surface ships unthrottled. |

The exclusion check is **prefix-with-slash match** (`path === excluded ||
path.startsWith(excluded + '/')`), so `/api/health` matches but
`/api/healthcheck` does NOT (defensive against accidentally widening
the exclusion to similar-prefixed paths). There's an explicit test for
this in `tests/unit/api-read-rate-limit.test.ts`.

## Anonymous edge surfaces

A short list of paths is reachable with no session by design — the caller is
a browser beacon, an external respondent, a device agent or a deployment
operator, and it presents its credential (or none at all) to the handler
rather than to the edge. They sit on `MACHINE_CALLER_PREFIXES` or the
public-path list, so `src/middleware.ts` hands them straight through without
ever reaching the read-tier check above.

Each one therefore calls `checkApiReadRateLimit(req, null, '<scope>')`
itself, BEFORE the public-path early-return, borrowing the read tier's
budget and enforcement module under its own bucket namespace:

| Path | Scope key | Bucket |
|------|-----------|--------|
| `/trust/<slug>` | `trust` | IP |
| `/api/trust/**` | `apitrust`, `apitrust-download` | IP |
| `/api/t/<slug>/devices/report` | `devreport` | IP |
| `/vendor-assessment/**`, `/api/vendor-assessment/**` | `vendorassess` | IP |
| `/crm-booking/<token>` | `crmbookingpage` | IP |
| `/pm-forms/<publicId>`, `/api/pm-intake/forms/<publicId>` | `pmintakeform` | IP, the page and its submit together (the submit's handler adds 5 a minute and 30 an hour per IP and form, and the database counts the daily caps) |
| `/pm-forms/confirm/<token>`, `/api/pm-intake/confirm` | `pmintakeconfirm` | IP (the POST's handler adds 10 a minute; the emailed token is never in a key) |
| `/pm-share/<token>` | `pmshare` | IP (a PM project's dates or a page shown to anyone with a link; the token is never in a key) |
| `/api/pm-share/<token>/pictures/<ref>` | `pmsharepicture` | IP (that page's pictures, apart from the page, so that one with many does not use up its own readers' budget) |
| `GET`/`HEAD` on `/api/security/csp-report`, `/api/csp-report` | `cspreport` | IP |

The PM module's inbound email webhook (`POST /api/pm-email/resend`) is not in
that table: its handler applies `PM_INTAKE_EMAIL_WEBHOOK_LIMIT` (300 a minute
per IP) before it reads the body, and the database counts each intake address's
and each sender's emails (30 an hour and 300 a day, and 10 an hour). Neither are
Slack's deliveries (`POST /api/pm-chat/slack/events`, `…/interactions`,
`…/commands` and `…/options`, one budget): `PM_SLACK_RECEIVER_LIMIT`,
1,200 a minute per IP, before the body is read, since Slack sends every
workspace's events from its own addresses.

None of these are matched by `isApiReadRateLimited`, which stays scoped to
`/api/t/` GETs. The middleware calls the check directly so it can run ahead
of the allowlist, and so it can pick a bucket key the generic matcher has no
way to derive.

Two things in that table are easy to get wrong:

- **The CSP-report row is the one method-scoped entry.** `POST` on that path
  is a credential-less browser beacon, and a limiter it shares with an
  attacker loses real violation reports silently — so the POST is left to its
  own in-handler limiter (30 reports/IP/min, `checkReportRateLimit` in
  `src/lib/security/csp-violations.ts`) plus a 16 KB body cap, and the edge
  block skips it. The `GET` returns the process-wide violation buffer behind
  `PLATFORM_ADMIN_API_KEY`; 120/min bounds what an unauthenticated caller can
  spend of ours per IP, having previously been able to spend an unbounded
  amount.
- **Every scope is a fixed word.** Nothing has been verified at this point, so
  the slug, the id, the link token and the presented bearer are text the caller
  typed. A key that carried one would open a fresh budget for each value sent,
  and the limiter logs its scope on a refusal, so it would also write that value
  to the logs. A device report is limited again in its handler, by the mutation
  tier's 60 per minute for each address.
  `tests/unit/edge-rate-limit-key-choice.test.ts` holds each surface to one
  budget for one address while that text changes on every request.

## API-key callers

An `iflk_` API-key request is metered here too, and by different keys, because
it reaches the edge without a session cookie.

`getToken` reads `Authorization: Bearer`, JWE-decodes it, throws on an `iflk_`
value and returns null — so before this was wired the middleware 401'd every
key request before `tryApiKeyAuth` could run, and the documented partner flow
in `docs/api-consumer-guide.md` could not work at all. The edge now recognises
the credential shape and falls through, leaving the handler as the sole
authority on whether the key is real.

Two buckets are charged, and the second is the load-bearing one:

| Bucket | Key | What it is for |
| --- | --- | --- |
| per-key | `apikey:<fnv1a32(token)>` | Fairness. Many partner keys behind one NAT get independent budgets. |
| per-IP | `apikey-ip` | Containment, and asked first, so a request over its address budget opens no per-key bucket. **The credential is the thing an attacker varies** — a random `iflk_` per request yields a fresh per-key bucket every time, so that meter alone bounds nothing for an unauthenticated flood. |

The containment bucket matters more since the edge stopped refusing these
outright: each request now reaches the App Router and costs one
`tenantApiKey.findUnique` before its 401, where previously it was a free edge
refusal.

Two differences from the session path, both deliberate:

- **Every method is metered**, not only GET. The method split exists because
  session mutations have their own tier keyed `(IP, userId)`; a key caller has
  no `userId` at the edge, so there is nothing to key that tier on.
- **The scope carries a digest, never the token.** `checkApiReadRateLimit` logs
  its scope at WARN on a 429, and a truncated key in a log line is a credential
  in a log line.

## The A2A doors

Every A2A door reaches one core, and that core writes an audit row on the
workspace's trail for a caller it refuses. So each door counts callers by
address before it asks the core, and a refused call over the budget is neither
looked up nor recorded.

- **JSON-RPC, the token endpoint, invitations and every other POST or DELETE**
  under `/api/a2a` have the mutation tier, as every route has.
- **A GET on the HTTP+JSON binding** is a read outside `/api/t/`, so neither the
  mutation tier nor the edge read tier matches it. The route applies
  the read preset itself (scope `a2a-rest-read`) and answers over it with a
  429 `RESOURCE_EXHAUSTED` in the binding's own error shape, with `Retry-After`.
- **The gRPC listener** runs in its own process and passes through no HTTP
  wrapper. It applies the mutation preset (scope `a2a-grpc`) to every call,
  reads and streams included, and answers over it with `RESOURCE_EXHAUSTED`.

The gRPC listener's address is the `x-real-ip` header, which Caddy SETS to the
address that connected to it, replacing any value the caller sent. It does not
read `x-forwarded-for`. A call without a usable `x-real-ip` (the container's own
healthcheck) is counted against its socket's address, in a bucket of its own.

## Several reads in one request

A page of the project module opens with many small reads: a work item asks for itself, its
comments, its links and a dozen more. As a request each, nine items a minute used up a
person's 120 reads, and the tenth item came up empty (#7026). So what a page asks for at one
moment travels as `GET /api/t/<slug>/pm/together?read=…&read=…`, at most 24 reads, each
answered by its own route's handler with that route's own checks.

- **The read tier** counts it as one request. It keeps its number for every other GET.
- **Its own budget** counts what it carries: `PM_READS_TOGETHER_LIMIT`, 600 reads a minute,
  charged all or nothing under `pm-reads-together:ip:<ip>:<tenantId>:<userId>`. That is more
  than forty work items a minute without a pause.
- A refused request answers 429 with `Retry-After`, as everywhere, and the page treats it as
  the answer of each read in it. It does not ask for them one by one.
- An API key cannot use it (403): a program reads through the public API.

Which reads may travel together is one list, `src/lib/modules/pm/contract/reads-together.ts`.

## The MCP endpoint

`/api/mcp` does not use the mutation tier. That tier keys every caller by IP
with no actor, and for this endpoint the IP is the wrong unit: a hosted MCP
client (Anthropic's Managed Agents, the Messages API's MCP connector) calls
from its provider's egress addresses, so every customer agent hosted there
would share one 60/min bucket — itself shared with every other mutation route
called from that address.

So the endpoint carries two budgets, the same fairness/containment split as
*API-key callers* above:

| Budget | Preset | Key | Charged |
| --- | --- | --- | --- |
| per key (fairness) | `MCP_PER_KEY_LIMIT`, 60/min | `mcp-api-key:key:<apiKeyId>` | after the credential is verified and before the invocation is built, **per JSON-RPC message** |
| per IP (containment) | `MCP_IP_CEILING_LIMIT`, 600/min | `mcp-ip:ip:<ip>:anon` | before authentication, per HTTP request |

Three details are deliberate:

- **The per-key bucket is the verified key**, not a digest of the presented
  token. An exchanged token resolves to its issuing key, so exchange cannot
  multiply the budget, and the key carries no IP, so calling from many
  addresses does not either.
- **A batch is charged per message, all or nothing.** One POST can carry a
  JSON-RPC batch, so a per-request budget would let one call carry any number
  of tool calls. A batch that does not fit is refused whole, without spending
  the budget left; a batch larger than 60 can never fit and is a 400.
- **The ceiling is sized at ten keys' worth**, so callers sharing a hosted
  provider's address do not meet it in ordinary use, while one address still
  cannot drive more than ten key lookups a second.
- **The key is charged before any expensive work** (#4205). Authentication is
  two steps. `verifyMcpCredential` checks the key and its MCP scope, which is
  cheap. `completeMcpAuthentication` then builds the invocation, which sends a
  live `tools/list` to every external connection the agent has grants on. The
  charge sits between the two, so a key over its budget is refused before any
  outbound call. A malformed request costs one unit and builds nothing: invalid
  JSON, an empty batch (answered with one Invalid Request error), or a batch
  larger than 60. A refused batch's 429 reports the units actually left in
  `X-RateLimit-Remaining`.

## Inbound webhooks

A webhook route is not wrapped by `withApiErrorHandling`
(`src/lib/errors/route-exemptions.ts`), so the default mutation limit does not
reach it. It asks `src/lib/security/webhook-admission.ts` instead, before
anything of the delivery is read:

| Route | Scope |
|-------|-------|
| `/api/integrations/webhooks/<provider>` | `integration-webhook` |
| `/api/webhooks/sharepoint` (the subscription handshake included) | `sharepoint-webhook` |

`WEBHOOK_INBOUND_LIMIT` is a containment ceiling, not a per-customer budget: a
provider delivers for all of its customers from a few addresses. A 429 carries
the usual headers, and a provider that retries on one redelivers later.

The Stripe webhook carries no per-address ceiling, because it has one configured
sender that delivers in bursts. It reads the body under the same size cap (`WEBHOOK_MAX_BODY_BYTES`, answered 413) before verifying it.

## Bucketing

The read tier keys by **`(IP, userId, tenantSlug)`** for a browser session.
Two consequences:

- **Per-tenant isolation**: the same user accessing tenant A and
  tenant B has two independent budgets. A runaway tab in tenant A
  cannot starve the user's quota in tenant B.
- **Per-user isolation within a tenant**: 10 users in one tenant each
  get their own 120/min budget. A single bad actor cannot deny
  service to coworkers.

The auth tier keys by `(IP, ua-hash)` because it runs pre-authentication
(no `userId` available yet), and the user agent keeps colleagues behind one
address apart. The user agent is also whatever the caller sends, so an address
ceiling is asked before it: ten clients' worth of the endpoint's budget (100,
300 or 600 per minute), keyed by the address alone. The mutation tier keys by `(IP, userId)`
because it runs in-handler after the wrapper has resolved the user.

The auth and read tiers keep their in-process counters in
`src/lib/rate-limit/window-counters.ts`. A counter is dropped once its window
has passed, on a later request's turn (there is no timer), and each store holds
at most 20,000 live counters, letting the least recently used one go first.

## 429 response shape

When the read tier is exhausted, the middleware returns a 429 with:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 47
X-RateLimit-Limit: 120
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1714328400000

{
  "error": {
    "code": "RATE_LIMITED",
    "scope": "api-read",
    "message": "Too many read requests. Retry after 47 seconds.",
    "retryAfterSeconds": 47
  }
}
```

The body **never** contains the IP, userId, or tenantSlug — those are
logged on the server side only. Clients get enough information to back
off intelligently and nothing extra. The `error.code` is stable across
all three tiers (`RATE_LIMITED`); `error.scope` distinguishes them
(`api-read` for this tier; `api-mutation` and `auth` for the others).

## Bypass gates (development & test)

Three env vars short-circuit rate limiting **for local dev and CI**:

| Env var | Effect |
|---------|--------|
| `RATE_LIMIT_ENABLED=0` | Operator override — disables ALL tiers. Never set in production. |
| `AUTH_TEST_MODE=1` | Set by Playwright + the e2e webserver. Skips auth + read tiers (mutation tier respects it via the wrapper). |
| `NEXT_TEST_MODE=1` | Belt-and-braces sibling of `AUTH_TEST_MODE` for the Next.js test build. |

Production cannot disable rate limiting without an explicit
`RATE_LIMIT_ENABLED=0`. Combined with [GAP-13](deployment.md) (Redis
required in production), this means a production deploy that boots at
all has rate limiting available.

## Tuning

If you need to adjust a budget:

1. **Find the preset** in `src/lib/security/rate-limit.ts` — this is
   the single source of truth for the auth-tier numbers (in the file)
   and the mutation/read tier numbers (`API_MUTATION_LIMIT`,
   `API_READ_LIMIT`).
2. **Change `maxAttempts` and/or `windowMs`** with a comment justifying
   the new values. Each preset already has a JSDoc threat-model note;
   keep that pattern.
3. **Re-run the tests**:
   - `tests/unit/api-read-rate-limit.test.ts` — read-tier behaviour
   - `tests/guardrails/api-read-rate-limit.test.ts` — structural shape
   - The mutation-tier tests in the same family

The `tests/guardrails/api-read-rate-limit.test.ts` ratchet specifically
asserts that `API_READ_LIMIT` has a 60-second window — anything longer
silently weakens the gate and would need an explicit ratchet update.

## Operational signals

Every blocked request emits a `warn`-level log line via the
edge-logger:

```
{ "level": "warn", "component": "rate-limit", "scope": "api-read",
  "tenantSlug": "acme-corp", "msg": "API read rate limit exceeded" }
```

The log line **does not include the IP or userId** (PII control). The
request-id stamped by middleware on every response ties the log entry
back to the offending caller for ops-side correlation.

For the auth tier, the same shape applies under
`component: 'rate-limit'` from `src/lib/observability/edge-logger.ts`.

For the mutation tier, the in-handler limiter logs at `debug` for
allowed and `warn` for blocked, under `component: 'rate-limit-middleware'`.
Its lines carry the scope and whether a user id was present, and leave
the client IP out, as the read and auth tiers do (#5306).

## Adding a new tier

1. Add the preset to `src/lib/security/rate-limit.ts` with a JSDoc
   threat-model note.
2. Re-export from `src/lib/security/rate-limit-middleware.ts` so the
   security barrel stays consistent.
3. **If applied at the Edge** (middleware): create a new module under
   `src/lib/rate-limit/` mirroring `apiReadRateLimit.ts` (Upstash +
   memory fallback). **If applied in route handlers**: use the
   existing `withRateLimit` wrapper.
4. Wire it into `src/middleware.ts` (Edge) or the relevant route
   handler (Node). Place edge checks AFTER auth gates — see the
   ratchet test for ordering rules.
5. Document the new tier here. Add a row to the table at the top.
6. Add a structural ratchet under `tests/guardrails/` mirroring
   `tests/guardrails/api-read-rate-limit.test.ts`.

## Cross-references

- **Production prerequisites**: [`docs/deployment.md`](deployment.md) — Redis is required (GAP-13).
- **Auth-tier details**: [`docs/auth.md`](auth.md) — login flow + brute-force protection.
- **Service-level objectives**: [`docs/slos.md`](slos.md) — production targets these limiters defend.
