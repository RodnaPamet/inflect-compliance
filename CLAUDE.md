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
- **`EXTERNAL_AUDITOR` and `CLIENT` each hold nothing, reach one namespace and have
  one writer.** Both are the enum's last values, on rung 0 with an all-false
  permission set (`noPermissions()`); their reach is their own grant or level on the
  context (`ctx.externalAudit`, `ctx.client`), never a permission key. Everything about
  them, the audit edition's client exchange, datasets and inventory procedures
  included, is in [`.claude/guides/confined-roles.md`](.claude/guides/confined-roles.md).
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

### Identity lifecycle — JML

The leaver and joiner passes that disable, and create, accounts in a customer's own directory: the four scheduled jobs and their order, the write-mode ladder (DISABLED, DRY_RUN, AUTOMATIC) and its clamps, the one write seam per table, the write journal and its restore, and how HRIS behaviour is proven. Read it before touching identity sync, account links, the leaver or joiner pass, the write journal or an HRIS connector; use the `identity-chain-diagnostic` skill when the chain produces nothing. Guide: [`.claude/guides/identity-jml.md`](.claude/guides/identity-jml.md).

### Legacy access recertification

Reading legacy applications' access tables through operator-hosted MCP servers and reconciling them against HR. Its five invariants (legacy code never writes a directory table; only a strong deterministic signal produces `LINKED`; legacy data is untrusted; fail closed and never silently; zero is never complete) and the rules of the engine, the MCP client, snapshots, the review queue and campaigns are in the guide. Read it before touching `src/lib/identity/reconcile/`, `src/lib/legacy-access/`, `src/lib/mcp/client/` or the legacy usecases. Guide: [`.claude/guides/legacy-access-recertification.md`](.claude/guides/legacy-access-recertification.md).

### Agentic AI for IAM roadmap

Extending IAM controls to autonomous agents: the scanner report contracts and the harness ladder (report-only), the harness, third-party application, agent-surface rules and probe-run ingests, client estates, the registration intake, agent recertification, A2A peers and messaging, auditor independence, procedures and workpaper sampling, skills, the retirement cascade and ownership transfer, per-agent evidence, the integration passport, the owner-orphan pass, the service-principal disable, credential hygiene and the `AI_ADMIN` role. `docs/agentic-iam-roadmap.md` is the source of truth for intent. Read the guide before touching `src/lib/agentic/`, `src/lib/mcp/` or any agent usecase, route or table. Guide: [`.claude/guides/agentic-iam.md`](.claude/guides/agentic-iam.md).

### Agent code execution

An agent may run a Python program over its own run's tool results in a per-run sandbox on Inflect's OpenShell gateway, with no network, through the one `run_code` tool. Four keys decide who is offered it (deployment, plan, workspace owner, the engine's `RUNS_CODE`), a kill deletes the sandboxes it reaches, and a code file becomes Evidence only through an `EVIDENCE` proposal. `docs/agent-code-execution-design.md` is the source of truth. Read the guide before touching `src/lib/agentic/code-execution/`, `src/lib/openshell/` or the code-run surfaces. Guide: [`.claude/guides/agent-code-execution.md`](.claude/guides/agent-code-execution.md).

### Microsoft Agent 365

Identities, telemetry, inventory and Work IQ for registered agents: a member's Work IQ sign-in held for one run, the on-behalf-of exchange and its checks, the pinned Work IQ tool list, writes sent by their run or approver, Teams and Outlook messages and their replies. `docs/microsoft-agent-365-integration-design.md` is the source of truth. Read the guide before touching `providers/microsoft-agent-365/` or the Agent 365 usecases. Guide: [`.claude/guides/microsoft-agent-365.md`](.claude/guides/microsoft-agent-365.md).

### Claude agent engines

The agent builder and the engines that run what it builds (the Tool Runner, Flue, Managed Agents, the static driver): the engine-neutral tool core, the kill switch and caps before every model call, run leases and checkpoints, agent profiles and their four-eyes approval, the one Anthropic client seam, skills and sub-agents, deferral and compaction, the engine settings, the conformance suite, and everything Managed Agents creates in a customer's or Inflect's workspace. The three global rules: the engine decides what to try and the funnel what is permitted; authority only narrows; nothing new is stored at Anthropic without the sub-processor step. Read the guide before touching `src/lib/agentic/` engines, drivers, profiles or the Anthropic client. Guide: [`.claude/guides/agent-engines.md`](.claude/guides/agent-engines.md).

### Inflect Business module boundaries

CRM, ERP and the Islestone project module (PM) are modules beside the legacy product, and each must run alone. `docs/inflect-business/ownership-map.json` owns every route, job, schema file, role and side door, and seven checks hold the line (imports through contracts, data access, relations and placement, the one task engine, one admin console, one agentic engine, explicit module policy). The guide also carries each module's rules: CRM's records, intake, pipeline, quotes, invoicing, channels, bookings, marketing and orders; ERP's stock, ledger, bank, HR, payroll, tax filings and close; commercial rights, seats and exports; and the company papers list. Read it before touching any file under a `crm`, `erp` or `pm` path, `company-papers` code, `src/lib/modules/`, the module gate or a module's schema. Guide: [`.claude/guides/inflect-business-modules.md`](.claude/guides/inflect-business-modules.md).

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
