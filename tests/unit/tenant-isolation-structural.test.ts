/**
 * Structural guardrails for tenant/scope isolation.
 *
 * These tests scan the codebase and FAIL if:
 * 1. session.tenantId is used outside allowlisted files
 * 2. Protected pages exist outside /t/[tenantSlug]
 * 3. Business API routes exist outside /api/t/[tenantSlug] (auth routes excluded)
 */

import * as fs from 'fs';
import * as path from 'path';

const SRC_ROOT = path.resolve(__dirname, '../../src');

function walkDir(dir: string, ext = '.ts'): string[] {
    if (!fs.existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...walkDir(fullPath, ext));
        } else if (entry.name.endsWith(ext) || entry.name.endsWith('.tsx')) {
            results.push(fullPath);
        }
    }
    return results;
}

describe('Structural Guard: Tenant Isolation Conventions', () => {
    // ─── 1. Forbid session.tenantId usage ───
    describe('session.tenantId must not be used outside allowlisted files', () => {
        // These files are allowed to use session.tenantId:
        // - context.ts: builds RequestContext from session for legacy routes
        // - audit-log.ts: legacy wrapper (no routes call it, but kept for backward compat)
        const ALLOWLIST = new Set([
            path.join(SRC_ROOT, 'app-layer', 'context.ts'),
            path.join(SRC_ROOT, 'lib', 'audit-log.ts'),
        ]);

        const allTsFiles = walkDir(SRC_ROOT);

        for (const filePath of allTsFiles) {
            if (ALLOWLIST.has(filePath)) continue;
            // Skip test files and declaration files
            if (filePath.includes('__tests__') || filePath.endsWith('.d.ts')) continue;

            const relPath = filePath.replace(SRC_ROOT + path.sep, '');

            it(`${relPath} must NOT use session.tenantId`, () => {
                const content = fs.readFileSync(filePath, 'utf8');
                const lines = content.split('\n');
                const violations = lines.filter((line) => {
                    const trimmed = line.trim();
                    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return false;
                    return /session\.tenantId/.test(trimmed);
                });
                expect(violations).toEqual([]);
            });
        }
    });

    // ─── 2. Forbid protected pages outside /t/[tenantSlug] ───
    describe('protected pages must live under /t/[tenantSlug]', () => {
        const appDir = path.join(SRC_ROOT, 'app');

        // These root-level pages are allowed (they're redirectors/public):
        const ALLOWED_ROOT_PAGES = new Set([
            'page.tsx',          // Root redirector → /t/<slug>/dashboard
            'login',             // Public login page
            'register',          // Public register page
            'forgot-password',   // Public password-reset request page (credentials flow)
            'reset-password',    // Public password-reset confirm page (emailed token link)
            'passkey',           // The phone's side of a passkey by QR code; nobody is signed in there
            'account',           // Identity-level account settings (e.g. /account/security
                                 // change-password). Not tenant-scoped — a user's
                                 // password is one identity, shared across every tenant.
            'dashboard',         // Legacy redirect shim → /t/<slug>/dashboard
            'not-found.tsx',     // 404 page
            'error.tsx',         // Error boundary
            'layout.tsx',        // Root layout
            'global-error.tsx',  // Global error boundary
            'audit',             // Public auditor share view (/audit/shared/[token])
            // Epic 1, PR 3 — invite preview page (sign-in gated, any tenant).
            // User is not yet a member of the target tenant — cannot go under /t/.
            'invite',
            // Epic 1, PR 3 — landing for authenticated users with no active membership.
            // PR 4 wires middleware to redirect here when JWT has no tenantId.
            'no-tenant',
            // Epic 1, R-1 — tenant picker: user selects which of their memberships to enter.
            // Must be root-level (not under /t/) because the user hasn't chosen a tenant yet.
            'tenants',
            // Epic O-4 — hub-and-spoke org layer. Pages under /org/[orgSlug]
            // resolve OrgContext (NOT RequestContext) and operate above the
            // tenant scope. Drill-down navigations from the portfolio still
            // route into /t/{tenantSlug}/... where standard tenant
            // isolation applies.
            'org',
            // Epic G-3 — public token-gated vendor questionnaire response
            // page. The external respondent has no session and no tenant
            // membership; the page is reached via the email's
            // ?t=<rawToken> link. Token verification matches against the
            // assessment row's tenantId; the page lives outside /t/ by
            // design. Mirrors the audit/shared shape.
            'vendor-assessment',
            // Trust Center — INTENTIONALLY public, unauthenticated compliance
            // page (/trust/<slug>). Lives outside /t/ by design and reads ONLY
            // the curated TrustCenter projection — never tenant data (import
            // isolation enforced by trust-center-coverage.test.ts).
            'trust',
            // Web Bot Auth Phase 2 — INTENTIONALLY public, unauthenticated
            // page describing the vendor monitor's crawler (/bots/vendor-monitor),
            // linked from the bot's User-Agent so a site operator can see who
            // is fetching. Exact path in PUBLIC_PATH_EXACT. It reads no
            // database row and names no tenant: only deployment config.
            'bots',
            // The public home page and privacy policy (#5957), required by
            // Google's OAuth verification. Static copy only: they read no
            // database row and name no tenant. Exact paths in PUBLIC_PATH_EXACT.
            'about',
            'privacy',
            // Inflect Business P08.3d — a customer's CRM booking link
            // (/crm-booking/<token>). The customer has no session and no
            // membership; the page reads only the link's workspace language by
            // the token's hash, and the booking comes from
            // /api/crm-booking/<token>, which works inside the link's
            // workspace as its system principal. Mirrors audit/shared.
            'crm-booking',
            // Islestone module A9b2 — a public PM intake form
            // (/pm-forms/<publicId>) and its requester's confirmation page
            // (/pm-forms/confirm/<token>). The person has no session and no
            // membership; the form page reads one form through
            // `usecases/pm/intake-public.ts`, which answers null for every
            // form that is not open to the public, and the confirmation page
            // reads nothing (tests/guards/pm-public-intake-boundary.test.ts).
            'pm-forms',
            // Islestone module 8.4e — a project's roadmap, or a page, shown to
            // anyone with a link (/pm-share/<token>). The reader has no session
            // and no membership; the page reads through
            // `usecases/pm/public-link-read.ts` alone, which answers null for
            // every link that does not open, and shows what the closed schema
            // of `domain/pm/public-view.ts` names
            // (tests/guards/pm-public-link-boundary.test.ts).
            'pm-share',
        ]);

        // Get immediate children of app/ that are page directories
        if (fs.existsSync(appDir)) {
            const entries = fs.readdirSync(appDir, { withFileTypes: true });
            for (const entry of entries) {
                // Skip t/ (tenant-scoped), api/ (API routes), and allowed items
                if (entry.name === 't' || entry.name === 'api') continue;
                if (ALLOWED_ROOT_PAGES.has(entry.name)) continue;

                // Skip Next.js template files and parenthesized route groups
                if (entry.name.startsWith('(') || entry.name.startsWith('_')) continue;

                if (entry.isDirectory()) {
                    // Check if this directory contains any page.tsx
                    const pagesInDir = walkDir(path.join(appDir, entry.name))
                        .filter((f) => f.endsWith('page.tsx'));

                    for (const pageFile of pagesInDir) {
                        const relPath = pageFile.replace(SRC_ROOT + path.sep, '');
                        it(`DISALLOWED: ${relPath} — protected page outside /t/[tenantSlug]`, () => {
                            // If this test runs, the page exists outside /t/ and isn't allowlisted
                            throw new Error(`Page file ${relPath} exists outside /t/[tenantSlug]. Move it or add to allowlist.`);
                        });
                    }
                }
            }
        }

        it('all tenant-scoped pages are under /t/[tenantSlug]', () => {
            // Verify /t/ directory exists and has pages
            const tenantPagesDir = path.join(appDir, 't');
            expect(fs.existsSync(tenantPagesDir)).toBe(true);

            const tenantPages = walkDir(tenantPagesDir)
                .filter((f) => f.endsWith('page.tsx'));
            expect(tenantPages.length).toBeGreaterThan(0);
        });
    });

    // ─── 3. Forbid API routes outside /api/t/[tenantSlug] (except auth) ───
    describe('business API routes must live under /api/t/[tenantSlug]', () => {
        const apiDir = path.join(SRC_ROOT, 'app', 'api');

        // Auth routes are allowed at the root level
        const ALLOWED_API_DIRS = new Set([
            'admin', 'auth', 't', 'risk-templates', 'audit', 'staging',
            'health', 'livez', 'readyz', 'stripe', 'security', 'csp-report',
            'storage', 'integrations', 'scim',
            // Epic MCP — the MCP server endpoint. Authenticated by a scoped
            // TenantApiKey that CARRIES the tenant (no slug in the URL, like the
            // other API-key public routes). Every tool/resource call resolves a
            // RequestContext via `verifyApiKey` and runs in `runInTenantContext`
            // (RLS) — the tenant chain is enforced per call, not via the path.
            'mcp',
            // SP-4 — external webhook receivers (MS Graph change notifications).
            // Caller is Graph, not a tenant member; the receiver verifies
            // clientState + resolves the tenant itself.
            'webhooks',
            // Epic 1, PR 3 — public invite preview + redemption endpoints.
            // These routes are intentionally outside /api/t/[tenantSlug] because
            // the caller is not yet a tenant member and has no tenantId in scope.
            'invites',
            // Epic O-1/O-2 — hub-and-spoke organization layer. Org
            // routes resolve `OrgContext` (NOT `RequestContext`) and
            // operate above the tenant scope. The cross-tenant drill-
            // down inside these routes still goes through
            // `withTenantDb(tid, …)` per-tenant — RLS is preserved.
            // See `src/app-layer/usecases/portfolio.ts` security
            // invariant comment for the full argument.
            'org',
            // GAP-10 — Swagger UI route. HARD 404 in production
            // (`isDocsEnabled()` in src/app/api/docs/route.ts), so it
            // never serves a request in a tenant-data context. The
            // tenant-scoping invariant doesn't apply to dev-only docs.
            'docs',
            // Epic G-3 — public token-gated vendor questionnaire
            // response surface. The external respondent has no
            // session and no tenant-membership; tenant resolution
            // happens through the assessment row's tenantId after
            // the SHA-256 access-token verifier matches. The path
            // is also in PUBLIC_PATH_PREFIXES so middleware skips
            // JWT verification. See
            // src/lib/security/external-assessment-access.ts and
            // src/lib/errors/route-exemptions.ts (anti_enumeration).
            'vendor-assessment',
            // Avatar roadmap P3 — account-level (session-scoped)
            // routes. A user's profile/avatar is theirs across every
            // tenant, so `/api/account/*` resolves the session user,
            // never a `RequestContext` — the same reason `/api/auth/*`
            // sits outside `/api/t/`. The avatar upload/delete acts
            // only on `session.user.id`; the serve route is read-only.
            'account',
            // PR-8 — public trust-center visitor surface (access-request +
            // token download). No session; tenant is resolved from the
            // enabled TrustCenter row by public slug, mirroring
            // vendor-assessment. Reads/writes only the 3 TrustCenter tables.
            'trust',
            // Web-vitals RUM sink. A public, unauthenticated, best-effort
            // telemetry beacon receiver (Core Web Vitals + Next nav timing).
            // It carries NO tenant data and resolves no RequestContext —
            // samples are bounded to {allowlisted metric name, normalized
            // route, CWV rating} with no tenant/user labels. Same rationale
            // as `csp-report`: a fire-and-forget browser beacon, not a
            // tenant-scoped business route. See
            // src/lib/observability/web-vitals.ts.
            'telemetry',
            // #3679 — the inbound A2A endpoint, `/api/a2a/[tenantSlug]/peers/[peerId]`.
            // Tenant-scoped by its own [tenantSlug] segment, but NOT under
            // /api/t/: the caller is another organisation's agent with no
            // session, and /api/t/** is gated at the edge by the session's
            // membership check. `handleInboundA2a` resolves the tenant from the
            // slug, binds the run under a tenant context, and authenticates
            // the peer itself (credential, signature, admission) — triaged
            // PROTOCOL_CREDENTIAL in api-route-has-some-authorization.
            'a2a',
            // #6341 — the Agent 365 messaging endpoint,
            // `/api/agent365/[tenantSlug]/messages`. Tenant-scoped by its own
            // [tenantSlug] segment, but NOT under /api/t/: the caller is
            // Microsoft's Bot Framework with no session. The handler verifies
            // Microsoft's token for the addressed agent identity, resolves the
            // tenant through the edition side door, and starts the run as the
            // matched member — triaged PROTOCOL_CREDENTIAL in
            // api-route-has-some-authorization.
            'agent365',
            // Owner decision 2026-11-27 — `/api/evals/nightly-switches`, the
            // LLM evaluation nightlies' switch read. The caller is a GitHub
            // Actions runner with no session; it reads three platform-level
            // booleans (`EvalNightlySwitch`, no tenant column) behind a bearer
            // token checked in the handler (`verifyEvalsSwitchReadToken`). It
            // touches no tenant data and resolves no RequestContext.
            'evals',
            // Inflect Business P03.1b — `/api/crm-intake/[publicId]`, the public
            // CRM intake form. The caller is a website visitor with no session,
            // so it cannot sit under /api/t/**, which the edge gates on the
            // session's membership. The workspace comes from the published form
            // row found by its unguessable `publicId`, never from the request;
            // a form not published, or a workspace not holding CRM, is one 404;
            // everything after that runs in the form's own tenant context
            // (`usecases/crm/intake-public.ts`). Mirrors `trust`.
            'crm-intake',
            // Inflect Business P06.3a — `/api/crm-quote-document/[token]`, a
            // CRM quote customer link. The caller is a customer with no
            // session; the workspace comes from the link row found by its
            // token's SHA-256, never from the request; the revision is read as
            // the link's creator in that workspace
            // (`usecases/crm/quote-document-public.ts`). Mirrors `crm-intake`.
            'crm-quote-document',
            // F4 — `/api/dsar-export/[token]`, a one-person export's one-time
            // link. The caller is the person the request is about, with no
            // session; the workspace comes from the export row found by its
            // token's SHA-256, never from the request
            // (`usecases/person-export/person-exports.ts`). Mirrors `crm-quote-document`.
            'dsar-export',
            // Inflect Business P08.3b — `/api/crm-booking/[token]`, a CRM
            // booking link. The caller is a customer with no session; the
            // workspace comes from the link row found by its token's SHA-256,
            // never from the request; the one booking is read and changed by
            // CRM's own system principal in that workspace
            // (`usecases/crm/booking-public.ts`). Mirrors `crm-quote-document`.
            'crm-booking',
            // Islestone module A9b — `/api/pm-intake/forms/[publicId]` and
            // `/api/pm-intake/confirm`, a PM public intake form's submit and
            // its requester's address confirmation. The caller has no session;
            // the workspace comes from the form row found by its unguessable
            // `publicId` or the request row found by its token's SHA-256,
            // never from the request; everything after that runs in that
            // workspace as its system user (`usecases/pm/intake-public.ts`).
            // Mirrors `crm-intake`.
            'pm-intake',
            // Islestone module A9c — `/api/pm-email/resend`, the inbound email
            // provider's webhook. The caller is a machine with a signature
            // over the body; the workspace comes from the project row found by
            // the recipient address's unguessable token; everything after that
            // runs in that workspace as its system user
            // (`usecases/pm/intake-email.ts`).
            'pm-email',
            // Islestone module 8.4e — `/api/pm-share/[token]/pictures/[ref]`,
            // a picture of a page shown to anyone with a link. The workspace
            // comes from the link row found by its token's SHA-256, never from
            // the request; everything after that runs in that workspace as its
            // system user (`usecases/pm/public-link-read.ts`).
            'pm-share',
            // Islestone module A38b — `/api/pm-chat/slack/*`. The two returns
            // (`callback`, `identity-callback`) are where Slack sends a member
            // back: a sealed state names the workspace, its person must be the
            // session's and `requirePermission` is asked first. `events` is
            // `pm-email`'s: a signature over the raw body, then the workspace
            // from the connection row found by the Slack team
            // (`usecases/pm/chat-events.ts`), and so are A38c's `interactions`,
            // `commands` and `options`, which then act as the member who
            // linked the Slack user (`usecases/pm/chat-actor.ts`).
            'pm-chat',
        ]);

        // Legacy routes are allowed as documented thin wrappers
        // that delegate to getLegacyCtx → usecases (kept for backward compat)
        const ALLOWED_LEGACY_ROUTES = new Set([
            'assets', 'audit-log', 'audits', 'clauses', 'controls',
            'dashboard', 'evidence', 'files', 'findings', 'mapping',
            'notifications', 'policies', 'reports', 'risks', 'tasks',
        ]);

        if (fs.existsSync(apiDir)) {
            const entries = fs.readdirSync(apiDir, { withFileTypes: true });

            for (const entry of entries) {
                if (!entry.isDirectory()) continue;
                if (ALLOWED_API_DIRS.has(entry.name)) continue;
                if (ALLOWED_LEGACY_ROUTES.has(entry.name)) continue;

                // Any NEW route directory that isn't in the allowlists is a violation
                const routeFiles = walkDir(path.join(apiDir, entry.name))
                    .filter((f) => f.endsWith('route.ts'));

                for (const routeFile of routeFiles) {
                    const relPath = routeFile.replace(SRC_ROOT + path.sep, '');
                    it(`DISALLOWED: ${relPath} — new API route outside /api/t/[tenantSlug]`, () => {
                        throw new Error(`Route ${relPath} exists outside /api/t/. New routes MUST go under /api/t/[tenantSlug]/.`);
                    });
                }
            }
        }

        it('all legacy API routes use getLegacyCtx (not direct prisma)', () => {
            // Verify that each allowed legacy route uses getLegacyCtx
            for (const dir of ALLOWED_LEGACY_ROUTES) {
                const routeFile = path.join(apiDir, dir, 'route.ts');
                if (!fs.existsSync(routeFile)) continue;

                const content = fs.readFileSync(routeFile, 'utf8');
                const usesLegacyCtx = content.includes('getLegacyCtx');
                const usesUsecase = /import.*from.*usecases/.test(content);

                // Legacy routes must use getLegacyCtx OR import from usecases
                expect(usesLegacyCtx || usesUsecase).toBe(true);
            }
        });

        it('tenant-scoped API routes exist and outnumber legacy', () => {
            const tenantRouteDir = path.join(apiDir, 't');
            expect(fs.existsSync(tenantRouteDir)).toBe(true);

            const tenantRoutes = walkDir(tenantRouteDir)
                .filter((f) => f.endsWith('route.ts'));

            // We have 32 tenant routes vs 28 legacy — tenant should be >= legacy
            expect(tenantRoutes.length).toBeGreaterThanOrEqual(28);
        });
    });

    // ─── 4. Forbid flat fetch('/api/...') in tenant-scoped pages ───
    describe('tenant-scoped pages must use apiUrl() for all fetch calls', () => {
        const tenantPagesDir = path.join(SRC_ROOT, 'app', 't');

        if (fs.existsSync(tenantPagesDir)) {
            const pageFiles = walkDir(tenantPagesDir)
                .filter((f) => f.endsWith('page.tsx'));

            for (const filePath of pageFiles) {
                const relPath = filePath.replace(SRC_ROOT + path.sep, '');

                it(`${relPath} must NOT use flat fetch('/api/...')`, () => {
                    const content = fs.readFileSync(filePath, 'utf8');
                    const lines = content.split('\n');
                    // Global (non-tenant-scoped) API routes are allowed
                    const GLOBAL_APIS = ['/api/risk-templates', '/api/auth/'];
                    const violations = lines.filter((line) => {
                        const trimmed = line.trim();
                        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return false;
                        // Match fetch('/api/... or fetch(`/api/...
                        if (!/fetch\s*\(\s*[`'"]\/api\//.test(trimmed)) return false;
                        return !GLOBAL_APIS.some(p => trimmed.includes(p));
                    });
                    expect(violations).toEqual([]);
                });
            }
        }
    });
});
