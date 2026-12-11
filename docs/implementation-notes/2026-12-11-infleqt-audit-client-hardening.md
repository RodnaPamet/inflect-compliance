# 2026-12-11 — Infleqt Audit 2H: the Client role, hardened

Issue #6235, Phase 2 of `docs/infleqt-audit-roadmap.md`.

## Design

Four checks, each against a population read from disk rather than a list
somebody keeps:

1. **The census of writers** (`tests/unit/client-role-writers.test.ts`)
   already covered `src/`. It now reads `prisma/` (seeds and every
   `migration.sql`) and `scripts/` too, because a migration or a script that
   wrote the role would write it in production as surely as a usecase. A
   migration is a writer only on an `UPDATE … SET "role" = 'CLIENT'` or an
   `INSERT` naming it, within one statement; the CHECKs of 2b and 2c
   compare the role and are readers. The one entry outside `src/` is
   `prisma/seed.ts`, and the census asserts no build script, deploy file or
   the Dockerfile runs it.
2. **Confinement over every route** (`tests/unit/client-confinement-every-route.test.ts`).
   `client-edge-allowlist.test.ts` covered the tenant API and the `(app)`
   pages. This runs the real middleware, as a session that is a Client and
   nothing else, over every other `route.ts` and `page.tsx`: the
   organization console, the top-level and legacy APIs, sign-in and invite
   pages, webhooks, machine endpoints. Each route the edge lets through must
   be public (`isPublicPath`), the namespace, refused on the server, or a
   named `OWN_ACCOUNT` entry. "Refused on the server" means EVERY exported
   handler reaches `getTenantCtx` or `getLegacyCtx` through the call graph.
3. **Evidence only through its request** (`tests/guards/client-evidence-through-request.test.ts`).
   Every declaration reachable from the Client namespace that reads an
   evidence row, a file record, an evidence link, or calls a firm-side
   evidence read must ask `clientEvidenceRequestWhere` or `assertClientMay`
   in the same declaration. Today the namespace reads none, so the guard
   proves its detector on planted reads; 3b's pages are written against it.
   The edge refuses a Client every tenant evidence and file route, by every
   method.
4. **The nightly scan signs in as a Client.** The seed adds an audit firm
   (`acme-audit`, audit edition), its client workspace (`acme-client`, owned
   by `partner@acme.com`) and a Client (`client@acme.com`, a manager). The
   DAST matrix gains `client`. Because a Client always owes an MFA code (2d),
   its login runs `.zap/pass-mfa.mjs`, which enrols an authenticator and
   passes the challenge through the app's own APIs, then reads the refreshed
   cookie from `/api/auth/session`. The step fails unless
   `/t/acme-client/client` then answers 200.

## Files

| File | Role |
| --- | --- |
| `prisma/seed.ts` | The audit firm, its client workspace, the partner and the Client |
| `.github/workflows/dast.yml` | The `client` matrix entry and the MFA pass in the login step |
| `.zap/pass-mfa.mjs` | Enrol, verify, pass the challenge, return the refreshed session token |
| `tests/guardrails/dast-workflow-pinning.test.ts` | Pins the `client` role and its MFA pass |
| `tests/unit/client-role-writers.test.ts` | The census outside `src/` |
| `tests/unit/client-confinement-every-route.test.ts` | Confinement over every route outside the tenant populations |
| `tests/guards/client-evidence-through-request.test.ts` | Evidence through the request scope; the edge refuses the evidence routes |
| `docs/infleqt-audit-roadmap.md`, `docs/dast.md`, `CLAUDE.md` | Current state and decisions 54 to 56 |

## Decisions

- **A firm of its own for the scan** (owner decision 54). Putting the Client
  in `acme-corp` would have needed that workspace in the audit edition, which
  changes what the other four roles scan. The partner owns the client
  workspace, so `admin@acme.com` gains no workspace and its picker is
  unchanged.
- **The scan enrols at run time instead of seeding a TOTP secret.** A seeded
  secret would have to be encrypted with the deployment's `AUTH_SECRET` in
  the seed and repeated in the workflow; enrolling through the API needs
  neither, and exercises the same path a person takes.
- **Per-handler, not per-file.** The call-graph analyzer visits each body
  once across all handlers, so a builder reached by GET is not listed again
  under POST. The test walks each handler alone, with the other exports
  hidden in a source override; a test proves a POST without a context beside
  a GET with one fails.
- **`OWN_ACCOUNT` is pinned by name.** A route the Client reaches that builds
  no refusing context is a reviewed entry. One worth noting: `POST /api/org`
  lets any signed-in person create an organization of their own, a Client
  included. It grants nothing over anybody else's workspaces, and was left as
  it is for every role.
- **Evidence: a guard now, the behaviour in 3H** (owner decision 55). There is
  no Client upload until 3b, so a behavioural test now would test nothing.
  The 3H row of the roadmap names the proof it owes.
- **Verified against a booted app.** The seed was run on a fresh database and
  the scan's login, `.zap/pass-mfa.mjs` included, was run against a dev
  server: the session moved from the MFA challenge to the namespace home
  (200), a tenant API answered 403 and `/t/acme-client/dashboard` sent the
  Client back to its namespace.
