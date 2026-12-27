# API Consumer Guide

For external consumers of the Inflect Compliance API — partner SDK
authors and customers building integrations.

This guide is the companion to the machine-readable spec. It explains
**what's published where**, **how to authenticate**, **what rate limits
and errors you'll observe**, and **how versioning works**. It does NOT
cover product features — see the in-app help for that.

> **Not in this guide / not shipped yet:** a public Developer Portal
> with tutorials and quickstarts (this is the reference, not a portal),
> per-tenant usage dashboards, an API status/uptime page, and
> first-party SDKs. Once you have `openapi.json` (below) you can
> generate a typed client yourself with `openapi-typescript` or
> `openapi-generator-cli`.

---

## 1. `/api/docs` vs `/openapi.json` — what's where

| Artefact | What it is | Where it's available |
|---|---|---|
| **`/openapi.json`** | The machine-readable OpenAPI 3.1 spec — the source of truth for paths, methods, schemas, and security. Generated from the server's Zod schemas. | **All environments, including production.** This is the public-facing artefact. |
| **`/api/docs`** | Interactive Swagger UI rendered over `/openapi.json`, with an **Authorize** button and "Try it out". | **Dev / staging only.** Returns **404 in production** by design (see below). |

### Why `/api/docs` is dev/staging-only (and that's fine)

The interactive HTML reveals every endpoint's shape at a single GET.
That's a convenience for partners on staging, but extra fingerprinting
surface in production. So production exposes only the **static
`/openapi.json`** — you get the complete contract, machine-readable,
with zero interactive attack surface. Render it yourself anywhere:

```bash
# Fetch the spec
curl -fsS https://app.example.com/openapi.json -o inflect-openapi.json

# Render it locally in Swagger UI
npx @redocly/cli preview-docs inflect-openapi.json
# …or import inflect-openapi.json into Postman / Insomnia
# …or generate a client:
npx openapi-typescript inflect-openapi.json -o inflect-client.d.ts
```

### Coverage: critical endpoints vs. stubs

Every route in the product appears in `openapi.json`. Operations are one
of two kinds:

- **Fully documented** — the "critical endpoint set" (tenant CRUD for
  risks/controls/tasks/assets/policies/vendors, auth, admin, audit)
  carries complete request bodies, response schemas, the required
  permission (`x-required-permission`), and the rate-limit preset
  (`x-rate-limit`).
- **Stubs** (`x-stub: true`) — the route exists and is callable, and
  its path, method, and path parameters are accurate, but its request/
  response body is not published in the contract. Treat a stub as
  "this endpoint is real; confirm its payload empirically or ask us".

---

## 2. Authentication

Two transports. Both resolve to the same per-request tenant context and
permission set on the server.

### API key — `Authorization: Bearer iflk_…` (use this for integrations)

This is the **canonical partner flow**. Mint a key in the app under
**Admin → API Keys**; it is shown once. Keys are prefixed `iflk_`,
stored only as a hash, and scoped (the scopes map to the same
permission model as a user role).

```bash
curl -fsS https://app.example.com/api/t/<tenantSlug>/risks \
  -H "Authorization: Bearer iflk_live_xxx"
```

In Swagger UI (dev/staging), click **Authorize → BearerAuth** and paste
the key (no `Bearer ` prefix — Swagger adds it).

A key reaches only the endpoints its scopes name. Each endpoint under
`/api/t/{tenantSlug}/` belongs to one resource (`/risks/…` to `risks`,
`/vendor-assessment-templates/…` to `vendors`, `/admin/…` to `admin`), and:

- a `GET` needs a scope on that resource (`risks:read`, `risks:write`, `risks:*`, …);
- any other method needs a scope on it other than `<resource>:read`;
- an endpoint that belongs to no resource (the dashboard, search, the calendar,
  onboarding, the assistant) is reachable only by a `*` key.

A request outside the key's scopes is refused with a 403 and recorded in the
audit log. The endpoint's own permission check still applies after this one.

One task field needs a second scope. Completing a task closes the finding it
points at and, for a `CONTROL_GAP`, stamps its control as tested, so creating or
editing a task that points at one also needs a write scope on `findings` or
`controls`. Without it the request is a 403. A task of any other type may name a
control with the `tasks` scope alone. `source` accepts `MANUAL` and
`INTEGRATION`; the other values are the product's own.

A key bound to a registered agent stops working while that agent is stopped.
Every request with it is refused with a 403 while a kill switch covers the agent,
or while the agent is anything but ACTIVE in the register (draft, suspended,
retired). It works again once the kill is lifted or the agent is activated.

### The MCP endpoint — `/api/mcp`

