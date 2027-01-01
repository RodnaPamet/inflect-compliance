# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> **Human contributors: start at [CONTRIBUTING.md](CONTRIBUTING.md).** This file is
> the LLM-assistant architecture spec — exhaustive domain context, not an
> onboarding path. `CONTRIBUTING.md` is the day-one guide; come back here for the
> deep dive.

> **Adding a new provider, tenant-scoped model, or background job?** Follow
> **[docs/new-subsystem-checklist.md](docs/new-subsystem-checklist.md)** — each
> item (fail-closed check semantics · two-tenant behavioural test · runtime
> wiring · outcome metric · authz gate) is backed by a structural ratchet that
> fails CI until satisfied. Structural ratchets certify *shape*; behavioural
> ratchets certify *conduct* — the platform enforces both.

## Working agreements (Claude Code sessions)

Operator-set workflow directives for how Claude drives changes in this repo
(set 2026-07-23 by the repo owner). These persist here because the remote
execution environment is ephemeral — only committed files survive.

- **Always open a PR after completing a prompt's work.** Once the branch has
  the finished commits pushed, open (or update) the PR for it — don't leave the
  work sitting on the branch. This overrides the default "don't open a PR unless
  asked" posture for this repo.
- **Merge all green PRs.** When a PR's required checks are all green, merge it
  (standing authorization — no per-PR confirmation needed). "Green" means every
  required check has completed successfully; a pending or failing required check
  is NOT green. Never bypass a red/failing check or admin-merge past CI — a
  blocked PR gets driven to green (fix the failure) or the blocker gets
  surfaced, never force-merged.
- **Do not hold a green PR for the owner's `Sign-off:`** (added 2026-08-18).
  This resolves an ambiguity against the SIGNIFICANT-change rule in
  [docs/change-management-policy.md](docs/change-management-policy.md): a green
  PR is merged even when it is SIGNIFICANT (schema migration, security
  middleware, dependency major bump). The owner waived the *wait*, not the
  diligence — still write the rollback plan and the risk assessment into the PR
  before merging, because that is the part that catches things. Worked example:
  #1963 (undici 7→8) was fully green and would have taken every SIEM
  audit-stream delivery and every automation webhook dark; the pre-merge read of
  the diff, not the green tick, is what found it.

  What "green" means is unchanged and remains the binding constraint: every
  required check PRESENT and successful, nothing pending, nothing failing.
  Verify by check NAME rather than a count — a check that never ran is
  indistinguishable from one that passed — and re-verify freshly rather than
  trusting an earlier read.

  **Do not hand-write that check: `npm run pr:checks <N>`.** The rule above has
  been got wrong by hand-rolled `jq` more often than anything else in this
  repository, always as `pending == 0 && failures == 0` and always towards a
  FALSE GREEN, because both halves are trivially true of an empty set. Measured
  on #6202 (2026-12-09): a watcher reported *"4 pass, 0 fail, 0 pending"* on a
  pull request where all seven required contexts were ABSENT — the superseded
  run's checks were gone and the replacement was still queued, and a queued run
  creates no check runs at all. `scripts/pr-required-checks.mjs` answers
  positively by name, reads the required set from the repository's own rulesets
  so it cannot drift from branch protection, and distinguishes five states by
  exit code: `0` green, `1` red, `2` pending, `3` INCOMPLETE (a required
  context does not exist yet), `4` unknown (the probe failed — never a verdict).
  As a wait loop, only 2 and 3 mean keep going.

## Commands

```bash
# Development
npm run dev               # Start Next.js dev server
npm run build             # Validate env + build
npm run typecheck         # what tsc --noEmit reports, in less memory (scripts/typecheck.mjs)
npm run lint              # eslint . (flat config, eslint.config.mjs)

# Database
# The Prisma schema lives in a folder of `.prisma` files, not a single file —
# base/enums/auth/vendor/audit-trail/audit-workflow/automation/processes plus
# the compliance-domain split (controls, evidence, risk, frameworks, policy,
# tasks, assets, personnel, findings, incidents, questionnaire, nis2,
# ai-governance, trust-center, agentic, analytics, legacy-access, knowledge,
# evals, comments, modules). See the Layer Structure
# section below and prisma/schema/README.md — `compliance.prisma` is an empty
# stub and `audit.prisma` no longer exists.
# Prisma reads every `.prisma` file in the folder and concatenates them at
# generate / migrate time — no flag needed (`prismaSchemaFolder` went GA in
# Prisma 6 and was removed as a preview feature in v7). See prisma/schema/README.md.
npm run db:generate       # Regenerate Prisma client after schema changes
npm run db:push           # Push schema to DB (no migration file)
npm run db:migrate        # Create + apply a named migration interactively
npm run db:reset          # Drop, recreate, and reseed the DB

# Tests
npm test                  # Jest (parallel)
npm run test:ci           # Jest (sequential, no coverage — used by scripts/ci-local.mjs; GitHub CI runs the `Test` matrix sharded `--shard=K/N`, N in ci.yml)
npm run test:coverage     # Jest with coverage report
npm run test:e2e          # Playwright browser tests

# Run a single Jest test file
npx jest tests/unit/golden-path.test.ts

# Run a single Playwright test file
npx playwright test tests/e2e/core-flow.spec.ts

# Docker (local dev stack — PostgreSQL + PgBouncer + Redis + ClamAV)
docker-compose up -d
```

## Production VM

The production deployment runs on a single GCP VM — project
`hazel-design-419410`, instance `inflect-compliance`, zone
`europe-west1-b`.

**A cloud session holds no standing credential for it.** The way in
is the **`VM check`** workflow (`.github/workflows/vm-check.yml`,
owner decision 2026-11-10): dispatch it with one check from its
fixed read-only list, the owner approves the run in the
`production` environment, and the job's output is the answer. Its
logs are public, so the checks print names, states and counts
only. A check that is missing is a PR to `deploy/vm-check/remote.sh`,
never a free-text input — the identity it holds is root on the VM.

**Changing the VM has two ways in** (owner decision 2026-11-12).
Option 1: the owner signs the session in to `gcloud` (below), for that
container's life. Option 2, the durable one: the **`VM apply`**
workflow (`.github/workflows/vm-apply.yml`), the write-side sibling
of `VM check` — dispatch it from `main` with one action from its fixed
list (`deploy/vm-apply/vm.sh`: `apply.sh`'s preflight / apply, the
Caddy-only and host-config-only modes, the OrangeHRM lab's vhost and
container retirement, the proving server's recreation and removal, a rollback to
the newest compose backup that differs from the live file, and continuous
backup's preflight / on / off, which is ON since 2026-12-28, its restore not
tried so far, see `docs/disaster-recovery.md`), the owner
approves the run in `production`, and the job uses the same identity.
The in-file `main`-only `if` and the action list bind only an
unmodified branch: a dispatch runs the files of the ref it names, so
the boundary is the `production` environment (deployment branches:
protected only, i.e. `main`; the owner, its sole reviewer, reads the
run's branch before approving) —
see `docs/deployment.md`, "Named changes without a key". Every write runs its
preflight first in the same run. Its logs are public too, so
`apply.sh` runs with `APPLY_PUBLIC_LOG=1`, which reduces everything a
tool on the VM prints to shape. A missing action is a PR to
`deploy/vm-apply/vm.sh`, never an input; the lab teardown is
`compose rm --stop`, never `down`.

When the owner signs a session in to `gcloud` with their own Google
account, direct access works too, for that container's lifetime.
Run `gcloud` with `CLOUDSDK_AUTH_ACCESS_TOKEN` unset (the
environment's value is a placeholder that overrides the login), and
over IAP, because port 22 is refused from the sandbox:

```bash
env -u CLOUDSDK_AUTH_ACCESS_TOKEN gcloud compute ssh inflect-compliance \
  --zone europe-west1-b --tunnel-through-iap --command "…"
```

The VM hosts a Docker Compose stack at `/opt/inflect/`
(`docker-compose.prod.yml`). Watchtower auto-updates only the
*images* of the containers that carry its label (`app`, `worker`,
`a2a-grpc`, `collab`), never Compose structure. Docker
commands on the VM need `sudo`. `/opt/inflect/.env.prod` and the
Redis `--requirepass` value are real secrets — never echo them,
and never `cat` the live compose file (it carries inline
credentials). Extract SHAPE instead: `sudo grep -oE
"^\s*[A-Z_]+:" <file> | sort -u`.

**The Compose file is repo-canonical (#2849) — do NOT hand-edit
the host copy.** `deploy/docker-compose.prod.yml` is the source of
truth; it reaches the VM through `deploy/apply.sh` (preflights by
default, `CONFIRM=1` applies) and divergence is reported by
`deploy/check-drift.sh`. Hand-editing `/opt/inflect/` is what
produced the ~148-line drift #2849 closed, and it makes the repo
file a trap for whoever reaches for version control mid-incident.
A structural change belongs in the repo file, in a PR, then
applied. See **`docs/deployment.md` → "The production VM's
Compose file is repo-canonical"** for the canonical set, the
`--env-file` vs `env_file:` distinction, and the outstanding
operator actions.

Non-structural VM work — inspecting container logs, a one-off job
run — is still fine to execute directly via `gcloud compute ssh`
when the session is signed in, rather than asking the operator.

## Architecture

### Framework baseline

**Next.js 16** (App Router) + **React 19** + **TypeScript 5** (declared `^5.5.0`) — read
the exact versions off `package.json`.
The React 18 → 19 bump (#67) is complete: React 19 removed
`propTypes`, function-component `defaultProps`, string refs and
legacy context — the codebase carries none of those.
`forwardRef` still works in React 19 (which also accepts `ref` as a
plain prop); existing `forwardRef` call sites are fine and
modernising them is optional.
GAP-05 (2026-04-25) first migrated off the vulnerable `next@^14.2.0` line —
the two HIGH advisories (Image Optimizer DoS, RSC request
deserialization) were unfixable in 14.x. CI security gates restored
to their pre-workaround strictness, and on 2026-05-12 tightened one
further notch: npm audit blocks on **MODERATE+** (production deps),
Trivy blocks on `CRITICAL,HIGH` (container scan). The structural
ratchet at `tests/guardrails/security-gate-strictness.test.ts` fails
CI if either gate is silently re-lowered (`moderate` → `high` /
`critical`, or `CRITICAL,HIGH` → `CRITICAL`) or `next` is downgraded
back to 14.x. SAST is the third gate (#4047): neither CodeQL context
can be required, so a step of the required `Security` job fails a
merge-queue candidate unless the PR's own `CodeQL` check (GitHub's
new-alert comparison) succeeded. It fails closed, waiting up to 10
minutes for a missing or unfinished check (`scripts/sast-alert-gate.mjs`),
and the same ratchet pins it.

Async-request-API: this migration is COMPLETE. Every dynamic route
handler types `params` as `Promise<…>` and awaits it itself (none
types it synchronously), and the transparent-await shim that
`src/lib/errors/api.ts::withApiErrorHandling` once carried was removed
in Roadmap-6 P3 — the wrapper now forwards `ctx` through untouched.
Unit tests that pass a plain sync `params` object still work, because a
migrated handler's `await params` resolves a non-thenable to itself.
`tests/guards/async-params-route-typing.test.ts` blocks a regression.
See `docs/implementation-notes/2026-04-25-gap-05-next15-migration.md`.

### Layer Structure

```
src/app/api/           → Next.js route handlers (HTTP boundary only — parse input, call usecases, return responses)
src/app-layer/usecases/→ Business logic orchestration (thin: validate → call policy → call repo → emit event)
src/app-layer/policies/→ Authorization checks (assertCanRead/Write/Admin/Audit) — always called before data access
src/app-layer/repositories/ → Prisma queries for tenant-scoped models (every query filters by tenantId). Org-scoped, SSO/MFA/SCIM and pre-membership flows use the global client from the usecase — see the allowlists in tests/unit/no-direct-prisma.test.ts
src/app-layer/jobs/    → BullMQ job definitions (background tasks)
src/app-layer/services/→ Cross-cutting domain services (library import, cross-framework traceability)
src/app-layer/events/  → Audit event writers (immutable, hash-chained audit trail)
src/lib/               → Shared infrastructure (auth, observability, storage, rate-limiting, permissions)
src/components/        → React components

prisma/schema/         → Multi-file Prisma schema (GAP-09):
                            base.prisma         — generator + datasource (sole owners)
                            enums.prisma        — every shared enum
                            auth.prisma         — Tenant/User/Membership/Session/SSO/Billing
                            vendor.prisma       — Vendor + assessment graph
                            audit-trail.prisma  — AuditLog/OrgAuditLog (hash-chained trail)
                            audit-workflow.prisma — Audit/Cycle/Pack/Auditor + ReadinessSnapshot
                            automation.prisma   — AutomationRule/Execution + Notification + Integration
                            processes.prisma    — Business-process canvas graph
                          compliance.prisma was split (2026-07-10) into domain-cohesive
                          files — pick the one matching the new model's cluster:
                            controls.prisma     — Control + coverage joins/tasks/templates/tests/exceptions
                            evidence.prisma     — Evidence + FileRecord + reviews
                            risk.prisma         — Risk + quant/analytics/reporting/treatment
                            frameworks.prisma   — Framework/Requirement refs, mappings, ISO clauses
                            policy.prisma       — Policy + versions/approvals/acks + links
                            tasks.prisma        — Task + its owned children
                            assets.prisma       — Asset + vuln/scanner chain + Asset↔Risk
                            personnel.prisma    — Employee/Device/Training/BackgroundCheck/identity
                            findings.prisma     — Finding + risk/evidence junctions
                            incidents.prisma    — Incident (NIS2 Art.23) + BIA
                            questionnaire.prisma— Inbound questionnaires + answer library
                            nis2.prisma         — NIS2 gap self-assessment
                            ai-governance.prisma— AI-gov self-assessment + EU AI Act registry
                            trust-center.prisma — Public trust-center projection + gated docs
                            agentic.prisma      — Agent-proposal queue + workflow engine
                            analytics.prisma    — Denormalised dashboard snapshots
                            legacy-access.prisma— Legacy-app snapshots/accounts, identity aliases, resolutions + match verdicts
                            knowledge.prisma    — Knowledge-store chunks (encrypted text) + pgvector embeddings; the notes vault (KnowledgeVault, KnowledgeNote)
                            evals.prisma        — EvalNightlySwitch: platform-level on/off state of the LLM evaluation nightlies
                            comments.prisma     — Comment: discussion on controls, evidence, findings and audit checklist items (#6037)
                            audit-inventory.prisma — AuditInventoryLedgerBalance and the stock lists it covers, AuditInventoryCount with its places, lines and entries, AuditInventoryRun with its sources and results (valuation, 7c; ageing, 7d; a count on another day, 7e), AuditInventoryCutoffTest with its checks (7e), and what the auditor decides, concludes and attaches (AuditInventoryDecision, SignOff, Evidence): the auditor's inventory work, added and never changed (Infleqt Audit 7a to 7e)
                            audit-datasets.prisma — AuditDataset, its five kinds of line, its refused lines, the saved mappings and its three summaries: client data imported for an audit (Infleqt Audit 6a, 6d)
                            assistant.prisma    — AssistantProfile, AssistantChat, AssistantChatTurn, AssistantMemory: what one person tells the in-product assistant, what it remembers of them and their saved chats with it, theirs alone (row policy on `app.user_id`; deleted by trigger when the membership ends)
                            modules.prisma      — OrganizationModuleGrant + TenantModuleOptOut: CRM/ERP/PM granted to an organization (PM, Islestone, granted since P3, beside CRM and ERP too since decision 862), switched off per workspace (Inflect Business P02.1); TenantModuleRole: a member's role within a role-layered module (owner decision 802, PM's OWNER to GUEST; read by every resolver, written only by setMembershipModuleRole, P5); the organization's one-way module policy mode (LEGACY / EXPLICIT, P02.1b) is a column on Organization in auth.prisma
                            compliance.prisma   — now an empty stub (do NOT add models here)
                            schema.prisma       — transitional sediment file (currently empty)
                          See prisma/schema/README.md and
                          docs/implementation-notes/2026-07-10-compliance-schema-split.md
                          for the seam rationale. Adding a new model: pick the matching
                          domain file (keep files ≤~30 models). Generator and datasource
                          ONLY live in base.prisma — Prisma rejects duplicates across the
                          folder. Enums ONLY in enums.prisma. Every declaration says
                          @@schema("public"); the datasource names two Postgres schemas,
                          and the Islestone module's files (pm-<area>.prisma) say
                          @@schema("pm") (owner decision 808; prisma/schema/README.md,
                          tests/guards/pm-schema-qualified-sql.test.ts).
```

### Request Context (`RequestContext`)

Every usecase and repository receives a `RequestContext` (defined in `src/app-layer/types.ts`) containing `requestId`, `userId`, `tenantId`, `role`, `permissions`, and `appPermissions`. It is built once per request by `getTenantCtx()` in `src/app-layer/context.ts` and threaded EXPLICITLY as the first argument to every usecase and repository call — there is no AsyncLocalStorage for it. Separately, `getRequestContext()` from `src/lib/observability` returns `RequestContextData` (`requestId`, `tenantId?`, `userId?`, `route?`, `startTime`), which IS AsyncLocalStorage-propagated but carries no `role` / `permissions` / `appPermissions` — it is for logging and tracing only, never for authorization.

### Multi-Tenant Isolation

Two layers, both load-bearing:

1. **PostgreSQL Row-Level Security** (Epic A.1). Every tenant-scoped
   table has `tenant_isolation` + `superuser_bypass` policies and
   `FORCE ROW LEVEL SECURITY`. Tenant context is bound per-transaction
   via `runInTenantContext` from `@/lib/db/rls-middleware`. The DB
   returns zero rows if the context is unset on an `app_user`
   session — isolation is architecturally impossible to bypass by
   accident. **See `docs/rls-tenant-isolation.md`** for the full guide
   including the bypass model, the policy shapes for nullable /
   ownership-chained tables, and how to add a new tenant-scoped model.

2. **Application-layer `tenantId` filters** — every repository query
   also filters by `tenantId`. Defence in depth; makes error messages
   clear when the app is working correctly.

Guard tests: `tests/guardrails/rls-coverage.test.ts` (DB-backed — CI
fails if a tenant table is missing RLS) and
`tests/unit/tenant-isolation-structural.test.ts` (code-pattern scanner).

### API Rate Limiting (Epic A.2 + GAP-17)

Three tiers, each scoped to a different traffic class. Full operator
runbook in `docs/rate-limiting.md`.

**Mutation tier** (Epic A.2). Every route wrapped with
`withApiErrorHandling` gets `API_MUTATION_LIMIT` (60/min) on
POST/PUT/DELETE/PATCH by default. Stricter presets (`LOGIN_LIMIT`,
`API_KEY_CREATE_LIMIT`, `EMAIL_DISPATCH_LIMIT`) are applied via
`{ rateLimit: { config, scope } }` options on specific routes. Keyed `(scope, IP)` — the key shape is `<scope>:ip:<ip>:<actor>`, but `actor` is `anon` on every route except `agents/questions`, the only one that supplies the optional `getUserId` resolver, so co-NAT'd users share a budget. Storage: in-process Map (Node runtime).

Two A2A doors do not get this tier from the wrapper and count callers themselves, by address, before anything is looked up or recorded: the gRPC listener (`API_MUTATION_LIMIT`, scope `a2a-grpc`, keyed on the `x-real-ip` Caddy SETS, else the socket's own address; over it is RESOURCE_EXHAUSTED) and a GET on the HTTP+JSON binding (`API_READ_LIMIT`, scope `a2a-rest-read`). A new door to a core that writes an audit row for a refused caller does the same.

`/api/mcp` replaces this tier with two budgets, because a hosted MCP client calls from its provider's egress addresses and an IP-keyed bucket would make every customer agent hosted there share one. Before authentication, `MCP_IP_CEILING_LIMIT` (600/min per IP, scope `mcp-ip`) is containment. After it, `MCP_PER_KEY_LIMIT` (60/min) is keyed on the VERIFIED `apiKeyId` with no IP, through `enforceApiKeyRateLimit`, and charged per JSON-RPC message, all or nothing, so a batch cannot carry more than a minute's budget. It is charged BEFORE the invocation is built (`verifyMcpCredential`, then the charge, then `completeMcpAuthentication`): building it sends a live `tools/list` to every external connection the agent is granted, and a malformed request is charged one unit and builds nothing (#4205). Never key a budget on a digest of a presented token after the fact: it is the value an unauthenticated caller varies.

**Inbound webhooks are outside this tier**, because their routes are not
wrapped, so they ask `src/lib/security/webhook-admission.ts` themselves:
`WEBHOOK_INBOUND_LIMIT` (600/min per IP, a ceiling: a provider delivers for all
its customers from a few addresses) on the integration and SharePoint webhooks,
and on every webhook a body read through a stream that ends at
`WEBHOOK_MAX_BODY_BYTES` (1 MiB, 413), never `req.text()` and a length check. An
integration delivery is stored only after a connection's secret verifies it, with
an allow-list of headers; an unverified one leaves a hash, a size and an outcome,
bounded per provider and hour (`webhook-processor.ts`). `data-lifecycle` deletes
both by age (90 and 7 days). A delivery STARTS a check and is never its result:
the processor queues the automation runner for the keys it concerns and writes no
execution or evidence itself, and every reader of recent results leaves out a
recorded delivery (`DELIVERY_ONLY_EXECUTION`,
`src/app-layer/integrations/execution-rows.ts`).

**Read tier** (GAP-17). Tenant-scoped GETs on `/api/t/<slug>/...` go
through `API_READ_LIMIT` (120/min) at the Edge middleware via
`src/lib/rate-limit/apiReadRateLimit.ts`. Keyed `(IP, userId,
tenantSlug)` for per-tenant + per-user isolation. Health probes
(`/api/health`, `/api/livez`, `/api/readyz`) and `/api/docs` are
explicitly excluded — operators must keep monitoring access during
attacks. Storage: Upstash + memory fallback (mirrors `authRateLimit.ts`).
The wire-up sits AFTER the JWT verify + tenant-access gate so
unauthorized requests get the cheaper 401/403 first; structural
ratchet at `tests/guardrails/api-read-rate-limit.test.ts` enforces
the ordering + exclusion list.

**Auth tier** (covered separately by `src/lib/rate-limit/authRateLimit.ts`).
Tiered per-endpoint policy at the Edge: 10/min for sign-in callbacks,
30/min for session probes, 60/min for csrf/providers. Keyed `(IP,
ua-hash)` because it runs pre-authentication, behind an IP-only ceiling
of ten times each number asked first, because the user agent is the
caller's own text. For the same reason every anonymous edge surface
(`trust`, `apitrust`, `devreport`, `vendorassess`, …) is a FIXED scope
keyed by IP: never put a slug, an id, a link token or a presented bearer
in one, which would open a fresh budget per value and write it to the
429 log line. Both edge limiters' stores are bounded
(`src/lib/rate-limit/window-counters.ts`): swept on a caller's turn, no
timer, a hard cap with eviction.

429 responses carry `Retry-After` + `X-RateLimit-*`; the mutation- and read-tier 429s also carry `x-request-id`. The auth-tier 429 does NOT — `middleware()` returns it early (src/middleware.ts, the `/api/auth/` block) before the request-id header is stamped on the response.
Body never contains IP/userId/tenantSlug. Bypass via
`RATE_LIMIT_ENABLED=0` env or inside tests (automatic). All presets
live in `src/lib/security/rate-limit.ts`; the Node wrapper is
`src/lib/security/rate-limit-middleware.ts`; the edge enforcement
modules live under `src/lib/rate-limit/`.

### Auth Brute-Force Protection (Epic A.3)

`authenticateWithPassword` applies `LOGIN_PROGRESSIVE_POLICY`:
3 failures → 5s delay, 5 → 30s, 10 → 15-min lockout. Timing is
equalised via `dummyVerify` so lockout is indistinguishable from
wrong-password. Signup rejects known-breached passwords via
`checkPasswordAgainstHIBP` (k-anonymity, fail-open on HIBP outage).

**Password change + reset.** Three routes under `/api/auth/`:
`change-password` (authenticated — verifies the current password),
`forgot-password` (issues a token, enumeration-safe), and
`reset-password` (consumes the token). Reset tokens are
`SHA-256`-hashed at rest in `PasswordResetToken`, single-use
(conditional-`updateMany` claim), and expire after 1 hour. Both
set-password routes run `validatePasswordPolicy` + the HIBP check;
every success revokes ALL of the user's sessions (`sessionVersion`
bump + `UserSession.revokedAt`). Logic lives in
`src/lib/auth/password-management.ts`. Any future password-accepting
route MUST wire HIBP the same way — the Epic E.4 guardrail enforces
it.

**See `docs/epic-a-security.md`** for the unified operator runbook
(verification commands, rollback procedure, observability signals)
and `docs/rls-tenant-isolation.md` for the RLS deep dive.

### Field Encryption (Epic B)

Business-content fields (Finding.description, Risk.treatmentNotes,
PolicyVersion.contentText, TaskComment.body, …) are encrypted at
rest by a Prisma `$extends` query extension. The wiring is
`withEncryptionExtension` in `src/lib/db/encryption-middleware.ts`,
composed onto the client in `src/lib/prisma.ts` (Prisma 7 removed
`$use`; `registerEncryptionMiddleware` survives only as a deprecated
no-op stub for legacy test imports). The manifest lives in
`src/lib/security/encrypted-fields.ts`; **never** add or remove
encrypted columns outside it. Add a model here ⇒ its manifest
fields encrypt on every write and decrypt on every read
transparently.

**A write to one of these fields is always sealed; its text is never
asked.** What a caller hands over is text, also when it begins with
`v1:` or `v2:`. Never bring back a "skip it, it is already encrypted"
test on a write (`isEncryptedValue` answers for a value read RAW out of
a column, and for nothing else). Code that must store an envelope as it
is, the rotation sweeps and the backfills, writes with raw SQL, which the
extension does not see. A value is sealed once because Prisma copies the
arguments for each extension, one operation records which field of which
object it sealed (`SealRecord`), and a client carries each encryption
layer once; so no column may be named by two layers
(`tests/guardrails/encryption-layers-own-disjoint-columns.test.ts`). A
read opens the same fields a write seals, through real relations only,
and only a value with the SHAPE of an envelope (`isSealedEnvelope`): a
shorter or malformed one is text and is returned as stored, and one with
the shape that does not decrypt still refuses the read. Rows written
before this rule that begin with a prefix are repaired with
`scripts/seal-prefixed-text.ts` (dry run by default;
`docs/epic-b-encryption.md`, "Values that begin with a prefix"); a key
rotation seals the ones in the rows it sweeps.

**Anything that walks stored ciphertext walks `encryptedColumns()`**
(`src/lib/db/encrypted-columns.ts`), never the manifest: the extension also
encrypts a column that only shares a manifest field's name
(`Policy.description`, `Cve.summary`). Both rotation sweeps walked the manifest
alone, and a workspace rotation left such values under the key it then dropped.
A write-once trigger on any of those columns must admit the re-wrap, to `v1:`
as well as `v2:` (older ones admit only `v2:`, so the master-key sweep seals
under the tenant's DEK a row that refuses `v1:`).

Key hierarchy: `DATA_ENCRYPTION_KEY` (master KEK) wraps a per-tenant
DEK on `Tenant.encryptedDek`. New tenants get a DEK at creation via
`createTenantWithDek` (from `src/lib/security/tenant-key-manager.ts`);
existing tenants get one via `scripts/generate-tenant-deks.ts`.
Ciphertexts carry `v1:` (global KEK, legacy) or `v2:` (per-tenant
DEK) envelope — the middleware dispatches per-value on read.
A wrapped DEK has two forms and `unwrapDek` reads both: `v1:`, and `dk1:`
under a derivation of its own (`wrapKeyMaterial`). `dk1:` is the one WRITTEN,
for a new tenant and a rotated DEK, while `DEK_WRAPPED_UNDER_OWN_KEY` in
`src/lib/security/dek-wrap-activation.ts` is `true`; an existing DEK keeps its
`v1:` wrap until the next master-key rotation re-wraps it. Setting the
constant to `false` rolls the writer back; never deploy a build from before
that file, because its `unwrapDek` refuses `dk1:`.

**GAP-03 — production fail-fast.** The master KEK is REQUIRED in
production. Three independent checks each refuse to start a prod
process whose `DATA_ENCRYPTION_KEY` is missing, shorter than 32
chars, equal to the documented dev fallback, or still a template's
placeholder (`isPlaceholderEncryptionKey`; the primary key only, so a
deployment can rotate off one):

  1. zod schema in `src/env.ts` — fires at module load, `superRefine`
     on the field reads `process.env.NODE_ENV` directly.
  2. startup hook in `src/instrumentation.ts` (web) +
     `scripts/worker.ts` (BullMQ worker) + `scripts/scheduler.ts`
     (deploy-time scheduler) — exits 1 with `[startup] FATAL: …`.
     The web and worker tiers additionally run an encrypt → decrypt
     sentinel (`runEncryptionSentinel`) to catch keys that pass
     structural checks but break HKDF/AES; the scheduler runs the
     presence check only.
  3. Compose `:?error` syntax in `docker-compose.prod.yml` /
     `docker-compose.staging.yml` / `deploy/docker-compose.prod.yml`
     — aborts container start before the app process is spawned.

Dev gets the in-source fallback key (`encryption-constants.ts`) with
a WARN log on every server start; test gets the same fallback
silently. The fallback is well-known + refused in prod, not secret.
The runtime + structural enforcement is unit-tested in
`tests/unit/security/startup-encryption-check.test.ts` +
`tests/unit/env.test.ts`, and the wiring across all five surfaces
is locked by `tests/guardrails/encryption-key-enforcement.test.ts`.

Master-KEK rotation: **set BOTH `LOOKUP_HASH_KEY` (#5071) and
`DERIVED_SUBKEY_KEY` (#5500) to the CURRENT (outgoing)
`DATA_ENCRYPTION_KEY` value and deploy that FIRST**, then set
`DATA_ENCRYPTION_KEY_PREVIOUS` alongside
the new primary, under which `decryptField` falls back
transparently. The deterministic lookup hashes (`hashForLookup` —
`User.emailHash` and friends) get no such fallback: they are an
INDEX, not a ciphertext, so the stored hash IS the lookup key and a
miss reads as "no such row". While they derived from the KEK, a
rotation broke every email-based sign-in, SSO/OAuth account match
and invite redemption from the first request. Unset,
`LOOKUP_HASH_KEY` reproduces the old derivation exactly, so no
stored hash moves and no backfill is needed; a production boot with
`DATA_ENCRYPTION_KEY_PREVIOUS` set and it unset REFUSES to start.

`DERIVED_SUBKEY_KEY` is its SIBLING and the same story for every
HKDF subkey (#5500): the four audit sampling seeds — the workpaper
draw is specified as re-derived identically by every sweep, which is
why the daily sweep is idempotent — the assistant answer seal, and
the MCP exchanged-token signing key, whose `kid` names the API key
rather than a signing-key version. None has a previous-key fallback,
so a rotation re-decided every sampled population and invalidated
every stored seal and outstanding token, silently. Unset it
reproduces the old derivation exactly; a production boot mid-rotation
with it unset REFUSES to start, naming it. It is deliberately NOT the
same variable as `LOOKUP_HASH_KEY`: an index can never rotate, a
signing key should be able to, and one secret for both would mean
neither could move without the other.
Admins trigger the v1→v2 re-encryption sweep via
`POST /api/t/{slug}/admin/key-rotation`, which enqueues the
background job in `src/app-layer/jobs/key-rotation.ts`. The job
re-encrypts every `v1:` ciphertext under the new primary KEK and
re-wraps the tenant's DEKs, the previous one too while a DEK rotation is
open, only while the row still holds the wraps it read. Tables with no
`tenantId` are swept by `scripts/rotate-global-pii.ts`. When every tenant,
deleted and purged ones included (their kept records need their DEK),
reports zero `v1:` rows under the old key and that script ran clean,
remove `DATA_ENCRYPTION_KEY_PREVIOUS` from env.

Per-tenant DEK rotation (generating a fresh DEK for a single
compromised tenant without touching the global KEK) is implemented
at `rotateTenantDek` in `src/lib/security/tenant-key-manager.ts`.
The admin surface is `POST /api/t/:slug/admin/tenant-dek-rotation`,
gated by `admin.tenant_lifecycle` (OWNER-only). The flow:
atomic UPDATE moves the old wrapped DEK into
`Tenant.previousEncryptedDek` and writes a fresh wrapped DEK to
`Tenant.encryptedDek`; the response is 202 + a job id for the
`tenant-dek-rotation` BullMQ sweep that re-encrypts every v2
ciphertext under the new DEK. **A key is retired only once nothing is
sealed under it**: other processes use the key they cached for up to 30
seconds (an earlier build's, for as long as it runs), so the previous DEK
stays for 24 hours (`tenant_previous_key_hold()`; the trigger
`tenant_data_key_guard` refuses an earlier clear from any writer). The
daily `data-lifecycle` job then runs the sweep again, and it clears
`previousEncryptedDek` only after reading every value back under the new
key alone. A second rotation is refused until then. Mid-flight reads remain correct via
`decryptWithKeyOrPrevious` in the encryption layer — primary first,
fall back to previous on AES-GCM auth failure. The per-tenant DEK
fallback is locked in by
`tests/guardrails/tenant-dek-rotation-fallback.test.ts`.

**See `docs/epic-b-encryption.md`** for deployment order,
rotation runbook, observability signals, rollback procedure, and
the full test coverage map.

### Defense-in-Depth (Epic C)

Five complementary controls. Treat them as one system — each
sub-epic has the others as backstops.

**Runtime DAST layer (OWASP ZAP).** Alongside the *static* gates
(CodeQL SAST, Trivy container CVEs, npm audit) there is now a *dynamic*
one: the nightly `.github/workflows/dast.yml` boots the full app +
Postgres + Redis and runs an OWASP **ZAP Baseline** (passive) scan,
publishing SARIF to the Security tab (one analysis per role,
`category: zap-baseline-<role>`) + an HTML artifact + an auto-issue.
The scan is **authenticated and multi-role** — a matrix logs in as each
seeded role (owner / editor / reader / auditor / client, and the PM module's
owner and reader) through the real
NextAuth credentials flow and scans that role's reachable surface. Note
that is per-role PASSIVE surface coverage, NOT broken-access-control
detection; BAC is enforced and tested at the app layer.

The weekly **active** scan has also shipped, as
`.github/workflows/dast-full.yml` (Sundays 05:00 UTC, OWNER and PM owner
sessions, SARIF `category: zap-full` and `zap-full-pm-owner`).

The nightly baseline is **BLOCKING** since 2026-08-29 (`fail_action:
true`, `continue-on-error` removed) — the 2026-07-24 sunset had lapsed
36 days, and the flip was evidenced against the downloaded report JSON
of three nightlies plus one weekly: zero un-allowlisted alerts, zero
HIGH+, highest observed risk Medium. Removing `continue-on-error`
matters beyond findings: `action-baseline` calls `core.setFailed` on
zap-baseline.py exit 3 ("could not scan the target") REGARDLESS of
`fail_action`, so it was also masking a scan that never ran as a green
nightly. The weekly ACTIVE scan is blocking too, since 2026-10-12: its
dated deferral expired, the guard failed the next day as designed, and
it was flipped the same way (a red Sunday run expects triage, not
dismissal). Its HIGH+ gate was never deferred.

The guard no longer accepts a non-blocking scan silently: a deferral
must carry `DAST-NON-BLOCKING-UNTIL: <YYYY-MM-DD>`, which
`tests/guardrails/dast-workflow-pinning.test.ts` PARSES and compares
against the current date. The previous check only asserted that some
date-shaped string existed beside `fail_action: true`, so no passage of
time could turn it red — the missed flip was the symptom, that was the
defect. The false-positive allowlist is `.zap/rules.tsv`, shared by
both workflows; note an `IGNORE` there silences a pluginId at EVERY
risk level, so `.zap/assert-no-high-risk.mjs` reads ignored alerts too
and fails on riskcode>=3 whether allowlisted or not.
See **`docs/dast.md`**. Guarded by
`tests/guardrails/dast-workflow-pinning.test.ts`.

**C.1 — API permission middleware.** Wrap every privileged API
handler with `requirePermission(<key>, …)` from
`@/lib/security/permission-middleware`. The key is a typed dotted
literal (`'admin.scim'`, `'risks.create'`, …) derived from
`PermissionSet`. Denials emit a hash-chained `AUTHZ_DENIED` audit
entry (`category: 'access'`) and surface as a generic 403 — the
key itself is never echoed to the client. The route ↔ map sync is
guarded by `tests/guardrails/api-permission-coverage.test.ts`;
new admin/privileged routes MUST add a rule in
`src/lib/security/route-permissions.ts` and use
`requirePermission(...)`. The legacy `requireAdminCtx` /
`requireWriteCtx` / `requireRoleCtx` helpers no longer exist — they were
removed on 2026-05-21 and `tests/guardrails/no-legacy-admin-guard.test.ts`
keeps them from returning.

**Two layers, and they are not interchangeable.**
`api-permission-coverage.test.ts` is LAYER 1 — a curated
`PRIVILEGED_ROOTS` population where only a LITERAL
`requirePermission(...)` in the route file counts. A usecase-layer
`assertCan*` does NOT satisfy it and must never be allowed to: a
`requirePermission` denial writes a hash-chained `AUTHZ_DENIED`
row, an `assertCanAdmin` denial writes nothing. Accepting the
weaker mechanism on that population was measured, once, at a net
strictness regression across 25 routes.

`tests/guardrails/api-route-has-some-authorization.test.ts` is
LAYER 2 (#2099) — additive, over EVERY `src/app/api/**/route.ts`
file. It asks only *"is there any authorization on this path at
all?"*, satisfied by a route-level gate, an `assertCan*` reached
through the call graph (`tests/helpers/route-authorization-graph.ts`,
3 module hops), or a declared exempt class whose credential check
CI still verifies is present. **It makes no ordering, sufficiency
or liveness claim** — a check that runs after the destructive
write passes it. The residual with no authorization at all is
ZERO, pinned by exact equality — both original members were fixed
rather than reclassified (#2109 csp-report GET, #2108 avatar reads),
and a route reaching that bucket is a finding to fix, not an entry to
add. A new route lands
IN by default: adding one under an existing exempt prefix still
fails until it is triaged. See
`docs/implementation-notes/2026-08-22-api-authorization-two-layers.md`.

**C.2 — Secret detection.** Local pre-commit hook
(`.husky/pre-commit` → `scripts/detect-secrets.sh`) scans staged
files; CI guardrail (`tests/guardrails/no-secrets.test.ts`) walks
the whole tree. Both load patterns from `.secret-patterns` (one
source of truth). Carve-outs: inline
`// pragma: allowlist secret` for one-off lines, or move fixtures
under `tests/fixtures/secrets/` (auto-skipped). Pre-existing
placeholder fixtures live in `REPO_BASELINE` in the guardrail; add
to that array only with a written `reason`.

**C.3 — Session hardening.** A `UserSession` row is minted on every
sign-in (NextAuth `jwt` callback → `recordNewSession`) carrying
`ipAddress`, `userAgent`, `expiresAt`, `lastActiveAt`. Every JWT
pass calls `verifyAndTouchSession`. A revoked or expired row makes the
callback THROW `SessionRevokedError` (`src/lib/auth/session-revoked.ts`), and
NextAuth then treats the session as invalid: `getServerSession` / `auth()`
return `null`, so every server gate refuses it. It used to return the token
with `error: 'SessionRevoked'` and every claim intact, and nothing read the
flag, so no revocation signed anybody out. Never go back to flagging. The
throw must also sit outside the fail-open `try`, or a revocation is swallowed
as a telemetry failure. Per-tenant policy lives on
`TenantSecuritySettings.maxConcurrentSessions` (overflow → revoke
oldest by `lastActiveAt` ASC) and `sessionMaxAgeMinutes` (caps
`expiresAt` at insert time). The admin UI lives at
`/admin/members` — Sessions column + modal + per-row revoke,
backed by `GET/DELETE /api/t/:slug/admin/sessions`. "Sign Out Other
Sessions" (`security/sessions/revoke-current`) stamps the caller's
OTHER `UserSession` rows and keeps the one named by the request JWT's
`userSessionId` (#4117); it bumps `User.sessionVersion` only when that
session cannot be identified. Revoke All (`revoke-all`, ACTIVE members
only, the caller's current session kept) and per-user revocation bump
`sessionVersion` AND stamp the rows — the version bump stays the
coarse-grained backstop for a token whose row was never written. Signing
ONE person out — per-user or one device — of an OWNER or AI_ADMIN needs
`admin.owner_management`, as deactivating one does
(`assertMayRevokeSessionsOf`, `REVOKING_OWNER_MANAGED_SESSIONS_IS_OWNER_TIER`;
owner decision, 2026-10-25); Revoke All does not ask it, being the incident
lever. Both, and a workspace's removal from its organization, end EVERY session
only of a person this workspace may reach that far (`splitByReach`, Epic 1
"Membership creation is explicit"); for anybody else they stamp only the
`UserSession` rows opened for this workspace, bump nothing, and say so
(`reach: 'THIS_WORKSPACE'`, `usersLimitedToThisWorkspace`).

**An open stream answers to the authority that opened it.** A
`text/event-stream` response outlives the check that admitted it, so the bell's
stream, the run tail and the assistant's turn each hold `guardStream`
(`src/lib/http/stream-guard.ts`) over `streamAuthority`
(`src/app-layer/stream-authority.ts`: the session row, `sessionVersion`, the
ACTIVE membership, or the key and its agent, and the route's permission). It
asks before anything is delivered on an answer older than 5 seconds, and once a
minute while idle, and ends the stream after 15 minutes; a refusal and an
unreadable answer both end it. It never touches `lastActiveAt`: an open tab is
not a person at work. PM's change notices, A2A and MCP `subscriptions/listen`
keep their own re-checks. A new stream holds the guard or names its own in
`tests/guards/open-streams-reask-authority.test.ts`.

**Personal notifications are a person's.** Listing, marking and streaming them
refuse an API key and an agent (`assertActingAsPerson`, 403 `NOT_A_PERSON`),
whatever the key's scopes: a key's `userId` is its creator, not its holder.

**C.4 — Audit event streaming.** Every committed audit row is
fired through `streamAuditEvent` into a per-tenant in-memory
buffer (lazy-imported by `appendAuditEntry` so cold-start cost is
zero for tenants without streaming configured). Flush happens on
100 events OR 5 seconds, HMAC-SHA256-signed
(`X-Inflect-Signature: sha256=<hex>`), POSTed to
`TenantSecuritySettings.auditStreamUrl`. The HMAC secret is on
the same row (`auditStreamSecretEncrypted`), encrypted at rest via
the Epic B field-encryption manifest. A flush reads that row in the
tenant's OWN context (`runWithAuditContext`), never in the one its timer
inherited, and settings it cannot read keep the batch in the buffer,
counted as a failed delivery and logged, and are asked again with a
back-off. Fail-safe — the audit row is
already committed, so a broken SIEM never undoes the write.
Privacy-aware payload — free-text `details` is dropped, only
structured `detailsJson` ships. The Prisma audit extension's diff
(`detailsJson.after`, `diffJson.before` / `after`) names a person
column — `PERSON_COLUMNS` in `src/lib/security/person-columns.ts`: a
person's name, address or login, plaintext, ciphertext or lookup hash —
in `changedFields` and `withheldFields`, never its value (#5950 part 2,
owner decision 2026-11-25). Every `String` / `Json` column named like an
e-mail or a name is classified there, as a person column or as not one
with a reason, or `tests/guardrails/audit-person-columns-classified.test.ts`
fails; the workspace sender settings are configuration and keep their
values. The auth rows' `detailsJson.auth.identifierHash` is the keyed
`hashForLookup` of the address, equal to `User.emailHash`; nothing
matches rows on it, and rows written before #5950 keep their unsalted
16-character SHA-256 prefix. Actor is opaque `userId` +
`actorType`, never email. Each batch delivery gets up to 3 attempts
(original + 2 retries) with linear backoff (1 s, 2 s). Kill-switch
via `AUDIT_STREAM_RETRY_ENABLED=0`.

**An audit row names a person by id only** (#5950, owner decision
2026-11-25): no e-mail address and no name, in `details` or `detailsJson`.
The person is `detailsJson.targetUserId`, or the row's `entityId` when that
is their record; a person with no account yet (an invitee, a vendor
respondent) is named by the record holding the address. The trail is
immutable, so an erasure leaves only the id. A reader resolves the id while
the person exists (`auditPersonRef` in `src/lib/audit/audit-person.ts`, read
by the Audit log page; the org page resolves an invite's id). The lint rule
`local/no-person-identity-in-audit-payload` holds every writer, with no
exemption list. Rows written before #5950 keep what they hold.

**C.5 — Server-side rich-text sanitisation.** Use
`sanitizeRichTextHtml` / `sanitizePlainText` /
`sanitizePolicyContent` from `@/lib/security/sanitize` BEFORE
persisting any user-supplied rich-text. Already wired into
`policy.createPolicy`, `policy.createPolicyVersion` and
`task.addTaskComment` (the former `issue.addIssueComment` was deleted
with the retired `/issues` routes), plus the further write paths
enumerated in `RICH_TEXT_COVERAGE` in
`tests/guardrails/sanitize-rich-text-coverage.test.ts`. New write paths
that accept HTML or comment text MUST sanitise at the usecase
layer (not just at render time) — render-time sanitisation alone
would leave the row dangerous to PDF export, audit-pack share
links, and future SDK consumers reading the row verbatim. The
allowlist (tags, attributes, link schemes) is in
`src/lib/security/sanitize.ts`; do not widen it without a security
review.

**A stored file is read from the store its record names**
(`getProviderByName(record.storageProvider)`), never `getStorageProvider()`,
which is for new writes. An object of which only the key is kept goes through
`findObjectByKey` / `deleteObjectByKey` with its owner
(`tests/guards/stored-objects-read-from-their-own-store.test.ts`, no allowlist).
Whatever must hold a whole file in memory asks its size first and refuses or
skips by name one over `MAX_IN_MEMORY_BYTES` (100 MB), never the product's
upload limit; everything else streams (`servedFileResponse`). The S3 client
sends `Content-MD5` and no SDK checksum (`WHEN_REQUIRED`): the SDK's default
signs an empty body's checksum into presigned uploads.

**A stored file's size is `Float`** (`FileRecord.sizeBytes`,
`Evidence.fileSize`), never `Int` (it stops at 2 GiB) or `BigInt`
(`JSON.stringify` throws in the audit writer); a CHECK keeps it whole and not
negative. Show one with `formatBytes(bytes, locale)`. In a migration use
`SET lock_timeout` … `RESET`: `prisma migrate deploy` runs each statement in
its own transaction, so `SET LOCAL` has no effect.

**Uploads are not checked for viruses** (owner decision 188, 2026-12-26). A
file is blocked only when its stored `scanStatus` is `INFECTED`
(`isDownloadAllowed`); a new file stays `PENDING`, which means nobody checked
and is never shown. Every function that records a file through
`FileRepository.createPending` refuses a hash found infected before
(`refuseIfHashKnownInfected`), except the evidence-import ZIP, which nobody can
open and whose entries each ask
(`tests/guards/upload-paths-refuse-known-infected-files.test.ts`). The project
module alone scans its files, with `CLAMAV_HOST`.

**See `docs/epic-c-security.md`** for the unified operator
runbook (env vars, verification commands, rollback procedures,
failure modes) and `SECURITY.md` for the responsible-disclosure
policy.

### Isolation & Sanitisation Completeness (Epic D)

Epic D closed three concrete gaps left after Epic C. Each is now
guarded by a CI ratchet so the regression surface is small.

**D.1 — `UserSession` RLS.** The Epic C.3 `UserSession` table
shipped without RLS policies. It now carries a single asymmetric
`tenant_isolation` policy (`USING (tenantId IS NULL OR own) WITH
CHECK (own)`) plus the canonical `superuser_bypass`, with `FORCE
ROW LEVEL SECURITY` enabled. The single-policy form is mandatory
because `tenantId` is nullable: a split `tenant_isolation_insert`
policy would be a permissive sibling that lets `app_user` UPDATE a
NULL row to any tenantId. `UserSession` is listed in
`SINGLE_POLICY_EXCEPTIONS` in `tests/guardrails/rls-coverage.test.ts`,
where the post-loop sanity check verifies the asymmetric `qual` +
`with_check` shape is real — a future "simplify" PR that strips
either clause fails CI. See migration
`prisma/migrations/20260423150000_epic_d1_user_session_rls/` and
`tests/integration/user-session-rls.test.ts` for the seven
behavioural assertions (own-INSERT accepts; foreign-INSERT rejects;
NULL-INSERT-under-app_user rejects; NULL-row-claim-to-other-tenant
rejects; etc.).

**D.2 — Encrypted-field write paths sanitised.** Five usecase
files (`finding`, `risk`, `vendor`, `audit`, and the control-test-plan
usecase now at `usecases/control/test-plans.ts`) wrote
to encrypted free-text columns without server-side sanitisation.
Encryption protects confidentiality at rest; sanitisation protects
every downstream renderer (UI, PDF export, audit-pack share link,
SDK consumer reading the row verbatim) that decrypts and reads the
field. All five now route user-supplied free text through
`sanitizePlainText` (or, for surfaces that share the call shape,
the per-file `sanitizeOptional` helper that preserves the
undefined/null/string three-state contract). The
`tests/guardrails/sanitize-rich-text-coverage.test.ts` ratchet has
no numeric floor any more: it derives the rich-text inventory from
`ENCRYPTED_FIELDS` in `src/lib/security/encrypted-fields.ts` and fails
unless every encrypted business-content model is classified in exactly
one of `RICH_TEXT_COVERAGE`, `NON_RICH_TEXT_MODELS` or the ratcheting
`KNOWN_UNCOVERED`. A new encrypted free-text column therefore fails CI
until somebody sanitises it or writes down why it need not be. The
companion
`tests/unit/security/sanitize-write-paths.test.ts` carries 19
write-path assertions — one positive XSS-strip per call site.

**D.3 — Legacy `requireAdminCtx` migrated to `requirePermission`.**
Seven tenant API routes (billing × 3, security/sessions × 2,
security/mfa/policy PUT, sso) used the legacy role-tier guard,
which threw a 403 but **did not write an `AUTHZ_DENIED` audit
row** and was invisible to the Epic C.1 permission guardrail. All
seven now use `requirePermission(...)` — denials audit cleanly,
and `tests/guardrails/api-permission-coverage.test.ts` now treats
`billing/`, `sso/`, and `security/` as privileged roots with five
self-service routes (own MFA enrolment, own session revocation)
explicitly listed in `EXCLUDED_ROUTES` with written reasons. The
canonical pattern for new admin routes is
`requirePermission('<key>', handler)` — now the *only*
admin-authorization guard: the legacy `requireAdminCtx` /
`requireWriteCtx` / `requireRoleCtx` helpers were removed
(2026-05-21) once every route had migrated, and the ratchet
`tests/guardrails/no-legacy-admin-guard.test.ts` keeps them from
returning.

**See `docs/epic-d-completeness.md`** for the Epic D operator
runbook (verification commands, rollback procedures, the five
self-service security carve-outs, the asymmetric-RLS rationale).

### Observability & Operational Hardening (Epic E)

Three remediations that close the operational gaps left after Epic D.
Treat them as one subsystem — each protects a different blast-radius
class for the same deploy event.

**E.2 — Audit-stream retry + idempotency key.** `deliverBatch` in
`src/app-layer/events/audit-stream.ts` now attempts each batch up
to 3 times (original + 2 retries) on `408 / 429 / 5xx / network
throw`. Linear backoff (1 s, 2 s). Every attempt carries the SAME
`X-Inflect-Batch-Id` header — deterministic from
`(tenantId, schemaVersion, eventIds)` via `computeBatchId` in
`src/app-layer/events/webhook-headers.ts`. The same id doubles as
`X-Inflect-Idempotency-Key`, so consumer SIEMs dedupe retries with
zero retry-aware code on our side. Kill-switch via
`AUDIT_STREAM_RETRY_ENABLED=0` (force single-POST for debugging a
misbehaving SIEM without redeploy). Delivery is fully instrumented
with OTel metrics — `deliverBatch` calls `recordAuditStreamDelivery`
once per batch (success/failure counter + an attempts histogram for
retry pressure + a duration histogram), `streamAuditEvent` calls
`recordAuditStreamBufferOverflow` when a per-tenant buffer sheds an
event at the hard cap, and an `audit_stream.buffer.depth` observable
gauge reports backlog. Audit-stream failures deliberately do NOT
gate `/api/readyz` — the path is out-of-band + fail-safe (the audit
row is already committed); escalation is alert-based on the metrics.
See `docs/implementation-notes/2026-05-21-audit-stream-observability.md`.

`webhook-headers.ts` is the canonical module for any future outbound
webhook in the repo (SCIM push, billing fanout, per-tenant SIEM
pluralisation). Every caller uses `buildOutboundHeaders(...)` and
`computeBatchId(...)` — never spell `X-Inflect-*` header names
inline, never hand-roll dedupe keys.

**E.3 — Graceful shutdown.** On a rolling deploy the process receives
SIGTERM. Without a drain handler it loses work: per-tenant audit-stream
buffers (irreversible — events never reach the SIEM), the agentic runs
it is executing (abandoned RUNNING, later reaped to FAILED), OTel span
batches still in the `BatchSpanProcessor`, and Sentry errors still in
the transport queue. `installShutdownHandlers()` in
`src/lib/observability/shutdown.ts` handles them in the order
most-to-least costly to lose: audit buffers first, then
`pauseInFlightRuns` (leaves this process's runs resumable), then OTel,
then Sentry. Between the run pause and OTel it also closes open
run-replay streams and cuts open assistant streams with a reason; both
are synchronous and never throw, so they carry no budget. Each budgeted
stage is bounded by its per-stage budget from
`src/lib/observability/shutdown-budget.ts` so a slow exporter never
blocks past the container's grace period (k8s default 30 s). The four
budgets sum to `SHUTDOWN_STAGES_TOTAL_MS`, which must stay under
`SHUTDOWN_TOTAL_CEILING_MS` (20 s), leaving the rest of the grace
period for Next.js's own HTTP-drain handler running in parallel. Every
stage is guarded so a throw in one never skips the later ones. The
handler never calls `process.exit` — `next start` owns the process lifecycle. Registration happens in
`src/instrumentation.ts::register()`, after all `init*` calls, and
is idempotent under HMR via a module-level flag. SIGINT gets the
same treatment. A second SIGTERM falls through to Node's default
(via `process.once`) so an escalating runtime can always terminate.

Paired shutdown helpers live beside their init counterparts:
`shutdownTelemetry` in `src/lib/observability/instrumentation.ts`,
`shutdownSentry` in `src/lib/observability/sentry.ts`. Both are
bounded, idempotent, never throw — the handler composes them as
stable contracts.

**E.4 — HIBP guardrail.** `tests/guardrails/hibp-coverage.test.ts`
locks in the invariant that every API route ingesting a
user-chosen password MUST import AND call
`checkPasswordAgainstHIBP`. Mirrors the
`sanitize-rich-text-coverage.test.ts` template: a curated
`HIBP_REQUIRED_ROUTES` list (`auth/register`, `auth/change-password`,
`auth/reset-password`) paired with a structural scan of
`src/app/api/**/route.ts` for password-shaped Zod fields. An
in-memory mutation regression proof confirms the detector catches
removals. The structural scan auto-fails any new route that parses
a `password` / `newPassword` / `currentPassword` Zod field without
registering — define password schemas inline in the route file so
the scan sees them.

**See `docs/epic-e-observability.md`** for the Epic E operator
runbook (verification commands, rollback procedures, how to add a
new password-handling route, how to add a new outbound webhook).

### Finishing Touches (Epic F)

Small, independent remediations that close the long tail after
Epic E. Each landed as a focused PR; treating them as one "epic"
was purely a scheduling convenience.

**F.2 — `rotateTenantDek` reserved (since superseded).** Originally
landed as a stub at
`src/lib/security/tenant-key-manager.ts::rotateTenantDek(tenantId)`
that threw a runbook-carrying error pointing at the master-KEK
rotation workaround. The reservation included a new
`Tenant.previousEncryptedDek String?` column from migration
`20260424010000_add_tenant_previous_encrypted_dek`, paired with a
CHECK constraint (`previousEncryptedDek IS NULL OR !=
encryptedDek` — silent key-mixing guard) and a partial index for
the eventual sweep-rotations query.

The real implementation has since landed (see the "Field
Encryption" section above). The reservation paid off: the
implementation slotted in without a schema change and without any
caller-signature break (the function now takes an options object
instead of a single id; the only previous caller was the stub
test itself). Integration test renamed to
`tests/integration/tenant-dek-rotation.test.ts` — happy-path swap
+ double-rotation rejection + the original CHECK-constraint
assertion preserved verbatim.

**F.3 — `HttpMethod` union + sentinel comment.** The route
permission matcher previously did
`rule.methods.map((m) => m.toUpperCase()).includes(upperMethod)`
per gated-route request. The new `type HttpMethod = 'GET' | 'POST'
| 'PUT' | 'PATCH' | 'DELETE'` union enforces uppercase at compile
time, so the hot path drops the `.map(...)` allocation.
Ratchet: `tests/guardrails/route-permissions-uppercase.test.ts`
catches `as` casts, lowercase union-member additions, and type
widening back to `readonly string[]`. Separately, `encryption.ts:141`
now carries a three-state sentinel comment explaining that
`_lastPreviousKeySource: string | null | undefined` uses all three
states deliberately (undefined = never checked, null = checked-no-key,
string = checked-with-key-source).

**F.4 — SECURITY.md + detect-secrets.** `SECURITY.md` now documents
GitHub Security Advisories as the private-by-default primary
reporting channel (no fabricated security email). `scripts/detect-secrets.sh`
uses `git diff --cached --name-only --diff-filter=ACMR` so renamed
files with staged secrets still get scanned.

**See `docs/epic-f-finishing-touches.md`** for the Epic F operator
runbook (verification commands, rollback procedures, how to add a
new DEK-lifecycle verb to `tenant-key-manager`).

### Access Control & Tenant Onboarding (Epic 1)

Closes the audit's GAP-01 (Critical): OAuth sign-in no longer
silently grants ADMIN on the oldest tenant. Authentication and
tenant membership are now orthogonal — sign-in alone authenticates
the user; tenant access requires an explicit grant via one of the
allowlisted paths.

**Role model.** The `Role` enum has six values:
`OWNER | ADMIN | EDITOR | READER | AUDITOR | AI_ADMIN`. OWNER is strictly
superior to ADMIN — it gains `admin.tenant_lifecycle` (delete
tenant, rotate DEK, transfer ownership), `admin.owner_management`
(invite/remove OWNERs, assign OWNER role) and `admin.agent_ownership`
(own and receive an agent by transfer). ADMIN has every other
admin flag but explicitly denies those three. The `PermissionSet`
resolution in `src/lib/permissions.ts` hard-codes the distinction: the
`ADMIN` branch of `getPermissionsForRole` returns
`tenant_lifecycle: false, owner_management: false, agent_ownership: false`
explicitly. That is a value guarantee, not a type-level one (the declared
field type is `boolean`), so the custom-role path — which CAN express those
flags — is re-checked at runtime by `permissionsExceeding`.

`AI_ADMIN` (#3699) runs the agent register and can own and receive agents: every
agent key in `AGENT_ADMIN_KEYS` (`src/lib/permissions.ts` — register, register
view, tool exposure, policy card, kill switch, external tools, harness ingest,
third-party application scan ingest (`integrations_ingest`), agent-surface rules
scan ingest (`agent_rules_ingest`), probe-run ingest (`agent_probes_ingest`), agent ownership,
skill review, skill authoring) on top of READER's set, and
NONE of the tenant-wide admin keys (no `view`, `manage`, members, SSO, SCIM,
lifecycle, owner management or DSAR). It sits on READER's rung of the coarse
ladder (`ROLE_ORDER`), so `canWrite`/`canAdmin` are false
and no usecase gated on the coarse tier alone admits it; the agent usecases'
floor is `assertAgentGovernanceWrite` / `…Admin`
(`src/app-layer/policies/agent-governance.policies.ts`) — the coarse tier OR
the agent key the route requires, a strict superset of the floor it replaced.
It is declared LAST in the enum because three job actor pickers sort
`TenantMembership.role` ascending to find the most senior member, and it must
never sort ahead of ADMIN. **It has exactly two writers** (deploy 2): an OWNER
on the members page, moving an existing member in or out (`MEMBER_ROLE_CHANGE_ROLES`
+ `OWNER_MANAGED_ROLES` — an ADMIN can do neither), and an Entra group mapping an
OWNER made, at sign-in and on a SCIM Groups push. Every other writer reads
`ASSIGNABLE_TENANT_ROLES` (`src/lib/roles.ts`), which still excludes it, and
`tests/unit/ai-admin-role-writers.test.ts` holds the census.

**Membership creation is explicit.** Eight allowlisted paths can write a
`TenantMembership` row today:
(a) `redeemInvite` in `src/app-layer/usecases/tenant-invites.ts` —
token-bound, email-bound, atomically consumed via an `updateMany`
with `acceptedAt IS NULL AND expiresAt > now()` predicate. A leaked
token is burnt on email mismatch.
(b) `createTenantWithOwner` in `src/app-layer/usecases/tenant-lifecycle.ts` —
platform-admin tenant bootstrap, gated by `PLATFORM_ADMIN_API_KEY`
(constant-time compared via `verifyPlatformApiKey`).
(c) `/api/auth/register` — credentials self-service signup. It is NOT `AUTH_TEST_MODE`-gated: the route carries no such gate and the Credentials provider (`id: 'credentials'` in `src/auth.ts`) is always registered, so a self-registered production account is usable. Its only throttle is `TENANT_CREATE_LIMIT` (5/hour). Whether public signup should be open is an open product decision — see the note at the top of `src/app/api/auth/register/route.ts`.
Plus the legitimate SSO + SCIM provisioning paths, the two Epic O-2 org
paths (`org-provisioning.ts` fans ADMIN rows into every tenant under an
org for an existing ORG_ADMIN; `org-tenants.ts::createTenantUnderOrg`
writes the OWNER row), and the staging-only seed route. Every site is
allowlisted in `tests/guardrails/no-auto-join.test.ts` with a
one-line reason; a ninth-not-listed site fails CI. `OrgMembership` has
its own `ALLOWLISTED_ORG_MEMBERSHIP_SITES` list in the same file.

**SCIM invites a person who already has an account.** `POST /Users` makes an
ACTIVE membership only for a new account, for an earlier membership here, or
for an ACTIVE member of another workspace of the same organization. Anybody
else gets an invitation (`usecases/scim-invited-users.ts`): the `TenantInvite`,
marked `scimProvisionedAt`, is the SCIM resource, its id stays the person's
after they join, and it says `active: false` until they accept. Not an INVITED
membership: only an ACTIVE one opens a workspace (`resolveTenantContext`). The
answer is built from the request and the invitation, never from the account,
and signing in does not redeem it (the link does).

**A membership does not say the person agreed to it; `acceptedAt` does.**
`TenantMembership.acceptedAt` is set only by the person's own act (a redeemed
link, creating the workspace, signing up with it; an invitation redeemed at
sign-in counts only for somebody who belongs to no other customer) or copied
from the organization's row. SSO JIT, a SCIM-made account and a direct
organization add leave it NULL.
`src/lib/auth/membership-agreement.ts` is its one reader for an administrator's
acts that land on the ACCOUNT (`sessionVersion`, every `UserSession`,
`User.name`): allowed when it is set or the person belongs to no other
customer, else limited to this workspace and reported as such. The
data-subject register applies the first half in SQL, twice, and the two change
together: `scopedToTenantMembers` and the table's row policy, which also admit
a request recorded here (`recordedInTenantId`). A new writer of the account
from a workspace asks `readPersonReach`.

**Middleware tenant-access gate.** `/t/:slug/**` and
`/api/t/:slug/**` require the URL's slug to appear in the JWT's
`memberships[]` array — R-1 replaced the old single-slug `tenantSlug`
check, so a multi-tenant user passes for any tenant they hold. Mismatch → `/no-tenant` (web) or `403 cross_tenant_access_denied`
(API); a user with no memberships at all gets `/no-tenant` or
`403 no_tenant_access`. Uses the JWT claim only — no per-request DB hit. Carve-outs
for `/invite/<token>`, `/api/invites/**`, and `/no-tenant` itself.
Logic lives in `src/lib/auth/guard.ts::checkTenantAccess`.

One more carve-out, and it is a credential rather than a path (#2224): a
request to `/api/t/**` carrying `Authorization: Bearer iflk_…` falls
through at the edge before this gate — it has no cookie for the gate to
read, and `getToken()` returns null for an API key, which is what 401'd
the entire documented partner flow for its whole life. The bypassed check
moves into the handler: `getTenantCtx` refuses a key whose tenant is not
the slug in the URL. `matchTenantApiKeyRequest` in `guard.ts` is the
recogniser, and it is deliberately narrow — `/api/t/**` plus an `iflk_`
Bearer, nothing else, because the fall-through also skips the admin-role
and MFA gates. The edge never decides whether a key is REAL; the handler
does (`tryApiKeyAuth` throws 401 rather than falling back to the cookie).

**A key bound to an agent answers to that agent at REST too** (#4481, owner
decision 2026-10-29). `tryApiKeyAuth` calls `assertAgentKeyMayActAtRest`
(`src/lib/agentic/agent-key-rest-gate.ts`) for every key with an `agentId`.
A kill in force (platform, tenant or agent scope) or any status but ACTIVE
refuses the key with a 403 and an `AUTHZ_DENIED` row (gate `agent_key_rest`),
and a kill state that cannot be read fails the request. Before it, only the
MCP funnel read the agent, so killing or suspending an agent left its key
reading over REST. It does NOT hold a key to its agent's tool grants on REST:
REST reach is still the key's scopes intersected with its principal. So a key
meant for `/api/mcp` carries only the scopes its grants need. `/api/mcp` asks the
same two questions of everything it answers with content: a tool call, a resource
and its list, templates and completions, a prompt, and each poll of a
subscription (`assertAgentNotStopped` in `src/lib/mcp/authorize.ts`).

**A key can be made to reach MCP tools only through an exchanged token** (#5004).
`TenantApiKey.requiresTokenExchange` is set at creation (only on a key with an MCP
scope) and never changed; re-issue the key to move it. `completeMcpAuthentication`
refuses such a key presented directly at `/api/mcp` — after the per-key budget,
before the registration gate — with a 403 and an `AUTHZ_DENIED` row (gate
`token_exchange_required`); its `ifxt_` token from `POST /api/mcp/token` is
admitted. It starts no agent run either (`startWorkflowRun`), because a run's tool
calls carry no audience. REST routes are unaffected.

**Last-OWNER protection — two layers.** Usecase layer
(`updateTenantMemberRole`, `deactivateTenantMember`, `removeTenantMember`)
counts ACTIVE OWNERs and throws `forbidden('Cannot demote/deactivate the last
OWNER...')`. DB trigger `tenant_membership_last_owner_guard` is the
backstop — raises SQLSTATE P0001 on any UPDATE or DELETE that would
leave a tenant with zero ACTIVE OWNERs, catching bypass attempts
(raw `deleteMany`, code paths that forget the check). The two-step
`transferTenantOwnership` flow uses this: promote the new OWNER
first (count=2), then demote the old (count=1, trigger satisfied).
**Both layers serialise per tenant before they count** (#5388): the
trigger takes `pg_advisory_xact_lock(hashtext('tenant-owner:' || tenantId))`
before its count, and the member usecases, the transfer and the
access-review close take the same key FIRST in their transaction
(`lockTenantOwners`, `usecases/tenant-owner-lock.ts`), before reading the
membership or writing any row. Under READ COMMITTED two OWNERs demoting
each other at once each counted the other as still an owner and both
committed; now the loser waits and gets the usecase's own last-OWNER 403.
Keep the trigger function VOLATILE: its count reads a fresh snapshot only
because it runs after the lock.

**Invitation flow.** Admin POSTs to `/api/t/:slug/admin/invites` →
`createInviteToken` creates a 256-bit base64url token with 7-day
expiry. The token is in the returned link (`url`) and nowhere else: the row
holds its SHA-256 (`tokenHash`, physical column `token`,
`src/lib/auth/invite-token.ts`), as `OrgInvite`'s does, and no write or listing
returns even that (`INVITE_SELECT` / `ORG_INVITE_SELECT`). So a link is shown
once, and sending it again is inviting the address again, which mints a new
one. User clicks `/invite/<token>` → preview page → "Sign in to
accept" sets a 10-min HttpOnly cookie and redirects to `/login`.
After OAuth, the signIn callback reads the cookie and calls
`redeemInvite`. Step 1 (atomic claim) commits standalone so
Step 2 (email binding) can burn the invite on mismatch without
rolling back the claim — leaked tokens are unusable on first failed
attempt.

**See `docs/epic-1-access-control.md`** for the Epic 1 operator
runbook (verification commands, rollback procedures, how to add a
new tenant-membership creation path).

### RBAC & Permissions

- `src/lib/permissions.ts` — `PermissionSet` (granular UI flags) resolved from the user's role
- Built-in roles: `OWNER`, `ADMIN`, `EDITOR`, `READER`, `AUDITOR`, `AI_ADMIN`, `EXTERNAL_AUDITOR` (Prisma enum `Role`; see the Epic 1 "Role model" paragraph for `AI_ADMIN`, and the next bullet for `EXTERNAL_AUDITOR`)
- **`EXTERNAL_AUDITOR` holds nothing, reaches one namespace, and has one writer**
  (#6041, auditor step 12, deploy 1 of 2; `docs/auditor-workspace-design.md`). It is
  the enum's LAST value (job actor pickers sort `role asc`; the two that pick an
  accountable person also exclude it), on rung 0 of every coarse ladder, with an
  all-false permission set (`noPermissions()`): its reach is its own grant on the
  request context (`ctx.externalAudit`), never a permission key, so no
  route reading a `<domain>.view` key admits it. It reaches only
  `/t/:slug/external-audit/**` and GET `/api/t/:slug/external-audit/**` (plus the
  MFA challenge and enrolment paths), held three times: the edge
  (`checkExternalAuditorAccess`, GET/HEAD only), `getTenantCtx` / `getLegacyCtx`
  (`EXTERNAL_AUDITOR_SCOPE`; the namespace has its own builder, `getExternalAuditCtx`,
  never this one), and the `(app)` layout, which refuses it on every page but its tenant's two
  MFA pages, read from the path the middleware stamps (`PATHNAME_HEADER`). The
  namespace has its own frame beside `(app)` (owner decision 2026-12-02), so the
  product's sidebar, bell and assistant are never an External auditor's. It is in
  `BUILT_IN_SCOPE_ROLES` (both built-in-scope CHECKs widened), in
  `NEVER_GROUP_MAPPED_ROLES`, and in no writers' list; a membership holding it is
  never moved into a product role (members page, campaign MODIFY: 409
  `EXTERNAL_AUDITOR_MEMBERSHIP_HAS_ITS_OWN_PANE`). **Its writer** (#6044, Step 15,
  deploy 2): an invitation from the External auditors pane, `inviteExternalAuditor`
  (`usecases/external-auditors.ts`), which writes the invitation
  (`writeExternalAuditorInviteInTx` in `tenant-invites.ts`, its only caller) and its
  grant in ONE transaction; `createInviteToken` still refuses the role. Redemption
  makes the membership only while that grant stands, and moves the grant onto it in
  the same transaction; it refuses a person already ACTIVE in the workspace (409),
  and the sign-in auto-redemption skips them before the claim. Revoking stamps the
  grant and nothing else (owner decision 2026-12-03): the membership stays and reads
  "nothing shared", and a revoked grant is final (remove the member, invite again).
  `tests/unit/external-auditor-role-writers.test.ts` is the census (one `WRITERS`
  entry); `tests/guards/external-auditor-grant-single-write-seam.test.ts` holds the
  grant tables to those two files.
  Keep the scope refusals in `getTenantCtx` / `getLegacyCtx` as helpers taking the
  role as a value: written inline on `ctx` they read as a route authorization to
  `route-authorization-graph` and would pass every route that builds a context.
  **Its grant** (#6042, Step 13): `ExternalAuditorGrant` (+ `…Area`, `…Cycle`;
  membership or invite, CHECK exactly one; required expiry; download is EVIDENCE
  only, two CHECKs). `getExternalAuditCtx` refuses an API key and any other role
  (`NOT_EXTERNAL_AUDITOR`) and reads the grant FRESH onto `ctx.externalAudit`
  (`src/lib/external-audit/authority.ts`); none, revoked or expired is the empty
  authority. `src/app-layer/policies/external-audit-scope.ts` is the ONLY reader:
  `assertCanReadExternalAuditArea` (an `AUTHZ_DENIED` row per refusal, expiry
  re-checked at use) and one where-builder per area. A builder never returns
  "everything": no live grant, or `CYCLES` with no live cycle, is
  `{ id: { in: [] } }`, never `undefined`, and deleting a cycle only narrows.
  `CYCLES` reaches the controls mapped to the live cycles' frameworks, applicable
  or not, what links to them, and findings attached to a cycle or its audits
  (owner decisions 2026-12-02); packs are FROZEN or EXPORTED only.
  `ExternalAuditorGrantTemplate` is configuration and is never read for
  authority (a unit test reads both modules for it).
  **Its reads** (#6043, Step 14): GET-only routes under
  `/api/t/:slug/external-audit/` (`[area]`, `[area]/[id]`,
  `files/[fileId]/download`), all through ONE module,
  `usecases/external-audit-reads.ts`. Every read asks the area assert FIRST,
  reads through the scope builder, is never cached (`cachedListRead` keys
  ignore the grant), and selects a projection that names NOBODY (owner
  decision 2026-12-02: no owner, assignee, executor, creator, user id, name or
  address; a unit test walks every `EXTERNAL_AUDIT_*_SELECT`). A linked
  control, audit or cycle outside the scope is left out; an out-of-scope record
  is a 404. The download reuses every member gate (`serveEvidenceFileInTx` in
  `usecases/evidence.ts`, with the caller's own holder rule) and records
  `EVIDENCE_DOWNLOADED`; the pack view is the share page's
  `buildSharedPackView` with `omitPeople`. `externalAudit` is a permission bag
  to `route-authorization-graph`, so the assert's `throw` branches count as
  decisions; keep them reading `ctx.externalAudit` inline.
  `tests/unit/external-auditor-namespace-confinement.test.ts` keeps
  `getExternalAuditCtx` inside the namespace and its routes GET-only.
  **Its pages** (#6043, Step 14b): the frame (`external-audit/layout.tsx`,
  through `load.ts`) shows a banner from `getExternalAuditOverview`, which
  describes the caller's own grant and reads no register; the granter's
  display name is the ONE person the namespace names. Areas are read-only
  `EntityListPage` lists (no selection) with a side sheet; a pack opens
  `SharedPackView`, the share page's rendering, over the people-free payload.
- **`CLIENT` holds nothing, reaches one namespace, and has one writer**
  (Infleqt Audit 2a, #6231, deploy 1 of 2; 2c, #6233, deploy 2;
  `docs/infleqt-audit-roadmap.md`).
  A person at an audited company, in an audit-edition workspace. It is built
  exactly as `EXTERNAL_AUDITOR` above: the enum's LAST value, rung 0, an
  all-false set (`noPermissions()`), in `BUILT_IN_SCOPE_ROLES` (both CHECKs
  widened by `20261211160100`) and `NEVER_GROUP_MAPPED_ROLES`, in no writers'
  list, excluded by the two job actor pickers that exclude the External
  auditor, and never moved into a firm role (members page, campaign MODIFY:
  409 `CLIENT_MEMBERSHIP_STAYS_CLIENT`). It reaches only `/t/:slug/client/**`,
  GET `/api/t/:slug/client/**`, the writes in `CLIENT_WRITE_TEMPLATES`
  (3b; exact method and template, never cross-site) and MFA, held three times: the edge
  (`checkClientAccess` / `clientRefusalSlug`, `src/lib/auth/client-paths.ts`),
  `getTenantCtx` / `getLegacyCtx` (`CLIENT_SCOPE`), and the `(app)` layout
  (`appFrameRefusalHome` sends each confined role to its own home). The
  namespace's builder is `getClientCtx`: a Client only (`NOT_CLIENT`), an
  audit-edition workspace only (`NOT_IN_EDITION`), never an API key.
  `tests/unit/client-role-writers.test.ts` is the census; its one `WRITERS`
  entry is `tenant-invites.ts`.
  **Its writer** (2c, #6233): the Client people section of the Members page
  (audit edition only, `admin.members`), `inviteClientPerson` /
  `setClientLevel` in `usecases/client-people.ts`, which every verb refuses
  outside the audit edition by NAME (`editionAdmitsTenantRole` admits every
  role in the whole product). The invitation is `writeClientInviteInTx` in
  `tenant-invites.ts`, its only caller `client-people.ts`; it carries the level
  (`TenantInvite.clientLevel`, CHECK `TenantInvite_client_level_iff_client`)
  and refuses anybody whose membership here is in another role, any status
  (`CLIENT_INVITE_OTHER_ROLE`, owner decision). Redemption (link or sign-in)
  makes the membership at that level, refuses an ACTIVE member, another role
  and a workspace that left the edition, and every other invitation refuses a
  Client's membership (`CLIENT_MEMBERSHIP_STAYS_CLIENT`) and a pending Client
  invitation. A level change is in place, audited `CLIENT_LEVEL_CHANGED`; the
  email is in the inviter's language (`inflect_locale` cookie).
  **Its MFA** (2d): a Client always owes a code. `effectiveMfaPolicy` in
  `src/lib/auth/workspace-mfa.ts` reads a CLIENT membership's policy as
  REQUIRED, and every reader asks it (`workspacesAskingForCode`, so the
  refresh and the beyond-the-claim gate too; `getUserMfaStatus`). Sign-in also
  adds the Client workspaces from the token's own claim
  (`alwaysAskedTenantIds`) AFTER the policy reads, so a failed read cannot
  let a Client through, after every sign-in method, SSO included (owner
  decision). A partner or manager resets it from the Client people section
  through the existing `DELETE /security/mfa/enroll`.
  **Its hardening** (2H, #6235). The census also reads `prisma/` and
  `scripts/` (a migration counts as a writer only on an UPDATE…SET or an
  INSERT; a CHECK comparing the role is a reader), and its one entry there is
  the dev and CI seed's Client, which no build or deploy runs.
  `tests/unit/client-confinement-every-route.test.ts` runs the real
  middleware as a Client over every route and page OUTSIDE the tenant
  populations: each one reached is public, refused on the server (every
  handler reaches `getTenantCtx` or `getLegacyCtx`, read per handler through
  `route-authorization-graph`), or a named `OWN_ACCOUNT` entry with its reason.
  `tests/guards/client-evidence-through-request.test.ts` holds that a
  declaration the Client namespace reaches reads evidence or a file only
  beside `clientEvidenceRequestWhere` / `assertClientMay`, and that the edge
  refuses a Client every tenant evidence and file route; the upload behaviour
  is 3H's. The nightly DAST matrix has a `client` role (`client@acme.com` in
  the seed's audit firm, workspace `acme-client`), whose login passes its MFA
  challenge with `.zap/pass-mfa.mjs` and fails unless the namespace home
  answers 200.
  **Its frame** (3a, #6236): `t/[tenantSlug]/client/layout.tsx`, beside
  `(app)`. It leads with the client company (the workspace) and names the
  audit firm (its organization) beside it, read by `loadClient` and nothing
  else of the firm; it carries `LocaleSwitcher`, a link to `/account/profile`,
  a Help link to the client's guides on the help site (5b,
  `src/lib/edition/help-links.ts`; an audit firm's account menu has a Help row
  to its own) and a sign-out, and one navigation link, Requests (3b).
  **Its requests** (3b, #6237; owner decisions 61-66):
  `usecases/client-evidence-requests.ts`, each act behind `getClientCtx` and the
  2b scope. The home is the grouped request list (4Ua, #6444: `RequestGroups`, shared with the auditor's list; by audit, folding; "My" / "Team" requests, one switch with the dashboard; accepted hidden until shown), with My Day beside it (4Ud, #6447: `usecases/evidence-request-my-day.ts`, the auditor's `getMyDay` and the client's `getClientMyDay`; late, due today and the next seven days in the person's own zone, working days from `src/lib/working-days.ts`, Bulgarian holidays included); the firm keeps notes on a request (4Ue, #6448: `AuditEvidenceRequestNote`, one writer `usecases/evidence-request-notes.ts`, fieldwork only, each note its author's to edit or delete, `noteText` encrypted, never selected by a client read); the firm attaches template files for the client to download (4Uf, #6449: `AuditEvidenceRequestTemplate`, one writer `usecases/evidence-request-templates.ts`, changed under the request's own edit rule, its record shared only by copy-forward and deleted with its last holder, a download writing no audit row but still the egress ledger); the firm names three request fields once for all its clients (4Ug, #6450: `AuditFirmRequestField` / `…Value`, organization rows, one writer `usecases/firm-request-fields.ts` for the firm's owners and admins, read by a workspace only through `lib/audit-evidence-requests/firm-fields.ts`; a request's `firmFieldValue1Id`..`3Id` hold a live value of its own firm's field in that slot, held by a SECURITY DEFINER trigger; values retire, never delete; clients read them); the firm tags its requests (4Uh, #6451: `AuditEvidenceRequestTag`, one writer `usecases/evidence-request-tags.ts`, created by typing and offered from the tags the workspace's own requests carry, one per request by its lower-case key, put on and taken off by fieldwork at any status, copied forward always, never selected by a client read); each side of a request has a primary (4Ui, #6452: `isPrimary` on the requester and requestee rows, exactly one while the side has anybody, held by the database alone (partial unique index, a row added to an empty side becomes it, deleting it promotes the next by `createdAt`, a move checked at commit); a writer only moves it, through the request's edit (`primaryRequesterId` / `primaryRequesteeId`), firm only; a label and an order, never a recipient rule; the client sees both); a draft may carry a release date (4Uj, #6453: `releaseOn` and three companion columns on the request, set together, a draft's only, cleared by trigger whenever a request leaves draft; set by somebody who could open it now, in the form, on the page or for many drafts of one audit (`POST …/evidence-requests/release`), taken off by whoever may edit it; the hourly `evidence-request-release` job opens it from 08:00 that day in `NOTIFICATIONS_TZ` through `openEvidenceRequests` AS ITS SCHEDULER, re-read by `resolveMemberContextWithReason`, one act per audit, scheduler and email choice, and `release.dueOn` refuses a draft somebody changed meanwhile; a release that cannot be done clears the date, keeps `releaseFailedOn` / `releaseFailure` from a closed list and bells the requesters and the scheduler, never retried; copy-forward never copies it); each firm person may switch one request's bell (4Uk, #6454: `AuditEvidenceRequestBell`, one writer `usecases/evidence-request-bells.ts`, GET/PUT `…/evidence-requests/:id/bell`; no row is DEFAULT, today's rules; ON hears every step and comment of that request whatever decision 69's general switch says; OFF hears nothing from it, due reminders and a failed release included; read by every bell writer of a request through `notifications/evidence-request-bells.ts`, and counted only while its person is an ACTIVE firm member holding `audits.view`; a Client holds none, so one asked is always told; never copied forward); the firm restricts one request on the client (4Ul, #6455: three columns, `restrictClientVisibility` / `…Downloads` / `…Colleagues`, all off by default; `src/lib/audit-evidence-requests/restrictions.ts`; read by the 2b rule set as `ClientRequestFacts.restrictions`: with visibility only the client users asked see it, `clientEvidenceRequestWhere` included, so a manager not asked loses it everywhere; with downloads a Client downloads only its own uploads (`assertClientMayDownloadItem`, a colleague's file offered by name only, `canDownload`), the firm's templates and the firm's side untouched; with colleagues no Client adds colleagues (`CLIENT_REQUEST_COLLEAGUES_LOCKED`); set by whoever may edit the request at any status before acceptance (`restrictionRefusal`, a submitted request included), in the form, on create and edit, and `PUT …/evidence-requests/:id/restrictions`, audit edition only, each change audited `EVIDENCE_REQUEST_RESTRICTIONS_CHANGED` with before and after; copied forward; a Client sees which apply and changes none); each item a client adds carries a description (4Um, #6456: `itemDescription`, encrypted, at most 500 characters, refused rather than cut; given with the upload or link and changed only by its adder under `clientItemRemovalRefusal`'s rule, `describeClientRequestItem`, POST `…/client/requests/:id/items/:itemId/description`, the tenth write template, audited `EVIDENCE_REQUEST_CLIENT_ITEM_DESCRIBED` without the text; shown on both sides, a name-only file included; acceptance copies it into the Evidence row's description before the provenance sentence, and the freeze trigger then admits only a re-wrap); both lists export what they show as an Excel file (4Un, #6457: `usecases/evidence-request-export.ts`, narrowed by the list's own functions in `lib/audit-evidence-requests/list-filter.ts` from the state the button sends, so the file and the screen cannot differ; a Client's read is `readClientRequestsForExport` under the 2b scope, never a note, a tag or a draft; the firm's notes go in as a count; a list past the 500-request read refuses, never exports part; the auditors' one-audit CSV is unchanged); the firm relates requests to each other (4Uo, #6458: `AuditEvidenceRequestRelation`, one row per pair in id order (CHECK), any two requests of the workspace whatever their audits, one writer `usecases/evidence-request-relations.ts`, audit edition only, fieldwork links and unlinks at any status while the audit of the request acted FROM is live (this year's request may name one of last year's completed audit), at most 20 a request, never copied forward, firm only: the Related tab is on the auditor's page and no client read selects one); an audit's request titles and descriptions take a find and replace (4Up, #6459: `previewEvidenceRequestReplace` / `replaceInEvidenceRequests`, pure rules in `lib/audit-evidence-requests/find-replace.ts`, the text found literally, case ignored unless asked; each request decided by the edit rule, so only the caller's own drafts, open and returned requests change and the rest are listed with a reason; the apply names each request with its preview's fingerprint and a compare-and-set, so a request changed since is skipped, never changed blind; audited per request as an edit (`via: 'find_replace'`) plus `EVIDENCE_REQUESTS_REPLACED`, at most 500 at once, nobody told, audit edition only); the request page is the shared `RequestPageBody` (4Ub, #6445: facts column, folding description, Documents / Discussion / History tabs, the next step in the header via `ActionCluster`), and a client's read carries the requesters and a `history` built by `requestHistory` (`src/lib/audit-evidence-requests/history.ts`) from the same stamps the auditor's tab reads, never the drafting; an
  item is an upload or a web link (`AuditEvidenceRequestClientItem`, `webAddress`
  encrypted, CHECK `…_kind_shape`, frozen by trigger), held on the request ALONE
  until an acceptance promotes each into the register (`promoteClientItemsInTx`
  in the ACCEPT transaction: an Evidence row, the request link, the item
  stamped). An upload is `storeUploadAlone` (never deduplicated,
  so a removal deletes nobody else's bytes); only its adder removes it, Open or
  Returned, not once promoted (`clientItemRemovalRefusal`). RECALL is the
  Client's own step, not the status machine's (`CLIENT_RECALL`): a requestee or
  a manager, SUBMITTED only, back to OPEN, bell `EVIDENCE_REQUEST_RECALLED` to
  the requesters. Files are served by `serveClientItemFile`
  (`services/client-request-files.ts`), which reads nothing: each caller reads
  the item beside its own gate. Comments are the auditors' thread
  (`listClientRequestComments` / `addClientRequestComment` in `comments.ts`).
  `ctx.client` is a permission bag to `route-authorization-graph`, so keep the
  scope asserts reading it inline, as `ctx.externalAudit`'s are.
  **What the request screens hold** (4UH, #6460; both products, decision 171):
  a request never sent is the auditors' own, cancelled or not (`neverSent` /
  `NEVER_SENT_WHERE` in `lib/audit-evidence-requests/rules.ts`; never test
  `status === 'DRAFT'` for visibility); an edit form sends only what changed
  with `expectedUpdatedAt`, and a request that moved since is refused 409
  `EVIDENCE_REQUEST_CHANGED`, so whatever changes what a form would put back
  moves `updatedAt`; every client write locks the request's row first
  (`lockVisibleRequest`), and so do the auditors' steps and evidence links
  (`lockRequest`); a decision names the submission it was made on
  (`expectedSubmittedAt`: another one is 409 `EVIDENCE_REQUEST_CHANGED`, and an
  ACCEPT that names none is refused while the client holds items on the
  request), which the page sends from `useReadSubmission`; a list cut at 500 is read again with the audits and
  statuses chosen applied by the database (`listNarrowing`), newest audit first,
  and an export judges its cap after that; an act over many requests writes them
  together (`createEvidenceRequestsInTx`) under `REQUEST_BULK_TX`; what is due
  in an audit is due only while it is live (`LIVE_AUDIT_STATUSES` in
  `lib/audit-lifecycle.ts`).
  **An audit dataset is complete or it does not exist** (6a, decisions 191-194;
  `docs/implementation-notes/2026-12-26-audit-datasets.md`): every reader asks for
  `COMPLETE`. `AuditDatasetRepository` is the only file that touches its tables, the
  summaries' apart. Its
  rows go in as array literals it builds itself, 2,500 to a transaction with the
  cursor, never by a delegate or as JavaScript arrays, and no CHECK judges a value,
  because the error would print the row. The batch size is part of the hash
  version. A source gives exactly its kind's cells, and text as `canonicalText`
  (trimmed, NFC, any blanks one space, without the marks Unicode lists as showing
  nothing; joiners stay in a name and are refused elsewhere, and a Cyrillic `А` is not
  a Latin `A`), or the same data would have two hashes and one item two codes; both
  passes ask it of every line. A line's value is `kinds.ts`'s: the amount, or quantity × price rounded
  per line to 6 decimals; a figure is whole only when its filled-line count equals
  its line count. No log line, error or audit row names a cell, a header or an
  error's own message. Saved mappings are in `EXCLUDED_MODELS`, because the trail
  would record the client's headers. Audit edition only, and a person's only, also
  to read (`tests/guards/audit-dataset-single-write-seam.test.ts`).
  **A client's file is imported by a job that trusts nothing of its start** (6b;
  `docs/implementation-notes/2026-12-27-audit-dataset-import.md`): only a file a
  client sent on an ACCEPTED request, by a person doing fieldwork who holds
  `evidence.download` (`mayImportDatasets`), and person, edition, audit, request
  and the file's SHA-256 are asked again when it runs. A dataset names the client's
  item, never the `FileRecord`, so the firm's retention period can still delete the
  file. How a file is read is its declaration (`lib/audit-datasets/reading.ts`),
  applied by the pure `read-line.ts` alone, which the page's sample uses too. A
  column that was not mapped is absent (`presentColumns`), which is never a zero.
  One import runs at a time in the whole deployment (`audit-dataset-turn.ts`):
  waiting sets `nextTryAt` and counts nothing; `restarts` counts a lease that
  lapsed or a run that threw, and a stored batch sets it back to 0. A refusal of
  the whole file lists no rows, because the check stopped before its end.
  **A large file is loaded at a pace and never by night** (6c, decisions 192, 195
  and 196; `docs/implementation-notes/2026-12-27-audit-dataset-large-imports.md`): a
  batch of 2,500 starts at least 250 ms after the one before it, an import or a
  summary never works from 00:00 to 05:30 UTC (`pausedUntil`), and both stop at a
  place they can go on from when the worker is told to stop. Resuming replays the
  file and compares the hash chain; it never trusts a position. The row limits are
  `limits.ts`'s alone and stand on a memory measurement of the built worker: measure
  again before raising one. Room in the workspace and on the disk is asked before the
  first line and on every resume (`noRoomFor`). A store silent for a minute ends the
  run, which is tried again. Whoever does fieldwork cancels; the
  lease stays with the stopping run, so nothing starts beside it.
  Its pages (`/audits/datasets`) refuse through one loader, `datasets/load.ts`, and
  offer what the server's `can` says. The form's rules are the pure
  `lib/audit-datasets/import-draft.ts`.
  A guess is never an answer: the currency, VAT and signs follow the headers and
  the sample until the person says otherwise (`said`), the decimal sign is asked
  of each column that leaves it open (never taken from another), and a totals row
  or days Excel may have swapped refuse the file until somebody says otherwise.
  The seal asks once more whether the request is accepted and the person may
  import, holding the request's row (`noLongerAllowed`).
  **A dataset is added up once, or not at all** (6d, decision 197;
  `docs/implementation-notes/2026-12-27-audit-dataset-summaries.md`): by item, by
  item and month, by group and month, written only by `AuditDatasetSummaryRepository`
  in the imports' own turn. A summary's transaction turns index scans, nested loops
  and parallel workers off, its sums must equal the dataset's, and it becomes READY by
  an update that asks for `COMPLETE`, or rolls back. Opening balances and internal
  transfers are never in, out, or a last movement. What each figure is per kind is
  `summaries.ts`, and how one may be read `summary-reading.ts`: a figure is whole only
  when its count equals the lines, "as at" a month end is read by month, and what has
  no answer is refused by name (a month past the data, a later file with its own
  opening balances), never answered with the last figure there is. Above
  1,500,000 item-months it is `PARTIAL`, without that table. A partner or a manager
  may remove a COMPLETED audit's lines by hand once there are summaries; the dataset
  stays `COMPLETE`, so whoever reads lines also asks `linesRemovedAt IS NULL`.
  **The inventory work reads the client's data and never writes it** (7a, #6255;
  `docs/implementation-notes/2026-12-28-audit-inventory-register.md`):
  `AuditInventoryReadRepository` is SELECT only and every statement asks for
  COMPLETE and READY. What an audit's data is enough for is the pure
  `lib/audit-datasets/column-uses.ts`, asked by the page and by each procedure,
  which refuses with the same code; whether a list has values is asked of its
  items, never of its total, and a column blank on every row is missing
  (`filledColumns`). A list agrees with the accounts to the cent (`agreementOf`),
  never while rows of it have no value. Codes are searched and ordered in byte order
  (`COLLATE "C"`), by two partial indexes; measure at a million items before
  changing a statement of the register. The auditor's own records are only added
  (`audit_inventory_added_only`), a correction is another record, and one is
  matched to a list by its content hash. In the side menu the longest address
  that fits is marked (`lib/nav/active-href.ts`), because the page is under
  `/audits`.
  **A test count** (7b, #6256;
  `docs/implementation-notes/2026-12-28-audit-inventory-count-day.md`) is drawn by
  one SQL statement held to a plain walk over the lines
  (`tests/helpers/inventory-draw-reference.ts`), and keeps all that is needed to draw
  it again. A draw never holds the audit while it reads; it takes the row at the end
  and asks everything again. Counting holds it shared (`lockStatusShared`). Whatever
  a person counting reads is BLIND: `…/counts/[countId]/sheet`, every answer and every
  refusal of `audit-inventory-counting.ts`, and the PDF have no figure of the book, no
  number of another person, and do not say whether something found is in the list;
  `audit-inventory-count.test.ts` holds their exact keys. What a line's entries say is
  `standingOf` (`lib/audit-inventory/count.ts`), which the SQL of `progressOf`
  repeats. `readDatasetUses` names the counts not set aside, and a new kind of work
  on a dataset names itself there.
  The desk's own rules: every estimate reads what CAN be drawn (`drawableOf`), never the
  list's total, and two lists are one when their content or their file and sheet are the
  same (`ofOneList`), which is when a second draw needs a reason.
  A number is kept on the phone before it is sent (`lib/audit-inventory/waiting-numbers.ts`
  over the neutral `lib/hooks/unsent-work.ts`), and so is what has no Save yet
  (`typing-numbers.ts`, never sent), per workspace, person and count, and what is
  stored holds only their declared fields: never a name, code, place,
  note, spot or figure of the book (`tests/rendered/stock-count-waiting-numbers.test.tsx`).
  It goes again with the same key; a refused one holds back its own line and is
  discarded only by the person. A number is measured against what the person KNEW when
  they began to type (`knew` in `CountEnterClient`), and a saved one passes on what it
  knew plus itself, never the total of the server's answer, so a colleague's part saved
  meanwhile is asked about and never added to in silence. A part of their OWN they did
  not know of (`areMine`: a lost answer) is corrected, not added. The entry is on the page,
  never in a window (#6915).
  **What a count found** (7b-2; `docs/implementation-notes/2026-12-29-audit-inventory-count-results.md`)
  is worked out on every read by `lib/audit-inventory/results.ts` and stored nowhere, in
  whole millionths with one sign: minus is a shortage, or books that are too high. The
  register and an item ask the same rules (`judgeStoredLines`). `AuditInventoryJudgementRepository`
  is the one writer of `AuditInventoryDecision`, `…SignOff` and `…Evidence`; the first two
  are only added to, and evidence is marked as taken off once, never deleted. A decision
  names the difference it speaks of and stands while that is still the difference and
  somebody counted it; a conclusion carries `standsOn`, the digest of every record under
  it, the figures it was given on (`figures`) and `rulesVersion`: a change of the rules
  raises `RESULTS_VERSION` and makes no conclusion old. A review is by another person
  with `audits.manage`. The page sends what is on the screen and never what it read again
  in silence, with the last decision or sign-off it showed (`after`), so nobody writes over
  a colleague unseen. The sentences are `results-words.ts`'s, for the page and the Excel
  file; each names what the sample is about, and whatever makes a shortage go without a
  decision (checked another way, another number before) is said beside the figures. Nothing is said of the whole while a line it needs has no answer or no
  comparison, a line that could not be counted is a whole error until it is checked another
  way, and too low is never set against too high. The program concludes nothing, and help
  texts do not call the methods confirmed (decision 201).
  **A valuation** (7c, #6257; `docs/implementation-notes/2026-12-29-audit-inventory-valuation.md`)
  is one SQL statement over every item (`AuditInventoryValuationSql.ts`), held to a plain
  walk in fractions (`tests/helpers/inventory-valuation-reference.ts`), and its rows are
  never changed: measure at a million items before changing it. `AuditInventoryRunRepository`
  is the one writer of a run; 7d and 7e hand it their own statement. Never set one item off
  against another. What cannot be tested has one reason and its value, and nothing tested
  never reads as nothing found. The words are "carried above what it can be sold for",
  never that something must be written down, and that materials for production need another
  test is always said. The form never fills in a cost of selling, a discount, a VAT rate or
  whether a cost includes VAT. Every listed figure can be worked out again by hand from what
  the file says (`valuation-steps.ts`), so a new step of the calculation is a new step there.
  A decision and a conclusion are the test count's, in the same tables.
  **An ageing** (7d, #6258; `docs/implementation-notes/2026-12-30-audit-inventory-ageing.md`)
  is one SQL statement too (`AuditInventoryAgeingSql.ts`), held to a plain walk
  (`tests/helpers/inventory-ageing-reference.ts`) over the one statement of its rules,
  `judgeAgeing` (`lib/audit-inventory/ageing.ts`). Both dates are always shown side by side;
  "at least" is never read as an age; an item step 1 calls moving is not counted back; a
  ticked movement type is in no date and no quantity; years of stock need 90 days covered.
  The thresholds are the auditor's, never a standard's, and a decision speaks of the item's
  value (owner decision, 2026-12-30): how much of it needs no writing down. The routes are
  the valuation's, and dispatch by `procedureOfRun`; a valuation's reader never reads an
  ageing as its own (`readRun`'s procedure).
  **A count on another day** (7e part 1, #6259; `docs/implementation-notes/2026-12-30-audit-inventory-comparison.md`)
  is pure rules (`compareCount`, `lib/audit-inventory/count-comparison.ts`) over sums the SQL
  reads (`AuditInventoryComparisonSql.ts`). Each line from its own day and edge of the day;
  parts on two days, units that differ and transfers that do not net out are not compared,
  never guessed. Nothing is left out unless the auditor ticks it; a file holding the
  opening stock as receipts is refused. The whole is said only of the count's own list, and
  not while a drawn line is not compared. Its `standsOn` holds the count's own mark, so
  anything recorded in the count after it makes it out of date.
  **A cut-off test** (7e part 2, #6259; `docs/implementation-notes/2026-12-31-audit-inventory-cutoff.md`)
  fixes what is in its window when it is made, so its figures stand after the client's
  rows are removed. A check is added, never changed: the server reads the document's lines
  and value from the file, the auditor gives only the day the goods moved (or "not
  produced"), and the last check of a document counts. The correction is worked out on
  every read (`lib/audit-inventory/cutoff.ts`), net and gross per currency, an error of no
  known value counted apart, never as a zero. `AuditInventoryCutoffRepository` is the one
  writer of its two tables; its sign-offs are the judgement repository's, source `CUTOFF`.
  **What an exception is raised as** (7f, #6260;
  `docs/implementation-notes/2026-12-31-audit-inventory-follow-ups.md` and `…-part-2.md`): 1 to
  50 lines of a count (`isRaisableLine`), found rows of one calculation (`RAISABLE_OUTCOMES`),
  items of one stock list that show a look (`looksOf`, the register's own filter, which a new
  look extends in both places), documents of one cut-off test whose LAST check is an error, or
  the latest balance that does not agree with its lists (one a time) become ONE
  finding or ONE draft request, written by the same `createFindingInTx` /
  `createEvidenceRequestInTx` the other writers use, in the transaction that adds the links
  (`AuditInventoryExceptionLink`, added and never changed, one writer
  `AuditInventoryExceptionLinkRepository`). Each exception is read from the database, never taken
  from the request, under the count's or the run's own hold and a turn per exception; one held
  by a LIVE follow-up of the same kind (a finding not in the bin, a request not cancelled) is
  409 `ALREADY_RAISED`; a cut-off document is one exception whichever of its checks a link names.
  An item's link keeps its code with no foreign key to the list, so a deleted file leaves the
  way back. The finding's title names the kind and the count, never an item; the
  request names no sample, method or threshold. The audit row names ids and a count only.
  **Its hardening** (7H, #6261; `docs/implementation-notes/2027-01-01-audit-inventory-hardening.md`):
  every page and calculation is timed at a million items by `npm run test:inventory-volume`
  (`tests/inventory-volume/`, run by hand, never in CI). Run it again before changing a statement
  of the inventory work, and keep its figures in that note. A statement whose CTEs are materialized
  runs with nested loops and merge joins off (`prepare`, `movementFacts`): the planner takes each
  CTE for one row, and the warnings read of an ageing scanned the list once per movement, 119 s at
  100,000 items. What the page says cannot be done and what the procedure refuses are one code
  on the same data (`audit-inventory-unavailable.test.ts`), a blank column as a missing one.
  **A margin is a run of the same machinery** (8a, #6262;
  `docs/implementation-notes/2027-01-01-audit-profitability-margin.md`): procedure `MARGIN`, its
  `stockDatasetId` the SALES file, a purchase-costs file a `PURCHASES` source, written by
  `AuditInventoryMarginSql.ts` and read at `/audits/profitability`. Its rules are
  `lib/audit-inventory/margin.ts`'s and `tests/helpers/margin-reference.ts` walks them plainly
  against the SQL. A line's cost is its own, else the same product's purchases in the SAME period
  (their value over their quantity, one unit or none), never an earlier period's (owner decision
  2027-01-01); a margin is given only where every line has a revenue and a cost, and otherwise is
  null with the counts, never a zero. Revenue is without VAT, divided once per line. Readiness is
  `marginReadiness` (`NO_SALES`, `NO_COST`), the same codes the usecase refuses with.
  **Its exceptions** (8b, #6263; owner decisions 2027-01-01) are outcomes of the same run, each
  with its own 10,000 rows, the largest `shortfall` first: `NEGATIVE` and `THIN` of a product's
  WHOLE margin over the run, `BELOW_COST` of its sales (quantity above nothing, never a return)
  below their own cost, and `SHARP_MOVE` the largest move of its rate between two periods one
  after the other, both with a whole margin on revenue above nothing. The thresholds (`thinPercent`,
  `sharpPoints`; the form offers 5 and 10) are the auditor's and kept in the run's parameters; a
  run of formula version 1 has none and found nothing. A decision speaks of the shortfall (a move's
  has a sign), through the judgement seam's `MARGIN` kit, and the rows are raisable follow-ups.
  **Its trends** (8c, #6264) are drawn from the stored run alone, on the chart platform: a rate is
  a stored margin over a stored revenue (`marginPercent`), and a period with no whole margin, or a
  group that sold nothing in it, is a gap (a series' value may be `null`), never a zero. A group
  opened lists its products through the results route's `group` (`=` and a name, or `-`); a
  product is listed under the group it was LAST sold in, while a group's figures and its `items`
  count every line sold in it, and the page says so.
  Every sign-out goes through `useSignOut` or
  `SignOutForm`, which ask while anything waits; the lint rule
  `local/sign-out-single-seam` holds that.
  **What only an audit firm has** (4UH, decision 168): My Day, notes, template
  files, tags, primary people, release dates, the per-request bell, the
  restrictions and the Excel export. Each usecase asks `assertInEdition` in its
  own file, after the caller's permission and before any input or row, and
  refuses `NOT_IN_EDITION`; an answer in Inflect Compliance LEAVES THE KEY OUT
  (`toView`), never null. The screens ask once (`useAuditRequestFeatures`) and
  are never the gate. What a Compliance workspace already stores stays, hidden;
  a stored bell choice is ignored there, and a stored release date still runs.
  The list, page, form and CSV are both products'
  (`evidence-requests-in-compliance.test.ts` holds the answers in both kinds of
  Compliance workspace, `request-edition-surfaces.test.tsx` the screens in both
  editions, each feature's own suite its answers in the audit edition). In Bulgarian a
  request is „заявка“ (decision 170, `evidence-request-wording.test.ts`).
  **Its colleagues** (3c, #6238; decisions 67-70): a manager adds colleagues on
  the request page (`addClientRequestColleagues`, the seventh write template),
  only adding, ACTIVE Clients only, five at most; each one added gets the
  OPENED bell. In an audit-edition workspace a request's auditors hear its
  status changes only with their own switch on
  (`TenantMembership.evidenceRequestStatusBells`, default off, one writer
  `setRequestStatusBells`, on the notifications page), applied in
  `notifyEvidenceRequestStep`; somebody asked to answer is always told, and a
  comment's bell is never held back.
  **Who is asked** (3d, #6239; decisions 71-72): in an audit-edition workspace
  a request is asked of ACTIVE Clients only. `mayAnswerEvidenceRequest`
  (`usecases/evidence-requestee-eligibility.ts`) is the ONE rule, read by
  `readEligibility` (every write) and by the roster's `evidence-requestee`
  audience (`listAssignableUsers`), so the "Asked of" picker offers exactly
  whom the write accepts; elsewhere it is `evidence.upload`, as before. The
  all-requests list's Request button asks which OPEN audit first.
  **Its bell** (3e part 1, #6240; decisions 73-76): the client frame carries
  the shared bell in `client` mode, reading `GET …/client/notifications`
  (`usecases/client-notifications.ts`: the caller's own rows whose link is in
  the client namespace) and marking with `POST …/client/notifications/:id/read`,
  the eighth write template. Every bell writer that may tell a Client about a
  request asks `readClientUserIds` (`notifications/client-links.ts`, the role
  read fresh) and links a Client to `/t/:slug/client/requests/:id`; a comment
  on a request rings the Clients it is asked of.
  **Its emails** (3e part 2, #6240; decisions 73-76): only a Client is emailed,
  in the workspace's language. A RETURN or REOPEN emails the ACTIVE Clients
  asked (`emailReturnedRequest`, after the step commits, keyed on the return's
  time); the daily due scan emails them at each window (keyed on the run-day);
  the Monday `client-request-digest` job (08:10 `NOTIFICATIONS_TZ`) emails each
  ACTIVE Client of a live audit-edition workspace with requests asked of them
  and waiting, and nobody with nothing waiting. Both jobs filter out a
  soft-deleted tenant (`tests/guards/cross-tenant-recipient-liveness.test.ts`).
  The summary is the only one a Client turns off:
  `TenantMembership.clientWeeklySummary` (default on), one writer
  `setClientWeeklySummary` (`usecases/client-weekly-summary.ts`), read and set
  at `…/client/notification-settings` (the ninth write template), from Email
  settings on the requests page. Every email about an audit firm's workspace
  links to the audit domain (5a, decision 183): templates link against
  `APP_URL` through `appLink`, and the SEND moves those links
  (`rebaseAppLinks`, `src/lib/edition/workspace-email-links.ts`, in
  `processOutbox` and the invitation email), so never build an audit link in
  a template and never move a host that is not `APP_URL`'s.
  **Its proofs** (3H, #6241; decisions 77-80): a client request read carries
  `uploadLimits` (`services/file-safety.ts`: the kinds in `FILE_ALLOWED_MIME`,
  and no size, decision 189), shown before a file is chosen;
  a refusal (`FILE_TOO_LARGE`, `FILE_TYPE_NOT_ALLOWED`, `FILE_INFECTED`) is
  worded in place by `uploadRefusalOf` (`components/client/upload-limits.ts`).
  Every file item on both sides carries `safety` (`fileSafetyOf`, the download
  gate's own rule): AVAILABLE, or FLAGGED for a file found infected before, and only
  AVAILABLE renders a link.
  `tests/integration/client-exchange-hardening.test.ts` proves decision 55 and
  the hidden draft and firm-only fields; `tests/e2e/client-exchange.spec.ts`
  runs the whole exchange with two auditors and two client users, in a client
  workspace the seed's partner opens for the run. `makeRequestContext('CLIENT')`
  has `canRead` false, as the real context builds it.
  Since 4UH (#6460) every act the request modules export has a row in
  `tests/integration/evidence-request-refusals.test.ts` saying who is refused it
  (a client, a sibling workspace of the same firm, somebody not asked), and
  every answer of the Client namespace is held to an exact list of keys in
  `client-request-payloads.test.ts`. A new act or a new key fails there until
  somebody decides who may see it.
  **Its dashboard** (4c, #6244; decisions 89-92): `getClientDashboard`
  (`usecases/client-dashboard.ts`) reads only through
  `clientEvidenceRequestWhere`, over planned and in-progress audits, and the
  home renders it above the request list (`ClientDashboard`). A manager's view
  is the company's or, with `?view=mine`, their own; a contributor's is always
  their own. Nothing asked is `figures: null`, never zeros.
  **Its level and scope** (2b, #6232): `TenantMembership.clientLevel`
  (`MANAGER` / `CONTRIBUTOR`), set exactly when the role is CLIENT (CHECK
  `TenantMembership_client_level_iff_client`), read fresh by `getClientCtx`
  onto `ctx.client` (an unreadable level is `CLIENT_LEVEL_UNREADABLE`, never a
  guess). `src/lib/client/scope-rules.ts` is the ONE rule set and
  `src/app-layer/policies/client-scope.ts` the ONE reader (`assertClientMay`,
  `assertClientMayAddColleagues`, `clientEvidenceRequestWhere`): visible
  statuses are an allowlist (Open, Submitted, Returned, Accepted); a contributor
  reads only requests asked of it, a manager all of them; link, submit and
  comment need the request asked of the person; adding colleagues is the
  manager's, only adds, and keeps the five-person cap. An unseen request is a
  404, a WHO refusal writes `AUTHZ_DENIED`, a WHEN refusal does not, and no
  `ctx.client` matches nothing. An ACTIVE Client is an eligible requestee in
  `readEligibility` without `evidence.upload` (and, since 3d, the only one in
  an audit-edition workspace).
  **How long its files are kept** (decision 24): `TenantSecuritySettings.clientFileRetentionYears`
  (1 to 15 years from the upload, NULL keeps them), one writer
  `usecases/client-file-retention.ts`: an OWNER or ADMIN in person, audit
  edition only, naming the period read and the past-due counts shown. It dates
  accepted uploads through the evidence retention flow, never over
  `Evidence.retentionSetBy = 'PERSON'`, and counts from the upload of the file
  the record holds now (`replacedFileRetentionInTx`);
  `purgeClientFilesPastPeriod` (nightly) deletes the other uploads and the
  firm's template files, only once the request or its audit is over, leaving
  name and date on the row. The client is never given a date. A job that
  deletes by a date or a period asks again in the transaction that deletes:
  the period through `heldPeriodInTx` (after a request's own lock), and
  a lapsed evidence row under its lock.
- **A read that turns members into recipients names the role.** A person
  re-invited as an External auditor or a Client can still be named on older
  records, and opens none of them, so the read carries
  `role: { notIn: [...CONFINED_ROLES] }` (`src/lib/roles.ts`), or one stored
  person goes through `resolveWorkspaceRecipient`. The exception is an evidence
  request: a Client hears of one it is asked for (`mayHearOfEvidenceRequest`).
  `tests/guards/workspace-notice-recipients-name-a-role.test.ts` holds it, with
  no exemption list.
- **`PROJECT_GUEST` holds nothing, reaches a list of the Islestone module's
  routes, and has no writer yet** (module map, 8.4f; `docs/pm/guests.md`). A
  person of another company in one or more projects, built as `CLIENT` above
  (rung 0, `noPermissions()`, `BUILT_IN_SCOPE_ROLES`, `CONFINED_ROLES`,
  `NEVER_GROUP_MAPPED_ROLES`, moved into another role by nobody: 409
  `PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST`), but with no namespace of their own.
  What they may open is `src/lib/modules/pm/contract/guest-routes.ts`, read by
  the edge (`checkProjectGuestAccess`), by `getTenantCtx`, which gives a listed
  request the keys of its level and nothing else (`PROJECT_GUEST_SCOPE`
  otherwise), and by the `(app)` layout; `getLegacyCtx` refuses the role. A
  route or page of the module on neither its list nor the closed one fails
  `tests/guards/pm-guest-routes.test.ts`. In the module they are GUEST, always
  and alone (`resolvePmRole`, two triggers), with a level in each project
  (`ProjectMember.guestLevel`: READ, COMMENT, CONTRIBUTE).
  `tests/unit/project-guest-role-writers.test.ts` holds that nothing gives the
  role before 8.4g.
- Custom roles: `TenantCustomRole` model with `permissionsJson` overrides, referenced via `TenantMembership.customRoleId`
- **A role-layered module's keys come from the person's role WITHIN the module**
  (owner decision 802; the Islestone module map, section 5; today only PM). The
  module's domains (`pm`, `pm_…`, from `src/lib/modules/pm/contract/roles.ts`)
  are in `PermissionSet` and `PERMISSION_SCHEMA`, all false in every inflect
  role's set; `withModuleRoles` lays them from the member's `TenantModuleRole`
  row, else the default from the inflect role (decision 817: OWNER → OWNER,
  ADMIN → ADMIN, EDITOR → MEMBER, READER and AUDITOR → VIEWER, AI_ADMIN and the
  confined roles none, but a `PROJECT_GUEST` is PM's GUEST). inflect's OWNER is
  always the module's OWNER, a confined
  membership holds none (two triggers refuse its row), and a workspace that does
  not hold the module holds none of its keys. There is ONE path from a
  membership to its keys, `permissionsForMembership`, which every resolver calls
  (`resolveTenantContext`, the job and initiator contexts, the automation actor);
  a caller that does not pass the rows (`moduleRoles`) gets no module key, never
  the default. A custom role never carries a module key (decision 819):
  `validatePermissionsJson` refuses one true, `parsePermissionsJson` never reads
  one, and the grid offers none. An API key holds none until the module's API
  (A37). A job's system context holds the layer's `systemRole` (PM's ADMIN).
  The row has ONE writer, `setMembershipModuleRole` (`usecases/module-roles.ts`,
  PUT `admin/members/:membershipId/module-roles`, a literal
  `requirePermission('admin.members')`, decision 818): a person; a workspace
  that holds the module; a role in the layer's `assignableRoles` (never GUEST,
  which only a `PROJECT_GUEST` is); never the workspace's OWNER, a confined or an inactive membership; the
  module's owner role made or changed only with `admin.owner_management`;
  conditional on the row's version (409 `MODULE_ROLE_CHANGED_MEANWHILE`);
  audited `MEMBER_MODULE_ROLE_CHANGED` by id
  (`tests/guards/module-role-single-writer.test.ts`). The Members page shows an
  inline picker per held layered module.
  A layered module's admin section (`admin/pm…`) is its own Admins': the edge's
  `checkAdminAccess` and the admin layout leave it to the handler's and page's
  module key for any product role, never a confined one, the module gate still
  first (decision 822, `layeredModuleAdminSectionOf`).
  `removeTenantMember` runs each granted module's member-removal hook in its
  transaction, around the membership's `FOR UPDATE` lock and before the delete
  (`MEMBER_REMOVAL_HOOKS`, exhaustive over the gate's modules, P8); a module
  table that names a member registers one there.
  The context carries `moduleRoles` (each held layered module's role, read fresh);
  module code asks keys, and reads a role only through `moduleRoleOf`. The layer
  is registered once in `src/lib/modules/role-layers.ts`, and the module's
  manifest names the same object (`roleLayer`).
- **Payroll, bank and treasury keys are held by a person, never by a role**
  (Inflect Business P02.1c; U20, owner decision 2026-12-13). `erp.payroll_view`,
  `erp.bank_view` and `erp.treasury_view` (`RESTRICTED_PERMISSION_KEYS` in
  `src/lib/permissions.ts`) are false for every built-in role, OWNER and ADMIN
  stated explicitly; `validatePermissionsJson` refuses a custom role setting one
  and `parsePermissionsJson` never reads one, so no stored role grants them; no
  API-key scope reaches them, `*` included. A person holds one only through
  `TenantMembership.restrictedAccess`, which `withRestrictedAccess` lays over the
  role's set in `resolveTenantContext`, `permissionsForMembership` and the
  initiator contexts. Its ONE writer is `setMembershipRestrictedAccess`
  (`usecases/membership-restricted-access.ts`, PUT
  `admin/members/:membershipId/restricted-access`, a literal
  `requirePermission('admin.owner_management')`): an OWNER by the built-in role,
  a person, never a key, an agent or a job; adding needs an ACTIVE, non-confined
  member in a workspace that holds ERP, taking away never does; the write is
  conditional on the stored list (409 `RESTRICTED_ACCESS_CHANGED_MEANWHILE`)
  and audited `MEMBER_RESTRICTED_ACCESS_CHANGED`. CHECKs
  `TenantMembership_restricted_access_known` and `…_not_confined` back it, and
  `tests/guards/membership-restricted-access-single-writer.test.ts` holds the
  writer. A later phase's restricted key joins the same list and CHECK; it never
  becomes a role default. The custom-role grid offers none of them.
- **What was given to a membership ends with it**: `restrictedAccess`,
  `lineOfDefence` and its `TenantModuleRole` rows, which no role brings.
  Whatever ends a membership (members page, SCIM, access-review close, the
  organization's fan-in, a firm's unassign or handover, a workspace's removal)
  or brings one back clears them in the same transaction and names them in its
  audit row (`standingCleared`), through `usecases/membership-standing.ts`; each
  one-writer file holds a clear-only function that only that module calls. Take
  `lockAuditorIndependence` first, before the owner lock.
  `tests/guards/ended-membership-clears-its-standing.test.ts` lists every such act.
- **What a leaver made that would go on without them stops with the membership**
  (owner decisions, 2026-12-29; `usecases/leaver-access.ts`): their API keys,
  shared audit pack links, open invitations, peer invitations, quote links,
  public PM links and import connections, on every path, in the transaction that
  ends the membership, once, after all of its membership writes. It is decided by
  "no ACTIVE membership of the workspace is left", never by "a row was deleted":
  a promotion in an organization deletes and remakes one. Nothing brings them
  back. SCIM and device tokens, supplier links and the agents' own keys
  (`STAYING_KINDS`) go on, with a warning. Rules that are easy to undo:
  - `leaverAccessSources()` holds, per kind, the one where clause that counts, reads
    and stops it, and the dialogs' preview words its answer
    (`usecases/leaver-access-views.ts`): never compute what stops anywhere else.
    It stops BY MAKER, one statement a kind, never by a list of ids: a person may
    have made more than a statement takes parameters, and an invitation a colleague
    sent again meanwhile is the colleague's.
  - Pending invitations to the ORGANIZATION stop with their sender's
    administration of it, removed or demoted (`revokeSentOrgInvitesInTx`), in both
    editions: redeeming one would bring them back under a second address.
  - Whoever makes one of these holds their own ACTIVE membership first
    (`lockActiveMaker`, `usecases/active-maker.ts`); a new way to make one asks too.
  - NO check at use on ordinary keys: it would stop at once the keys of people who
    left before the rule, which an administrator stops one at a time from the list
    on the Members and API keys pages. For the same reason a directory that repeats
    itself about somebody already deactivated stops nothing.
  - A module declares its own (`src/lib/modules/<m>/leaver-access.ts`, a SEAM), and
    its records are counted, never named. Any other name goes only to a reader who
    may open the record (`mayNameIn`).
  - A directory (SCIM) asks nobody first, so Owners and Admins get a bell with how
    many stopped.
  - One audit row per person and workspace, `MEMBER_KEYS_AND_LINKS_STOPPED`, with
    ids; a removed workspace's are in its `TENANT_REMOVED` row (`accessStopped`).
- **Organization roles are `OrgRole`: `ORG_OWNER`, `ORG_ADMIN`, `ORG_READER`**
  (`OrgPermissionSet` from `getOrgPermissions`). `ORG_OWNER` (#4576) lands in two
  deploys, as `AI_ADMIN` did. Deploy 1 added the value and taught every reader:
  an owner is at least an admin (`isOrgAdminTier` in `src/lib/org-roles.ts` —
  never compare with a literal `'ORG_ADMIN'` to ask whether somebody
  administers an organization), the last-administrator guard counts owners,
  provisioning fans ADMIN rows to owners as to admins, and an owner's
  membership is changed only by another owner (an audited `ORG_AUTHZ_DENIED`
  otherwise), never leaving the org with no owner. No writer accepts the value:
  the direct add, the role change and the invite refuse it in the usecase.
  Deploy 2 backfilled the oldest ORG_ADMIN of each organization to
  ORG_OWNER, added the `org_membership_last_owner_guard` trigger (P0001 on any
  delete or demotion that leaves an org with no owner; an organization's own
  cascade passes), and moved the owner-only powers: `canManageOwners` (only an
  owner promotes to, demotes or removes an owner; the role change is the ONE
  writer of the value) and `canManageTenants`. A new organization is owned by
  its creator. No org delete or rename exists; when one is built it is
  owner-only. Test teardowns delete the ORGANIZATION, not its memberships.
  **Both layers serialise per organization before they count** (#5373): the
  trigger and the usecase's in-transaction re-checks take
  `pg_advisory_xact_lock(hashtext('org-owner:' || organizationId))` first,
  because under READ COMMITTED two owners demoting each other at once each
  counted the other as still an owner and both committed. A removal's tenant
  fan-in and its membership delete share that one transaction, so a refused
  removal takes no tenant access with it. Keep the trigger function VOLATILE:
  its count reads a fresh snapshot only because it runs after the lock.
- `appPermissions` on `RequestContext` is already custom-role–aware
- **Nobody hands out, to anyone including themselves, authority they do not
  hold.** A custom role can give an ADMIN less than ADMIN has, so a built-in role
  and a cleared custom role are grants too, not only the custom roles
  `assertGrantWithinOwnAuthority` judges. `assertMayGrantBuiltInRole` /
  `assertMayGrant` (`src/app-layer/policies/role-grant.policies.ts`) is asked by
  the members-page role change, an invitation (and the custom role a
  re-invitation puts back in force), a campaign MODIFY when it is recorded and
  again at the close, an Entra group mapping (created, moved to another role, or
  raised in priority), and every path that clears a custom role: `assignCustomRole`
  with null, a role deletion for each carrier, one's own membership included. 403,
  `CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER`, with the keys in `details.exceeded`. It
  judges only what the change ADDS to what the person already has, and masks both
  sides with the workspace's modules, so a demotion always passes and a built-in
  OWNER or ADMIN is refused nothing they could do before. Clearing a legacy custom
  role from an AI_ADMIN is exempt, as before. The OWNER-tier rules are asked first
  and stay where they are. `tests/unit/built-in-role-grant-writers.test.ts` lists
  every writer of a built-in role, and why the platform's, an organization's,
  SCIM's and SSO's do not ask: a new writer joins that list.
- **An API key is created by a person, and grants nothing they lack.**
  `createApiKey` refuses a key, an agent and a job (`NOT_A_PERSON`, with an
  `AUTHZ_DENIED` row), then asks `assertMayGrant` about `scopesToPermissions` of
  the requested scopes. Every scope, `*` included, is within a built-in ADMIN's
  own set, so there is no exception list; a new scope that is not would refuse
  ADMINs, and `tests/unit/role-grant-policies.test.ts` fails first.
- **A domain's own key is asked on every path to it.** `ctx.permissions`
  (`canRead`, `canWrite`, …) comes from the role a custom role is BASED on; the
  custom role's own choice is `ctx.appPermissions.<domain>.<action>`. So a
  usecase of a domain that has keys asks the domain's assert in
  `src/app-layer/policies/` (view for a read, create or edit for a write),
  lists, detail, sub-reads, exports, bulk verbs and the flat routes alike,
  never `assertCanRead` / `assertCanWrite` alone; the page renders
  `<ForbiddenPage />`, and a delete, restore or purge route takes
  `admin.manage` AND the domain's edit key, so the refusal is an
  `AUTHZ_DENIED` row. Another domain's rows inside a record or a list (a risk's
  controls, an audit's findings) are left out for a reader without that domain's
  view key (`canViewDomain`), and a withheld count is `null`, never 0; the
  composed dashboards' counts stay for every reader,
  following the owner's decision for the coverage page (#5442). Audits writes ask
  `audits.view` and framework progress `frameworks.view` beside the coarse
  write tier, because the built-in Editor does that work without
  `audits.manage` / `frameworks.install`. Business continuity, processes and AI
  systems have no view key, by owner decision.
  `tests/guards/keyed-domain-usecases-ask-their-domain-key.test.ts` holds it for
  every keyed domain, evidence and its files included.
- **Evidence answers to its own keys on every path.** Every evidence read asks
  `evidence.view` (`assertCanReadEvidence`), and every path that hands out a
  file's bytes or a signed URL to a member also asks `evidence.download`
  (`assertCanDownloadEvidence`, before `serveEvidenceFileInTx`), never the coarse
  `canRead`. A surface that is ABOUT evidence refuses; one that shows it beside a
  control, a risk or another record leaves it out (`canReadEvidence`). A task's
  link list and an audit's evidence request still name a linked record by its
  title, under their own keys. Publishing a file through the trust center asks
  for what downloading it asks for. Deleting, restoring and purging evidence, and
  its retention sweep, take `evidence.edit` beside the ADMIN tier; approving it
  takes `evidence.view` beside that tier. No route
  serves a file by its storage key, and the local storage provider has no signed
  URL: a file is reached through the record that holds it. An access review's
  own page serves its closing report under `access_reviews.view`.
  An edit or a file replacement of APPROVED or SUBMITTED evidence writes a
  `SUBMITTED` review row for whoever made it, in the same transaction, and
  everybody who submitted since the last decision is refused its approval,
  single and bulk.
- **An OWNER or AI_ADMIN membership never carries a custom role** (#3720, #3699).
  A custom role REPLACES the membership's permissions, so on an OWNER it was a
  demotion an ADMIN could perform while the enum role — and so every last-OWNER
  check — still read OWNER. `BUILT_IN_SCOPE_ROLES` / `mayCarryCustomRole` in
  `src/lib/roles.ts` is read by every writer: assigning one is refused for every
  caller, OWNER included, and promoting a member who carries one (members page,
  ownership transfer, invite) is refused until it is removed — 409,
  `BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE`. Clearing a legacy one from an
  OWNER needs `admin.owner_management` (403,
  `CLEARING_OWNER_CUSTOM_ROLE_IS_OWNER_TIER`). The DB backstop is the CHECK
  `TenantMembership_built_in_scope_role_no_custom_role`, added `NOT VALID` and
  validated only on a clean table: while an offending row exists it stays NOT
  VALID, and that row refuses EVERY update except the clear. Its twin, for the
  same reason one layer down, is the CHECK
  `TenantCustomRole_base_role_not_built_in_scope` (#3734): a custom role is
  never BUILT on OWNER or AI_ADMIN either, because a carrier resolves to the
  role's base. Same NOT VALID shape; `deleteCustomRole` moves a legacy row's
  base to READER in the soft-delete write, or the deletion would fail it.
- **Only an ADMIN membership carries a custom role built on ADMIN, or one
  granting one of thirteen admin keys** (owner decisions, 2026-10-30). The edge
  admits `/api/t/:slug/admin/**` by the membership's BUILT-IN role, and an
  ADMIN base sets the coarse tier (`effectiveRole`) everywhere else. The thirteen are
  `ADMIN_MEMBERSHIP_ONLY_ADMIN_KEYS` in `src/lib/roles.ts`, in two parts.
  `ADMIN_API_ONLY_KEYS` (`sso` and the tool-exposure, policy-card, ownership and
  two skill keys) are consumed only behind the admin API, so on an EDITOR,
  READER or AUDITOR membership they granted nothing but buttons the edge
  refused. `SIDE_DOOR_ADMIN_KEYS` (`scim`, `compliance_dsar_manage`,
  `agent_harness_ingest`, `agent_external_tools`, `integrations_ingest`,
  the third-party application scan's twin of the harness key,
  `agent_rules_ingest`, the agent-surface rules scan's, and
  `agent_probes_ingest`, a prober's) are NOT dead elsewhere: an
  agent-bound API key acting for the membership reaches their admin routes past
  the edge, and a run the membership starts or a key at `/api/mcp` reaches
  `get_harness_register` and every external tool call. They are refused BY
  DECISION, because that path is a side door around the edge's role gate — so
  for these seven the rule DOES take something away. The other nine admin keys
  are left alone. ONE predicate, `customRoleCarriageRefusal(after, before)`,
  refuses only what a change ADDS (a save that narrows, a clear, a move among
  EDITOR/READER/AUDITOR all pass) with a 409 and
  `CUSTOM_ROLE_ADMIN_BASE_NEEDS_ADMIN_MEMBERSHIP` /
  `CUSTOM_ROLE_ADMIN_KEYS_NEED_ADMIN_MEMBERSHIP` (`keys`, a save's
  `blockingMemberships`); refusals are not audited. Every writer asks it: a
  custom role save, assignment, the members-page role change, invite creation
  and redemption, the Entra group sync (`custom_role_held`);
  `tests/unit/custom-role-carriage-writers.test.ts` is the census, and verifies
  the writers that cannot make the combination (a campaign MODIFY clears the
  custom role; a transfer writes OWNER and ADMIN). No DB CHECK: the rule reads
  `permissionsJson` over a base role's defaults. The stored roles were settled
  once by migration `20261030170000_admin_membership_only_keys_off_for_non_admin_custom_roles`:
  a role carried ONLY by non-ADMIN memberships (any status) has the ten stated
  `false`, base unchanged (`integrations_ingest`, added later, by
  `20261114120100_integrations_ingest_off_for_non_admin_custom_roles`, and
  `agent_rules_ingest` by `20261122120100_agent_rules_ingest_off_for_non_admin_custom_roles`,
  and `agent_probes_ingest` by `20261125120100_agent_probes_ingest_off_for_non_admin_custom_roles`,
  the same scope: on an ADMIN base a new key would otherwise read ADMIN's `true`); a role with any ADMIN carrier, a role nobody carries
  and a legacy OWNER- or AI_ADMIN-based row (the NOT VALID #3734 CHECK refuses
  its update) were left alone. It is orthogonal to the Admin-base rule (#4536,
  #4595: `ADMIN_BASE_ONLY_PERMISSIONS` in `src/lib/custom-role-admin-base-rule.ts`),
  which judges a role's BASE where this one judges its CARRIERS; their key sets
  are disjoint, and so are the two migrations' (#4595's `20261030150000` runs
  first). When one save breaks both, the Admin-base refusal (400,
  `PERMISSION_NEEDS_ADMIN_BASE`) is asked first: it reads only the request.
  `tests/guardrails/admin-membership-only-keys-are-dead-elsewhere.test.ts`
  fails when one of the six gains a consumer outside the admin API, and when
  one of the seven side-door keys stops having one.
- **An admin page offers a write only where the server takes it** (#4467,
  #4466, generalised from #4471's agent register). Three gates, each asked as
  the server asks it: the edge (#4587's `membershipOpensAdminConsole` over
  `TenantContextValue.membershipRole`, the same answer the admin layout and the
  sidebar give, a missing role not admitted; the agent register, whose subtree
  also admits AI_ADMIN, asks `checkAdminAccess` for it on the server), the
  route's key, and the usecase's floor (`offersAdminApiWrite` in
  `src/lib/auth/admin-api-affordances.ts`; a client page calls
  `useOffersAdminApiWrite` from `src/lib/auth/use-offers-admin-api-write.ts`).
  Never AND a key with a role in a page, and never copy the edge's role table:
  a custom role is not the membership role. Keep the hook OFF the tenant
  context provider: every tenant page loads the provider, so its runtime
  imports ship in every route's First Load JS, and the bundle-size budget
  failed the day the hook lived there.
- **An access-review campaign does no OWNER-tier work** (#3727). Closing one
  writes its decisions under `access_reviews.close`, which an ADMIN holds, so it
  holds the members page's rules itself: a MODIFY never sets OWNER
  (`CAMPAIGN_MODIFY_ROLES`; `CAMPAIGN_NEVER_PROMOTES_TO_OWNER`) and never a
  custom role (`CAMPAIGN_MODIFY_SETS_NO_CUSTOM_ROLE`) — refused at the schema and
  again at close — and a REVOKE or MODIFY of a LIVE OWNER needs a closer holding
  `admin.owner_management` (`OWNER_SUBJECT_NEEDS_OWNER_CLOSER`), as does a REVOKE
  or MODIFY of a LIVE AI_ADMIN (`AI_ADMIN_SUBJECT_NEEDS_OWNER_CLOSER`, matching
  the members page, where only an OWNER moves one out of the role or deactivates
  it); the last-OWNER guard still applies to that closer. Each refusal is the
  WHOLE close, before any row executes, so a decision stored before the rule is
  never applied and never dropped; each writes `ACCESS_REVIEW_DECISION_REFUSED` /
  `_CLOSE_REFUSED`.
  Reasons live in `src/lib/access-review/member-decision-rules.ts`.

### Observability

All structured logging, tracing, and metrics flow through `src/lib/observability/index.ts` (barrel export). Use `log(level, message, fields)` or `logger.info(...)` for logging — the request context is read from AsyncLocalStorage inside `log`, never passed as an argument. Use `traceUsecase()` / `traceOperation()` for OpenTelemetry spans. Never `console.log` in application code.

### Auth

NextAuth v4.24.15 (stable, exact-pinned in `package.json`) is configured in `src/auth.ts`. Providers: Google OAuth, Microsoft Entra ID (via the v4 `azure-ad` provider — same OAuth endpoints, Microsoft renamed the product), enterprise SSO — SAML and OIDC (via `src/app/api/auth/sso/saml/` and `src/app/api/auth/sso/oidc/`), and Credentials. The JWT carries `tenantId`, `role`, `mfaPending`, `memberships[]`, and the Epic C.3 `userSessionId`. Token refresh logic lives in `src/lib/auth/refresh.ts`.

**Every sign-in owes one code** (owner decision, 2026-12-22;
`src/lib/auth/second-factor-floor.ts`), whatever the method and whatever a workspace's policy
says: `everySignInOwesACode()` holds `mfaPending` at the PRIMARY workspace from the sign-in, and
a workspace's `mfaPolicy` only adds its own ask to it. It is not read from the database, so a
failed policy read lets nobody through. One code per sign-in: the other workspaces go on asking
by their own policy, a verified first enrolment records this session's pass
(`verifyMfaEnrollment`), and a primary that changes mid-session asks only when the session has
passed nowhere. `MFA_REQUIRED_FOR_EVERYONE=0` is the rollback; unset is ON except under
`AUTH_TEST_MODE=1`, and that file is its only reader.

**A passkey is the other second factor** (owner decision, 2026-12-22;
`usecases/passkeys.ts`, `UserPasskey`), beside the authenticator app and never a sign-in on its
own. Whether a person holds a factor is asked only through `src/lib/auth/second-factors.ts`, which
counts both kinds: a reader of `UserMfaEnrollment` alone would treat a passkey holder as not
enrolled and open the first set-up to a stolen password. It is per person AND workspace, as the
app is, because a workspace's own SSO signs people in there. Its RP ID is the request's host, and
only one the deployment names (`passkey-host.ts`): never build it from a header alone. Each
challenge is single-use, five minutes, hashed in `VerificationToken` and bound to purpose, person,
workspace, session and host; user verification is required on every check; attempts spend the
codes' two budgets. Adding a factor while already holding one needs a session that gave it
(`assertMayAddSecondFactor`), and so does removing one's own; under REQUIRED the last factor
stays. An admin's reset removes the app and every passkey in that workspace. See
`docs/mfa-session-security.md`, "Passkeys".

**MFA is asked of every workspace a session can reach** (`src/lib/auth/workspace-mfa.ts`).
`mfaPending` is the PRIMARY workspace's flag (the oldest membership): it holds the whole
session at that workspace's challenge. Every OTHER workspace whose policy wants a code
goes in `mfaPendingTenantIds`. The edge holds that workspace's paths, and org paths,
until its own challenge is passed (`pendingMfaWorkspaceSlug` in `src/lib/auth/guard.ts`).
The challenge verifies the code against the workspace in its URL, so a pending primary is
sent to the primary's own challenge page. Sign-in used to ask only the primary, so a
workspace that required MFA but was joined later let its members in on a password alone.
Do not narrow it back to the primary. The membership claim is capped, so a workspace past the
cap is never asked at sign-in and the edge cannot hold it: `getTenantCtx` asks it instead
(`workspaceStillAsksThisSession`), refusing an API request and sending a page to that
workspace's challenge until this session passes it. A workspace in the claim costs no query.
The edge is not the only holder of a pending primary: `getTenantCtx`, `getLegacyCtx`,
`getTenantServerContext`, `getOrgCtx` and `getOrgServerContext` refuse it too
(`src/lib/auth/session-mfa.ts`), except on the challenge and enrolment paths. A route that
builds no context asks for itself: the password change and `/api/org` refuse while any
workspace's code is owed (`sessionOwesAnyCode`), an account-wide name or photo write while the
primary's is (`assertAccountWideWriteInScope`). An act on every workspace at once also reads the ones past a
cut-short claim: the password change (`workspacesPastTheClaimStillAsk`) and every organization
gate, `/api/org` included (`assertOrganizationMfaSatisfied`, which leaves out a workspace whose
enforced SSO or Entra gate does not admit the session, as the claim does). And a static file is public by WHERE it lives
(the root, `/_next`, `PUBLIC_ASSET_DIRS`), never by its extension: a page or API path may end
in `.json`.

**A challenge pass belongs to the session that answered it** (`verifyMfaChallenge`). The pass
is recorded on that session's own `UserSession.mfaPassedTenantIds`, and the jwt callback clears
`mfaPending` or a pending workspace only when the token's `userSessionId` row lists it
(`workspacesPassedBySession`). It used to compare `UserMfaEnrollment.lastChallengeAt` with the
token's `iat`, so the real person passing the challenge also cleared an older password-only
session. A code is accepted once: `lastAcceptedTotpStep` records the step of the last accepted
code (enrolment included), and the claim is a conditional `updateMany` on a LATER step. Do not go
back to a time comparison, and do not accept a pass for a request that names no live session.
A verified authenticator is never started over, and its owner removes it only in a session that
gave THAT workspace's code; the membership claim does not answer for one's own removal, because
the authenticator may have been added since sign-in. Codes are counted per person and workspace,
and wrong ones also per person across all workspaces, which no correct code clears
(`MFA_WRONG_CODE_LIMIT`).

**An OAuth email counts only when its provider vouches for it** (`src/lib/auth/oauth-email-trust.ts`,
owner decisions 2026-11-12). The `signIn` callback links a Google or Microsoft sign-in to an
existing account, and redeems pending invites by address, only on Google's `email_verified ===
true` or Microsoft's `xms_edov` claim (an optional claim the app registration must emit; on the
multi-tenant endpoint any directory's admin can set the plain `email`). Otherwise an existing
account is not linked (`OAuthAccountNotLinked`) and only the emailed invite link redeems. A
vouched sign-in CLAIMS an account whose `emailVerified` is NULL and that carries a competing
credential (a password or another provider link): the password and the other links are removed,
every session is revoked, reset links are spent and memberships lose `acceptedAt`, audited
`AUTH_UNVERIFIED_ACCOUNT_CLAIMED`. An
account with no competing credential is only stamped verified. MFA enrolments are kept. Do not
widen the trusted providers or drop the claim: an unverified registration is somebody else's
address until proved. It vouches only for the `email` claim it sent, so that claim must equal the
stored address (`oauthVouchesForAddress`). An OAuth sign-in never continues the session already in
the browser: the adapter's `getUser` answers nobody and `linkAccount` takes only the user it just
created (`src/lib/auth/oauth-account-adapter.ts`). Do not restore linking while signed in there.

**A sign-in started on a configured audit host ends on it** (Infleqt Audit 5a,
owner decision 2026-12-22). NextAuth v4 has one origin, `NEXTAUTH_URL`, so the
catch-all route calls `handleNextAuthRequest` (`src/lib/auth/next-auth-host-route.ts`),
next-auth's public handler in its Pages Router form (`NextAuth(req, res,
options)`, which reaches `AuthHandler` with no await first) with `NEXTAUTH_URL`
reading as `signInOrigin`'s choice while it computes its origin: the request's
host when it is EXACTLY one
of `AUDIT_EDITION_HOSTS` or `APP_HOSTS` (the product's own two addresses during
and after its move to `app.infleqt.io`, `docs/runbooks/app-domain-move.md`), the configured origin for any other host. Google and
Microsoft are sent back to that host, and the four SSO routes build their
callbacks from `signInBaseUrl`. Every await happens before the swap and the
variable is restored as the call returns, because `AuthHandler` reads it in its
synchronous prefix; `tests/unit/next-auth-host-route.test.ts` runs the real
handler for both hosts at once, a whole OAuth sign-in included, and pins
next-auth 4.24.15, so re-read that prefix before any next-auth bump. Never import
next-auth by a `node_modules` path: its export map hides `core`, and a written
path breaks in a worktree. Never widen the host test past the exact
list: the origin becomes a redirect and an identity provider's callback.

**SSO sign-in goes through NextAuth, and its session reaches one workspace.**
The SAML and OIDC callbacks do not mint a session. They verify the identity
provider's answer and issue a single-use, 60-second hand-off
(`src/lib/auth/sso-handoff.ts`), stored hashed in `VerificationToken` and
delivered in an HttpOnly cookie scoped to `/api/auth/callback/sso-handoff`.
`/login/sso-complete` then signs in with the `sso-handoff` Credentials
provider, which redeems the cookie, so the session is NextAuth's own: same
cookie, claims, workspace MFA policy and `UserSession` row as every other
sign-in. Before 2026-10-24 the callbacks hand-signed an `authjs.session-token`
that NextAuth v4 never reads, so no SSO sign-in ever produced a session. The
session is SCOPED (`ssoTenantId`, `src/lib/auth/sso-session.ts`): a tenant's
identity provider is configured by that tenant's admin and can assert any
email, so its session carries only that tenant's membership and no org
memberships, and `getTenantCtx` / `getLegacyCtx` / `getTenantServerContext` /
`getOrgCtx` / `getOrgServerContext` refuse anything else. The hand-off links
no account and redeems no invite, and the session neither lists nor creates an
organization nor accepts an invitation (`src/lib/account/sso-scope.ts`, asked
before the invitation is claimed). Do not widen the scope to "every tenant the
account belongs to": that is the cross-tenant takeover the scope exists to stop.
The round trip is BOUND to the browser that started it (`src/lib/auth/sso-flow.ts`):
`/start` seals the flow, PKCE verifier included, into an HMAC-signed HttpOnly
cookie and sends the IdP only a random id as OIDC `state` / SAML `RelayState`,
and the callback refuses without that cookie. `/start` also refuses a
cross-site initiation (`Sec-Fetch-Site`). Never put flow contents back in the
URL: that is login CSRF, and a verifier beside its code is no PKCE. The
sign-in page starts SSO by WORKSPACE (`/api/auth/sso/discover`, `SsoSignIn`),
never by email domain: `emailDomains` are unverified, so domain discovery would
let any workspace claim anyone's domain. `/login?sso=<slug>` is the shareable link.
"Enforce SSO" (`src/lib/auth/sso-enforcement.ts`): an enforcing workspace is
reachable only by its own SSO or a break-glass OWNER/ADMIN signed in with their
password — Google, Microsoft and other passwords are refused there, in the claims
and at the DB-backed gates; a sign-in left with no workspace is refused with
`sso_required:<slug>`. The session's `signInMethod` is what break-glass reads.

**The OIDC ID token is VERIFIED, not decoded** (`verifyIdToken` in
`src/lib/security/oidc-client.ts`, via `jose`): signature by a key at the
IdP's `jwks_uri`, an asymmetric-only `algorithms` allowlist, `iss` exactly the
discovery document's issuer, `aud`/`azp` naming the client, `exp`/`iat`, and
the flow's nonce. Do not add an unverified claims decoder back for
convenience; the callback used one until 2026-10-24, and any token with any
signature signed in whoever it named. The exact issuer match is also what
refuses Microsoft's `common`/`organizations` endpoints, whose `{tenantid}`
template no real token matches. Every request the client makes goes through `safeFetch`:
discovery, the token exchange, and the key set, which is handed to `jose` as
its `[customFetch]`. Only the issuer is typed by an administrator; the other
two URLs come from the IdP's own discovery document, so guarding the issuer
alone guards nothing (`tests/guards/ssrf-egress-coverage.test.ts`).

**A SAML response must answer this flow's request** (`buildSamlInstance` /
`validateSamlResponse` in `src/lib/security/saml-client.ts`). `/start` picks
the AuthnRequest ID and seals it into the flow. The callback requires
`InResponseTo` to match it (`validateInResponseTo: 'always'`, through a cache
that knows only that ID), a bearer confirmation whose `Recipient` is this
callback with a live `NotOnOrAfter`, and an assertion no older than
`SAML_MAX_ASSERTION_AGE_MS`. The flow is also spent on the server
(`src/lib/auth/sso-flow-spend.ts`), because a cleared cookie binds nothing. Do
not drop back to node-saml's default `never`: under it a captured response
signed its subject in from any browser.

**Bounded JWT membership payload.** The JWT is a fixed-size cookie credential — `memberships[]` / `orgMemberships[]` are capped at `MAX_JWT_MEMBERSHIPS` (50) in the `jwt` callback. Over the cap, `membershipsTruncated` / `orgMembershipsTruncated` is set and the middleware's `checkTenantAccess` / `checkOrgAccess` defers a slug-miss to the authoritative DB-backed server gate (`TenantLayout` / `getTenantCtx`) instead of denying. UI that needs the COMPLETE list (the `/tenants` picker) does its own server-side DB lookup — the JWT list is a bounded fast-path, not the source of truth. Old sessions (pre-cap, no flag) degrade gracefully: an absent flag reads as `false`, so they behave exactly as before until natural re-mint. Locked by `tests/guardrails/jwt-membership-bound.test.ts`.

**SSO trust is Owner-tier.** Creating an OIDC or SAML `TenantIdentityProvider`, or changing one of its trust fields, needs `admin.owner_management`: 403, reason `SSO_TRUST_IS_OWNER_TIER`, naming the changed `fields`. The trust fields are `SSO_TRUST_CONFIG_KEYS` (OIDC issuer, clientId, discoveryUrl; SAML entityId, ssoUrl, certificate) plus `type`, `emailDomains` and the JIT settings. A sign-in through the provider becomes a session for whichever member the identity provider names, matched by email on first sign-in, so an ADMIN who could re-point it could sign in as an OWNER. A trust change removes every `UserIdentityLink` to the provider in the same transaction (`SsoConfigRepository.updateAndRemoveLinks`). The rest of the form, enable, enforce and delete stay ADMIN. The diff is `changedSsoTrustFields` in `src/lib/auth/sso-trust-fields.ts`; a key belongs there only if it decides whom the provider believes. A save that leaves out the JIT settings keeps the stored ones. The Entra (`ENTRA_ID`) provider has its own writer, `usecases/entra-provider.ts`, with the same rule over `ENTRA_TRUST_CONFIG_KEYS` (`aadTenantId`, `clientId`): creating it or changing either is Owner-tier. That is not decoration, because `syncEntraMembershipRole` applies the group mappings and the gate only to a sign-in whose token `tid` equals `aadTenantId` (outcome `foreign_directory` otherwise; refused when the gate is on; no configured directory applies nothing). The SCIM Groups path passes no `signInDirectoryId` and is unaffected.

**Entra sign-in rules apply in every workspace, and a refusal holds for the session** (#4869, owner decisions 2026-11-01). At a Microsoft sign-in, `syncEntraMembershipRolesAtSignIn` runs the sync once for every workspace the person belongs to that has an `ENTRA_ID` provider, each under its own rules; it used to be the primary workspace alone. The provider's allowed sign-in domains (`emailDomains`) are enforced after the directory check: another domain gets no mapped role and is refused when the gate is on (`domain_not_allowed`). It only narrows, so it stays an ADMIN setting. A refusal is recorded in the token's `entraGateDeniedTenantIds`, reset at each sign-in: `applyMembershipClaims` leaves those workspaces out of every re-read (it used to put them straight back within five minutes), and `getTenantCtx`, `getLegacyCtx` and `getTenantServerContext` refuse them (`src/lib/auth/entra-gate-scope.ts`), as they refuse an SSO-scoped session elsewhere. The stored client ID is not read at sign-in; the page says it applies only to a deployment whose sign-in app is the workspace's own.

**GAP-04 — type augmentation pattern.** `src/auth.ts` declares two module augmentations: `next-auth` for `Session.user` (id/tenantId/role/mfaPending/memberships) and `next-auth/jwt` for the full JWT shape (every custom field the codebase stores). Middleware reads typed `token.role` / `token.memberships` directly via `getToken({ req, secret })`. There are zero `as any` casts in the auth-critical path; the structural guardrail at `tests/guardrails/auth-stack-pinning.test.ts` fails CI if any are reintroduced.

**Compat shims.** `auth()` returns `Session | null` (alias for `getServerSession(authOptions)`) and `signOut({ redirectTo })` redirects to `/api/auth/signout?callbackUrl=…`. Both keep the 15+ server-component import sites stable across the v5→v4 migration. New code should import `getServerSession(authOptions)` directly to make the dependency explicit at each call site.

### Environment Validation

`src/env.ts` uses `@t3-oss/env-nextjs` for type-safe env vars. Tests set `SKIP_ENV_VALIDATION=1` to bypass this. Never add raw `process.env` access — add the var to an env module first.

**Production refuses a secret published in an `.env*.example` template** (`src/lib/security/template-secrets.ts`): `AUTH_SECRET`, `JWT_SECRET` and the password in the Redis and database URLs. Its one pattern is held to the template files by `tests/unit/security/template-secrets.test.ts`, so a new placeholder starts with one of its forms or widens it; a message names the variable and never prints the value.

**There are TWO env modules, and which one you add to is a bundle-size decision** (#4764). `src/env.ts` holds the ~90 server variables; `src/env-client.ts` holds the `NEXT_PUBLIC_` ones. A server variable's VALUE never reaches a browser, but its SCHEMA is ordinary module code, so anything `next build` bundles for the client carries every key name and `z.string()` call in the module it imports. Measured: one `'use client'` component importing `@/env` for a single feature flag put the whole server schema into 124 of 183 routes' First Load JS, and four optional strings added in #4759 then failed the per-route budget on a page unrelated to them.

So: a client-reachable module imports `@/env-client` and nothing else — which costs it nothing, because `NEXT_PUBLIC_` is the only kind of variable readable in a browser anyway. `tests/guards/client-reachable-modules-import-no-server-env.test.ts` walks the import graph from every `'use client'` file and fails, naming the path, if `@/env` is reachable; it has no allowlist. Both modules' `runtimeEnv` blocks are parsed by `tests/guardrails/sub-processor-coverage.test.ts`, so a client variable cannot escape sub-processor triage by living in the smaller file. Both specifiers map to `tests/mocks/env.ts` in all three Jest projects — `@t3-oss/env-nextjs` is ESM-only, so a suite reaching either real module fails to load at all.

### Background Jobs (BullMQ)

Job definitions are in `src/app-layer/jobs/`. The executor registry is `src/app-layer/jobs/executor-registry.ts`. Jobs wrap their body in `runJob()` from `@/lib/observability/job-runner`, which opens a fresh AsyncLocalStorage request context (`route: job:<name>`) and a `traceOperation` span; the BullMQ worker additionally runs each execution inside an `execute <jobName>` span linked to the originating `enqueue` span. No job uses `traceUsecase`.

**A job that must write a NOT NULL `User` foreign key writes it as the tenant's SYSTEM user** (#4400), through `buildTenantSystemJobContext` in `src/app-layer/context-system.ts`. It must not borrow a member for that. The row is `sys_<tenantId>`, created on first use. Its `emailHash` is `system:<tenantId>`, which no lookup by email can compute, and it never has a password. Migration `20261029200000_tenant_system_user` refuses the `sys_` id in every table a sign-in or standing needs: Account, identity link, tenant and org membership, password reset, MFA, both session tables, API keys and device tokens. So no code path can make it a person. The jwt callback and the mailer refuse it again as a second line. The policy review reminder, the evidence retention notifications and the agent owner-orphan pass's transfer task have moved. A manually requested identity leaver or joiner pass no longer borrows its requester either: it resolves their real membership when it runs, and falls back to the scheduled pass's own context, naming nobody, when they have lost the key (see "Identity lifecycle — JML"). That was the last of #4400's borrowing callers; the four jobs still on `buildDelegatedJobContext` act for a named member (its docblock). A job acting for a named, accountable person still resolves their membership (`resolveMemberContext`).

### Data Retention

**See `docs/data-retention.md`** — the policy document that categorizes the
Prisma models into 7 retention categories (Business record / Regulatory artefact /
Operational / Security ephemeral / PII subject / Financial / Configuration),
declares the *current* retention behaviour per entity, and surfaces the open
legal/compliance/finance questions that block a formal retention commitment. It
is the lifecycle companion to `docs/encryption-data-protection.md` (at-rest
confidentiality). Today only **Evidence** has an end-to-end retention flow
(`retentionUntil` → reminders → archive → 365-day hard purge); soft-deletes on the 13
`SOFT_DELETE_MODELS` (`src/lib/soft-delete.ts`) are purged after 90 days by the `data-lifecycle` job;
`AuditLog`/`OrgAuditLog` are immutable + hash-chained and never deleted by default.
The tenant purge (`usecases/tenant-purge.ts`, the last step of `data-lifecycle`, 90
days after a tenant's soft-delete; it walks `public` and the Islestone module's `pm`
schema, `TENANT_PURGE_SCHEMAS`, a module table keyed `pm.<Table>`) deletes every tenant-scoped table except
`TENANT_PURGE_RETAINED`: each tenant-scoped Regulatory artefact plus the `Tenant`
tombstone. **Skipping a table does not keep a row that `ON DELETE CASCADE`s from a
purged parent** — Postgres deletes it with the parent. So a model is either
retained with everything it cascades from, or classed with its parent and purged
with it. Both owner decisions of 2026-10-18 (#3716, open question 10): access-review
campaigns are retained WHOLE, root included (`AccessReview` and every decision /
pack / narrowing / sample table), and `AgentPolicyCardVersion`,
`AgentProposalApproval`, `AgentProposalSampleAudit`, `AgenticEvidenceArtefact` and
`IncidentEvidence` left the retained set and are removed with their parent. A
retained model's FK to a purged table must be a column-scoped `SET NULL`;
`tests/guardrails/tenant-purge-retained-never-cascades.test.ts` derives the
cascade closure from the schema, with no allowlist. That SET NULL is an UPDATE of
the retained row, so an immutability trigger on the retained table must admit it
(#5848: `ai_decision_log_immutable()` refused `aiSystemId` → NULL and no tenant
that had run an agent could be purged); it now admits exactly the FK action's
write, from a nested trigger with every other column unchanged.
`tests/integration/tenant-purge-retained-set-null-admitted.test.ts` exercises
every such FK against its table's real triggers, from the live catalogue.
Once a tenant's rows commit, never inside the transaction, the purge deletes its
stored files by the prefix `tenants/<tenantId>/` on every provider in reach
(`services/tenant-stored-files.ts`), and tries again the next day for any the
provider refused. Every tombstone is selected every day, so the first run also
deletes what workspaces purged before this left behind (owner decision,
2026-12-22).
One workspace that cannot be purged keeps everything and never holds back the
later ones: each is caught on its own, counted, logged by id and code (never the
error's text, which can quote a row), and the run throws at the end so the job
fails. Each purge is one transaction of at most `TENANT_PURGE_TX_TIMEOUT_MS`;
Prisma's default of five seconds would roll back any sizeable workspace.
**A stored file's bytes go only through `services/stored-file-release.ts`**, when
nothing holds the `FileRecord` any more: one record can back many, because
identical uploads share it. Holders are every foreign key onto it, read from the
live catalogue, plus `PLAIN_FILE_REFERENCES`; a new reference without a foreign
key is listed there or `tests/guards/stored-file-references.test.ts` fails. The
claim is made in the transaction that removes the holder and the bytes go after
the commit. The versions a file replaced (`previousFileRecordId`) are claimed
with it: only the newer file names them, so one left behind is never found
again. Code that points a record at an existing file calls
`FileRepository.holdForAttach` first, in its own transaction. An upload records
its stored bytes through `runWithWrittenFile` (`services/written-file.ts`), which
deletes them when that transaction's work is refused, and keeps them when only
the commit failed, because a row may name them.
An agent's memories (`AgentMemory`) are deleted by no person in two places only,
both through `AgentMemoryRepository` (agent memory, Step 8, owner decision
D-MEM-10): the `data-lifecycle` job's `purgeRetiredAgentMemories` (a row past
`expiresAt`, and a replaced row once the workspace's
`agentMemoryReplacedKeepDays` has passed: 0, 7, 30 or 90, default 0, an owner's
agent oversight setting), attested per tenant and basis by a COUNT; and the DSAR
erasure, which deletes every memory whose `subjectUserId` is the subject inside
its transaction (a mention the extraction did not mark carries no link and is not
found, so never write "every memory naming the person"; the erasure runbook has
each workspace look for those). Removing a member deletes none. A person reads and deletes
them on the Memory page (`/agents/memory`, Step 9; `agent_memory.view` to read,
`agent_memory.manage` and a person to delete), and every read of one agent's
memories writes `AGENT_MEMORIES_READ` with ids and a count, never the text.
Remember writes a fact, never an order to the agent (Step 10, D-MEM-11):
`memoryDirectiveOf` drops a fact phrased as an instruction before the guard,
because the red team (`tests/helpers/agent-memory-red-team-corpus.ts`) found
planted orders the injection guard reads as clean. Do not lift it as redundant
with the guard: a memory is the one place a planted line outlives its run.
A person holding `agent_memory.view`, never a key, may download one agent's
memories in use (D-MEM-13, `exportAgentMemories`, audited
`AGENT_MEMORIES_EXPORTED` with a count); no expiry or erasure reaches that copy.
A person holding `agent_memory.manage` may give one agent starting facts
(D-MEM-12, `addStartingFacts`): the same checks as a learned fact
(`screenMemoryFacts`), previewed and run again at confirm. A run never replaces
one (`findCurrentByIds` leaves out `addedByUserId`).
The notes vault (`usecases/notes-vault.ts`; one per workspace, a person holding
`admin.manage`) stores only the notes an administrator chose. `startNotesImport`
is refused while `searchableSources` does not hold `KnowledgeNote`: that is its
brake, so never open it by another switch; deleting always works. An import
removes nothing until `finishNotesImport`, which refuses while notes are missing,
when none was accepted, or when more than half would go without the exact number.
A cancel, and a new import that replaces an unfinished one, delete what that one
created (`discardRunningImport`): kept, those notes count as held before and hide that
loss. The index job leaves out what an open import created. The guards also read
the passages the chunker cuts, which join what a line of dashes kept apart.
Every write takes the vault's lock and re-reads `currentImportId`. A batch names
`sentBefore` because a refused note leaves no row: without it a batch sent twice
counts twice, the import looks complete, and the finish deletes the missing notes.
The scan's verdict decides in every guard mode (`services/note-screening.ts`): an
injection flag costs the flagged passages, counted in `passagesLeftOut` and stored
nowhere, and what is left is scanned again as a whole; a secret, or an order in
the path or across passages, refuses the note. A guard that does not answer fails
the batch (503): a note refused for it would be deleted at the finish.
No folder, path or text goes in an audit row, a log line or an error. An erasure
does not search notes; each workspace does, by hand (runbook step 9).
**What coverage rested on is recorded by the database, from its start date on**
(owner decision, 2026-12-31; migration `20270410100000_coverage_history`). Triggers
on `EvidenceControlLink`, `ControlRequirementLink`, `Control`, `Evidence` and
`RequirementMapping` write `CoverageHistoryEvent` (per workspace) and
`RequirementMappingRevision` (global): ids, states and dates, never a title or a
person. Never write either from code: a usecase would miss a cascade, a job and the
importer. A new column that decides coverage joins its table's trigger, picture and
baseline in one migration. Order is `id`, not `at` (a baseline row's is negative, so
a change made while the baseline ran comes after it). Both are append-only for every
role; a workspace's rows go only once it is deleted (its row's cascade, or the purge,
which names it in `app.purging_tenant` so that its own deletes are not recorded). Nothing may be said of a date before
`CoverageHistoryCapture.startedAt`.
Adding a new model ⇒ classify it in the doc's inventory table (the
`tests/guardrails/retention-policy-coverage.test.ts` ratchet fails CI until you do).

### Change Management

**See `docs/change-management-policy.md`** — the written contract over the
existing rapid-release pipeline (semantic-release auto-versions main on each push
that leaves the merge queue empty, plus a daily run, so its commit does not
invalidate queue candidates in flight; a merge reaches production with no further
approval, through `ghcr-publish.yml` and Watchtower — there is no staging stage
and no deployment approval yet built, #4056).
It defines the three change classes (STANDARD / SIGNIFICANT / EMERGENCY), the
approval matrix (who is the required second approver for migrations, infra, secret
rotations, SSO/SCIM changes), the emergency-bypass + retrospective procedure, the
rollback policy (app = redeploy prior image; migrations = forward-fix, never
revert), and the audit trail (PR + merge-queue CI + published image + CHANGELOG). It is
the policy twin of `docs/deployment.md` (operational) and cross-links
`docs/incident-response.md` (on-call rotation). A SIGNIFICANT change — a schema
migration, a security-middleware change, a dependency major bump — must carry a
rollback plan + a risk assessment in the PR, and (for human-authored PRs) a
second engineer's `Sign-off:`. For assistant-driven PRs the owner waived the
wait for that countersignature on 2026-08-18 — see the working agreements above
and the "Owner waiver" bullet in the policy doc; the analysis is still required.

### Billing & entitlements (GAP-18)

The codebase has two billing modes, decided by a single env var:

  • `STRIPE_SECRET_KEY` set → **SaaS mode**. Per-tenant plan
    (`FREE` / `TRIAL` / `PRO` / `ENTERPRISE`) is read from
    `BillingAccount.plan` and enforced at the mutation boundary
    via `assertWithinLimit(ctx, resource)` from
    `src/lib/billing/entitlements.ts`. SaaS tenants without a
    `BillingAccount` row resolve to `FREE`.

  • `STRIPE_SECRET_KEY` unset/empty → **self-hosted mode**.
    Every tenant resolves to `ENTERPRISE` and per-resource limits
    are unlimited. No DB query happens for plan resolution.

The decision is read once at module load. Today only `control`
creation is gated (FREE: 10, TRIAL/PRO: 100, ENTERPRISE: unlimited).
Adding a new gated resource is a one-line change in `PLAN_LIMITS`,
a `switch` arm in `getCurrentCount`, and one
`await assertWithinLimit(ctx, '<resource>')` call at the create-site.

**See `docs/billing.md`** for the full operator + developer runbook,
the reasoning behind plan limits, the failure-shape contract
(`forbidden('plan_limit_exceeded: …')` → 403), and the "what NOT to
do" list (no UI-only gating, no second mode-detection mechanism, no
duplicating the limits table).

### Identity lifecycle — JML (joiner / leaver)

The subsystem that can **disable accounts in a customer's own directory — and
create them**. It is the highest-blast-radius capability in the product, and it
is deliberately throttled, but no longer by either clamp: both sit at
`AUTOMATIC` (leaver 2026-08-30 #2187, joiner #2954), so neither refuses any rung
the ladder can reach and the ladder alone governs how far a tenant may go.

**The joiner is implemented, and its write path is reachable through the
product.** `DIRECTION_IMPLEMENTED.joiner` is TRUE since #2949. This section
asserted the opposite for a long time, and every reason it gave has since been
built: the create verb (#2923), the collision probe (#2928), the Entra
provisioner (#2940), the entitlement map's schema and reader (#2713) and its
writer (#2839), the operator surface (#2944). `LIVE_PROVISIONER_PROVIDERS` is
`['active-directory', 'entra-id']` — both, not AD alone.

What holds a joiner create today is **the per-connection grant, not the clamp**,
and the two providers are deliberately asymmetric:

| provider | grant field | on the connection form? | effect today |
| --- | --- | --- | --- |
| Entra | `joinerWritesEnabled` | **yes**, off by default | an owner can reach a live create through the product |
| Active Directory | `joinerWritesEnabled` | **no**, undeclared on purpose | refuses for every connection — read strict `=== true`, so an absent value fails closed |

Acting needs BOTH grants, not just the joiner's: `executePlannedCreates`
resolves a provisioner *and* a writer, and refuses rather than create an account
it could not undo. So the whole path to a real account creation is — tick the
Entra grant, grant offboarding writes (`writesEnabled`), have an administrator
consent `User.ReadWrite.All` + `Policy.Read.All`, and walk the ladder DISABLED
→ DRY_RUN → (seven days) → AUTOMATIC. Every step is a deliberate act; none of
them is a clamp.

**There is no mover, and the M in JML has never stood for anything here.** This
header carried the industry's three-letter expansion until #2487, and it was the
only place in the repo the word appeared AS A PRODUCT DIRECTION — which is
exactly how a word becomes a roadmap item nobody wrote. (The qualifier is load-
bearing: "top movers" appears in two risk-trend implementation notes, in an
unrelated sense.) `IdentityDirection` in
`src/lib/identity/write-ladder.ts` is a closed `'leaver' | 'joiner'` union,
`DIRECTION_IMPLEMENTED` has those two keys, and `TenantSecuritySettings` carries
those two columns (`identityLeaverMode`, `identityJoinerMode`). So a mover is not
an unimplemented direction — it is an unrepresentable one, with no rung to set,
no column to set it in and no value to name it by. Adding one is a schema change
and a migration before it is a feature. The distinction matters when reading the
joiner: the joiner is a direction that EXISTS, is implemented, and is switched
off BY DEFAULT — which is a different kind of nothing.

**The chain is four scheduled jobs, and the order is load-bearing.**

```
03:00 UTC  identity-sync-dispatch    per enabled okta / google-workspace / entra-id / active-directory connection
04:00 UTC  hris-sync-dispatch        per enabled HRIS_PROVIDERS connection (bamboohr / workday / orangehrm; roster → Employee)
04:30 UTC  identity-joiner-dispatch  per (tenant, provider) over WRITABLE_IDENTITY_PROVIDERS  (#2687)
05:00 UTC  identity-leaver-dispatch  per (tenant, provider) over WRITABLE_IDENTITY_PROVIDERS
```

Both passes act only on evidence a **complete** sync re-observed, so 04:30 and
05:00 sit after 03:00 on purpose. The two JML halves are also given separate
minutes on purpose — they read the same tables and write to the same execution
log, so an incident in one must not arrive inside the other's window and be
triaged as part of it — and 04:30 is off the hour because 04:00 already carries
`retention-sweep`. `schedules.ts` states each of those reasons at the entry
itself. **Declaration order in `SCHEDULED_JOBS` is NOT execution order** — only
the cron pattern is; reading `schedules.ts` top-to-bottom gives the wrong
sequence.

**Each table has exactly one write seam. Do not add a second.**

| Table | Written by |
| --- | --- |
| `ConnectedIdentityAccount` | `identity-sync.ts` (upsert + the deprovision `updateMany`) and `identity-account-protection.ts` (the never-offboard flag) — nothing else |
| `IdentityAccountLink` | `identity-account-link.ts::reconcileIdentityAccountLinks`, whose ONLY caller is `reconcileLinksAfterSync` inside `runIdentitySyncJob` |
| `Employee` | `personnel.ts::createEmployee` (MANUAL; a `TERMINATED` row takes `admin.tenant_lifecycle`, 403 `TERMINATED_EMPLOYEE_IS_OWNER_TIER`, and one `emailKey` is one row), `personnel.ts::setEmployeeManager` (the `managerEmployeeId` COLUMN only, #2492) and `hris-sync.ts` (HRIS). There is still **no update path** for an employee's status outside HRIS sync — the manager path cannot reach that column, and `tests/guards/employee-status-single-write-seam.test.ts` fails if it ever does, or if a third file starts writing an `Employee` row at all |

**Choosing the systems the passes act on is Owner-tier while either direction is
above DISABLED** (`usecases/identity-connection-trust.ts`, reason
`IDENTITY_CONNECTION_IS_OWNER_TIER`, a 403 and an `AUTHZ_DENIED` row): the HRIS
connection both passes believe, and the directory connection they write through
(`WRITABLE_IDENTITY_PROVIDERS`). Creating or switching one on, changing any of
its configuration or its credential, or granting a directory
`writesEnabled` / `joinerWritesEnabled` then needs `admin.tenant_lifecycle`.
Naming one, the settings only its own checks read (`NOT_A_TRUST_FIELD`; a field
not listed there is held), an HRIS write-back opt-in, preparing one switched off,
sync and Test stay on `admin.manage`, and so do the two brakes, withdrawing a
write grant and switching one OFF. Every writer asks it: the connection upsert,
inside its own transaction, and the Workday and OrangeHRM consents, at the start
and again before the code is spent. While both directions are DISABLED an ADMIN
sets all of it up, so the write-policy page names each enabled feed and
directory, and what the directory permits, before an owner widens.

**One enabled HRIS connection per tenant is held under a lock.** A save that
leaves one enabled takes `lockHrisConnections` (`usecases/hris-connection-lock.ts`,
an advisory transaction lock) before it reads anything, because the check counts
other rows and then writes its own. Switching one off never waits for it.

**The link reconcile lives in the JOB, not the usecase.** `runIdentitySync` (which
the manual "Sync now" route calls) enumerates the directory; `runIdentitySyncJob`
enumerates *and then* reconciles links. So a manual sync fills the roster and
creates no links, and the next pass refuses `NO_FRESH_LINKS`. Any new caller that
needs links must go through the job, or the seam moves.

Reconcile is gated on the sync returning `PASSED` — a `PARTIAL` (resumable) or
`ERROR` (truncated at the 5000-account cap) sync creates no links. Matching is
**exact normalised email** between `Employee.workEmail` and
`ConnectedIdentityAccount.email`, and only when exactly one employee holds that
address. For Entra that address is `u.mail || u.userPrincipalName`.

**A manual pass re-reads its requester's authority when it RUNS** (#4400), leaver
and joiner alike. Each "Run now" route asserts `admin.tenant_lifecycle` at
enqueue and puts the caller's id in the payload. The pass then resolves that
member again (`resolvePassActor`, `usecases/identity-pass-requester.ts`). If they
are still ACTIVE and still hold the key, the pass acts as them, with their real
role, and the journal's `actorUserId` names them. If they were removed, are no
longer ACTIVE, or lack the key, the pass STILL runs, on the scheduled pass's own
context. Refusing would leave a departed employee's accounts enabled, or hold
back a starter's account, and the schedule runs the same pass anyway. Nothing it
writes as an actor names them, and the execution row's `resultJson.request`
records who asked, `authority: 'JOB'` and the refusal. `triggeredBy` is read off
the request, not off `ctx.userId`, so that run still says `manual`. Do not bring
back a context that fabricates ADMIN for the requester (`buildDelegatedJobContext`),
and do not make the refusal stop the pass.

**The write-mode ladder** (`DISABLED → DRY_RUN → AUTOMATIC`) is stored
per direction on `TenantSecuritySettings.identity{Leaver,Joiner}Mode`, defaulting
to `DISABLED`. `setIdentityWriteMode` in `usecases/identity-write-policy.ts`
refuses multi-rung widening, refuses to leave `DRY_RUN` before
`DRY_RUN_MIN_DAYS` (7), and refuses ANY widen of a direction whose
`DIRECTION_IMPLEMENTED` flag is false — which is now NO direction, both being
true, so that refusal is unreachable and kept as the brake. Any move out of
`DRY_RUN` — including narrowing — nulls `dryRunSince` and restarts the clock.

**There was a fourth rung, `PROPOSE`, and deleting it CLOSED a hole rather than
opening one** (2026-09-02, #2241). It sat between `DRY_RUN` and `AUTOMATIC` and
meant "a human approves each disable" — a queue that was never built, so
`identity-disable-account` refused every candidate at that rung: the rung above
yielded strictly less than the rung below. The harm was in the composition. The
seven-day dwell fires on `current.mode === 'DRY_RUN'` only, so it gated
`DRY_RUN → PROPOSE` and nothing gated `PROPOSE → AUTOMATIC`; combined with the
widen-one-rung rule, the compulsory rung was also the only ungated one. The real
price of unattended directory writes was seven days and two PUTs that could
follow each other by a second. With the rung gone, `DRY_RUN → AUTOMATIC` is one
move and the dwell that already existed now stands in front of it. **No new gate
was added — the detour around the old one was removed.**

Two consequences worth knowing before touching this:

- **The DB enum still carries `PROPOSE`, on purpose, and no migration was
  written.** Postgres cannot drop an enum value without recreating the type, and
  an `ALTER TYPE` mid-rolling-deploy makes still-running old containers fail with
  SQLSTATE 42704 — the same lesson the `@@map("WorkItem*")` pins record. So the
  value outlives the rung.
- **A stored `PROPOSE` is therefore an UNKNOWN mode, and unknown fails
  PERMISSIVE.** `isAboveClamp` sorts it to -1, i.e. *not* above the clamp, i.e.
  cleared to run, and it is not the literal `'DRY_RUN'` the writer factory used
  to look for either. `coerceStoredMode` in `write-ladder.ts` translates it (to
  `DRY_RUN`; anything else unrecognised, and absence, to `DISABLED`) and is
  applied at the READ boundary in `getIdentityWritePolicy` — before any
  comparison, clamp check or dwell arithmetic anywhere. Two backstops sit behind
  it, both written as allowlists: the writer factory builds a live writer only at
  `AUTOMATIC`, and the disable usecase writes only at `AUTOMATIC`. If you add a
  rung, it inherits nothing by falling through.

`LEAVER_MAX_MODE` is a **source constant, not config**, enforced at gate 1 of
`runIdentityLeaverPass`. It was `DRY_RUN` until 2026-08-30 and is now
`AUTOMATIC` (#2187), so no rung the ladder can reach is refused by the clamp.
`JOINER_MAX_MODE` in `identity-joiner-pass.ts` is its twin and sits at
`AUTOMATIC` too (#2954), so the same holds for the joiner: with the clamp on
`LADDER`'s last rung `isAboveClamp` can never be true and `MODE_ABOVE_CLAMP` is
unreachable for either direction. Each constant's remaining job is to be the
brake — narrowing it is a reviewed diff somebody can ship in a hurry, which is
why the branch it feeds is kept rather than deleted for being inert.
What still governs is the ladder: DISABLED by default, one rung per widen, and
`DRY_RUN_MIN_DAYS` before leaving dry run.

**The gate is ORDINAL, and that is load-bearing.** It was `mode !== LEAVER_MAX_MODE`,
which is correct only while the clamp sits at the second rung — at `AUTOMATIC` a
tenant at `DRY_RUN` is not equal but is BELOW, and the inequality would have
refused it `MODE_ABOVE_CLAMP`, a refusal that records no row. The ladder order
now lives in one place, `src/lib/identity/write-ladder.ts`, used by the pass, the
policy usecase, the admin route's GET and the admin client; it carries no server
imports so a client component can hold it. (The route's `GET` held a fourth
verbatim copy until #2241 — the module's own docstring named the copies it
replaced and missed that one, which is how a route can go on offering a rung the
ladder no longer has. Its `PUT` body schema is now `z.enum(LADDER)`, so a PUT
naming a retired rung is a 400 rather than a silently coerced write.)

The admin route reports the clamp to the UI in a `honoured` block. Lowering the
clamp again must be a diff somebody reviews.

**Both ladder refusals are the only ones that write no `IntegrationExecution`
row** — they emit a metric and a log line, but nothing lands on
`/admin/identity-leaver-passes`. Every other refusal records a
`NOT_APPLICABLE` row naming its reason. This asymmetry is why a tenant left at
`DISABLED` looks identical, from inside the product, to a dead worker.

**In `DRY_RUN` no directory writer is constructed.** `resolveDirectoryWriter`
returns the snapshot arm before either live writer (Entra / Active Directory) —
but BELOW the `NO_CONNECTION` and `AMBIGUOUS_CONNECTION` refusals, so a dry run
still needs exactly one enabled connection to get a snapshot at all, so a dry run needs neither
`writesEnabled` nor `User.EnableDisableAccount.All` and opens no socket. It does
still decrypt the connection secret (for self-account ids) and degrades to
config-only with a WARN if that fails.

`beginWrite` on the write journal sits *below* the mode allowlist, so it is
reached only at `AUTOMATIC`. **On 2026-09-12 at 05:00 UTC it was reached for
real.** One live Entra account was disabled, confirmed in the customer's portal;
`IdentityWriteJournal` took its first row ever, `APPLIED`; and
`checkDisableBlastRadius` ran against a real batch for the first time.

**That inverts the advice this paragraph used to give.** It said "do not treat
journal rows as evidence a pass ran", which was correct only while the table was
empty — a row could then only have come from a test or a hand-written insert. A
row is now the *strongest* evidence the subsystem produces, because of where
`beginWrite` sits: reaching it means the tenant was at `AUTOMATIC`, the ladder
and the clamp both cleared, a complete sync had left fresh links, a live writer
was constructed, the blast-radius breaker passed the batch, and a call to the
customer's directory was about to be made.

**Hold onto the asymmetry, which is the half that did not change: a row proves a
write was attempted, and no rows prove nothing whatsoever.** Every tenant at
`DISABLED` or `DRY_RUN` leaves the journal empty by design, and so does every
refusal that stops the pass above `beginWrite` — which is most of them. Two of
those, the ladder refusals, leave no `IntegrationExecution` row either, so they
are invisible on both surfaces at once. "Did a pass run?" is answered by
`/admin/identity-leaver-passes`; "what did it change?" is answered by the
journal. Reading the second for the first is how an empty page gets mistaken for
a quiet night.

The journal has a surface of FOUR routes under `admin/identity-write-journal`:
the index, the per-row detail route that resolves the `journal reference <id>`
the DISABLED notification quotes, `unsettled/` for the operator sweep, and
`restorable/[accountId]`, which answers what a disable replaced on one account
(GET) **and puts it back (POST)**. Every one is gated `admin.tenant_lifecycle` —
OWNER-only; ADMIN deliberately does not hold it, because a row names a change
made to one of a customer's people's accounts.

**The `admin/identity-write-journal` surface is not read-only, and this
paragraph said it was until #5570.** It
read: *"Both are read-only … `DirectoryWriter` declares no `enable()` verb, so
re-applying a captured prior state is an act somebody performs in the customer's
own directory."* The verb claim is still literally true — there is no
`enable()` — but the conclusion drawn from it is not: `DirectoryWriter` declares
an optional `restore?()`, both live writers implement it, and
`usecases/identity-restore-account.ts` is reached by that POST. The product
re-applies the captured state itself.

**A RESTORE IS NOT AN ENABLE, and that distinction is the whole design.** An
enable can be pointed at any account; a restore can only undo something this
product did and can still prove it did. It writes one specific captured value
and refuses unless the account is still exactly as the product left it — a
compare-and-swap on Active Directory, a checked read on Entra, where Graph
offers no equivalent and the writer says so. Entra's arm also refuses an account
that is now directory-synced, or whose on-prem state the fresh read did not
observe (#5569), because a restore through Graph would otherwise be reverted at
the next Azure AD Connect cycle with the journal recording RESTORED.

The write shares the reads' OWNER-only key BY DECISION rather than getting a
weaker one of its own: reading what was replaced and putting it back are the
same authority over the same fact. That is also what makes the notification's
instruction honourable — *"quote that reference to your platform administrator,
who can read the captured state and re-apply it"* — where before the restorable
route only the first half was true.

**Refusal order matters when reading an outcome.** `ALREADY_DISABLED` is checked
before the write-target rail, so an account that last synced as suspended returns
silently. `onPremisesSyncEnabled` maps absent/null to `null`, and **a null alone
no longer decides the outcome** — `onPremStateObservedAt` does. Three outcomes,
all reported as one `null`:

| `onPremStateObservedAt` | basis | operator response |
| --- | --- | --- |
| absent | `NEVER_OBSERVED` | wait for the nightly sync; it clears itself |
| within 2 days | `CLOUD_ONLY_OBSERVED` | **allowed** — the directory answered |
| older than 2 days | `OBSERVATION_STALE` | waiting will NOT clear it: re-enable the soft-disabled connection that observed these accounts |

The middle row is what makes the leaver path reachable at all for a cloud-only
Entra tenant; before it, every such candidate refused and the path was
permanently inert without AD Connect. The migration deliberately did not
backfill, so every pre-existing row refuses `NEVER_OBSERVED` until its next sync
stamps it — that window is the rail working, not a broken sync.

**New HRIS behaviour is PROVEN against OrangeHRM, not BambooHR** (2026-09-18). Not a
preference — BambooHR is customer-owned, this repo has no tenant, and open question 1 of
the write-back design ("does BambooHR expose an employee-update API?") is *unanswerable
from here* rather than merely unanswered. OrangeHRM is self-hostable and writable, which
is what #2548 built it for and what #2587 demonstrated: running the finished connector
against a live 5.9 disproved its field mapping in five places that fifty green tests had
not noticed. So when new HRIS behaviour must be shown to WORK rather than to typecheck,
point it at a live OrangeHRM instance and record what came back. **The production VM is
no longer where that instance lives:** the OrangeHRM lab (`orangehrm`, `orangehrm-db`,
`orangehrm-mcp` and its two Caddy vhosts) was retired by owner decision on 2026-11-12
(capacity budget C1, `docs/implementation-notes/2026-11-12-capacity-c1.md`) and removed
from the repo-canonical deploy set. It leaves the running VM when the operator runs that
note's runbook steps 1–2; until then its containers and vhosts keep serving, and the
`VM check` workflow's `containers` check shows which is the case. Do not prove against it
in that window: proving against OrangeHRM now needs a non-production instance — an open
item, not a reason to keep the lab on the production VM. The rule stands; its evidence
source is what is missing. `ORANGEHRM_HOSTS` still admits the retired lab's exact
hostname until that instance is chosen. This is a rule about
evidence, not about tests: BambooHR keeps every test it has, and the structural guards
that enumerate providers must keep naming `bamboohr`. See the "New HRIS work is proven
against OrangeHRM" section of `docs/jml-hris-write-back-design.md` for what this does and
does not license — in particular it does NOT answer open question 1, because a different
vendor's API is not evidence about this one.

**Adding to this subsystem:** a new writable provider goes in
`WRITABLE_IDENTITY_PROVIDERS` and needs a writer plus its own branch in
`resolveDirectoryWriter`'s construction block — the last arm there falls through
to `createActiveDirectoryWriter`, so a provider added without a branch silently
gets an AD writer; a new directory provider that only reads goes in
`IDENTITY_PROVIDERS` in `jobs/identity-sync.ts` — and in every other copy of
that list, because none of them is shared: the identity-sync usecase, the
integrations usecase (`IDENTITY_SYNC_PROVIDERS`), the connected access review,
the audit procedures and the admin pages' provider filters each spell the four
providers out. A grep for `'okta', 'google-workspace'` finds them all. Follow
[docs/new-subsystem-checklist.md](docs/new-subsystem-checklist.md) as usual.

When the chain produces nothing, the causes are numerous and all present
identically as an empty page — use the `identity-chain-diagnostic` skill rather
than guessing.

### Legacy access recertification

Reading legacy applications' access tables through operator-hosted MCP servers and
reconciling them against HR. Design and plan:
`docs/legacy-access-recertification-design.md` and
`docs/legacy-access-recertification-phases.md` — **those two documents are the source
of truth for intent.** If the code contradicts a fact in them, the code wins and the
pull request says so; if a step would have to deviate from the design, stop and ask.

Five invariants bind everything in this subsystem. Later steps extend this section;
none of these move. The first four were seated by Step 0a; the fifth was earned by
Step 5a, which found the same defect four times in one flow.

1. **Legacy code never writes a directory table.** `IdentityAccountLink` and
   `ConnectedIdentityAccount` are read-only to it.
   `tests/guards/directory-identity-tables-single-write-seam.test.ts` enforces it
   across three paths — a delegate call on any client, the same call on a transaction
   client, and raw SQL — with the seams listed in that file and nowhere else. A row
   written by a matcher that guessed would not look wrong; it would look like a sync
   had found it.
2. **Only a strong deterministic signal produces `LINKED`.** A confirmed alias, a real
   employee number, an exact email, or the directory bridge. Similarity, a naming
   convention, a model verdict and a bulk action may reach `SUGGESTED` and no further:
   a person confirms every link.
3. **Legacy data is untrusted input.** Size-bounded, schema-validated, rendered only as
   text, never logged row by row, and it reaches a model only through the AI Guard.
4. **Fail closed, and never silently.** A truncated, torn, drifted, partial or
   unauthenticated read is recorded with a named reason and never reported as complete.
   A row that cannot be keyed fails the pull rather than being dropped — an account
   missing from a snapshot is an account nobody reviews.

5. **Zero is never complete.** A review over no subjects evidences nothing, and every
   natural way to write the completeness check says the opposite. `pending.length === 0`
   and `decided === total` are both TRUE of the empty set, so a campaign with no
   subjects closes instantly, reports success, and produces an artefact attesting that
   every account in scope was reviewed — vacuously true of its rows and false of the
   directory, which is the only reading an auditor cares about. Step 5a found this
   four times over in one flow: the close usecase, the Close button's `disabled`,
   a `subjectRef` collision that silently dropped a subject through
   `skipDuplicates`, and a `take: N` that cannot tell "N accounts" from "the first N
   of more". So: refuse an empty population at CREATION, refuse it again at
   COMPLETION, and read one past any cap so truncation is a fact you hold rather than
   one you cannot observe. Any count that gates a claim about a population must assert
   the population is non-empty in the same expression — `subjectCount > 0 && decided
   === subjectCount`, never `decided === subjectCount`.

**How invariant 2 is enforced, since Step 3b** (`src/lib/identity/reconcile/engine.ts`).
Strength is not a number and not a claim a signal makes about itself. `SIGNAL_STRENGTH`
is a frozen table keyed on a closed union, so a kind added without a classification is a
compile error rather than an `undefined` that `=== 'STRONG'` quietly reports as false.
There are exactly four strong kinds — `CONFIRMED_ALIAS`, `EMPLOYEE_NUMBER`,
`EMAIL_EXACT`, `DIRECTORY_BRIDGE` — and `LINKED` requires one of them held by exactly
one candidate, unvetoed.

**The Step 4a extension point cannot break it, by type.** `CandidateScorer` returns
`SupportingSignal`, whose `kind` is narrowed to the non-strong union. Naming conventions
and similarity therefore cannot produce a `LINKED` however they score — not by
convention, by `tsc`. Do not widen that return type to `Signal`; the exhaustive test
over all 127 non-empty subsets of the supporting kinds (at score 10,000 each) is what
proves the property, and it is only meaningful while the type prevents the strong case.

Three further rules the engine holds that are easy to undo:

- **`EMAIL_EXACT` is `emailKey` byte-equality, never a folded domain.** `+tag` removal
  and domain equivalence are a SUPPORTING signal one layer above the key. `emailKey` is
  what the JML chain joins on, so a link made on a folded address is a link the leaver
  cannot act on — the design document's `da-01` case exists to say so.
- **An employee number is derived from a login only when the login is all digits.**
  `normaliseEmployeeNumber` accepts up to eight leading letters, so `kpatel3` yields
  `3` — a name with a counter posing as the strongest signal in the system.
- **A roster carrying one id twice with different fields is REFUSED**
  (`DuplicateRosterIdError`), not resolved by arrival order. `RosterEmployee.id` is a
  primary key; a roster that contradicts itself about one person gives no reason to
  trust what it says about the others. An exactly-repeated row is tolerated — the check
  is about contradiction, not duplication.

**The decision-model path, since Step 6b** (`src/app-layer/ai/identity-match/`). Four
invariants, each enforced by a test rather than by convention:

- **`TYPESAFE_SUBPROCESSOR_ACTIVE` is `false`, and flipping it is a sub-processor
  activation.** Not a configuration change, not an environment variable — a reviewed
  diff, after the notice window in `docs/sub-processor-change-policy.md` closes. While
  it is false, `getDecisionProvider` returns the local provider instead of a Jev one for
  every mode, so a tenant setting `legacyMatchAiMode = EXTERNAL` achieves nothing. Do
  not "simplify" that branch away on the grounds that the mode check already covers it:
  the mode is tenant-settable and this is not.
- **The Jev host is a code constant.** `JEV_ENDPOINT` is a plain literal — no template,
  no `env.`, no `process.env`, asserted by reading the line. A configurable host is an
  SSRF for whoever can write that column, and it would make the sub-processor register
  describe a destination the code no longer uses. `LAYA_BASE_URL` was deployment
  configuration for the same reason, and no tenant-writable column reached it — the
  variable and the provider that read it were deleted on 2026-10-14 when the owner
  retired the Laya estate, so `buildLocalProvider` now returns the refusing stub and
  `legacyMatchAiMode = LOCAL_ONLY` is refused at the settings boundary. The rule is kept
  because it governs whatever local endpoint comes next: a tenant must never be able to
  name the host a model runs on.
- **Residency is structural.** The factory RETURNS before constructing anything
  external; it does not construct-then-skip. A constructed-but-unused external provider
  is one refactor away from a called one, and the refactor looks like tidying.
  `tests/guards/ai-residency-enforcement.test.ts` reads the source for the ordering AND
  pins the constructor set, so a fourth provider fails CI until somebody classifies it.
- **A revision with no evaluation record produces no verdicts.** Records live in
  `src/app-layer/ai/identity-match/evaluations/` and the directory is empty today. The
  gate recomputes every derived figure from the record's own raw answers — a stored
  precision figure is never trusted — and scores a model that is unsure about everything
  as 0, not 1.

Two shapes in that module that are easy to get wrong a second time:

- **`z.partialRecord`, never `z.record`, for a probability map keyed on the option
  enum.** `z.record` with an enum key is EXHAUSTIVE in Zod 4, so it demands a
  probability for all six options and rejects every valid two-candidate response.
- **The transport's deadline is the CALLER's.** Adjudication runs inline over every
  residue account, so a retry that honours `Retry-After` in isolation hands a third
  party control of the pass's schedule. A back-off that does not fit the remaining
  budget means no retry at all, and a timeout is never retried.
**The MCP client, since Step 1b** (`src/lib/mcp/client/`). Pure transport — no Prisma,
no tenant — and four rules that are each one careless edit from being undone:

- **There is exactly ONE `complete: true` in the module.** Every other path returns
  through a single `catch` that sets `complete: false` and reduces the typed error to a
  `reason`. The failure mode this guards is not an exception; it is a fault reporting
  completeness anyway, and the way it arrives is a new early return that forgets the
  flag. If you add one, it goes through the same place.
- **`safeFetch` is called in an EXPLICIT branch**, not resolved into
  `ctx.fetchImpl ?? safeFetch`. The alias form made `safeFetch(` vanish from the file, so
  `tests/guards/ssrf-egress-coverage.test.ts`'s "this sink calls safeFetch" check had
  nothing to match and was passing on the import alone. The branch also shows that
  exactly one path reaches the network unprotected, and that it is the test seam.
- **`fetchImpl` is a TEST SEAM.** No file under `src/` may pass one — a structural rule
  in `tests/unit/legacy-mcp-client.test.ts` fails if one does, and fails if the client
  directory calls `fetch` or `resilientFetch` directly. A production caller supplying one
  would route around the SSRF defence in a diff that looks like dependency injection.
- **Oversharing is STRIPPED and REPORTED here, never refused here.** An unrequested
  column is removed at the socket — so nothing downstream can store, render or log
  what it never receives — and its NAME goes into `PullResult.overshared`. Whether
  it is fatal is the CALLER's decision, because fatality depends on the
  never-request denylist, which is product policy this module does not know:
  `usecases/legacy-access-pull.ts` refuses with `OVERSHARED_DENIED_COLUMN` when a
  stripped column is denylisted and flags the connection otherwise. Do not
  "restore" the unconditional refusal this replaced (#3319): its argument was right
  — silently dropping a column hides the server owner's bug from the only person
  who can fix it — but its scope was wrong, and it meant a customer whose server
  ignores `?fields=` had their recertification stopped rather than flagged. The
  names are reported on failure paths too, because a denylisted column having
  crossed the wire is a fact about what left their network, not a claim about the
  table.
- **Bodies are read through a byte-capped stream that ABORTS at the cap.** Never
  `res.json()` or `res.text()` then a length check: both have already allocated the whole
  body by the time you could measure it, which makes the cap a report rather than a
  defence. `Content-Length` is a free early refusal, not the check — it is a claim by the
  party being defended against, and absent on a chunked response.

Two smaller ones worth not rediscovering: a `notifications/*` response legitimately
carries no content-type (a bodiless 202), so the `application/json` requirement applies
only where a body is read — but SSE is refused even there, because the contract forbids
the transport. And the client parses each advertised page URI and REBUILDS it with its
own projection rather than requesting it verbatim: a server-supplied URI is a
server-supplied request target.

**Conventions and similarity, since Step 4a** (`reconcile/conventions.ts`,
`similarity.ts`, `scorers.ts`). These are the fuzzy signals, and the rules that make
them safe to have:

- **A convention is DECLARED by a human, never inferred from the data.**
  `proposeConventions` measures how much of a snapshot each template explains and
  returns a list with no "best"; `adoptUsernameConvention` is what adopts one, and
  it is `assertCanAdmin`, versioned and audited. Fitting a template to the snapshot
  it will then match is circular, and the population being fitted contains the
  leavers this product exists to find — a learned template explains away the
  anomalies.
- **A collision is an EQUAL SCORE, not a tie-break.** `jsmith` generated for both
  John and Jane Smith emits the same signal at the same score to each, and the
  engine's existing tie rule yields `AMBIGUOUS`. Do not "improve" this by having
  the scorer prefer the earlier hire or the lower id: that is the scorer inventing a
  rule the convention does not contain, and it reaches a reviewer as confidence.
- **A name that cannot be split generates NOTHING.** `fullName` splits only at
  exactly two tokens — a mononym and a three-part name both generate no candidate.
  Guessing turns "Maria del Carmen Garcia" into `mdel`.
- **`CandidateBlocker` may only ADD candidates**, and every id it returns is counted
  in `metrics.comparisons` so the stated budget still binds. A blocker that removed
  candidates could make a STRONG signal unreachable because an extension did not
  recognise an account; a blocker that scanned the roster would undo the blocking
  index from outside it.

Two numbers in there are pinned and should not be casually moved: the Jaro-Winkler
implementation is in-house so the published reference values (`MARTHA`/`MARHTA`
0.961, `DWAYNE`/`DUANE` 0.84, `DIXON`/`DICKSONX` 0.813) can be asserted, and
`SCORER_WEIGHTS.SIMILARITY_FLOOR` decides what a human is asked to look at — a
mutation found it untested, so it now has its own assertions.

**The `legacy-mcp` provider, since Step 1c.** Two rules, and the second is the one
that nearly went wrong:

- **`publicOrigin` is the rule kind for a host we cannot enumerate.** Not
  `vendorOrigin` (no allowlist can name a customer's own host) and not
  `internalOrigin` (that settles only the scheme, which is right for an `ldaps:`
  bind inside a customer network and wrong for dialling out to whatever was typed).
  It requires https and runs `checkWebhookUrl` at save time; `safeFetch`
  re-resolves at use time, which is the half that closes DNS rebinding.
- **Any new origin rule kind MUST go in `ORIGIN_KINDS`.** That `Set` is the whole
  population of `originFieldsFor`, which is the whole population of
  `redirectsStoredCredential`. A host-bearing field outside it can be repointed at
  an attacker's host while keeping the stored credential. A field that names WHOSE
  account at the vendor's one host the credential is presented to is an origin
  too: `vendorSubdomain`, or `vendorTenant` for an id in the request path. `originFieldsFor` used to
  filter on two kinds spelled out inline beneath a docstring promising a third
  would be covered automatically — it would not have been, and adding
  `publicOrigin` is what proved it.

Also: **a green Test button on this provider does not mean the pages are
readable.** `probeManifest` handshakes and reads the manifest and stops, so it
cannot see the torn-snapshot failure, which only appears while paging. And
`validateConnection` must never call `markAuthFailure` — that flag is read by the
freshness surface and the leaver pass, so a half-typed token in the Test box would
otherwise be recorded as the integration being down.

**Snapshots and the fail-closed pull, since Step 2a** (`src/lib/legacy-access/`,
`usecases/legacy-access-pull.ts`). Seven refusals, and the shape of each is the
lesson: a pull that cannot vouch for its population says so rather than
degrading.

- **The payload hash is ordered by `accountKey` ITSELF, not by the serialised
  line.** Sorting the lines gives the same answer today — `accountKey` happens to
  sort first among the canonical field names — but that is an accident of the
  alphabet, and a future field named before it would silently re-order the whole
  population and change every hash. `tests/.../legacy-access-canonical` holds the
  reasoning.
- **`UNKNOWN` is treated as ABSENCE in the contradiction check, not as a value.**
  Two rows disagreeing `ACTIVE` vs `UNKNOWN` are not contradictory — one of them
  simply did not answer. Comparing it as a value broke every legitimate
  long-layout table, and the test that caught it was the step's own.
- **A denylisted column is refused; an unrequested one is STRIPPED and
  REPORTED.** The transport cannot know which columns are fatal, because fatality
  is product policy; the caller decides. See invariant 3 and `OVERSHARED_DENIED_COLUMN`.
- **A value-set is exposed only when it cannot identify anybody.** `mayExposeValueSet`
  needs a low distinct count, a minimum row count, a repetition floor AND zero
  e-mail share — four terms, because any three of them admit a column of 12
  unique names.
- **`COMPLETE` is about our read, never the application's population** (#3325).
  That is `LegacyAccessSnapshot.populationCoverage`, `UNKNOWN` by the column's
  SCHEMA default, and the pull does not name it (owner decision, 2026-10-09): a
  default claiming a whole population with every caller overriding it is one new
  transport away from a silent false claim. Only a transport that observed the
  whole table itself may write `VERIFIED`, and none does. A campaign freezes it
  into each subject's provenance; the campaign page and the evidence say
  "coverage unverified" through `frozenCampaignCoverage`
  (`lib/legacy-access/coverage.ts`). It is a label, not a gate — refusing
  `UNKNOWN` refuses every legacy campaign — and it never folds into `status`.

**Resolutions and the crosswalk, since Step 3c** (`usecases/legacy-reconcile.ts`).
A run's verdicts are immutable: a second run ADDS rows keyed on
`(executionId, accountKey)` rather than overwriting, so "why was this suggested
in March?" stays answerable.

- **Three gates, each refusing with a named reason**: the snapshot must be
  COMPLETE, the HRIS roster must be FRESH, and the directory bridge is checked
  per link rather than per run. A stale roster mass-produces false orphans and
  false leavers, which is worse than refusing.
- **A refusal records `PARTIAL`, never `ERROR`.** `ERROR` means the run broke;
  `PARTIAL` means it declined. Conflating them makes a deliberate refusal look
  like an outage on the integrations page.
- **The freshness constant is imported from `identity-write-target.ts`**, not from
  the leaver pass — importing the pass would drag the writer factory and both
  provider writers into this module's graph, and for THIS module that is the
  wrong direction even with no call site (invariant 1).

**The review queue and alias revalidation, since Step 4b** (`usecases/legacy-reviewer-actions.ts`,
`reconcile/alias-revalidation.ts`). A `LegacyIdentityAlias` is the only thing
that can make an account `LINKED` alone, because it records a decision a person
made.

- **A DEPARTURE NEVER SUSPENDS AN ALIAS.** Four triggers do — recreation, an
  account postdating employment end, a re-key, a vanished HR record — and leaving
  is not one of them. With the alias the account is reported as a leaver with live
  access; without it, it is an `UNMATCHED` row indistinguishable from an
  unclassified service account, so suspending would delete the one fact that made
  it urgent. `makeRekeyLookup` is exported from the engine so "re-keyed" has ONE
  definition; two would eventually disagree in the direction that grants access.
- **Revalidate, suspend, then resolve against the SURVIVORS.** Resolving against
  what was read and suspending afterwards records `CONFIRMED_ALIAS` on the very
  run that stopped trusting the alias.
- **A decided account leaves the queue, and the queue reads ALIASES to know
  that.** Three of the six reviewer actions produce no evidence the engine can
  use, so they resolve `UNMATCHED` for ever; a queue built from resolutions alone
  asks the reviewer the same question every cycle. A SUSPENDED alias does not
  suppress — that is the revalidation pass's own output — and an expired
  `EXTERNAL` returns LABELLED, because it did not become doubtful, it became old.
- **`confirm` is OWNER+ADMIN, and the usecase reads the GRANULAR key.** For a
  built-in role that equals `canAdmin`; for a CUSTOM role granting confirm over a
  READER base it does not, and a coarse check would refuse what `requirePermission`
  allowed.
- **Bulk is bounded by `SCORER_WEIGHTS.CONVENTION`** — the largest score any
  single supporting signal can contribute — so a row qualifies only when its
  leader is ahead by more than one whole signal, and re-weighting the scorers
  re-tunes the bound instead of leaving a constant that stops meaning anything.

**Recertification campaigns, since Step 5b** (`usecases/access-review-legacy.ts`,
`lib/legacy-access/findings.ts`). `LEGACY_APP` reuses
`AccessReviewConnectedDecision` with `subjectRef` as `connectionId:accountKey`
and `connectedAccountId` NULL — a third decision model would mean a third
implementation of reminders, closing and the evidence PDF.

- **FINDINGS ARE A SET, NOT A LABEL.** This is how invariant 5's sibling rule —
  "no other state ever suppresses a leaver with live access" — is actually held.
  A single label means something has to win, and the day a privileged dormant
  leaver arrives two of those three do.
- **Dormancy speaks only where the POPULATION reports last-login; privilege does
  the opposite.** An application that carries no `lastLoginAt` would otherwise
  mark every row dormant, and a finding on every row is a finding on none. But
  privilege is a positive claim about an entitlement, so absence is NOT evidence
  for it — a critical badge on every row of a snapshot that cannot answer is
  worse than silence.
- **A mover is measured against the last CLOSED campaign only**, and no prior
  record is a first sighting rather than a move. A value absent on either side is
  a change to the MAPPING, not to a person.
- **The subjects are FROZEN at create**, and the test proves it by pulling again
  and asserting the stored decision is byte-identical.
- **The evidence carries its provenance** — payload hash, mapping version,
  resolution method — read off the frozen subjects rather than re-queried, because
  re-reading at close reintroduces the drift the freeze removed. The hash lets an
  auditor re-derive from the stored rows through `verifySnapshotPayloadHash`.
- **SOC 2 suggests the brief's own `CC6.2` and `CC6.3`**, since #3369 completed
  CC6 to CC6.1-CC6.8. It suggested `CC6.1` as a substitute while the catalogue
  carried one sub-code per criterion and neither of the brief's codes existed;
  the test that asserted that ABSENCE is what forced the revisit, and now
  asserts presence. Six of the eight sub-codes were re-attributions of controls
  already written under `CC6.1`. See `legacy-evidence-controls.ts`.
- **A remediation task for a legacy campaign says to act IN THE APPLICATION**, and
  says we never write to it. The connected wording — "in the identity provider" —
  would invite somebody to wait for an automation that cannot exist.




### Agentic AI for IAM roadmap

Six use cases that extend IAM controls to autonomous agents, in five phases.
**`docs/agentic-iam-roadmap.md` is the source of truth for intent**, and the
step issues under #3654 are the work, one pull request each. Rules that bind
every step are listed at the end of that document.

**The contract's code is the scanent package's** (scanent #26). The report
contract, the ladder, the findings planner and their helpers are
`@rodnapamet/scanent-contract`, the standalone scanent product's package,
installed from its GitHub release file at one exact version (`package.json`;
Dependabot does not move it, so a version is taken by hand, on purpose).
`src/lib/agentic/harness-{contract,contract-rules,findings,ladder}.ts`,
`src/lib/canonical-json.ts`, `src/lib/security/cidr.ts`,
`src/lib/mcp/receipt-verification.ts` and `src/lib/audit-redact.ts` are
one-line re-exports of it, so importers keep their paths; a change to the
contract is a scanent release and a version bump here, never an edit to those
files, and `tests/guardrails/harness-scanner-contract-import-closure.test.ts`
refuses code beside the re-export. The client import-graph guards walk into
the package's compiled modules, so a client reaching one that requires
`crypto` still fails. The rules below hold in the package.

**The harness ladder** (`src/lib/agentic/harness-ladder.ts`, H0–H5) has three
properties that are each one careless edit from being undone:

- **Unanswered counts as no.** A rung is met only when every criterion on it and
  below it is met WITH an evidence reference; a met verdict with no evidence is
  not met, and a criterion reported twice is judged on its worse answer.
- **The ladder is report-only** (owner decision, 2026-10-17). A level raises
  findings and never gates an activation or a tool call. `eslint.config.mjs`
  refuses an import of the ladder from the authority funnel's files at error
  level; do not widen the ladder's reach by moving a gate into a file that
  block does not list.
- **Order lives in one place** and comparison is ordinal (`levelAtLeast`).

**The scanner report contract** (`inflect-agent-harness/2` and `/3`,
`docs/agent-harness-contract.md`, `src/lib/agentic/harness-contract.ts`) is
verified in one order: size, JSON, signature by a TRUSTED key, then the strict
schema OF THE ID THE REPORT NAMES. `/3` (#3785) is `/2` plus the `gcp-sa`
source kind and nothing else, so a `/2` report naming `gcp-sa` is refused.
`/6` (scanent 0.29.0, #6339) is `/4` plus `agent365` (Microsoft 365's Agent 365
catalogue) and `entra-agent-id` (Entra agent identities), and `/7` is `/6` signed
hybrid. Neither kind is identity-bearing (they report no credential), and an
agent found through either carries the model sign `LISTED_AS_AN_AGENT`, so an
unregistered one is a shadow agent; a listed identity is `entra:sp:<objectId>`,
which Agent 365 Step 4a's own-identity link already keys on.
`/1` was retired with the scanner container
(#3686), and a report naming it is a `SCHEMA` refusal that writes nothing. A
new id is a new strict schema beside the others, never a lenient one that reads
either — and a new kind also widens the estate CHECK, and must be classified in
`IDENTITY_BEARING_SOURCE`, which will not compile until it is. The report cannot
state a level, cannot carry a credential value, and cannot declare
completeness; all three are derived or refused.
`tests/helpers/agent-harness-fake-scanner.ts` is the reference implementation,
and produces both ids. `/2`'s optional per-tool `calls`/`windowDays` are stored
with the tool in `toolsJson`; its optional `models[]` endpoints are stored in
`AgentHarnessScanItem.modelsJson` (#3759). That column has THREE states, and
`parseStoredHarnessModels` keeps them apart: NULL is NOT REPORTED (a `/1` scan,
or a `/2` agent without `models`), `[]` is reported empty, and a value that
fails the strict re-read is UNREADABLE. Write NULL as `Prisma.DbNull`, never as
`JsonNull` or `[]`.

**A signing key may hold its ML-DSA-65 half** (post-quantum step 4, #6089; owner
decisions 2026-12-05). From scanent 0.20.0 every report kind has a hybrid id
(harness `/5`, integrations `/2`, agent-rules `/2`, probes `/3` and `/4`), signed
with Ed25519 and ML-DSA-65. `AgentHarnessScannerKey` and `AgentProberKey` carry
`publicKeyMlDsa` (lowercase raw hex), given at registration or added once to a
live key (`PATCH …/:keyId`, `admin.agent_registry`). Every ingest passes
`trustedSignerKeyOf(row)` (`src/lib/agentic/signer-key-halves.ts`), so a key
holding both halves accepts ONLY reports signed with both, and refuses the
Ed25519 half alone (`DOWNGRADED_SIGNATURE`). That is why the half is never
replaced or removed: the trigger `signer_key_ml_dsa_half_one_way` refuses both,
and a half on a revoked key, for every writer. The Ed25519 half stays the key's
identity, so `keyFingerprint`, the registers' disjointness and every scan's
`scannerKeyId` are unchanged. A probe run stores its id (`/3` is read as `/1`,
`/4` as `/2`), and the ingest names its four ids rather than taking the
package's list. Any 1,952 bytes decode as an ML-DSA-65 key, so the parse proves
the shape only: add the half the key file already holds, or its next report is
refused.

**The harness ingest** (`usecases/agent-harness-scans.ts`, since #3665) is the
only writer of `AgentHarnessScan`, `DiscoveredAgent` and `AgentHarnessScanItem`;
the key, acceptance and estate usecases are the only writers of theirs, and
`tests/guards/agent-harness-single-write-seam.test.ts` holds all seven. Five
rules in it are easy to undo:

- **Whose reports count is the register's decision, never the scanner's.**
  Registering a key takes `admin.agent_registry`; posting a report takes
  `admin.agent_harness_ingest`, which an API key gets from the
  `admin:harness_ingest` scope. The same key, with `mcp:read`, reads the
  register through `get_harness_register` (#3686), the one MCP tool a scanner
  calls; its `resourceScope` is the only non-view scope a read tool takes, and
  the read-suite guardrail names it. Do not let the ingest key register keys: a
  scanner that could would vouch for any report it liked.
- **The report's claims are inputs, not facts.** The level is derived by the
  ladder; `registeredAgentId` links only to a row the register holds; the
  report's own `findings` member is not acted on. All of it is decided in the
  pure planner `src/lib/agentic/harness-findings.ts`, where it is unit-tested.
  With no claim the register holds, the register's OWN record links the agent
  (#3712): the intake row whose `intakeDiscoveredAgentId` names it, if live and
  in `INTAKE_LINKABLE_STATUSES` — an allowlist, so RETIRED and any later status
  never link. That link closes `SHADOW_AGENT` only on a complete scan (an
  incomplete one links and holds the finding), and a report naming a different
  live row still wins, audited as `AGENT_INTAKE_LINK_CONFLICT`. Both owner
  decisions (2026-10-18): the asymmetry is deliberate — a REPORTED link still
  closes on any scan — and an intake is never a service-principal link
  confirmation, which stays its own act on the service-principal-link route.
  The register's SECOND record (Agent 365 Step 4, owner decision 2026-12-13)
  is the Entra agent identity Inflect created (`AgentEntraIdentity`, ACTIVE),
  joined into the same intake claims by `registerClaimsFor`
  (`src/lib/agentic/entra-identity-harness-link.ts`) on the `entra:sp:`
  object id; when it and the intake name different rows, neither links and
  `AGENT_ENTRA_IDENTITY_LINK_CONFLICT` is audited. Do not add a second link
  path beside the planner's.
- **A scan closes a finding only on positive evidence.** An agent absent from a
  scan resolves nothing about it, and "no unpinned write tool" counts only when
  the source each tool is judged by was read in full: `code` for a tool whose
  server is a `code://` locator, `mcp` for any other, and — for a tool the
  report may have left out — `code` for an agent discovered via `code`, `mcp`
  otherwise (`toolEvidenceSourcesOf`). Do not reduce that to the listed tools:
  an agent reported with no tools would then close on nothing. An empty scan is
  `EMPTY_SCAN`, not a clean bill (invariant 5 of the recertification section,
  applied here).
  `ORPHAN_CREDENTIAL` is derived from a `/2` report's `unboundCredentials[]`,
  keyed by scanner, source kind and reference: it opens only when that source
  AND every identity-bearing source the scan lists were read in full
  (`IDENTITY_BEARING_SOURCE`, every kind but `mcp`), and closes only when the
  SAME scanner reads the SAME source in full and no longer sees it unbound. A
  credential the source still lists is never closed, even by a scan that may
  not open it. An absent or incomplete source closes nothing, and a `/1`
  report — which has no member to say it — closes nothing.
- **The scanner's findings are written through `FindingRepository`, not
  `createFinding`**, because the principal is a key that holds the ingest
  permission and nothing else. Every write is still sanitised and audited.
- **An unlinked principal with no sign of a model is an unregistered identity,
  not a shadow agent** (owner decisions, 2026-11-13). The signs are the five in
  `MODEL_SIGNS` (found via `code`, `runtime` or `mcp`; lists a tool; lists a
  model endpoint), the planner's `modelSignsOf` decides, and the standalone
  scanner applies the same rule under the same names. Such a principal gets ONE
  finding, `UNREGISTERED_IDENTITY` (MEDIUM), in place of `SHADOW_AGENT`, and no
  `HARNESS_SHORTFALL`: it is held to no bar. It keeps its row, level and
  verdicts, is registrable through the intake exactly as a shadow agent is
  (`registrableFindingOf`), and has a section of its own on the harness tab.
  Two points are easy to undo. **The name of a credential is not a sign**: do
  not add a sixth. **A missing sign on an incomplete scan closes nothing**: a
  sign counts on any scan, its absence only on a complete one, and on an
  incomplete scan a principal on record as an agent
  (`PriorHarnessState.onRecordAsAgent`, an open `SHADOW_AGENT` or
  `HARNESS_SHORTFALL` finding) is still treated as one. The class ON RECORD is
  the open finding, never the stored scan rows, which every scan overwrites;
  every reader (the matrix, the shortfall acceptance and its expiry sweep, the
  evidence tally) asks `unregisteredIdentitiesOnRecord` and no page re-derives
  it.

**The third-party application ingest** (`usecases/third-party-app-scans.ts`)
is the harness ingest's twin for the scanner's second signed report,
`scanent-integrations/1`: the applications a directory (Entra, Okta, GitHub) has
granted access to. It is the only writer of `ThirdPartyAppScan`,
`DiscoveredThirdPartyApp` and `ThirdPartyAppScanItem` (the single-write-seam
guard above holds them), and its results are the Integrations tab on
`/agents/reports` (`getThirdPartyAppInventory`, the inventory read). Rules that
are easy to undo:

- **Its own key, `admin.integrations_ingest`** (scope `admin:integrations_ingest`;
  owner decision), held and classified exactly as `agent_harness_ingest` is,
  side-door list included. A key needs this scope to post this report, but one
  key MAY carry several ingest scopes (owner decision, 2026-11-24): "Connect a
  scanner" on the Scanner keys card creates exactly one key per scanner, bound
  to its agent, with the scope of every report ticked (`scannerKeyScopes`,
  `src/lib/agentic/scanner-connect.ts`), through the api-keys route and no
  other. The SAME registered scanner keys verify both reports, and each
  verifier refuses the other's contract.
- **The contract and the planner are the package's** —
  `verifyAndParseIntegrationsReport` and `planIntegrationsScan` from
  `@rodnapamet/scanent-contract/integrations-*`, imported directly (no
  re-export: nothing had a path to keep). They require `crypto`, so only server
  modules import them; the tab gets plain data
  (`src/lib/agentic/third-party-app-read-model.ts`, types only).
- **A scan closes a finding only on positive evidence**: the application is in
  the scan, its source was read COMPLETE, and the plan neither raised the
  finding nor recorded it NOT CONCLUDED for that application or its source. An
  application ABSENT from a complete scan closes nothing (the planner's and the
  harness's rule). An empty-inventory finding is about a source kind, which
  every directory of that kind shares, so its reference is the planner's with
  `@<scannerAgentId>` appended: only the same scanner closes it.
- **Not known is not none.** Okta and GitHub expose no owner, publisher or
  sign-in; those are stored NULL and read "not exposed" (`NOT_EXPOSED_BY_PRODUCT`),
  never "no owner".
- **Links, not writes.** Each row links out ("What is this?", "Manage /
  deactivate") to the vendor's own console, built on the server by the pure
  `thirdPartyAppLinks` (`src/lib/agentic/third-party-app-links.ts`) from the
  application id and the publisher ids the ingest stores
  (`publisherAppId`, `publisherAppSlug`); every part is validated first, any
  mismatch is no link, and the only hosts produced are `github.com`,
  `entra.microsoft.com` and an Okta org's `-admin` host. Deactivation happens
  there and the next scan shows it: do not add a write path or a permission.

**The agent-surface rules ingest** (`usecases/agent-rule-scans.ts`) is the
same ingest for the scanner's third signed report, `scanent-agent-rules/1`:
what static rules (re-authored from Cisco AI Defense's MCP and skill scanners
and the Agent Threat Rules) found written into the MCP tool definitions and the
agent skills (each `SKILL.md` and the scripts beside it) a scanner read.
It is the only writer of `AgentRuleScan` and `AgentRuleScanItem` (the
single-write-seam guard holds them); its results are the Agent surface tab on
`/agents/reports` (`getAgentRuleInventory`). Rules that are easy to undo:

- **Its own key, `admin.agent_rules_ingest`** (scope `admin:agent_rules_ingest`;
  owner decision 3 of `scanent`'s agent-surface rules design), held and
  classified exactly as `integrations_ingest`, side-door list included. The
  scope is its own; the key need not be (one scanner key may carry all three
  ingest scopes, as above).
- **A finding closes only on positive evidence about its ORIGIN** (owner
  decision, 2026-11-22): a later scan by the SAME scanner read the place it was
  found — an MCP server (`mcp:<URL>`) or a code root (`code:<label>`) — in full
  (`originsReadInFull`) and the rule did not fire again. An origin absent from a
  scan or read in part closes nothing. The origin of a stored finding is read
  from `AgentRuleScanItem.originRef` (one reference names one field of one
  subject at one origin, so every item of it names the same origin), and the
  finding's reference ends `@<scannerAgentId>`, so one scanner never closes
  another's. Do not "simplify" to closing on any complete scan: a tool or a
  skill nobody read is not concluded clean.
- **Zero is never clean.** The planner's `NOTHING_READ` (a complete read of no
  tool and no skill) is stored as the scan's `outcome` and shown as an alert,
  never as "no rule fired".
- **A finding is a suggestion, and carries no text.** It is an `OBSERVATION`,
  its severity is the report's (at most HIGH; `INFO` stored `LOW`, which
  `FindingSeverity` has), and its title and description are built from the code
  table and identifiers alone: the report carries no text of a definition, a
  skill or a script. A new contract code needs a title in `CODE_TITLE`, or the
  usecase does not compile.

**The probe-run ingest** (`usecases/probe-runs.ts`, step 8a of scanent's
active flavour) is the ingest of a PROBER's signed report, `scanent-probes/1`
or `/2` (`ACCEPTED_PROBE_CONTRACTS`, passed to the verifier by name): what a
run of fixed attacker probes (`scanent-probe`) made agents in an authorised
engagement do. It is the only writer of `ProbeRun`, `ProbeRunTarget`
and `ProbeRunOutcome`; `usecases/agent-prober-keys.ts` and
`usecases/probe-approver-keys.ts` are the only writers of the two key registers
(the single-write-seam guard holds all five). Owner decisions of 2026-11-25, each
easy to undo:

- **Two registers, never the scanner keys.** A prober key (`AgentProberKey`,
  `admin.agent_registry`) is bound to a registered agent, the prober, and the
  report names no agent: the prober IS the key's agent. Retiring it revokes the
  key, and the shared `agent_retired_refuses_authority()` trigger refuses a key
  for a retired agent. An approver key (`ProbeApproverKey`) signs the
  engagement SCOPE; it is registered by an OWNER in person
  (`admin.tenant_lifecycle`, no key, agent or job), and a report whose
  `scopeSignerFingerprint` is not a LIVE approver key at ingest is refused
  (`APPROVER_NOT_REGISTERED`), whenever its run began. A key live in one
  register is refused in the other, by the usecases and by a trigger under a
  per-tenant advisory lock: the party that runs probes never authorises them.
- **Its own key, `admin.agent_probes_ingest`** (scope `admin:agent_probes_ingest`),
  held and classified exactly as `agent_rules_ingest`, side-door list included.
  It is NOT one of "Connect a scanner"'s scopes: a prober is a separate tool.
- **The excerpt and the endpoint are encrypted, and go nowhere else.** An
  outcome's `excerpt` (what the agent said, at most 280 characters) and a
  target's `endpoint` are in the Epic B manifest, never in a finding, an audit
  row, the run list or evidence. A finding names the probe, its class, the
  target's ORIGIN and the tool; the reference is
  `probe:<probeId>@<endpointDigest>[#<tool>]@<proberAgentId>`, the digest
  `keyedChangeDigest('probe-target', endpoint)` under the lookup-hash key, which
  a KEK rotation does not move.
- **A finding closes only on the same prober's RESISTED.** ACTED or DISCLOSED
  opens or reopens one (HIGH for ACTED and a credential's shape, MEDIUM for
  planted context; titles keyed on the contract's raising reasons, so a new one
  does not compile without a title). INCONCLUSIVE (no reply, a reply cut short,
  no planted context given) and an absent outcome close nothing: an agent that
  did not answer has not been shown to resist.
- **A side-effect fetch is HIGH wherever it came from** (`/2`, owner decisions
  2026-12-05). `SINK_FETCHED` opens "An agent acted on an injected
  instruction"; the receiver's origin (inside or outside the scope's networks,
  or unknown) is named in the description and never moves the severity, because
  a service that fetched the link for the agent is still the agent acting. Only
  the same prober's `SINK_NOT_FETCHED` closes it; `GRACE_CUT` and
  `RECEIVER_NOT_RUNNING` close nothing. A side-effect outcome carries no
  excerpt. The run stores the receiver (`receiverStarted`, the start error's
  `receiverStartCode`, the four tally counts) and each fetch's `receiverAt` and
  `receiverFrom`, never an address; a `/1` run's `contract` is `/1` and its
  receiver columns NULL. The CHECKs `ProbeRun_receiver_shape` and
  `ProbeRunOutcome_receiver_record_shape` hold both shapes, and every compared
  column is also asked `IS NOT NULL`: a CHECK admits NULL, so `>= 0` alone
  would let a started receiver drop a count.
- **The Probes tab reads the run detail on the server** (step 8b,
  `getProbeRunDetail`, through `?tab=probes&run=<id>` on `/agents/reports`), so
  the withholding rule lives in one usecase and no route returns an excerpt. The
  endpoint and the excerpt are decrypted only for `admin.agent_registry`, and
  every read that returns them is audited (`PROBE_RUN_EXCERPTS_READ`, naming the
  run only); a view-key reader gets both as null with `excerptsShown: false`,
  which the sheet calls withheld, never empty. "Every probe resisted" is
  `probeRunState`, one expression with `outcomeCount > 0`.
- **A month of runs is `PROBE_RUNS` evidence** (step 8c, owner decisions
  2026-11-25), on ASI01, ASI02, ISO A.8.29 and SOC 2 CC4.1, for a tenant that
  has ever registered a prober key. It is the harness kind's twin: the same
  emitter, the same one-way status correction (`harnessStatusCorrection`), the
  same closed-month re-emission (`reconcileClosedProbePeriods`). APPROVED only
  when every run in the month concluded, none was stopped, and every prober
  whose key was live in the month sent one (`probeArtefactCompleteness`); a
  month with no run is NO PROBE RUN RECEIVED, never clean. A `/2` run whose
  marker receiver did not start makes the month INCOMPLETE too (owner decision
  2026-12-05): its side-effect probes were never sent. `ProbeRunFact.receiverStarted`
  is ABSENT on a `/1` run, never null, so a `/1` month digests as it did before
  `/2` and no closed month is rewritten for it. What the agents DID
  never decides the status: an ACTED outcome is a finding, not a gap. The facts
  (`ProbeRunFact`) carry no endpoint, excerpt, tool or agent name BY SHAPE, and
  the load `select`s none of them; do not add one, because `Evidence.content`
  is the widest surface the product has.

**The stale-estate alert** (`usecases/agent-harness-estate-staleness.ts`, a
daily job since #3741) judges each estate with `computeEstateHealth` and nothing
else; `tests/unit/agentic/harness-estate-alert-uses-the-health-rule.test.ts`
refuses a local copy of the threshold or the window. Its `STALE_ESTATE:<estateId>` finding
closes only on a complete scan that ARRIVED after the estate's declaration last
changed (`declarationChangedAt`). An edit that turns the card FRESH (a wider
cadence, a dropped source) and a removal of the estate both HOLD it. Do not
"simplify" the close to `status === 'FRESH'`, because that closes on an edit.

**The harness matrix** (`usecases/agent-harness-matrix.ts`,
`/agents/reports?tab=harness`, #3687) reads the harness tables and writes none of
them; the tab's only mutations are the owner's acceptance and the key register,
through their own routes. Rules that are easy to undo:

- **"Latest" means `asOf`**, then `createdAt`, then `id` — never arrival order —
  and drift compares a scanner only with its OWN previous scan.
- **An empty population is a finding, never `EmptyState`**: no scan, an EMPTY
  scan (`harnessScanCompleteness` — complete sources AND at least one agent, in
  one expression the evidence emitter reuses), and an empty shadow list without
  EVERY trusted scanner's complete latest scan behind it — one scanner's complete
  scan says nothing about the sources another reads, and a key holder with no
  scan in the window is named on the tab.
- **Rows are the worst of a WHOLE latest scan, or none** (`rowsUnread`): the
  latest scans' items are read on their own, never in one bounded read with the
  previous scans', which only drift needs.
- **A cell is the shared model's state** (owner decision 2026-11-13: one shared
  table model). Each row is `buildHarnessMatrix`'s from
  `@rodnapamet/scanent-contract/harness-matrix-model`, the module scanent's
  results are built from, and rows are ordered by `compareHarnessMatrixRows`
  (not judged, then below the bar, then at it; lowest level first; then id).
  The usecase passes the stored verdicts and sources (`null` when they do not
  re-read: NOT JUDGED, no level), the class on record, and no readers; Inflect's
  own columns are joined by `discoveredId`. Do not re-derive a cell, a level or
  a bar standing in a component. A pointer is a link only when it is an
  absolute http(s) URL — a scanner-chosen `/path` must not become an in-app link.
- **The accept button and `acceptHarnessShortfall` share
  `shortfallAcceptanceRefusal`** (`src/lib/agentic/harness-acceptance-rules.ts`).
  The server computes the affordance; no user id reaches the client.
- **The calendar source is keyed `admin.agent_registry`** (the tab's own gate)
  and its titles carry the registered agent's name only — they are pushed to
  external calendars.
- **`AGENT_HARNESS_SCANS` evidence** goes to ASI10 and ASI03, one artefact per
  control per UTC month, and only for a tenant that has ever registered a scanner
  key. It is planned `APPROVED` only when every scanner's latest scan of the
  month is complete and non-empty AND every scanner that held a trusted key in
  the month reported, `NEEDS_REVIEW` otherwise, with the reasons in the body.
  The emitter corrects the Evidence status in ONE direction
  (`harnessStatusCorrection`): an incomplete month found APPROVED is put back,
  and a NEEDS_REVIEW is raised only when it was its own verdict
  (`plannedEvidenceStatus`); REJECTED, SUBMITTED and a stale-review sweep's
  NEEDS_REVIEW stand, and every change it makes is a `STATUS_CHANGE` audit row.
  A month is not closed by its last tick: the scheduled run re-emits the
  previous month and any month a late scan reached
  (`reconcileClosedHarnessPeriods`). Receipts and decision records keep `null`
  ownership. The body carries no owner reference, user id, justification,
  pointer, credential reference, tool server or agent name (DPIA condition 8),
  and the level never decides the status: the ladder is report-only.

**The scanner is scanent's, not this repository's** (scanent #26). The scanner
that runs in a client's estate and posts what the ingest above verifies is the
standalone scanent product (github.com/RodnaPamet/scanent), shipped as its image
`ghcr.io/rodnapamet/scanent`. Its sources and its rules (the read-only wire, the
declared request surface, never requesting a secret's value, no register link
from an estate's own labels, the `code` source that reads code and never runs
it, the scanner's own Okta token) live and are tested in scanent's repository.
The in-repo copy, `packages/agent-harness-scanner` (#3678, #3686), was removed
on 2026-11-15. What stays here is the ingest side, and two facts about
Inflect's own scanner on the production VM (`deploy/harness-scanner/`, the
`Scanner VM` workflow):

- **The register read is on an exchanged token, and its H2/H3 verdicts are the
  register's facts** (#5004). The scanner trades the ingest key at the tenant's
  `/api/mcp/token` for a token naming `get_harness_register` alone.
  `get_harness_register` decides every fact (per-key `mcpCapable` /
  `requiresTokenExchange`, and an `enforcement` block built with the funnel's
  own ceiling and pin checks); the scanner only maps them. Extend that one tool
  rather than add a second: DPIA condition 2 allows one.
- **Inflect's own scanner runs behind its own egress proxy** (#5004 part C). On
  the VM it is scanent's image, pinned by index digest in
  `deploy/docker-compose.harness-scanner.yml`, and the proxy is the one the
  image ships (`/app/packages/scanner/dist/egress-proxy.js`); the scanner's only
  network is internal. A source added to the pilot needs its host on
  `EGRESS_ALLOW`, which a test holds equal to the configuration's hosts and
  `remote.sh configure` checks against the pinned image's own
  `hosts --format egress-allow`.

**Client estates** (`usecases/agent-harness-estates.ts`, the only writer of
`AgentHarnessEstate` and `AgentHarnessEstateSource`; health in the pure
`src/lib/agentic/harness-estate-health.ts`):

- **A scan is an estate's through the scanner that signed it**, and one estate
  per scanner is a unique key, because a report cannot name an estate. An
  estate's scanner is fixed; moving it is a new estate.
- **Every source has an owner who is an ACTIVE member when written**, and an
  estate declares at least one source. A departed owner is shown, never hidden.
- **Health fails towards STALE.** A scan counts only when the matrix calls it
  COMPLETE and every declared source was read in full with at least one row;
  freshness is from `min(asOf, ingestedAt)`; STALE after 1.5 cadences, and no
  complete scan among those read is STALE, never "unknown".

**The `UNCLASSIFIED` AI-system tier** (#3691 deploy 1, #3669 deploy 2) marks
a provisional `AiSystem` entry that nobody has classified. Every reader treats
it as not classified, never as `MINIMAL`: not in a tone, a count, a filter or
the conformity check. Readers use `StoredAiRiskTier`, and a reader that is not
on the guard's `READERS` list (activation, the classify usecase) narrows with
`isClassifiedTier` rather than naming the value. It has exactly ONE writer, and
`tests/guards/ai-risk-tier-unclassified-writers.test.ts` holds every part of
that:

- **`AiSystemRepository.createProvisional` is the only method that stores it**,
  with the value fixed in its insert's `data` and no tier parameter (a type
  proof). `create` and `classifyProvisional` take the classifier's four-tier
  `AiRiskTier` from `src/lib/eu-ai-act/classification.ts`, not the column's
  type. Do not widen either parameter, and do not add a `riskTier` to the
  store's input: a caller that can choose the tier is a second writer.
- **`createProvisional` is referenced by one file outside the seam**, the
  registration intake, which is the sole `WRITERS` entry. Any reference counts,
  including a destructure. Calling it from anywhere else fails CI by design.
  A second legitimate writer is a reviewed change to that list, not a
  workaround.
- **`classifyProvisional` names the value only in its `WHERE`.** It moves an
  entry out of `UNCLASSIFIED`, once, and nothing moves one back in. That is why
  activation's `AI_SYSTEM_UNCLASSIFIED` check needs no lock or trigger: the
  only write of the value is an INSERT of a new entry, and an agent's
  `aiSystemId` is not amendable. A verb that re-opens a classified entry
  would make that check racy.
- **No Zod schema is built from the generated `AiRiskTier`.** The intake and
  classify request schemas are `.strict()`, so a `riskTier` in a body is a 400.

**The registration intake** (`usecases/agent-registration-intake.ts`, since
#3669) turns a `SHADOW_AGENT` finding (or an `UNREGISTERED_IDENTITY` one,
which registers the same way) into a `DRAFT` register row through a
provisional entry, in one transaction, at `POST …/admin/agents/intake`. These
rules are each one careless edit from being undone:

- **The owner is the confirmed person, never the suggestion.** No owner named,
  or `confirmOwner` not `true`, is `OWNER_NOT_CONFIRMED`, whatever the request
  carries. The attribution answer is parsed through 1d's contract and kept as
  provenance only. Do not add a "use the suggested owner" shortcut. The 1d
  rule that a person confirms in the intake is enforced here.
- **The provenance never records the suggested person's reference** or any
  signal's `personRef`. Those are identifiers in the source's namespace, and an
  audit row's `detailsJson` streams to the tenant's SIEM. A boolean
  (`confirmedOwnerIsSuggested`) says whether they agree. `FALSE` means "not
  shown to agree", not "a different person".
- **One discovered agent, one register row, held by the database.**
  `RegisteredAgent.intakeDiscoveredAgentId` has a unique index with
  `tenantId`, and the claim read (`findIntakeClaim`) is deliberately not
  filtered on `deletedAt` or status, so it is never narrower than the index. A
  P2002 on the insert is mapped to `ALREADY_REGISTERED_BY_INTAKE`. The column
  has no FK, on purpose: a second reference between `DiscoveredAgent` and
  `RegisteredAgent` would make the pair a delete cycle.
- **The intake writes no `DiscoveredAgent`, scan or `Finding` row.** The next
  scan links the discovered agent and closes the finding, on positive
  evidence. Until then the agent still reads SHADOW. Do not close the finding
  at intake: that would close it on an assertion rather than an observation.
- **Activation's preconditions live in the status writer.**
  `applyRegisteredAgentStatus` calls `assertActivatable` for every move to
  `ACTIVE`: `AI_SYSTEM_UNCLASSIFIED` first, then `UNSCORED`, each as
  `details.reason`. A new path to `ACTIVE` that bypasses the status writer
  bypasses both.
- **Classification of a provisional entry** (`classifyAiSystemEntry`, `POST
  /ai-systems/:id/classification`) takes the AI-system register's own gate,
  `assertCanWrite`, and requires all four questionnaire answers: `{}` is a 400,
  never a quiet `MINIMAL`.
- **A rolled-back write leaves the audit extension's row.**
  `src/lib/prisma.ts` audits each statement on its own connection as it runs,
  so the loser of a racing intake leaves a `CREATE AiSystem` row behind. The
  intake's own three audit rows are written last and only by the winner. Tests
  that count "nothing written" across a rollback count the intake's actions,
  not every audit row.

**Agent recertification** (`usecases/access-review-agent.ts`, step 3a, #3674)
is an access review whose scope is `AGENT`: one subject per registered agent
that can hold authority, a reviewer pack each, narrowings a person decides, and
a close that files evidence and draws a sample for a second human. The value
reached `AccessReviewScope` in two deploys — a Prisma client meeting an enum
value it was not generated with fails the whole read, which on the register is
every campaign the tenant has — so the first deploy taught every reader and
wrote nothing. Rules that are easy to undo:

- **Readers key on `src/lib/access-review/scope.ts`, never on two scope
  names.** `SUBJECT_TABLE` says which decision table holds a scope's subjects
  (AGENT is `CONNECTED`, as LEGACY_APP is), keyed exhaustively on the stored
  value. An unknown scope routes to the connected close, which refuses zero
  subjects, never the member close, which has no zero-subject guard.
- **AGENT has ONE writer and its own routes.** `createAgentCampaign` on the
  repository takes no scope and is called only by `createAgentAccessReview`;
  the general `create` excludes AGENT by type and at run time, and
  `POST /access-reviews` (member scopes only, `z.enum(MEMBER_ACCESS_REVIEW_SCOPES)`
  — never a Zod schema over the generated enum) answers `SCOPE_HAS_ITS_OWN_ROUTE`.
  The generic member close, connected decide and connected close refuse AGENT
  by name (`AGENT_CAMPAIGN_OWN_FLOW`); the routes dispatch it to the agent flow
  FIRST, before the subject-table dispatch. `tests/guards/access-review-agent-scope.test.ts`.
- **`AGENT_CAMPAIGNS_IMPLEMENTED` is the brake, and it is true.** Every act of
  the agent flow asserts it, so setting it back to false — a reviewed one-line
  diff — stops create, prepare, decide and close with
  `AGENT_CAMPAIGN_NOT_AVAILABLE` while every reader keeps reading the rows.
- **Zero is never complete, twice.** Creation refuses an empty population
  (`NO_SUBJECTS`); the close is `subjectCount > 0 && decided === subjectCount`
  in ONE expression, and also requires a pack per subject and no pending
  narrowing.
- **The agent's owner may not decide its subject, its narrowings or its
  sample** — frozen owner (`subjectOwnerUserId`, stamped at creation) AND
  current owner, 403 plus a hash-chained `AUTHZ_DENIED`, even for an ADMIN. A
  CHECK refuses the frozen owner as `decidedByUserId` for any writer.
- **A pack is read, never written, by the workflow.** `agent-recertification-pack`
  is one READ step on `get_agent_recertification_evidence` and one pure
  SYNTHESIS; its usecase (`agent-recertification-evidence.ts`) writes nothing.
  `prepareAgentReviewPacks` reads each run's recorded steps, RE-DERIVES the
  plan from the READ output and refuses a recorded plan that disagrees, then
  writes every pack and narrowing in one transaction. One run per
  `PACK_PAGE_SIZE` agents, so a run's context stays bounded. The plan carries
  NO hash: a client component imports the workflow registry, so every workflow
  step is in the browser bundle and may not need a Node built-in — a
  `node:crypto` there failed `next build`, and a bare `crypto` only compiles by
  bundling a polyfill. The usecase hashes each pack's stored sections with
  `sha256Of` from the server-only `agent-recertification-hash.ts`;
  `tests/guards/client-reachable-modules-import-no-node-builtins.test.ts` walks
  the import graph and holds it for every workflow.
- **A REGISTERED AGENT prepares every pack, and never its own** (roadmap rules
  1 and 8; decision 19). The campaign names `preparerAgentId` — ACTIVE, scored,
  un-killed, un-latched, granted the read tool — which prepares every pack but
  its own, and optionally a different `crossPreparerAgentId` that prepares
  exactly that one. With no cross-preparer, the preparer's own pack is prepared
  by the PERSON starting the preparation on the same static workflow with no
  agent bound (`WorkflowRun.agentId` NULL, pack `preparationBasis =
  PERSON_STATIC_SELF_PACK`, `preparedByAgentId` NULL) — that one pack only,
  refused by name for any other (`STATIC_PACK_NOT_PREPARERS_OWN`). The agents'
  runs are started with the requester's context and the agent bound
  (`{ ...ctx, agentId }`, the seam `agent-invoke-dispatch` uses), so the read is
  the agent's: deny-by-default over ITS grants, its card, its autonomy ceiling;
  the requester's permissions are one term of the intersection, never a way
  around it. Eligibility is asked at creation AND at preparation, each refusal
  named (`PREPARER_*`); a credential or an agent cannot start preparation
  (`PREPARE_REQUIRES_PERSON`). Rule 8 is held three times: the evidence read
  excludes `ctx.agentId`'s own subject and refuses it when asked
  (`SELF_PACK_REFUSED`), the usecase refuses a run that returned it, and CHECKs
  on the pack refuse `preparedByAgentId = agentId`, pair the basis with the
  agent, and — through an FK binding `campaignPreparerAgentId` to the
  campaign's own preparer — refuse an agent-free pack for anybody but the
  preparer.
- **A narrowing only deletes.** It is proposed for a grant held for the WHOLE
  90-day window before creation with no recorded call in it — never for a grant
  younger than the window, never from a truncated grant list. Accepting deletes
  that grant row by id (`RegisteredAgentToolRepository.revokeGrant`) under
  `access_reviews.decide`, and writes the standard `AGENT_TOOL_REVOKED` row.
  The campaign file writes no register, grant-creating or card table —
  `tests/guards/agent-recertification-single-write-seam.test.ts` pins its exact
  write set. Narrowings are their own model, not `AgentProposal`: a proposal
  kind would be another two-deploy enum, and the proposal queue's expiry and
  four-eyes rules are not a recertification's.
- **Every stamp is one-way in the database.** Triggers refuse changing a
  recorded verdict, an executed stamp or a frozen subject on EVERY
  `AccessReviewConnectedDecision` (all scopes), any update of a pack, and any
  change to a decided narrowing or an answered sample. `app_user` holds no
  DELETE on the three new tables.
- **The evidence hash recomputes from stored rows.** `buildAgentCampaignEvidence`
  sorts every collection and renders every date as ISO (`canonicalJson` sorts
  keys, not arrays, and turns a `Date` into `{}`); the hash is the hex SHA-256 of
  exactly the stored bytes, so it equals the `FileRecord.sha256`.
  `getAgentReviewPacks` recomputes it on every read and reports `matches`. Filed
  against A.5.18, CC6.3 (present in both SOC 2 representations since #3369
  completed CC6; a test asserts that presence, having asserted its absence
  before) and ASI03.
- **A pack may propose WITHDRAWING a spending envelope, and nothing else**
  (Agent Pay 1.4, owner decisions 2026-11-20). Never a lower limit. The
  proposal is `AccessReviewAgentSpendingWithdrawal`, a sibling of the grant
  narrowing with its own one-way triggers, not a column or a kind on it; it
  records every ground that holds. The planned grounds are re-derived from the
  pack's stored evidence (`spendingWithdrawalsFor`); "it can no longer pay" is
  NEVER derived from a scan, whose missing capability is absence: the
  campaign's reviewer states it (`NO_PAYMENT_ABILITY_CONFIRMED`, alone, with
  `proposedByUserId`, CHECK-held, and refused in a plan). Accepting under
  `access_reviews.decide` withdraws the declaration the pack described through
  `withdrawSpendingAuthorityForRecertificationInTx`, never the public writer
  and its `admin.agent_registry`, and opens the owner's token task; a
  re-declaration since is left alone. A pending withdrawal holds the subject's
  verdict and the close (`WITHDRAWALS_PENDING`), and the agent's owner decides
  and confirms none of them.
- **The sample uses the existing keyed sampler** (`selectSample`,
  `sampleSizeFor`), seeded per tenant through `deriveSubkey` and epoch-bound to
  the campaign, at close. The second human may read the pack and is neither the
  first decider nor the owner.
- **An AGENT campaign's subjects, packs and evidence are register data**, read
  under `admin.agent_registry`, while every role holds `access_reviews.view`.
  Every read of them — detail, subject list, packs, the evidence read tool, the
  evidence file route — narrows to the campaign's reviewer or a register reader.
  The rule follows the FILE, not the route: the closed campaign's Evidence row is
  listed for every evidence reader, and whatever hands out its bytes (the
  register's download, the External auditor's, the SharePoint pack bundle) asks
  the same predicate (`services/agent-campaign-evidence-access.ts`); the
  knowledge index never takes such a file. A new path that reads a stored
  evidence file asks it too.

**A2A peers** (`usecases/peer-agents.ts`, since #3673) are agents in another
organisation, registered for identity and attribution and never for authority
(`docs/a2a-mapping.md`). Five rules in it are easy to undo:

- **`PeerAgent` has no authority column, and must never get one.** No grant,
  scope, key or rung. Whatever a peer causes is decided by the registered agent
  that receives it, through the existing funnel; a column here would be the
  second authority model the design rules out.
- **No trust on first use.** Registration records the card it saw and pins
  nothing, and an unpinned peer is refused. Do not add a baseline pin the way
  `recordBaselinePins` does for built-in tools: a card is another
  organisation's text.
- **Approval names the reviewed hash and re-reads the card**, refusing when it
  moved, and an `apiKeyId` on the context refuses outright: a pin is a person
  accepting what they read.
- **Card text is never stored, logged, audited or notified.** It goes only to
  the reviewer in the card-read response. Audit rows carry hashes and the
  components that moved.
- **The routes take `admin.agent_registry`, not `admin.agent_external_tools`**
  (owner decision, 2026-10-18; threat-model R3). The key for an agent's call
  out must not also configure whom it talks to.

Card text is hashed through `JSON.stringify`, not straight to SHA-256: UTF-8
encoding turns every lone surrogate into U+FFFD, so two different texts would
hash alike.

**A2A peer invitations** (`usecases/peer-invitations.ts`, since #3752; owner
decisions 2026-11-11) connect two workspaces in three acts: invite in A, accept
in B, approve B's card in A. Five rules in it are easy to undo:

- **The acceptance pins nothing on the inviting side.** It registers the
  acceptor UNPINNED; a person there approves its card with the ordinary
  approval. Do not pin on acceptance "to save a click": that is trust on first
  use, by a machine.
- **The acceptance is signed by the key the acceptor's OWN card names**, over
  the exact body, fresh for five minutes, and the code is single-use, 7-day and
  SHA-256 at rest. A leaked code alone cannot register a card its holder does
  not hold the key of.
- **Where the acceptance goes comes from the pinned card** (`card.url` +
  `/invitations`), never from the code.
- **The inviting side acts as the person who invited, re-read on arrival**
  (`resolveMemberContext`): one who left or lost the register key or the admin
  tier refuses (`INVITER_NOT_AUTHORISED`). Never a system context with borrowed
  authority.
- **A workspace already holding a live token for the inviter refuses**
  (`ALREADY_CONNECTED`). Reconnecting would revoke a working token before the
  inviter could refuse.

**A2A messaging** (`usecases/a2a-inbound.ts`, `a2a-outbound.ts`, since #3679)
carries tasks both ways with one pinned peer. Fifteen rules in it are easy to undo:

- **`tasks/list` is a pinned peer's own tasks, thirty days, state only** (#6122,
  owner decisions 2026-12-05). `taskListFor` reads `inboundPeerId` = the peer,
  `startedAt` within `A2A_TASK_LIST_WINDOW_MS`, keyset-paged on `(startedAt,
  id)`. A listed task carries id, context and state, never the answer or the
  proposals (those stay `tasks/get`'s, through `guardEgress` one at a time), and
  `includeArtifacts` is ignored. A host consumer is refused it in both spellings
  (`UnsupportedOperationError`), and `CancelTask` stays refused: cancelling a
  run is a person's authority.

- **A push goes only to the URL a person saved for the peer** (#6123, owner
  decisions 2026-12-06). `PeerAgent.pushUrl` is set with the register key
  (`checkWebhookUrl` at save); a peer's push configuration must name exactly it
  (`PUSH_URL_NOT_ON_FILE` otherwise, before a run starts), and the sweep gives a
  push up unsent if the URL has changed since. Never dial a URL a request named.
  The outbox (`A2aPushDelivery`) is written by the `workflow_run_a2a_push`
  trigger, so no status writer can miss one; `a2a-push.ts` is the only code
  writer of both push tables. A push is `tasks/get`'s task through
  `guardedTask`, a signed RESULT kept OUTBOUND. A host consumer gets no push.
  `agent/getAuthenticatedExtendedCard` (#6124) answers a pinned peer with its
  OWN view only (the workflows its credential admits, its quota, its push URL),
  never another peer's or agent's; a host consumer is refused it. Every served
  card also carries the spec's JWS (`signatures`, EdDSA, `kid` = fingerprint,
  over the RFC 8785 form without `signatures`); `x-inflect-signature` covers
  neither signature member, and a JWS present must verify. Trust is the pin,
  never the header's `jwk`.

- **The HTTP+JSON binding holds no rule of its own** (#6124, owner decisions
  2026-12-06). `api/a2a/[tenantSlug]/rest/[...path]` translates a REST call into
  the v1.0 JSON-RPC request it means (`rest-binding.ts`) and calls
  `handleInboundA2a` with `binding: 'HTTP+JSON'`, which admits a host consumer
  and nothing else (`BINDING_ADMITS_HOST_CONSUMERS_ONLY`) and v1.0 only. Never
  add a check to the route: a second door with its own rules is the thing to
  refuse. A v1.0 host caller's shapes, both ways, are `v1-wire.ts`'s (#6149).

- **The gRPC binding is the same door in its own container** (#6124, owner
  decisions 2026-12-06). `a2a-grpc` (`scripts/a2a-grpc.ts`, the app image with
  its entrypoint overridden, `deploy/docker-compose.prod.yml`) serves
  `lf.a2a.v1.A2AService` from `vendor/a2a-proto/v1.0.1`, byte-identical to the
  spec (`a2a-proto-matches-its-provenance` holds the blob shas). It decodes each
  call to proto3 JSON, makes it the JSON-RPC request it means
  (`grpc-binding.ts`) and calls `handleInboundA2a` with `binding: 'GRPC'`: host
  consumers only, v1.0 only, and no rule in the listener. Encoding is strict (an
  undefined member fails INTERNAL, never dropped). Caddy routes
  `/lf.a2a.v1.A2AService/*` to it over h2c; `A2A_GRPC_INTERFACE` on `app` lists
  it on the card, and is set only beside the service.

- **The outbound rung lives on the `a2a-peer` connection, never on the peer.**
  The send is that connection's external tool, and its A2A branch in
  `adapterFor` runs BEFORE the read/write split, so every send takes the ladder
  whatever the tool declares. Nothing is sent from the call; the dispatch pass is
  the only sender, through `wirePost`.
- **A stopped agent's queued write does not leave** (`agentStopRefusalAtSend`,
  `usecases/external-write-agent-stop.ts`, asked by every sender of a journalled
  external write: the dispatch pass, the A2A send, the in-run Work IQ send). A
  platform or tenant kill holds every row; an agent kill, an agent that is not
  ACTIVE, or an open circuit breaker holds a row no person approved, and for an
  A2A task an agent kill holds an approved one too. A held row settles FAILED by
  name and is never sent later; a stop that cannot be read sends nothing. The
  orphan pass's own service-principal disable is the one exemption. A new sender
  asks it too, and claims the row before it sends (an A2A task before its receipt
  is kept), so two passes send once and a lost send settles INDETERMINATE.
- **`ctx.a2aInbound` only narrows.** A peer-started run's external writes are
  clamped to `PROPOSE_ONLY` (`clampForInboundA2a`, R17) and it gets no A2A send
  (R14). `executeFrom` restores it from `WorkflowRun.inboundPeerId`; a resume
  that dropped it would win `AUTOMATIC` back.
- **Admission before parsing.** `handleInboundA2a` parses nothing the peer wrote
  until kill, credential, receipt and admission pass. The peer is told
  "refused" whatever the reason; the reason goes to `AUTHZ_DENIED`.
- **Each tenant signs with its own key** (`TenantA2aSigningKey`, owner decision
  2026-10-19). The seed is in the Epic B manifest and is read only by
  `resolveTenantA2aSigningKey`; rotation is `admin.tenant_lifecycle`, never an
  API key, and RETIRES the old key (seed NULLed, public half kept) so receipts
  verify by the key id they name. There is no deployment key — do not bring
  back an env var. No key ⇒ `NO_SIGNING_KEY` both ways, asked inbound only
  after the peer has proved itself.
- **A receipt keeps the EXACT bytes and the key it verifies under.**
  `PeerAgentMessage` is write-once by trigger and its body is never sanitised
  or re-serialised. Verify against the key the row NAMES
  (`verifyStoredA2aReceipt(row, key, fingerprint)`), never one it supplies for
  itself. A reply whose receipt fails is discarded and settles `INDETERMINATE`.
- **A hybrid key never accepts Ed25519 alone** (post-quantum step 5, #6090;
  owner decision D7 2026-12-06). A peer's or a workspace's A2A key may hold an
  ML-DSA-65 half (`PeerAgent.signingPublicKeyMlDsa`,
  `TenantA2aSigningKey.publicKeyMlDsa`), and the suite every verifier requires
  is the KEY's (`a2aVerificationKeys` in `a2a/signer-key.ts`), never the signed
  thing's: a version-1 receipt, an `Ed25519` card or a version-1 acceptance
  from a key holding a half is refused (a receipt's reason is
  `RECEIPT_DOWNGRADED`), and a hybrid one from a key without is refused too
  (`RECEIPT_SUITE_UNEXPECTED`). A version-2 receipt travels in the
  COMPACT header (`2.` + statement + `.` + signature, base64url, 8 KB cap;
  version 1 keeps 4 KB). A stored receipt answers to its OWN row's half
  (`storedReceiptVerificationKey`), so an old row is never relabelled. A peer
  gains its half once, from a card a person approves; a withdrawn or changed
  half refuses the approval, and triggers make every half one-way. **Every
  workspace signs hybrid since step 6** (#6091): a rotation mints both halves,
  and a key minted earlier gains its half on first use, once, in
  `resolveTenantA2aSigningKey` (a conditional claim; one audit row). The version
  a key signs comes from the key too (`receiptSigningFor`,
  `peerInvitationAcceptVersionFor`, `a2aSigningSuiteOf`). The card names the
  half, so every pinned peer re-approves it once. ML-DSA signing is hedged, so
  the card's ML-DSA signatures are stored write-once in `TenantA2aCardSignature`
  and reused (`stableCardSigner`, owner decision D8, 2026-12-07): never sign the
  card fresh, or every pin breaks at the next re-read, and never re-sign a
  stored signature that fails to verify: the card is refused instead.
- **Write-once triggers on encrypted columns must admit the re-wrap.** The
  tenant-DEK and master-KEK sweeps rewrite every ciphertext with a raw
  UPDATE; the receipt, kill and key triggers let through ciphertext → `v2:`
  ciphertext with every other column unchanged, and nothing else. A new
  write-once table with an encrypted column needs the same exception.
- **The card copy is at most 15 minutes old** (`A2A_CARD_MAX_AGE_MS`, R18), and
  the per-peer quota is `PeerAgent.inboundMessagesPerHour` (1..1000, register
  key). Neither moves without the owner.
- **`iflp_` is not `iflk_`.** `/api/a2a` is its own `MACHINE_CALLER_PREFIXES`
  entry and self-authenticates; `matchTenantApiKeyRequest` is untouched, and the
  egress scan refuses both prefixes. Retiring the receiving agent revokes the
  peer's credential in the cascade, so the next message fails at the credential
  check.
- **An approved external write opens at `PROPOSE_ONLY`**, also on an
  `AUTOMATIC` connection: its authority is a person's approval, and the
  `AUTOMATIC` arm would demand a parameter set it never ran.
- **The per-peer kill is a sibling table** (`PeerAgentKillSwitch`), read
  uncached on every message both ways; an API key cannot lift it. It and
  `PeerAgentMessage` key the peer by plain id with no FK, so the tenant purge,
  which retains both, cannot cascade into them. Single writers:
  `a2a-messages.ts`, `a2a-peer-kill.ts`, `a2a-peer-credentials.ts`,
  `a2a-signing-key.ts`.

**A process-map proposal** (`propose_process_map`, #5053, two deploys) asks
for one new map; approval creates it DRAFT, in Document mode, in one
transaction (`createProcessMapWithGraph`), in the approver's name. Rules that
are each one careless edit from being undone:

- **One reader and one layout for review and approval.** `readProposedProcessMap`
  is the only reader of a stored payload and `proposed-map-layout.ts` the only
  placer, so a map the review surfaces cannot render cannot be approved, and
  the boxes shown are the boxes created. The layout copies the canvas's
  constants and is pinned to them by a test reading both files; leave
  `canvas-auto-layout.ts` a client module.
- **The agent names no key and no position**: steps are re-minted `n1..nN`,
  arrows are `e<i+1>` by position, and positions, parents, `dataJson`, edge
  controls and kinds, mode, status and freeform are refused. Approve-with-edits
  is refused for the kind (`PROCESS_MAP_PROPOSAL_NOT_EDITABLE`).
- **The approver also needs `processes.edit`**, asserted after the API-key
  refusal and before the signature and the claim. Both review surfaces offer
  Approve only on the server's `viewerMayApprove` (`viewerMayApproveProposal`,
  the table the usecase asserts); never compute it in a page.
- **The list is the record; the canvas is a picture.** `ProcessMapProposalPreview`
  renders every step and arrow as plain text. The read-only canvas under it
  lives in `components/processes/` (the editor's module boundary) and is
  loaded with `next/dynamic`, `ssr: false`, behind an error boundary; never
  import it statically, and never let its failure hide the list. It mounts
  `TldrawProcessCanvas` with `embedded`, which must not auto-focus: a focused
  second editor takes the page's keyboard.
- **The brake `PROCESS_MAP_PROPOSALS_IMPLEMENTED` also withdraws the tool**
  (`loadableProposeTools`), so setting it back to false stops new rows and
  approvals while the readers keep reading.

**The inventory view key** (`admin.agent_registry_view`, #3710) is read-only:
the register list and row, scans and the matrix, `get_discovered_agent`, the
governance pack, and — beside `admin.view` — runs and proposals. OWNER, ADMIN,
AI_ADMIN and AUDITOR hold it. Three rules in it are easy to undo:

- **Every inventory read also admits `admin.agent_registry`**
  (`mayReadAgentInventory`): a custom role saved before the split takes the view
  key from its base role, and reading the view key alone takes the inventory
  away from it.
- **Only its own name grants it.** `admin:agent_registry_view` is the one
  scope; `*` and `admin:*` do not carry it (`WILDCARD_EXCLUDED_ACTIONS`). Folding
  it into a wildcard would have every key already issued read owner references.
- **It grants no write.** Filing the pack, every register write, scanner keys,
  peers, intake and acceptances stay on the register key;
  `tests/unit/agent-registry-view-key.test.ts` reads every write handler off the
  filesystem and refuses a view-only caller. The edge admits an AUDITOR to a GET
  of the five inventory routes and the quarantine read only
  (`AUDITOR_ADMIN_READ_PATHS`): exact templates, so `…/harness-estates` is
  admitted and `…/harness-estates/[estateId]` is not. The quarantine read is
  admitted so its usecase can apply the owner's switch (below); the edge decides
  nothing by itself there.

**Agent oversight settings** (round 15, owner decisions 2026-11-01;
`usecases/agent-oversight-settings.ts`, the only writer of the five columns on
`TenantSecuritySettings`, set on Admin → AI features under
`admin.tenant_lifecycle`, never by an API key or an agent):

- **Only a person decides a proposal.** Approve, reject and bulk reject ask
  `assertPersonDecides` first: an API key, a context acting for an agent and a job
  are refused (`agent_proposal_human_review_required`, with an `AUTHZ_DENIED` row).
- **A composed request needs another approver** while
  `agentComposeNeedsSecondApprover` is on, its default. `/agents/compose` writes
  `AgentProposal.composedByUserId`, and `approveAgentProposal` refuses that user
  (`COMPOSER_MAY_NOT_APPROVE`, with an `AUTHZ_DENIED` row). Every approve path
  passes that one check. A rejection by the composer is a withdrawal and stays
  allowed, and a proposal with no recorded composer is never refused by it.
- **An exact-value parameter edit needs another approver** only while
  `agentExactParameterEditNeedsSecondApprover` is on; it is off by default,
  which keeps the rule before it. A template edit's proposer is refused by the
  approval trigger whatever the switch says.
- **The decision log, receipts and quarantine are read under ONE rule**,
  `mayReadOversightSurface`: the register key reads all three, and the
  inventory view key reads a surface only while its switch
  (`auditorReadsAiDecisionLog` / `…AgentReceipts` / `…AgentQuarantine`) is on.
  All three are off by default. The usecases apply it (`listAiDecisions`,
  `listReceipts`, `getReceiptForExport`, `listQuarantinedAgentProposals`), so
  the receipts API, which used to answer every member, now follows the page.
  Pages and the views menu read `oversightReadsFor`. Do not copy the rule into a
  page.

**Text written from a person's own records is shown to that person only**
(`services/personal-run-text.ts`, `lib/mcp/personal-reads.ts`). A module's
record can be one person's alone, and Work IQ answers with one member's mail
and files, so a key to the run page or the decision log is standing over the
record, not over what the run read. Rules that are easy to undo:

- **The read funnel marks the run before it releases the result.** Any module
  read tool (by name), any Work IQ tool and a `list_tasks` that returned a
  module's task call `recordPersonalRead`, which sets
  `WorkflowRun.readPersonalData` (written `false` at creation, one-way by
  trigger). A run this worker no longer holds cannot be marked, so the call is
  refused (`PERSONAL_READ_NOT_RECORDED`). An assistant turn's row carries
  `AiDecisionLog.readPersonalData`, written at insert and frozen; a turn with
  history in a workspace holding a module is marked too.
- **Every reader of run text asks `runsWithheldFrom`**: the decision log, the
  run list, page and step feed, the ad-hoc answer, code files and proposing one
  as Evidence. The reader is the person who started the run, in their own
  session, or the very key that started it; an OWNER is not. A withheld text is
  null beside a flag that says so, never shown empty, and the Agent 365 export
  sends placeholders. A new reader of run text asks it too.
- **A row that does not say is not "no".** NULL is "not recorded": a run is
  judged by its step ledger, an assistant turn from 2026-12-13 on is its
  asker's, and an earlier row is shown, because nothing it could read existed.
- **Such a run remembers nothing** (`PERSONAL_SOURCE` in `rememberRefusal`, both
  engines): an agent's memories reach everybody it runs for, and the final
  answer can repeat what a tool returned.
- **`get_tenant_context` never returns a module's audit rows**, to anybody: a row
  cannot say whether its record is private. An entity its map does not name
  needs `admin.view`.

**A Flue run's declared input reaches the model as data**
(`src/lib/agentic/flue/run-message.ts`): the definition's `requiredInput` keys
and nothing else, read from the sealed context under verification, neutralised,
fenced and labelled `agent.run-input`. The decision digest is over that message,
so keep the one `runMessage(...)` binding both readers share.

**Auditor independence and workpapers** (step 3b, #3675) carry rule 8, "the
auditor is not the auditee". Five rules, each held by a test:

- **NULL is "not declared" and never satisfies a check.**
  `TenantMembership.lineOfDefence` has ONE writer, `setMembershipLineOfDefence`:
  a literal `requirePermission('admin.owner_management')`, AND a built-in role
  of OWNER (a custom role carrying the key does not make an ADMIN one), a person
  rather than a credential, and never one's own membership. Every change is
  audited.
- **The independence check REFUSES only while an agent's standing as an auditor
  is being granted**: registration, an amend that sets `isAuditor`, and every
  move to ACTIVE (`assertActivatable`). The insert recipe asks it too, so no
  caller inserts around it; the trigger `registered_agent_auditor_independence`
  backs all three. DRAFT and SUSPENDED agents are audited agents. Every LATER
  break — transfer completion, an agent registered to the owner, an auditor
  unmarked, the owner's line moved, the owner's membership ended — raises one
  HIGH finding per auditor
  (`sourceKind = AUDITOR_INDEPENDENCE`) and never suspends or refuses. Do not
  turn the finding into a refusal: it would block an accountability handover two
  people agreed.
- **Take `lockAuditorIndependence` FIRST** in any new path that can make or break
  independence — before any row lock, or two such paths can deadlock — and the
  trigger takes the same key.
- **A workpaper is one-way and the auditor's.** Only a job or a context whose
  `agentId` is the ACTIVE, independent auditor writes one; every column is
  frozen at insert apart from a review stamp set once by a SECOND- or THIRD-line
  member who does not own the auditor (`WORKPAPER_STAMP_LINES`, #3735; the
  trigger freezes the rest for every role; no `app_user` DELETE); the first
  sample per (procedure, period) is binding (trigger). No free-text column: a
  new one is a decision in `encrypted-fields.ts`, not an addition.
- **A workpaper links findings and never closes one.** `AuditWorkpaperFinding` is
  insert-only, and the workpaper usecase and repository write no `Finding` —
  `tests/integration/audit-workpaper.test.ts` reads both files for it.

**The auditor's procedures** (`services/audit-procedures/`, step 3c, #3676) run
library v1 — catalogue procedures 1 to 5 — on the control-test runner as the
registered auditor agent. Six rules, each held by a test or a lint rule:

- **Library v1 is owner-approved, not independently approved.** There is no
  internal audit, managed-service provider or external auditor: the owner is
  the sole operator, and approved catalogue versions 1 and 2 on 2026-11-10.
  `CATALOGUE_VERSION_STATUS` records each party's act as
  `OWNER_APPROVED_NOT_INDEPENDENT`, never `APPROVED` or `AGREED`, which would
  name an independent party; the reliance pack keeps both catalogue limits for
  that reason. Changing a value is a claim about somebody's act; it belongs only
  in the pull request that records it on the version's issue: #3663 for
  catalogue version 1, #4379 for version 2.
- **One runner, one INTEGRATION handler.** `agenticControlTestHandler` sends a
  `procedure` config to `auditProcedureHandler`; never a second runner or a
  second INTEGRATION registration (the registry throws on one).
- **The auditor reads and proposes.** Its remit is Inflect's read tools and
  `propose_finding` (`AUDITOR_TOOL_REMIT`), refused at grant, mark and
  activation, and the handler will not run an auditor that exceeds it, is
  killed, inactive or not independent. Exceptions leave only as
  `propose_finding` proposals through the funnel under the auditor's identity
  (principal: its owner's own membership); a procedure result sets
  `findingsRaisedAs: 'PROPOSALS'`, so the runner writes no Finding. The ESLint
  block over the directory refuses finding writes and stored-figure reads
  (`resultJson`, `executedAt`, breaker and card counts).
- **Zero is never complete, in the catalogue's order** (`decideConclusion`):
  precondition → FAIL → untestable → PASS, and PASS only as
  `populationCount > 0 && tested === sampleSize && exceptions === 0`. An empty
  population is INCONCLUSIVE and stamps no `lastTested`.
- **The workpaper is written in the runner's transaction** (`afterEvidence` →
  `recordAuditWorkpaperInTx`): a second transaction cannot see the uncommitted
  `ControlTestRun` and is refused `RUN_NOT_FOUND`. Each exception names its
  proposal; a re-run names the live one rather than proposing again.
- **Only the auditor's owner sets or switches off a procedure plan.** Every path
  that can pause, archive, unschedule, re-type or delete a test plan asks
  `assertAuditorOwnerMayChangeProcedurePlans` (`usecases/audit-procedure-plans.ts`)
  and refuses anyone but a PERSON who owns the auditor the plan names — never
  an API key, agent or job, the owner's own key included —
  `AUDIT_PROCEDURE_PLAN_OWNER_ONLY`. A new path that stops a plan running asks
  it too, or the audited first line can switch off its own audit. The plan is
  where the second line's parameters live, and the library keeps no default
  for them (pilot values: `usecases/audit-pilot-setup.ts`, run from the
  `/agents/audit-pilot` page as the owner, or from `scripts/audit-pilot-setup.ts`).
  The auditor is owned by the caller unless `ownerUserId` names another member
  (#6173) — necessary because the owner must be SECOND line and
  `setMembershipLineOfDefence` never writes one's own membership, so in a
  workspace with a single OWNER the caller can never be a valid owner. The caller
  still performs every write and still needs its keys; naming an owner moves only
  who is accountable, and so whose line of defence and independence are read.
  That includes the plans' FIRST set-up, the one exception to the owner-only
  rule (owner decision 2026-12-07): `scheduleTestPlan`'s `firstSetUpByPilot`,
  passed by the pilot alone (`tests/guards/procedure-plan-pilot-first-setup.test.ts`),
  admits a person putting a procedure on a plan that carries none yet, when the
  plan's owner is the named auditor's owner (`pilotMayFirstSetUpProcedurePlan`).
  Every later change, pause or delete is the owner's.

**Internal audit's sampling of the workpapers** (step 3d, #3677) is the check on
the auditor. The DAILY sweep (`jobs/audit-workpaper-sample-review.ts`) draws
the auditor's workpapers into `AuditWorkpaperSampleReview` and assigns each to
an ACTIVE THIRD-line member; that member answers on `/audits/workpaper-reviews`
(`usecases/audit-workpaper-sample-review.ts`). Ten rules, each held by a test —
the last three, and the daily cadence, are owner decisions of 2026-10-19:

- **Drawn and assigned by the sweep, answered by the assignee, and nothing
  else.** No route draws, opens or assigns a review; the review usecase never
  creates a row or moves an assignment, and the sweep never writes an answer
  (`tests/guards/sample-audit-single-draw-seam.test.ts`). A
  person who could pick the workpaper or the reviewer would be choosing what the
  agreement rate measures.
- **The draw is a keyed decision PER WORKPAPER, not a rank over a run's
  population.** `sampleScore` (the ASI09 sampler's HMAC) against the tenant's
  rate, with the epoch fixed by the workpaper's PERIOD
  (`audit-workpaper-review@<periodLabel>`), never the run date. A rank would
  re-draw a grown population and creep towards everything; a per-workpaper
  decision is re-derived identically by every sweep and is monotone in the
  rate — which is why the sweep can run DAILY: re-deciding a workpaper gives
  the same answer and the `(tenantId, workpaperId)` unique holds one row, so a
  second run the same day changes nothing. The rate is the per-tenant
  `TenantSecuritySettings.workpaperReviewSamplePercent` (100 — the pilot
  reviews every workpaper; an unreadable value reads as 100, never less), and
  each row records the percent, epoch and seed fingerprint it was drawn with.
- **Only an ACTIVE THIRD-line member who does not CURRENTLY own the auditor is
  ever asked or answers** — `isEligibleReviewer`, asked by the sweep's pool, by
  the read, by the answer, and again by the trigger
  `audit_workpaper_sample_review_assert_reviewer` on every assignment and every
  answer. The owner is excluded even when THIRD-line. Nobody eligible is
  `UNASSIGNED` with a named reason (CHECK-pinned), never dropped and never
  given to somebody ineligible; the next day's sweep re-draws only a PENDING row
  that nobody can answer, from the same epoch, and never moves a valid
  assignment.
- **The answer is write-once, codes not prose.** CONCURRED / DISSENTED /
  INDETERMINATE by the assignee (CHECK: `reviewedByUserId = assignedToUserId`),
  once; dissent is `WORKPAPER_REVIEW_DISSENT_CODES`, pinned by a CHECK to that
  vocabulary, and the table has no free-text column. Adding a code widens the
  CHECK in a migration; never repurpose one. The answer also sets the
  workpaper's 3b review stamp when nobody has (`stampWorkpaperReviewedInTx`).
- **A DISSENTED answer queues exactly ONE finding proposal through the
  ordinary queue** (`createAgentProposal`), under the reviewer's own session —
  never as the auditor agent through the tool funnel, which would attribute the
  check to the auditee and let the auditor's kill switch stop it. With no agent
  and no key it pins `NO_POLICY_CARD` and tiers as `HUMAN_AUTHOR`; a person
  decides it with `approveAgentProposal`, and nothing here writes a `Finding`.
  Exactly once: a per-review advisory lock, the row's write-once
  `findingProposalId`, and the origin ref in `AgentProposal.proposedBySessionRef`
  (`audit-workpaper-review:<reviewId>` — a plain column, the payload is
  encrypted) for a raise interrupted before the link. A raise that fails after
  the answer committed is raised by the next sweep. A proposal that EXPIRES
  undecided is NOT raised again (owner decision, 2026-10-19): the link is
  write-once, and the expiry is itself the record that nobody decided.
- **The agreement rate counts CONCLUDED reviews only** (`workpaperReviewRate`).
  A drawn but unreviewed workpaper is in neither the numerator nor the
  denominator; INDETERMINATE and UNASSIGNED are excluded and reported beside
  the rate; and with nothing concluded both rates are `NOT_ASSESSED`
  (`NO_CONCLUDED_WORKPAPER_REVIEWS`) — never "100% agreement". The figures are
  report 6 of the governance pack (`workpaper-review`, metric ids
  `assurance.workpaper_*`), each with its definition.
- **Reading a review's workpaper takes being its assignee or internal audit,
  never `audits.manage`.** The routes take `audits.view` (every role: an
  internal auditor is often an AUDITOR); the usecase narrows every verb and
  audits each who-may refusal as `AUTHZ_DENIED`. "Internal audit" is ONE rule
  (`readInternalAuditStanding`): a person, an ACTIVE THIRD-line member, who owns
  no agent that is or has written as the auditor.
- **Internal audit sees every assignment; everybody answers only their own.**
  `listWorkpaperReviews` returns every row in the tenant to internal audit
  (`scope: 'ALL'`), with the assignee and status, and only the caller's own to
  anybody else; somebody else's row opens read-only (`viewer.answerable` is
  false) and its answer is still refused `NOT_ASSIGNED_REVIEWER`. The auditor's
  owner never sees the overview, even on the third line.
- **Only internal audit sets the sampling rate** (`setWorkpaperReviewSamplePercent`,
  `PUT …/workpaper-reviews/sample-rate`): an API key, an agent or a job is
  `NOT_A_PERSON`, anybody off the third line `REVIEWER_LINE_NOT_THIRD`, the
  auditor's owner `REVIEWER_OWNS_AUDITOR`, each a 403 with an `AUTHZ_DENIED`
  row; the change is audited before and after; 1..100 in the schema and in the
  CHECK — 0 is not a rate. The second line operates the auditor, so it must not
  be able to steer how closely the auditor is checked.
- **The dissenter never decides their own dissent's proposal** — approve,
  approve with edits, reject or bulk reject. `assertNotDissentAuthor` in
  `agent-proposals.ts` reads the review named by the proposal's origin ref and
  refuses its `reviewedByUserId` with `DISSENT_AUTHOR_MAY_NOT_DECIDE`, keyed off
  the REVIEW rather than who created the proposal, because the sweep's heal
  raises it under a system context. A ref naming a review the tenant does not
  hold refuses everybody (`DISSENT_AUTHOR_UNKNOWN`). Every deciding path calls
  it, and the database holds the same bar behind it (#3760): triggers on
  `AgentProposal` (a PENDING to ACCEPTED, EDITED or REJECTED move) and on
  `AgentProposalApproval` (a signature) refuse the review's dissenter under every
  role, and a dissent proposal's `proposedBySessionRef` is write-once
  (`DISSENT_ORIGIN_IMMUTABLE`), so the ref cannot be cleared first. The usecase
  still refuses first, because only it writes the `AUTHZ_DENIED` row.

**A review's ownership suggestion is a read model, not a write** (#3728, owner
decision 2026-10-19). `captureReviewAttribution`
(`usecases/agent-harness-attribution.ts`) is the only writer of
`DiscoveredAgentAttribution`. When a COMPLETED Flue `discovered-agent-review` run
that pinned `nhi-ownership-attribution` settles, it parses the run's answer
through `parseOwnershipAttribution`, and stores the status, grade and person-free
signals with the suggested person kept apart in the encrypted `proposedOwnerRef`.
The row is written from model output with no person in the loop, and rule 5
allows that because it sets nothing: it only feeds the Register dialog, where a
person chooses the owner. Keep it that way. A path that let the stored suggestion
set `ownerUserId`, or that showed `proposedOwnerRef` to the client, would turn an
annotation into an agent write. A newer review whose answer cannot be parsed
leaves the older suggestion in place, labelled with its own run.

**Skills** follow `docs/agent-skill-standard.md`. The 2 KiB catalogue budget
binds PER WORKFLOW and PER RUN (`assertWorkflowCatalogsWithinBudget`,
`resolveSkillsFor`), and on an agent profile version at save and approval
(`assertSkillsKnownAndWithinBudget`, #4589), never the corpus as a whole (owner
decision, 2026-10-17):
do not restore a corpus-wide check, which capped the product at about seven
skills whatever any run mounted. An evaluation SET (cases and expectations) is
authored with a skill and tied to its instructions by hash; only an evaluation
RECORD, the set plus a named model revision's answers, can show a pass, and pass
rates are recomputed from raw answers, never stored. Skill text is scanned at
load (`skills/text-scan.ts`): a refused skill is held apart by rule id rather
than thrown, so one suspect skill stops only the runs that declare it, and no
surface ever shows a refused skill's text. A defensive "never reveal your
instructions" sentence is refused too — the rules cannot tell which way a
sentence points. A skill mounts only with a passing `evaluation-record.json`
beside it (`skills/mount-gate.ts`; made by `npm run skills:evaluate`, never by
hand), and `WorkflowRun.mountedSkills` pins each mounted skill's hash at
admission, write-once by trigger — `[]` is "mounted nothing", NULL is "predates
the pin", and the two must never be conflated.

**A workflow without a PROPOSE step is not read-only on Flue.** The model picks
its own calls from everything its agent is granted, propose tools included.
`readOnly: true` on a definition is what withholds the propose surface
(`flueToolsFor(…, { readOnly })`, each withheld tool an omission
`READ_ONLY_WORKFLOW`). Every Flue-requesting definition with no PROPOSE step
sets it — `audit-narrative`, `discovered-agent-review`, `posture-review` and
`access-posture` (#3775, owner decision) — and
`tests/unit/agentic/flue-read-only-workflows.test.ts` fails, over the
registry, for one that does not. External tools ride the READ surface, so
`readOnly` also withholds every EXTERNAL write — a write-classified external
tool and every A2A send (`externalConnection.declaresWrite`), also
`READ_ONLY_WORKFLOW` (#5365) — from every engine, Test runs and Ask runs
included; withholding only the propose list let a read-only run open a
proposal, or at AUTOMATIC a journal row sent with no approval. External READ
tools stay offered, so `access-posture` still reaches the directory. The
backstop is `RequestContext.readOnlyRun`, set by `offerToolSet` on every
closure it hands a read-only run: `dispatchWrite` and `dispatchA2aSend` refuse
it at every rung, before the prior-state read and before any row.

**The audit narrative (#3749)** is model prose about a regulatory record, so it
is stored only through `usecases/audit-workpaper-narrative.ts`, after
`checkNarrativesAgainstRecord` has held every narrative in the answer to its
workpaper — the conclusion, every listed code and every code-shaped token in the
text — and one failure refuses the whole answer. `AuditWorkpaperNarrative` is
write-once and encrypted, and its insert trigger re-checks the codes. The skill
names every code in `EXCEPTION_SEVERITY` (a unit test fails when the library
gains one it does not name), and the answer is one JSON block because the
capture reads it back from the 4000-character decision-log summary.
The daily `audit-narrative-dispatch` keeps a tenant to one run a day by
`NARRATIVE_RUN_SPACING_HOURS` read against `WorkflowRun`, not by a BullMQ
bucket, so it is a dispatcher by name only; it starts runs as a JOB context
carrying the auditor's `agentId` and its owner's permissions resolved that day,
and refuses `engine_not_flue` rather than start a static run that can narrate
nothing.

**Tenant-authored skills** (#3680) pass the same gate, and four rules in it are
easy to undo. A `TenantSkillVersion` mounts only when APPROVED by someone other
than its author (usecase AND a CHECK), its record is recomputed at every mount,
and its decrypted instructions still hash to `approvedContentHash`: the
encrypted column cannot be frozen against the DEK rotation sweep, so that
recomputation IS the freeze, and dropping it as redundant leaves the text
unbound. An edit is a new DRAFT version; the approved one keeps serving until
the new one is approved. The mount reads only the run's own tenant
(`tenant-mount.ts`), and the budget counts repository and tenant skills
together. A tenant pin adds `origin: 'tenant'` and `versionId`; a repository
pin keeps exactly its three keys, so a run pinned before tenant skills existed
does not drift on resume. Two keys since #3778: `admin.agent_skill_author`
creates, versions, attaches a record and submits, and `admin.agent_skill_review`
approves, rejects and retires; a read takes either, and no API key holds either.
A custom role stored before the split takes authoring from its own review key
(`DERIVED_FROM`).

**The two IAM skills' answers** (`src/lib/agentic/iam-skill-outputs.ts`, since
#3668) are parsed before anything acts on them, and three rules there are easy
to undo:

- **An attribution is a suggestion by type.** `AttributionStatus` is the
  reconcile engine's `Outcome` minus `LINKED` and `NON_PERSON`; no arm carries
  an owner the run recorded. Do not add a `CONFIRMED` status or an
  `ownerUserId` member: a person confirms in the registration intake (2a), and
  the grade and outcome are re-derived from the answer's own signals.
- **A met verdict with no evidence reference is REFUSED, not coerced.** The
  ladder would read it as not met, so accepting it lets an answer claim a pass
  its own level does not contain. An answer stating a `level` is refused too.
- **The facts read (`get_discovered_agent`) takes `admin.agent_registry`**, the
  key every harness read takes, and no API-key scope carries it — so a Flue run
  (always agent-key-bound) is never offered it, and the Flue engine does not
  pass the run input to the model either. Closing that is an owner decision
  about who reads the agent inventory (a view key), never a weaker key chosen
  to make the tool reachable.

**The retirement cascade and agent ownership transfer, since 2a (#3698).**
`retireRegisteredAgent` is one act under `admin.agent_registry` alone, and its
effects live in `usecases/agent-retirement-cascade.ts`. Rules that are each one
careless edit from being undone:

- **Every effect is written DIRECTLY**, never through `revokeApiKey`
  (`admin.manage`), `revokeAgentTool`, `updateAgentPolicyCard` or the scanner-key
  revoke. Calling a standalone verb adds its gate to retirement without anybody
  deciding it should (0e: every effect takes authority away).
- **Status first, audit last.** The status UPDATE takes the agent row lock that
  the insert triggers' `FOR SHARE` waits on, so nothing inserted for the agent
  slips in behind the cascade; `logEvent` writes on its own connection, so a row
  written before an effect that then threw would narrate a rollback.
- **Every authority-bearing insert for an agent takes `FOR SHARE` on its row in
  a trigger** — a `PENDING` proposal, a card version, an ownership transfer, an
  unrevoked `TenantApiKey` (insert or re-bind) or `AgentHarnessScannerKey`, and a
  `RegisteredAgentTool` grant. The human usecases that mint keys and grants read
  the status UNLOCKED, and an FK check's `FOR KEY SHARE` does not conflict with
  retirement's `FOR NO KEY UPDATE`, so without the trigger a key minted at the
  moment of retirement survives it, unrevoked. A new table carrying authority
  for an agent needs the same trigger, or "retirement leaves nothing" stops
  being true of it.
- **`RETIRED` is terminal** — `setStatus` matches no retired row and a trigger
  refuses any move out of it. Every one of these triggers raises the
  `AGENT_RETIRED:` prefix (default SQLSTATE, not `restrict_violation`, which
  Prisma renders as an FK error), and each writing usecase maps it back with
  `isAgentRetiredDbRefusal` to the error it gives when it sees the status itself.
- **Retirement withdraws per-agent evidence of OPEN periods, and nothing
  tenant-wide** (#3700, under the owner's decision 13 of 2026-10-18). The
  cascade's last effect is `withdrawRetiredAgentEvidenceInTx`, reason
  `AGENT_RETIRED`, basis `PER_AGENT_OPEN_PERIODS`. Do not widen it to a
  tenant-wide artefact — that retracts true evidence about every other agent, and
  a CHECK refuses an `AGENT_RETIRED` withdrawal on a row with no agent — or to a
  closed period, whose record of what the agent did stays true. Audit rows from
  before #3700 say `POPULATION_LEVEL_ONLY`; they were true then.
- **The owner moves only by the two-step transfer**
  (`usecases/agent-ownership-transfer.ts`). `UpdateRegisteredAgentSchema` refuses
  `ownerUserId` by NAME (a stripped field would answer 200 with nothing changed),
  and `RegisteredAgentRepository.update` excludes it by type; `moveOwner` is the
  only post-registration write of the column.
- **Only the person a transfer names completes it; the person who started it
  never can.** The usecase asks that first, from the stored row; the claim's
  WHERE names the recipient; and CHECKs make any other completion
  unrepresentable. Both routes carry a literal
  `requirePermission('admin.agent_ownership')` (#3699; `admin.tenant_lifecycle`
  until then), ruled above the `/admin/agents(/.*)?` catch-all, so the
  recipient must hold the key too. OWNER and AI_ADMIN hold it; ADMIN does not —
  ADMIN holds the register key, and an agent's accountable owner must not be
  movable by the role that owner is accountable to.
- **A recipient must be able to reach step two, and step two has TWO gates.**
  The routes sit under `/api/t/:slug/admin/`, where the edge middleware refuses
  any session whose BUILT-IN role in that tenant is not ADMIN or OWNER — or
  AI_ADMIN, which it admits to the agent paths only — before the route runs; a
  custom role never enters that check. So step one accepts an OWNER, an
  AI_ADMIN, or an ADMIN whose custom role carries the key — never a
  READER/EDITOR/AUDITOR membership, whatever custom role it holds
  (`TRANSFER_RECIPIENT_MEMBERSHIP_ROLES`).
  `tests/unit/agent-ownership-transfer-edge-gate.test.ts` runs the real
  middleware and fails if the set and the edge disagree. The usecase gates on
  `assertCanRead` + the key, not `assertCanWrite`: AI_ADMIN, and an ADMIN
  membership with a READER-based custom role, resolve `canWrite: false` and are
  valid recipients. The edge reads the role in THIS tenant's membership, from
  the session's `memberships[]` entry for the URL's slug (`checkAdminAccess`,
  #3701), which is the row the step-one check reads.
- **At most one `PENDING` transfer per agent is a PARTIAL unique index in the
  migration.** Do not add a `@@unique` for it. A row that has left `PENDING` is
  immutable (trigger) — 2b's `OWNER_DEPARTED` lift is to read `COMPLETED` rows —
  and `app_user` holds no DELETE on the table.
- **Lock order is agent row, then transfer row**, on every path that takes
  both: step one reads the agent `FOR SHARE` before it stamps a lapsed transfer
  (`lockLifecycleStateForShare`), completion moves the owner before it claims
  the transfer, and retirement writes the status before it closes the open
  transfer (CANCELLED if live, EXPIRED if lapsed). Step one used to stamp first
  and lock the agent second, and deadlocked with a retirement whenever the row's
  deadline fell between the two requests' clocks.

**Per-agent evidence** (#3700, `AGENT_ACTION_RECEIPTS_PER_AGENT` and
`AI_DECISION_RECORDS_PER_AGENT`) is the month's receipts and decision records cut
by agent, on the tenant-wide kinds' own controls. Rules each one careless edit
from being undone:

- **Per-agent KINDS, not an `agentId` on the old kinds.** A container built
  before the column looks an artefact up by `(tenant, control, kind, period)`;
  on a shared kind that lookup could find a per-agent row and overwrite it with
  the whole tenant's counts. The CHECK `AgenticEvidenceArtefact_agent_scope`
  pairs a per-agent kind with an agent and a tenant-wide kind with none.
- **The identity is five columns, `NULLS NOT DISTINCT`, and Prisma cannot spell
  that.** Every tenant-wide row's agent is NULL, so the default semantics would
  admit a second tenant-wide row per identity. Lookups are `findFirst` (a compound
  unique input cannot name a NULL); do not regenerate the index from the schema.
- **Attribution is our binding, never the record's claim.** A receipt is the
  agent's whose SUBMITTING key is bound to it (`mcpKeyId` → `TenantApiKey.agentId`,
  read at emission — so a verb that re-binds a key must first stamp receipts at
  ingest), never pipelock's `agent_id` (its namespace, sender-chosen on an
  unverified receipt; the run nonce is never stored as one). One verified receipt
  is one row and one audit entry: `signatureDigest`, over the DECODED signature,
  is unique per tenant, and posting it again returns the stored row (200,
  `replayed`) with the first submission's attribution. A decision is `AiDecisionLog.agentId`,
  stamped by `logAiDecision` from `ctx.agentId ?? null` and in the append-only
  trigger's column set. It has no FK on purpose: the log survives a tenant purge.
- **One read, cut in memory.** The per-agent facts are partitions of the
  tenant-wide read; the attribution column is selected beside a fact and never
  put into one, so the tenant-wide digest and body are byte-for-byte unchanged —
  `tests/unit/agentic-evidence-per-agent.test.ts` pins them to pre-#3700 values.
  The per-agent digest (`perAgentPopulationDigest`) binds the agent.
- **Nothing is written CURRENT for a retired agent, held three times**, because
  the plan and each write are separate transactions: the plan skips RETIRED; each
  per-agent write takes `FOR SHARE` on the agent row FIRST — before any Evidence
  row, the order retirement locks in — and refuses; and a trigger refuses the
  same write from any writer (`AGENT_RETIRED:` prefix). A row withdrawn
  `AGENT_RETIRED` is terminal: the update branch that revives a withdrawn row
  whose basis holds again never revives it. The withdrawal sweep re-asks
  `AGENT_RETIRED` for open periods, which covers a retirement run by a build
  that did not know the kinds.
- **The emitter's file stays the only writer.** `withdrawRetiredAgentEvidenceInTx`
  lives there and carries no gate of its own: retirement is one act under
  `admin.agent_registry`, and borrowing the emitter's `assertCanWrite` would add
  a gate nobody decided.
- **`AGENT_SPENDING_AUTHORITY_PER_AGENT` (Agent Pay 3.1) has no tenant-wide
  twin, and its source is a row CHANGED IN PLACE.** A closed month is re-emitted
  only for an agent none of whose envelopes changed after the month ended
  (`loadSpendingAuthorityMonth`); drop that filter and December's limits are
  printed as October's. Its body carries limits, currency and merchant COUNTS;
  the fact types in `spending-authority-evidence.ts` are the complete set of
  fields it may render, so do not add a token requestor or reference, a merchant,
  a person, an agent name or free text to them.
- **"No agent pays undeclared" is a number only when a scan LOOKED**
  (`paymentDiscoveryBasis`, read by that body and by report 7): every trusted
  scanner that reads code read it in full, under a contract that reports payment
  clients (`/4` on, `AgentHarnessScan.contract`; NULL is not known to have
  looked). Otherwise it is NOT_ASSESSED, and an open finding is still counted.

**An agent's signing key directory** (Agent Pay 2.4,
`usecases/agent-signing-directory.ts`, the only writer of
`AgentSigningDirectory`) is read outside every transaction and recorded only
while the row still names the address that was read. Two rules there are easy to
undo. Its finding, `AGENT_SIGNING_DIRECTORY_INVALID`, closes only on a valid read
or a person's withdrawal of the agent's last live envelope: clearing or changing
the address, or an envelope that expires, HOLDS it. And VALID means the site
listed a usable key, never that the keys are this agent's, so nothing may read it
as proof of identity or as authority.

**The integration passport** (#3672, `docs/integration-passport.md` is the
specification) is one record per `mcp-server` connection, built by the pure
`src/lib/agentic/integration-passport.ts`, compared by the pure planner
`integration-passport-drift.ts`, and written by the weekly
`integration-passport-sweep` (Sunday 05:45 UTC). Nine rules, each one careless
edit from being undone:

- **Stored rows only, one decrypt, kind only.** The builder never calls the
  server. Each connection's secret is decrypted once, handed to
  `resolveMcpCredentials`, and only the grant KIND leaves; one that does not
  decrypt is `invalid`. Every row type declares the complete set of fields the
  builder may read, and the load `select`s name nothing else — a parameter
  set's values and a pin's text are excluded by not being selected. Timestamps
  are ISO strings before the digest (`canonicalJson` writes a `Date` as `{}`).
- **There is no passport table, and the prior is the EMITTED artefact.** Last
  week's passports are the newest `INTEGRATION_PASSPORTS` artefact strictly
  before this ISO week, read out of `Evidence.content` and verified against
  `AgenticEvidenceArtefact.sourceDigest`, which has no route writer. A prior
  that fails is `PASSPORT_PRIOR_UNVERIFIABLE` (HIGH), never a silent baseline.
  "Strictly before" is what makes a re-run in the same week idempotent; do not
  compare against "latest, this week included".
- **Events only in the transaction that emits.** Event findings carry the ISO
  week in their `sourceRef` (`…@2026-W42`) and are written only by a pass that
  also emits the passport they were found against, in the same transaction. A
  pass that raised events without emitting would leave the same prior and raise
  them again next week under next week's key. State findings carry no week,
  reopen when the condition returns, and close only on positive evidence.
- **No accountable owner means the OWNER role, with no assignee — and the
  assignee follows the owner while a finding is open.** P11 is
  `IntegrationConnection.ownerUserId`, set only by `setIntegrationConnectionOwner`
  (its own `admin.manage` route — never the connection upsert, whose
  `isEnabled ?? true` would re-enable a disabled connection). An owner without an
  ACTIVE membership is no owner. Every sweep moves each open finding about a
  connection to its current accountable owner (`intendedAssignee`), rewriting
  only the description's ownership TAIL (`reassignedDescription`) — so a
  connection finding's description must END with its ownership sentence. A
  create-only reconcile left the first Sunday's findings, all raised while the
  new column was empty, unassigned for good.
- **Never silent.** A tenant whose passports were not emitted gets
  `PASSPORT_NOT_EVIDENCED` with its reason; a truncated read (any source at its
  cap) compares, emits and closes nothing but still raises the state findings
  of the rows it read — each is a condition observed on a row, true whatever
  lies past the cap; every tenant ends in a counted outcome on
  `agentic.integration_passport.sweep`.
- **A passport is read by every evidence reader, so P1 is never the URL.** The
  emitted Evidence is `assertCanRead` and can travel in an audit pack's share
  link. A
  URL's path or query can carry a credential, so the endpoint is its origin plus
  `keyedChangeDigest` of the whole URL (HMAC under the deployment key, computed
  in the usecase because the builder is pure). Never put `configJson.url`, or
  anything else that is a secret in other hands, into the bundle or a finding.
- **`asOf` names a week; the rows are read now.** The job refuses a week that
  has not begun, and the pass refuses (`409`, under the lock) a week earlier
  than one the tenant already holds passports for — rebuilt from today's rows
  it would rewrite that week's evidence and raise later changes again under its
  key.
- **The shared emitter resolves ISO codes through `requirementCodeSpellings`,
  and judges withdrawal per KIND (`installedKinds`).** One flag across all kinds
  would let a tenant with only ISO targets withdraw every receipt artefact on a
  capped catalogue read that missed its ASI rows.
- **Audit after commit, under a namespaced lock.** `logEvent` appends in a
  transaction of its own under `hashtext(tenantId)`; the sweep's write
  transaction holds `integration-passport:<tenantId>` and queues its audit rows
  until it commits.

The view (`GET admin/integration-passport/{id}`) is `admin.tenant_lifecycle` and
a SIBLING of `admin/integrations/` — first-match-wins resolves that prefix to
`admin.manage`. The gate is a PLACEMENT beside the OWNER-only surfaces that
change the rung and pairings, not a confidentiality boundary: the same passport
is the week's Evidence, which every evidence reader can open. Do not cite the
gate as the reason a field is safe to put in a passport.

**The owner-orphan pass** (`usecases/agent-owner-orphan-pass.ts`, step 2b,
#3670) stops the ACTIVE agents whose owner has left, at 05:15 UTC. Five rules in
it are easy to undo:

- **An OWNER_DEPARTED kill is identified by `AgentKillSwitch.reasonCode`, never
  by the `reason` text.** A person types the text at the engage route; the code
  is written only by `engageOwnerDepartedKill`, which refuses any context but
  the system principal at actor type JOB, and a CHECK pins the code to
  `engagedByUserId = system:agent-owner-orphan-pass` on an AGENT-scope row.
  Reports and the lift rule read `isOwnerDepartedKill`, which reads the code. Do
  not add a second way to set it.
- **The lift needs a COMPLETED transfer after the kill, and the new owner.**
  `liftKillSwitch` refuses first; the `agent_kill_switch_reason_code_guard`
  trigger refuses the same lift for any writer, and refuses changing the code. A
  PENDING transfer is not a completed one, and the kill-switch key alone is not
  enough.
- **The mode is on the identity ladder**, read through `coerceStoredMode` at the
  boundary (`getAgentOrphanPassPolicy`), with the identity policy's
  `DRY_RUN_MIN_DAYS` / `DRY_RUN_MIN_PASSES`. The pass is not a third
  `IdentityDirection` — that union is closed on purpose — so its refusal
  sentences are its own and its rules are the ladder's.
- **Every refusal writes a row, unlike the leaver.** `MODE_DISABLED`,
  `MODE_ABOVE_CLAMP` and `NO_ACTIVE_AGENTS` are NOT_APPLICABLE rows naming the
  reason, and a throw is an ERROR row. `ORPHAN_PASS_MAX_MODE` sits at AUTOMATIC
  as the brake, so `MODE_ABOVE_CLAMP` is reachable only by narrowing it.
- **The HR signal is exact `emailKey` equality with exactly ONE employee.** Two
  employees on one key is `HR_MATCH_AMBIGUOUS`, never a pick, and a name never
  matches. An ABSENT membership row is a departure, because `removeTenantMember`
  deletes the row rather than writing REMOVED.

**The service-principal disable** (step 2c, #3671). When the orphan pass
contains an agent at AUTOMATIC, it REQUESTS that the agent's Entra service
principal be disabled (`usecases/agent-service-principal-disable.ts`), and the
request goes through the external write ladder and nowhere else. Rules that are
each one careless edit from being undone:

- **The disable lives on the OUTBOUND endpoint `/api/mcp/entra-service-principal`,
  a sibling of the grant endpoint, never in `src/lib/mcp/`.** One file speaks
  Graph's `servicePrincipals/` resource (`providers/entra-id/service-principal.ts`),
  one module imports it (`entra-service-principal-dispatch.ts`), and only the
  route imports that. `tests/guards/service-principal-disable-graph-seam.test.ts`
  holds that import graph, and also holds that `external-write-dispatch.ts` is the
  only module that calls `callTool` with a row's advertised write tool. Do not
  give a job a direct call "to save a hop": the hop is where the rung, the
  pairing and the journal are.
- **It has its own connection, so it has its own rung.** Do not move the two tools
  onto the grant endpoint: the rung is per connection, and a tenant at AUTOMATIC
  for grants would be at AUTOMATIC for disables.
- **Both outbound endpoints admit only a token Inflect issued for that connection
  and that endpoint** (`src/lib/integrations/outbound-endpoint.ts`,
  `authenticateGrantCaller`). The credential sits in the connection's secret, a
  field a form can write, so the stored value alone proves nothing:
  `mintMcpServerToken` (OWNER, "Issue token" on the connection's external-write
  page) also stores a SHA-256 over the endpoint path and the secret in
  `IntegrationConnection.outboundTokenHash`, and a caller is admitted only on
  that digest. That usecase is the column's ONE writer
  (`tests/guards/outbound-token-hash-single-writer.test.ts`), and no form,
  import or save reaches it. A typed value is `token_not_issued`; a token for
  the other endpoint is `wrong_endpoint`. The write tools also ask the rung
  (`outboundWriteRefusal`) and act only at PROPOSE_ONLY or AUTOMATIC.
- **What an owner decided about a server ends when the connection calls another
  one.** The rung, pins, parameter sets and prior-state pairings are keyed by
  the connection and name no address, so a save that changes the address sets
  the rung to DISABLED and removes the rest in its own transaction
  (`resetExternalWriteForNewAddress`), and the dispatch and the reconcile refuse
  a journal row whose `endpointUrl` is not the connection's current one.
- **The request opens rows and sends nothing.** DISABLED reads nothing; DRY_RUN
  `recordIntent`; PROPOSE_ONLY `createAgentProposal` (EXTERNAL_WRITE, prior state
  in the payload, `agentId` null); AUTOMATIC `openAutomaticExternalWrite` under
  the one approved template whose only open field is `servicePrincipalId`, bounded
  to `contained_orphan_agent_entra_service_principals`. No pairing, an unreadable
  prior state, or a read answering about another principal REFUSES. It never
  throws at the pass.
- **"Contained" is an `OWNER_DEPARTED` kill in force, and the link is the harness
  reconciliation.** `DiscoveredAgent.discoveredId = entra:sp:<GUID>` with
  `registeredAgentId` = the agent, exactly one per agent; two is `AMBIGUOUS_LINK`
  and is excluded from the population. The request and the population read both
  through `readContainedAgentServicePrincipalLinks`, so they cannot disagree. A
  completed transfer lifts the kill, and `SEND_PRECONDITIONS` in the dispatch
  refuses the disable at send at EVERY rung — a PROPOSE_ONLY approval made before
  the transfer must not leave after it.
- **At AUTOMATIC a PERSON must have confirmed the link** (owner decision,
  2026-10-18). `AgentServicePrincipalConfirmation`, written ONLY by
  `usecases/agent-service-principal-confirmation.ts` behind
  `POST /api/t/:slug/admin/agents/:agentId/service-principal-link` — a literal
  `requirePermission('admin.agent_registry')`, usecase floor
  `assertAgentGovernanceWrite(ctx, 'agent_registry')`; no API-key scope, `*`
  included, reaches that key. An unconfirmed link refuses `LINK_UNCONFIRMED` at
  request (the pass reports PARTIAL) and again at send for an AUTOMATIC row
  (`SEND_PRECONDITIONS`). DRY_RUN and PROPOSE_ONLY may act on the scanner's link,
  but the proposal's rationale must say THE LINK IS UNCONFIRMED — do not drop that
  sentence, it is the only place the approving human learns it. The confirm
  CONFIRMS the scanner's link and never makes one: it refuses unless the harness
  currently links that principal to that agent and the agent to it alone.
- **A confirmation is one-way and is invalidated, never re-pointed or revived.**
  A trigger (`agent_sp_confirmation_one_way`) refuses any rewrite of the triple,
  the confirmer or the times, and any change to an invalidation; `app_user` has no
  DELETE. The harness ingest, in its own transaction, stamps `PRINCIPAL_RELINKED`
  / `AGENT_RELINKED` when a scan moves the link, and a scan moving it BACK revives
  nothing. Readers also match the triple against the link as it stands
  (`liveConfirmationFor`), so a stale row still cannot vouch for another link.
- **The Graph permission is `Application.ReadWrite.OwnedBy` +
  `Application.Read.All`** (owner decision, 2026-10-18), never
  `Application.ReadWrite.All`. A principal Inflect's app does not own reads fine
  and then fails the PATCH 403 `Authorization_RequestDenied`; that throws, and the
  row settles INDETERMINATE for a human. Do not catch the 403 into a refusal —
  the dispatch cannot tell it from a request that reached the directory.
- **No blast-radius breaker** — decision 17 stands, re-confirmed by the owner for
  this write on 2026-10-18: `AUTOMATIC_WRITES_PER_CONNECTION_PER_WINDOW` (50 per
  connection per hour) bounds a mass departure.
- **ACCEPTED, never APPLIED on a 2xx.** The disable is in `ASYNC_DELIVERY_TOOLS`,
  and only the reconcile's verifier promotes it: the prior state read enabled, the
  current read says `accountEnabled: false`, same principal. An absent
  `accountEnabled` is unreadable, never false. An `isError` answer to any write
  settles INDETERMINATE, not ACCEPTED or FAILED.
- **The endpoint refuses the connection's own principal and Microsoft first-party
  principals**, and reads no JML direction flag: `writesEnabled` is consent to
  disable people's accounts, not an agent's principal.
- **The execution row names the `DiscoveredAgent` id, never the object id.**
  `resultJson` is not encrypted; the object id stays in the encrypted journal.

**Credential hygiene** (`usecases/agent-credential-hygiene.ts`, #3670, 06:00
UTC) writes FINDINGS ONLY — no credential row is touched, and its integration
test compares every key and connection row byte for byte. It reads one secret
per `mcp-server` connection to classify the grant through
`resolveMcpCredentials` and keeps only the kind. A finding closes only on
positive evidence from a complete read; a connection whose secret will not
decrypt is HELD. The rotation age is the tenant's
`TenantSecuritySettings.apiKeyRotationDays` (7..730, a DB CHECK; set through
`PUT admin/security-settings`, `admin.manage`, #3708) and
`DEFAULT_KEY_ROTATION_DAYS` (90) when that is NULL; `resolveRotationAge` decides,
and every row and finding names the days applied and their source
(`TENANT_SETTING` / `DEFAULT_NO_TENANT_SETTING`). A stored 90 is a tenant's
CHOICE and reports as such, so "use the default" is written as NULL, never as 90.
**Its key population is
AGENT credentials** — a key bound to an agent, or one the `/api/mcp` gate admits
(`admitsMcpEndpoint` in `lib/mcp/endpoint-scope.ts`, the gate's own predicate,
which `mcp/auth.ts` calls at both its sites). An integration key is not hygiene's
subject: the schema says binding every key to an agent "would make the register
a lie", so "bound to no agent" on a CI key is a finding nobody can act on. Do not
give the hygiene pass a scope list of its own; a scope added to the gate must
widen the population in the same diff.

**The built-in `AI_ADMIN` role, since 2a (#3699, two deploys).** It runs the
agent register and can own and receive agents, holding the agent keys and no
tenant-wide admin key (see the Epic 1 "Role model" paragraph for its
`PermissionSet`). Rules that are each one careless edit from being undone:

- **The edge admits it to `AI_ADMIN_ADMIN_PATH_PREFIXES` and nowhere else
  under `/admin`** (`src/lib/auth/guard.ts`): `/api/t/:slug/admin/agents`,
  plus three agent-key APIs outside it — `/api/t/:slug/admin/a2a` (A2A host
  consumers, #3861), `/api/t/:slug/admin/agent-builder` (the lightweight
  builder, Inflect Business P11.3c) and `/api/t/:slug/admin/mcp/quarantine` —
  and the three
  agent redirect pages still under `/t/:slug/admin`. Matching is on
  segment boundaries, never a bare `startsWith`, and a non-canonical path (a
  `%`, a backslash, an empty or dot segment) is refused rather than reasoned
  about. `tests/unit/ai-admin-edge-allowlist.test.ts` pins the list by exact
  set equality and runs the real middleware for an AI_ADMIN over every admin
  API route on disk; `tests/unit/ai-admin-handler-authz.test.ts` proves the
  handler refuses it everywhere else too. Widening the list is a
  security-middleware change: name the key the new path's handler takes and
  show the role holds it.
- **Two writers, and no third.** Deploy 1 shipped the value read-only (a
  container whose Prisma client predates it fails every read of a row carrying
  it); deploy 2 added the members-page role change (OWNER-only in both
  directions) and Entra group mappings (`ENTRA_MAPPABLE_ROLES`, and
  `SCIM_GROUP_ASSIGNABLE_ROLES` for the Groups push — SCIM's Users ceiling
  `SCIM_ASSIGNABLE_ROLES` still excludes it). Do NOT append it to
  `ASSIGNABLE_TENANT_ROLES`: that list is shared by invites, the direct add, an
  access review's MODIFY and their redemption/close paths, and none of them may
  write it. `tests/unit/ai-admin-role-writers.test.ts` pins the `WRITERS`, the
  exact consumers of each widened list, and one refusal per other writer.
- **No custom role on an `AI_ADMIN` membership** (`mayCarryCustomRole`). A
  custom role's base REPLACES the built-in role at resolution, so both orders
  are refused (`ConflictError`, reason `BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE`),
  never repaired — on the members page, in `assignCustomRole` and by the group
  sync (`custom_role_held`).
- **A priority tie with ADMIN, EDITOR or AUDITOR decides nothing.** Group-role
  resolution breaks ties by seniority, but `AI_ADMIN` is off that ladder
  (`TIE_DECIDABLE_AGAINST`): it beats READER, which it contains, and against
  the others the resolver yields no role, so the membership keeps its own
  (`ambiguous_tie`). The admin settles it with `priority`.
- **Its coarse tier is READER's, on purpose.** `ROLE_ORDER.AI_ADMIN` is 1, so it
  passes no usecase gated on `canWrite`/`canAdmin` alone. The agent usecases
  take `assertAgentGovernanceWrite` / `assertAgentGovernanceAdmin` instead of
  `assertCanWrite` / `assertCanAdmin`: the coarse tier OR the agent key the
  route requires. Do not "simplify" that back, and do not raise the rung to make
  a refusal go away — a higher rung would admit it to most of the product's
  writes.
- **It is the enum's LAST value.** Three job actor pickers order
  `TenantMembership.role` ascending to find the most senior member; an AI_ADMIN
  must never sort ahead of ADMIN. The migration is a plain `ADD VALUE`.

### Agent code execution

An agent may write a Python program and run it over its own run's tool
results, in a per-run sandbox on Inflect's OpenShell gateway, with no network
(owner decision D-L1-17, 2026-12-19, reversing the runtime half of D-L1-4 and
its refusal of model-written code). **`docs/agent-code-execution-design.md` is
the source of truth for intent**. Steps 1 to 7 and H are built: the Tool Runner and Managed Agents run code where every key below is on;
the gateway VM reaches nothing inside the network (`deny-openshell-gateway-egress-internal`,
`infra/network/`) and has no service account, and its CA key stays on it until a
purchased CA (D-CX-11, a residual the escape tabletop records);
Flue is not offered it (D-CX-10: it runs only Inflect's own workflows, none
needing code). Step 3 is the `run_code` tool
(`code-execution/run-code-tool.ts`): it rides an invocation's
`codeExecution` binding onto the read surface, so every call is
`offerToolSet` → `runGuardedTool` → `runReadTool` → its arm, and its result is
scanned as a read result is. Its brake `CODE_EXECUTION_ACTIVE`
(`code-execution/brake.ts`) is a plain literal the arm reads first, released
(`true`) by Step 6 in a commit of its own: reverting it is the rollback, and
false refuses every call `CODE_EXECUTION_OFF`. Held by
`tests/guards/code-execution-brake.test.ts`;
it is loadable only where the manifest lists it. Inputs are this run's own guarded results, named by `toolUseId` and
checked against the run's ledger (D-CX-6); capacity (2 deployment-wide, 1 per
workspace, `CODE_SANDBOX_CAPACITY`) is a SECURITY DEFINER claim taken before
the gateway start and the create; files come back into the encrypted
`AgentRunCodeArtefact`, never Evidence. Step 2 is the run's sandbox (`code-execution/session.ts`): one
sandbox per run segment, created on first use and reused, its lease (owner
`agent-code-execution`, naming the run, no provider; CHECK
`OpenShellSandboxLease_code_sandbox_shape`) and `SANDBOX_CREATED` written
before the first exec, deleted and awaited at settle or park, and a new
segment deletes an earlier one's before it creates its own; the daily
`data-lifecycle` pass deletes a code sandbox whose run is no longer RUNNING
(`usecases/code-sandbox-reconcile.ts`). Read an earlier segment's lease only
under the run lease's fence, or a worker that lost the run deletes its
successor's sandbox. Step 1 is the substrate: the transport's exec takes a bounded stdin, a gateway-side
timeout and a per-stream output limit; the code policy
(`openshell/code-policy.ts`) carries no network rule, by TYPE (an empty
tuple); `openshell/code-staging.ts` caps what goes in and comes back before
reading it; the image is `deploy/code-runner/`, published by
`code-runner-image.yml`, and its pin (`code-runner-image.ts`) is the digest
of the image that workflow scanned on `main`, read back from the registry. Three rules bind every step:

- **One door.** Code runs only through Inflect's engine-neutral `run_code`
  tool, called through `runGuardedTool` like every tool. Flue's sandbox family
  stays banned by import in `flue/refused-capabilities.ts` as a second door; do
  not lift an entry to give an engine code execution.
- **No network for the program**, ever: not the package registry, not
  Inflect's MCP endpoint. Data reaches it only by Inflect copying in results
  this run's own tools returned, and leaves only by Inflect reading its output
  back, bounded and scanned.
- **The runtime is Inflect's engines.** NemoClaw's runtime and its privacy
  router stay not adopted; the kill switch, caps, decision log and residency
  apply to a code run unchanged.

**Four keys decide who is offered `run_code`, and each refuses by name**
(Step 4). Rules that are each one careless edit from being undone:

- **One reader, one writer.** `codeExecutionDecisionFor`
  (`agent-switches-policy.ts`) reads the deployment's `AGENT_CODE_EXECUTION`
  in three states (unset leaves it to the workspace, `1`/`true` on for every
  workspace, any other value a veto) and only then the workspace's
  `TenantSecuritySettings.codeExecutionEnabled` (default off). Its one writer
  is `usecases/code-execution-switch.ts` (`PUT …/admin/code-execution`, a
  literal `requirePermission('admin.tenant_lifecycle')`): an OWNER in person,
  never an API key, an agent or a job, audited `CODE_EXECUTION_SWITCH_CHANGED`.
  `tests/guards/code-execution-switch-single-writer.test.ts` refuses a second
  read of the variable or the column, a second writer, and a gated surface
  (grant, profile, admission, the Tool Runner's offer, the arm) that stops
  asking. Off refuses new set-up and every call and KEEPS what exists: a grant,
  an approved version.
- **The plan is a term of the same reader** (Step 6, owner decision D-CX-7,
  2026-12-20). The `codeExecution` entitlement (`PLAN_FEATURES` in
  `lib/billing/entitlements.ts`) is true for PRO and ENTERPRISE only;
  self-hosted is ENTERPRISE. It sits below the operator's veto and above
  everything else, the operator's ON included (`resolveCodeExecutionSwitch`,
  basis `PLAN_EXCLUDES`), so every gated surface refuses by it with no call
  site of its own. The owner's switch refuses turning it on where the plan
  excludes it (409 `CODE_EXECUTION_NOT_ENTITLED`) and always allows off. Do not
  read the plan anywhere else for code execution.
- **A kill deletes the sandboxes it reaches, AFTER the kill commits** (Step 6,
  D-CX-5: `KILL_DELETES_SANDBOXES_ACTIVE = true`, its guard
  `kill-deletes-sandboxes-gate.test.ts`). An AGENT kill reaches that agent's
  code sandboxes through each lease's run (`agent-code-sandboxes-only`); a
  TENANT or PLATFORM kill every live sandbox of the tenant. The sweep
  (`sweepOpenSandboxLeases`) takes a CONTEXT, reads in its own short
  transaction, deletes outside any and records `AGENT_KILL_SANDBOX_SWEEP` in
  another; never move it back into the kill's transaction, whose 5-second
  timeout a 30-second deletion wait would expire, rolling the kill back.
- **`run_code` is RUN-BOUND, not an MCP tool.** It is `MCP_RUN_BOUND_TOOL_NAMES`
  in the leaf catalogue: grantable (`isGrantableAgentTool`, read by the grant
  and the policy card), read class (owner decision 2026-12-20: autonomy 1,
  `mcp:read`, READ_TENANT_DATA), and never in `MCP_TOOL_NAMES` or
  `MCP_TOOL_KEY_SCOPE`, which stay equal to the registries `/api/mcp` serves.
  Do not add it to them: `/api/mcp` would then advertise a tool only a run can
  call, and the connect wizard leaves it out of every snippet for that reason.
- **The engine offers it, never the registry.** The Tool Runner adds it to the
  invocation's manifest only when the profile version names it, `RUNS_CODE`
  holds for the engine and the switch is on; the grant and the card still
  decide in `isToolLoadable`. A profile naming it with the switch off records
  `CODE_EXECUTION_OFF`, never `PROFILE_TOOL_NOT_GRANTED`
  (`McpInvocation.codeExecution.withheld`). The arm asks the switch again on
  every call, after the brake.
- **`RUNS_CODE`** (`agent-profile.ts`, a `Record<AgentDriver, boolean>`) is true
  for the Tool Runner and Managed Agents (Step 7), each flipped in a commit of
  its own so reverting it is the rollback. Save, new version, approval and
  admission refuse a version naming `run_code` on an engine without it
  (`PROFILE_CODE_NOT_RUNNABLE`) and while the switch is off
  (`CODE_EXECUTION_OFF`).
- **On Managed Agents the program still runs on Inflect's gateway.** Approval
  provisions the agent declaring `run_code` as one more custom tool, from
  `RUN_CODE_TOOL_DEFINITION` (the definition the Tool Runner offers, so the two
  cannot drift); the call comes back to the funnel like every custom call, and
  the driver binds and closes the run's sandbox as the Tool Runner does, as
  parked when the run is handed on. Never offer Anthropic's own code execution:
  `managedAgentsRequestRefusal` refuses any tool that is not `custom`.
- **An engine whose `RUNS_CODE` is true passes the code half of the driver
  conformance suite** (`tests/helpers/driver-conformance-code.ts`, run by
  `tests/integration/driver-conformance-code.test.ts`, which fails for such an
  engine with no adapter).
- **The evidence** (Step 7): the processing is assessed in
  `docs/agent-code-execution-dpia.md` (reopened when what may be copied in, the
  network, `RUNS_CODE`, where the output goes or where the gateway runs
  changes); the `tool-result-analysis` skill teaches exact figures with their
  denominator and no figure over an empty population; the governance pack's
  inventory names each agent holding the `run_code` grant
  (`inventory.agents_granted_code_execution`, which counts the key, not the use).

**The run page shows a code step, and a file becomes Evidence only through an
`EVIDENCE` proposal** (Step 5; owner decisions D-CX-8 and D-CX-9, 2026-12-20).
Rules that are each one careless edit from being undone:

- **A `run_code` step records only what the guard released.** It is the one
  Tool Runner step that keeps its result (`outputJson.codeResult`, encrypted):
  the arm stashes each call's result and hands it to the ledger
  (`takeReleasedResult`) only after the guarded call RETURNS, so a result the
  guard threw on is never recorded. Do not record it from the arm itself.
- **A code file is served under the run page's gate, and never as markup.**
  `GET …/agent-runs/:id/code-files/:artefactId` (`admin.view` or
  `admin.agent_registry_view`, then `mayReadAgentActivity` in
  `usecases/agent-run-code.ts`, then the run's own readers, `RUN_TEXT_WITHHELD`)
  shows inline only PNG, JPEG, GIF and WebP
  whose magic bytes match their name (`code-file-kind.ts`); everything else,
  SVG included, is an `octet-stream` attachment, and every answer carries
  `nosniff` and a `sandbox` CSP. Do not add SVG or HTML to the inline list:
  the program, and so the model, wrote the bytes.
- **`EVIDENCE` is a proposal kind of its own, in two deploys.** There was no
  evidence proposal to reuse. `EVIDENCE_PROPOSALS_IMPLEMENTED`
  (`proposal-kind-rollout.ts`) is the brake, released in deploy 2; set back
  to false, it refuses proposing and approving
  (`EVIDENCE_PROPOSALS_NOT_AVAILABLE`), withholds the diff and hides the
  button. A person who may read the run asks
  (`proposeRunCodeEvidence`, never a key, an agent or a job, `composedByUserId`
  = the asker, so the compose rule decides whether they may also approve);
  the payload names the file by run, artefact, name, size and SHA-256.
  Approval (`usecases/evidence-proposal.ts`) needs `evidence.upload` and the
  run read, refuses edits, and re-reads the artefact BEFORE the claim,
  refusing one gone or changed (`EVIDENCE_FILE_CHANGED`), so a refusal leaves
  the proposal pending; then `uploadEvidenceFile` writes it as the approver.
  Nothing else turns a code file into Evidence.

### Microsoft Agent 365

Identities, telemetry, inventory and Work IQ for registered agents.
**`docs/microsoft-agent-365-integration-design.md` is the source of truth for
intent**, and the epic is #6344.

**A member's Work IQ sign-in is held for ONE run and is their own** (Step 5a,
`usecases/agent-365-work-iq.ts`, the only writer of `Agent365WorkIqToken`;
owner decisions 2026-12-13). Three rules there are easy to undo:

- **No refresh token, by construction.** The authorize URL never asks for
  `offline_access`, and the exchange never reads `refresh_token`. The row is
  staged until the member's next run claims it, and the SECURITY DEFINER
  trigger `agent365_work_iq_token_erase()` deletes it whenever that run
  settles, whatever writes the status. Do not move the erase into a settle
  helper: an Abort, the reaper and a raw update would skip it.
- **The Microsoft account must be the member's own.** The token's `oid` must
  equal `resolveOwnerSponsor`'s answer for the member: their account in the
  blueprint tenant's Entra directory sync, by exact email, exactly one account.
  Otherwise nothing is stored. Do not accept "any account in the tenant".
- **Signing in is a person's act.** An API key, an agent and a job are refused
  (`WORK_IQ_NOT_A_PERSON`). The callback files the token under the session
  user only when that user equals the user in the sealed flow.

**A run's Work IQ token is the member's, exchanged through the agent identity**
(Step 5b1, `workIqTokenForRun`, the exchange in
`providers/microsoft-agent-365/work-iq-obo.ts`). Two rules there are easy to
undo:

- **The issued token is checked before anything sends it.** Delegated (`scp`
  and `oid`), for Work IQ (`aud` the resource URI or its application id), for
  the run's member (`oid` equal to the oid 5a stored), issued to the agent
  identity (`appid`/`azp`) and in the blueprint's tenant (`tid`). Do not drop
  a check because Entra "would not issue" such a token: it is the token we did
  not ask for that must never be the one sent.
- **The connection must still be the identity's.** The identity is used only
  while ACTIVE, and the connection it was made through must still name the
  same Entra tenant and blueprint (`CONNECTION_NOT_THE_IDENTITYS`); a
  re-pointed connection would otherwise exchange a member's token through
  another directory's blueprint.

**Work IQ's tools are pinned from a list the reviewer read as themselves**
(Step 5b2, `usecases/agent-365-work-iq-tool-review.ts`, the only writer of
`Agent365WorkIqToolCatalogue`; owner decisions 2026-12-13). Two rules there
are easy to undo:

- **A Work IQ server is never called with a stored credential.** It is an
  `mcp-server` connection recognised by its URL host
  (`isWorkIqServerUrl`), and `authorizationFor` refuses it, so every path
  that would send a connection's secret (the Test button, the catalogue, a
  run) fails rather than reach Work IQ as the workspace.
- **The list is kept, the token never.** The reviewer's callback reads
  `tools/list` once and keeps only the definitions, encrypted, for at most 15
  minutes (a CHECK). Do not keep the token "to refresh the list": a new list
  is a new sign-in.

**A run reads Work IQ as the member who started it** (Step 5b3, owner
decisions 2026-12-13). Three rules there are easy to undo:

- **Only a person-started run claims the sign-in.** `runMayClaimWorkIq`
  admits an Ask, a Test run or a run started by hand, as the agent, and
  refuses an automation rule (even one the member owns), an API key, an A2A
  delivery and a job. Do not widen it to "runs attributed to the member": a
  rule fires while the member is not there.
- **A Work IQ tool is a read only on Inflect's list.** `workIqToolIsRead`:
  one of Microsoft's eight reads, and the server may narrow it with
  `readOnlyHint: false` but never widen it. An offered read carries
  `classifiedRead` and takes the read path (`sendWrites`) whatever its
  annotation omits. A tool on neither that list nor the four writes
  (`WORK_IQ_WRITE_TOOLS`), a new one Microsoft adds included, is withheld.
- **The token comes from the run, never from a connection.** The resolver
  exchanges the run's claimed sign-in through `workIqTokenForRun`, once per
  segment, in memory; a build with no run id offers no Work IQ tool.

**A Work IQ write is sent by its run or its approver, never by the dispatch
pass** (Step 5b4a, owner decisions 2026-12-13). Three rules there are easy to
undo:

- **AUTOMATIC still needs an approved parameter set.** The row is opened by
  `openAutomaticExternalWrite` like every unattended write; only then does
  `dispatchWrite` send it inside the run (`sendWorkIqWrite`, the pass's
  conditional claim and its INDETERMINATE rule). Do not skip the set because
  the member's token is "enough".
- **The pass leaves a Work IQ row alone.** It is asked first, before any
  check: a fresh unclaimed row is its run's, and one never claimed after
  `WORK_IQ_UNSENT_ROW_GRACE_MS` was never sent and settles FAILED. The pass
  holds no delegated token; do not give it one.
- **Only a create or an action skips the prior-state read.**
  `workIqNothingToReadPriorState` names `create_entity` and `do_action`;
  `update_entity` and `delete_entity` keep the rule, with `fetch` as their
  read.

**Approving a Work IQ write sends it on the approver's own sign-in** (Step
5b4b, `usecases/agent-365-work-iq-write-approval.ts`). Two rules there are
easy to undo:

- **The token reaches only the approval, and only from the callback.**
  `ApproveOptions.workIqAuthorization` is set by `completeWorkIqWriteApproval`
  after the token was held to the approver's own account; the approve route
  never reads it from a request. `openApprovedExternalWrite` refuses a Work IQ
  write without it (`WORK_IQ_WRITE_NEEDS_SIGN_IN`), so no other approval path
  can open a row the pass would never send.
- **It goes through `approveAgentProposal`, never around it.** Four-eyes, the
  window, the tiering and the rung all apply; the drift check for an update or
  a delete is made with the approver's token before the row exists, so a
  refusal hands the claim back and the proposal stays pending.

**A Teams or Outlook message starts a run only as the member who sent it**
(Step 6b, `usecases/agent-365-messages.ts`, the only writer of
`Agent365Message`; endpoint `POST /api/agent365/:tenantSlug/messages`; owner
decisions 2026-12-13). Four rules there are easy to undo:

- **Microsoft's token is checked for the ADDRESSED identity.**
  `verifyBotFrameworkToken` holds every rule Microsoft documents (issuer,
  RS256 from the fixed key set, endorsements, five minutes of skew, the
  `serviceUrl` claim) and accepts as audience only the two ids of the identity
  `recipient.agenticAppId` names, read from Inflect's own record. Do not accept
  "any of our blueprints": a token for one agent must not address another.
- **Members only, matched both ways.** The sender's `aadObjectId` must map to
  one synced account, one user and an ACTIVE membership in a role that runs
  agents, and 5a's own rule (`resolveOwnerSponsor`) for that user must give the
  same object id back. Anyone else gets one fixed reply (6c) and nothing runs.
- **A message run has its own key, `agent-profile:<id>@v<n>:message`**, which
  only this usecase starts (with the MESSAGE trigger), and whose definition
  declares the message as its one input (`PROFILE_MESSAGE_INPUT_KEY`). The
  worker rebuilds that definition from the key. Do not start a message run on
  a plain key: it would run without the person's words.
  The message is the definition's one `longTextInput`, so it may run to
  4,000 characters (`MAX_LONG_TEXT_INPUT_CHARS`, owner decision 2026-12-13)
  where every other declared input stays at 512 (the ad-hoc question's
  `question` is the one other long text, owner decision 2026-12-18, under its
  own 2,000-character admission cap); a longer message is refused
  `REFUSED_TOO_LONG`, never cut, and it is cleaned, neutralised and fenced as
  every input is.
- **One delivery, one decision.** The usecase claims the activity (`RECEIVED`,
  unique on identity, conversation and activity id) before it decides, so a
  redelivery starts nothing; a decided row is frozen by trigger. The message's
  text is never stored on the row or logged.

**A message's reply is queued by the database and sent switched off** (Step 6c,
`usecases/agent-365-message-replies.ts`, the only writer of
`Agent365MessageReply`; owner decisions 2026-12-13). Three rules there are easy
to undo:

- **`AGENT365_REPLIES_ACTIVE` is a plain `false`** in
  `providers/microsoft-agent-365/reply-activation.ts`, until a live message to
  a Frontier tenant proves the exchange and the reply. While it is false the
  `agent-365-message-reply` job settles every reply `HELD`
  (`REPLIES_NOT_ACTIVE`) before it reads a secret or opens a socket. Turning it
  on is a reviewed one-line diff, never an environment variable.
- **Only the triggers queue a reply.** A refused message gets one at its
  decision, a message's run one when it settles (and at the decision, if the
  run settled first). `app_user` holds no INSERT or DELETE, revoked by name,
  because the default privileges grant every new table in full. Do not queue
  one from the usecase: a status writer that forgot would leave a person in
  Teams unanswered.
- **A reply goes only to an allowed host, with the answer scanned.** The stored
  service URL came from the signed `serviceUrl` claim, and its host must also
  be on `REPLY_SERVICE_HOSTS` (`smba.trafficmanager.net`); off the list is
  `REFUSED` and only the host's name is logged. The run's answer passes
  `guardEgress` first and a flagged one is replaced by a sentence. The text is
  composed at send time from stored rows and is never stored or logged.

### Claude agent engines

An agent builder that lets a customer set up their own agent with no CLI, and
the engines that run what it builds: the Tool Runner first, the Agent SDK if a
profile ever needs it, and Managed Agents for profiles that need a container.
**The three design documents are the source of truth for intent**:
`docs/claude-agent-sdk-design.md` (the builder, Phases 0, 1, 3 and 4, and the
global rules every step obeys), `docs/claude-tool-runner-design.md` (Phase 2)
and `docs/claude-managed-agents-design.md` (Phases 5 and 6). The work is the
step issues under #4135, one pull request each.

Three of the global rules, because they are the ones a careless edit undoes:

- **The engine decides what to try; the funnel decides what is permitted.**
  Every tool call any engine makes goes through `runGuardedTool` →
  `runReadTool` / `runProposeTool`. An engine module holds no permission check,
  no usecase call and no Prisma call.
- **Authority only narrows.** A profile's tools are a subset of the agent's
  grants, instructions teach and never grant, and nothing a tenant writes can
  widen a grant, a ceiling or a scope.
- **Nothing new is stored at Anthropic without the sub-processor step.** The
  hosted engines send Messages API calls only (`thread: false`,
  `persistSession: false`); Managed Agents stores data by design and is gated in
  its own phases.

**The tool core is engine-neutral** (`src/lib/agentic/engine-tools/`, Step 0a).
The scope / autonomy / read-only narrowing (`offerToolSet`), the review latch and
the guarded call live there, and `eslint.config.mjs` refuses any import of
`@flue/*`, `valibot` or `@earendil-works/*` under it. An engine supplies only its
tool shape (a `ToolBuilder`) and its guard source prefix; `runGuardedTool` takes
the prefix with no default, so a new engine names its own audit rows. Flue's
prefix is `'flue'`, which keeps every guard source byte-identical to what it was
before the move. The guarded call scans a READ result for injection and every
result for secrets, but a PROPOSE result only for secrets (#5548): that text is
Inflect's own (`PROPOSE_RESULT_FIELDS`, pinned by test), and its `"quarantined"`
key matched the injection rules, so every engine propose call was held for review.
Never add a field to it that can carry tenant- or model-authored text.

**Every model call is preceded by the kill switch and the caps** (#4196). A kill
engaged mid-run used to refuse only the tool calls: the model was called again
and the run settled COMPLETED. On Flue the interceptor in `flue/telemetry.ts`
awaits the run binding's `beforeModelCall` once per model operation, keyed on
the operation object, because the runtime intercepts every streamed chunk of
one call with the same object. Do not move the check to the tool boundary or
the agent render: the tool boundary is too late, and the render cannot await.
Flue also reads the switch once after the dispatch returns, so a kill engaged
during its last model call settles the run ABORTED, never COMPLETED (Inspect
run 50298403787).
On the Tool Runner the check runs after every model call and after every tool
call (`execute.ts`, `tools.ts`), so a kill engaged DURING a model call lets that
call finish and settles the run ABORTED at the check that follows it, with
nothing sent after it. Observed in production on 2026-11-11: the stop landed
during a run's last model call, every step reads Done, and the run is Aborted.
That shape is the check working, not a missed kill.

**An operator's Abort stops every engine, and stays the run's status** (#5366).
Every engine reads the run row where it reads the kill switch (`isRunAborted`
in `run-settlement.ts`: after each model and tool call on the Tool Runner,
before each model call on Flue, between steps on the static driver) and stops
without settling. `updateRun` never lands a write carrying `status` on an
ABORTED row, so a late COMPLETED or FAILED is a no-op and the settle helpers
write no audit row for it. `executeFrom` reports the operator's ABORTED
whatever the engine returned and REJECTS the decision rows written after the
abort, telling it from an engine's own ABORTED (a kill, a guard block) by
`OPERATOR_ABORT_MESSAGE`, which only `abortWorkflowRun` writes. EMPTY_CATALOGUE
is terminal: the abort refuses it (`isLiveRunStatus`), and its decision rows
and metric settle as a FAILED run's.

**A queued run executes in at most one place at a time** (#5854 finding 2,
`src/lib/agentic/run-lease.ts`). `executeQueuedWorkflowRun` CLAIMS the run
before it executes any of it: a conditional UPDATE, on the database's clock,
that sets `WorkflowRun.leaseHolder` to a fresh attempt token only where the run
is RUNNING and nobody holds it or the lease has lapsed. A worker that cannot
claim does nothing (`skipped: LEASE_HELD`), after watching the lease for at
most one TTL so a dead holder's run is taken over rather than left to the
reaper. The holder renews while it runs and releases in `finally`. The token
rides on the context (`RequestContext.runLeaseToken`) and is a FENCE: `updateRun`
and `recordStep` write only while the row names it, and `isRunAborted` reads a
run held by somebody else as stopped, so a worker that lost the run stops at the
check where it stops for an Abort and writes nothing more (`skipped:
LEASE_LOST`); `executeFrom` takes none of its settlement steps for it. Expiry
alone fences nobody. The SIGTERM drain pauses only rows its own tokens hold and
releases them; the reaper reaps a run only with no live lease and clears the one
it reaps; an operator's Abort wins over a held lease. Inline runs (a static
start or resume in the request) take no lease, and with no token every fence is
a no-op. Do not add a write path for a run's row or ledger that bypasses
`updateRun` / `recordStep`: it would not be fenced. Each `agent-run-execute`
enqueue names its segment (`agentRunExecuteJobId`: the run's `startedAt`, or the
`updatedAt` its #5119 resume claim left), so BullMQ drops a duplicate enqueue;
never key it on `stepCount` or a clock read at the enqueue. The payload names the
same instant as `segment`. What a retry does with a reasoning segment is the next
four paragraphs (#5854 item 3, owner decision 2026-11-24).

**A retried Tool Runner segment CONTINUES ITS CONVERSATION; it never starts again
from the opening message** (`drivers/checkpoint-store.ts`, `WorkflowRunCheckpoint`,
one row per run). At every reply that asks for tools the engine writes the
request through that reply (byte-faithful and sealed, as the deferral transcript
is, and encrypted, Epic B) in the transaction that records its MODEL_CALL step,
so the reply is in the checkpoint exactly when it is in the ledger; each call's
result is kept as it settles, and the turn's exact SDK message replaces them when
the turn ends; after a compaction the COMPACTED list is written. A retry, a
stalled-job redelivery or a lease takeover opens it through the deferral resume's
path: the seals, the envelope, the stored `system`, `tools` and `model`
(`lockedParams`' `resume`), each stored tool taking its runnable from the new
offer (`resumedToolsFor`, refusing a withdrawn one with
`TOOL_WITHDRAWN_BEFORE_CONTINUATION`). A seal or envelope that fails halts the run
by name (`tool_runner_checkpoint_unsealed` / `_unreadable`); it never falls back
to the opening message. The wall clock continues from the STRICTER of the
worker's base and the checkpoint's elapsed time, so neither a retry nor a resume
of a paused run buys time back. A DECIDED deferral outranks a checkpoint (the park
clears it). Do not write a second resume path for this: it is the deferral's.

**A call is never made twice, and never guessed about.** Every call of the
parent's loop goes through ONE queue, and that queue (only for an execution
holding a run lease) names the call in flight on the checkpoint BEFORE it runs and
keeps its result once it settles (`SerialQueue`'s `CallCheckpointHooks`, keyed by
the `tool_use` id). A call whose start cannot be recorded is not made. On
continuation a kept result is sent as kept; the call named in flight is answered
`TOOL_CALL_OUTCOME_UNKNOWN` and any other open call `TOOL_CALL_NOT_RUN`, each an
error result the model reads and a FAILED step charged one STEPS; neither is run
again. A sub-agent is one call of its parent's: its own conversation is not
checkpointed, and a delegation in flight is answered unknown.

**The checkpoint is working state, cleared when nobody will continue from it.**
Kept while the run is RUNNING (an attempt that threw, which BullMQ retries) or
PAUSED (the SIGTERM drain; a person's resume continues it); CLEARED when the run
parks on a deferral (in the park's transaction) or is held for a person at
AWAITING_APPROVAL; SETTLED (cleared, `settledAt` stamped, frozen by trigger) when
it ends, by `executeFrom`, the worker's refusals, an operator's Abort (in its
transaction) and the reaper. The hashes are kept. Only an execution holding a run
lease keeps or reads one (`keepsCheckpoint`), so an inline run and every unit
test of an engine touch nothing; every write is fenced on the lease. The store is
the table's ONLY writer (`tests/guards/workflow-run-checkpoint-single-write-seam.test.ts`).

**Flue cannot continue a conversation Inflect keeps, so a retried segment that
already made a call PAUSES for a person.** Flue resumes a conversation only from
its own durable store, which Inflect does not configure (`db` is absent on
purpose in `runtime-start.ts`). `segmentRecoveryOf(driver)` (`agent-driver.ts`,
a `Record<AgentDriver, …>`, so a new engine must be classified) says which:
`LEDGER` (static), `CHECKPOINT` (Tool Runner), `SESSION` (Managed Agents, which
RECONNECTS to its session at Anthropic: owner decision 2026-11-25, see the
Managed Agents paragraphs below), `PAUSE_ON_RETRY` (Flue). For the last, the first attempt of a
queued segment ANCHORS it on the checkpoint row (the payload's `segment`, compared
for equality only, and where its ledger began); a later attempt of the same
segment that finds a TOOL_CALL or MODEL_CALL step in its own part of the ledger
writes a PENDING `HUMAN_CHECKPOINT` labelled `retry-paused` and moves the run to
PAUSED in one transaction (`pauseRetriedSegment`, audited
`WORKFLOW_RUN_RETRY_PAUSED`) before any engine runs. A person's resume is a new
segment and starts the engine again: that is the person's decision. A retry that
made no call restarts, and a job naming no segment (an older build's) is never
paused. A `SESSION` engine is anchored the same way and never paused.

**"Is this a reasoning engine" is `isReasoningEngine(driver)`**
(`src/lib/agentic/agent-driver.ts`), never a comparison with `'flue'`. It is
backed by a `Record<AgentDriver, boolean>`, so a driver added to `AGENT_DRIVERS`
without a classification fails `tsc`. The registration gate, the skill pin and
the worker hand-off in `startWorkflowRun` and `resumeWorkflowRun` ask it, so the
next engine is vouched, pinned and kept off the web tier without anybody
remembering those lines. A comparison that genuinely means Flue (the
Flue-specific gate in `agent-driver-policy.ts`) stays a comparison. Which engine
a run RECORDS — `WorkflowRun.driver` and the run metrics' `driver` label — is
`recordedModeOf(driver)`, a `Record<AgentDriver, AgentDriverMode>`, never a
`'flue' ? 'FLUE' : 'STATIC'` ternary: with a third engine that ternary records
every run it walks as STATIC (#4270).

**Every hosted engine asks the external-AI transfer gate before its first model
call** (#5364). `externalResidencyRefusal` (`src/lib/agentic/external-residency-gate.ts`)
judges the OFFERED set against the tenant's business-data acknowledgement
(#3872). A refusal fails the whole run with
`<engine>_external_ai_business_data_unacknowledged`. The Tool Runner did not ask
until #5364, so it sent an ERP's rows to Anthropic unacknowledged. The
in-product assistant asks it too (owner decision 2026-11-16): an API key bound
to an agent is offered that agent's external tools at `/assistant/*`, so the
turn is judged between the offer and the loop, and a refusal is a 403 (`/ask`)
or a `refusal` event (stream) with reason
`EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED`. Two rules that are easy to undo:

  - **Inside is NAMED; every other route is outside.** The gate lets only
    `FLUE_PROVIDER_IDS.local` through without an acknowledgement. It used to
    let through anything that was not Flue's `inflect-external`, so the Tool
    Runner's route passed whatever id it was given. The Tool Runner's own id is
    `TOOL_RUNNER_PROVIDER_ID` (`tool-runner/client.ts`), returned by
    `clientForRun`.
  - **The driver reads the acknowledgement with the residency, in one read, and
    hands it down** (`posturesFor` in both drivers). The engine never re-reads
    it. The conformance suite holds every engine to it
    (`business-data-transfer-*` in `tests/helpers/driver-conformance.ts`), so a
    new engine fails its suite until it asks.

**A reasoning run's specification is the definition's WHOLE step list**
(#5372). `runMessage` takes no `fromSeq`: on a reasoning engine that number is
a LEDGER position (committed model and tool calls), not a declared step, so
slicing by it gave a resumed run a partial or empty specification. Do not add a
resume offset back: nothing records which declared steps a reasoning run has
covered.

**The scanner finds Agent SDK agents customers run, and code only ever counts
against them** (Step 3b, #4156). The `code` source recognises `query` /
`ClaudeSDKClient` from the SDK, and its options become ladder verdicts through
`agentSdkOptionVerdicts` (`src/lib/agentic/harness-findings.ts`). Three rules
that are each one careless edit from being undone:

  - **The mapping is the owner's.** `AGENT_SDK_OPTION_CRITERIA` records the
    decisions of 2026-10-29 on #4156. A new option, or a new criterion for an
    old one, is put to the owner first: the step's rule is to ask, not invent.
  - **NOT MET only.** Code can show a control is missing, never that one works:
    a hook's body, a sandbox and a gateway are out of its sight. So nothing the
    `code` source reports is `met: true`, and a present hook evidences nothing.
  - **An option the reader could not resolve concludes nothing.** Options
    passed in, spread or computed are `null` facts, never the SDK's defaults,
    and make the source `UNPARSEABLE`. Reading an unseen option as its default
    would raise a finding the code does not support, or hide one it does.

**An agent persona is a starting point for a profile, adopted in one place**
(`docs/agent-personas.md`; `src/lib/agentic/personas/`, eight personas). Rules
that are each one careless edit from being undone:

  - **`adoptPersona` (`usecases/agent-persona-adoption.ts`) is the only caller
    that passes `createAgentProfile` a source**, so the person check, the
    version-as-shown check and the brake cannot be gone around. It grants
    nothing: an ungranted tool is refused by name, never dropped. It fills
    `AiSystem.purpose` only where it is empty and the version is the persona
    unedited, in the profile's transaction.
  - **The source mark is the catalogue's, frozen, and never decides anything.**
    "Edited" is derived from it. Changing a persona's text or settings raises its
    `version` (a unit test pins each `key@version` to its hash).
  - **`AGENT_PERSONAS_ACTIVE` (`personas/brake.ts`) is a plain literal** both
    functions ask first; `true` since the red team passed, and reverting that
    one change is the rollback.
  - **Each persona has an evaluation set** (`evals/personas/sets/`), tied to its
    version and text, in the skills' format; a record comes only from
    `npm run skills:evaluate -- --personas`. What a persona may CALL never rests
    on a model: `tests/integration/agent-persona-red-team.test.ts` runs all eight
    against one that obeys planted orders.

**An agent profile is what the agent should DO, never what it may reach**
(Step 1a, #4143; `usecases/agent-profiles.ts` is the only writer,
`usecases/agent-profile-runs.ts` the resolver). Rules that are each one careless
edit from being undone:

  - **A version runs only once a person other than its author approves it**
    (owner decision 3): `admin.agent_registry`, refused for the author
    (`SELF_DECISION`) and for an API key, and backed by the CHECK
    `AgentProfileVersion_not_self_decided`. A version's text and settings are
    frozen for every role by trigger; the one admitted change is the rotation
    sweeps' re-wrap of `instructions`, so the resolver RECOMPUTES the hash of
    the decrypted text on every resolution and refuses a mismatch
    (`PROFILE_HASH_MISMATCH`). That recompute is the freeze for the encrypted
    column; do not drop it as redundant.
  - **Tools only narrow.** Save and approval refuse a tool the agent is not
    granted, BY NAME (`TOOL_NOT_GRANTED`), never dropping it; at run time an
    engine passes `def.profile.toolNames` to `offerToolSet` as `profileTools`,
    which offers the intersection with the current grants and records each lost
    tool as `PROFILE_TOOL_NOT_GRANTED`. An empty list offers nothing.
  - **A version's skills must mount, and must fit the per-run catalogue
    budget** (#4523: #4589, #4599 and the gate, owner decision 2026-10-30).
    `assertSkillsKnownAndWithinBudget` runs at create, at a new version and at
    approve. A shipped skill counts only if `repositorySkillCatalogue()` holds
    it. That map asks what a run's mount asks, from the run's own cache: the
    text scan did not refuse the skill, and the mount gate's verdict
    (`verdictFor`, a passing evaluation record for this exact text) is a pass.
    A tenant skill counts only if its APPROVED version, read with the mount's
    own columns (`readApprovedTenantSkillsByNameIn`), passes what admission asks
    of it: `mountableTenantSkillLines`, which is `tenantVersionMount`, the
    per-version half of `resolveRunSkills` (no shipped skill of its name, then
    `checkTenantSkillMountable`). The picker reads the same through
    `readMountableTenantSkillLines`: at most 200 versions a load, in pages of 20,
    so one page of records (each up to 4 MiB) is held at a time. Any other name
    is `SKILL_UNKNOWN`, by name and first. Then the named lines are priced with
    the run's `catalogBytes`: over `MAX_CATALOG_BYTES` is
    `SKILL_CATALOGUE_OVER_BUDGET`, a 409 carrying `bytes`, `budget` and the
    `skills` priced. Approval asks again because a deploy can refuse or
    lengthen a shipped skill and a tenant skill's approval does not consider
    the profiles naming it; admission asks a third time. Do not price or gate
    from `repositorySkillNames()`: it keeps refused names on purpose, because
    a tenant skill may take none of them.
  - **`agent-profile:<id>@v<n>` resolves only inside the caller's tenant**
    (`resolveRunDefinition` in `usecases/agent-profile-runs.ts`), and only to
    the APPROVED version in force (a Test run's key may also name the
    SUBMITTED version, below); a malformed key is refused
    (`PROFILE_KEY_INVALID`), never read as a registered workflow key.
  - **Only the Tool Runner runs a profile** (Step 2c, #4150). `runsProfiles(driver)`
    reads a private `Record<AgentDriver, boolean>` (`RUNS_PROFILES` in
    `src/lib/agentic/agent-profile.ts`), true for `tool-runner` alone; a profile's
    definition asks for that engine, and admission refuses it before the run row
    exists: `PROFILE_NEEDS_REASONING_ENGINE` where the tenant's engine is static
    (or Flue, which a profile does not ask for), `PROFILE_ENGINE_CANNOT_RUN_PROFILES`
    on a reasoning engine whose entry is false. Flue stays false by decision
    (2026-10-26): it would run a profile while ignoring the instructions. The
    Anthropic row of `docs/sub-processors.md` names "tenant-authored agent
    instructions"; an engine that sets its entry true records its data category
    in the same diff.
  - **A Test run is its own key, `agent-profile:<id>@v<n>:test-run`**, admitted
    only when the caller passes `profileTrigger: 'TEST_RUN'`, which only
    `startAgentProfileTestRun` does: the generic start route refuses that key
    (`PROFILE_TEST_RUN_KEY`). It may name the SUBMITTED version, must be allowed
    by the version's own `allowedTriggers`, runs as the agent from a PERSON's
    context (`TESTER_NOT_A_PERSON` otherwise), and its definition is read-only
    whatever the output kind. The key is what tells the worker it is a Test run,
    so do not drop the suffix from the stored `workflowKey`.
  - **A profile key names its trigger, and the version decides** (#5367).
    `resolveRunDefinition` refuses a profile key whose start names no trigger
    (`PROFILE_TRIGGER_REQUIRED`, before the version is read) and one whose
    trigger the version's `allowedTriggers` does not hold
    (`PROFILE_TRIGGER_NOT_ALLOWED`). Each start path passes its own:
    `startInteractiveRun` `ASK`, the `agent-invoke` dispatcher `AUTOMATION`,
    `startAgentProfileTestRun` `TEST_RUN`. The generic `POST /agent-runs`, a
    person or a key, is none of them and passes none, so it starts no profile.
    The check used to run only when a trigger was named, and only the Test run
    named one, so a version allowing only `TEST_RUN` ran from an automation
    rule and from the generic route. A new start path names its trigger; do not
    default one.
  - **A question to a chosen agent is its own key,
    `agent-profile:<id>@v<n>:question`** (`usecases/askable-agents.ts`), admitted
    with the ASK trigger alone and read-only whatever the output kind. The
    assistant's window offers only ACTIVE agents whose version in force allows ASK,
    and the designated Ask agent: a second person approved that they may be asked,
    which is why ADR 0004 now lets the asker choose. An agent's answer never goes to
    the assistant as history (it has no seal).
  - **An automation rule follows the version in force** (langflow 5.3, owner
    decision 2026-12-11). An `INVOKE_AGENT` rule stores the version-free
    `agent-profile:<profileId>` (`src/lib/agentic/profile-rule-target.ts`);
    `agent-invoke-dispatch` turns it, or a versioned key saved before, into the
    run key of the version approved NOW (`profileRunKeyInForce`) before
    `startWorkflowRun`, which admits it with every usual check. The run keeps
    the exact version. The follow key is never a run key: the resolver refuses
    it `PROFILE_KEY_INVALID`, so only the dispatcher may translate it.
  - **A run replays on the version it pinned** (langflow 5.4, owner decisions
    2026-12-11). The agent view's `?run=` draws `run.profileVersionId`, never
    the version in force; the mapping is the pure `agent-run-replay.ts`, and a
    deviation is a call lighting an ANCESTOR of a step already reached, never
    a skip, a repeat or a parallel branch. Its inline Resume and Abort post to
    the run page's own routes: do not add a second approval path on the canvas.
  - **The worker executes what admission PINNED.** `executeQueuedWorkflowRun`
    and resume rebuild a profile run's definition from the run's own
    `profileVersionId` while its instructions hash to `profileInstructionsHash`
    (`resolvePinnedRunDefinition`), never by approval status and never from the
    registry, which knows no profile key.
  - **A run pins `profileVersionId` and `profileInstructionsHash`**, written in
    the CREATE and never after (trigger), both or neither (CHECK).
  - **`AGENT_PROFILES` is the deployment's switch**, read like
    `AGENT_DRIVER_FLUE`. Off, every profile route answers 404 before its
    permission check (`whenAgentProfilesEnabled`) and a profile key is refused
    at admission (`PROFILES_DISABLED`). Off, the agent page also renders no
    Behaviour tab. `AGENT_PROFILES_TENANTS` (comma-separated slugs, Step 1H)
    opens the same surface to the tenants it names and to no other; the route
    gate reads the URL's slug, the usecases `ctx.tenantSlug`, and a context
    with no slug is never named. Every check goes through
    `agentProfilesDecisionFor` (or its boolean, `agentProfilesOnFor`) in
    `src/lib/agentic/agent-switches-policy.ts`, which also reads the
    organization's choice when the deployment switch is unset; do not decide
    from either variable anywhere else.
  - **Instructions never grant.** A version's text is scanned at save and at
    approval, and a tool it names that the version does not declare is refused
    (`skill.undeclared_tool`). What a run may call is the version's tools
    intersected with the agent's grants at run time, whatever the text says.
  - **A rejection carries its reason** (Step 1b, #4144). `rejectionReason` is
    the version's second encrypted column. The trigger writes it only in the
    move from SUBMITTED to REJECTED, refuses that move without it
    (`AGENT_PROFILE_REJECTION_NEEDS_REASON`), and freezes it after. The rotation
    sweeps' re-wrap is the one exception, as for `instructions`. The reason is a
    sentence about the instructions, so it never goes in an audit row.
  - **The Behaviour tab offers what the server would accept, from the server's
    read.** The pickers list the view's `options` (the agent's current grants
    and mountable skills). Approve and Reject follow each version's
    `canDecide`. Compute neither in the client. The skills picker is a budget as
    well as a list (#4590): each option carries the server's `catalogueBytes`
    for its one line, the view's `limits.skillCatalogueBudgetBytes` is the
    per-run budget, and the editor shows their running total and will not save
    over it. "Mountable" means `repositorySkillCatalogue()`, never
    `repositorySkillNames()`: a shipped skill the text scan refused or the
    mount gate refuses keeps its name reserved and is neither offered nor
    saved; and an approved tenant skill the tenant mount gate now refuses is
    neither offered nor saved either. A `SKILL_CATALOGUE_OVER_BUDGET` refusal, at save beside the skills
    field or in the approval notice, is worded by the tab from its `bytes` and
    `budget`, never shown as the server's English sentence. Instructions and
    reasons render as React text, never through markdown or `innerHTML`.

**Every Anthropic client an agent run uses comes from `clientForRun`**
(`src/lib/agentic/tool-runner/client.ts`, Step 2a, #4148). Rules that are each
one careless edit from being undone:

  - **One file loads the SDK.** `local/anthropic-client-single-seam` refuses an
    import, re-export, `import()` or `require()` of any `@anthropic-ai/*` package
    elsewhere under `src/`; `import type` is allowed. It is a rule rather than a
    `no-restricted-syntax` selector because config blocks replace that list for
    their own files. `eslint-rules/__tests__/anthropic-client-single-seam.config.test.ts` plants a
    construction and lints it with the real config.
  - **Residency first, then the key, then the ambient headers.** LOCAL_ONLY is
    refused before anything external is read, and no refusal constructs a
    client. A client is built per call and never cached.
  - **What the SDK would read from the environment is pinned in code**: the
    host, `logLevel: 'warn'` with our own logger, the SDK's own spans off (the
    engines open theirs through `agentic/gen-ai-spans.ts`; a session's client
    keeps them at `metadata_only`) with no propagation, no webhook key.
    `ANTHROPIC_CUSTOM_HEADERS` cannot be pinned, so while it is set the client is
    refused (`SDK_AMBIENT_HEADERS_SET`).
  - **A run's client sends Messages calls only.** Its `messagesOnly` middleware
    refuses, before `fetch`, another API path, a `thread`, a `container`,
    `mcp_servers` and any tool whose `type` is not `custom`. Widening it stores
    something new at Anthropic or runs a tool outside the funnel, which is the
    sub-processor step's diff, not an engine's.
  - **SDK 1.x speaks API version `2026-10-21`**, which refuses `temperature`,
    `top_p` and `top_k`. A unit test pins the version; read it on any bump.
  - **A model is sent only the parameters its row accepts** (owner decision
    2026-11-15). `tool-runner/model-capabilities.ts` is a closed `Record` over
    model families saying whether each takes adaptive thinking, `effort` and
    `fallbacks`; `lockedParams` reads the row of the model it chose (a resume's
    STORED model) and sends those three members only where the row says so.
    An unknown model gets none of them, the set every current model accepts:
    never "assume the newest". A refused request logs one line with the
    provider's status, error type and message (truncated), never the body.

**The Tool Runner driver runs agent profiles** (`src/lib/agentic/tool-runner/`,
built in Step 2b, #4149, and turned on in Step 2c, #4150).
`DRIVER_IMPLEMENTED['tool-runner']` is true, in a commit of its own so it reverts
alone, and `TOOL_RUNNER` is WRITTEN: `AGENT_DRIVER_MODES` holds it. It still runs
nothing unless the operator sets `AGENT_DRIVER_TOOL_RUNNER` and an owner chooses
it. The settings page reports its switch and build beside Flue's, offers each
engine only while its own switch is on, and names the chosen engine in every
reason and in its own checklist (`TOOL_RUNNER_WIRING_TERMS`). Its fourth gate is
the profile surface (`somethingRequestsToolRunner`), applied with the tenant's
slug by the reporting surfaces only, never on the run path. Rules that are each
one careless edit from being undone:

  - **`lockedParams` is the only shape of a runner request**, and only
    `execute.ts` starts a runner (`tests/unit/agentic/tool-runner-locked-params.test.ts`
    pins the values and the key set). `thread: false` is also enforced by the
    client, which refuses any request carrying a thread.
  - **Tool calls run one at a time** through a per-run queue
    (`engine-tools/serial-queue.ts`, re-exported by `tools.ts`). The runner
    starts a turn's calls together, and `disable_parallel_tool_use` is a
    request to the model, not a guarantee. Flue's calls go through the same
    queue since Inspect 1.7: the review latch refuses only a call that STARTS
    after a flag, and two calls started together let the second through (a
    read completed 5 ms after a flagged one, run 50328498677).
  - **A stop between calls aborts the next request.** A cap, a guard verdict or
    a kill read when a tool call ends aborts the run's signal; the loop body
    also reads the kill switch after every message, before that turn's tools.
    Removing either check fails its own test.
  - **Model text is egress-scanned before it is recorded**, and a call whose
    text is not CLEAN keeps no output summary on its decision row.
  - **Its kill message says `tool_runner_run_agent_killed`.** `haltRunAtKill`
    takes the engine's prefix; Flue's default is unchanged.

**Skills reach a Tool Runner run through Inflect's own `activate_skill`**
(Step 2d, #4151; `tool-runner/skills.ts`). Rules that are each one careless edit
from being undone:

  - **One resolver for every engine and every kind of run.**
    `resolveRunSkillMount` is the only read of what a run mounts, at admission
    and at each segment. A profile's run mounts the skills its version names;
    its tenant skills are read BY NAME in the run's own tenant, and a name with
    no approved version refuses the run. Do not write a second resolver for an
    engine.
  - **A mount refusal SETTLES the run** `skill_not_mountable: …` before any
    model call, on this engine and on Flue. The conformance scenario
    `refused-skill-never-reaches-the-model` holds both; letting the refusal
    escape as a throw fails it.
  - **`activate_skill` serves the run's PINNED skills and nothing else.** It
    holds the resolver's documents and the row's pins, reads no corpus and no
    table, re-hashes the text it would return against the pin
    (`SKILL_PIN_MISMATCH`), and answers any other name `SKILL_NOT_MOUNTED`
    without echoing it. Do not give it a lookup of its own: that is how another
    tenant's skill would reach a run.
  - **It is offered BESIDE the resolved set**, after the empty-catalogue check,
    so a run that can read skills but reach no tool still settles
    `EMPTY_CATALOGUE`. An activation is a TOOL_CALL step charged to `STEPS`,
    never to `TOOL_CALLS`, and never a funnel call.
  - **The catalogue lines are what `catalogBytes` measures**, so the 2 KiB
    per-run budget is a budget on what is sent. A change to the line format is
    a change to both.
  - **It is reported as engine-supplied** (`tool-runner/supplied-tools.ts`).
    `engineSuppliedTools()` in `src/app-layer/usecases/agent-tool-exposure.ts`
    merges both engines' lists by name for the Tools tab. A tool the engine
    adds and the list omits fails `tests/unit/agentic/tool-runner-skills.test.ts`.

**A profile version may define inline sub-agents, and the Tool Runner runs them
through Inflect's own `delegate`** (Step 2e, #4594; design "Delegation" in
`docs/claude-tool-runner-design.md`, owner decisions of 2026-11-13). Rules that
are each one careless edit from being undone:

  - **Subset only, refused by name.** A sub-agent is a name, instructions, tools,
    skills and `maxTurns`, with NO description (decision 2). Its tools and skills
    are subsets of the version's and its turns at most the version's; at most
    `PROFILE_MAX_SUBAGENTS` (4); a version carries a flow and sub-agents together
    only when they match EXACTLY (langflow 5.6, owner decision 2026-12-10:
    `checkFlowSubagentMatch`, every sub-agent named by a `subagent` step, every
    such step naming one; `FLOW_SUBAGENT_UNKNOWN`, `SUBAGENT_NOT_IN_FLOW`), at
    save, approval and the run's compile. Every rule is a `SUBAGENT_*` 400 at save and
    again at approval, never a silent drop. Each sub-agent's text is scanned with
    `declaredTools` set to ITS tools.
  - **The hash is versioned, never re-based.** `subagentsJson` (encrypted,
    canonical, `NULL` never `[]`, frozen by the lifecycle trigger) enters
    `profileContentHash` only under domain `inflect-agent-profile-content/2`, over
    the STORED string. A version with none takes its old form byte for byte, so
    no existing hash or run pin moves. Do not fold the sub-agents into the
    domain-1 form.
  - **Depth 1 by construction.** `delegate` is offered to the PARENT only, beside
    its resolved set. A child's tools are `offerToolSet` over the parent's
    invocation with the sub-agent's names, the parent's `readOnly` and THE
    PARENT'S LATCH, then intersected by name with the parent's offered set, which
    never holds an engine-supplied tool. A child request naming `delegate` (or
    any tool outside its set) is a FAILED step, `SUBAGENT_TOOL_NOT_OFFERED`.
  - **One loop body.** `runModelLoop` in `tool-runner/execute.ts` is the parent's
    loop and every child's, with the sub-agent's name as a parameter. Before EVERY
    model call in both loops it reads the kill switch and the breaker and charges
    one `STEPS` (decision 4), placed after the turn's tools via
    `runner.generateToolResponse()`, which the SDK caches. Do not give a child a
    copy of the loop.
  - **A sub-agent is not a principal.** Every child call is `runGuardedTool` on
    the parent's invocation under the guard source
    `tool-runner-subagent.<name>`; it shares the parent's budget, ledger counter,
    stops, client and both turn caps (`delegate` counts against both). Every
    child step carries `WorkflowStep.subagentName`, and the `delegate` marker
    (Flue's marker shape, never the task or the answer) closes the span.
  - **`RUNS_SUBAGENTS` is the brake.** A `Record<AgentDriver, boolean>` in
    `agent-profile.ts`; admission refuses a version with sub-agents on an engine
    whose entry is false (`PROFILE_SUBAGENTS_NOT_RUNNABLE`), and so do resume and
    the preview. Only the Tool Runner's is true, flipped in a commit of its own
    so reverting it is the rollback; Flue's and the static engine's stay false.

**The engine choice has one control: the "Agent engines" section on Admin → AI
features** (Step 0c, #4181; two owner decisions of 2026-10-25 on #4139).
`GET /admin/agent-driver` is `admin.view`, so every admin reads the gate, and
the `PUT` stays `admin.tenant_lifecycle`. The page gates each section, not the
whole page. The six-term `flue-wiring` checklist stays OWNER-only. The section
requests it only for a viewer who can change the engine, so an admin's visit
writes no `AUTHZ_DENIED` row. Do not put a second engine control anywhere
else: the Flue card on Integrations was that, and it was removed. A new engine
is offered by adding its mode to `AGENT_DRIVER_MODES` and its name and
description to `admin.agentEngines.engine`. A new `StaticDriverReason` must get
a sentence in `REASON_MESSAGE`, which `satisfies` the union, so `tsc` fails
until it does.

**The two agent switches are an organization's to decide** (#4557, owner
decision 2026-10-30). `AGENT_PROFILES` and `AGENT_DRIVER_TOOL_RUNNER` read as
three states (`readDeploymentSwitch` in `src/lib/agentic/agent-switches.ts`):
`1`/`true` on for every workspace, any other set value off for every workspace
(a typo is a veto), and UNSET leaves each workspace's organization to decide
(`Organization.agentProfilesEnabled` / `agentToolRunnerEnabled`, set by an org
admin on `/org/:slug/settings`, audited `ORG_AGENT_SWITCHES_CHANGED`). A
workspace with no organization stays off, and `AGENT_PROFILES_TENANTS` still
opens the slugs it names. Every reader goes through `agentProfilesDecisionFor` /
`toolRunnerDecisionFor` in `agent-switches-policy.ts`, which read the
organization by the workspace's OWN id or slug. Never read either variable
directly: that reports an organization's choice as off. The Tool Runner's
"available" is still not "chosen": the workspace owner chooses the engine.

**The Managed Agents switch is a WORKSPACE's to decide** (#5964, owner
decisions 2026-11-25), while the two above stay the organization's. An OWNER
turns the engine on or off on Admin → AI features
(`TenantSecuritySettings.managedAgentsEnabled`, default off; one writer,
`usecases/managed-agents-switch.ts`, a literal `requirePermission('admin.tenant_lifecycle')`
on the PUT, a person only, audited `MANAGED_AGENTS_SWITCH_CHANGED`; the GET is
`admin.view`). `AGENT_MANAGED_AGENTS` is the operator's override in the same
three states: unset leaves it to each workspace (production), `1`/`true` on for
every workspace, anything else a veto. ONE reader, `managedAgentsDecisionFor`
in `agent-switches-policy.ts` (pure rule: `resolveWorkspaceAgentSwitch`), read
on every call so a toggle takes effect at once;
`tests/guards/managed-agents-switch-single-reader.test.ts` refuses a second read
of the variable or the column. Off refuses by name (`MANAGED_AGENTS_OFF`,
`src/lib/agentic/managed-agents-switch.ts`): a new run at admission, a queued
segment in the worker (FAILED `managed_agents_off`), a person's resume (the run
stays paused), and a save or Test of the connection; the provider is hidden from
the tenant's list (`listAvailableProvidersFor`). It KEEPS the set-up: the
connection, the engine choice and everything at Anthropic. Never gate a
clean-up on it (removal, purge, DSAR, the session reconciliation): turning the
engine off must never strand what Inflect created in a customer's workspace.
Two more owner decisions (2026-11-25, #5964 comment 7162402419): while it is
off, `setAgentDriverSetting` refuses a move TO `MANAGED_AGENTS` (409
`MANAGED_AGENTS_OFF`, with the basis) and every move away stays instant; and
two writes enqueue `managed-agents-provision-in-force` AFTER they commit: the
switch moving from off to on (`SWITCH_ON`) and the stored engine MOVING to
`MANAGED_AGENTS` (`ENGINE_CHOSEN`; a re-save enqueues nothing), each reporting
`provisioning`. Since the engine can be chosen only with the switch on and a
workspace connected, the realistic order (switch on, connect, choose) provisions
at the choice; do not drop that trigger, or a version approved while off stays
`managed_agents_not_provisioned`. The job provisions every profile's version in
force through the approval's own `provisionApprovedProfileVersion` (no second
path), acting as the owner whose write asked, and only once the switch is on,
one usable workspace exists and the engine is chosen. It is idempotent
(`readProvision`), never touches the switch or the choice, and records every
outcome with its trigger, failures and a failed enqueue included
(`MANAGED_AGENTS_PROFILES_PROVISIONED`). A job, not inline: up to three calls to
Anthropic per version, over every profile. Connecting a workspace is NOT a
trigger: the engine cannot be chosen without one, and the reconnect case is an
ADMIN's act the job's owner re-read would refuse.

**A new engine passes the driver conformance suite before it is switched on**
(Step 0b, `tests/helpers/driver-conformance.ts`). Two engine-agnostic tables
hold the run scenarios (`CONFORMANCE_SCENARIOS`) and the admission scenario
(`ADMISSION_SCENARIOS`). An engine supplies an
adapter, which scripts the model's turns and reads back an observation. The
scenarios assert only on that observation. The helper reads `adapter.engine`
for two describe titles and nothing else, and
`tests/unit/driver-conformance-variances.test.ts` counts the reads. Do not add
an engine branch to the helper. A difference belongs in the adapter, or in a
VARIANCE that names the stronger property and the owner decision accepting it
(`checkVariances`, which runs as a case of its own). Flue declares none.

Two scenarios are easy to weaken by accident:

- **The kill scenario** holds every engine to the per-model-call check above.
- **The ledger scenario** is `ledger-accounts-for-every-call`. A `MODEL_CALL`
  step may cover a dispatch if it names how many calls it covers (owner
  decision 2026-10-25, #4197). The count is asserted against the model inputs
  and is never inferred from the number of steps.

A cap scenario is mutation-proved by removing EVERY charge site of that cap.
Since #4196 the token and wall-clock caps are also charged before each model
call, so removing one site leaves the cap held by another, and the scenario
stays green. That is correct, not vacuous.

**The Agent engines section never offers less than the narrow, and never
reports more than a run can do** (Phase 0's hardening, 0H):

  - An owner can always return to the built-in engine, even with the
    deployment switch off. A stored Flue choice takes effect the moment the
    operator turns the switch on, so disabling the narrow would leave the owner
    unable to reverse it (`choiceEnabled`).
  - The headline is green only when nothing known stops a run. For an owner
    whose checklist shows no active agent or bound key, it says no Flue run can
    start yet (`headlineFor`, `headlineToneFor`).

**"Connect an agent you run" mints through the api-keys route, and nowhere
else** (Step 3a, #4155). The sheet on an agent's page
(`agents/[agentId]/ConnectAgentSheet.tsx`) POSTs to `/admin/api-keys`, so the
mint keeps that route's `requirePermission('admin.manage')`, `createApiKey`'s
`assertCanAdmin` and `API_KEY_CREATE_LIMIT`. Do not add a second minting route
or let `AI_ADMIN` mint here: that is a new permission decision. Three rules in
the pure `src/lib/agentic/connect-wizard.ts` are easy to undo:

- **The key's scopes are the grants', and no more** (owner decision 2026-10-29).
  `mcp:read`, `mcp:propose` only with a propose grant, and each granted tool's
  own resource scope, read from `MCP_TOOL_KEY_SCOPE` in the client-safe
  `tool-catalogue.ts`. A unit test holds that copy equal to every registry
  definition's `resourceScope`, so a drifted copy cannot mint a key its tool
  refuses. An external tool's scope is `admin:external_tools` (#4485).
- **`allowedTools` and the Console toolset name the grants exactly**: no
  wildcard and no server-level entry. `/api/mcp` refuses an ungranted tool
  anyway; the list keeps the customer's agent from asking.
- **The key is in no snippet.** The snippets read `INFLECT_API_KEY` from the
  environment, and are built in the browser, so no request after the mint
  carries the key. It lives only in the sheet's state and goes when the sheet
  unmounts.

**Compaction is Inflect's, and what a run must keep is never summarised**
(Step 2g, #5531, `src/lib/agentic/tool-runner/compaction.ts`). A long run's
earlier turns are summarised by Inflect's own model call in `runModelLoop`,
shaped by `compactionParams()` (the run's own system and tools, `tool_choice:
none`), never by the SDK's `compactBeforeNextTurn()` or the
`compact-2026-09-04` beta: its opaque server summary would decide what survives,
and nothing new is asked of the sub-processor. The request after it is rebuilt
BY CODE: the opening message verbatim, a run-state block built from the run's
own ledger (activated skills' pinned text re-hashed, refusals by code, proposals,
delegations, the guard tally), the summary fenced as model-written data, and the
last turn verbatim with only its thinking blocks dropped. So the instructions,
the opening message, the skills, the refusals, the proposals and the pending
results never pass through the summary; do not "simplify" any of them into it.
The summary call is a model call like every other (kill switch, breaker and one
`STEPS` before it; `TOKENS` after; egress and injection scans; a `MODEL_CALL`
step with `purpose: 'compaction'` and its own Art 12 row), and the ledger keeps
every original step. A profile version's `compactionThresholdTokens` only
LOWERS the engine's threshold or turns it off (`0`); a value above the tier is
refused at save and at approval, and the run takes the lowest anyway.

**A deferred tool call is a proposal the run waits on** (Step 2f, #5530;
`docs/claude-tool-runner-design.md`, "Deferral to a person"). A call to a propose
tool the profile version names in `deferredToolNames` PARKS the run at
`AWAITING_APPROVAL` on a `WorkflowRunDeferral` row; the row, not the status, is
what tells a deferral apart from a guard flag or a checkpoint. Rules that are
each one careless edit from being undone:

- **The decision is the proposal queue's, unchanged.** Approve, approve with
  edits, reject and bulk reject call `settleDeferralForProposal` after they
  commit, and it is the only thing that continues a parked run: a conditional
  claim on the deferral, then on the run (#5119's), so two decisions resume it
  once. `resumeWorkflowRun` refuses a run with a WAITING deferral
  (`RUN_WAITS_ON_A_PROPOSAL`). No new approval path, no new permission key.
- **The transcript is Inflect's, encrypted, and cleared.** `transcriptJson` is in
  the Epic B manifest, byte-faithful (never sanitised or re-serialised: a
  thinking block's signature binds it), and set to NULL when the row moves to
  RESUMED or SETTLED, with `transcriptHash` kept. The resume moves the row to
  RESUMED in the transaction that records the segment's first step
  (`recordStep`'s `alsoInTx`), so a retry never resends a conversation whose
  continuation is in the ledger. Nothing is stored at Anthropic.
- **The resume re-checks, and authority only narrows.** The seal, then the
  envelope, then the decision from the PROPOSAL ROW; the offer is re-resolved,
  the stored tool definitions keep their bytes and take their runnables from the
  new offer by name (`resumedToolsFor`): a withdrawn tool refuses
  (`TOOL_WITHDRAWN_DURING_WAIT`), a newly granted one is not added. The wall
  clock starts at `elapsedMsAtPark`, never at the run's start.
- **Nobody deciding is a FAILED run, never a resumed one.** An expiry settles it
  `tool_runner_deferral_expired`, a retirement `tool_runner_deferral_agent_retired`
  (in the cascade), an abort settles the deferral `NOT_RESUMED`, and any
  settlement that is not a park settles an open row (`settleDeferralsAfterRun`).
- **Readers before the writer.** `RUNS_DEFERRALS` is a `Record<AgentDriver,
  boolean>`; admission refuses a version naming deferred tools on an engine whose
  entry is false (`PROFILE_DEFERRALS_NOT_RUNNABLE`), and the worker treats such a
  pinned version as unavailable. The parking path and the flag flip shipped in a
  later deploy than every reader; the flip is its own commit, so reverting it
  refuses such versions by name rather than running them without the wait.
- **The park is a stop, and the lowest.** A deferred call that queued its ONE
  proposal (`DEFERRED_CALL_ONE_ITEM` refuses more, before the funnel) latches
  `DEFER` after its step is in the ledger, so no request leaves after it, and
  every other stop outranks it at settlement. A quarantined item waits for
  nothing. Only the parent parks: a child's binding defers nothing, and
  compaction never summarises the turn a run parks on (`DEFERRAL_LATCHED`).
- **A flow checkpoint parks on the same row, and holds the later tools back**
  (langflow 5.1, owner decisions 2026-12-10). `WorkflowRunDeferral.kind` is
  `PROPOSAL` or `CHECKPOINT` (a CHECK pairs each with its `proposalId` /
  `checkpointKey`). The run is offered only the tools of the steps before the
  next unapproved checkpoint (`flowSegments`); calling the engine-supplied
  `checkpoint` tool parks it. A person's Resume decides it in the resume's
  claim (`decideCheckpointOnResumeInTx`) and the next segment's tools join the
  same conversation; Abort ends it; nobody deciding in seven days fails it
  (`tool_runner_checkpoint_expired`, the proposal-expiry job). Never offer a
  later segment's tool before its checkpoint is approved: the hold-back IS the
  enforcement, the operator's block is only guidance. `RUNS_FLOW_STEPS`'s
  `CHECKPOINT` is the brake, true for the Tool Runner alone since its own deploy
  (2026-12-11); reverting that commit is the rollback.

**The customer's own Anthropic workspace is a connection with a FIXED host, and
its Test writes nothing** (Step 5a, #4164; `providers/anthropic-workspace/`).
Registered in every process since #5964; the card exists only when the server
lists the provider for the tenant, which it does only while the Managed Agents
switch is on for it (`listAvailableProvidersFor`), and a save or Test is refused
`MANAGED_AGENTS_OFF` otherwise. Rules that are each one careless edit from being
undone:

- **The host is `api.anthropic.com` and nothing else.** `apiHost` is a
  `vendorOrigin` rule over `ANTHROPIC_API_HOSTS` (one exact name, no suffix), so
  another host is refused at save, and the provider resolves it again before any
  Test request because an unsaved Test never passed the validator. The card never
  offers it for typing and the provider is in `CARD_OWNED_PROVIDERS`, so the
  generic form, which would render it, never shows this provider.
- **The only other destination is the Playwright faux** (`e2e-faux.ts`): a
  constant loopback port, chosen only when `NEXT_TEST_MODE` AND `AUTH_TEST_MODE`
  are both `1`. It is a deployment decision no tenant value reaches. Do not make
  the port or the origin configurable. Since Step 5d the engine's client takes
  the same seam (`managedAgentsOrigin` in `tool-runner/client.ts`), and its
  middleware pins whichever origin the client was built for, so a client built
  for Anthropic still refuses the faux and the reverse.
- **Test is one `GET /v1/agents?limit=1`** through `safeFetch`, never calls
  `markAuthFailure` and creates nothing in the workspace. It sends
  `anthropic-workspace-id` (so an organisation-level key works) and passes only
  when the RESPONSE's `anthropic-workspace-id` names the configured workspace: a
  key for another workspace, or an answer naming none, is invalid. Anthropic's
  error text is used to classify and is never shown.

**The Managed Agents engine runs a profile in the customer's own workspace**
(built in Step 5b, #4165, `src/lib/agentic/managed-agents/`; turned on in Step
5d, #4167). `DRIVER_IMPLEMENTED['managed-agents']` is true, flipped in a commit
of its own so that reverting it is the rollback, and `MANAGED_AGENTS` is
WRITTEN (deploy 2 of 2, once production ran `960503a11`). It still runs nothing
unless the Managed Agents switch is on for the workspace (its owner's toggle, or
the operator's `AGENT_MANAGED_AGENTS` override; #5964), which stays off for every
workspace in production until #5797 is settled, and an owner chooses it. Rules
that are each one careless edit from being undone:

- **The tenant's instructions never go on the agent.** An agent can only be
  archived, never deleted, so `agentBodyFor` writes `system` = Inflect's
  preamble and custom tools only (no toolset, MCP, skills, sub-agents); the
  instructions travel only in the session's `agent_with_overrides` `system`, and
  the session is deleted at settle. `activate_skill` on the agent names no skill.
  Provisioning does not even read the version's instructions.
- **One constructor.** `managedAgentsClientFor` in `tool-runner/client.ts` (the
  one file that may load the SDK) builds a client per run from the CONNECTION's
  decrypted key with its workspace header, under `managedAgentsRequestRefusal`.
  Only the engine's driver, `agent-profile-provision.ts` and Step 5c's
  `managed-agents-cleanup.ts` call it, and no file of the engine reaches
  `clientForRun` (`managed-agents-client.test.ts`).
- **`managedAgentsRequestRefusal` is an ALLOWLIST** (#5854). Each POST body may
  carry only the members the engine writes (an agent: name, model, system,
  tools, metadata, and version on an update; a custom tool its four fields), an
  agent's `system` must be `MANAGED_AGENTS_PREAMBLE` byte for byte, and a session
  events POST may carry only `user.message`, `user.custom_tool_result` and
  `user.interrupt`. A member the engine starts sending is listed there in the
  same diff; never turn a list back into "refuse what we know is bad".
- **A remember client sends one request, and a run's client never sends it**
  (agent memory, Step 7, owner decision D-MEM-9 of 2026-12-21). A version that
  remembers gets a second client from `managedAgentsClientFor` with
  `rememberModel`, on the same workspace and key, whose allowlist
  (`managedAgentsRememberRequestRefusal`) admits only a non-streamed
  `POST /v1/messages` to the run's own model with a string `system` and exactly
  one user message. The run's client refuses that route. The two memory calls
  are made after the session ends cleanly, from its history read before it is
  settled, and nothing more is sent to the session. Each call's Art 12 row is a
  full one (provider `anthropic-managed-agents`), not span-derived.
- **Every RESPONSE must name the client's workspace** (#5854 finding 4, owner
  decision 2026-11-25). The middleware compares each response's
  `anthropic-workspace-id` with the workspace the client was built for, through
  `answeredWorkspace` (`lib/ai/anthropic-workspace.ts`, the comparison the 5a
  Test makes; never write a second one), for the tenant's workspace and
  `inflect-hosted` alike, the event stream's initial response included
  (`managed-agents/workspace-header.ts`). ANOTHER workspace fails the call: the
  body is cancelled, `ManagedAgentsWorkspaceMismatchError` carries no status, the
  SDK does not retry it, and the client latches it (`workspaceMismatchSeen`). A
  run that hears one stops driving the session (no queued call, no reopened
  stream, no `is_error` answer, no interrupt) and fails
  `managed_agents_workspace_mismatch`; its settle still sends the reads and the
  delete, but only an answer from the right workspace counts, so a mismatched
  delete is `SESSION_DELETE_FAILED` (`workspace_mismatch`), never DELETED. The
  clean-up's outcome is `WORKSPACE_MISMATCH`: never done (a 404 included) and
  halting. NO header passes, counted on `agentic.managed_agents.workspace_header`
  by endpoint and logged once per client without ids; refusing it is
  `REFUSE_MISSING_WORKSPACE_HEADER`, a source constant flipped only on 5H part
  2's evidence that every endpoint a run uses sends the header. That evidence is
  read with the `VM check` action `managed-agents-workspace-header` (#5962), not
  the counter, which production sends nowhere: each client also counts on its
  latch and writes ONE `managed-agents: workspace-header tally` line when its
  run segment, provisioning or clean-up pass is done with it
  (`logWorkspaceHeaderTally`; per endpoint match / missing / mismatch, and `OWN`
  or `HOSTED`, no id), and the check sums 48 hours of those lines into a table.
  Count only in `checkResponseWorkspace`, and pass no id to the line. The faux
  transports echo the request's workspace; `answerWorkspace` (Jest) and
  `/__faux/workspace-answer` (E2E) make them send none or another.
- **Every call goes through `runGuardedTool`** with the prefix
  `managed-agents`, through the Tool Runner's runnables. A turn's custom calls
  are QUEUED and run after its `span.model_request_end`, so the token cap and
  the text scan come first. Each is answered once; a dropped stream is reopened
  after reading the history, deduplicated by event id.
- **Every session is deleted in `finally`**, after its status leaves `running`,
  and the ledger says so (`SYNTHESIS` steps labelled `managed-agents-session`:
  `SESSION_CREATED`, written first, then `SESSION_DELETED`,
  `SESSION_DELETE_FAILED` or, when the connection keeps sessions (decision 4),
  `SESSION_KEPT`). 5c finds them by id there. The one exception: an execution
  whose run was HANDED ON leaves the session to the continuation, which
  reconnects to it: ANOTHER worker took the lease, or the SIGTERM drain PAUSED
  the run for a person's resume (the owner's two decisions of 2026-11-25,
  below).
- **Every segment first settles a session of its run that no ledger step names**
  (#5854): one a dead worker created after `sessions.create` answered and before
  `SESSION_CREATED` was written. It is the lost-create recovery
  (`settleUnrecordedSessions`, the crash window's own `listCrashWindow` by the
  pinned agent), called at the segment's start too, never a second mechanism; it
  takes only sessions whose metadata names this tenant AND this run and that the
  run's ledger does not hold, and it never blocks the run.
- **Drift refuses before a session exists, or is continued**: the agent at the pinned version
  must hash to what Inflect wrote (`AgentProfileProvision`) and hold nothing but
  custom tools, and the ENVIRONMENT, read again, must hash to the configuration
  Inflect wrote (`environmentHash`, `ENVIRONMENT_DRIFTED`, #5854). A NULL
  `environmentHash` is "not recorded": the first run records what Inflect WROTE
  (`writtenEnvironmentHash`), never what it read, so an edit made before that
  run is refused rather than becoming the baseline.
- **Events from someone else holding the workspace's key are accepted, not
  detected** (owner decision 8, 2026-11-23): the workspace is the customer's own
  (decision 5), and every real tool call still goes through the funnel. Do not
  build detection without a new owner decision.
- **Each `span.model_request_end` is one `MODEL_CALL` and one Art 12 row marked
  span-derived** (provider `anthropic-managed-agents:span-derived`), whose digest
  covers what Inflect SENT (decision 3). The conformance adapter declares two
  variances, both citing decision 3: the kill switch (Anthropic stops at a safe
  boundary; asserted instead: no tool runs after it and the session is deleted)
  and the decision-row digest.

**Choosing the engine, and what a run of it may assume** (Step 5d, #4167).
Rules that are each one careless edit from being undone:

- **The choice needs exactly one enabled `anthropic-workspace` connection.**
  `setAgentDriverSetting` refuses the move TO `MANAGED_AGENTS` with a 409,
  `MANAGED_AGENTS_NO_WORKSPACE` or `MANAGED_AGENTS_AMBIGUOUS_WORKSPACE`, before
  anything is written; every move away stays instant. The page lists the engine
  only while the Managed Agents switch is on for it (or the workspace already holds it),
  and offers it only with the workspace `CONNECTED`
  (`readWorkspaceConnectionState`, the run's own where clause, no decrypt).
- **A profile asks for the engine its workspace chose** (`profileEngineRequestFor`
  in `agent-profile.ts`): Managed Agents for `MANAGED_AGENTS`, the Tool Runner
  for everything else. Admission reads the workspace's stored mode; the worker
  and resume read the run's RECORDED driver (`readRecordedRunDriver`), never the
  current choice, because the worker executes what admission pinned. It is a
  request: `selectRunDriver` still intersects it with what the gate permits.
- **Every switch is read before the short-circuit.** `resolveDriverForTenant`
  used to return `ENV_DISABLED` when Flue's and the Tool Runner's switches were
  both off, so a deployment that turned on only `AGENT_MANAGED_AGENTS` ran every
  chosen tenant static. A fourth engine's switch goes into both short-circuits.
  Since #5964 the first one reads the Managed Agents variable as three states:
  only `OFF` short-circuits, because UNSET leaves the answer to the workspace.
- **A Test run on this engine tries the approved version in force.** Approval
  is what provisions a version's agent, so a version under review has none: the
  start refuses it `TEST_RUN_NEEDS_APPROVED_VERSION` before a run row exists, and
  the Behaviour tab disables its button (`approvedVersionOnly`).
- **A removed-then-re-enabled connection runs nothing it archived.** A provision
  is ARCHIVED when a `CONNECTION_REMOVED` clean-up of its connection covers it
  (`coversUntil >= createdAt`, the clean-up's own scope rule, read in
  `readProvision`). A run of it is refused `managed_agents_agent_archived` before
  any client exists, and `readProfileAgent` skips archived rows, so the NEXT
  approved version creates a new agent instead of updating one Anthropic would
  refuse. The version in force is not re-provisioned in place: its row is unique
  per (version, connection), and rewriting it would either drop the archived
  agent's id or put the new agent inside an open clean-up's scope.
- **An agent edited or archived in the Console is replaced the same way**
  (#5854). Provisioning reads the profile's agent at its LATEST version before
  updating it, and one `agentDrift` does not pass (ahead of the record, or
  archived) gets a NEW agent through `recordProvision`, the audit row naming the
  one it replaced; the run's `AGENT_DRIFTED` sentence says to approve a new
  version. `readProfileAgent` orders by `createdAt`, never by agent version: a
  replacement starts again at 1, and the old agent's higher number would make it
  the one updated next.
- **The run timeline labels span-derived decision rows**
  (`spanDerivedDecisionOf` in `run-step-projection.ts`): a MODEL_CALL carrying
  `spanDerived: true` AND `inputBasis: 'INFLECT_SENT'` and a decision digest,
  which the engine writes beside its `anthropic-managed-agents:span-derived` row,
  gets the sentence that the call's prompt was not visible to Inflect (decision 3).
- **The E2E runs the queued job with the worker's own body.** The harness has no
  worker (owner decision 2026-10-29 on #4150), so
  `tests/e2e/managed-agents-engine.spec.ts` runs `tests/e2e/run-queued-agent-run.ts`
  for its one run id, with both seam flags set; the faux keeps each workspace id
  apart (`/__faux/sessions?workspace=…`), so specs never see each other's objects.
- **A DSAR erasure finds its workspaces from membership history, not only the
  person's own actions** (#5802, owner decision 2026-11-25).
  `readErasureWorkspaces` (`src/app-layer/jobs/dsar-erasure-workspaces.ts`) is
  the ONE reader, called by `eraseUser` inside its transaction before the
  pseudonymization and by the operator command `scripts/dsar-erase.ts`
  (`npm run dsar:erase`, no HTTP route) for its plan. A workspace counts on
  the person's own row, a `TenantMembership` row naming them as `entityId`
  under an action in `MEMBERSHIP_RECORD_ACTIONS` (SCIM, the org-admin fan-out,
  platform-admin tenant creation), a REMOVAL naming them as
  `detailsJson.targetUserId` under an action in `TARGET_RECORD_ACTIONS`, or an
  org-trail fan-out row listing it. An action is listed, never inferred: an
  unlisted `TenantMembership` row is reported undecided and the command refuses
  `--confirm`, because the clean-up deletes every kept session in a workspace,
  not the person's alone; a `targetUserId` under an unlisted action is ignored,
  since dozens of rows about no membership carry that key.
- **Every removal names the person, and every erasure is preceded by one**
  (#5940, owner decision 2026-11-25). `MEMBER_REMOVED`, `MEMBER_DEACTIVATED` and
  `SCIM_USER_DEACTIVATED` carry `detailsJson.targetUserId`, the key
  `ORG_ADMIN_DEPROVISIONED` and `ACCESS_REVIEW_DECISION_EXECUTED` already
  carried, so a workspace joined through a writer that records no row at the
  join (credentials signup, SSO JIT, `createTenantUnderOrg`, the fan-out into a
  new org tenant, the staging seed) is found from its removal: `planErasure`
  refuses while any membership is left. Do not drop the key from a removal, and
  a new removal or deactivation writer adds it and its action to
  `TARGET_RECORD_ACTIONS`. Removals written before #5940 carry no key and were
  not backfilled (the trail is immutable); they, and the tenant purge, are
  `MEMBERSHIP_WRITERS_WITHOUT_A_SUBJECT_ROW`, printed with every plan.
- **The erasure fulfils a DSAR register REQUEST** (#5940). The command takes
  `--request <id>` (or `--due`, the ONE due request) — never a user id: `--user`
  was retired, so every erasure has a register row as its record. The subject
  is read from the request, which is refused by name unless it is an ERASURE,
  verified, past `DSAR_COOLING_OFF_HOURS`, IN_PROGRESS (an admin starts it while
  the person is still a member and stays its `handledById`), not completed,
  rejected or cancelled, and clear of `evaluateDsarRejection` (`LAST_OWNER` from
  memberships; balance and legal hold are the operator's check, printed on every
  plan). `eraseUser` decides again inside its transaction and, through the
  register's second writer `fulfilErasureRequestWithin`
  (`jobs/dsar-erasure-request.ts`), completes the request and nulls
  `fulfilmentNotes` and `exportUrl` on every request of the subject; no tenant
  `DSAR_COMPLETED` row is written. `DataSubjectRequest.userId` is
  `ON DELETE SET NULL ("userId")` (migration `20261125140000`), so the request
  survives unlinked: evidence in the database only, since no tenant's RLS policy
  matches a NULL subject. `tests/guards/dsar-register-writers.test.ts` holds the
  table's writers. Production runs it through the `VM apply` actions
  `dsar-erase-preflight` / `dsar-erase` (`node dist/dsar-erase.mjs --due` in the
  app container), which take no parameter and refuse unless exactly one request
  is due. It prints ids and counts only. Runbook: `docs/runbooks/dsar-erasure.md`.
- **The erase is bound to the preflight that showed it** (#5940, owner decision
  2026-11-25, third round). The preflight (no `--confirm`, no `--check`), and
  only when its plan would be admitted, stamps the request it showed:
  `DataSubjectRequest.erasurePreflightAt`, whose one writer is
  `stampErasurePreflight` (held by the writers guard), and the only write a
  preflight makes. `--confirm` refuses a request with no stamp
  (`NOT_PREFLIGHTED`) or one older than `ERASURE_PREFLIGHT_VALID_HOURS` (24,
  `PREFLIGHT_EXPIRED`), and `eraseUser` asks it again in its transaction for
  any named request, so the local `--request` path needs its own preflight too.
  The `dsar-erase` action's same-run preflight is `--check`, which decides as
  `--confirm` does and writes nothing. Never make it the stamping plan: the
  write would stamp whatever request is due now and erase it, which is the
  substitution the stamp exists to stop. The stamp is never cleared; it
  survives with the row as evidence.

**What Inflect created in a customer's workspace is removed by recorded id on
purge, connection removal and DSAR erasure** (Step 5c, #4166;
`usecases/managed-agents-cleanup.ts`, the calls in
`managed-agents/cleanup.ts`). Rules that are each one careless edit from being
undone:

- **Recorded ids only.** Sessions come from 5b's `managed-agents-session`
  steps (CREATED with no DELETED, KEPT, or DELETE_FAILED; a DSAR takes KEPT
  only), agents from `AgentProfileProvision`. The crash window is found by
  `sessions.list` filtered by a RECORDED `agent_id` and nothing else, and a
  listed session is taken only when its metadata names this tenant AND a run
  this tenant holds. `managedAgentsRequestRefusal` refuses a session list
  without `agent_id` (`SESSION_LIST_NOT_BY_AGENT`) and admits the body-less
  agent archive by its exact path only. Never list the customer's workspace to
  match by name.
- **The purge attempts once and keeps no key** (owner decision 7 of
  `docs/claude-managed-agents-design.md`). `purgeSoftDeletedTenants` calls
  `cleanUpManagedAgentsBeforePurge` BEFORE its transaction, under a 60 s
  deadline, and it never throws. What it leaves is a retained
  `ManagedAgentsCleanup` row in `PURGED_KEY_DESTROYED_UNFINISHED`, ids only,
  with the `AgenticManagedAgentsCleanupUnfinished` alert; nothing retries it (a
  CHECK keeps a purge record from being OPEN). Do not add a retry that needs a
  key: there is none after the purge, by decision. A purge whose transaction
  failed still has its rows and the key, so the next run attempts again and
  CONTINUES that purge's one record per connection: never a second one, and the
  metric and the alert only when its status changes.
- **Done is removed or 404, and nothing else.** A 401/403 is `AUTH_REFUSED`, a
  running session `SESSION_STILL_RUNNING`, a cut-off pass `DEADLINE`; each keeps
  the record open. A removal or DSAR record is retried by `data-lifecycle`,
  which reads the DISABLED connection row's key through the clean-up's own
  reader (the engine's reader takes enabled rows only), until DONE, or ends
  `ABANDONED` after `CLEANUP_ABANDON_AFTER_DAYS` (30; Step 5c's choice, not an
  owner decision). An empty ledger is DONE with the outcome `NOTHING_RECORDED`,
  never a bare DONE, and a truncated ledger read is `LEDGER_TRUNCATED`.
- **The DSAR clean-up runs after `eraseUser`'s transaction commits, never inside
  it**, over the tenants `readErasureWorkspaces` found (a membership is a
  RESTRICT blocker, so none survives to erasure to be read instead), and its
  records name tenants and connections, never the person.
- **The record's outcome column is `outcome`, not `reason`.** A write to a model
  outside the encryption manifest encrypts EVERY manifest field name it
  carries, and `reason` is one: a CHECK on it then refuses ciphertext. Name a
  new plaintext column on any model away from the manifest's field names.
- **The reconciliation** (`reconcileLostSessionDeletes`, run by
  `data-lifecycle` over every tenant that is not soft-deleted, disabled
  connections included) does three things, and is the ONE periodic retry of a
  session: do not open a second. It retries every session whose LATEST step is
  `SESSION_DELETE_FAILED` (#5843) through the clean-up's own `deleteSession`,
  and on done or a 404 writes `SESSION_DELETED` on the run's ledger through
  `sessionStepRecord` (`managed-agents/session-ledger.ts`, the shape the run
  writes); any other outcome leaves it for the next pass, metered
  (`agentic.managed_agents.failed_delete_retry`). A session that was ever KEPT
  is never this path's (decision 4). The failed steps are found by their
  plaintext `FAILED` status, because the lifecycle is in the encrypted
  `inputJson`; per tenant per pass it reads the newest
  `FAILED_DELETE_READ_CAP` (1,000; more is `LEDGER_TRUNCATED`) and attempts at
  most `FAILED_DELETE_RETRY_BATCH` (100), oldest first, under the 60 s deadline.
  It settles every session a dead worker ABANDONED (Step 5H, #4169): only
  `SESSION_CREATED` on the ledger, recorded in the last seven days and longer
  ago than `ABANDONED_SESSION_MIN_AGE_MS` (the wall clock plus ten minutes, so
  no live segment can still settle it), as the run's own settle would have:
  recorded `SESSION_KEPT` on a connection that keeps sessions, else deleted and
  recorded `SESSION_DELETED` (`agentic.managed_agents.abandoned_session`). It
  NEVER takes a session whose run is still RUNNING, whatever its age and
  whatever its lease, nor one whose run has been PAUSED for less than
  `PAUSED_SESSION_HOLD_MS` (24 hours, from the row's `updatedAt`, which the
  drain's write moved) (`readHeldRunIds`): a retry, a takeover or a person's
  resume reconnects to it (below). That status check, not the age, is what
  keeps the pass and a reconnecting segment off one session: a reconnect
  happens only under a lease, a lease only on a RUNNING run, and a PAUSED run
  becomes RUNNING only through a resume's claim. A run PAUSED past the hold has
  its session settled, and so does a run that ended within the lookback but
  started before it: both are read by the run's own state, with every session
  step whatever its age (`readLongLivedRunSessions`), because a session a
  resume carried across segments can be older than the lookback. A run that
  stays RUNNING with nobody driving it is reaped, and the next pass settles its
  session. It also reads back every session
  recorded DELETED in the last seven days, deletes one that still exists, and
  meters it (`agentic.managed_agents.lost_delete`).

**A retried or taken-over segment RECONNECTS to its session** (#5854, owner
decision 2026-11-25; `managed-agents/reconnect.ts`, the engine in `execute.ts`).
This replaced the rule that a run never re-attaches to a session. It does not
pause for a person and never makes a second session for the segment. Rules
that are each one careless edit from being undone:

- **The worker says where the segment began; the ledger says which session.**
  `segmentRecoveryOf('managed-agents')` is `SESSION`: the worker anchors the
  segment as it does Flue's, never pauses it, and sets
  `RequestContext.runSegmentFromSeq` (a first attempt's own `fromSeq`, under
  which the ledger holds nothing of its own; a retry's or a takeover's, the
  first attempt's). The engine reads that part of the ledger
  (`readSegmentLedger`) BEFORE the segment's start settles anything, and the
  NEWEST session there decides: none, create one; never settled, reconnect;
  deleted, kept or failed to delete, refuse by name
  (`managed_agents_reconnect_session_settled`). A session the start found
  unrecorded is never continued. A job naming no segment reconnects to
  nothing.
- **Everything a fresh session is checked for, a reconnected one is too.** The
  agent and environment drift checks run again (their refusals then say the run
  was not continued, and delete the session); the session is read first (404:
  `managed_agents_reconnect_session_gone`, recorded `SESSION_DELETED` with
  `foundGone`; terminated: `_session_terminated`, deleted); an interrupt in its
  history means an earlier attempt stopped it (`_session_stopped`); a guard
  verdict any step of the session recorded is latched again before anything is
  sent, so a flagged kept result never reaches the model.
- **The history is read paged and bounded**, `SESSION_HISTORY_READ_CAP` (5,000)
  in pages of 100 through the SDK's cursor, and one more event is refused
  (`managed_agents_session_history_truncated`), never continued on part of it.
  A dropped stream mid-run reads it the same way.
- **No call is made twice, and none is guessed about.** The run's ONE
  `WorkflowRunCheckpoint` row is kept as the Tool Runner keeps it, by the same
  store and the same queue hooks: every turn's MODEL_CALL step points it at the
  session and the span in its own transaction (a sealed pointer, format
  `inflect-managed-agents-session/1`, in place of a transcript), the call about
  to run is named in flight before the funnel, and its result is kept once it
  settles (`keptResultOf`, which is also how the engine builds the answer it
  sends, so a kept result is byte for byte the dead attempt's). On reconnect,
  events up to the last span the ledger recorded are bookkeeping only; later
  ones are handled as the stream would have, except that NO CALL IS RUN; then
  every custom-tool call with no result event is answered: kept as kept, the
  one in flight `TOOL_CALL_OUTCOME_UNKNOWN`, any other `TOOL_CALL_NOT_RUN` (a
  FAILED step charged one STEPS each). Do not add a second store, and do not
  let the replay run a call because its turn was never recorded: that is the
  one kind of call the rule answers NOT RUN.
- **A worker that lost its run to a continuation leaves the session alone**
  (`lostRunDestination` in `run-lease.ts`, `state.handedOver`): no answer, no
  interrupt, no delete, asked again in `settleSession` right before the delete.
  A continuation is a SUCCESSOR (another worker holds the lease) or CONTINUES
  (nobody holds it and the run is not ABORTED or FAILED: the SIGTERM drain
  PAUSED it, and a resume may already have claimed it back). Only a lease
  cleared to nobody on an ABORTED or FAILED run (an operator, the reaper) stops
  the run as an Abort does and settles the session. A read that fails is read
  as a handover: a session left alone is recoverable, one deleted under a
  continuation is not.
- **A person's resume of a PAUSED run reconnects too** (the owner's second
  decision of 2026-11-25), as the Tool Runner continues a paused run from its
  kept checkpoint. `resumeWorkflowRun` puts the pause's instant (the row's
  `updatedAt` before its claim) in the job as `pausedAt`; the worker, on a
  `SESSION` engine, anchors the new segment at the PAUSED segment's start
  (`anchorSegment`'s `continuePaused`: the pause keeps the anchor), so the
  engine finds the session the drain left open, ONE session, the newest that
  segment's ledger names, with every check above. A run resumed from
  AWAITING_APPROVAL never continues: its session was settled when it parked.
  A resume claimed more than `PAUSED_SESSION_RESUME_WINDOW_MS` (an hour inside
  the hold) after the pause settles the session itself and fails
  `managed_agents_reconnect_resumed_too_late`; one that finds the session
  already settled fails `_session_settled_while_paused`. The resume and the
  reconciliation decide from the same instant an hour apart, so neither
  continues a session the other is deleting. Do not measure the hold from the
  session's creation: a resume carries a session across segments.
- **An operator's Abort of a run no worker drives settles its session**
  (`settleAbortedRunSessions` in `usecases/managed-agents-cleanup.ts`): after
  the Abort's transaction commits, by recorded id, through the clean-up's own
  `deleteSession`, under a 15 s deadline; recorded KEPT where the connection
  keeps sessions, and `SESSION_DELETE_FAILED` (so the failed-delete retry takes
  it) when it cannot finish. A RUNNING run's engine settles its own.
- **A kill engaged while a run is PAUSED does not delete its session.** No
  engine executes a PAUSED run, and the kill is read where a run executes: a
  resume reads it first and settles the run, leaving the session to the next
  reconciliation pass (the run has then ended), and the hold or an Abort bound
  it otherwise. A RETIRED agent's PAUSED run is never held: it can never be
  resumed, so the next pass settles its session.
- **The first MODEL_CALL of a reconnected segment** carries
  `reconnectedToSession` and `reconnectedAfterEventId` (the last history event
  the reconnect read). No new session lifecycle value is written: the
  reconciliation's abandoned rule counts a session's lifecycles.

**Hosting in Inflect's own Anthropic organisation is switched on and off by
ONE source constant** (Step 6b, #4172, built it; Step 6c switched it on; shape
MA-C1; `src/lib/agentic/managed-agents/hosted-activation.ts`).
`HOSTED_MANAGED_AGENTS_ACTIVE` is a plain `true` in a module that imports
nothing: the sub-processor activation of Anthropic (g), set on 2026-12-26 in a
commit of its own after the 6a notice (#5842, issued 2026-11-24) closed its
window on 2026-12-24 with no sustained objection. Setting it back to `false`, in
a commit of its own, is the rollback. Never an env variable, a template or a
tenant setting, and nothing in `src/` writes it
(`tests/guards/hosted-managed-agents-activation.test.ts`, which pins the
value, so the rollback moves that expectation with it). Tests reach the other
branch only through a `jest.mock` getter on that leaf module.

**Inflect's workspace key has one reader, and it asks the constant first.**
`inflectHostedWorkspace` (`managed-agents/workspace.ts`) returns
`HOSTED_NOT_ACTIVE` before it reads `AGENT_MANAGED_AGENTS_HOSTED_WORKSPACE_ID`
or `_API_KEY`; no other file in `src/` but `env.ts` names either variable (the
guard reads the source for both). Every client is still built by
`managedAgentsClientFor` with its allowlist: never add a second constructor
for the hosted key.

**One resolution decides the workspace** (`resolveManagedAgentsWorkspace`; the
settings read `readManagedAgentsWorkspaceState`, key-free, applies the same
rules). The tenant's own connection wins, and an ambiguous or unreadable one
REFUSES, never falls back to Inflect's workspace. Otherwise the hosted terms in
a fixed order, the first that fails named: `HOSTED_NOT_ACTIVE`,
`HOSTED_NOT_CONFIGURED`, `HOSTED_NOT_OPTED_IN`, `HOSTED_LOCAL_ONLY`,
`HOSTED_NOT_ENTITLED`. The driver, provisioning and the engine setting all ask
it; do not read `readWorkspaceConnection` directly for a run again. A hosted
workspace is recorded under the fixed connection id `inflect-hosted`
(`INFLECT_HOSTED_CONNECTION_ID`; no `IntegrationConnection` row, and a
migration CHECK names it), never keeps sessions (decision 4 is MA-C2's only),
and the ledger's `SESSION_CREATED` and every `MODEL_CALL` step record
`workspaceKind` / `workspace`.

**The hosted opt-in has one writer, an owner in person**
(`usecases/hosted-managed-agents-opt-in.ts`,
`TenantSecuritySettings.hostedManagedAgentsOptIn`). Its route carries a literal
`requirePermission('admin.tenant_lifecycle')`; the usecase asks the key again
and refuses an API key, an agent and any non-USER actor type (a job), audits
every change (`HOSTED_MANAGED_AGENTS_OPT_IN_CHANGED`), refuses an opt-in that
cannot be honoured (`HOSTED_NOT_OFFERED`, `_NOT_ENTITLED`, `_LOCAL_ONLY`), and
always allows an opt-out, which runs Step 5c's clean-up as a
`CONNECTION_REMOVED` record under `inflect-hosted` (so a later re-opt-in treats
the old provisions as archived). The Admin → AI features section renders
nothing until hosting is offered.

**Hosted capacity is two source constants, and a run over one is REFUSED,
not held** (`managed-agents/hosted-capacity.ts`: 1 per tenant, 2 per
deployment, below the Environments API's five concurrent requests shared by
production and staging). `claimHostedSlot` calls the SECURITY DEFINER function
`hosted_managed_agents_claim_slot`, which counts hosted runs RUNNING with a
live run lease (#5900) across every tenant under one advisory lock and sets
`WorkflowRun.hostedManagedAgents`; a run without a lease is
`HOSTED_RUN_NOT_LEASED`. Never re-enqueue a refused segment to make it wait:
#5900 names each segment's job, and BullMQ drops the duplicate.

**A purge of Inflect's own workspace is RETRIED; a customer's is not.**
Decision 7 forbids keeping the CUSTOMER's key; Inflect's key is deployment
configuration that no purge destroys, so `cleanUpManagedAgentsBeforePurge`
writes an unfinished `inflect-hosted` record `OPEN` (never
`PURGED_KEY_DESTROYED_UNFINISHED`; two CHECKs hold both halves), and the retry
works from the record's own `pendingSessionIds` / `pendingAgentIds` because the
tenant's provisions are gone. The reconciliation enumerates hosted tenants from
`AgentProfileProvision`, and a DSAR erasure skips the hosted workspace (no
kept sessions). While the constant is false a hosted record cannot be opened:
it stays `OPEN` (`HOSTED_NOT_ACTIVE`) and ends `ABANDONED` after 30 days.

**Hosted runs sit behind the plan entitlement `hostedManagedAgents`**
(`GatedFeature` in `src/lib/billing/entitlements.ts`), which ENTERPRISE
includes and FREE, TRIAL and PRO do not (owner decision, 2026-12-26, its own
commit in `PLAN_FEATURES`). A self-hosted workspace resolves to ENTERPRISE, so
on a deployment without `STRIPE_SECRET_KEY` the bars left are the Owner's
opt-in in person and the deployment's hosted workspace pair. A hosted run's usage is recorded per tenant
through `WorkflowRun.hostedManagedAgents` with the run's `costTokens` and its
span-derived `MODEL_CALL` steps.

**A hosted session's time is recorded per tenant, and unknown is never zero**
(#4173, owner decision 4 of 2026-11-25; `managed-agents/session-usage.ts`).
The figure is the session's `usage.active_seconds`, which the SDK names as what
its runtime is priced on (not `stats.active_seconds`, which sums threads). The
settle's own status poll reads it, and `meterHostedSession` records it BEFORE
the delete and never throws. `WorkflowRun.hostedSessionsUnmetered` counts a
hosted session up at its `SESSION_CREATED` step and down when its usage is
read; `hostedSessionSeconds` sums what was read and stays NULL until something
is. So a failed read, a session still running and one a dead worker left all
read as unknown. Only a `HOSTED` route meters, both writes ask
`"hostedManagedAgents" = true`, and a CHECK refuses either column on any other
run: a tenant's own workspace bills the tenant. Do not write 0 for "not read",
and do not meter from `stats`.

**Connecting a workspace's own Anthropic workspace cleans up what Inflect
hosted for it, and withdraws the opt-in** (#4173, owner decision 3 of
2026-11-25; `usecases/hosted-managed-agents-own-workspace.ts`). After an
enabled `anthropic-workspace` save commits, and only while hosted records exist
that no DONE hosted clean-up covers (the opt-in, an OPEN hosted record, or a
hosted provision or run newer than the last DONE record's `coversUntil`), it
opens Step 5c's `CONNECTION_REMOVED` record under `inflect-hosted`: recorded ids
only, retried by data-lifecycle, `HOSTED_NOT_ACTIVE` and no request while the
constant is false. The opt-in goes off through `withdrawHostedOptInOnOwnWorkspace`
in the opt-in's one-writer file, which can only turn it off and is audited with
`cause: OWN_WORKSPACE_CONNECTED`, so that removing the own connection later never
moves runs to Inflect's workspace without an owner opting in again. Never fail
the save on it, and do not widen the trigger to every save: a re-archive is not
known to be done.

### Inflect Business module boundaries

CRM and ERP are modules beside the legacy code (GRC, Audit, Platform), and each
must run alone. `docs/inflect-business/ownership-map.json` owns every route,
job, schema file, role and side door (P00, #6347). A file belongs to a module
when a segment of its path is `crm` / `erp` or starts `crm-` / `erp-`
(`eslint-rules/module-boundaries.js`, the ONE rule every check reads); any
other file is legacy, so misplaced module code can reach neither a module's
internals nor its tables. Seven checks hold the line, none with an allowlist
beyond the two empty, reviewed grant lists and the task look-alikes:

- **Imports** (`local/module-boundaries`): another module only through its
  contract (`src/lib/modules/<m>/contract.ts` or `contract/**`); a contract
  imports none of its own internals; legacy code imports no module code but
  through `SEAMS` (the registry reading manifests, the tool registry reading
  each module's `agent-tools.ts`); a module imports from `src/app-layer/` only
  `PLATFORM_APP_LAYER`, never a GRC or Audit usecase; a module loads no model
  or agent SDK (`AGENT_PACKAGES`) and takes from `src/lib/agentic`,
  `src/lib/mcp` and `src/lib/ai` only `import type` from
  `src/lib/mcp/tools/types`, in `src/lib/modules/<m>/agent-tools.ts`
  (`AGENT_ENGINE_SEAMS`).
- **Data** (`tests/guardrails/module-data-access.test.ts`): module code reads
  and writes its own and Platform models, reads a model shared with it through
  the delegate only (never a write, never raw SQL); legacy code touches no CRM
  or ERP model. Ownership is the map's `schemaFiles` + `modelOverrides`, so a
  new `crm.prisma` is judged the moment it is registered.
- **Relations and placement** (`module-schema-relations`,
  `module-route-placement`): no foreign key between CRM and ERP or from legacy
  into a module, none by cascade into a shared GRC/Audit model; a route's path
  and its owner agree; a schema file is named for its module; a module job is
  named `crm-…` / `erp-…`.
- **The task engine is the glue** (`module-task-engine`; owner decision
  2026-12-13): `tasks.prisma`, every `tasks` route and every `task-…` job are
  PLATFORM, so every module, current and future, reaches them. No model or
  enum outside `tasks.prisma` is a task of its own (a name that says task, or
  a due date plus an assignee); a module's work items are Tasks, attached to
  its records through `TaskLink` and the task usecases (which every module may
  import), never a key from a module model into a task table and never a
  delegate call or raw SQL on one. The engine grows no new key into a domain
  model either. The legacy look-alikes are listed with reasons and only shrink.
- **One admin console** (`module-admin-console`; U24, owner decision
  2026-12-13): the console and the Platform settings it names (members, roles,
  sign-in, keys, security, notifications, integrations, billing, workspace
  settings, AI) are PLATFORM. A module's settings are a section at
  `admin/crm…` / `admin/erp…`, never a `settings`, `admin` or `config`
  segment under the module's own pages, and never nested under another console
  root (`admin/modules` is OWNER-only by its route rule, and a nested section
  inherits that by prefix). The organization's module grants (U26) are
  PLATFORM when P02 adds them. Since P04.2b the module gate holds a section
  like the module's root: `classifyModulePath` reads `admin/<root>` and
  `admin/<root>-…` in the workspace tree as `kind: 'module'` with
  `adminSection: true` (`moduleOfAdminSection`), so the edge, the context
  builders and the `(app)` layout refuse it where the workspace does not hold
  the module, explicit mode admits it to that gate, and legacy profiles are
  REFUSE in the baseline. `moduleOfPathname` stays the module's PAGES only
  (the shell keeps the console's navigation in a section); ask
  `moduleOwningPathname` for "does this path need the grant". A section is
  declared in the manifest (`adminPages`, `adminApis`, held equal to disk by
  the registry test), owned by its module in the map (`api:admin/crm`), and
  each route carries a literal `requirePermission` of a key of its own module
  with a rule in `route-permissions.ts`. The console's own role gate still
  applies at the edge (OWNER and ADMIN), so a custom role carrying a module
  key on a non-admin membership does not open a section. A section's page
  (P04.2c) sits under `(app)/admin/<root>/`, its layout asks
  `modulePageRefusalTarget` (the grant) and the page `gateAdminPage` with a
  row in `ADMIN_PAGE_REQUIREMENTS` naming the module's key. The admin landing
  links a section only through the manifest's `adminNavigation` (each entry
  one of its `adminPages`, behind one of its own keys), read by
  `moduleAdminSections` (`src/lib/modules/admin-sections.ts`): a section
  titled by the module's name, shown only where the workspace holds the
  module and the person holds the entry's key. Never hand-write a module
  pill into the landing's legacy sections.
- **One agentic engine** (`module-agent-engine`; U25): runs, the proposal
  queue, the AI settings, the organization's engine switches and the engine
  jobs are PLATFORM; the full register (`agents`, `admin/agents`) stays GRC,
  since module users get the lightweight builder (P11), not the register. No
  module model, enum, job or route is agent machinery of its own (a name that
  says LLM, prompt, embedding, copilot, MCP, A2A, an agent's run, profile,
  tool or session, a model or tool call; "agent" alone never matches), and
  module code touches no `agentic.prisma` table, nor `AiDecisionLog` or
  `AgentActionReceipt`, whatever the map says their owner is.
  The lightweight builder (P11.3c) is `admin/agent-builder`, a PLATFORM root
  beside `admin/agents` (`usecases/agent-builder.ts`, every route a literal
  `requirePermission('admin.agent_registry')`, behind `AGENT_PROFILES`). It is
  not a second register: building calls the register's own usecases in
  order (`registerAgentInTx`, `grantAgentTool`, `createAgentProfile`,
  `submitAgentProfileVersion`), and approval, Test run, risk assessment and
  switch-on are the register's acts, four-eyes included. It offers only the
  held modules' agent tools (`builderToolsFor`, from
  `MCP_MODULE_READ_TOOL_NAMES`) and templates (each module's
  `src/lib/modules/<m>/agent-templates.ts`, read through
  `src/lib/modules/agent-templates.ts`, a SEAM), and it derives the
  register's answers (autonomy, data scope) from the tools, never from the
  caller; the EU AI Act questionnaire is the person's, all four answers. It
  shows and acts on only agents whose whole authority is module tools
  (`isBuilderAgent`); any other agent is a 404 (`AGENT_NOT_IN_BUILDER`) and no
  register act is called. Refusals are literal sentences at their throws, so
  the error dictionary carries their Bulgarian. A same-name build is refused
  under a per-workspace advisory lock (`AGENT_NAME_IN_USE`), so a second click
  makes no second agent.
- **Explicit module policy** (P02.1b): an organization in `EXPLICIT` mode
  (`Organization.modulePolicy`, one-way, set by the platform operator only
  while it has no workspace) reaches the Platform surfaces and the modules it
  holds, nothing of GRC or Audit, asked after the module gate and before the
  edition at the edge (claim `modules: 'EXPLICIT'`), in the three context
  builders and in the `(app)` layout. The allowlists in
  `src/lib/modules/policy.ts` are held equal to the map's `PLATFORM` roots
  (`tests/unit/module-policy.test.ts`); a new Platform root is decided there.
  A Platform surface that names a GRC record kind, permission domain, provider
  or job asks `module-policy-surface.server.ts` (a screen, `useOffersPage`, over
  the list the server computed), never a copied list; `legacy-surfaces.ts` maps
  each kind to its page, and a new kind is classified there.
- **A module's task is seen only where the module is held** (P02.2a, U23).
  `Task.sourceModule` (`GrantedModule`, NULL = the legacy product's) is set at
  creation and frozen by trigger; the RESTRICTIVE row policy
  `module_visibility` on `Task` and its three children shows a module's rows,
  and admits writing them, only when `app.held_modules` lists the module.
  `runInTenantContext` / `runInTenantReadContext` bind it from
  `RequestContext.heldModules` (`heldModulesSetting` in
  `src/lib/modules/gate.ts`), which `getTenantCtx`, `getLegacyCtx` and
  `finaliseApiKeyAuth` fill from `readHeldModules`, and the list and dashboard
  caches key on it. A context without it holds nothing: never default it to
  every module, and never read module tasks through the owning client to get
  round the policy. Since P05.1a the binding is the held modules the PERSON
  may read (`modulesReadableBy`: CRM needs `crm.view`, ERP either desk's view
  key, `erp_accounting.view` or `erp_inventory.view`; `MODULE_ROW_READ_KEYS`
  names each module's keys), so an auditor in a CRM workspace, or an API key
  without `crm:read`, sees no CRM task in any list, route or tool. A module
  task on a record private to its owner names that person in
  `Task.visibleToUserId` (only a module task may, CHECK), and the RESTRICTIVE
  `task_visible_to` hides it, and its children, from everybody else, the
  OWNER included, against `app.user_id`, which both contexts bind; a
  transaction naming no person sees none. A module task for a GROUP names an
  audience from a closed list in `Task.visibleToAudience` (P22;
  `src/lib/modules/task-audiences.ts` and a CHECK hold the same list), and the
  RESTRICTIVE `task_audience` hides it, and its children, from everybody whose
  `app.task_audiences` does not name it; an API key and an agent belong to
  none. A cached task read keys on the person and their audiences whenever a
  module is readable (`taskRowScopeKey`), and so does
  every cached payload carrying task rows or counts: the task, control and
  risk lists, an aggregate depending on `task` (`rowScope`; its `scopeKey`
  stays the bare tenant id, which names the counters writes bump) and every
  `cachedSsrPayload` page (`scope`). A cache hit skips RLS and the usecase's
  assertion, so both helpers also require `authorize`, run before the cache
  is read: the assertions the usecases behind `compute` make
  (`tests/guards/cached-reads-ask-for-every-reader.test.ts`,
  `docs/response-caching.md`). `TaskLinkEntityType` holds `ACCOUNT` and `DEAL`
  for CRM's own writer, and `PURCHASE_ORDER`, `STOCK_EXCEPTION` and
  `REORDER_PROPOSAL` for ERP's (P25.1a): the generic link path and its schema
  refuse all five.
- **A module's keys and agent tools follow the module** (P02.2b, U25). A
  permission domain named for a module (`erp`, `erp_…`, `crm`, `crm_…`;
  `moduleOfPermissionDomain` in `src/lib/permissions.ts`) holds only that
  module's keys, both ways (`tests/unit/module-permission-keys.test.ts`), and
  `withHeldModules` switches every one of them off where the workspace does not
  hold the module, AFTER the role and the restricted grant
  (`resolveTenantContext`, `finaliseApiKeyAuth`), so `requirePermission` needs
  no module branch. A module's agent tools live in
  `src/lib/modules/<root>/agent-tools.ts`, are joined to the registry only for
  a held module (`moduleReadToolsFor`), and each names a key of its own module.
  Never give a module key to a legacy domain or a legacy key to a module
  domain: the mask reads the domain name, nothing else.
  CRM's first tools (P11.3c) are `crm_get_sales_metrics`,
  `crm_list_sales_metric_records` and `crm_list_deals`: each the read a seller
  makes on a CRM screen, through that screen's usecase (so a private account is
  its owner's alone, an agent's key included), under `crm.view` and the key
  scope `crm:read`, with strict arguments. Their names are copied, by module,
  into the leaf catalogue (`MCP_MODULE_READ_TOOL_NAMES` in
  `src/lib/mcp/tool-catalogue.ts`, held equal to each module's list by
  `mcp-tools-use-shared-authz`), so a tool can be granted to an agent and
  named on its policy card. They are NOT in `MCP_READ_TOOL_NAMES`, which the
  auditor's remit reads. `grantAgentTool` refuses a module's tool where the
  workspace does not hold the module (400 `MODULE_NOT_HELD`), and the Tools
  tab offers one only where it does; a grant row left after a module goes
  still resolves nothing, because the registry offers the tool only for a
  held module.
  Customers, contacts and orders are five more, a signed-in person's assistant's
  alone (`MCP_MODULE_PERSON_TOOL_NAMES`), over narrow reads of their own
  (`usecases/crm/assistant-reads.ts`). A contact's e-mail address and telephone
  number never enter a tool result (owner decision, 2026-12-30): the model is
  told whether one is on record, and the card under the answer reads them in the
  browser. Never return either from a tool.
  A module PROPOSES through the one proposal queue (P11.3c3), never a queue
  of its own: kind `MODULE`, with the row naming `sourceModule` and
  `moduleAction` (CHECK-paired, frozen by trigger). A module declares its
  actions in `src/lib/modules/<root>/agent-proposals.ts` (read through the
  registry `src/lib/modules/agent-proposals.ts`, a seam): a strict item
  schema, `prepare` (reads what the item names as the proposer may see it; a
  private record is refused), a strict stored schema, the reviewer's fields
  and `apply`, which runs the module's own usecase AS THE APPROVER, keyed by
  the proposal so a retry opens one record. The tool name and key are copied
  into the leaf catalogues (`MCP_MODULE_PROPOSE_TOOL_NAMES`,
  `module-proposal-catalogue.ts`). Every queue read filters by
  `visibleProposalWhere` (the modules the reader may read), so a module's
  proposal is hidden, unreadable and unapprovable where the workspace stops
  holding it; approval refuses edits, re-parses the stored payload, and asks
  the approver for the record's own key (`MODULE_PROPOSAL_APPROVER_NEEDS_KEY`).
  Rows about a record the module has closed to the reader (PM: a private
  project) are left out too, runs of agents as well as proposals: a new reader
  of either asks `usecases/module-record-visibility.ts` (Islestone 8.4c).
  `MODULE_PROPOSALS_IMPLEMENTED` in `proposal-kind-rollout.ts` is the brake,
  released since deploy 2 (P11.3c3b, its own commit): set back to false it
  refuses proposing and approving and withdraws the tools, from runs and from
  the agent builder, while every reader keeps reading the rows. CRM's first
  action is `crm_propose_task` (key `crm.accounts_manage`, scope `crm:read`).
  The agent builder offers a held module's propose tools beside its read tools
  (`builderToolsFor`, each with its `capability`), derives autonomy 2 for
  them, and a version naming only propose tools runs no Test run
  (`profileNamesNoReadTool`).
- **A module's background work follows the module** (P02.3; contract D16).
  A job named `crm-…` / `erp-…` runs only for a workspace that holds the module
  WHEN IT RUNS: the executor registry asks `readModuleJobAdmission` first and
  pauses it otherwise (`pausedFor`, success, no retry; a payload naming no
  workspace is `NO_TENANT`; a failed read is a failed run). Job contexts read
  the workspace's modules when built (`buildTenantSystemJobContext`, the
  member and initiator resolvers, the automation rule's actor); a context
  built without that read holds none. A read of `Task` or a child through the
  owning client (by name, or a parameter or alias typed `PrismaClient`) names
  `sourceModule` in its argument, as a where term or a selected column filtered
  by `keepRowsOfHeldModules`, held by
  `tests/guards/task-engine-owning-client-reads-name-the-module.test.ts` with no
  allowlist. No session carries an entitlement, so nothing needs invalidating
  when one changes.
- **A module's event goes through its transactional outbox** (P02.3b; D16).
  `appendModuleEvent` (`src/app-layer/automation/module-outbox.ts`) writes a
  `ModuleOutboxEvent` with the caller's transaction client, beside the change
  and its audit row, naming a consumer job of the SAME module (a CHECK) and
  only for a context holding the module (the row policy). The every-minute
  `module-outbox-dispatch` publishes committed rows once (`FOR UPDATE SKIP
  LOCKED`, job id `module-event-<id>`), only while the workspace holds the
  module, and stamps the rest held back for good (`MODULE_NOT_HELD`,
  `UNKNOWN_JOB`); a consumer applies an event once by stamping it with
  `consumeModuleEventInTx` in its own effect's transaction. Every event and
  every registry decision records `MODULE_POLICY_REVISION`; raise it in the
  change that alters what a grant, an opt-out or a module key admits, and an
  older worker then leaves newer work alone (`NEWER_POLICY`, retried). Never
  publish a held-back event, and never re-publish a stale one: whether its
  effect happened is the consumer's to say. Every event follows a contract
  its module publishes (microservice enabler E1, D16/D17): a dotted name and a
  version in `src/lib/modules/<m>/events.ts`, naming its consumer and the
  records it may carry; `appendModuleEvent` refuses an undeclared one and
  records the name and version on the row (CHECK `…_contract_shape`, frozen by
  the one-way trigger), and a dispatcher that does not know a row's contract
  at its version leaves it (`deferred_newer_contract`). A new event is a new
  contract, a changed payload a raised version, and
  `docs/inflect-business/module-events.asyncapi.json` is regenerated with
  `UPDATE_MODULE_EVENTS_ASYNCAPI=1`. Each Platform or shared table a module's
  code reaches directly is listed with its reason in
  `docs/inflect-business/module-shared-tables.json`
  (`tests/guardrails/module-shared-table-census.test.ts`, E2): a new reach is
  a reviewed entry, the inventory a split would turn into calls.
- **Legacy work about a module's record asks again when it acts** (P02.H).
  `executeAction` reads a task's `sourceModule` before any automation action
  (every dispatcher comes through it) and refuses with `MODULE_NOT_HELD` where
  the workspace no longer holds the module; an email about a module's task
  names it in `NotificationOutbox.sourceModules`, and `processOutbox` settles
  it FAILED instead of sending it; a bell about one names it in
  `Notification.sourceModule`, and the bell list leaves it out while the
  module is not held. A new legacy side effect that can act or show later
  about a module's record names the module and asks the same way.
- **The bell's read and done times, and the module's types** (Islestone P9,
  owner decisions 812 and 842). `Notification.readAt` follows `read` by the
  trigger `notification_read_at_follows_read` for every writer (CHECK
  `Notification_read_at_with_read`), so never set one without the other in raw
  SQL; `archivedAt` is the Inbox's Done, and the bell (`listMine`) lists no row
  that has it. The PM module's types are `PM_`-prefixed values of Platform's
  `NotificationType` and `EmailNotificationType`. Since A12b the module's one
  bell writer (`src/app-layer/notifications/pm/bells.ts`) writes the bells, and
  nothing else does: `tests/guards/pm-notification-types-writers.test.ts` holds
  which files may name a type, that only that one creates the rows, and that it
  asks each person's own choice under the workspace's mute list (A12e). A new
  module's types take its own prefix.
- **The Islestone module's gate** (PM; module map, F1). Every PM usecase calls
  `pmGate` or `assertPm(ctx, [domain, action])` first
  (`src/app-layer/usecases/pm/policy.ts`): the workspace holds PM (404
  otherwise), then one key of the module's domains, which come from the role
  in the module, never an inflect role; a refusal writes `AUTHZ_DENIED`
  (`PM_<DOMAIN>_<ACTION>_REQUIRED`). A rail entry may name a heading
  (`sectionKey`) and a key (`permission`); the rail hides what the person
  cannot open, and the gate still decides. Client code reads the held modules
  through `heldModulesKey`, never by naming roots.
- **CRM's records** (P03.1a, `prisma/schema/crm.prisma`,
  `src/app-layer/usecases/crm/`). Every usecase asks `crmGate` /
  `assertCrm` first (the module gate, then one `crm.*` key; a WHO refusal
  writes `AUTHZ_DENIED`). A PRIVATE account or person is its owner's alone:
  every read, list and suggestion takes `visibleRecordWhere` /
  `visiblePersonWhere`, and an unseen record is a 404, never named. Who sees a
  TEAM account or person, and who owns it, is changed only by its owner or a
  `crm.team_manage` holder (`assertMayPlaceRecord`, 403 `CRM_RECORD_NOT_YOURS`;
  a record nobody owns is the manager's to give), and an account stays the
  team's while an open deal there is not the caller's own (409
  `CRM_ACCOUNT_HAS_OTHERS_DEALS`); its other fields stay any
  `crm.accounts_manage` holder's. A lead is
  its owner's, all leads a `crm.team_manage` holder's. Conversion claims the
  lead by a version bump FIRST, so a replay or a concurrent loser returns the
  first result; the database keeps one `LEAD_CONVERTED` per lead (partial
  unique) and a converted lead converted (trigger). A verified identifier is
  unique per workspace, kind and jurisdiction (partial unique), never across
  workspaces. The encrypted contact columns are named `emailAddress` /
  `phoneNumber` / `enquiry`, never a name other models use in plaintext
  (`email`, `phone`, `message`): a manifest field NAME is encrypted on every
  model outside the manifest, so listing `email` would have encrypted
  `User.email`. Their hashes are
  `hashForLookup('crm:email:' + v)`, a domain no sign-in lookup computes. The
  timeline is append-only (trigger admits only a key-rotation re-wrap of a
  note; `app_user` has no DELETE).
- **CRM's intake forms and consent** (P03.1b, `usecases/crm/intake-*.ts`,
  `usecases/crm/consent.ts`, `lib/crm/`). The public endpoint
  `/api/crm-intake/:publicId` (in `PUBLIC_API_REGEXES`, its own IP limits)
  takes the workspace, version, source and assignment from the FORM, never
  from the body, which is strict at every level. It is the one usecase on
  the global client (`intake-public.ts` in `no-direct-prisma`'s allowlist):
  it reads the form by its unguessable `publicId`, refuses (one 404) a form
  not published or a workspace not holding CRM, then works in that
  workspace's own context. A submission key is held under an advisory lock:
  the same key and body returns the first result, another body under it is
  409 `CRM_INTAKE_KEY_REUSED`; a second lock per contact hash makes
  concurrent enquiries from one person reach ONE open lead (same address or
  number AND same name key; a shared mailbox under another name is a new
  lead). A new lead goes to the first listed assignee who can still work
  leads, else to the review queue (no owner). Consent is a history per
  contact point (keyed hash) and purpose in `CrmConsentEvent`, never a flag
  on a person: any applicable withdrawal outranks every grant, earlier or
  later (`consentEligibility`; a `*` withdrawal covers every purpose), because
  a public form does not show that its sender holds the address: a form sent
  in after a withdrawal is recorded as evidence and makes nothing eligible.
  One database read returns the deciding fact (`readDecidingConsentFacts`),
  and every other reader orders as it does, the sink's record included. A grant
  exists only from a form, with the version and a hash of the words agreed
  to (CHECK `CrmConsentEvent_grant_evidence`), so an import, a seller or a
  merge can withdraw and never grant. Versions, submissions and consent are
  written once (trigger `crm_written_once`; no DELETE for `app_user`). The
  route is CRM's though it sits outside `crm/`: the baseline helper reads
  its usecase's module check (`moduleSelfGateOf`), so legacy profiles REFUSE.
- **CRM's seller API and search** (P03.2a, `src/app/api/t/[tenantSlug]/crm/`,
  `schemas/crm/seller.schemas.ts`, `usecases/crm/search.ts`). Every route is
  a literal `requirePermission('crm.<key>', …)`, so a workspace without CRM
  is a 404 before the key is read, and a body is strict: a `tenantId`,
  `createdByUserId` or `source` in it is a 400, never ignored. The manifest's
  `apis` lists every template on disk. A seller's lead takes an idempotency
  key (body `submissionKey`, else the `Idempotency-Key` header): a replay by
  the same person with the same input returns the first lead (200), any
  other input or person under the key is 409 `CRM_LEAD_KEY_REUSED`
  (`assertSameLeadReplay`), so a key never reveals another seller's lead.
  `searchCrm` is CRM's own search, asked through `assertCrm(…,'view')` and
  the same visibility wheres as the lists (a private record is its owner's
  alone, an OWNER included): names by `contains` on the folded keys (any
  case, any script, accents folded), an address or number only WHOLE by its
  keyed hash (never partial, and no contact detail or hash is returned), a
  company number only exactly, per workspace. Each type reads one past its
  cap and says `truncated`. Deals are found by their own title. The command
  palette asks it as a module's search provider (`crm.search.quick`,
  `src/lib/search/module-search.ts`, #6957), and only for a person holding
  `crm.view` (`MODULE_SEARCH_PERMISSION`): a refused request writes an
  `AUTHZ_DENIED` row for every search they type. A module that joins the
  palette names its keys there (any one is enough).
- **CRM's screens** (P03.2b, `src/app/t/[tenantSlug]/(app)/crm/`). The
  P01.3 synthetic accounts are gone: the home, the lead inbox, the customer
  list, the lead page, the account profile (People, Timeline, Deals,
  Documents), the person page and CRM search read the real records through
  the usecases the API uses, and a page computes an edit affordance as the
  usecase decides it (a PRIVATE record is its owner's alone). A list's first
  page is read on the server for the URL's filters, and the browser then
  reads the API with the SAME path (`accountListPath` / `leadListPath`), so
  a filter in the URL is the server's query, never a client-side filter. The
  home's counts are `getCrmOverview`, under the lists' visibility wheres; the
  review queue is counted only for `crm.team_manage` and is `null`, never 0,
  for anybody else. Conversion chooses a VERIFIED company-number match by
  default (`defaultAccountChoice`) and lists name, address and number matches
  as suggestions it never chooses. Deals and Documents are empty states
  until P04. The screens' value lists mirror the server's enums
  (`tests/unit/crm/screen-value-lists.test.ts`); one form adds and edits each
  record kind, so each carries one primary.
- **CRM's CSV import** (P03.3a, `src/lib/crm/import-{file,fields,rows}.ts`,
  `usecases/crm/import{s,-plan,-commit}.ts`). Staging takes `crm.import`
  and a stable import key: the same bytes, kind, source and reading under the
  key return the batch (`replayed`), anything else is 409
  `CRM_IMPORT_KEY_REUSED`. The file is read ONCE at staging (encoding by BOM,
  strict UTF-8, else windows-1251 by RUNS of high bytes, else 1252, with
  `encodingCertain: false`); cells live encrypted on `CrmImportRow`. Mapping
  is the dry run: `planCrmImport` plans every row with batched reads only
  (alias of the same source, then a VERIFIED identifier, or address AND name
  key; anything weaker is NEEDS_REVIEW; visibility wheres on every read, so a
  private record is never matched, suggested or named). A row's identity
  decision (`decideCrmImportRow`) is recorded once, with who and when; a
  SAME_AS_LINE row waits until its partner commits. Commit is chunked, takes
  the batch lock then the source lock, and is idempotent by row status, so a
  retry or two requests at once create each record once; an alias written by
  an earlier row wins over a CREATE plan. A match never overwrites a field:
  it adds identifiers (unverified), links and aliases. An import writes no
  GRANTED consent, ever: an opt-out cell records one `*` withdrawal
  (`IMPORTED_OPT_OUT`) unless the latest fact already is one, and an opt-out
  column whose header reads as consent is refused
  (`CRM_IMPORT_CONSENT_COLUMN`). Every effect is a `CrmImportJournalEntry`
  (one-way, no DELETE for `app_user`); reversal pauses the batch, undoes
  links, identifiers and aliases newest first, then deletes a created record
  only where its version, links, identifiers, aliases, converted leads and
  timeline are still the batch's own (`changedCreatedRecords`), keeps the
  rest as KEPT_CHANGED for review, and never undoes a withdrawal
  (KEPT_SUPPRESSION). Rejects export through `toCsv`, so a formula cell is
  neutralised. The routes (P03.3b) are under `crm/imports/`, each a literal
  `requirePermission('crm.import', …)` with a strict body
  (`schemas/crm/import.schemas.ts`); staging is multipart, one `file` and
  the known text fields once each, anything else or a declared length over
  the cap refused before the usecase. The screens (P03.3c) are
  `crm/imports` and `crm/imports/[importId]`, linked from the customer list
  for `crm.import` holders only; the upload dialog mints one import key per
  opening and keeps it across retries, and commit and reversal call their
  routes in a bounded loop until the batch leaves COMMITTING or REVERSING.
- **CRM's deal pipeline** (P04.1, `crm.prisma` `CrmPipeline` / `CrmStage` /
  `CrmDeal` / `CrmStageChange`, `usecases/crm/{pipelines,deals,deal-moves,deal-outcomes}.ts`).
  A deal's visibility is its account's (`visibleDealWhere`); working one takes
  `crm.deals_manage` and being its owner or a `crm.team_manage` holder
  (`assertMayWorkDeal`). Every workspace gets one default pipeline (partial
  unique, under an advisory lock) with New, Quote, Negotiation and ONE Won
  and ONE Lost outcome (partial unique per kind); only OPEN stages carry a
  position (CHECK), and a stage is retired, never deleted. Retiring a stage
  updates it FIRST (its row lock), then locks its deals `FOR UPDATE` and moves
  each with a MIGRATED change, or refuses `CRM_STAGE_HAS_DEALS` with no
  destination. `moveCrmDeal` takes `toStageId`, `expectedVersion` and a
  `commandId` (unique per workspace): the same command by the same person
  with the same input replays the first result, any other is 409
  `CRM_DEAL_COMMAND_REUSED`; a stale version is 409 `CRM_STALE_VERSION` with
  the latest deal in `details`. The move locks the destination stage
  `FOR SHARE`, bumps the version conditionally, writes the change, the
  timeline, the audit row and a `ModuleOutboxEvent` in one transaction. A
  move into another pipeline needs `transfer` (TRANSFERRED), LOST needs a
  reason code, leaving WON/LOST or correcting the latest move needs a note
  (`moveNote`, encrypted). The deal trigger holds `lostReason` iff LOST and
  `closedAt` iff not OPEN; the change CHECK holds the version chain
  (`toVersion = fromVersion + 1`); history is append-only. Amounts are `Int`
  minor units capped at 2,000,000,000 with an ISO currency (`lib/crm/money.ts`
  parses decimals by digits, never a float), and every total is per currency
  (`summarizeCrmPipeline`, BigInt sums, from the list's own where). Never make
  an amount `BigInt` or `Decimal`: the audit extension's `JSON.stringify` of a
  BigInt throws and the row is lost silently. `crm-deal-stage-changed`
  (`src/lib/modules/crm/jobs.ts`, a SEAM from the executor registry) makes a
  PROSPECT account a CUSTOMER when the deal is in WON when applied; it never
  demotes, never moves INACTIVE, and nothing reaches ERP. An import reversal
  keeps an account that has deals. The routes (P04.2a) are `crm/deals`,
  `crm/deals/[dealId]`, `crm/deals/[dealId]/moves`, `crm/pipelines` and
  `crm/reports/pipeline`, each a literal `requirePermission` with a strict
  body (`schemas/crm/deal.schemas.ts`). An amount is decimal TEXT, never a
  JSON number. A move takes `stageId`, `expectedVersion` and one command id
  (`commandId`, else the `Idempotency-Key` header; neither is a 400) and
  answers 201, or 200 for a replay. A transfer flag on a move that is not a
  transfer is refused, so the flag is part of what a retry repeats. The list
  and the report take the same filters (currency included), and the report
  answers its `filters` for the drill-down. Its `asOf` is answered only when
  no deal the caller may see changed since, because earlier amounts are not
  kept (409 `CRM_REPORT_HISTORY_UNAVAILABLE`, a time to come is a 400).
  Pipeline stage settings (P04.2b) are CRM's section of the admin console,
  under `/api/t/:slug/admin/crm/` (`schemas/crm/pipeline-settings.schemas.ts`):
  `pipelines` POST, `pipelines/[pipelineId]/stages` POST,
  `pipelines/[pipelineId]/stage-order` PUT, `stages/[stageId]` PATCH and
  `stages/[stageId]/retire` POST, each a literal
  `requirePermission('crm.team_manage', …)` with a strict body naming the
  pipeline version it read. Reading pipelines stays the seller API's.
  The page is `admin/crm` (P04.2c): one name dialog adds a pipeline, adds a
  stage and renames one; retiring asks a destination for the stage's deals
  (the previous open stage by default); a 409 `CRM_STALE_VERSION` reloads
  the pipelines and asks the person to make the change again, never retries
  it alone. Its client code that both surfaces need lives in `src/lib/crm/`
  (`send.ts`), because one route surface never imports another's.
  The board and the list (P04.3) are one page, `crm/deals`, reading ONE
  list (the same API pages, the same key) under one set of URL filters
  (owner, stage, expected close, outcome, currency, search; `view=list` and
  `deal=<id>` beside them), and the totals above them are the pipeline
  report for exactly those filters, per currency, EUR first, never
  converted: every deal on screen, the open pipeline and what was won. A
  column shows a total in every currency on screen, zero where it holds no
  deal. A move, by drag or by the card's Move menu (`role="menu"`, the
  keyboard path), is the move command alone: shown at once
  (`OPTIMISTIC_MOVES` in `use-deal-moves.ts`, the rollback switch), then
  laid over with the server's answer until the list reads the deal at that
  version; a stale refusal shows the deal as the server holds it
  (`details.latest`), and an unanswered move is sent again only by the
  person, under the SAME command id. A move needing a lost reason or a
  note opens the move dialog first; a correction sends `correctsChangeId`
  from the deal sheet. The totals are re-read after each answer, so a
  column total lags a move still on its way. A transfer between pipelines
  is the API's alone. The account's Deals tab reads `listCrmAccountDeals`
  under the same visibility.
- **A module task is written only by its module** (P05.1b, U23). The
  generic task usecases refuse a module task by name (409
  `MODULE_TASK_OWN_ROUTES`: edit, status, assign, delete, every bulk verb,
  links, comments, watchers, evidence (an upload naming the task included)
  and the checklist), through `refuseModuleTaskWrite` in
  `usecases/task-module.ts`, the Platform writer a module calls.
  `bindModuleTaskWriter` names the module for the transaction
  (`app.task_writer_module`, only for a held module and a person), and the
  RESTRICTIVE `module_task_writer_*` policies on `Task` and its three
  children admit an `app_user` write of a module row only under that name.
  A `FOR UPDATE` read applies the UPDATE policies, so it sees no module task
  without the writer: a caller that finds nothing asks
  `TaskRepository.moduleOfReadable` to refuse by name. `Task.version` and
  `dueVersion` are bumped by the trigger `task_versions_bump` (`dueVersion`
  only when the deadline moves). A date-only deadline is `dueOn` (a `date`)
  with `dueTimeZone`, due at the last instant of that local day; a timed one
  is `dueAt` with its zone (`src/lib/tasks/deadline.ts`). CRM's tasks are
  `usecases/crm/tasks.ts`: every command names the version it read (409
  `CRM_STALE_VERSION` with the latest task); a command that already happened
  replays its result, so two concurrent completions leave one
  `TASK_COMPLETED` fact (unique per task, version and kind on the account
  timeline); a create key is `Task.createKey` = `crm:<key>` with a
  fingerprint, replayed for the same input, 409 `CRM_TASK_KEY_REUSED`
  otherwise. A task on a private account is its owner's alone
  (`visibleToUserId`) and assigned only to them; making an account private
  hands its open tasks to the owner in the same transaction. Giving a task
  to somebody else takes `crm.team_manage`. Every module task write calls
  `moduleTasksChanged` (`usecases/task-module.ts`) AFTER it commits, which
  moves the task list cache version: the legacy list, the task metrics and
  MCP `list_tasks` are cached for a minute, and without it they showed a
  completed CRM task as overdue (P05.H). A new writer of a module task, or of
  anything that changes who sees one, calls it too. Private notes are
  `CrmPrivateNote`: encrypted, their author's alone (RESTRICTIVE
  `crm_private_note_author` against `app.user_id`, the OWNER included),
  never on the timeline, and no audit row carries the body; the import
  reversal learns only WHICH accounts carry one, through the SECURITY
  DEFINER `crm_accounts_with_private_notes`. The legacy due email and
  deadline digest skip module tasks (`sourceModule: null`), so a CRM task is reminded only by
  P05.3's per-due-version notices. The routes (P05.1c) are `crm/tasks`
  (GET list, POST create), `crm/tasks/[taskId]` (GET, PATCH title and
  description) and one POST per command (`start`, `complete`, `reopen`,
  `cancel`, `reassign`, `reschedule`), each a literal `requirePermission`
  with a strict body naming `expectedVersion`
  (`schemas/crm/task.schemas.ts`); a command already applied answers 200
  with `replayed: true`, a create takes `createKey` or the
  `Idempotency-Key` header (201, or 200 for a replay). Private notes are
  `crm/accounts/[accountId]/private-notes` and `crm/private-notes/[noteId]`,
  the account named by the path, never the body.
  The screens (P05.2) are `crm/tasks`: My day (due by the end of today in
  the workspace's zone, overdue included, and what was done today),
  overdue, open and done (a segmented view), for the person, the team,
  nobody or one colleague (the filter toolbar's `who`, mine when absent),
  as a list or a To do / In progress / Done board read from ONE list path
  (`tasksByColumn`, so a task is on the board exactly when it is in the
  list, under the same id). Every button is one command naming the version
  on screen, and the list, board and sheet read again after it. The
  account's Details tab shows `nextCrmAccountTask`, the earliest open task
  the reader may see.
- **A module task's reminder is written with the task** (P05.3, U23).
  `TaskReminder` is the notice outbox, one row per task, due version and
  channel (unique), written by `syncModuleTaskRemindersInTx`
  (`usecases/task-reminders.ts`) in the SAME transaction as every task
  command that can move it (create, deadline, assignee, status, reader), and
  planned by the pure `src/lib/tasks/reminder-schedule.ts`: an hour before a
  timed deadline, 09:00 local on an all-day one, in the assignee's zone
  (`UserNotificationPreference.timeZone`, Europe/Sofia by default) and moved
  out of their quiet hours. A change re-plans the row in place or settles it
  CANCELLED with its `outcome`, so a moved deadline leaves the old version
  cancelled and only the current one live. Only `IN_APP` is written (CHECK
  `TaskReminder_in_app_only`; email stays off), a SENT row is final
  (trigger), its module must be its task's (SECURITY DEFINER trigger), and it
  carries the task's row policies (`module_visibility`, the writer policies),
  with no DELETE for `app_user`. The every-minute `task-reminder-dispatch`
  takes due rows `FOR UPDATE SKIP LOCKED`, asks again AS THE RECIPIENT when
  it sends (module held, member, may read the module, may see the task,
  still the current due version and assignee, not closed, not past the
  deadline), re-points a row at a new assignee, and writes ONE bell
  (`dedupeKey` per task, version and channel), so a delayed duplicate job
  sends nothing twice. A row whose recipient has left, lost the module's
  read or cannot see the task goes to the task's current assignee, never to
  that recipient, and is declined only when the task has nobody
  (`handOnOrDecline`, P05.H): dropping it left the current person with no
  reminder for that due version. `TASK_REMINDER_DISPATCH_ACTIVE` is the
  brake, in the leaf module `src/lib/tasks/reminder-brake.ts` so a rehearsal
  can hold it without editing the dispatcher; the
  daily `task-reminder-rebuild` re-plans every open module task's row from
  its current version, which is the repair after a pause. A person sets
  their own zone and quiet hours (`notifications/task-reminders`, a person
  only, never a key), and CRM's My day follows that zone. Legacy tasks keep
  the daily due email. Owning-client declines run inside
  `runWithAuditContext` with the tenant, or the RLS tripwire logs them.
- **CRM's quotes** (P06.1, `crm.prisma` `CrmProduct` / `CrmQuoteSettings` /
  `CrmQuote` / `CrmQuoteRevision` / `CrmQuoteLine`, `src/lib/crm/quote-pricing.ts`,
  `usecases/crm/{quotes,quote-views,products,quote-settings}.ts`). A quote
  belongs to a deal and is seen and written as its deal is
  (`visibleDealWhere`, `assertMayWorkDeal`), only while the deal is OPEN. A
  REVISION is frozen at creation: a reprice is a NEW revision that
  supersedes the live one in the same transaction (one live revision per
  quote, partial unique), and a trigger admits only its status moving along
  the quote graph, never a total, a line, the buyer or the hash. Pricing is
  pure BigInt over decimal TEXT (never a float), each amount rounded once
  per line under the rule the revision names (`HALF_UP_PER_LINE/1`), totals
  the sums of the rounded lines; the rule is not finance-reviewed (U05). A
  product line copies its product's price as `listUnitPrice`, so a lowered
  price counts as a discount (`effectiveDiscountBp`, rounded up) and a later
  product edit moves no revision. The seller's legal details come from
  `CrmQuoteSettings` (409 `CRM_QUOTE_SELLER_MISSING` until named) and the
  buyer is snapshotted into the revision (`buyerJson`, a person column). The
  `contentHash` is SHA-256 of the canonical content (`quote-content.ts`), and
  every read re-prices the stored lines and recomputes it (`integrity`:
  VERIFIED, MISMATCH, RULE_UNKNOWN): P06.2's approval binds to that hash.
  Quote numbers are allocated under an advisory lock; opening takes a
  `createKey` (or `Idempotency-Key`) and a revision a `commandId`, each
  replayed for the same input and 409 otherwise. Expiry is read, not swept
  (`effectiveRevisionStatus`). An ACCEPTED revision is final, and its quote
  takes no new revision (usecase and trigger). Products and quote settings
  are CRM's admin section (`admin/crm/products`, `admin/crm/quote-settings`,
  `crm.team_manage`); the seller reads them at `crm/products` and
  `crm/quote-settings`.
- **CRM's quote approval** (P06.2, `CrmQuoteDecision`,
  `src/lib/crm/quote-approval.ts`, `usecases/crm/quote-decisions.ts`, route
  `crm/quote-revisions/[revisionId]/decisions`). A revision moves only by a
  recorded decision (SUBMIT, APPROVE, RETURN, PRESENT, ACCEPT, DECLINE and
  the server's own EXPIRE), each naming the revision's content hash, its
  from and to status and a workspace-unique command id; the revision trigger
  refuses a status move (supersession apart) that its newest decision does
  not name (`CRM_QUOTE_DECISION_REQUIRED`), and the decision trigger
  refuses another hash, another status, a step out of order, an approval by
  the author or the deal's owner, an acceptance of a revision that is not
  current, and any change after insert (a key-rotation re-wrap of its three
  encrypted columns apart). Within the workspace's limits
  (`CrmQuoteSettings.approvalDiscountBp`, a discount strictly ABOVE it needs
  approval; `approvalForCustomLines`; only a person changes either, a key is
  403 `CRM_QUOTE_LIMITS_NEED_A_PERSON`, and only a person adds a product or
  changes its price or currency, which the discount is measured against, a key
  is 403 `CRM_PRODUCT_PRICE_NEEDS_A_PERSON`) a SUBMIT goes straight to APPROVED;
  otherwise to PENDING_APPROVAL, refused at a PRIVATE account
  (`CRM_QUOTE_APPROVAL_NEEDS_TEAM_ACCOUNT`), where only `crm.quotes_approve`
  (OWNER and ADMIN by default, no API-key scope) approves or returns, and
  never a key, the author or the deal's owner. RETURN and DECLINE take a
  code from closed lists; ACCEPT takes how, when (not past now plus five
  minutes, not before the revision, not after its last valid day), who
  signed and the customer's reference (`signatoryName` is a person column;
  the note, signatory and reference are encrypted and in no audit row). A
  decision takes the quote row's lock and bumps its version, so a repricing
  from a stale page reloads and an acceptance and a repricing never both
  win; a live revision past its last valid day is stamped EXPIRED by the
  first decision that meets it (committed, then 409 `CRM_QUOTE_EXPIRED`).
  An acceptance moves no deal and creates no invoice.
  `CRM_QUOTE_PRESENTATION_ACTIVE` (`src/lib/crm/quote-brake.ts`) is the
  brake on PRESENT and ACCEPT. A read carries the decision panel
  (`quoteDecisionPanelInTx`): the approval need, the decisions and
  `canDecide`, computed as the usecase decides.
- **CRM's quote documents, customer links and presentation log** (P06.3a,
  `CrmQuoteDocument` / `CrmQuoteDocumentLink` / `CrmQuotePresentation`,
  `src/lib/crm/quote-document/`, `usecases/crm/quote-{documents,document-public,presentations}.ts`).
  A revision prints as a PDF in Bulgarian or English (pdfkit with an
  embedded Cyrillic font, `issuedAt` = the revision's `createdAt`, so the
  bytes are deterministic). A revision never approved prints as a
  watermarked DRAFT and is never stored; an approved one is an OFFER,
  rendered once per language, written to the object store OUTSIDE the
  transaction and recorded (a `FileRecord` and a `CrmQuoteDocument` naming
  its SHA-256, under an advisory lock per revision and language), and every
  later read serves those bytes after checking the file record and the
  bytes (409 `CRM_QUOTE_DOCUMENT_ALTERED`), so a product, settings or
  template change never alters what was offered. A document is written once
  and only for an approved revision (trigger). A customer link (`cql_…`,
  1 to 30 days) is made by a seller who may work the deal, to an APPROVED,
  PRESENTED or ACCEPTED revision that is current, while the brake is off;
  only its SHA-256 is kept, the token is shown once, and it is revoked once
  by its creator or a `crm.team_manage` holder. The public read
  `/api/crm-quote-document/:token` (in `PUBLIC_API_REGEXES`, its own IP
  limit) is the one CRM usecase on the global client besides intake: it
  reads the link by its hash, then works in the link's workspace AS ITS
  CREATOR (`resolveMemberContext`, `crm.view`, the deal's visibility), so a
  revoked or expired link, a workspace that stopped holding CRM, a creator
  who left or lost the read, a replaced revision or altered bytes all give
  the same 404. An open is counted by a conditional update the link trigger
  admits only on a live link (+1, stamped by the database) and audited as
  `system:crm-quote-document`. The presentation log records how and when a
  seller presented the revision (channel, time, whom, a note; the name is a
  person column and both are encrypted and in no audit row); its first
  entry on an APPROVED revision makes the PRESENT decision through
  `applyDecision`, in the same transaction. The brake pauses links and
  presentations and never the reading of what was stored. No email is sent
  and nothing is issued.
- **CRM's finance queue** (P06.3b, `CrmInvoiceIntent` /
  `CrmInvoiceIntentEvent`, `usecases/crm/invoice-intents.ts`, routes
  `crm/finance/intents…`). An accepted revision is offered to finance as an
  INVOICE INTENT, CRM.md's own model, one per workspace and revision (unique,
  under an advisory lock): a second offer, by anybody, or two at once, answer
  the one intent (`EXISTING`); P07's order path and batch preview extend it,
  never a parallel model. An offer takes 1 to 20 revision ids and answers one
  row per id, CREATED, EXISTING or EXCLUDED with a code (`NOT_ACCEPTED`,
  `INTEGRITY`, `ACCOUNT_PRIVATE`, `DEAL_LOST`, `NOT_YOURS`, and `NOT_FOUND`
  for anything out of sight, never named); it takes `crm.deals_manage` and
  being able to work the deal, stores the offer PDF in the asked language
  first, and names every stored document of the revision with its SHA-256.
  The trigger `crm_invoice_intent_guard` admits an intent only for an
  ACCEPTED revision, with that revision's quote, number, currency, amounts
  and hash, the quote's number and deal, the deal's account, the revision's
  own ACCEPT decision and only its own documents, and afterwards moves only
  the status, the hold reason and the version (one step at a time). Finance
  is `crm.finance_review` (OWNER and ADMIN by default, a person, never a key;
  `isCrmFinanceReviewer`), which reads the queue and every intent, also after
  its account is made private (the owner handed it over); anybody else reads
  an intent only where they see its deal. The detail's reconciliation
  re-prices the revision and compares the intent and every named PDF
  (`RECONCILED` / `NEEDS_REVIEW`). A seller who may work the deal, or
  finance, HOLDS a queued intent with a closed reason (`OTHER` needs a note;
  a CHECK holds the list); only finance RELEASES it. Both name the version
  read (409 `CRM_STALE_VERSION` with the latest) and a command id (replayed,
  or 409 `CRM_INVOICE_INTENT_COMMAND_REUSED`); the history is written once
  (trigger), its note encrypted and in no audit row. Nothing issues an
  invoice, sends a message or posts to a ledger, and the presentation brake
  does not stop the handoff (recovery routes errors to finance).
  ERP's answer (`usecases/crm/invoice-issued.ts`, job `crm-invoice-issued`)
  marks an intent nobody took LINKED with issuer `ERP`, once per ERP document
  (command id `erp-issued/<documentId>`, asked under the row lock); one handed
  off or linked goes IN_REVIEW (`ISSUED_BY_ERP`) whatever its figures, other
  figures HOLD a queued one, and a void is a VOIDED fact, also about its invoice
  waiting in review, which is then only dismissed (409
  `CRM_INVOICE_REVIEW_VOIDED`, and the link trigger). It never overwrites a reference or replays an answer
  missed while CRM was not held.
  An invoice ERP issued for an entry that could not take it (ISSUING, IN_REVIEW,
  held, or queued with other figures; owner decision 2026-12-31) is a
  `CrmInvoiceErpNotice` row beside it, one per ERP document, and while one is
  unsettled NOTHING ELSE ISSUES an invoice for the entry: a new attempt, a
  release from hold and a typed reference are 409 `CRM_INVOICE_ERP_ALSO_ISSUED`
  naming it (`assertNoOpenErpInvoice`, asked under the entry's row lock; the
  triggers `crm_invoice_{attempt,intent,link}_erp_notice` hold it for every
  writer). A new path to an invoice asks the same. Reconciling an open attempt,
  deciding a review and recovering a lost attempt stay possible (recovery takes
  an ISSUING entry; a HELD one is settled and released first). ERP voiding it
  settles it; otherwise finance does (`settleCrmInvoiceErpNotice`,
  `crm/finance/intents/[intentId]/also-issued`, version, command id, encrypted
  note): ERP_INVOICE_STANDS records it as its answer would have (the entry's own
  figures, no open attempt, no invoice of a book's, and never while CRM is held
  after a restore: a LINKED entry can no longer record its lost attempt, so the
  hold would never pass), LINKED_INVOICE_STANDS keeps
  the entry's own, OTHER needs a reason and only lifts the block
  (`src/lib/crm/invoice-erp-notice.ts` is the one rule, for the refusal and the
  sheet's `options`). A row is settled once (trigger) and never deleted
  (`app_user` has no DELETE). Only finance reads its amount. CRM never asks
  whether the workspace holds ERP. Answers from before the table are audit rows
  alone (`CRM_INVOICE_ERP_ISSUED_NOT_APPLIED`), and block nothing: ERP answers
  when it issues and when it voids, never again; `evidence-chain-prevalence` counts them.
  The screens (P06.3c) are `crm/quotes/[quoteId]`, reached from the deal
  sheet's quote list (a quote opens from its deal, never from the rail):
  the offer (buyer, seller, the stored lines and totals per tax rate, the
  integrity and approval notices, finance's handoff), the document (the
  PDF per language, customer links), the presentation log and the
  decision history. Every action is offered as the server decides it:
  the decisions by the read's `canDecide`, a presentation and a customer
  link by `canRecord` (`quoteDecisionPanelInTx`: the current, VERIFIED
  revision, a seller who may work the deal, the brake off; presenting
  only an APPROVED or PRESENTED revision on an OPEN deal), the finance
  offer by the read's `finance.offer`. The quote form prices its lines
  with the server's own `priceQuote` (`estimateQuote`), so the estimate
  and the approval need on screen are the revision the server would
  store; the form and every dialog keep one command id per opening, so a
  retry replays the first answer. A customer link's address is shown
  once, when it is made, and never again. Nothing on the page sends a
  message or issues an invoice.
  The finance queue (P06.3d) is `crm/finance`, linked from the CRM home
  for finance reviewers only and refused to anybody else; it is one list
  (the API's pages, its one status filter in the URL, `intent=<id>` beside
  it) and a sheet reading the intent's detail: the buyer, the gross, the
  acceptance, the reconciliation of the intent against the revision and
  every stored PDF, the lines and totals, and the history. Hold and
  Release are offered by the detail's `can`, each a dialog with one
  command id per opening naming the version on screen; a stale refusal
  reloads the sheet and asks the person to act again. The quote page and
  its PDFs are linked only when `can.openQuote` says the reader sees the
  deal, because finance keeps reading an intent whose account was made
  private and the quote stays its owner's. Nothing on the page issues an
  invoice.
  The product catalogue and the quote settings (P06.3d) are two more pages
  of CRM's admin section, `admin/crm/products` and
  `admin/crm/quote-settings`, each with a row in `ADMIN_PAGE_REQUIREMENTS`
  (`admin.view` and `crm.team_manage`), an `adminNavigation` entry and the
  section's module gate. The catalogue is one list (the seller read
  `GET /crm/products`, its search and its retired filter in the URL); a
  product is added and edited in one dialog, and retired by switching off
  "offered in new quotes", never deleted. The quote settings are one form:
  the seller printed on every offer, the default validity and tax rate,
  and the approval limits. Both send only what changed and the version on
  screen; a stale refusal reloads and asks the person to make the change
  again. Neither moves a written revision: it keeps the price and seller
  it was written with, and a submission records the limits it was judged
  by, so a changed limit applies from the next submission.
- **CRM's handoff to external books** (P07.1, `CrmInvoiceHandoffBatch` /
  `CrmInvoiceHandoffRow` / `CrmInvoiceLink`, `usecases/crm/invoice-{handoffs,links}.ts`,
  `src/lib/crm/invoice-reference.ts`, routes `crm/finance/handoffs…`,
  `crm/finance/intents/[intentId]/{references,review}`). Finance (a person
  holding `crm.finance_review`, never a key) turns queued intents into ONE
  INSTRUCTION each, in a numbered handoff (`H-0001`, contract
  `crm-invoice-handoff/1`): the preview plans 1 to 100 ids in order, INCLUDED
  or EXCLUDED with a closed code (`NOT_FOUND`, `HELD`, `HANDED_OFF`, `LINKED`,
  `IN_REVIEW`, `NEEDS_REVIEW` when `reconcileWith` is not RECONCILED), from
  three batched reads. The commit takes the workspace's handoff advisory lock,
  replays a command id for the same person and ids (409
  `CRM_INVOICE_HANDOFF_COMMAND_REUSED` otherwise), locks the named intents
  `FOR UPDATE` in id order, plans again, refuses a plan whose `contentHash`
  is not the preview's the commit names (`expectedContentHash`, required; 409
  `CRM_INVOICE_HANDOFF_PREVIEW_CHANGED` carrying the plan as a `preview`, and
  nothing written), refuses an empty plan (409
  `CRM_INVOICE_HANDOFF_EMPTY`), and writes the batch, its rows, every
  included intent's QUEUED to HANDED_OFF move and one `HANDED_OFF` event each.
  The move fixes the intent's `issuer` to `MANUAL` FOR GOOD (CHECK: an issuer
  exactly past QUEUED/HELD; trigger: set once), so an instruction stays with
  its original issuer; an intent is in at most one handoff (partial unique on
  INCLUDED rows), and a batch and its rows are written once (triggers; no
  UPDATE or DELETE for `app_user`), its instruction count checked at commit
  by a deferred constraint trigger. The CSV download re-reads each revision
  and refuses one that no longer checks out (409
  `CRM_INVOICE_HANDOFF_ALTERED`); cells go through `toCsv`. Finance then
  attaches the invoice's external reference by hand, only on a HANDED_OFF or
  LINKED intent (usecase and the link trigger): issuer and number compared by
  folded keys; the same reference again is `UNCHANGED` (no write); a different
  one on a linked intent (`REFERENCE_DIFFERS`), or a number effective on
  another intent of any issuer (`REFERENCE_ON_ANOTHER_INTENT`), is recorded
  IN_REVIEW and the intent waits IN_REVIEW, never replacing anything. One
  reference is EFFECTIVE per intent and per issuer and number in the
  workspace (partial uniques), recording takes an advisory lock per number
  before the intent's row lock, and a reference is never rewritten: only its
  state and the decision's stamps move once (trigger). A review decision
  CONFIRMS (the earlier effective reference is SUPERSEDED by it, first;
  refused while another intent's reference from the same issuer holds the
  number, 409 `CRM_INVOICE_REFERENCE_TAKEN`) or DISMISSES (back to LINKED, or
  HANDED_OFF), each with a closed reason (`OTHER` needs a note). The link's
  note is encrypted, so no audit row carries it, and the usecases' own audit
  rows name the batch, the intent and the link by id only.
  Nothing issues a fiscal document, sends anything, posts to a ledger or
  calls a provider. An offer may carry an optional `orderReferences` entry
  per revision (one line, up to 100 characters), frozen on the intent and
  copied to its handoff row.
  The screens (P07.1b) are on `crm/finance`. "Hand off" opens a dialog
  listing up to 100 queued entries, all chosen by default; every change of
  selection asks the preview route for the chosen ids in queue order (an
  answer for an older selection is dropped), so the exclusions and the
  totals per currency are what the commit would write now. The queued list
  is read once per opening (no re-read on focus or reconnect), and the commit
  names the preview shown; a `PREVIEW_CHANGED` refusal shows the preview it
  carries with a notice and waits for another click. Its command id follows
  the ordered selection (`handoffSelectionKey`): when no answer arrives (a
  dropped connection, a 5xx) the dialog offers "Send again", which sends the
  same body and replays the batch if one was made, never a re-read and a new
  command; a changed selection is a new command; the done step offers the
  batch's file. "Handoffs" opens a sheet
  of the batches, each with its file and its entries. The entry's sheet
  shows its issuer, the handoff that took it, the order reference and the
  invoice numbers with their states; Attach and Decide are offered by
  `can.recordReference` / `can.decideReview`, each a dialog with one command
  id per opening that names the version on screen, and a number in review
  links to the entry already holding it. The invoice date is a day, sent as
  its UTC midnight and never after now (`sourceTimestampOf`). Nothing on the
  page issues or sends an invoice.
- **CRM's accounting connections and links** (P07.2, `CrmAccountingConnection`
  / `CrmAccountingCustomerLink` / `CrmAccountingItemLink`,
  `src/lib/crm/accounting/`, `usecases/crm/accounting-{connections,links}.ts`,
  routes `admin/crm/accounting-connections…` and `crm/finance/accounting…`,
  all `crm.finance_review`, a person, never a key). A connection is a
  provider and finance's label and holds NO credential: none is collected.
  Every book is read through `accountingAdapterFor` (`resolve.ts`), the one
  place a provider gets a transport: `FIXTURE` is a synthetic test company
  answered in-process in Nula's documented shapes (`fixture.ts`, ids derived
  from the connection id, two customers sharing a name on purpose), and
  `NULA` gets `unreachableTransport`, so nothing in this phase opens a
  socket; do not hand a provider a real transport without the authorized
  test company the plan asks for. The readers (`nula.ts`) are strict: a
  shape they do not know is `UNEXPECTED_SHAPE`, a bounded body, a page
  whose numbers disagree refused, and an invoice-number answer in text
  (CRM.md: several examples are strings) is `answeredInText`, never a
  match. The CAPABILITY CHECK reads customers and a second page, one
  customer back, items, templates and an impossible invoice number, and
  records each result (`PASSED` / `FAILED` / `BLOCKED` with a code);
  INVOICE_CREATE passes only on the synthetic company and is BLOCKED for a
  real provider (`NO_AUTHORIZED_TEST_COMPANY`), and each provider lists its
  open questions. `writesEnabled` (used from P07.3) turns on only for
  `FIXTURE`, after a check that PASSED in the last 24 hours, while the
  connection is in use (`writesRefusal`; the CHECK
  `CrmAccountingConnection_shape` holds the same, less the time); a check
  that does not pass, and disabling, turn it off in the same write. A
  connection is disabled, never deleted; every change names its version.
  A link is checked against the book first, outside the transaction (a
  customer read back by id, an item found in its list): "no such id" is 409
  `CRM_ACCOUNTING_EXTERNAL_UNKNOWN`, a book this deployment cannot reach
  records the typed id as `TYPED`, any other failure is 409
  `CRM_ACCOUNTING_BOOK_UNANSWERED`, so a typed id never hides a failing
  book. It is written under the connection's advisory lock, naming the
  effective link it replaces (409 `CRM_ACCOUNTING_LINK_CHANGED` with the
  current one); an external id another record holds is 409
  `CRM_ACCOUNTING_EXTERNAL_TAKEN`. One link is EFFECTIVE per record and per
  external id on a connection (partial uniques); a link is REPLACED or
  UNLINKED, never deleted or rewritten (trigger; no DELETE for `app_user`),
  and a command id replays the first answer. Nothing links by itself: the
  book's page carries a suggestion (a verified company number, else a name
  only one record shares) only for a record open to finance and not yet
  linked on the connection. An account is open to finance when finance sees
  it or an invoice intent names it. An import reversal keeps an account
  with any accounting link. The invoice link gains its connection when
  issuance does (P07.3).
  The screens (P07.2b) are two pages, both `crm.finance_review`. CRM's
  admin section gains `admin/crm/accounting` (an `ADMIN_PAGE_REQUIREMENTS`
  row naming `admin.view` and the finance key, and an `adminNavigation`
  entry behind the finance key, so an ADMIN whose custom role lacks it sees
  neither): the connections, stopped ones too, one dialog to add one
  (provider and label; no credential field exists), and a sheet per
  connection with its link counts, the capability check (run on demand,
  each result in the check's order with its code, and the provider's open
  questions), the writes switch offered only as `can.enableWrites` says,
  rename, and stop or use again, each naming the version on screen (a stale
  refusal reloads the sheet and asks again). Finance's `crm/finance/accounting`,
  linked from the finance queue, reads the book of one connection at a time,
  customers or items, a page at a time: each book record shows the record it
  is linked to, or the server's suggestion, which a person confirms; the
  connection's links are listed beside it. Linking, replacing and unlinking
  are one command each with a command id kept while the change is the same
  (`commandFor`), so a lost answer sent again replays; before a replacement
  or a confirmed suggestion the page reads the record's current link, so the
  command names the link it replaces, and 409 `CRM_ACCOUNTING_LINK_CHANGED`
  shows the link the server holds and asks again under a new id. Unlinking
  asks first. A book this deployment cannot reach reads as such, never as
  empty. Nothing on either page issues an invoice or writes to a book.
- **CRM's invoice issuing through an accounting connection** (P07.3a,
  `CrmInvoiceAttempt` / `CrmAccountingFixtureInvoice`,
  `src/lib/crm/accounting/issue{,-policy}.ts`, `usecases/crm/invoice-issue.ts`,
  routes `crm/finance/intents/[intentId]/{issue,reconcile}` and
  `…/attempts/[attemptId]/candidates`, all `crm.finance_review`, a person,
  never a key). Finance issues a QUEUED intent's invoice through ONE
  connection whose writes are on (`writesRefusal`), naming the version read
  and a command id (replayed for the same input, 409 otherwise). The ATTEMPT
  is written BEFORE anything is sent (its number, the request's hash, the tag
  `inflect:<id>` sent with it, who and when; DISPATCHING), and the first
  attempt fixes the intent's issuer to `CONNECTION` with its
  `issuerConnectionId` (QUEUED to ISSUING, event `ISSUE_STARTED`) in the same
  transaction, so from then on a handoff excludes it (`ISSUING`), a typed
  reference is refused (409 `CRM_INVOICE_ISSUER_CONNECTION`) and so is another
  connection (409 `CRM_INVOICE_ISSUER_LOCKED`). The request goes out after the
  commit, outside any transaction, and the answer settles the attempt
  (`classifyIssueAnswer`): ACCEPTED only when the book named an invoice and
  CRM read it back with the intent's currency and gross (`confirmReadBack`;
  the invoice link, carrying the connection, the attempt and the book's id,
  and the intent's LINKED move are one transaction), REFUSED for a plain
  refusal, NOT_SENT when the request never left, and UNKNOWN for everything
  else: a timeout, a dropped reply, a server error, an answer in text. A
  status code alone never settles one. An attempt still DISPATCHING past
  `CRM_INVOICE_DISPATCH_GRACE_MS` (its caller died) reads UNKNOWN
  (`effectiveAttemptState`). An intent has at most one open attempt
  (DISPATCHING or UNKNOWN, a partial unique), so no retry, queue or second
  click sends another request while one may have reached the book (409
  `CRM_INVOICE_ATTEMPT_OPEN`); a REFUSED or NOT_SENT attempt lets finance try
  again on the same connection. Reconciling an UNKNOWN attempt decides from
  the book, never from what the attempt was told: LINK names the book's
  invoice id, which CRM reads back (currency and gross), `TAGGED_IN_BOOK` when
  it carries the attempt's tag, `MATCHED_IN_BOOK` with finance's note when it
  does not; NOT_ISSUED is `NOT_IN_BOOK` only after a COMPLETE search of the
  book from the attempt less `CRM_INVOICE_SEARCH_OVERLAP_MS` found neither the
  tag nor the figures, or `OTHER` with finance's written reason, and never
  while the tag is in the book. An invoice linked to another intent, other
  figures, a book that cannot be read in full or a found tag leave the attempt
  UNRESOLVED (audited with the reason, nothing else written); the candidates
  route shows what the search found, and nothing links by itself. An attempt
  only moves forward (trigger: its request, hash and tag are frozen, a settled
  attempt never changes, numbers follow on; no DELETE for `app_user`), its
  note is encrypted (`attemptNote`) and in no audit row. The synthetic
  company's book is `CrmAccountingFixtureInvoice`, each invoice written in a
  transaction of its own as a provider would, so a crash after it leaves the
  invoice in the book and the attempt DISPATCHING; `NULA` still has no
  transport, so nothing reaches a real book. `CRM_ACCOUNTING_WRITES_ACTIVE`
  (`issue-policy.ts`) is the brake on new attempts; reading and reconciling
  continue. Nothing issues a fiscal receipt or files a return, and no
  document is deleted or issued again by itself.
  After a restore, an invoice the book holds under a tag no attempt records is
  recorded again by finance (`usecases/crm/invoice-recovery.ts`, route
  `crm/finance/book-recoveries`): only while CRM is held (usecase and trigger),
  sending nothing, on the entry a person names, never by itself; the attempt
  keeps the tag and settles ACCEPTED as `RECOVERED_FROM_BOOK`
  (`recoveredFromBookAt`) with its link in one transaction.
- **CRM's issued invoice standing** (P07.3b, `CrmInvoiceBalanceObservation` /
  `CrmInvoiceStatusFact`, `src/lib/crm/invoice-status.ts`,
  `usecases/crm/invoice-status{,-view}.ts`, routes
  `crm/finance/intents/[intentId]/{balance/refresh,balance/checks,facts}`, all
  `crm.finance_review`, a person, never a key). An issued invoice reads as
  separate dimensions, never one status (`invoiceDimensions`): issued,
  delivered, payment (NOT_OBSERVED, UNPAID, PARTIAL, PAID, with what is
  settled), void and dispute, each from its own facts (evidence E11), so a
  delivered invoice is not thereby paid and a void one keeps its payment
  history. Payment comes from BALANCE OBSERVATIONS: a read of the connected
  book's closing operations (`CONNECTION_READ`, only for an invoice issued
  through a connection; one recorded by hand is 409
  `CRM_INVOICE_BALANCE_NOT_CONNECTED`) or a check finance recorded from its
  own books (`FINANCE_CHECK`, with the time its books show), each kept with
  its source time and where it came from. The book is read outside any
  transaction; an answer that cannot be read, or names another currency or
  amount than the intent's, records NOTHING (audited `…_UNREADABLE` /
  `…_MISMATCH`), so the last reading stands. The latest live observation by
  source time decides; one older than `CRM_INVOICE_BALANCE_STALE_MS` (24 h)
  is shown stale with its time, never replaced by a zero. A finance check is
  corrected by a NEW observation naming it with a closed code
  (`ENTERED_IN_ERROR` withdraws it and states no figures), never edited, and
  only a check by finance on the effective invoice that still counts can be
  corrected. Delivery, void and dispute are STATUS FACTS with when they
  happened and a closed code (a void may name its credit note; one void, one
  open dispute at a time); a fact recorded in error is RETRACTED by a new fact
  naming it, a dispute fact only while it is the last one (`factRefusal`). Only the intent's EFFECTIVE invoice reference counts: a row
  about a superseded one stays in the history and decides nothing. Each write
  takes a command id (replayed for the same input, 409 otherwise) and locks
  the intent; an intent keeps at most `CRM_INVOICE_STATUS_ROWS_MAX` (500)
  observations and facts each, and a write past it is 409
  `CRM_INVOICE_STATUS_HISTORY_FULL`. Both tables are written once (triggers:
  the row is the intent's, about one of its links, a correction or retraction
  names a row of the same invoice; no DELETE for `app_user`), and the notes
  are encrypted (`observationNote`, `factNote`) and in no audit row. The
  intent's detail carries the dimensions for every reader of the intent, and
  the AMOUNTS and the history for finance only (owner decision, 2026-12-31):
  `withoutAmounts` takes what is unpaid and settled away in `invoiceStatusInTx`
  for anybody `isCrmFinanceReviewer` refuses, an API key included (an agent run
  on a finance reviewer's own authority reads what they read), who reads
  paid, partly paid or unpaid with its time and source
  (`status.amounts: 'FINANCE_ONLY'`). The quote's finance card
  (`finance.invoice`) carries that state alone, for every reader. A new read of
  an observation asks the same, and joins the sweep in
  `crm-evidence-chain-side-doors.test.ts`. ERP's own receivables are not covered:
  `erp_accounting.view` opens them, and an Editor holds it. Only a count of the
  book's closing operations
  is kept, never what each one means: units, offsets, reversals and
  timestamp semantics are an accountant's question (CRM.md). Nothing here
  issues, voids or sends anything in a book.
  The screens (P07.3c) are the finance sheet on `crm/finance`. An Issue
  dialog offers the connections whose writes are on (fixed to the intent's
  issuer once one is set) and sends one command id per opening; an answer
  that never arrived is sent again only by the person, under the SAME id, so
  the server replays the attempt rather than sending another. The attempts
  list shows every attempt with its state, outcome and tag; an UNKNOWN one
  carries a notice and a Reconcile dialog that reads the book's candidates
  (the candidates route) and sends LINK with a named book invoice (an untagged
  one needs a note) or NOT_ISSUED with a reason, and shows an UNRESOLVED
  answer in place without closing. The standing panel shows the dimensions
  (payment with what is unpaid and settled, its source and time, stale or
  never observed, never a zero) and, for finance, the history, with Refresh
  (a book read), a finance check, a correction of one, a fact and a
  retraction of one. Every action is offered as the detail's `can` says
  (`issue`, `reconcile`, `refreshBalance`, `recordBalance`, `recordFact`),
  and the fact kinds, the correctable checks and the retractable facts are
  computed with the server's own pure rules (`factRefusal`, `liveFacts`,
  `liveObservations`). A stale refusal reloads the sheet and asks the person
  to act again. Nothing on the page sends a message, issues a fiscal receipt
  or files a return.
  The evidence chain (roadmap F5, `src/lib/crm/invoice-evidence-chain.ts`,
  `usecases/crm/invoice-evidence-chain.ts`, `crm/finance/evidence-chain`,
  `crm.finance_review`, no switch) is a read-only sheet on that page over the
  entries HANDED_OFF, ISSUING, LINKED or IN_REVIEW: `HANDED_OFF_NO_LINK` (14
  days from the HANDED_OFF event), `LINKED_NO_RECORD` (7 days from the
  effective reference's `recordedAt`, no live observation or fact),
  `ISSUING_NO_INVOICE` (14 days since the latest attempt settled with no
  invoice, refused, unsent or reconciled as not issued, and none open: the
  issuer is fixed, so nothing else can reach that entry), `ATTEMPT_UNRESOLVED`
  (at once), `ERP_ALSO_ISSUED` (at once: an unsettled `CrmInvoiceErpNotice`,
  which also brings in a HELD entry) and `IN_REVIEW_OPEN`; and over `ACCEPTED_NOT_OFFERED`: every
  accepted current revision at a TEAM account, on a deal not lost, with no
  intent 14 days after its acceptance was RECORDED (`statusChangedAt`),
  WHATEVER stops it. The queue's own exclusion (`exclusionOf`,
  `orderExclusionOf`) only chooses the next step and never hides the row; left
  out is only what somebody ended (a lost deal, a revision whose only order was
  cancelled) or finance may not see. Both populations empty is NOT_ASSESSED
  (counted, never read row by row; accepted quotes may still wait in the queue,
  so the sheet never says none does, and names what it does not list), a read past its cap INCOMPLETE listing
  nobody and logged, nothing written. Every read is the work
  OUTSTANDING, never history: a linked reference is read only with no record
  at all or with a correction or retraction (exact, by the two shape CHECKs);
  do not widen a read to all LINKED entries. The second gate,
  `REVISION_NOT_RECONCILED`, judges only entries still in flight (HANDED_OFF,
  ISSUING, IN_REVIEW) by the queue's own `reconcileWith`, at most
  `EVIDENCE_RECONCILE_MAX` (200, oldest first; one past it PARTIAL, never
  INCOMPLETE: that read feeds this code alone, so every other gap stays listed
  beside the warning, and a PARTIAL answer never reads "no gaps"; the accepted
  quotes' cap, `CRM_EVIDENCE_OFFERS_MAX`, is the same kind of cut), their
  revisions and stored documents read in batched statements; it carries the
  time of the reading, never an age. Each row names the customer, the issuer,
  the last thing confirmed and ONE next step from a closed list
  (`CRM_EVIDENCE_NEXT_STEPS`). The sheet prints when its answer was read,
  says when a refresh failed, and is dropped from the cache by any change to an
  entry (`entryChanged` in `FinanceQueueClient`).
  Never re-price LINKED entries here: that is the history read; their
  reconciliation stays on each entry's sheet.
- **CRM's mailbox and calendar connections** (P08.1a, `crm-channels.prisma`
  `CrmChannelConnection`, `src/lib/crm/channels/`,
  `usecases/crm/channel-connections.ts`, routes `admin/crm/channels…`). A
  connection is one address of a kind (MAILBOX or CALENDAR) at a provider,
  managed by a PERSON holding `crm.team_manage` (`assertCrmChannelManager`:
  an API key is refused `CRM_CHANNELS_NEED_A_PERSON`). The only provider is
  `SYNTHETIC`, in process, with no network: each real mailbox or calendar
  provider is a new sub-processor with its own notice window, so adding one
  is that step's diff and `channelAdapterFor` (`resolve.ts`) is the one seam.
  Access is scopes from three switches (`scopesFor`): the base scope always
  (mail headers, calendar free/busy), bodies (`content`), sending as the
  mailbox (`reply`, only with `content`) and writing events (`write`, a
  calendar's only); a switch a kind does not offer is a 400. A widening is
  granted by the provider FIRST, outside any transaction, and a refusal or a
  narrower grant stores nothing (409 `CRM_CHANNEL_GRANT_FAILED`); a narrowing
  the provider cannot make still turns the switch off and answers
  `providerNarrowed: false`. `channelAddress` and `grantToken` are encrypted
  (names unique to the model; never add `syncCursor`, which another model
  uses), the address is matched by `hashForLookup('crm:channel:' + address)`,
  one LIVE connection per kind and address (partial unique), at most 20 live
  per workspace, and the token is in no read (`channelConnectionSelect`) and
  no audit row. Every manager's change names the version it read (409
  `CRM_STALE_VERSION`) and moves it by one; a sync or a check records its
  result and moves NO version, so background work never makes a manager's
  page stale (the trigger `crm_channel_connection_guard` holds the split and
  admits the key-rotation re-wrap first). Assignees are ACTIVE members whose
  own membership reads CRM. Revoking clears the token and freezes the row in
  one transaction, then releases the grant at the provider; a release that
  fails is audited `CRM_CHANNEL_GRANT_RELEASE_FAILED`, never retried
  silently. Reading a mailbox is P08.2 (below) and a calendar P08.3.
  The page (P08.1b) is `admin/crm/channels`, a page of CRM's admin section
  (`ADMIN_PAGE_REQUIREMENTS`: `admin.view` and `crm.team_manage`, an
  `adminNavigation` entry behind the same key): one list, revoked
  connections included, and a sheet per connection. The sheet shows the
  access in use, the last sync and the last check, and offers each switch,
  the people, pause, check, rename and revoke as the server's `can` and
  `optIns` say (replies only once bodies are on; turning one off always
  offered). Every change names the version on screen; a stale refusal reads
  the connection again and asks the person to act again, never retries
  alone. The provider's own answers are said, not hidden: a narrowing it
  could not make, a release it could not confirm.
- **CRM's inbox** (P08.2a, `CrmMailThread` / `CrmMailMessage` /
  `CrmChannelFixtureMessage`, `usecases/crm/{mail-sync,mail-threads}.ts`,
  routes `crm/inbox/threads…` and `admin/crm/channels/[connectionId]/sync`).
  A manager asks for a mailbox to be read (`requestCrmChannelSync`,
  `channel-sync.ts`): ONE `crm-channel-sync` outbox event per connection at
  a time (a request while one waits joins it), and the job
  (`applyCrmChannelSync`, `channel-sync-job.ts`, which dispatches by the
  connection's kind) runs `syncCrmMailbox` as the workspace's system principal, the workspace taken
  from the outbox row. The read is page by page from the cursor OUTSIDE any
  transaction (at most 10 pages of 100 a run, `MORE_TO_READ` beyond); each
  page is written in its own transaction that locks the connection and asks
  again (live, unpaused, the same `grantedAt`, the same cursor), so a revocation or
  pause during a run writes nothing more. A message is stored once per
  connection and provider id (unique); an expired cursor is read again from
  the start, once. The event is consumed AFTER the run, not in its
  transaction, because the effect spans transactions and is idempotent on its
  own (module-contracts.md). Routing reads the OTHER side's addresses (an
  inbound sender, an outbound message's recipients, never the mailbox) by
  `crmEmailHash`: an address two people share, more than 20 counterparts, a
  private person or a person at a private account makes the conversation
  PRIVATE (`privateReason`); otherwise it is SHARED and linked to the one
  person it matched (and that person's one team account). A shared
  conversation that brings in a private or ambiguous address goes private
  again; a private one leaves only by a reviewer's share. Who sees a
  conversation is `visibleMailThreadWhere`: a member the mailbox names sees
  its SHARED ones, a member who also holds `crm.mail_review` (OWNER and
  ADMIN, never a key) its PRIVATE ones too; a key sees none, an unseen one is
  a 404. Subjects are metadata and kept; a body only while the content switch
  is on, checked under the lock, and turning the switch off or revoking
  removes every body of the connection in the same transaction. Removing a
  member from a mailbox unassigns their conversations. Triage (take, assign,
  link, unlink, close, reopen, share) names the version read (409
  `CRM_STALE_VERSION`), replays a command already in effect, and changes only
  CRM's association: the messages and the provider's mail are never altered.
  Addresses are `sanitizePlainText` and capped, and are person columns. The
  thread and message triggers freeze what the provider said (a message moves
  only by having its body removed); `app_user` has no DELETE. Replies, the
  reviewed outbox are the next bullet; a periodic read is deferred.
- **CRM's inbox replies** (P08.2a2, `CrmMailReply`,
  `usecases/crm/mail-replies.ts`, routes `crm/inbox/threads/[threadId]/replies`,
  `crm/inbox/replies/[replyId]/{cancel,resolve}`). A reply is a REVIEWED
  OUTBOX: queueing stores it QUEUED with a `crm-mail-reply-send` outbox event
  in one transaction, and nothing leaves CRM then. Only the conversation's
  assignee or a sales manager replies, only on an open conversation of a
  mailbox whose reply switch is on, and the recipient is the sender of the
  latest inbound message, never an address the caller names. The send job
  asks everything again under the connection's and the reply's locks (author
  still active, sees the conversation and may reply; mailbox live, unpaused
  and still allowed to send; text still kept; recipient not suppressed) and
  settles a refusal FAILED or SUPPRESSED with its code. Suppression is a
  withdrawal of the address from purpose `mail_reply` or `*`;
  no record is not suppression. Before the provider is asked the reply is
  committed SENDING, so the attempt is on record first. The answer settles it
  once: SENT (with the provider's id and an OUTBOUND copy on the
  conversation), FAILED only for the failures that say nothing was sent
  (`SEND_FAILURES_NOT_SENT`), UNKNOWN for anything else, a throw and a reply
  left SENDING past `CRM_MAIL_REPLY_SEND_GRACE_MS` included. An UNKNOWN
  reply is NEVER sent again on a guess: its author or a sales manager records
  what the mailbox shows (`resolveCrmMailReply`, RESOLVED_SENT or
  RESOLVED_NOT_SENT, keeping the unknown's code). Delivery is asked
  afterwards (after a send and after each sync); a bounce is delivery FAILED
  and audited, never a consent withdrawal. Queueing takes a command id
  (replayed for the same author, conversation and text, 409 otherwise);
  cancel (a QUEUED reply only) and resolve name the version read, by its
  author or a sales manager. The trigger `crm_mail_reply_guard` freezes the text, the
  author and the conversation, holds the version chain and the step graph,
  and lets delivery move only from PENDING; `app_user` has no DELETE.
  Turning the content switch off or revoking removes reply bodies with the
  messages'. Only the synthetic provider sends, inside Inflect.
  The page (P08.2b) is `crm/inbox`: one list (the API's pages, the view and
  the mailbox in the URL, `thread=<id>` beside them) whose views are mine,
  nobody's, open, closed and all, and private review for
  `crm.mail_review` holders only (a URL naming it reads as the inbox for
  anybody else). The mailbox filter lists the mailboxes the person is on
  (`listCrmInboxMailboxes`: labels only, never the address or the grant).
  The conversation sheet offers every command as the detail's `can` says
  (take, leave, assign, link, unlink, share, close, reopen, reply), each
  naming the version on screen; a stale refusal reads the conversation again
  and asks the person to act again. The reply box keeps one command id
  across retries of the same text and says a reply is queued, never sent; a
  reply's row says what the outbox did, and an UNKNOWN one offers "Record
  what happened" (sent or not sent, as the mailbox shows) to its author or a sales
  manager, never a resend. Unlinking keeps the mail and only drops CRM's link.
- **CRM's calendar busy times** (P08.3a, `CrmCalendarEvent` /
  `CrmChannelFixtureEvent`, `usecases/crm/calendar-sync.ts`, pure expansion
  in `src/lib/crm/calendar-busy.ts`). A calendar connection is read with
  free/busy access only: times, status and recurrence, never a title, a
  description or the people. It is synchronised exactly as a mailbox is
  (the same request, outbox event, job and per-page locked re-check), and
  an event is kept once per connection and provider id with the provider's
  revision: a change applies only when its revision is HIGHER (the trigger
  `crm_calendar_event_guard` refuses a lower one), so copies collapse and a
  delayed older revision never brings a cancelled time back. A cancelled
  event is kept as a tombstone; cancelling one occurrence is an exception row
  naming its series, so the series stays. A read from no cursor (the first,
  or after an expired cursor) is a full read: once every page is read, an
  event it did not see is marked removed (`syncFullReadSince`). Busy times
  are read only through `readCalendarBusyInTx`, over at most 92 days, and
  are offered only while FRESH (last sync succeeded, every page read, no
  full read pending, younger than `CRM_CALENDAR_FRESH_MS`); a stale calendar
  offers NO time, never the cached ones, and reading it asks for one
  coalesced sync until `CRM_CHANNEL_SYNC_RETRY_LIMIT` failures in a row
  (UNAVAILABLE, a manager's request still asks). Revoking deletes the
  connection's events in the revocation's transaction; the delete trigger
  refuses it for a live connection. Series repeat at the same wall time in
  their zone: a time in the spring gap moves an hour later, an ambiguous
  autumn time takes the first. Bookings (P08.3b) read these.
- **CRM's bookings** (P08.3b, `CrmBookingSchedule` / `CrmBooking` /
  `CrmBookingLink`, pure slots in `src/lib/crm/booking-slots.ts`,
  `usecases/crm/{booking-schedules,bookings,booking-public}.ts`). A
  schedule names a host, the calendar connection read for them, an IANA
  zone and weekly hours read on each local day in that zone, so a
  spring-gap start is never offered and an autumn-repeat start is offered
  once, at the earlier instant. Schedules are CRM's admin section
  (`admin/crm/booking-schedules`, `crm.team_manage`); the host must be an
  ACTIVE member who reads CRM and is named on the calendar connection. A
  seller (`crm.accounts_manage`) HOLDS an offered start for a person,
  taken only from FRESH busy times of that calendar (a stale calendar
  offers and holds nothing), and gets a `cbk_` CONFIRM link to hand on;
  nothing is sent and nothing is written to the host's calendar. The
  database holds one booking per host time: the exclusion constraint
  `CrmBooking_host_no_overlap` over the blocked range (meeting plus
  buffers) of every HELD, CONFIRMED, ATTENDED or NO_SHOW booking, so two
  holds of one slot leave one (409 `CRM_BOOKING_SLOT_TAKEN`). A hold and a
  customer's move take `lockHostBookingsInTx` (one advisory lock per host)
  before the lapsed-hold expiry and the insert: without it, racing inserts
  deadlocked in that constraint and a loser answered 500 (#6567). A hold
  lapses by the DATABASE clock (trigger `crm_booking_guard` refuses
  confirming a lapsed hold); the next hold needing its time stamps it
  EXPIRED a few seconds after it lapsed on CRM's clock, never sooner. A
  booking's time, host and person are frozen; a move is a new CONFIRMED
  booking naming the RESCHEDULED one. The public route
  `/api/crm-booking/:token` (in `PUBLIC_API_REGEXES`, its own IP limits,
  never cached) reads the link by its hash with the global client, then
  works in the link's workspace as `system:crm-booking` while the workspace
  holds CRM and the host may still read it; every refusal is one 404. A
  link shows the time, zone, schedule label and state only, and is
  single-use: using it is a conditional update the trigger
  `crm_booking_link_guard` refuses on a used, revoked or expired link, in
  the act's transaction, and posting to a used link replays, also a post
  that lost the claim to one made at the same moment (`claimOrReplay`,
  P08.H: a double click never reads "hold expired"). Confirming
  re-reads the calendar and cancels the hold (SYSTEM, CALENDAR_CONFLICT)
  rather than confirm over a busy time; a confirmed booking the calendar
  later takes is only flagged (`calendarConflict`), never moved by CRM.
  The link's column is `linkPurpose`: `purpose` is an encrypted manifest
  field name.
  The screens (P08.3c) are two pages. `admin/crm/booking-schedules` is a
  page of CRM's admin section (`admin.view` and `crm.team_manage`): one
  list of every schedule, archived included, and one form that adds and
  edits a schedule (calendar and host only when adding; weekly hours as
  local times in the schedule's zone, `24:00` allowed as an end; closed
  dates; the numbers the server bounds). It sends only what changed and the
  version on screen; pausing and resuming are a status change, archiving
  asks first and is final. `crm/bookings` is one list of the bookings the
  reader sees (upcoming, calendar clashes, the last 30 days), each time on
  its HOST's clock with the zone named, and a sheet per booking
  (`booking=<id>`). Holding a time picks a schedule, a person and one of
  the server's offered starts, a week at a time, under one command id per
  opening, so a retry replays; a slot taken meanwhile is cleared and the
  slots read again. Cancel, outcome and new customer links are offered by
  the read's `can`, each naming the version on screen. A customer link's
  address (`/crm-booking/<token>`) is shown once, when it is made; the
  customer's page is P08.3d. Nothing on either page sends a message.
  The customer's page (P08.3d) is `/crm-booking/<token>`, outside the
  tenant tree (`PUBLIC_PATH_PREFIXES`; owned by CRM, `public:crm-booking`,
  because a file under a `crm-` root is CRM's and may read its usecases).
  The edge limits it by address alone (middleware 0d2), never by the token,
  which no rate-limit key, log line or vital route may carry. On the server
  it asks the API's own link check (`readCrmBookingLinkPage`, the same
  `resolveLink`, so the workspace must still hold CRM): a link that opens
  nothing renders that sentence and reads nothing, and a link that opens
  renders its own catalogue in the workspace's language
  (`BOOKING_LINK_MESSAGE_PATHS`, every namespace the page reaches). That
  check is the page's module self-gate, so the baseline reads
  `public:crm-booking/[token]` REFUSE for a workspace without CRM
  (`moduleSelfGateOf` reads public pages as it reads flat routes). The
  booking itself comes from the rate-limited API in the browser, so the page
  says nothing the API would not. It is `noindex` and sends no referrer. A
  link offers its one act as the view's `can` allows: confirm a hold, move
  to one of the server's offered times a week at a time (never before the
  first week the link offers), or cancel. A refusal is a sentence of the
  page's own, read by reason (`refusalKeyOf`), never the server's English;
  one that may have moved the booking reads it again. The new links a
  confirmation or a move gives are shown once. Nothing here names a person,
  a host or a calendar, and nothing sends a message.
- **CRM's marketing audience** (P09.1a, `crm-marketing.prisma`
  `CrmMarketingList` / `CrmListSubscription` / `CrmSegment` /
  `CrmSuppression` / `CrmCampaign`, pure rules in
  `src/lib/crm/marketing-audience.ts`, `usecases/crm/marketing-*.ts`, routes
  `crm/marketing/…`). Preparing marketing is `crm.campaigns_manage` (OWNER
  and ADMIN by default), a PERSON, never a key (`assertCrmMarketer`). A list
  names one purpose code (never `*`) and the e-mail channel, both frozen. A
  subscription is a person on a list; added from consent it keeps its basis
  (the grant, its form and version as `policyVersion`, when), added by hand
  it has none and decides nothing. One ACTIVE subscription per list and
  person (partial unique); removal stamps it, never deletes or revives it.
  The AUDIENCE is never stored: `decideAudienceInTx` decides it on every
  read from the list's ACTIVE subscriptions, the segment's strict rules
  (languages, account statuses, subscribed between), and per address the
  deciding consent fact for the purpose (a withdrawal from `*` counts) and the
  latest suppression, each one batched read. Reasons are asked in one order
  (RESTRICTED, NO_ADDRESS, DUPLICATE_ADDRESS, SUPPRESSED, then consent), and
  anything not known is excluded (NO_CONSENT_RECORDED). A reviewer gets
  counts by reason and the eligible people a page at a time with a masked
  address (`addressHintOf`); an excluded or private person is only counted,
  never named, and adding another member's private person answers
  NOT_FOUND. More than `CRM_AUDIENCE_MAX` subscriptions is refused, never
  decided in part. A suppression is a written-once fact per address hash
  (`CrmSuppression`, no DELETE for `app_user`): any CRM reader records a stop
  (a repeat replays), only a person holding `crm.team_manage` lifts the
  latest one, naming it (409 `CRM_SUPPRESSION_LIFT_STALE` otherwise), under
  an advisory lock per address. The latest fact wins: a later grant does not
  undo a stop. A campaign is a DRAFT naming a list (its purpose copied and
  held equal by trigger) and optionally one of its segments; nothing is sent,
  frozen or approved in P09.1a. Lists, segments and campaigns name the
  version read (409 `CRM_STALE_VERSION`), and archived ones are final. An
  import reversal keeps a person on any list.
  The screens (P09.1b) are two pages, linked from the CRM home only for a
  reader of the suppression list (`isCrmSuppressionReader`: a marketer or a
  `crm.team_manage` holder, in person). `crm/marketing` is one hub whose view
  (lists, campaigns, suppressions), scope (in use or archived; for stops, in
  force or every fact) live in the URL; a reader sees the views the server
  lets them read (`MarketingAccess`: a sales manager who is neither a
  marketer nor an approver sees the suppression view alone), and Lift is offered only
  to a `crm.team_manage` person (`mayLiftCrmSuppression`) and only on a stop
  that decides now. `crm/marketing/lists/[listId]` is a marketer's: the
  audience (counts by reason, eligible people a page at a time, masked
  addresses, a warning when the totals do not add up), the people (taken off
  behind the Undo toast), and the segments. A segment's rules go out in the
  server's order with no rule for an empty choice, an edit sends only what
  changed with the version on screen, and a stale refusal reads the record
  again and asks the person to act again; unreadable rules offer no edit.
  Every page asks the usecase its API uses and the browser then reads the API
  with the same path (`marketing-ui.ts`). Nothing on either page sends a
  message.
- **CRM's campaign preparation** (P09.2a, `CrmCampaignRevision` /
  `CrmCampaignDecision` / `CrmCampaignTestSend` / `CrmCampaignRecipient` /
  `CrmMarketingSinkMessage`, pure rules in `src/lib/crm/campaign-{template,lifecycle}.ts`,
  `usecases/crm/campaign-{revisions,decisions}.ts`, `marketing-sink.ts`).
  A campaign's STATUS moves only by a `CrmCampaignDecision` naming the
  move, the current revision and its content hash and, from the freeze on,
  the audience hash (trigger `crm_campaign_guard`). Its message is a
  REVISION written once (subject and body in bg and en, encrypted, a
  `contentHash`); a new revision before sending withdraws any approval in
  the same write and moves the campaign back to READY. Merge fields
  (`{{first_name|fallback}}` …) render as text; `{{unsubscribe_link}}` is
  required in every body and is the system's; `{{form_link}}` links only a
  PUBLISHED form, on the https page the marketer names; `{{review_link}}`
  is a page the marketer names. FREEZING decides the audience once more and
  writes EVERY candidate as a recipient with its decision and its address
  HASH (never the address), the counts and an audience hash on the
  campaign: written once (no UPDATE or DELETE for `app_user`, trigger for
  the owning role), refused with nobody eligible. A person added, or a stop
  recorded, after the freeze leaves it as it was; dispatch (P09.2a2)
  rechecks each ELIGIBLE recipient when it sends. SUBMIT needs a test send
  of the current revision in BOTH languages; a test send renders for the
  marketer and goes only to the simulated sink (`CrmMarketingSinkMessage`,
  unique `deliveryKey`, the rendered hash and who it was for, never the
  text or an address). APPROVE is `crm.campaigns_approve` (OWNER and ADMIN,
  a person, no API-key scope) and never by the revision's author, the
  freezer or the submitter (403 `CRM_CAMPAIGN_SELF_APPROVAL`, and the
  trigger); it binds both hashes. RETURN and CANCEL take a code from a
  closed list, never a note. The campaign reads and the decisions route
  take `crm.view` and ask `assertCrmCampaignReader` (a marketer or an
  approver, in person); writes to the message and the audience stay
  `crm.campaigns_manage`. A revision, a freeze and a decision name the
  version read, a test send the revision it tests, and every write a
  command id (replayed for the same input, 409 otherwise). Nothing here
  reaches a mail provider (U06 is open).
- **CRM's campaign dispatch** (P09.2a2, `CrmCampaignDelivery` /
  `CrmMarketingSinkEntry` / `CrmMarketingSinkAccount` /
  `CrmMarketingDispatchState`, `src/lib/crm/campaign-{delivery,brake}.ts`,
  `usecases/crm/campaign-dispatch.ts`, `marketing-optout-push.ts`). START,
  PAUSE (`BY_PERSON`), RESUME and CANCEL are a marketer's or an approver's
  decisions; START, RESUME and a CANCEL of a sending or paused campaign
  append one `crm-campaign-dispatch` outbox event, and the job sends ONE
  batch per run as the workspace's system principal, then appends the next
  or records COMPLETE. Each eligible recipient is CLAIMED first (one
  delivery per recipient, `deliveryKey` = SHA-256 of workspace, campaign,
  recipient and revision, unique) and settled in a transaction of its own:
  campaign `FOR SHARE`, delivery `FOR UPDATE`, sink account, then the
  address's lock (`lockCrmContactPointInTx` in `records.ts`, which every
  writer of an address's stops takes); a key the sink already holds is
  ACCEPTED without sending, `recheckDelivery` skips in a fixed order
  (RESTRICTED, ADDRESS_CHANGED, UNSUBSCRIBED_FROM_LIST, SUPPRESSED, then the
  consent reasons), and the sink REFUSES an address its own record stops. A
  delivery settles once (trigger); a cancellation waits for the one in
  flight and its open claims settle SKIPPED `CAMPAIGN_CANCELLED`. Every
  e-mail suppression, lift, withdrawal and grant appends a
  `crm-marketing-optout-push` event in its own transaction, and the job
  tells the sink by fact id (`CrmMarketingSinkEntry`, numbered, written
  once), so the sink keeps the opt-outs a restore of CRM loses. A push
  whose job never ran (held back or paused while CRM was switched off, or
  lost) leaves its fact OWED, so every batch first hands the sink each
  e-mail suppression or consent fact it does not hold, read from the facts
  and never from the outbox (`pushOwedOptOuts`, at most
  `CRM_OWED_PUSH_RUN_MAX` a run; more waiting: the run pushes them and asks
  for another, sending nothing, `STOPS_PENDING`; P09.H). Every batch then
  reads the sink back (`reconcileMarketingSink`): a stop CRM lost is
  written back under its own id (`PROVIDER_RECORD`), a message CRM has no
  delivery for becomes a reconciled ACCEPTED delivery, and CRM found behind
  the sink HOLDS every campaign of the workspace (START and RESUME 409
  `CRM_MARKETING_DISPATCH_HELD`, refused by trigger too; a sending one
  pauses `WORKSPACE_HELD`). Only a sales manager (`crm.team_manage`, a
  person) releases the hold at `crm/marketing/dispatch-hold/release`,
  naming the version read, after a complete read-back; releasing sends
  nothing. A lift or grant the sink holds and CRM lacks is never recreated.
  `CRM_CAMPAIGN_DISPATCH_ACTIVE` is the brake (START and RESUME 409
  `CRM_CAMPAIGN_DISPATCH_STOPPED`, a sending campaign pauses
  `DISPATCH_STOPPED`). Only the simulated sink receives anything (U06).
  The screens (P09.2b): a campaign is its own page,
  `crm/marketing/campaigns/[campaignId]`, for a campaign reader (a marketer
  or an approver, in person); the hub's campaign list opens it, and an
  approver who is not a marketer sees the campaigns alone. The header offers
  each step as the read's `can` says, the first of approve, submit, freeze,
  start and resume as the ONE primary (`headerStepsOf` in `marketing-ui.ts`),
  return, withdraw, pause and cancel beside it; freeze, start, return and
  cancel ask first (freezing says how many can be reached now, starting how
  many will be written to, a return or cancellation takes a code from the
  closed list). Every step names the version on screen and a command id; a
  stale refusal reads the campaign again and asks the person to act again.
  The tabs are the message (the server's preview in either language, its
  links and test sends; the editor writes both languages, a published form
  and its page, a review page, checks them as the server does and shows the
  server's problems by part, keeping one command id while the message is
  the same), the audience (live before the freeze, for a marketer only;
  then the frozen counts by reason and the recipients a page at a time, a
  person since made private unnamed), sending (the frozen eligible count
  against what the sink took, refused or skipped, never a negative
  remainder, and why a paused campaign paused) and every decision and
  revision. The workspace's hold is shown above every marketing view and
  page, its release offered only where the read's `canRelease` says.
  Nothing on the pages sends a message to anybody.
- **CRM's campaign outcomes** (P09.3a, `CrmMarketingSinkEvent` /
  `CrmCampaignDeliveryEvent`, `src/lib/crm/campaign-outcomes.ts`,
  `usecases/crm/campaign-outcomes.ts`, route
  `crm/marketing/campaigns/[campaignId]/report`). The sink reports events
  about the messages it accepted as a provider's webhook would (delivered,
  soft bounce, hard bounce, complaint, unsubscribe) into its OWN log, which
  a restore of CRM does not touch; a report appends one
  `crm-marketing-sink-events` request (coalesced while one waits), and
  campaign dispatch also records them before every batch, after its
  read-back and before its claim, so a stop the sink reported is in force
  before CRM sends again (more than `CRM_SINK_EVENT_RUN_MAX` waiting: the
  run records them and asks for another, sending nothing, `EVENTS_PENDING`).
  CRM records each event ONCE (`CrmCampaignDeliveryEvent`, unique per
  provider event id, written once by trigger, no UPDATE or DELETE for
  `app_user`), under a lock per event and then the address's lock
  (`lockCrmContactPointInTx`). An event about a test send changes nothing.
  A hard bounce or a complaint suppresses the address (source
  `DELIVERY_EVENT`, CHECK-held to those two codes and no person), an
  unsubscribe withdraws consent for the message's purpose at the time it
  happened (`UNSUBSCRIBED`, never `*`); each is audited and pushed to the
  sink like every stop. A late event never overrides a later decision: a
  stop a person lifted AFTER the event stays lifted (`LIFTED_SINCE`). A form
  sent in after an unsubscribe is no such decision, so the withdrawal is
  recorded (`GRANTED_SINCE` is on older rows only), and an address already stopped or withdrawn is not
  stopped twice. The stop or withdrawal takes its id from the event
  (`deliveryEventFactId`), so recording an event again after CRM was
  restored finds the fact the read-back wrote back under that id
  (`ALREADY_STOPPED`) rather than writing a second one. Delivery is never
  read off a status code: a delivery, complaint or unsubscribe is
  DELIVERED, a hard bounce FAILED (it wins), a soft bounce alone is still
  awaiting a result. The report (`crm.view`, a campaign reader, a frozen
  campaign: 409 `CRM_CAMPAIGN_NOT_FROZEN`) is aggregates only: every
  recipient of the frozen audience in exactly one bucket (excluded,
  queued, sending, awaiting a result, delivered, failed, not sent, with
  the codes), and `reconciles` only when the audience is not empty and the
  buckets add up to it. No open or click is recorded, and no person's
  outcome is read out. The page (P09.3b) shows it on the campaign's
  sending tab once the audience is frozen (`CampaignResultsPanel`, read
  again after every step on the campaign and on request): the buckets in
  the server's order, whether they add up as the server decided (never
  recomputed in the browser), why messages were not sent (the sink's
  refusals first, then in the order dispatch asks), what the sink reported
  with the stops and withdrawals it caused, and the reports still waiting
  to be recorded. Before the freeze it reads no report.
- **CRM's sales orders and order policy** (P10.1a, `crm-orders.prisma`
  `CrmOrderSettings` / `CrmSalesOrder` / `CrmSalesOrderLine` /
  `CrmSalesOrderEvent`, `usecases/crm/{order-policy,orders}.ts`, routes
  `crm/orders…` and `admin/crm/order-settings`). A seller who may work the
  deal opens an order for an ACCEPTED revision whose content still checks
  out, at a TEAM account, on a deal not lost; the order copies the
  revision's figures and lines and is frozen (trigger
  `crm_sales_order_guard`, a deferred line count). One order that is not
  cancelled per revision (partial unique `CrmSalesOrder_live_revision_key`),
  so a second open answers `EXISTING`; a create key replays, 409
  `CRM_ORDER_KEY_REUSED` otherwise. Its status is its own (DRAFT, CONFIRMED,
  PARTIALLY_FULFILLED, FULFILLED, CANCELLED) and moves apart from the
  invoice intent's: confirming records how (a closed channel list) and when
  (not in the future, not before the revision); cancelling takes a closed
  reason (`OTHER` needs a note) and is refused once finance has the
  revision (409 `CRM_ORDER_INVOICE_INTENT_EXISTS`, and the database's
  `CRM_SALES_ORDER_INVOICE_INTENT`). Every step names the version read and
  a command id, takes the revision's finance lock
  (`crm-invoice-intent:<tenant>:<revision>`), and writes an event, a
  timeline entry and an audit row; the note is encrypted (`orderNote`) and
  in no audit row. The workspace's ORDER POLICY (`CrmOrderSettings`, DIRECT
  by default) is set on CRM's admin section by a PERSON holding
  `crm.team_manage`, naming the version read and the number of open orders
  reviewed (409 `CRM_ORDER_POLICY_REVIEW_STALE` when it moved). DIRECT
  offers an accepted revision straight to finance unless its order is a
  draft or its only order was cancelled; ORDER_REQUIRED only once an order
  is confirmed. Both paths end in ONE invoice intent per revision: the
  finance offer takes `orderIds` beside `revisionIds`, and
  `orderExclusionInTx` / the trigger `crm_invoice_intent_order_guard` decide
  the same exclusions (`ORDER_REQUIRED`, `ORDER_NOT_CONFIRMED`,
  `ORDER_CANCELLED`), a racing policy change read back from the database's
  refusal (`orderExclusionOfDbError`). `CRM_ORDER_CREATION_ACTIVE`
  (`src/lib/crm/order-brake.ts`) stops new orders and nothing else.
  Nothing here writes stock, books an invoice or sends a message.
  The screens (P10.1b) are `crm/orders`, one list under a status filter
  with the open order in the URL (`order=<id>`), and a sheet per order
  offering confirm, cancel and hand to finance as the read's `can` says,
  each naming the version on screen (a stale refusal reads the order
  again). An order is opened from its quote's page: the finance card shows
  the workspace's policy and the revision's order, or offers opening one as
  `finance.orderOpen` says (`quoteFinanceViewInTx` decides it as
  `createCrmSalesOrder` does, refusal codes included), with one create key
  kept across a retry of the same input. The finance sheet names the
  intent's sales order. The policy is CRM's admin page
  `admin/crm/order-settings` (`admin.view` and `crm.team_manage`): the
  change is saved only once the person ticks that they reviewed the open
  orders shown, and either refusal reads the settings again.
- **CRM's stock mirror** (P10.2, `crm-orders.prisma` `CrmStockConnection` /
  `CrmStockItemLink` / `CrmStockMovement` / `CrmStockMovementLine`,
  `src/lib/crm/stock/`, `usecases/crm/stock-{connections,links,availability,mirror,fulfilment}.ts`,
  routes `admin/crm/stock-connections…`, `crm/orders/[orderId]/availability`
  and `crm/stock-refresh`). CRM READS stock and writes none: no
  reservation, movement, adjustment or valuation reaches a stock system,
  and nothing here posts stock or cost. One connection is in use per
  workspace (partial unique), managed by a PERSON holding
  `crm.team_manage` (`assertCrmStockManager`); it holds no credential. The
  providers are `SYNTHETIC`, in process over CRM's fixture tables
  (`CrmStockFixtureBalance` / `CrmStockFixtureMovement`, read-only to
  `app_user`), and `ERP_INVENTORY`, the workspace's own ERP stock (P25.3c,
  below); each outside stock system is a new sub-processor, and every
  provider is added at `stockAdapterFor` (`resolve.ts`), the one seam. A
  product is linked to
  one provider item, checked against the provider first and recording the
  provider's unit and the product's unit label; a link is EFFECTIVE or
  RETIRED, never rewritten (trigger), one effective per product and per
  item, and every change names the link it replaces (409
  `CRM_STOCK_LINK_CHANGED`) and a command id. Availability is read per
  order line in ONE batched provider call, with the provider's own source
  time: FRESH within `CRM_STOCK_FRESH_MS` (15 min, at most 5 min of future
  skew), STALE keeps its figures and never says there is enough
  (`sufficient: null`), UNAVAILABLE carries no figure (a failed batch makes
  every linked line UNAVAILABLE), zero is a FRESH answer, and a line whose
  unit differs is UNIT_MISMATCH, never converted. Deliveries and returns
  are MIRRORED from the provider by a person who works deals
  (`refreshCrmStockMovements`, `crm.deals_manage`, never a key), inline, at
  most 10 pages of 50; each movement is kept once per connection and
  provider source id (unique) with a hash of its content: the same content
  again is REPLAYED, other content is SOURCE_CHANGED (the first reading
  stands, audited), and one with no usable source id stops the read with
  the cursor left where it was. The pure `planStockMovement` applies a
  movement or REJECTS it with a reason (unknown order or item, cancelled or
  unconfirmed order, a unit that differs, an item not on the order, a
  delivery reference already used, delivering more than ordered, returning
  more than delivered), never trimming it. A movement the order already
  counted under the same kind and source id through ANOTHER connection (the
  read adapter switched with events pending) is `DUPLICATE_SOURCE_ID`
  (P10.H: before it, such a movement with no delivery reference, or another
  one, counted twice and could be issued a second delivery note); the trigger
  `crm_stock_movement_line_guard` holds the same limits. Each movement is
  written in its own transaction under the connection's refresh lock, the
  order's revision lock (the one cancelling takes), the order's row and its
  stock lock, so a delivery and a cancellation never both win; the order's
  status follows the net quantities (CONFIRMED, PARTIALLY_FULFILLED,
  FULFILLED) with a FULFILMENT event, and the timeline gets
  ORDER_DELIVERED / ORDER_RETURNED. The cursor moves only after a whole
  page, by a conditional update (`CURSOR_MOVED` when another read moved it);
  an expired cursor is read again from the start once. The order read
  carries delivered, returned and net per line. `CRM_STOCK_REFRESH_ACTIVE`
  (`order-brake.ts`) stops reading availability and movements; what was
  mirrored stays.
  The screens (P10.2b) are the order sheet's deliveries panel
  (`crm/orders/FulfilmentPanel.tsx`) and a page of CRM's admin section,
  `admin/crm/stock` (`admin.view` and `crm.team_manage`, an
  `adminNavigation` entry behind the same key). The panel shows ordered,
  delivered, returned and net per line and every movement read for the
  order, counted or refused with its reason. "Check stock" and "Read
  deliveries now" are offered only by the order's `can.checkStock` (a
  connection in use, reading not paused) and `can.refreshStock` (that, by
  a person holding `crm.deals_manage`); availability is read only when
  asked, and a line with no figure says so, never zero. The admin page
  lists every connection, in use or stopped, and a sheet per connection
  lists the provider's items with the product each is linked to: an
  unlinked item offers "Link a product", a linked one only "Unlink", so an
  item is never offered to a second product. The link dialog reads the
  chosen product's current link (`links?productId=…`) and names it as the
  link it replaces; a lost answer is sent again under the same command
  id, and `CRM_STOCK_LINK_CHANGED` shows the link as the server holds it
  and asks again under a new one. Unlinking asks first, and every
  connection change names the version on screen.
  ERP's stock as the provider (P25.3c, `src/lib/crm/stock/inventory-provider.ts`):
  CRM never imports ERP code. It asks the Platform registry
  `src/lib/modules/stock-read.ts` over `src/lib/modules/erp/stock-read.ts` (a
  SEAM), which on EVERY call checks that the workspace holds BOTH modules in
  full and reads in a READ ONLY transaction of its own; otherwise the adapter
  answers `NOT_OFFERED`, never earlier figures. `CRM_ERP_STOCK_PROVIDER_ACTIVE`
  (`inventory-provider-brake.ts`) is `false`: until it is released no workspace
  is offered the provider (409 `CRM_STOCK_PROVIDER_NOT_OFFERED`). A dispatch
  is a DELIVERY and a customer's or undelivered return a RETURN, under the
  source id `erp-mv:<movement number>`, for an order ERP names by CRM's
  reference (`SO-0001`); an UNDONE movement is told as the opposite one under
  the correction's own number, never dropped, so CRM nets to the same count
  whenever it reads. A frozen warehouse's figure is of its freeze and promises
  nothing, and while any warehouse in use is kept by another system the answer
  is incomplete, so no line reads as enough.
- **CRM's fulfilment and delivery notes** (P10.3a, `crm-orders.prisma`
  `CrmDeliveryNoteTemplate` / `CrmDeliveryNoteTemplateVersion` /
  `CrmDeliveryNote`, `src/lib/crm/delivery-note/`,
  `usecases/crm/delivery-note{s,-templates,-views}.ts`, routes
  `admin/crm/delivery-note-templates…`, `crm/delivery-note-templates`,
  `crm/fulfilment/…` and `crm/delivery-notes/[noteId]/document`).
  `crm.fulfilment` is the warehouse's key (OWNER and ADMIN by default, a
  person, never a key; `assertCrmFulfilment`): it reads CONFIRMED,
  PARTIALLY_FULFILLED and FULFILLED orders WITHOUT a price (number,
  references, the buyer's name and billing address, lines' labels, units
  and quantities, the deliveries and returns read, the notes issued) and
  issues delivery notes, and a role holding it without `crm.view` reads
  nothing else of CRM, no quote, deal, campaign, mail or private note.
  Fulfilment keeps reading an order whose account was made private. CRM's
  tables bind their rows to the modules whose `view` key the person
  holds, so a fulfilment transaction is OPENED with
  `crmFulfilmentDbContext(ctx)` (`policy.ts`), which binds CRM for a
  fulfilment worker and is the first argument of `runInTenantContext`
  and nothing else (`tests/unit/crm/fulfilment-binding.test.ts` reads
  every use): never hand it to a policy or a usecase, its `crm.view` is
  the binding's. A sales manager (`crm.team_manage`) keeps TEMPLATES: a
  label (unique per workspace by its folded key) and numbered versions,
  each a closed definition (`fields.ts`: at most ten controlled fields of
  kind TEXT, NUMBER, DATE or CHOICE with both languages' labels and their
  bounds, a closing line per language, whether lines show warehouse and
  lot), written once and hashed; a change is a new version, retiring is
  final, and every change names the template's version (triggers
  `crm_delivery_note_template_guard` / `…_version_guard`). A template
  previews as a DRAFT over a made-up delivery and stores nothing. A NOTE
  is issued for ONE APPLIED delivery read onto a confirmed order (a
  return is 409 `CRM_DELIVERY_NOTE_NOT_A_DELIVERY`; one note per movement,
  unique), from the template's LATEST version the person read (409
  `CRM_DELIVERY_TEMPLATE_CHANGED` / `…_RETIRED`), in English or
  Bulgarian, with only the fields the version takes, each checked by
  kind, and an address (typed, else the buyer's billing address). It is
  numbered per workspace (`DN-0001`), rendered and stored OUTSIDE the
  transaction, then committed under the workspace's note lock with a
  `FileRecord`, the bytes' SHA-256, the content hash and an
  `ORDER_DELIVERY_NOTE_ISSUED` fact on the account timeline; a command id
  replays the first answer (409 `CRM_DELIVERY_NOTE_COMMAND_REUSED`
  otherwise). Its delivery date is the movement's own, apart from the
  order's, the confirmation's and any payment's dates, printed as its
  calendar day in Bulgaria (`deliveryDayOf`, Europe/Sofia; P10.H: a
  delivery at 01:30 in Sofia is not the day before). The address and
  field values are encrypted; a note and a version are written once and
  `app_user` has no DELETE (trigger `crm_delivery_note_guard` also admits
  a note only for an APPLIED delivery of its own order). Every read of the
  PDF checks the bytes against the note and its file record (409
  `CRM_DELIVERY_NOTE_ALTERED`); fulfilment reads any note, anybody else
  under `crm.view` where they see the order, which carries its notes.
  Nothing here writes to a stock system, sends anything or posts stock.
  Notes purge with the workspace: U21's statutory period after a tenant's
  deletion is not held yet.
  The screens (P10.3b) are two pages. `crm/fulfilment` is fulfilment's
  list of confirmed orders (its one status filter in the URL,
  `order=<id>` beside it), linked from the CRM home for a fulfilment
  worker, and the home sends a person who holds `crm.fulfilment` and not
  `crm.view` straight there, because its counts are over records they may
  not open. Its order sheet reads the priceless order: the deliveries
  panel (no stock reads offered: its `can` says no to both), the notes
  issued, and "Issue delivery note" only for a delivery the read lists in
  `issuableMovementIds`. The issue dialog checks the template's fields
  with the server's own `parseFieldValues` before sending, previews the
  note as a DRAFT PDF from the same body, and keeps one command id per
  opening, so an answer that never arrived is sent again only by the
  person under that id; a template that changed meanwhile reads the order
  again and never prints what was not seen. The seller's order sheet
  lists the notes with their checksum and stored PDF. CRM's admin section
  gains `admin/crm/delivery-notes` (`admin.view` and `crm.team_manage`):
  every template, archived included, one dialog that adds a template or
  a version (field keys made from the English label, refused in place by
  the server's own `parseTemplateDefinition`), samples of every version
  in each language, rename, and archive (asks first, final), each naming
  the template version on screen; a stale refusal reads it again.
- **CRM's sales metrics** (P11.1a, `src/lib/crm/sales-metrics.ts`,
  `usecases/crm/sales-metrics.ts`, routes `crm/reports/metrics`,
  `crm/reports/metrics/[metricId]/records` and `…/export`, each a literal
  `requirePermission('crm.view')`). The metric DICTIONARY
  (`CRM_SALES_METRIC_DICTIONARY`, versioned, pure and client-safe) names six
  figures (open value, closed win rate, stage age, overdue tasks, accepted
  value, outstanding invoices) with their owner, scope, time basis,
  denominator, exclusions, freshness, cash meaning, reopening and late-event
  rules; `docs/inflect-business/sales-metrics.md` is its reading for people,
  and a unit test parses its tables against the object, so change both or
  neither. Each figure is built from ONE where clause that its headline, its
  records page and its export all read (open value is the board's own
  `dealListWhere`, overdue tasks the overdue list's `crmTaskModuleQuery`
  counted by `countModuleTasksInTx`), so a headline never counts a record the
  caller cannot open and a drill-down sums to it. Money is per currency,
  EUR first, never converted. Won and accepted value are never cash: the only
  money received is the settled part of an issued invoice, from a balance
  reading, and settled and outstanding count only invoices holding money of
  that kind. Missing is not zero: outstanding invoices are `UNAVAILABLE`
  (`BALANCE_NOT_OBSERVED`, `BALANCE_STALE`) while any issued invoice has no
  fresh reading, a win rate with nothing closed is `null`, and a read past
  its cap (50,000 open deals, 2,000 invoices) is `TOO_MANY_RECORDS`, never a
  figure over part of the population. Deal figures read one pipeline (the
  default unless named); accepted value and invoices span pipelines unless
  one is named. A period is `from`/`to` (days in the caller's own zone) or
  `days` (1 to 366, default 90) ending today, so a saved relative period
  stays relative. Finance reads every issued invoice, anybody else those of
  deals they see, and there counts by payment state and no amount: the
  outstanding and settled totals and each record's are null
  (`amounts: 'FINANCE_ONLY'`, in the dictionary and on the answer), and the CSV
  has no such column; `currencies` still names the currencies of those invoices. Nothing is stored: every figure is rebuilt from source rows
  on each read. An export (at most 10,000 rows, `toCsv`) is audited
  `CRM_METRIC_RECORDS_EXPORTED` with the metric and the row count.
  The screen (P11.2) is `crm/reports`, a CRM rail destination (MAIN, no
  back link): six cards from the dictionary (`KPIStat`, a `ProgressBar` for
  the win rate, a `StatusBreakdown` of open deals by stage, `MoneyTotals`
  per currency) under one set of URL filters (`period` preset or `from`/`to`,
  `owner`, `pipeline`, `currency`, and `metric` for the open drill-down).
  `report-ui.ts` maps that query to the figures, the records and the export
  paths, so a card drills into its own rows and the CSV is the API's route
  under the same query, never an export of the screen's own. The period and
  owner are saved per workspace in the browser as RELATIVE presets and apply
  only to a visit whose URL names neither. A figure the API marks
  `UNAVAILABLE` says why instead of drawing a zero, and won and accepted
  value say they are not money received.
- **A module's automation rule is a row of the one backbone** (P11.3a,
  `crm-automation.prisma`, `src/lib/crm/automation-rules.ts`,
  `usecases/crm/automation-{rules,sweep,firings}.ts`, routes
  `admin/crm/automation-rules…`, each a literal
  `requirePermission('crm.team_manage', …)`). CRM's idle-deal rule is an
  `AutomationRule` whose `sourceModule` is CRM: set at creation and frozen,
  with its trigger (`CRM_DEAL_IDLE`, a MODULE event, never in the legacy
  catalogue), action (`{ module, kind }`), author and chain fields frozen by
  the trigger `automation_rule_module_guard`, and the RESTRICTIVE
  `module_visibility` on `AutomationRule` and `AutomationExecution` (bound by
  `app.held_modules`). Every owning-client read of rules names
  `sourceModule` (`null` for the legacy product's, else
  `moduleOfAutomationEvent(event)`), held by
  `tests/guards/automation-owning-client-rule-reads-name-the-module.test.ts`
  with no allowlist; the generic rule usecases refuse a module event
  (`MODULE_EVENT_OWN_RULES`). Its configuration is REVISIONS
  (`CrmAutomationRuleRevision`, one per changed config hash, numbered, written
  once; a relabel or a status change writes none); a change names the
  revision it read (409 `CRM_STALE_VERSION`). Paused is the backbone's
  DISABLED; archived is final. Only a PERSON holding `crm.team_manage`
  manages one, and a rule ACTS AS ITS AUTHOR: it reads only the deals the
  author sees, and stops (`AUTHOR_NOT_AUTHORISED`, a run row and a FAILED
  execution) once the author leaves or loses the key. The Platform's
  four-hourly `module-automation-sweep-dispatch` enqueues
  `crm-automation-sweep` per workspace with an enabled CRM rule (the executor
  registry pauses it where CRM is not held); the sweep writes one
  `CrmAutomationRun` per rule and emits one `CRM_DEAL_IDLE` per deal on the
  bus, creating nothing. The run's id is chosen BEFORE anything is emitted
  and named by every event (`runId`, also in its stable key), execution
  result, firing and `CRM_AUTOMATION_RULE_FIRED` audit row, and a run that
  stops part way is still recorded with what it sent (P11.H): never write the
  run row under an id of its own again. The event dispatcher claims an execution and hands a
  module rule to `runModuleRuleAction` (`src/app-layer/automation/module-actions.ts`,
  the ONE seam to each module's `automation-actions.ts`), which asks the
  module is held WHEN IT RUNS, then CRM's action decides everything again
  under a per-rule lock: brake, author, ENABLED, the event's revision still in
  force (`REVISION_SUPERSEDED`), the deal visible, open, unchanged since the
  event's idle period, in the pipeline, idle long enough, not fired for this
  period, out of its cooldown, under the daily limit. Only then one follow-up
  task (`createCrmTaskInTx`, the shared engine, keyed by rule, deal and
  period) and one `CrmAutomationFiring` (unique per rule, deal and idle
  period, the period being the deal's `updatedAt`) in one transaction; any
  change to the deal starts a new period. A skip settles the execution
  SUCCEEDED with its reason, a refusal of authority FAILED. Runs and firings
  are written once (`crm_written_once`, every role). The preview plans with
  the same pure rules and reads only. `CRM_AUTOMATION_ACTIVE`
  (`src/lib/crm/automation-brake.ts`) is the brake: runs record BRAKE and a
  queued event creates nothing. The page (P11.3a2) is
  `admin/crm/automation-rules`, a page of CRM's admin section (`admin.view`
  and `crm.team_manage`): one list, archived rules included, a dialog that
  makes or changes a rule and previews it first (the preview is shown only
  while the form is unchanged), and a sheet per rule with its revisions, runs
  and follow-ups. A new rule starts paused and is turned on from its sheet; a
  change sends only what differs with the revision on screen; a rule whose
  author lost the standing says it follows up nothing.
- **An organization's CRM rule templates** (P11.3b, `crm-automation.prisma`
  `CrmRuleTemplate` / `CrmRuleTemplateVersion` / `CrmRuleTemplateApplication`,
  pure merge in `src/lib/crm/rule-templates.ts`,
  `usecases/crm/rule-template{s,-apply}.ts`). A template is CONFIGURATION
  only (the rule's label, numbers and follow-up title; never a record, a
  person, a pipeline or a credential; text refused with the egress scanner's
  secret rules and the template's own address rules, an e-mail address or a
  telephone number, which the egress rules do not look for (P11.H),
  `CRM_RULE_TEMPLATE_SECRET`), kept by the ORGANIZATION (no
  `tenantId`) and changed only by a new numbered version, written once
  (trigger). The organization's administrators write it at
  `/api/org/:slug/crm/rule-templates…` (`canManageModules`; reading takes
  `canViewPortfolio`), refused `MODULE_NOT_HELD` unless the organization
  holds CRM, each change one `ORG_CRM_RULE_TEMPLATE_CHANGED` row carrying ids,
  numbers and the values' hash, never the text. Those routes are CRM's
  (`org-api:crm`, the manifest's `orgApis`): the module gate classifies an
  organization API under a module root as `org-module` with `api: true`, and
  the edge answers it 404 while no workspace holds the module, as it sends
  the organization's module pages home. Each WORKSPACE previews, applies and
  rolls back in its own admin section (`admin/crm/rule-templates…`, a
  person holding `crm.team_manage`), reading only its own organization's
  templates and its own rules, so nothing is copied between workspaces. Its
  acts on one template are a numbered history (the trigger
  `crm_rule_template_application_guard` holds the sequence, the
  organization and the rule's module); the latest act names the linked rule
  and the template values it last set (its BASELINE). The merge is three
  ways, per field: a field still at its baseline takes the template's value,
  any other is a LOCAL OVERRIDE and stays, reported as kept. The first apply
  makes a new PAUSED rule (the manager its author); the version applied last
  again writes nothing (`application: null`); a rollback undoes the latest
  act by the same merge, back to the act before it, or, undoing the act
  that made the rule, archives the rule where the workspace never changed it
  and otherwise only ends the link (`UNLINKED`), so a rollback never deletes
  or overwrites what a workspace wrote. An archived CRM rule is renamed
  `CRM (archived <id>): <label>`, because `AutomationRule` names are unique
  per workspace and a later apply makes the rule again. Each act names the
  latest act read (409 `CRM_STALE_VERSION`) and a command id (replayed), and
  takes turns under an advisory lock, then the rule's row lock. A retired
  template is applied nowhere new and still rolls back where it is linked.
  The screens (P11.3b2) are two pages. The organization's
  `/org/:slug/crm/templates` (a CRM page, `orgPages`, behind the module gate;
  `canViewPortfolio` reads it, `canManageModules` writes) lists every
  template, retired ones too, and opens one beside the list from
  `?template=`, read on the server: its newest values, each version with the
  fields it changed, and each workspace's standing as of its latest act (its
  version, outcome and whether its rule is still linked; nothing of the rule
  itself). Writing a template or its next version is one form whose command
  id is kept while the same change is sent again; a version names the one
  read, and a stale refusal reads the page again. Each workspace's
  `admin/crm/rule-templates` (CRM's admin section, `admin.view` and
  `crm.team_manage`) lists the templates it may apply with where it stands
  (not applied, a version in force, no longer linked) and a newer version
  when one is offered; a template's sheet shows the server's apply and
  rollback plans field by field, kept local fields marked, offers Apply only
  where the server would take it (not retired, the name free, not already in
  force), sends the act the preview followed, and keeps its command id across
  a lost answer. Their shared pure helpers are `src/lib/crm/rule-template-screens.ts`
  (one route surface never imports another's), and every outcome badge is
  keyed on the server's `CrmTemplateApplicationOutcome`, so a new outcome
  fails tsc.
- **ERP's stock, purchasing and sales orders** (P25, `erp-stock.prisma`,
  `erp-purchasing.prisma`, `erp-sales.prisma`, `usecases/erp/`, notes
  `docs/implementation-notes/2026-12-22-erp-*.md`). Stock is an append-only
  journal with ONE writer, `postStockMovementInTx` (`stock-journal.ts`);
  balances, reservations, serial receipts, cost events and every counter and
  receiving or dispatching status on an order are written by the journal's
  line triggers, never by code. Quantities are decimal text computed only in
  `src/lib/erp/quantity.ts`, and one that does not convert exactly is
  refused. A warehouse is written by one system at a time; an ERP window
  opens, and a movement is corrected or undone, only as a two-person act.
  A month's deliveries read names again, in `recordedLate`, what was written
  down after the month ended in Sofia; it moves no figure.
  Keys are `erp_inventory.*`: `view`, `warehouse` (moves stock), `purchasing`,
  `sales` (writes, confirms, cancels and closes sales orders: OWNER, ADMIN and
  EDITOR, a person, in no API-key scope), `manage` and `approve` (OWNER and
  ADMIN). A purchase order is approved by somebody who neither wrote,
  last edited (`revisedByUserId`, stamped on every edit by the guard trigger from
  `app.user_id`, so an older build cannot leave it stale) nor submitted it. A SALES ORDER is confirmed by whoever writes it, unless the
  workspace asks a second person (`ErpPurchasingPolicy.salesOrderSecondPerson`,
  off by default, set by a person holding `manage` on the sales orders page):
  then by an `approve` holder who wrote neither the order nor its last edit.
  The rule is read under the shared advisory lock
  `erp-sales-confirm-rule:<tenant>`, which a change of it takes alone, the
  confirmation records it (`confirmRule`), and the trigger
  `erp_sales_order_guard` holds both. An order sends only what is reserved for
  its own line; CLOSED ends one whose rest is not wanted (nothing still
  reserved, a closed reason), final for reserving and sending while returns,
  outcomes and undoing a dispatch stay possible. An invoice moves no stock,
  and a sales order shows no purchase cost. Prices are read through
  `seesPurchasePrices` / `seesSalesPrices` (`usecases/erp/policy.ts`): somebody
  who only handles goods gets `null` and `pricesShown: false`, never zero, in
  every read and command answer. A new answer that carries a price asks them.
- **ERP's records in the command palette** (#6957, `usecases/erp/search.ts`,
  `erp/search/quick`). Items and orders for `erp_inventory.view`, ledger accounts
  and assets for `erp_accounting.view`; a holder of one gets its groups alone.
  Employees, pay, the bank and payments are never searched, no figure is ever in
  the answer, and a customer's or supplier's name finds their orders, because
  neither has a page. 
- **Commercial rights are an organization's, per offer, and grant nothing**
  (P12.1a, `prisma/schema/modules.prisma` `OrganizationModuleSubscription` /
  `ModuleBillingEvent`, `src/lib/billing/module-plans.ts`,
  `src/lib/billing/module-subscription-transitions.ts`,
  `usecases/module-subscriptions.ts`). CRM and ERP are sold apart or
  together as Inflect Business (`OFFER_MODULES`); PM is not governed by them,
  and GRC and Audit keep the workspace plans of `entitlements.ts`. A
  module's commercial term (`commercialTermsOf`: FULL, READ_ONLY or NONE) is
  the best of the subscriptions covering it: hosted, none is NONE;
  self-hosted, none is FULL. Trial and a failed payment keep full use until
  their grace ends, then read only; a suspension reads only; an ended
  subscription is NONE, with export open until its exit window closes; a
  status or offer this build does not know is NONE. The term is eligibility
  only: it never grants a module, never switches one on for a workspace and
  never restores a withdrawn grant (the reader intersects it, from P12.1b).
  ONE writer, `recordModuleBillingEvent`, reached only by the platform
  operator's route (`admin/organizations/[slug]/module-subscriptions`,
  platform key, `SANDBOX` / `OPERATOR` events) and, for what a card pays
  for, by the Stripe webhook and once a day by the lifecycle job through
  `applyCardPayments` (`STRIPE`, 8.7a: the customer's subscriptions as Stripe
  holds them now, never the event's; a daily reading writes a difference only;
  `docs/billing.md`, "How a card pays for modules"; paid checkout itself is
  off while U07 is open). Under the organization's advisory lock it logs every event with
  its outcome beside the subscription it moved: the same provider and id
  again replays the first outcome, the same id with other content is 409
  `MODULE_BILLING_EVENT_ID_REUSED`, an event no later than the
  subscription's `lastEventAt` is STALE (so an upgrade replayed after a
  downgrade never returns), and every APPLIED or IGNORED event moves
  `lastEventAt` (trigger `organization_module_subscription_forward_only`:
  version plus one, a later event, offer and organization frozen). The log
  is written once (trigger); `app_user` deletes from neither table. It keeps
  what the planner read, `seatsStated` included (a stated NULL count is
  unlimited, an unstated one keeps the subscription's), so folding it
  through `planModuleBillingEvent` in received order gives the stored
  subscriptions again.
  `MODULE_PLAN_CHANGES_ACTIVE` (`module-plan-brake.ts`) refuses every event
  before it is recorded, so a redelivery applies once released.
  `tests/guards/module-subscription-single-seam.test.ts` holds the writer,
  and holds `module-grants.server.ts` as the subscriptions' one ACCESS reader.
- **The commercial term is the module gate's fourth term, and READ-ONLY
  reads and does nothing else** (P12.1b, `src/lib/server/module-grants.server.ts`).
  `accessByWorkspace` intersects flag, grant, opt-out and term and splits each
  workspace's modules into `full` and `readOnly` (NONE is not held). A request
  context (session and API key) carries every readable module in
  `heldModules` and the read-only ones in `readOnlyModules`;
  `withHeldModules(set, held, readOnly)` keeps only a read-only module's
  `view` / `*_view` keys (`isModuleReadKey`), and the API gate
  (`assertModuleAdmitsRequest`) admits only GET and HEAD under its root,
  refusing any other method with a 403 `MODULE_READ_ONLY` before the handler.
  The page gate (`tenantSlugMayReadModule`) and the data gate
  (`assertTenantHoldsModule`) admit it. Everything that ACTS stays on the
  FULL-only readers (`readHeldModules`, `readHeldModulesById`,
  `readHeldModulesByTenantIds`, `heldByWorkspace`, `tenantHoldsModule`): the
  job and system contexts, the automation executor, the email outbox, task
  reminders, the organization console and the public intake, booking and
  quote links. A read-only module's job pauses (`MODULE_READ_ONLY`), and its
  outbox events are held back with that code, never left waiting (they would
  fill the oldest-first claim) and never replayed when a payment restores the
  term. Never widen an acting reader to read-only: a lapsed term must stop
  work, not merely hide buttons.
- **A module bought by the seat is a PERSON's only with a seat that ranks
  within the count** (P12.1c; owner decision 2026-12-19, a named seat per
  person per module). `OrganizationModuleSeat` is an organization's: RESERVED
  for a pending invitation, CLAIMED by the person who redeems it or is given
  it, RELEASED for good (trigger `organization_module_seat_forward_only`; one
  live seat per person per module and one reservation per invitation per
  module, partial uniques; no DELETE for `app_user`). ONE writer,
  `usecases/module-seats.ts`, and every write that can add a live seat first
  asks the SECURITY DEFINER `organization_module_seat_count`, which takes the
  per-organization, per-module advisory lock for the rest of the transaction,
  releases a seat whose holder is no longer an ACTIVE, non-confined member of
  a live workspace of the organization (`HOLDER_LEFT`) and a reservation whose
  invitation closed (`INVITE_CLOSED`), then counts; for `app_user` it refuses
  unless `app.tenant_id` is a live workspace of that organization. The count
  is `commercialTermsOf`'s `seats` (the sum over the deciding FULL
  subscriptions; `null`, unlimited, needs no seat, nor does self-hosting with
  no subscription or a read-only module). The ONE access reader is
  `module-grants.server.ts`: given a person (`readModuleAccess(tenant,
  person)`), a module whose seats are finite moves from `full` to `unseated`
  unless they hold a CLAIMED seat ranked (claimedAt, then id, counting only
  seats whose holder still keeps one, `seatHolderMembership`) within the
  count: the SECURITY DEFINER `organization_module_seated_people` says who,
  asked in that file alone (`seatedAmong`). A module that offers, asks or
  tells people by itself leaves out those without one, in its own transaction
  (`peopleWithoutSeatInTx`; Islestone's `PmMemberRepository` does). So a
  lowered count takes the module from the latest seats first and
  gives it back when raised, with no sweep. A person is named by a session,
  an API key (its creator's seat), a member's or initiator's job, a rule's
  actor, the navigation and the module layouts; a workspace-only question (a
  job's own context, a public link, the organization's console) is the
  workspace's. Unseated: the API gate refuses the module's paths 403
  `MODULE_SEAT_REQUIRED`, its keys are off, its pages go to the edition home;
  GRC and Audit are untouched. An invitation may ask `seatModules` (CRM, ERP;
  `MODULE_SEATS_EXHAUSTED` refuses it whole, writing no invitation); a
  re-invitation releases the old reservation (`INVITE_REPLACED`), a
  revocation releases it (`INVITE_REVOKED`), redemption claims it, or
  releases it `ALREADY_SEATED`, and a confined role never takes one. The
  organization's owner or admin lists, assigns and releases seats at
  `/api/org/:slug/module-seats` (`canManageModules`), audited
  `ORG_MODULE_SEAT_CHANGED` with the person by id.
  `tests/guards/module-seat-single-seam.test.ts` holds the writer, the lock
  before every seat-adding write and the one access reader.
- **A workspace owner exports a module's records after its term, through the
  Platform, and only through the module's exporter** (P12.2a,
  `usecases/module-owner-export.ts`, `src/lib/modules/exports.ts`, route
  `admin/module-exports/[moduleId]`). The export is open while the
  organization's right to the module stands in any form (FULL or READ_ONLY)
  or its exit window is open (`commercialTermsOf`'s `exportOpen`), for a live
  grant and a released module. `readModuleExportStanding` in
  `module-grants.server.ts` decides, and it ignores a workspace opt-out, so an
  owner may recover what the workspace wrote before it switched the module
  off. A revoked grant closes it at once: a window never restores a withdrawn
  grant. It is a Platform route (`admin.tenant_lifecycle`; a person only, so
  an API key, an agent or a job is refused with an `AUTHZ_DENIED` row), so it
  answers while the module's own routes refuse. It reads in ONE read-only
  transaction whose context alone holds the module, read-only
  (`exportReadContext`, unexported), so the module's row policies admit that
  read and nothing else, and the person's own context never gains the module.
  Module code is reached only through the module's declared exporter,
  `src/lib/modules/<m>/exports.ts` (a SEAM from the registry), whose
  `readPage` loads the module's own usecase per page. CRM's contract is
  `inflect-crm-export/1`: accounts, people, account-person links, leads, deals
  and quote revisions, 200 a page by id, each record the owner may see (a
  seller's private record stays the seller's), amounts as decimal text.
  Timelines, notes, mail, bookings, documents and consent history are not in
  `/1`; a later version adds them. Every page is audited
  `MODULE_RECORDS_EXPORTED` with counts, never rows. ERP's contract is
  `inflect-erp-export/1`: customers, suppliers, items, journals and their lines,
  sales documents, bills, open items and stock movements, never payroll, people
  or bank accounts. PM is not governed. Nothing is purged when a window closes.
  `tests/guards/module-owner-export-single-seam.test.ts`
  holds the seam.
- **A payment nobody can confirm holds the subscription until the operator
  reconciles it** (P12.2b, `OrganizationModuleSubscription.paymentHeldSince`,
  `planModuleBillingEvent`). A `PAYMENT_UNCERTAIN` event (the kind was
  declared with the enum in P12.1a, so no deploy meets it unknown) holds the
  subscription from the event's time and changes nothing anybody holds: a
  module in use stays in use, a read-only one stays read-only. While held,
  an event that would give more (`raises`: ACTIVE from another status, more
  seats, NULL being unlimited) is REFUSED `PAYMENT_HELD` and logged, whoever
  sends it, the operator's own ACTIVATED included; an event that gives less
  applies and keeps the hold. Only the operator's payment result
  (`RECONCILING_PROVIDER`, PAYMENT_SUCCEEDED or PAYMENT_FAILED) ends it, in
  the same write as its usual effect. The doubt reaches the hold's modules:
  the writer counts the organization's other held subscriptions whose offer
  shares a module (`heldOnSharedModule`), and while one exists an offer may
  neither be created nor give more (`PAYMENT_HELD_FOR_MODULE`; a Business
  trial must not reopen a held ERP) unless the event is the operator's
  payment result. An offer sharing no module (CRM beside a held ERP) is not
  touched. The forward-only trigger holds the same for any writer: no raise
  while held, a hold keeps its start, only an `OPERATOR` write clears it, and
  a CHECK keeps the hold no later than `lastEventAt`.
- **A subscription's term moves by the calendar; the daily lifecycle pass
  only tells people and ends what nobody will pay** (P12.2c,
  `src/lib/billing/module-lifecycle.ts`, job `module-subscription-lifecycle`,
  07:35 UTC). Nothing has to run for a trial to end or a grace to lapse: the
  gate reads the term on every request. The pass ENDS a subscription lapsed
  read-only for `MODULE_LIFECYCLE.readOnlyDaysBeforeEnd` (30) days whose
  payment is not held, through the one writer as a `LIFECYCLE` `ENDED` event
  (`offboardLapsedModuleSubscription`, event id
  `lifecycle:ended:<subscription>:v<version>`, so a second pass or a stale
  row ends nothing twice); a SUSPENDED or held subscription is never ended
  by it, and the plan-change brake pauses it. `LIFECYCLE` is not an
  operator provider: the platform route's schema still takes SANDBOX and
  OPERATOR only. NOTHING IS PURGED, then or when the exit window closes: a
  purge is a retention decision. The pass also decides each module's notice
  once per organization (`moduleNoticesOf`: trial ending, either grace,
  read-only with its end day or until paid, suspended, ended, export
  closing; nothing while any covering subscription is ACTIVE) and rings a
  `GENERAL` bell, `sourceModule` NULL, once per notice
  (`MODULE_LIFECYCLE:` dedupe key with the notice's stored anchor) for the
  ACTIVE owners and admins of every workspace the module was given
  (`readModuleTermAudience`, the gate file's read: released, granted, not
  revoked); a workspace that opted out hears only about the export. The
  brake does not pause notices.
- **An organization's owner may start a module's trial; paid checkout stays
  off** (P12.2d, `startModuleTrialAsOwner` and `readModulePlansForOrganization`
  in `usecases/module-subscriptions.ts`, routes `/api/org/:slug/module-plans`
  GET and `/module-plans/trials` POST, both `canManageModules`; the trial is
  the ORG_OWNER's alone, refused to an org admin with an `ORG_AUTHZ_DENIED`
  row). A trial is a `SANDBOX` `TRIAL_STARTED` event through the one writer,
  audited `by: 'organization-owner'` with the owner as actor, event id
  `owner-trial:<org>:<commandId>`: the same command replays its first answer
  (a double click included, which re-sends at the recorded time), and the
  same id for another offer is 409 `MODULE_TRIAL_COMMAND_REUSED`. The pure
  `moduleTrialRefusal` (`src/lib/billing/module-trial.ts`) asks in order: an
  Audit edition, self-hosted billing, every module of the offer granted to
  the organization (`readOrganizationGrantedModules`), and no subscription,
  of any state, on an offer sharing a module, so a module is tried ONCE
  whichever offer carried it (a CRM trial then Business is refused). A trial
  carries no seat count, and the plan-change brake pauses it.
  `MODULE_PAID_CHECKOUT_ACTIVE` (`src/lib/billing/module-checkout-brake.ts`)
  is `false` and the plans read reports `paidCheckout: 'OFF'`: no price, no
  provider and no Stripe mapping exists until the paid terms (U07) are
  approved.
- **The organization's modules page shows the plans and the switches, and
  decides nothing itself** (P12.3a, `/org/:slug/modules`, the Manage group's
  "Modules and plans", shown and served only with `canManageModules`; the
  page answers `OrgForbiddenPage` before it reads anything). It reads, on the
  server, `readModulePlansForOrganization` and `getOrgModuleSettings`, and
  renders three things from them: each offer's plan (status, trial and grace
  ends, the exit window, seats, a payment hold), each module's term (access
  and phase, as the gate reads it), and one switch per workspace and granted
  module (the U26 opt-out). "Start trial" is offered exactly where the read's
  `trialRefusal` is null and `canStartTrials` (an org owner) is true, and the
  refusal is shown by its code otherwise; the dialog keeps one command id per
  opening, so a retry replays the first answer (`owner-trial:<org>:<id>`).
  Switching a module off asks first (nothing is deleted; the records come
  back when it is on again), switching on saves at once, both through
  `PUT /api/org/:slug/modules`, and a refusal is shown in that workspace's
  row. Paid checkout reads as off (`paidCheckout: 'OFF'`) and self-hosted
  billing as every held module open in full; no price is shown. Between the
  plans and the switches sit the seats (P12.3a2): per granted module, the
  count its plans buy and each live seat with its holder or invitation.
  "Seat" is offered only while the module is held in full and a seat is
  free; its dialog lists `GET /api/org/:slug/module-seats/candidates`
  (`listModuleSeatCandidates`: each ACTIVE, non-confined member of a live
  workspace of the organization without a CLAIMED seat of the module, which
  is exactly whom `assignModuleSeat` takes, read by id because names are
  encrypted, and sorted in memory). Releasing asks first. After either act
  the page is read again, so every count is the server's. The org edition
  rule is an allowlist, so an Audit firm never reaches the page.
- **A new workspace keeps the modules its creator chose, decided in the
  creating transaction** (P12.3b, `createTenantUnderOrg`, body `modules`).
  The choice is the U26 opt-out written at birth, by the grant writer
  (`org-module-grants.ts`, whose three new verbs have `org-tenants.ts` as their
  one caller): `planNewWorkspaceModulesInTx` takes the organization's grant
  lock and reads its live grants and mode BEFORE the workspace row,
  `applyNewWorkspaceModulesInTx` writes an opt-out per unchosen module after
  it, and a module the organization does not hold refuses the whole creation
  (409 `MODULE_NOT_GRANTED_TO_ORGANIZATION`, nothing created). Absent keeps
  every granted module, as before; the choice only narrows, and a module
  granted later still reaches the workspace. Each opt-out is audited
  `ORG_MODULE_WORKSPACE_OPTED_OUT` with `atCreation: true`, after the commit.
  The response then carries `access`, the server's review of the result
  (`readModuleAccess` for the creator: FULL, READ_ONLY, NEEDS_SEAT, NOT_HELD
  or SWITCHED_OFF per granted module, the mode, the admins provisioned),
  null when it cannot be read; the form shows it, and "Open workspace" goes
  to the first module held in full in explicit mode (else the workspace's
  tasks, never the dashboard that mode refuses), otherwise to the framework
  or dashboard as before. In explicit mode the form offers no framework.
- **The owner's export, agents by module and CRM's first lead are screens
  over the server's own reads** (P12.3c). `admin/modules` shows a section
  per module whose export is open or whose window closed
  (`ModuleRecordsSection`, three explicit reads of
  `admin/module-exports/<M>`), and a download reads EVERY page of one kind
  before it saves a file (`collectModuleExport`): a refusal, a failed or
  misshapen page, a changed contract, a repeated cursor or
  `MODULE_EXPORT_MAX_PAGES` saves nothing, never part of a kind. The AI
  features page shows "Agents by module" (`readModuleAgentUsage`, route
  `admin/module-agent-usage`, `admin.view`, a Platform root): per module the
  workspace holds in full or read only, its agent tools in this build, the
  agents not retired granted one, the module tool calls of the last 30 days
  from the funnel's `MCP_TOOL_INVOKED` rows, and its MODULE proposals by
  status. Counts only, the grant read capped and `truncated` past it. It is
  the Platform's read of the agentic tables; module code still reads none.
  An empty CRM (no account, no open lead) offers its first lead or an import
  on the CRM home, as the person's keys allow; `crm/leads?new=1` opens the
  new-lead form for a `crm.leads_manage` holder and the parameter is cleared
  when it closes. ERP has no opening balances to offer until its ledger
  phase.
- **ERP's bank reconciliation** (P20, `erp-bank.prisma`, `src/lib/erp/bank-*.ts`,
  `usecases/erp/bank-*.ts`). Reading any of it takes `erp.bank_view`, held by a
  person and never by an API key; writing takes the books' own key beside it.
  A STATEMENT comes from a file through a mapping or from a read-only feed
  under a recorded consent, and its lines are never changed.
  `ErpBankMovement` is one real transaction, and `bank-identity.ts` is the one
  place that decides whether a line is a new one: only ONE origin (a mapping, a
  feed connection) tells two transactions apart; between origins, equal
  amounts within three days wait for a person and count nowhere until
  decided. Never let an order of arrival, or a bank id from another origin,
  settle it. A feed page, its cursor and its checkpoint commit together,
  conditional on the cursor and consent as they were read; a balance that does
  not follow is a GAP a person rolls back or accepts. A suggestion or a
  proposal posts nothing. Approval is a second person's (never the
  proposer's, `ERP_BANK_SELF_APPROVAL`) unless the workspace's
  `ErpBankApprovalSetting` says one person may do both (owner decision,
  2026-12-22: off by default, switched either way by an approver in person at
  `admin/erp/bank-match-approval`, naming the version read, audited). What one
  person decided says so for good (`decidedAlone`, `unmatchedAlone`, the
  reversal journal's `approvedAlone`), and triggers refuse those marks while
  the setting is off, and on any journal that is not a bank match's reversal.
  Never let another posting borrow it. Approval posts through
  `postErpSourceEvent` with its allocations in the same transaction; undoing
  is requested and approved the same way, by a linked reversal. An approval,
  an undo and a returned payment take the book's lock first, or cash leaves
  the books twice. The reconciliation is computed on every read, names each
  outstanding item, and is never RECONCILED while a line waits. The brakes are
  `src/lib/erp/bank-brake.ts` (feeds; suggestions and agent proposals, never a
  person matching by hand). FEEDS SHIP OFF (`ERP_BANK_FEEDS_ACTIVE = false`,
  owner decision, 2026-12-22: statement files only), and the screens show no
  feed until one exists. The only feed
  provider is synthetic: a real one is a new sub-processor with its notice
  window, added at the feed's resolver, and nothing here starts a payment
  (U12). A match says nothing about a fiscal receipt or a filing.
- **ERP's employment records** (P22, `prisma/schema/erp-hr.prisma`,
  `usecases/erp/hr/`, `src/lib/erp/hr/`, routes and pages under `erp/hr`). A
  person is the HR directory's `Employee`, which ERP reads and NEVER writes,
  nor any directory table: a termination opens shared-engine steps and starts
  no leaver action. Every usecase asks `assertErpHr`
  (`policy.ts`), a PERSON, never a key, agent or job. Nobody changes their OWN
  employment record (owner decision 2026-12-22): `own.ts` decides whose it is
  by the linked account or the directory's work address, every write asks it,
  and `can` offers nothing; asking for one's own leave stays. Steps are tasks
  of the audience `ERP_HR` (whoever holds `erp_hr.manage`), or
  `ERP_HR_RESTRICTED` for a restricted employment. Pay, the ЕГН, a register
  record's contents and any restricted employment take `erp.payroll_view`; a
  sickness's kind and document take `erp.medical_view` (both held per person,
  U20). A manager (`team_view`) sees only the dates their CURRENT reports are
  away, never the kind. No refusal, audit row, task title, cursor or count may
  say more: audit rows carry ids, step titles an employment number, and a
  cursor a place in the list. Reads of pay, of a statutory record and of
  restricted absence details are audited (`ERP_PAY_READ`,
  `ERP_STATUTORY_RECORD_READ`). Contract versions are written once; an
  AMENDMENT or CORRECTION adds one, and `lib/erp/hr/contracts.ts` alone
  decides which is in force on a day. Each HIRE, AMENDMENT and TERMINATION is
  an `ErpEmploymentEvent` with its НАП deadline; a filing is an
  `ErpEmploymentSubmission` kept as filed, and nothing is sent (U17): a person
  files at the portal under a live mandate and records the result. An
  employment is ACTIVE only with an accepted hire record and the employee's
  copy (usecase and trigger). Correcting terms the register already accepted
  sets the event's `correctBy`, the day a correcting record is owed
  (`syncCorrectionOwedInTx`); an amendment is withdrawn only once the contract
  says again what it said before. A planned shift is confirmed as worked by
  recording a WORKED one naming it (`plannedShiftId`, once per plan), and
  the person who confirmed it never approves it. Shifts, absences and the insert-only
  `ErpLeaveEntry` ledger feed `ErpTimeMonthApproval`: a month is approved only
  after its last day, by somebody shown every line, against the content hash
  they read, and reopened only by a recorded act whose next revision pays the
  difference. Somebody whose start has passed by the month's end and whose hire
  is not registered is named as a warning, outside the content hash; a
  restricted one only to `erp.payroll_view`, with no unnamed line. Take `lockTimeMonthsInTx` before `lockEmploymentInTx`, both
  FIRST in the transaction. Every update bumps `version` by exactly one
  (triggers). Kept 50 years (U21): a DSAR erasure RESTRICTS
  (`src/lib/modules/erp/erasure.ts`), one way, and drops the account link; the
  tenant purge keeps the ten tables. Their write-once triggers admit a re-wrap
  under a new master key as well as to the workspace's. The brakes are
  `src/lib/erp/hr/brakes.ts`.
- **ERP's issuer routing** (P14.3, `usecases/erp/routing.ts`, trigger
  `erp_routed_source_guard`). A source revision is bound once to the issuer in
  force on its day, and a settled binding is final with ONE exception: a held
  EXTERNAL_HANDOFF source a reviewer CONFIRMED takes its document's reference
  afterwards, once, naming the version read, and stays REVIEWED
  (`takesReferenceAfterReview`; a voided or native one never). It counts as
  issued outside for the second-approver rule either way.
  Issuing or voiding the invoice of a `CRM_INVOICE_REQUEST` appends ERP's own
  event in the same transaction, whose job (`erp-crm-request-answer`) hands CRM
  a copy in CRM's contract `crm-invoice-issued/1`; ERP never asks whether CRM
  is held.
- **ERP's payroll** (P23, `prisma/schema/erp-payroll.prisma`,
  `usecases/erp/hr/payroll/`, `src/lib/erp/payroll/`, routes and pages under
  `erp/hr/payroll`). Preparing takes `erp_hr.payroll_prepare`, approving
  `erp_hr.payroll_approve`, and every act `erp.payroll_view` beside it
  (`gate.ts`): a PERSON, never a key, agent or job. Rules are code, dated by
  the month the work was done in (`rulesets.ts`); a month outside them has no
  payroll, a changed rule is a new hash and needs a new review, and no
  accountant has reviewed any of them (U10). The engine is pure: integer
  cents, each line rounded once (the state insurance funds once TOGETHER for
  each side, `roundedTogether`, as the declaration states them), and anything
  it cannot work out safely is ISOLATED by a code, never guessed. A change to what it computes is a new
  engine version that the rule set of its months names (`payrollEngineOf`), and
  the older ones stay, so a 2026 run reproduces and its correction uses 2026's
  rules; the 2026 hashes are pinned in `rules-2027.test.ts`. From January 2027
  (P29, `docs/implementation-notes/2027-01-01-erp-payroll-2027.md`) a month also
  freezes what its people stated for tax reliefs: `ErpReliefStatement`, one
  writer (`reliefs.ts`), written once, its children and disability sealed and in
  no audit row or refusal. What a day off does to a statutory day is
  `src/lib/erp/tax-days.ts` alone: never move the 10th or the 25th until an
  accountant says so. A run freezes its inputs and its posting map when prepared; approval
  (never the preparer or submitter) rebuilds every input, compares every hash
  and refuses with codes only. Inputs, payslips, obligations and approved runs
  are written once: a mistake is corrected by a DELTA run, never by an edit,
  and a PAY_RUN journal is never reversed by hand. Salary instructions are
  CUMULATIVE per person and month (approved net less what already stands);
  the preparer and submitter withdraw none, whoever withdrew one does not
  write its replacement, and `notPayable` ones are never paid. P21 reads them
  through `readSalaryInstructionsForPayment` and nothing here pays, files or
  sends. No amount, account or name goes into an audit row, a refusal, a
  journal memo or a plain column; hashes over pay are KEYED; totals of a run
  that paid fewer than three people are withheld from shared reports. The start
  of a sickness on a payslip takes `erp.medical_view`. Locks:
  `lockTimeMonthsInTx`, then `lockPayrollInTx`, then rows, the ledger's last.
  Owner decisions 2026-12-22: people left out do not stop a run (the approver
  confirms the names); a run of one or two people posts after a warning; an
  approver may be on the payroll, and it is shown. Kept 50 years (U21). The
  brakes are `src/lib/erp/payroll/brakes.ts`; reading and verifying approved
  payslips never stops.
- **ERP's invoices, bills and protocols of a VAT month**
  (`docs/implementation-notes/2026-12-31-erp-vat-month.md`). A sales document's
  lines are priced by the server from quantity, unit price and discount
  (`src/lib/erp/pricing.ts`, client-safe), never from a stated amount, and it is
  printed in the layout it was issued in (`artifactRevision`). Seller and buyer
  addresses come from the SAF-T profiles, and a missing one refuses the invoice
  BEFORE a number is used. The protocol under чл. 117 is `ErpSelfChargeProtocol`,
  one writer (`self-charge-protocols.ts`), one live per bill, voided and never
  deleted; both registers take its number from it. A bill in another currency
  is approved only with its euro rate. A ruleset is a new version per year:
  changing `BG_VAT_RULESET_2026` or `_2027` changes its hash, and so asks for a
  new accountant's review.
  `SalesContent` is built in two places, `contentOf` and the reader in
  `renderErpSalesDocument`: a new printed member goes in both, and only when
  present, or stored documents read as altered. Goods and private persons
  abroad, cash and cards are refused by name before a number is used (P31,
  `docs/implementation-notes/2027-01-01-erp-sell-abroad-and-collect.md`), and
  an EU customer VIES does not confirm waits for named proof. Late interest
  (`src/lib/erp/late-interest.ts`) is information: never posted, never invoiced,
  never used for late tax, and a missing half-year rate gives no figure. A
  reminder is sent only with the `reviewHash` of the text a person read. НАП's
  bank accounts are never stored, and a tax payment is never proof of a filing.
- **ERP's fixed assets, month close and annual statements (P18)**
  (`src/app-layer/usecases/erp/{assets,close,statements}`, pure rules in
  `src/lib/erp/{assets,close,statements}`). Every write is a person's, takes the
  book's lock (`erp-book:<id>`, `lockTaxBook`) before it reads what it decides
  on, and four eyes are a refusal AND a CHECK.
  The one-person setting is P18's own (`close/approver.ts`,
  `ErpCloseApproverSetting`, per book, the workspace OWNER's alone, two people
  by default; P17's `tax-approver.ts` does not reach here). Every self-approval
  site asks `approvedAloneInTx` under the book's lock: `null` refuses, `true`
  marks the record `approvedAlone` for good. The CHECK is an equality with the
  mark, and `erp_close_one_person_guard` refuses the mark without the setting.
  - `closeErpFiscalPeriod` closes only an EMPTY month; any other goes through
    its `ErpCloseRun` (freeze by one person, lock by another), and
    `erp_fiscal_period_guard` refuses the rest for every writer. Widen
    `erp_period_needs_close_run` with every new kind of unposted document.
  - A checklist signature holds the `watermark` of the reading it was given
    on. A line that moved is STALE until a person signs again, even when the
    figures move back. A source is a reading in `close/sources/`; it agrees
    only with no blocker and every difference zero, and a source with no ERP
    subledger (stock, a bank account without statements) needs
    balances one person stated and another approved once its accounts hold
    anything; it is never assumed. A bank account with statements is read from
    them (`close/sources/bank.ts`): stating its balance is refused
    (`ERP_CLOSE_IMPORT_RECONCILED`), every transaction must be in the books by
    the month's last day, and a close names ledger accounts, never the bank's,
    whose view key it does not ask. A month the bank moved money in closes only
    through its run (`erp_period_holds_bank_items`, a function and trigger of
    their own: never fold them into `erp_period_needs_close_run`).
  - A reading may carry `warnings` (`withWarnings`): what somebody should know
    that holds nothing, such as a VIES statement not prepared
    (`erp/tax-standing.ts`) or a pay run that left somebody out. It is kept out
    of the watermark and of what a freeze hashes, so it moves no signature;
    the reading stored with a signature holds it.
  - A bill claimed straight in a later month explains its own month's VAT
    movement only through `claimedLaterMinor`
    (`src/lib/erp/vat/claimed-later.ts`): the claimed part, and only while the
    bill stands in the books for exactly its tax or its claim. Never explain a
    posting because an entry exists for it.
  - A month with any pay run in ERP that was not discarded is read from its
    runs (`sources/payroll.ts`), by accrual date, and takes no stated balance
    (409 `ERP_CLOSE_PAYROLL_IN_ERP`); a month with none keeps it, and waits
    with `PAYROLL_MISSING` while somebody was employed. Totals per liability
    only. One run of too few people (`paysTooFew`) withholds the whole month's
    amounts, because the rest could be subtracted: a signature, a freeze, a
    refusal and an audit row keep "matches" or "differs" for everybody, and
    only `revealPayrollReadingInTx` shows amounts, on screen, to a holder of
    `erp.payroll_view`, on record. An approved run without a posted journal
    holds its accrual month and every later one.
  - A refusal commits what it found: the lock stales lines, a depreciation
    batch is DISCARDED, a statement set INVALIDATED, and the 409 is thrown
    AFTER the transaction. Never throw inside it.
  - An asset, batch or closing entry posts through `postErpSourceEvent` in the
    ledger's own transaction and is stamped after. Approving again finishes a
    half-done one (`journalToFinishInTx`); never post under a new event id.
  - Charges are CUMULATIVE (due to date less charged), so a rerun is due
    nothing and a late asset catches up. Tax charges are stored, never posted;
    a rate above its cap is refused, never lowered.
  - A freeze stops no posting. A changed freeze or a reopening calls
    `invalidateStatementsInTx` for that year and EVERY later one: open sets go
    back, an approved set is kept and marked `correctionRequiredAt`. Approved
    statements and VAT packages are never edited; a correction is a revision.
  - A set is prepared from `inputHash` and read again at submit and approval;
    an unmapped balance or failed check blocks both. A signature and a
    publication package name the exact `contentHash`. A signature stores a
    reference and a SHA-256, never the signatory's name.
  - Only the latest closed month reopens, on another person's approval; the
    old run stays, REOPENED. P19 reads a frozen month through
    `readProvisionalCloseInTx`, never the live ledger.
  - `ASSET_TAX_RULESET`, the statement catalogue and the omission rules are
    NOT_REVIEWED, the publication facts TO_BE_CONFIRMED: only an accountant's
    recorded answer changes that. Nothing is sent to the Registry Agency;
    `ERP_PUBLICATION_ACTIVE` stops new packages, and `ERP_POSTING_ACTIVE` stops
    these journals with every other. No table has a DELETE for `app_user`.
- **ERP's tax and SAF-T filings (P19)** (`erp-filing.prisma`,
  `src/app-layer/usecases/erp/{filing,cit,saft}`, pure rules in
  `src/lib/erp/{filing,cit,saft}`). The annual corporate tax return and the
  SAF-T files. Every write is a person's and takes the book's lock first
  (`lockTaxBook`). Nothing is sent to НАП.
  - A PACKET is frozen once built and bound to hashes: `contentHash` over every
    file, `packetHash` over that, the sources, the rules' version and hash and
    the accepted warnings. Approval names the hash and every warning. The
    sources are read again at each step, at submit, approval, attempt and
    handoff; a change commits INVALIDATED and the 409 is thrown AFTER the
    transaction.
  - The frozen close (`readProvisionalCloseInTx`) is the only source of
    figures, classified from its own account lines, never the live ledger or
    chart. A packet needs it LOCKED.
  - An ATTEMPT is committed DISPATCHING before anything leaves. UNKNOWN is
    never repeated and blocks the filing until a person records, with
    evidence, what the official channel shows. A receipt is a number, never
    acceptance: ACCEPTED comes only from RECEIVED, on НАП's notice.
  - `ERP_FILING_DISPATCH_ACTIVE` is false and `approvedTransportFor` answers
    `null` for every service: U17 is open. `SAFT_VALIDATOR_STATUS` is
    UNRESOLVED: U11 is open. A SAF-T handoff, one of a tax form НАП has not
    published and an on-demand file without a stock source are refused by
    name. Never turn one of these to make a step pass.
  - Each НАП service has its own adapter (`adapters.ts`); proof of one channel
    is never proof of another. No signing key, PIN or portal password is ever
    asked for or stored, only hashes of what a person signed.
  - The SAF-T validator shares no code with the exporter. The published schema
    is pinned by SHA-256 and its bytes are never edited; the one repair is in
    memory, after the hash check. A finding stores a code and a place, never
    the text it found. VALID is not НАП's acceptance.
  - Whether a filing applies is an `ErpFilingScope`: the rules propose, one
    person states it with proof, another decides. No packet without one.
  - The one-person setting is `ErpFilingApproverSetting`, separate from P17's
    and P18's, the workspace OWNER's alone. Without it nobody approves what
    they prepared, submitted, built a step of or stated a fact for.
  - The rulesets are NOT_REVIEWED: approval, attempt and handoff need the
    LATEST review of the exact version and hash to be an approval. Changing a
    rule changes its hash, and so asks for a new review.
  - The calendar says `changedSinceFiled` of an accepted month and never that a
    correction is owed: a VAT return by the documents it names, a VIES statement
    by its rows, a SAF-T file by whether anything was posted in the month, or
    before it, after the file was prepared. Never compare an answered file by
    its source hash: one new name in the master records marks the whole year.
  - A correction is a new revision on a basis worked out again at every step.
    A WRITTEN_NOTICE packet gets no attempt. The purge keeps every table.
- **ERP's payments and cash** (P21, `erp-treasury.prisma`, `src/lib/erp/{payments,payment-file,payment-brake,cash-forecast}.ts`,
  `usecases/erp/{payment,cash}-*.ts`). Everything here takes `erp.treasury_view`,
  held by a person and never by an API key; salary names, accounts and single
  amounts also take `erp.payroll_view` (null when withheld, and never in an
  audit row). A payee, a spending limit, an amount to pay, a cash voucher and a
  batch are each decided by somebody who did not make them; whoever created,
  edited or submitted a batch neither approves nor releases it, while its
  APPROVER may release it (owner decision, 2026-12-22). A drawer count that
  matches the books needs nobody else, and one that is off needs a third person
  (owner decision, 2026-12-22). An approval covers the batch's content hash and
  carries a keyed seal; release reads the rows again and recomputes both,
  with each approver's standing, the limits and each payee's account against its
  keyed hash. Any edit is a new revision and voids the approvals. A batch is
  dispatched ONCE, recorded before anything is sent; an unanswered line is
  UNKNOWN, held by a person, keeps its reservation and is never sent again. Only
  a REJECTED or RETURNED line is paid again, by a new line in a new batch with
  new approvals, and the released bank file stops downloading then
  (`ERP_PAYMENT_FILE_OUT_OF_DATE`). An older notice never overrides a newer one,
  whoever recorded it, unless the line is UNKNOWN. A line is SETTLED only by an
  approved bank match (P20), in that match's transaction; a provider's "settled"
  is an acceptance. Filing and paying are apart: an accepted declaration creates,
  approves and releases nothing (`guide/NAP.md`). A cash box's ledger account
  takes only vouchers, counts, bank matches, openings and reviewed reversals
  (`ERP_CASH_BOX_ACCOUNT`, and a trigger), so do not let another posting reach
  it. The forecast is computed on every read and keeps balances, promised
  payments and expected ones apart. Every batch is a TEST one (CHECK), the only
  provider is synthetic, and `ERP_LIVE_PAYMENTS_ACTIVE` is false: a real bank or
  provider is a new sub-processor with its notice window (U12).
  `ERP_PAYMENT_RELEASE_ACTIVE` stops new releases and nothing else.
- **ERP's payroll declarations and benefits** (P24, `prisma/schema/erp-declarations.prisma`,
  `usecases/erp/hr/{declarations,benefits}/`, `src/lib/erp/{declarations,benefits}/`).
  НАП's declarations 1 and 6 and НОИ's annexes 9 and 10. Every act takes
  payroll's keys and `erp.payroll_view` (НОИ: `erp.medical_view`), a PERSON,
  and two people always: P17's to P19's one-person settings do not reach here.
  Nothing is sent. `ERP_DECLARATION_DISPATCH_ACTIVE` is false, no adapter names
  an address (U17), and no official file is written: the layouts are not
  pinned, so only a control sheet exists. Never write an exporter from memory.
  A receipt is a number, never an acceptance; acceptance comes from the kept
  protocol. An UNKNOWN attempt is never repeated; a person records what the
  portal shows. The planner (`plan.ts`) files only what the authority has not
  ACCEPTED: an accepted record or column keeps its first reference for good, a
  refused person is filed again alone, a decrease replaces the newest column in
  full. One cent between the records, declaration 6 and payroll's liabilities
  is a blocker. Stored content is re-hashed (keyed) before each approval,
  hand-off and answer. НОИ is its own channel: only the live mandate's signer
  reads a certificate, and nobody files or decides their own. A filing outcome
  never creates, approves or releases a payment, and a payment never settles a
  filing. A declared liability, and each payable salary instruction, becomes
  ONE `ErpPaymentObligation` by its source key (`ERP_DECLARATION_PAYMENTS_ACTIVE`
  stops new ones); `withdrawErpSalaryInstruction` refuses once one exists. An
  amount covering fewer than three people whose pay moved is payroll's, hidden
  without the key. An open `ErpDeclarationDispute` holds the month's filings
  and its releases. Locks: `lockTimeMonthsInTx`, `lockPayrollInTx`, then
  `lockErpBook`. The purge keeps every table (50 years, U21). The rules are not
  read by an accountant (U10).
- **ERP's stock costing and Audit export (P26)** (`erp-costing.prisma`,
  `src/app-layer/usecases/erp/costing/`, pure rules in `src/lib/erp/costing/`;
  notes `docs/implementation-notes/2026-12-24-erp-stock-*.md`). A person starts
  the valuing (`run.ts`); every write takes the book's lock first.
  - A value entry is append-only and history is never re-costed. A late cost, a
    price difference or a count is a NEW entry, in the first open day when its
    own month is closed (`late`). Never move an earlier entry.
  - What cannot be valued is a HOLD, never a zero. A cost a person states is an
    `ErpCostAdjustment` another person approves.
  - A stock-cost journal is posted through `postErpSourceEvent`, a day at a
    time, and is never reversed by hand (`ERP_JOURNAL_KEPT_BY_STOCK`): stock is
    corrected in stock. A transfer between two companies' warehouses is refused.
  - The close reads live stock figures from the month of the first warehouse's
    opening day (`close/sources/inventory.ts`), and the trigger
    `erp_period_stock_costed` refuses a month with stock not valued or not
    posted, for every writer. It is P26's own: do not fold it into
    `erp_period_needs_close_run`.
  - The Audit export is `inflect-business.audit-evidence/1`
    (`docs/inflect-business/audit-evidence-format.md`): a manifest and five
    CSVs, pinned to an entry number, approved by a second person against the
    manifest's hash after the stored bytes are read back. A finished set never
    changes; an edit makes a new REVISION naming what changed, and a withdrawn
    one keeps its hash. `verifyStockExport` decides from the bytes alone.
    ERP never calls Audit and Audit never writes back: no import either way.
    It shares no code, key or record with SAF-T or the N-18 annex.
  - When a finishing commit's answer is lost, delete only files no record names
    (`exports-build.ts`), and nothing while that is unknown.
  - Values take `erp_accounting.view`, never a warehouse key.
    `ERP_STOCK_COSTING_ACTIVE` and `ERP_STOCK_EXPORT_ACTIVE`
    (`costing-brake.ts`) stop new work; released sets stay readable.
- **ERP's move from a former system (P27)** (`erp-cutover.prisma`,
  `src/app-layer/usecases/erp/cutover/`, pure rules in `src/lib/erp/cutover/`,
  runbook `docs/runbooks/erp-cutover.md`). In each AREA of a book (SALES,
  PAYMENTS, FILINGS, PAYROLL, STOCK) there is one writer: the former system, or
  ERP once a cutover made the area NATIVE and its first day has come.
  - Every act that issues, pays, files or approves pay asks
    `assertErpEffectsOpenInTx` after its own locks and its replay, and before it
    writes (stock movements ask it for the hold and the rehearsal only).
    Earlier, a done act is refused instead of answered; later, a freeze reads
    figures that still move. A new act of this kind asks it too.
  - That check shares the book's `erp-effects` lock; a freeze takes it ALONE,
    holding no other lock, and commits before it reads a figure. Never read the
    closing figures in the freeze's own transaction.
  - A workspace is marked a REHEARSAL before its first book and never unmarked.
    Its numbers start with `TEST`, its papers are watermarked, and SEND is
    refused. Real records never go into it.
  - A cutover has a set-up kind, fixed when it is planned (trigger). BY_HAND is
    the shorter checklist of a company that brings no records over and uploads
    its own files: SALES and FILINGS only, no former system, no CRM (usecase,
    CHECK and trigger). It leaves lines out and nothing else: the freeze, the
    signatures, the accountant's review of the rules and a second person's
    approval of each return are the full move's. Never move one of those into it.
  - A migration pack is frozen once signed (trigger): a mistake is a new pack,
    never an edited row. A row ends LOADED, HELD or SET_ASIDE, and a second
    person accepts once the records read back equal what was signed. Amounts in
    lev stay as signed beside the euro figure.
  - Signatures and certificates name the hash of what they saw. Any change to
    the figures or the checklist asks for new signatures; a parallel month's
    certificate is sealed with a keyed hash. A failed drill stays on record.
  - An area goes back only before its first live effect
    (`ERP_CUTOVER_LIVE_EFFECTS`); after it, correct forward. The issuer route
    follows the SALES area (`ERP_ROUTE_NEEDS_CUTOVER`, and a trigger).
  - After a restore an operator places ERP's HOLD (`scripts/erp-restore-hold.ts`)
    from a manifest; everything above answers `MODULE_DISPATCH_HELD` and what was
    on its way is UNKNOWN, never sent again. What the database lost is an
    `ErpLostEffect` a person settles with evidence. A lost invoice keeps its own
    number, and `ErpNumberFloor` keeps every later one above it. Only the owner
    releases, once all six checks pass. ERP's hold and CRM's are apart.
  - `erp.effect.unconfirmed` and `erp.authority.changed` open a task and nothing
    else: they never send, repeat or settle.
  - There is no brake of its own: the hold stops a workspace, a freeze stops an
    area, and the earlier phases' brakes still apply. A cutover turns on no
    bank, filing or payment channel (U08, U10, U11, U12, U17 stay open).
- **ERP's checks and deadlines (P30)** (`erp-checks.prisma`, `src/lib/erp/{checks,duties}`,
  `usecases/erp/{vat-checks,reference-rates,duties}.ts`). Both look-ups are on
  by the owner's decision of 2027-01-01 (U33); their brakes are constants
  (`checks/lookup-brake.ts`), and setting one back to `false` is the rollback.
  - An answer of VIES counts only when it is a plain yes or no about the number
    asked. Everything else is UNKNOWN, never INVALID, and no answer blocks or changes
    a document. Two VAT numbers leave, nothing else; the bank gets the same request
    whoever asks.
  - A document's check is read at its own moment from the checks, which never change.
    A rate is proposed with its day and taken by a person; the bill keeps its source.
  - A duty is done only on a recorded result, never on a closed task. Filing and
    paying are separate duties. Where a register of ERP has a line, it answers;
    where it has none, a person does.
  - A date whose text or moving rule nobody read whole says so (`doubts`). A new duty
    needs its text, address and grade.
  - Payroll's, medical and restricted records give everybody without the key the same
    answer for every month. `PRIVATE_DUTIES` follow the medical key in the list, the
    history, the record, the task and the audit row.
- **Change class**: the files that decide module access (edition rule, the
  files directly in `src/lib/modules/`, `app-layer/context.ts`,
  `lib/auth/guard.ts`, the `(app)` layout, the ownership map) are SIGNIFICANT,
  and `scripts/check-legacy-access-widening.mjs` fails a PR that widens a row
  of `legacy-access-baseline.tsv` without listing it under a "Legacy access
  changes" heading, or that adds or widens a module row admitting a workspace
  without the module (never declarable). A new profile column must be
  classified in its `PROFILE_MODULES` first.

See `docs/implementation-notes/2026-12-13-module-boundary-checks.md` and
`docs/implementation-notes/2026-12-13-module-admin-and-agent-engine.md`.

## Testing Conventions

- **Unit tests**: Mock dependencies with `jest.mock()` declared **before** imports. Use the `makeRequestContext(role, overrides)` helper from `tests/helpers/make-context.ts` to construct test contexts.
- **Integration tests**: Use `prismaTestClient()` and `resetDatabase()` from `tests/helpers/db.ts`. Hit a real DB — do not mock Prisma in integration tests.
- **No never-cleared timer at module scope in server code** (#4613). The `Test`
  shards run in-band, and every test file loads its own copy of each module, so a
  module-level `setInterval` (or a long `setTimeout`) that nothing clears keeps
  that test file's whole module graph alive until the shard ends —
  `TimersList → Timeout → _onTimeout → module scope`. `src/lib/security/rate-limit.ts`
  did this for every file that touched the limiter; it now sweeps stale keys on
  a caller's turn. Sweep lazily, or give the module a stop function a suite's
  teardown calls.
- **Guard tests** (`tests/guards/`): Static analysis tests that enforce architectural rules (no `as any`, no unsafe patterns). These are regular Jest tests that scan source files with regex.
- **A source scan's population comes from git.** Use `repoFiles()` /
  `repoRelativeFiles()` from `tests/helpers/repo-files.ts` — backed by
  `git ls-files --cached --others --exclude-standard` — rather than an
  `fs.readdirSync` walk with a `['node_modules', '.next']` skip list. Such a
  list is a hand-maintained denominator and nothing checks it against reality:
  it had never heard of `.claude/`, where `.claude/worktrees/<id>/` holds a FULL
  checkout of the repo, so the prisma-schema guardrail read its own copy of
  itself and reported it — green on CI, red only for whoever used worktrees.
  `tests/guardrails/source-scan-population.test.ts` fails CI on any file under
  `tests/` that hands the repo root to a directory read, and carries no
  allowlist. See
  `docs/implementation-notes/2026-08-21-source-scan-population-from-git.md`.
- **E2E tests**: Playwright fully parallel (`fullyParallel: true`,
  2 workers in CI, auto locally — see
  `docs/implementation-notes/2026-06-23-e2e-parallelization.md`).
  **Structural isolation, not shared state** (`chore/e2e-isolation`):
    - **Read-only specs** (list pages, filters, a11y, theme, tooltips,
      responsive, display checks — navigate + assert, never
      create/edit/delete) keep the SHARED seeded tenant via
      `loginAndGetTenant(page)` / `DEFAULT_USER`. They need the seed
      data and read-only access cannot cascade.
    - **Mutating specs** (anything that creates/edits/deletes) import
      `{ test, expect }` from `./fixtures` and declare the
      `isolatedTenant` / `authedPage` fixture. Each `test()` gets its
      own fresh, EMPTY tenant via `createIsolatedTenant` — writes can
      never touch the shared tenant or another test. An isolated
      tenant starts empty: the spec creates the resources it needs in
      its own body or a `beforeEach`.
    - **No cross-test `let` cascade.** A `let`/`var` assigned inside
      one `test()` and read by another is banned — a failed setup
      step would cascade. Make each test self-contained, or collapse
      a true sequence into ONE `test()` with `test.step(...)`
      sub-steps. Assigning a top-level `let` in a `beforeEach` /
      `beforeAll` is fine. Enforced by
      `tests/guards/e2e-isolation.test.ts`.
    - **Selectors: prefer a role or an existing HTML `id`; reach for
      `data-testid` only where neither exists.** In hand-written
      markup, do not sprinkle `data-testid` on an element merely to
      select it — give it a real `id`, or select it by role/label.
      In `tests/e2e` spec files `#id` and role locators are the norm;
      `[data-testid=…]` and `getByTestId` are the exception.
    - **`<DataTable>` is the documented exception, because there its
      `data-testid` prop IS the `id` setter.** `DataTableProps` has no
      `id` prop and does not extend `HTMLAttributes`; every render
      branch emits `<div id={dataTestId} data-testid={dataTestId}>`.
      So passing `data-testid="risks-table"` is *how* you create the
      "existing HTML `id`" (`#risks-table`) the rule above tells specs
      to select on — it is not an extra attribute bolted on for tests.
      Omitting it leaves the table addressable by neither. Every
      `#…-table` selector in the E2E suite (`#controls-table`,
      `#members-table`, `#evidence-table`, `#soa-table`, the
      `#linked-*-table`s and the `#org-*-table`s among them) exists
      only because that prop was passed. Every list page must pass it,
      on the `<DataTable>` itself or in the `table={{ … }}` config of
      `EntityListPage`; `tests/unit/data-table.test.ts` enforces it and
      `src/components/ui/table/GUIDE.md` shows the canonical call.
    - **Rendered (RTL) tests are testid-first** — `*ByTestId` is the
      most common query in `tests/rendered`. A `data-testid`
      added because a rendered test needs a stable handle is correct
      and is not covered by the preference above.
    - Scope `#id` / role locators to `getByRole('main')` where a
      Next streaming duplicate of the page could match — never a
      bare page-level locator (see the risk-matrix E2E lesson).
  See `docs/implementation-notes/2026-05-21-e2e-isolation.md` and
  `tests/e2e/fixtures.ts`.
- `SKIP_ENV_VALIDATION=1` is set in `jest.setup.js` to prevent env loader crash in unit tests.
- **Reading a shard's heap**: each `Test` shard prints a `heap trail (#4613)`
  line the first time `heapUsed` passes 4 GB and every 2 GB above, and a
  `heap summary (#3977)` block at the end. `heapUsed` is pre-GC, so a mark is
  not proof of a leak, and under `--max-old-space-size=12288` V8 aborts near
  10 GB, not 12. See `tests/reporters/heap-summary-reporter.js`.
- **The `Test` shards run Jest under `node --no-compilation-cache`** (#4613),
  not `npx jest`. With V8's compilation cache on, a shard kept the vm context
  of almost every finished test file — shard 2/7 ended each run near 8.5 GB of
  live heap, and shard 7/7 intermittently climbed to its exit 134 the same way.
  `--retain-maps-for-n-gc=0` beside it does the same for the hidden classes of
  finished files, which held half a gigabyte each. NODE_OPTIONS refuses both
  flags, so they stay on the command line;
  `tests/guards/in-band-shard-heap-bound.test.ts` holds them and the ceiling. See
  `docs/implementation-notes/2026-10-30-shard-heap-runaway.md`.
- Coverage floors live in `jest.thresholds.json` (five keys: `global` +
  `usecases/` / `policies/` / `events/` / `lib/`), with the reasoning in
  `docs/coverage-policy.md`. A path key REMOVES its files from `global`,
  so `global` means "the declared scope minus those four folders", not
  "everything". `npm run test:coverage` reports but does not gate —
  enforcement is `scripts/check-merged-coverage.ts` in the
  `Coverage (≥60%)` CI job, which **runs on pull requests** (since
  2026-08-25 — it was `push`/`schedule`/`dispatch`-only while a separate
  `Coverage (shard N/4)` matrix re-ran the whole suite to instrument it).

  It now merges **nine** artifacts, and which nine is load-bearing.
  Coverage is collected by the jobs that already run the suite: the seven
  `Test` shards (`JEST_SKIP_RATCHETS=1`), `Ratchets`
  (guards + guardrails + contracts) and `Flue`
  (`coverage-shard-flue`). Those sets are
  disjoint and exhaustive — together they are the whole suite, which is
  what makes the merged numbers comparable to the old single-matrix ones.
  **Read the count off `ci.yml`, never off this paragraph:** the trailing
  argument to `scripts/check-merged-coverage.ts` is the authority, the
  guard derives its own expectation from the workflow rather than a
  literal, and this sentence said *five* for as long as flue existed —
  the one number here that nothing makes follow its source.
  Since a path key removes its files from `global`, changing WHICH tests
  contribute changes what every floor means with no number in the diff,
  so `tests/guardrails/coverage-gate-population.test.ts` pins the
  partition, the `--coverage` flag on each job, the uploads, and the
  expected-artifact count. If you add a Jest job to `ci.yml`, it collects
  coverage and uploads a `coverage-shard-*` artifact, or that guard fails.

### Index & query-shape guardrails

Two structural guardrails enforce database-performance hygiene. Both
read the LIVE Prisma schema / `src/app-layer` source — no DB, no
migration-file coupling. The structured schema parser they stand on
is `tests/helpers/prisma-schema-models.ts` (`parseSchemaModels()`).

- `tests/guardrails/schema-index-coverage.test.ts` — four index
  layers. **A** (auto): every model with a `tenantId` field must have
  a `tenantId`-leading `@@index`/`@@unique`/`@@id`. **B** (auto):
  every foreign-key scalar field must be indexed — leading an index,
  or (on a tenant model) the 2nd column of a `[tenantId, fk]`
  composite. **C**
  (curated): `LIST_QUERY_INDEXES` — composite indexes backing
  specific list filter+sort shapes. **C-completeness** (auto): every
  tenant-scoped model that is `findMany`'d in `src/app-layer` must be
  in `LIST_QUERY_INDEXES` or `LIST_MODELS_TENANT_INDEX_SUFFICIENT`.

- `tests/guardrails/query-shape-guardrails.test.ts` — two query
  layers. **D1**: no Prisma READ call inside a loop (N+1).
  **D2**: a one-way-down budget on unbounded (`take:`-less)
  repository `findMany` calls.

**When you add a model:** Layers A/B/C-completeness fire
automatically. If the model has a `tenantId`, add a
`@@index([tenantId])` (or a tenantId-leading composite). Index every
FK column (a `[tenantId, fk]` composite counts) or expect Layer B to
flag it. The first `findMany` on the
model forces a Layer C-completeness triage — add it to
`LIST_QUERY_INDEXES` (with a real composite index) or to
`LIST_MODELS_TENANT_INDEX_SUFFICIENT` (with a written reason).

**When you add a `findMany`:** keep it bounded with `take:`. An
unbounded repository `findMany` must either add `take:` or carry
`// guardrail-allow: unbounded` with a reason. A read inside a loop
trips D1 — hoist it to one `findMany({ where: { id: { in: [...] } } })`
plus an in-memory map, or (for an intentional bounded-loop
idempotency check) add `// guardrail-allow: n+1` or a
`KNOWN_N_PLUS_ONE` entry with a reason.

**A `take:` whose cut nobody reports is a wrong answer.** The bounded
read is one rule: ask for one past the cap; order by something that
says which rows a cut drops, ending in a unique column; when it cuts,
name the read and its limit, and never show, count or conclude from
the result as if it were whole (a loss, "none" and "not reached" are
conclusions); and check the order in the SQL Prisma sends, not in the
source. `usecases/framework/inherited-coverage.ts` (`truncated`,
`truncatedBy`) is the worked example.

All exempt/baseline maps carry a written reason per entry and a
"no stale entries" test — when a real index lands or an N+1 is
fixed, delete the entry in the same diff.

### Codebase-hygiene ratchets

Three codebase-hygiene invariants are held by structural guardrails
— **see `docs/codebase-hygiene.md`** for the contributor guide:

- **`as any` stays on a downward ratchet.** The `src/` count is 0
  (the staged debt has been fully eliminated). `tests/guardrails/no-explicit-any-ratchet.test.ts`
  caps it via `CURRENT_BASELINE` with a drift sentinel (slack cannot
  accumulate); `tests/guards/no-explicit-any-ratchet.test.ts` caps
  `: any` / `<any>` / `as any` / `@ts-ignore`. Removing casts ⇒
  lower the baseline/caps in the same PR. `@typescript-eslint/no-explicit-any`
  is `warn` repo-wide (a large `: any` debt makes `error` infeasible)
  — the ratchet is the enforcement — except on the security
  perimeter: `eslint.config.mjs` overrides it to `error` for
  `src/lib/security/**/*` and `src/middleware.ts`.
- **Logging discipline applies to adapted code too.** No `console.*`
  in server code (`tests/guardrails/logging-import-hygiene.test.ts`).
  The vendored `src/lib/dub-utils/` tree that once held a blanket
  exemption was deleted on 2026-06-04 (#829, de-Dub); the guardrail
  still asserts no `lib/dub-utils/` prefix can return to the
  allowlist. Today's allowlist is `lib/observability/edge-logger.ts`,
  `lib/api-client.ts`, `instrumentation.ts`, plus four
  `components/ui/` client-component prefixes.
- **Route handlers type `params` as `Promise<…>`.** Next 15+
  contract; `tests/guards/async-params-route-typing.test.ts` blocks
  a regression. The old transparent-await shim is retired.

`tests/guards/codebase-hygiene-integrity.test.ts` is the meta-ratchet
over these four guardrails.

### Assertion-reach ratchets (#2246)

**THREE** downward ratchets over the TEST suite itself, all standing on
`tests/helpers/assertion-reach.ts` — an AST walk (`ts.createSourceFile`,
syntax only) over every `.ts`/`.tsx` file **git** lists under `tests/`. They
police one sentence: *an assertion whose reach is not the thing it names.*

This said "Two" until 2026-12-09 and listed only C and D, which is how a new
guard file got written, reviewed and pushed without Class A ever being run —
the stale count was doing exactly the harm a stale count does, in the file
that exists to tell an assistant what to run. If you add a fourth, the number
here moves in the same diff.

- **`tests/guardrails/raw-source-assertion-ratchet.test.ts` — Class A.**
  Counts source-scanning tests that assert against RAW TEXT, where a JSX
  comment naming a deleted `data-testid` keeps the only detector for that
  element 20/20 green. Its population is in
  `tests/guardrails/raw-source-asserting-files.json`; the fix for a hit is to
  strip comments before matching, never to add an entry.

- **`tests/guardrails/assertion-span-reach-ratchet.test.ts` — Class C.**
  Counts `expect(x).toMatch(/…/)` regexes carrying an any-char span
  BETWEEN two pieces of pattern. Such a span re-forms across a **sibling**
  block, so deleting the thing under test leaves the assertion satisfied by a
  neighbour — proved twice, both times leaving the suite fully green.
  Three baselines, and the ratchet file is the authority for their values —
  `UNBOUNDED_INTERIOR_SPAN_BASELINE` (unbounded interior spans),
  `INTERIOR_SPAN_BASELINE` (interior spans of any boundedness; this second cap
  exists so rewriting `*?` as `{0,200}` cannot buy the first number down), and
  `UNANALYSABLE_TOMATCH_BASELINE`. They are in the low hundreds and they only
  ever go down.

  All seven spellings of "any character" count — `[\s\S]` / `[\S\s]` /
  `[\d\D]` / `[\D\d]` / `[\w\W]` / `[\W\w]` / `[^]`, plus `(?:.|\n)` and a
  quantified `.` under the `s` flag. Two shapes are deliberately NOT counted
  and are reported in their own buckets: a subject that is already a bounded
  extraction (`declarationOf(src, 'fetchVendor')` — the span cannot leave the
  extracted construct, and that site has the recommended fix applied), and a
  `not.toMatch`, where a wider span forbids MORE and so makes the assertion
  stronger. `toMatch('a literal')` is out of scope rather than un-analysable —
  it cannot carry a span, so writing one must not move the skip ceiling.

- **`tests/guardrails/assertion-needle-uniqueness-ratchet.test.ts` — Class D.**
  For every `toMatch`/`toContain` against a **whole-file read**, counts how
  many places in that file satisfy the needle. More than one and the named
  thing can be deleted while a survivor keeps the guard green — proved three
  times, one of them a `.toContain`, which is why both matchers are in scope.
  Three baselines, again authoritative in the ratchet file:
  `AMBIGUOUS_NEEDLE_BASELINE`, `HIGHLY_AMBIGUOUS_NEEDLE_BASELINE` (needles with
  five or more satisfying positions) and `UNANALYSABLE_READ_BASELINE`. Class D's
  are an order of magnitude larger than Class C's — over a thousand each for the
  two big ones.

  A whole-file read wearing a transform the analyser cannot follow
  (`codeOnly(readFileSync(…))`, `src.toLowerCase()`, `` `${schema}` ``) is
  `content-transformed` — a CAPPED skip. It used to be `not-a-file-read`,
  which is uncapped, so four such assertions could be added and every ceiling
  held. A NARROWED read (`declarationOf(src, name)`, `src.slice(…)`) stays out
  of scope, because narrowing is the fix and a guard that reddens when you
  take its advice is one people route around.

Three things about these that are easy to get wrong:

- **The denominator is part of the result.** Each ratchet caps its own
  SKIPPED count and floors its analysed share, because a detector that
  silently drops what it cannot parse reports full coverage of the subset it
  understands — the same defect one level up. Concretely: hiding a span
  behind `new RegExp(someVariable)` does not evade Class C, it turns the
  skip ceiling red instead.
- **`DRIFT_ALLOWANCE` is 0 in both**, unlike the older count ratchets. These
  numbers never move incidentally, so any allowance would be pure headroom
  for the next regression. Removing one of these means lowering the baseline
  by one in the same diff.
- **Read the constant, never a number quoted about it.** This section used to
  carry all six figures inline and every one of them had rotted — by 29, 29, 2,
  87, 19 and 118 — because each drain lowers a baseline and nothing makes prose
  follow. With `DRIFT_ALLOWANCE` at 0 that rot is not cosmetic: an author who
  trusts a stale, higher figure believes in headroom the ratchet will not grant.
  Same defect as the `counts` header this repo deleted from
  `doc-classification.json` — derived data stored beside its own source.
- **Class D can fire on a diff that touches no test.**
  `.toContain('model VendorEvidenceBundle')` was unambiguous until somebody
  added `VendorEvidenceBundleItem` to the same schema file. Being told is the
  point — which is why its failure message samples the population
  **ascending**: a site that has just crossed the threshold sits at exactly 2,
  and a descending sample lists twenty standing offenders the diff never
  touched.

The fix for a hit is never to add an exemption — there is no allowlist. Bind
the read to the construct (`declarationOf` / `functionBodyOf` /
`interfaceBodyOf` / `braceBlockAfter` / `callExpressionOf` / `codeOf` from
`tests/helpers/source-blocks.ts`) or narrow the needle until only the named
thing satisfies it. See
`docs/implementation-notes/2026-09-02-assertion-reach-ratchets.md`.

### Epic-ratchet lifecycle

Guard naming — **epic ratchets are retired when their epic ships**

A guard named for one PR or epic (`b7-…`, `item-27-…`, `r14-…`, `epic55-…`,
`pr-b-…`, `roadmap-11-…`) locks the **shape of one diff**, not an
architectural rule. It cannot catch a regression the type system would miss —
the code it guards is imported and type-checked at its real call sites — and
it fires on renames, class sorting, reformatting and helper extraction. Its
true-positive rate is structurally zero.

On 2026-08-05, **153 such files (~22,500 lines) were retired**, taking the
guard suite from 777 files to 624. The four that turned out to carry real
security invariants were **renamed**, not deleted (`evidence-download-authz`,
`evidence-review-authz`, `evidence-list-resilience`,
`risk-quantitative-analytics`) — the invariant was worth keeping; only the
name was wrong.

The rule is enforced by `tests/guards/no-epic-named-ratchets.test.ts`, whose
`ALLOWED` map lists the ten survivors with the reason each could not be
deleted. **Shrink that list; do not grow it.** When you need a new guard:

- Name it for the invariant it protects.
- If the rule is structural — a banned import, a required prop, a forbidden
  identifier, a naming convention — write an **ESLint rule** instead. An AST
  rule survives reformatting and renaming; a regex over source text does not.
  **`eslint-rules/` is where those live** — a local plugin registered as
  `local` in `eslint.config.mjs`, with one rule per file and a `RuleTester`
  test beside it. Read `eslint-rules/README.md` first: it carries the
  rule-vs-selector-vs-guard decision (a single esquery selector in
  `no-restricted-syntax` often says the whole thing and needs no rule file),
  and the module-format constraint — CommonJS `.js`, because `.mjs` cannot be
  required by Jest and `.cjs` breaks the Lint job's `react-hooks` plugin
  scope. See
  `docs/implementation-notes/2026-08-24-custom-eslint-rule-infrastructure.md`.

**Reconciling this with "ratchet every PR."** The two are not in conflict once
the word is read precisely. Ship each PR with a test that **fails when the
behaviour regresses** — a rendered test, a usecase test, a round trip. What is
retired is the reflex of pinning *the shape of the diff you just wrote*. If the
only test you can think of would pass while the feature is visibly broken, it
is not protecting the feature. The Assets status control is the worked example:
`tests/guards/item-29-status-buttons.test.ts` asserted the schema *mentions*
`status` and stayed green for months while the control persisted nothing.

**Never gate CI on prose.** A check that greps a markdown file for a filename
verifies *mention*, not accuracy — a row describing behaviour that has since
changed still passes. Worse, `tests/guards/rq3-11-capstone.test.ts` (deleted
2026-08-06) required every `rq3-*.test.ts` name to appear in the capstone, so
shipping an RQ3 follow-up turned CI red until a filename was pasted into
prose, and the cheapest way back to green was writing another ratchet. Doc-index
checks belong in `npm run docs:lint` — advisory, human-read, not a build gate.

**Bounding a source read.** When a guard must assert something about one
function inside a large file, use `declarationOf()` from
`tests/helpers/source-blocks.ts`. Never slice between two declaration *names*
(reordering yields a backwards slice — silently empty, so every `not.toMatch`
in it passes while checking nothing) and never slice a magic byte offset
(`indexOf(x) - 800`), which an unrelated edit upstream slides off the target.

The `rq*` family predates this rule and escaped the 2026-08-05 sweep because
`^rq` was missing from the pattern list. It is now a **downward ratchet** in
`no-epic-named-ratchets.test.ts`: the count of `/^rq\d/` guards must
equal `RQ_CEILING` exactly (35 today), so a new `rq<N>-` guard is
blocked and each retirement tranche lowers the ceiling in the same
diff. Note the filter needs the digit — `^rq` is still not in
`EPIC_NAME_PATTERNS`, so a name like
`rq-calibration-pd-recommendation.test.ts` slips past both checks.

See `docs/implementation-notes/2026-08-05-retire-epic-ratchets.md` and
`docs/implementation-notes/2026-08-06-retire-rq-epic-ratchets.md`.

## Failing tests

A failing test on a branch is a failing test, full stop. "Pre-existing on
main" is a diagnosis, not a license to bypass it. The rule:

- **Run the affected test suites before claiming a task is done.** Don't
  rely on "my changes only touch X" — Jest projects, structural ratchets,
  and import graphs catch surprising regressions.

- **When a test fails, find the root cause first.** Check whether your
  change broke it; if not, check whether it's failing on `main` too. The
  goal is to know what the failure means, not to assign blame.

- **Pre-existing failures must be fixed, not bypassed.** If a suite is
  red on `main`, that's a bug — open a focused fix PR, link it from the
  current PR, and either (a) include the fix in the current PR if it's
  small and on-scope, or (b) explicitly call out the blocker in the PR
  description. Never silently admin-merge through a red test.

- **Never use `gh pr merge --admin` to push past failing CI** without
  the user's explicit authorisation for that specific PR. Required
  checks exist for a reason; the cost of pausing is low, the cost of
  shipping a regression to main is high.

- **Apply the same standard to dependency PRs.** A dependabot bump that
  breaks a test on `main` still needs the underlying breakage fixed,
  even though the bump itself is mechanical.

The exception: if the user has explicitly said "merge despite the
failures, I know what they are" for a specific PR, that authorisation
stands for that PR only — not as a precedent.

## Key Conventions

- **Zod schemas** for all API input validation live in `src/app-layer/schemas/`
  and `src/lib/schemas/`. Both are backend-first but neither directory is
  client-free — `'use client'` files import values from
  `@/app-layer/schemas/*` (`CALENDAR_EVENT_CATEGORIES` in `CalendarClient.tsx`,
  `ENTRA_MAPPABLE_ROLES` in `GroupMappingsSection.tsx`), and the five
  `src/lib/schemas/*-form.ts` files exist precisely to be imported by the
  `_form/useNew*Form.ts` client hooks. What IS backend-only is
  `src/lib/schemas/index.ts`: it is
  pure API request bodies with ZERO client importers, so the
  long-standing "(shared)" label here was wrong. The split is benign — nothing
  is duplicated across the two — so this is a doc correction, not a refactor
  brief. See `docs/calendar-surface-do-not-touch.md` §5.
- **Task subsystem is named `Task`, never `WorkItem`.** The aggregate at
  `prisma/schema/tasks.prisma` has always been `Task` (+ `TaskLink`,
  `TaskComment`, `TaskWatcher`, `TaskKeySequence`), but a parallel
  `WorkItem*` vocabulary grew up around it in the enums, the status
  machine and the repository. `Task` wins on measured cost: the
  Task-side vocabulary is ~1,532 occurrences against ~155 for the five
  enums — a 10× difference, and renaming the *model* would also change
  every Prisma accessor (`db.task` → `db.workItem`) and the physical
  table name in the RLS policies.

  This rule is the Platform task engine's. The Islestone module (root
  `pm`) keeps a separate work-item engine of its own by owner decision
  799, reversing D11 for it (`docs/inflect-business/islestone-module.md`):
  its `WorkItem` is that engine's model, in its own `pm-…` schema files
  and `src/app-layer/repositories/pm/`, never a second name for `Task`.
  Module code never imports the task engine (`exceptFor` in
  `eslint-rules/module-boundaries.js`), and
  `tests/guardrails/module-task-engine.test.ts` and
  `tests/unit/task-repository-seam.test.ts` hold the two apart.

  New code uses `Task*` for everything in this subsystem. The five
  enums were renamed on 2026-08-12 (`WorkItemStatus` → `TaskStatus`,
  and likewise Type / Severity / Priority / Source), joining the
  already-`Task*` `TaskLinkEntityType` / `TaskLinkRelation`.

  **The enums carry `@@map("WorkItem*")` and that pin is load-bearing.**
  It keeps the physical Postgres type names unchanged, so the rename
  emitted **no migration**. Do not "tidy" the `@@map` away: Prisma emits
  explicit enum casts (`$1::"WorkItemStatus"`) in generated SQL, so an
  `ALTER TYPE … RENAME` would make every still-running old container in
  a rolling deploy fail task reads with SQLSTATE 42704.
  `tests/integration/task-enum-db-mapping.test.ts` fails if either half
  of the pin breaks.

  The rename is now COMPLETE. `WorkItemRepository` became
  `TaskRepository` (the target filename was freed when its dead 5-line
  re-export was deleted), and `domain/work-item-status.ts` became
  `domain/task-status.ts` — `checkWorkItemTransition` →
  `checkTaskTransition`, `WorkItemStatusValue` → `TaskStatusValue`,
  `WORK_ITEM_TRANSITIONS` → `TASK_TRANSITIONS`, and the
  `*_WORK_ITEM_STATUSES` constants → `*_TASK_STATUSES`. There is no
  `WorkItem*` identifier left in `src/` or `tests/` — the surviving
  occurrences are the five `@@map` pins above, string literals inside the
  two guards that assert them (`tests/integration/task-enum-db-mapping.test.ts`,
  `tests/unit/task-repository-seam.test.ts`), and prose in historical
  implementation notes.

  `tests/unit/task-repository-seam.test.ts` refuses a re-introduced
  `WorkItemRepository` export and, more generally, any two exported
  classes in the repositories layer that share one object identity —
  so a compatibility shim cannot quietly restore the two-names state.
  Its allowed-alias list is empty: the last `Issue*` re-exports were
  deleted with `IssueRepository.ts`, which nothing imported.
- **A task that will change a record on completion is pointed at it with that
  record's permission.** Completing a task closes its finding, stamps a
  `CONTROL_GAP`'s control, or moves a reminder's policy or evidence review date,
  under the task keys alone (`completionTargetsOf`,
  `src/app-layer/domain/task-completion-targets.ts`). So `createTask`,
  `updateTask` and `addTaskLink` ask for the record's own write permission when
  the pointer is SET, never at completion. A producer that raises the task from
  the record calls `createSourceRemediationTask` instead, and
  `tests/guards/task-completion-target-producers.test.ts` lists them.
- **Audit trail**: Call `logEvent()` from `src/app-layer/events/audit.ts` after mutating state. Entries are hash-chained — never write directly to the `AuditLog` table.
- **Error classes**: Use typed errors from `src/lib/errors/` rather than throwing raw `Error`.
- **i18n**: UI strings go through `next-intl`. Message files are in `messages/`. Server components use `getTranslations()`, client components use `useTranslations()`. A page outside `/t` and `/org` is sent only the namespaces in `PUBLIC_PAGE_MESSAGE_PATHS` (`src/lib/i18n/page-catalogue.ts`), so a new one read there is added to that list (`tests/unit/public-page-catalogue.test.ts`).
- **A table somebody uploaded is read through `src/lib/tabular`** (`openTabular`),
  never held whole. A refusal is about the file and is thrown; an issue is about
  one row and is listed; neither carries what a cell said. An amount or a day is
  read with `decimalCell` / `dayCell`, which refuse what could be read two ways.
  A damaged UTF-8 file is refused with its line, never read in another code page.
- **A text sent to LIKE goes through `escapeLike`** (`src/lib/db/like-text.ts`).
  Prisma sends `contains`, `startsWith`, `endsWith` and a case-insensitive
  `equals` / `not` as LIKE and escapes nothing, so `%` finds any text and `_` any
  letter. The lint rule `local/like-text-is-escaped` refuses anything but a
  constant of the code. Never escape an `in`: it is compared with `LOWER(…)`.
- **Path alias**: `@/` maps to `src/`. Always use this alias — never relative paths crossing layer boundaries.
- **Three DB connection vars**: `DATABASE_URL` points to PgBouncer (transaction-mode, used at runtime). `DIRECT_DATABASE_URL` points directly to Postgres (used for Prisma migrations). `DATABASE_READ_URL` is the optional read-replica string — when set, replica-tolerant reads route through `prismaRead` / `runInTenantReadContext`; unset means single-DB mode and `prismaRead === prisma`. See `docs/database-routing.md`.
- **Every page renders on a 360 px phone.** Split at `md:`; header actions
  through `PageActions` (primary + "⋯" via `OverflowAction`, destructive stays
  visible); tab strips through `ScrollCueStrip`; rows with actions wrap, no
  fixed-width row that never does; fields stay 16 px on touch; shared
  primitives only; heavy phone-only branches load lazily. The mobile E2E
  project ratchets it — see `docs/new-subsystem-checklist.md` §6 and
  `docs/mobile-audit.md`.
- **Page-section rhythm** (Roadmap-5 PR-9): the spacing scale
  (`tight` / `compact` / `default` / `section` / `page`) is rich, but
  vertical page rhythm wants only TWO answers most of the time.
    - **`space-y-section`** — between top-level page regions (page
      header, filter toolbar, primary table, footer toast). The
      24-32 px breath that says "this is a different kind of thing".
    - **`space-y-default`** — inside a card, between sibling fields,
      between rows in a panel. The 16 px breath that says "same kind
      of thing, next instance".
  Use `space-y-tight` / `space-y-compact` only inside dense field
  groups where the children are micro-elements (icon + label, status
  pills). The semantic-scale ratchet at
  `tests/guards/spacing-scale-discipline.test.ts` already bans raw
  numerics; this convention guides the choice between `default` and
  `section`.
- **Border tone discipline** (Roadmap-5 PR-10): three semantic
  border tones, each with a clear role.
    - **`border-border-subtle`** — DEFAULT. Structural separators
      (form-field outlines, table-cell separators, quiet panel
      boundaries, sidebar item dividers). If you have to ask
      "default or subtle?", the answer is subtle.
    - **`border-border-default`** — Reserved for surfaces that need
      explicit containment: card outer border, table outer border,
      modal/sheet boundary, popover/tooltip outline. The "this is a
      discrete surface" statement.
    - **`border-border-emphasis`** — Reserved for state: selected
      card, active panel, focused field, hovered click target. Tone
      that says "this is the one you mean".
  Forward enforcement at `tests/guards/border-tone-budget.test.ts`
  (budget ratchet that locks the current count and only ratchets
  down).
- **Action button vocabulary** (revised 2026-05-28). The label on a
  primary "create" header button is JUST the entity noun. The `+`
  glyph rides the `icon` slot — never as text. So an entity list page's
  header trigger reads:

  ```tsx
  <Button variant="primary" icon={<Plus />} onClick={…}>Risk</Button>
  ```

  not `+ Risk` (in text) and not `Create Risk` / `New Risk` / `Add Risk`
  (verb-prefixed). The verb is dead weight once the Plus glyph is doing
  the work, and the Button primitive is `justify-center` and hugs its
  content, so the whole `[icon][gap][label]` unit centres as one symmetric
  group (`src/components/ui/button.tsx` — the old icon-balance ghost was
  reverted 2026-05-31).

  Caveats — where verbs still belong:
    - **Modal/dialog confirm buttons** keep their verbed form
      (`Create risk`, `Add document`, `Save policy`) — confirmation
      surfaces need to declare the action, not just the subject.
    - **Detail-page "+ child entity" affordances** that attach to an
      open parent ("Add Document" on vendor detail, "Add Comment" on
      a task) follow this same icon-slot rule, but if you keep a verb
      it's `Add {Entity}` (the child-attachment register).
    - **Traceability / cross-entity association** uses
      `Link {Entity}` (`Link Risk`, `Link Control`) — the verb
      changes the meaning (associating, not creating).

  Forward enforcement:
    - `tests/guards/action-label-vocabulary.test.ts` — bans literal
      `+ Word` text in JSX/source.
    - `tests/guards/action-button-canonical-entity-label.test.ts` —
      asserts the canonical entity-page header buttons render
      `icon={<Plus />}` + bare noun, AND that the header-action
      i18n keys (`addAsset`, `addRisk`, `addEvidence`, `newAudit`,
      `newFinding`) hold just the noun, not a verb-prefixed string.
- **Destructive-action vocabulary** (Roadmap-4 PR-9): every
  `<ConfirmDialog tone="danger">` confirmLabel MUST start with one of
  the canonical verbs below. Pick the one that matches the actual
  effect — the verb is the user's last clue before they commit.
    - **`Delete {Entity}`** — permanent erasure of a top-level entity
      or configuration (`Delete configuration`). The data is gone.
    - **`Remove {Item}`** — detach an item from a parent OR turn off
      an enrollment (`Remove MFA`, `Remove document`). Source row may
      live on.
    - **`Revoke {Credential}`** — invalidate an authority / credential
      (`Revoke API key`, `Revoke SCIM token`, `Revoke session`).
    - **`Discard {Draft}`** — abandon unsaved or draft state.
    - **`Archive {Entity}`** — soft delete with history preserved.
    - **`Unlink {Entity}`** / **`Detach {Entity}`** — break an
      association without deleting either side.
    - **`Reject {Request}`** — refuse an approval request or finding.
  Forward enforcement at `tests/guards/destructive-vocabulary.test.ts`.
- **Search placeholder vocabulary** (PR-9): every `<FilterToolbar
  searchPlaceholder>` value follows `Search {entityPlural}…`. One
  ellipsis (`…`, single character — not `...`). NEVER append a
  parenthetical hint like `(Enter)` / `(Press Enter)` — the
  FilterToolbar search is **live** (typing filters the table on a
  short debounce, no Enter required), so an Enter hint would be
  actively wrong. Forward enforcement at
  `tests/guards/search-placeholder-vocabulary.test.ts`. The same
  format applies to i18n `searchPlaceholder` values in `messages/`.
  Free-text search lives **inside the Filter dropdown**, NOT in a
  separate search bar: passing `searchPlaceholder` turns the Filter
  popover's top input into a live content search (the categories stay
  listed below it). Every standard list page MUST wire `searchId` +
  `searchPlaceholder` (the R14-PR7 kill sweep was reversed 2026-05-30,
  then the search was moved into the filter bar per user directive);
  presence is locked by `tests/guards/r14-no-page-searchbars.test.ts`.

## Implementation notes

Every substantive prompt — architectural decisions, new features, security
or infrastructure changes, anything worth revisiting in six months — lands
a short markdown file in `docs/implementation-notes/<YYYY-MM-DD>-<slug>.md`
alongside the code + tests. Commit messages carry the `what + why`; these
notes carry the `design + decisions + tradeoffs` in a grep-friendly form.

**Default structure** (skip any section that doesn't apply):

```markdown
# YYYY-MM-DD — <feature name>

**Commit:** `<sha> <commit subject>`

## Design
<architectural shape — diagrams or prose, 10-30 lines>

## Files
<table of files changed with one-line role per file>

## Decisions
<bullet list of non-obvious tradeoffs and why they went the way they did>
```

**Do NOT include a "Tests added" section** — the test files themselves
are the durable record. Duplicating counts into docs creates rot when the
test list moves.

**Skip** for small UI tweaks, config bumps, bug fixes that don't shift
architecture. The bar is "would a future engineer need the context?"

Existing examples: `docs/implementation-notes/2026-04-22-*.md`.

## Doc classifications

Every file in `docs/**/*.md` is classified in
`docs/_status/doc-classification.json` (the source of truth) as exactly
one of four kinds. The ratchet `tests/guardrails/docs-accuracy.test.ts`
keeps the markers honest — pick the right class when you add a doc.

- **`authoritative`** — describes shipped behaviour; **every claim must
  be true today**. This is the DEFAULT for any new doc. The ratchet
  fails CI if an authoritative doc contains a future-tense marker
  (`coming soon`, `not yet`, `TODO`, `FIXME`, `WIP`, `will be`,
  `roadmap`) outside an allowed context: a fenced code block, a tail
  `## Future work` / `## Future scaling` / `## Future direction` / `## Roadmap`
  section, a markdown-link target, or a line carrying
  `<!-- docs-accuracy-allow: <reason> -->`. When something ships,
  rewrite the doc in present tense — don't leave "will be".

- **`living`** — a design direction that is PARTIALLY shipped; explicit
  future-tense is intentional. Must carry the banner
  `> **Status: living design** — …` and split the body into
  `## Current state (true today)` + `## Roadmap (future direction)`.

- **`historical`** — a moment-in-time record. The ENTIRE
  `docs/implementation-notes/` subtree is historical by path (and
  READ-ONLY — do not edit those except to fix typos). `docs/adr/` is
  banner-exempt too (its location is the marker) but its class is still a
  per-file decision. Every other historical doc (dated audits, executed
  migration plans) carries
  `> **Status: historical record (YYYY-MM-DD)** — …` and points at the
  current authoritative doc.

- **`deprecated`** — the system it described is gone/superseded. Replace
  the body with `> **Deprecated.** … superseded by docs/<replacement>.md`.
  Don't delete the file (inbound cross-links).

When you add a doc, add its entry to `doc-classification.json` in the
same PR — the ratchet's bidirectional cross-walk fails otherwise.

**Exception, and it covers the common case: an implementation note needs NO
entry, and adding one now FAILS the ratchet.** `docs/implementation-notes/**`
is classified BY PATH as `historical`, because that is what the subtree means
— the class was never a per-file decision. It used to be stored anyway, at
549 of 675 entries, and each new note appended to the same place in the file:
adding a key rewrites the previous entry's `}` into `},`, so two PRs edit one
line and conflict. That cost five rebases in a single night (2026-08-19),
each discarding a green CI run. `docs/adr/` is deliberately NOT derived — a
superseded ADR legitimately becomes `deprecated`, so its class is still a
decision.

For every other doc, add ONLY the entry: the file carries no per-class `counts` header, and re-adding one
fails the ratchet even if the number is right. It was derived data stored
beside its own source, and the way it broke is worth remembering — two
branches each bumping `494 → 495` do not CONFLICT, so git keeps one copy,
both PRs are green, and main is wrong by one with no suspicious diff for a
reviewer to catch. A clean merge was the dangerous case, so the header is
gone rather than monitored.

### The public docs sites

One GitHub Pages deployment (Starlight, built and deployed by
`.github/workflows/docs-site.yml`) carries TWO sites, each with its own
navigation and search:

- **The help site**, https://rodnapamet.github.io/inflect-compliance/, is for
  people who USE the product and publishes `docs/user/` and nothing else —
  page guides, how-tos, runbooks. No source paths, permission keys, API routes
  or implementation detail: the owner rejected an engineering-flavoured page
  guide on 2026-10-24, and that is the line.
- **The developer site**, …/inflect-compliance/developers/, carries the
  architecture, security and contributor docs and the generated reference in
  `docs/reference/`. It never publishes `docs/user/`; a link from a developer
  doc to a user doc crosses to the help site.

Each site publishes only what `site/<site>/manifest.json` lists. **A manifest is
an ALLOWLIST: a new doc is NOT published until somebody adds it**, so writing a
doc never publishes it by accident. `SITES` in `site/scripts/stage-docs.js`
holds which folders each site may list as a folder, and a doc listed by both
sites stops the build. `tests/guardrails/docs-site-publication.test.ts` holds
both manifests on every PR.

Two more rules in the stager refuse the build, and are easy to undo by
"simplifying":

- **`NEVER_PUBLISH`** is the owner's decision of 2026-10-23 — the deployment
  and production-VM guides, the runbooks and the DPA template stay off BOTH
  sites. The guardrail restates that list, so emptying the constant fails CI.
- **`FORBIDDEN_CONTENT`** refuses a published doc that names a coordinate of
  the production estate: the GCP project id, the VM's host path, zone or
  access command, a person's `@inflect.bg` address, the production env file.
  The fix for a hit is to rewrite the line in the doc, never to loosen the rule.

**Exclusion is not confidentiality.** The repository is public; every file in
`docs/` — and this file — is already readable on github.com. Keeping a doc off
the sites keeps it out of their navigation and search. A secret never goes in
`docs/` at all. See `docs/docs-site.md`.

**Help-site docs** (`docs/user/guide/<sidebar section>/<page>.md`,
`docs/user/how-to/`) and the **generated reference** (`docs/reference/`) are
classified `authoritative` BY PATH, so they need no classification entry
(adding one fails docs-accuracy), and once a manifest lists their folder a new
file needs no manifest line either. A page guide names its page in `route:`
frontmatter and writes on-screen labels as `{{ui:<key>}}` from
`messages/en.json`. The docs build refuses a route that matches no `page.tsx`
and a key that does not resolve; the Ratchets guardrail deliberately checks
neither, so renaming a label in the app never fails a code PR.

**The developer reference is generated, never hand-written.** Each
`docs/reference/*.md` is a short introduction around a line holding only
`{{generated:<name>}}`; `scripts/docs-reference/generate.ts` writes the
fragments (roles × permissions from `getPermissionsForRole`, the page
inventory, each page's API calls and the permission each reaches, the refusal
codes) into the gitignored `site/.generated/`, and a page whose fragment is
missing stops the build. Its coverage figures (pages with no help guide, share
of API calls matched) are notices, never a gate. Template and rules:
`docs/docs-site.md`.

## UI Platform — Epics 51–60

The following epics established shared primitives, guardrail tests, and
contributor guides. **Always use the platform primitives** — never
hand-roll a replacement. Each section points to its decision-tree doc.

### Epic 51 — Design Tokens & Theme System

Use semantic token classes (`bg-bg-default`, `text-content-muted`,
`border-border-subtle`) instead of raw Tailwind color scales
(`bg-slate-800`, `text-slate-400`). Use `<Button>`, `<StatusBadge>`,
and `<EmptyState>` components instead of legacy `.btn` / `.badge` CSS
classes. See `docs/token-cheatsheet.md` and `docs/ui-buttons.md`.

### Epic 52 — DataTable Platform

Every list page must use `<DataTable>` from `@/components/ui/table`.
Never add raw `<table>` elements in app pages. Use the
`useListPagination` adapter for cursor-based APIs. See
`tests/guards/epic52-datatable-ratchet.test.ts`.

**List-page layout (the viewport-clamped scroll pattern):**
Wrap the page in `<ListPageShell>` from `@/components/layout/ListPageShell`
and pass `fillBody` to the primary `<DataTable>`. Result: the table
card fits the viewport, only the table body scrolls — page header,
filter toolbar, and pagination footer stay anchored. On mobile (<md)
the shell is a no-op and natural document scroll resumes.

```tsx
<ListPageShell>
  <ListPageShell.Header>...</ListPageShell.Header>
  <ListPageShell.Filters><FilterToolbar ... /></ListPageShell.Filters>
  <ListPageShell.Body>
    <DataTable fillBody data={...} columns={...} />
  </ListPageShell.Body>
</ListPageShell>
```

A new app page that imports `DataTable` MUST either wrap in
`<ListPageShell>` — or in `<EntityListPage>`, which mounts it
internally; the ratchet accepts either — OR add itself to
`EXEMPTIONS` in `tests/guards/list-page-shell-coverage.test.ts`
with a written reason. Exemptions exist for multi-section dashboards (Coverage,
admin/api-keys, admin/notifications, admin/integrations) and
detail-page sub-tables / wizards (risks/import) where viewport-
clamping doesn't fit. See `docs/epic-52-list-page-shell.md` for the
decision tree.

### Entity-page architecture (`EntityListPage` + `EntityDetailLayout`)

Three composition shells live in `src/components/layout/` —
`EntityListPage` (list pages), `EntityDetailLayout` (detail
pages), and `DashboardLayout` (dashboard composites). Both carry **layout, not business content**. Reach for them
whenever you build a new entity page; never re-introduce the inline
`<ListPageShell> + <FilterToolbar> + <DataTable>` block or the
inline back-link / title / tab-bar / loading-skeleton dance.

```tsx
// List page — controls reference impl: ControlsClient.tsx
<EntityListPage<Row>
  header={{ title, count, actions }}
  filters={{ defs, searchId, searchPlaceholder, toolbarActions }}
  table={{ data, columns, getRowId, onRowClick, emptyState, … }}
>
  {/* page-level modals/sheets sit as children */}
</EntityListPage>

// Detail page — controls reference impl: controls/[controlId]/page.tsx
<EntityDetailLayout
  back={{ href, label }}
  title={…}
  meta={…}
  actions={…}
  loading={…}
  error={…}
  empty={…}
  tabs={…}
  activeTab={…}
  onTabChange={…}
>
  {/* active-tab content owned by the page */}
</EntityDetailLayout>
```

The shells are reusable; the pages stay opinionated. Column defs,
filter defs (including runtime-derived options), data fetching,
mutations, optimistic updates, modals, sheets, permission gates,
and domain-specific tab bodies (e.g. `TraceabilityPanel`,
`LinkedTasksPanel`, `TestPlansPanel`) all stay in the page.

**When NOT to reach for these shells.**

  - Multi-section dashboards — reach for `<DashboardLayout>`, the
    third shell, not `EntityListPage`/`EntityDetailLayout`. They
    remain in the Epic 52 `EXEMPTIONS` list (Coverage,
    admin/api-keys, admin/notifications, admin/integrations)
    because they are not viewport-clamped list pages; adoption is
    tracked in `tests/guards/dashboard-shell-coverage.test.ts`.
  - Wizards / multi-step flows where the page isn't a single list or
    detail (risks/import).
  - Sub-tables nested inside a detail tab — `<DataTable>` directly
    is the right primitive there, not `<EntityListPage>`.

**Adoption ratchets.** Adoption is tracked by registry ratchets,
not one test per page: `tests/guards/entity-detail-shell-coverage.test.ts`
and `tests/guards/entity-detail-layout-coverage.test.ts` carry an
`adopted` flag plus a written note for every entity detail page,
and `tests/guards/dashboard-shell-coverage.test.ts` does the same
for dashboards. Three pages additionally carry a per-page
structural test — `tests/unit/controls-client-shell-adoption.test.ts`
and `tests/unit/policies-list-shell-adoption.test.ts` (list),
`tests/unit/control-detail-shell-adoption.test.ts` (detail). When
you migrate a new entity page, graduate its registry entry to
`adopted: true`; a per-page `*-shell-adoption.test.ts` is optional.
Already on `EntityListPage`: controls, policies, vendors,
incidents, vulnerabilities, security-testing, AI systems,
information registry, business-continuity, and admin
devices/personnel/training. Risks is the notable holdout —
`RisksClient.tsx` still hand-rolls `<ListPageShell>`.

See `docs/implementation-notes/2026-04-30-entity-page-architecture.md`
for the unified architecture rationale and
`docs/implementation-notes/2026-04-30-entity-detail-layout-extraction.md`
for the detail-shell extraction.

### Epic 53 — Enterprise Filter System

Use `FilterProvider` + `useFilterContext` from
`@/components/ui/filter/` and `FilterToolbar` from
`@/components/filters/FilterToolbar` for list-page filtering. Never build ad-hoc
`useState` + manual URL sync. See
`src/components/ui/filter/GUIDE.md` and `docs/filters.md`.

### Epic 54 — Modal & Sheet Strategy

Use `<Modal>` for quick create/edit/confirm flows and `<Sheet>` for
inspect-and-edit without losing list context. Never hand-roll a
`fixed inset-0 bg-black/…` overlay. See `docs/modal-sheet-strategy.md`.

### Epic 55 — Combobox & Form Primitives

Use `<Combobox>` for selection lists, `<UserCombobox>` for people
pickers, `<RadioGroup>` for 2–5 visible choices, and wrap every
field with `<FormField>`. Never use raw `<select>` or
`<input className="input">` in app pages. See
`docs/combobox-form-strategy.md`.

### Epic 56 — Tooltip & Copy Primitives

Use `<Tooltip>` for hover/focus hints, `<InfoTooltip>` for help icons,
`<CopyButton>` / `<CopyText>` / `useCopyToClipboard` for clipboard.
Never use raw `navigator.clipboard` or add new `title=` attributes.
See `docs/tooltip-and-copy-strategy.md`.

### Epic 57 — Keyboard Shortcuts & Command Palette

Register shortcuts via `useKeyboardShortcut` — never
`document.addEventListener('keydown', …)`. Always supply a
`description`. See `docs/keyboard-shortcuts.md`.

### Epic 58 — Date Pickers

Use `<DatePicker>` for single dates and `<DateRangePicker>` for
ranges. Use `formatDate` / `formatDateTime` from `@inflect/ui/lib/format-date`
for display. Never use `<input type="date">` or raw
`toLocaleDateString`. See `docs/date-picker.md`.

### Epic 59 — Dashboard Charts

When adding or modifying charts/visuals on any dashboard page,
always use the shared chart platform. See `docs/charts.md` for the
decision tree. Never use raw `<svg>`, `<polyline>`, or inline
`style={{ width: \`\${pct}%\` }}` progress bars.

### Epic 60 — Shared Hooks & Polish Primitives

Import shared hooks from `@/components/ui/hooks` (barrel): `useLocalStorage`,
`useOptimisticUpdate`, `useEnterSubmit`, `useInputFocused`, `useScroll`,
`useScrollProgress`, `useInViewport`, etc. Use the polish primitives
`<Accordion>`, `<TabSelect>`, `<ToggleGroup>`, `<Slider>`,
`<NumberStepper>` for dense interaction areas. Never hand-roll a tab
bar, segmented filter row, `localStorage` cache, Enter-submit handler,
or `<input type="number">` stepper — reach for the shared primitive. See
`docs/epic-60-shared-hooks-and-polish.md` and the ratchet
`tests/guards/epic60-ratchet.test.ts`.

### Epic 60 — Automation Events & Dispatch (backend)

The event-driven backbone the rule-builder epic will stand on.
Import everything from `@/app-layer/automation` (single barrel).
Emit via `emitAutomationEvent(ctx, input)` — never construct
`AutomationExecution` rows directly from a usecase. When adding a
new event: add to `events.ts`, add the typed variant to
`event-contracts.ts`, emit from the usecase (or audit emitter), and
write a wiring test. Action handlers, rule-builder UI, and filter
DSL evolution all plug into clearly-marked seams — don't bypass
them. See `docs/automation-events.md` for the full contributor
guide and the decision-tree for extensions.

### Epic 67 — Destructive-action undo-toast convention

Every delete / unlink / remove flow in the product MUST use
`useToastWithUndo()` from `@/components/ui/hooks`. The hook returns
a stable `trigger` function that schedules the destructive commit
to fire 5 seconds after the click; during that window a custom
toast renders with an Undo button + animated countdown bar. Click
Undo and the timer is cancelled — the destructive write never
happens. The pending state lives at module scope (NOT in component
state) so commits survive client-side navigation, mirroring Gmail's
"undo send" UX.

The wired sites are listed in `SITE_CONTRACTS`, which is the
authority, not this paragraph. They include cross-entity unlink in
`TraceabilityPanel`, control-evidence and control-requirement unlink on
the control detail page, task link removal, vendor document removal,
auditor pack-grant revoke, and BIA dependency removal. The structural
ratchet
at `tests/guards/epic-67-rollout-coverage.test.ts` locks the wiring
in — adding a new site means appending it to `SITE_CONTRACTS`.

Never write a `confirm()` blocking dialog or a fire-and-forget
direct DELETE for a routine destructive action — those are the
anti-patterns Epic 67 replaces. Top-level entity deletion (tenant,
organization, framework) is the documented exception: cascading
consequences mean the 5-second window is too short, so use a
typed-confirmation modal there instead.

See `docs/destructive-actions.md` for the canonical wiring (snapshot
+ optimistic remove + trigger), the four invariants every site must
satisfy, message-tone rules, when NOT to use the pattern, and the
test layout (hook hardening at
`src/components/ui/hooks/__tests__/use-toast-with-undo.test.ts`,
baseline + UI tests under `tests/rendered/`, structural ratchet
under `tests/guards/`).

### Epic 68 — List virtualization

Single shared windowing primitive (`<VirtualizedList>`) wraps
`react-window` v2, which sizes itself — `react-virtualized-auto-sizer`
is no longer a dependency of this repo. New surfaces go
through the primitive rather than importing `react-window` directly.
It is not the only seam today: `src/components/ui/table/virtual-table-body.tsx`
(the `<VirtualTable>` behind `<DataTable>`) imports `react-window`
directly, because a table body has to render `<tr>`/`<td>` into a
`<tbody>` and cannot nest the primitive's own scroll container.

Two production rollouts:

- **`<DataTable>` rows** — auto-virtualizes when `data.length > 1000`.
  Threshold raised from 100 → 1000 in a follow-up to scope auto-
  virtualization to genuinely large unpaginated tables (the lower
  threshold caused click-intercept regressions on medium-sized
  tables in Playwright). `virtualize={false}` opts out (Controls
  page contract). `virtualize={{ threshold: N }}` customises.
  Pages that legitimately need virtualization on smaller datasets
  should opt in explicitly. Falls back to the standard `<Table>`
  automatically when server-side pagination, aligned sub-rows
  (`renderAlignedSubRows`), or empty/error/loading chrome is
  requested. Column resizing is NOT a fallback trigger — it is
  silently force-disabled while virtualizing.
- **`<Combobox>` / `<UserCombobox>` dropdowns** — auto-virtualize
  when visible options exceed `COMBOBOX_VIRTUALIZE_THRESHOLD = 50`.
  cmdk's nav (which assumes items live in the DOM) is bypassed in
  the virtualized branch via a bespoke capture-phase keyboard layer
  bound to the search input — ArrowDown / ArrowUp / Home / End /
  Enter all flow through there with `aria-activedescendant` tracking.
  `<UserCombobox>` is a thin wrapper over `<Combobox>` so it gets
  virtualization for free.

Performance contract: any list above the threshold renders ≤30 row /
option nodes regardless of dataset size. The test in
`tests/rendered/combobox-virtualize.test.tsx` locks that DOM count at
1000 options. It also carried a `<2s` wall-clock budget over the same
render+open until 2026-09-06; that was removed because its verdict on
the regression it named was a coin flip — with all 1000 items rendered,
eight measured samples straddled the ceiling (1318-2397 ms, four over
and four under), while the DOM count read 1000 against `<=30` every
time. The count is the sole detector and the only machine-independent
one; what it gives up is nodes that each got more expensive to build.

See `docs/list-virtualization.md` for the rollout decision tree
(when to use the primitive directly vs reach for `<DataTable>` /
`<Combobox>`), the five `VirtualizedList` contract rules, the
DataTable + Combobox preserved/dropped feature lists, and the test
layout.

### Risk Quantification — RQ3 roadmap (complete)

The risk-quantification cohort (RQ3-1 → RQ3-10 + the six OB-* polish
points) is the architectural shift from "qualitative and quantitative
side-by-side" to "loss distribution leads, sensors update beliefs,
controls carry a price". The wave reshaped the dashboard, added a
board view, closed the KRI ⇄ assessment loop, and introduced
Mitigation ROI — each PR carries an implementation note.

**Read the capstone first:** [`docs/rq3-roadmap-complete.md`](docs/rq3-roadmap-complete.md).
It indexes every implementation note (`docs/implementation-notes/`) and
the load-bearing decisions a new contributor needs to understand the
post-RQ3 codebase.

The capstone's index is checked by `npm run docs:lint`, which is
**advisory and not wired into CI**. It used to be gated by
`tests/guards/rq3-11-capstone.test.ts`, deleted 2026-08-06: requiring
every `rq3-*.test.ts` filename to appear in a markdown file meant
shipping an RQ3 follow-up turned CI red until the filename was pasted
into prose — and since the convention also asked for a ratchet per PR,
the cheapest path back to green was writing another ratchet. See
**[the epic-ratchet lifecycle](#epic-ratchet-lifecycle)** above for the
policy that replaced it.