A key with `mcp:read` (and `mcp:propose`, for the propose-not-commit write
tools) also reaches the Model Context Protocol endpoint at `/api/mcp`, which
has its own rate limits (section 3). Each tool still needs the key's scope on
its resource. A key can be traded at `POST /api/mcp/token` for a short-lived
`ifxt_` token that names the tools it may call, and a key created with
"requires token exchange" is refused at `/api/mcp` unless it presents such a
token. The scope list and the exchange are described in
[custom roles and API keys](./enterprise-identity-custom-roles-api-keys.md).

The endpoint speaks protocol revisions `2026-07-28`, `2025-06-18` and
`2024-11-05`. A `2026-07-28` client sends no `initialize`: each POST carries
one request whose `params._meta` names the version and the client's
capabilities, with the `MCP-Protocol-Version`, `Mcp-Method` and (for a tool
call or resource read) `Mcp-Name` headers mirroring the body. A missing or
disagreeing header is refused `400` with `-32020`, and a version the endpoint
does not serve `400` with `-32022`, whose `data.supported` lists the three.
`server/discover` answers the same list. A client of an earlier revision is
answered as before.

Resources are the framework catalogue, `inflect://frameworks`, and one
requirement tree per framework, `inflect://frameworks/<key>/requirements`.
`resources/templates/list` names the second as the template
`inflect://frameworks/{key}/requirements`, and `completion/complete` offers
the framework keys for `key`, matching a prefix without regard to case. Both
need `frameworks:read`, as listing the resources does.

`prompts/list` offers four prompts: `draft_soa_justification` (`framework`,
`requirement`), `framework_gap_analysis` (`framework`), `draft_risk_treatment`
(`risk`, a title or search text) and `review_control_evidence` (`control`, a
code, title or search text). A prompt is offered only to a credential that is
offered every tool it names, so a key without `mcp:propose` is not offered
`draft_risk_treatment`. A prompt carries no workspace data; the model reads
what it needs through those tools, and `draft_risk_treatment`'s proposals wait
for a person in the product. `completion/complete` offers framework keys for
each `framework` argument.

A `2026-07-28` client can open `subscriptions/listen`, answered with a
`text/event-stream` response. The server honours `resourcesListChanged` (a
framework installed) and `resourceSubscriptions` for URIs that `resources/list`
names, at most ten; the first event acknowledges exactly what it honours, and
tool or prompt list changes are left out of it. A change is seen by reading the
resource again every 30 seconds through the same check as `resources/read`, so
each check counts as a read, and a key that loses access gets that error as the
stream's last message. The stream ends itself after ten minutes with the listen
request's result; open it again. A key may hold three streams at once per
server; a fourth is refused with HTTP 429. A handshake-era client is offered no
notifications.

A `propose_finding` item may name its control by code or name in `controlRef`,
instead of `controlId`. The name is looked up with `search_controls`, so the
agent needs that tool and `controls:read`. One exact match is linked. When the
name matches several controls, a `2026-07-28` client that declared form
elicitation (`_meta` `io.modelcontextprotocol/clientCapabilities` with
`elicitation`) is answered `resultType: "input_required"` with one pick-one
form per ambiguous item, keyed `controlRef-<index>`. Re-send the same call with
`inputResponses` holding the user's choice; it must be one of the controls
offered. Any other client gets an error listing the candidates and their ids,
to re-send with `controlId`. Nothing is proposed until every reference is
settled, and the finding still waits for a person's approval.

An MCP client that follows the protocol's authorization specification can find
all of this by itself. A refused credential at `/api/mcp` answers 401 with
`WWW-Authenticate: Bearer resource_metadata="…"`, which points at the
protected-resource metadata (RFC 9728) at
`/.well-known/oauth-protected-resource/api/mcp`. That document names this
deployment as the authorization server, whose metadata (RFC 8414) at
`/.well-known/oauth-authorization-server` names `/api/mcp/token` and its one
grant, RFC 8693 token exchange. The token endpoint takes the request
form-encoded, as RFC 8693 sends it, or as JSON with the same field names. There
is no authorization endpoint and no consent screen: the subject token is a
workspace API key, created in the product.

An agent that takes work items of the project-management module and hands the
result back is described step by step in
[Handing work items to an agent of your own](./pm-external-agents.md).

### Session cookie — `__Secure-next-auth.session-token` (browser / dev only)

When you're signed in to the app in a browser, requests carry a NextAuth
JWT **cookie** automatically (same-origin). Its name is scheme-dependent:
`__Secure-next-auth.session-token` over https — every hosted deployment — and
`next-auth.session-token` over http, because next-auth v4 adds the `__Secure-`
prefix when the deployment URL is https. This is what powers
Swagger UI's "Try it out" on dev/staging after you sign in. It is **not**
a partner integration mechanism — there's no supported way to extract
and replay the cookie from outside the browser, and it's tied to the
session lifetime. Prefer an API key for anything programmatic.

### Which to use

| You are… | Use |
|---|---|
| A partner / customer integration, a script, a CI job, an SDK | **API key** (`Authorization: Bearer iflk_…`) |
| A developer clicking "Try it out" in Swagger UI on dev/staging | **Session cookie** (just sign in first) |

A few endpoints answer a signed-in person only, whatever a key's scopes. The
personal notifications (`/api/t/{tenantSlug}/notifications`, its live stream and
marking one read) are among them: a key gets `403` with reason `NOT_A_PERSON`.

### Tenant scoping

Almost every data endpoint is tenant-scoped: `/api/t/{tenantSlug}/…`.
The `{tenantSlug}` in the URL must match the tenant your credential
belongs to — a mismatch is a `403`. The credential carries the tenant;
the slug in the path selects it.

---

## 3. Rate limiting

Three tiers, each scoped to a traffic class, plus the MCP endpoint's own
pair. All limits are per-minute, keyed per IP + identity (and per tenant
for reads).

| Tier | Applies to | Default limit |
|---|---|---|
| **Read** (`API_READ_LIMIT`) | Tenant-scoped `GET /api/t/<slug>/…` | 120 / min |
| **Mutation** (`API_MUTATION_LIMIT`) | `POST` / `PUT` / `PATCH` / `DELETE` | 60 / min |
| **Auth** | Sign-in / session / csrf endpoints | 10–60 / min (per endpoint) |
| **MCP** (`MCP_PER_KEY_LIMIT`, `MCP_IP_CEILING_LIMIT`) | `/api/mcp`, in place of the mutation tier | 60 JSON-RPC messages / min per key; 600 requests / min per IP |

Stricter presets apply to a few sensitive routes (login, API-key
creation, email dispatch). The `x-rate-limit` extension on each
documented operation in `openapi.json` names the preset that applies.

### API-key callers: one extra edge meter

A request authenticated with `Authorization: Bearer iflk_…` is metered at
the edge under the **read** budget (120 / min) on **every** method, not
just `GET`, and the bucket is keyed per **key** rather than per tenant —
so two keys in the same tenant, or one key called from two IPs, never
starve each other. This is the only pre-handler cost bound on a
credential the edge cannot verify (there is no database at the edge), so
it applies before the key is known to be real.

Mutations then also pass the 60 / min mutation tier inside the handler,
which is the tighter of the two — so the effective write budget for a key
is unchanged at 60 / min, and the effective read budget is 120 / min.
Both surface as the same 429 contract below.

### The project API has its own budgets

`/api/t/<slug>/pm/v1/…` (§6) replaces the in-handler mutation tier, which is
keyed on the address, with 120 reads and 60 writes a minute **per key** and
1,200 requests a minute per workspace across its keys. The edge meter above
applies too.

### What you observe

Every rate-limited response is **HTTP 429** with this header contract:

| Header | Meaning |
|---|---|
| `Retry-After` | Seconds to wait before retrying. **Honour this** — it's the canonical backoff signal. |
| `X-RateLimit-Limit` | The ceiling for this window. |
| `X-RateLimit-Remaining` | Requests left in the current window. |
| `X-RateLimit-Reset` | When the window resets (epoch seconds). |
| `x-request-id` | Correlation id (present on every response, not just 429s). |

The 429 body is the standard error envelope (below) with
`code: "RATE_LIMITED"`. The body never echoes your IP, user id, or
tenant slug. **Recommended client behaviour:** on a 429, sleep
`Retry-After` seconds (with jitter) and retry; back off exponentially if
you keep hitting it.

Health probes (`/api/health`, `/api/livez`, `/api/readyz`) and
`/api/docs` are excluded from the read limiter so monitoring survives
an attack.

---

## 4. Versioning

**Do not read compatibility out of `info.version`.** It carries the
deployed release number (sourced from `package.json`), and that number
is a build counter, not a contract. Every push to `main` that ships
anything cuts a release, so the number moves several times a day, and
its **major component is an odometer digit**: the minor climbs to 999
and the next bump rolls the major. A major therefore means "the
thousandth minor landed" — nothing more. It is not a breaking-change
signal and never announces one.

**`X-API-Version` is the compatibility contract.** It is on every
response from the routes that share the canonical error contract, and
it is a **date** (`2026-04-29` today), bumped in lockstep with a
breaking change and never otherwise. Dates compare lexically, so
"newer wins" needs no semver parsing, and the value names when the
break shipped. Watch that header; it is the one that stays still while
the release number runs.

What you can rely on between releases, regardless of either number:

- **Additive change is routine and unannounced** — new endpoints, new
  optional fields, new enum values in responses, relaxed constraints.
  Don't hard-fail on an unknown field.
- **A breaking change** — a removed or renamed field, a tightened
  constraint, a removed endpoint, a changed auth requirement — moves
  `X-API-Version` and is announced ahead of it.

Pin the spec you generated your client from and diff `openapi.json`
between releases (it's byte-stable, so a `git`/`jq` diff is
meaningful). Regenerate your client when `X-API-Version` moves. The
per-schema contract is regression-gated in our CI, so an accidental
breaking change can't ship silently.

---

## 5. Error contract

Every error response — from any endpoint, via the `withApiErrorHandling`
wrapper — has the **same envelope**:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Risk not found",
    "requestId": "req_01HG7…",
    "details": []
  }
}
```

| Field | Always present? | Use |
|---|---|---|
| `error.code` | Yes | **Stable, machine-readable.** Branch on this, not on `message`. |
| `error.message` | Yes | Human-readable. May change wording between releases — don't parse it. |
| `error.requestId` | Yes | Quote this when contacting support — it correlates to our server logs. Also returned as the `x-request-id` response header. |
| `error.details` | Sometimes | Structured context: validation issues (array of `{path, code, message}`), conflicting unique fields, etc. |

### Codes you'll see

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Request body/query failed schema validation. `details` lists the offending fields. |
| 400 | `BAD_REQUEST` | A domain-level bad request (semantically invalid, but well-formed). |
| 401 | `UNAUTHORIZED` | Missing/invalid credential. |
| 403 | `FORBIDDEN` | Authenticated, but lacking the required permission, or the tenant slug doesn't match your credential. |
| 404 | `NOT_FOUND` | No such resource in this tenant. |
| 409 | `CONFLICT` | Collides with current state (uniqueness constraint, a guard). |
| 410 | `GONE` | The resource was permanently removed. |
| 429 | `RATE_LIMITED` | See §3 — honour `Retry-After`. |
| 4xx | `TENANT_ISOLATION_VIOLATION`, `STALE_DATA`, `PAYLOAD_TOO_LARGE`, … | Domain-specific codes for cases that need discrimination beyond HTTP status. |
| 500 | `INTERNAL` | Unexpected server error. `message` is generic by design; quote `requestId` to support. |

500s never leak stack traces or internal messages. Everything you need
to report one is the `requestId`.

---

## 6. The project API (`/pm/v1`)

A workspace that holds the project-management module (Islestone) has a public
API for it under `/api/t/<slug>/pm/v1`. Its own document is at
`/openapi-pm-v1.json`: every route, its scope, and every field it answers. v1
changes only additively.

**Keys.** Only an API key reaches it, never a browser session, and an API key
reaches the module nowhere else. A key needs one of these scopes; `*` and the
other scopes do not include them:

| Scope | Reads or writes |
|---|---|
| `pm:read` | Projects, milestones, custom fields, teams, statuses, types, labels, cycles, members |
| `pm_work_items:read` | Work items with their relations, links and comments |
| `pm_work_items:write` | Creating and changing work items |
| `pm_comments:write` | Commenting, and changing the key's person's own comments |
| `pm_work_items:delete` | Deleting and restoring work items |

A key never does more than its creator may in the module at that moment, and one
limited to some projects answers 404 for everything in the others. `GET
/workspace` says what the calling key holds. A missing scope is a 403 with
`details.reason: "SCOPE_REQUIRED"`.

**Versions.** A work item carries `version`, also sent as `ETag`. Send it back in
`If-Match` when you change it: required for a title or description (428
without), and a stale one is 409.

**Sending a request once.** Every `POST` takes an `Idempotency-Key` header, 1 to
255 visible ASCII characters such as a UUID. For 24 hours, per key:

| You send | You get |
|---|---|
| The same value and the same request | The first answer again, with `Idempotent-Replayed: true`; nothing is written twice |
| The same value and a different request | 422 `IDEMPOTENCY_KEY_REUSED` |
| The same value while the first request runs | 409 `IDEMPOTENCY_KEY_IN_USE` |

Only a success is kept. After an error the value is free, so send the corrected
request with it.

**Pages.** `GET /work-items` and a work item's comments answer `items` and
`pageInfo`; pass `pageInfo.nextCursor` as `cursor` while `hasNextPage` is true.

---

## Quick reference

```bash
# 1. Get the spec (works in production)
curl -fsS https://app.example.com/openapi.json -o openapi.json

# 2. Call an endpoint with an API key
curl -fsS https://app.example.com/api/t/<tenantSlug>/risks \
  -H "Authorization: Bearer iflk_live_xxx"

# 3. Handle a 429
#    → read Retry-After, sleep, retry with jitter + exponential backoff

# 4. Branch on errors by error.code (never by error.message)
```

Interactive reference (dev/staging): `GET /api/docs`.
