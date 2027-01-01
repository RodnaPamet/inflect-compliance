/**
 * CI Regression Guard: Prevents accidental direct prisma/logAudit usage in route handlers.
 *
 * This test scans source files and FAILS if:
 * - Repositories import global prisma (except allowlisted)
 * - Usecases import global prisma (except allowlisted)
 * - ANY route handler (tenant-scoped or legacy) contains direct prisma usage
 * - ANY route handler contains logAudit calls (should be in usecases/events)
 * - ANY business route handler contains requireRole calls (should be in policies)
 *
 * RUN: npx jest tests/unit/no-direct-prisma.test.ts
 */

import * as fs from 'fs';
import * as path from 'path';

const SRC_ROOT = path.resolve(__dirname, '../../src');

function readFilesInDir(dir: string, ext = '.ts'): { name: string; content: string; relPath: string }[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .filter((f) => f.endsWith(ext))
        .map((f) => ({
            name: f,
            content: fs.readFileSync(path.join(dir, f), 'utf8'),
            relPath: path.join(dir, f).replace(SRC_ROOT, 'src'),
        }));
}

function walkDir(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...walkDir(fullPath));
        } else if (entry.name.endsWith('.ts')) {
            results.push(fullPath);
        }
    }
    return results;
}

function getNonCommentLines(content: string): string[] {
    return content.split('\n').filter((line) => {
        const trimmed = line.trim();
        return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    });
}

describe('CI Guard: No direct prisma in tenant-scoped code', () => {
    // ─── Repositories ───
    const REPO_ALLOWLIST = ['ClauseRepository.ts', 'RiskTemplateRepository.ts', 'SsoConfigRepository.ts', 'IdentityLinkRepository.ts'];

    const repos = readFilesInDir(path.join(SRC_ROOT, 'app-layer/repositories'));

    for (const file of repos) {
        if (REPO_ALLOWLIST.includes(file.name)) continue;

        it(`${file.name} must NOT import global prisma`, () => {
            const hasPrismaImport =
                file.content.includes("from '@/lib/prisma'") ||
                file.content.includes('from "@/lib/prisma"') ||
                file.content.includes("from '../../lib/prisma'") ||
                file.content.includes('from "../../lib/prisma"');

            expect(hasPrismaImport).toBe(false);
        });
    }

    // ─── Usecases ───
    const USECASE_ALLOWLIST: string[] = [
        'sso.ts', 'mfa.ts', 'mfa-enrollment.ts', 'mfa-challenge.ts', 'passkeys.ts', 'passkey-phone.ts',
        'session-security.ts', 'webhook-processor.ts', 'scim-users.ts',
        // The invitation of a directory's person who has an account already: the
        // same token-authenticated caller as scim-users, with no user session to
        // bind a tenant context to. Every query names the token's tenant.
        'scim-invited-users.ts',
        // EI-3 — scim-groups resolves SCIM externalIds → IC users via a global
        // userIdentityLink lookup (cross-context, like scim-users); group
        // mutations themselves run inside runInTenantContext.
        'scim-groups.ts',
        'framework.ts', 'audit-hardening.ts',
        // Epic 1, PR 3 — redeemInvite and previewInviteByToken operate without
        // a tenant-scoped RequestContext (the caller is not yet a tenant member),
        // so they use the global prisma client directly. RLS policies are
        // bypassed intentionally here since the user has no tenant session.
        'tenant-invites.ts',
        // Epic 1, PR 2 — createTenantWithOwner + transferTenantOwnership run
        // under platform-admin auth with NO user RequestContext. Tenant is
        // being created or its ownership is changing; RLS doesn't apply
        // (Tenant itself is not in TENANT_SCOPED_MODELS).
        'tenant-lifecycle.ts',
        // Epic O-2 — org-layer usecases. Organization + OrgMembership are
        // user-scoped (org_isolation policy keyed on app.user_id), NOT
        // tenant-scoped — they're not in TENANT_SCOPED_MODELS. The
        // provisioning service crosses tenant boundaries by design (one
        // ORG_ADMIN add fans out to N tenants); cross-tenant fan-out goes
        // through createMany/deleteMany under the postgres role. The
        // tenant-scoped portion of `org-tenants.ts` (the OWNER membership
        // for the new tenant) runs in the same transaction as the tenant
        // creation itself — there's no pre-existing tenant ctx to switch
        // into, same pattern as `tenant-lifecycle.ts` above.
        'org-members.ts',
        'org-provisioning.ts',
        'org-tenants.ts',
        // Infleqt Audit 1b — a firm's staff assignment crosses from the
        // organization into a client workspace the caller need not be a
        // member of, the provisioning service's shape.
        'firm-client-team.ts',
        // Infleqt Audit 4b — the firm dashboard reads the caller's own
        // memberships of the firm's clients from the organization, then each
        // client's figures inside `withTenantDb`, the portfolio drill-downs' shape.
        'firm-dashboard.ts',
        // Infleqt Audit 4Ug — an audit firm's request fields are organization
        // rows (no tenantId), read and written by the firm's owners and admins.
        'firm-request-fields.ts',
        // Epic B — org audit ledger is org-scoped (not tenant-scoped).
        // The `OrgAuditLog` table has no `tenantId`; reads filter on
        // `organizationId` against the global prisma instance. Same
        // shape as the other org-level usecases above.
        'org-audit.ts',
        // Epic D — org invitation lifecycle. Same org-scoped shape:
        // OrgInvite/OrgMembership are user-scoped not tenant-scoped,
        // and redeemOrgInvite specifically operates pre-membership
        // (the redeemer is not yet a member, mirroring tenant-invites).
        'org-invites.ts',
        // #3323 — the grant endpoint's authenticator. The TENANT IS THIS
        // FUNCTION'S OUTPUT: it is handed `<connectionId>.<secret>` and its
        // whole job is to establish which tenant that credential belongs to,
        // so there is no tenant context to read within. Same shape as
        // `redeemOrgInvite` above, which is allowlisted because it operates
        // pre-membership. The read is by PRIMARY KEY, selects six columns,
        // cannot enumerate, and takes no caller-shaped filter; everything
        // afterwards runs through `buildSystemContext` on the tenant it
        // resolved.
        'entra-grant-auth.ts',
        // Inflect Business P03.1b — the public CRM intake endpoint. THE
        // WORKSPACE IS THIS MODULE'S OUTPUT, as for the grant authenticator
        // above: a prospect with no session sends a form's public id, and the
        // one global read is that form by its UNIQUE public id (five columns
        // and its workspace's slug, organization and deletion), never a
        // caller-shaped filter. Everything afterwards runs inside
        // `runInTenantContext` on the workspace it resolved.
        'intake-public.ts',
        // Inflect Business P06.3a — the public CRM quote customer link. THE
        // WORKSPACE IS THIS MODULE'S OUTPUT, as for the intake above: a
        // customer with no session sends a token, and the one global read is
        // the link by its UNIQUE token hash (a few columns and its workspace's
        // slug, organization and deletion). Everything afterwards runs inside
        // `runInTenantContext`, as the link's creator for the read and as a
        // system principal for counting the open.
        'quote-document-public.ts',
        // Inflect Business P08.3b — the public CRM booking link, the same
        // shape as the quote link above: the one global read is the link by
        // its UNIQUE token hash (a few columns, its booking's host and its
        // workspace's slug, organization and deletion). Everything afterwards
        // runs inside `runInTenantContext` as CRM's own system principal.
        'booking-public.ts',
        // Inflect Business P13.2a — CRM's restore hold. An OPERATOR'S act after
        // a database restore (`scripts/crm-restore-hold.ts`), never a request:
        // the workspace is its input (one read by UNIQUE slug), and the hold is
        // inserted by the owning client because `app_user` holds no INSERT on
        // ModuleDispatchHold. The same transaction settles the workspace's
        // waiting replies UNKNOWN; the audit row is written in the workspace's
        // own context. ERP's file of the same name (P27,
        // `scripts/erp-restore-hold.ts`) is the same act: it also moves what
        // was being paid or filed to UNKNOWN and writes the list of what the
        // restore lost.
        'restore-hold.ts',
        // Inflect Business P11.3b — CRM rule templates are ORGANIZATION rows
        // (CrmRuleTemplate / CrmRuleTemplateVersion carry no tenantId),
        // written in the organization console, the same global-prisma +
        // getOrgCtx shape as the org usecases below. Gated by
        // canViewPortfolio / canManageModules and the organization holding
        // CRM; the adoption read names only the caller's own workspaces.
        'rule-templates.ts',
        // Epic 41 — configurable dashboard widget CRUD. OrgDashboardWidget
        // is org-scoped, NOT tenant-scoped (not in TENANT_SCOPED_MODELS).
        // Same access shape as org-members.ts / org-invites.ts: global
        // prisma + getOrgCtx for isolation. Read gated by canViewPortfolio,
        // write gated by canConfigureDashboard (ORG_ADMIN only).
        'org-dashboard-widgets.ts',
        // ORG_THREAT_LEVEL widget — OrgThreatLevel is org-scoped (NOT in
        // TENANT_SCOPED_MODELS); same global-prisma + getOrgCtx shape as
        // the other org usecases. Read gated by canViewPortfolio, set by
        // canSetThreatLevel (ORG_ADMIN), audited via ORG_THREAT_LEVEL_SET.
        'org-threat-level.ts',
        // ORG_MATURITY widget — org-scoped maturity ratings; same
        // global-prisma + getOrgCtx shape as the other org usecases.
        'org-maturity.ts',
        // #4557 — the organization's two agent switches, columns on the
        // org-scoped Organization row; same global-prisma + getOrgCtx shape.
        // Read gated by canViewPortfolio, set by canManageAgentSwitches
        // (ORG_ADMIN), audited via ORG_AGENT_SWITCHES_CHANGED.
        'org-agent-switches.ts',
        // #4594 — the organization's two per-turn ceilings, columns on the
        // same org-scoped Organization row; same shape as the switches. Read
        // gated by canViewPortfolio, set by canManageAgentSwitches (ORG_ADMIN),
        // audited via ORG_AGENT_TURN_CAPS_CHANGED.
        'org-agent-turn-caps.ts',
        // Infleqt Audit 0b — the organization's product edition, a column on
        // the org-scoped Organization row. Set by the platform operator alone
        // (platform key, no org or tenant context), audited via
        // ORG_PRODUCT_EDITION_CHANGED.
        'org-product-edition.ts',
        // Inflect Business P02.1 (U26) — CRM and ERP granted to an
        // organization (the org-scoped OrganizationModuleGrant) and switched
        // off per workspace (TenantModuleOptOut, RLS; the per-workspace switch
        // names the workspace by slug inside THIS organization, as the other
        // org usecases fan into their tenants). The grant is the platform
        // operator's (platform key, no org or tenant context); the switch is
        // the org admin's through getOrgCtx (canManageModules). Audited via
        // the ORG_MODULE_* actions.
        'org-module-grants.ts',
        // Inflect Business P12.1a — an organization's commercial right to a
        // module offer (the org-scoped OrganizationModuleSubscription) and the
        // log of billing events that moved it (ModuleBillingEvent), both with
        // no tenantId and no RLS. Written by the platform operator alone
        // (platform key, no org or tenant context), audited via
        // ORG_MODULE_SUBSCRIPTION_CHANGED.
        'module-subscriptions.ts',
        // Paying for a module by card: which organization a Stripe customer is
        // (the org-scoped OrganizationBillingAccount, no tenantId and no RLS),
        // asked by the payment webhook after it checked Stripe's signature.
        'module-card-payments.ts',
        // Inflect Business P12.1c — an organization's named module seats (the
        // org-scoped OrganizationModuleSeat, no tenantId and no RLS). The
        // organization console's reads and writes run on the org admin's
        // context (canManageModules); an invitation's reservation and claim
        // run in the invitation's own transaction. Audited via
        // ORG_MODULE_SEAT_CHANGED and the invitation's rows.
        'module-seats.ts',
        // Owner decision 2026-11-27 — the LLM evaluation nightlies' switches,
        // rows of the PLATFORM-level EvalNightlySwitch table (no tenantId, no
        // RLS, like PlatformAgentKillSwitch). Read by the org settings card
        // (org admin tier) and by the CI endpoint behind its bearer token; set
        // by an ORG_OWNER of an operator organization (canSwitchEvalNightlies +
        // EVALS_SWITCH_ORG_SLUGS), audited via ORG_EVAL_NIGHTLY_SWITCHED.
        'eval-nightly-switches.ts',
        // ORG_INITIATIVES — org-scoped programme tracking; global prisma for
        // initiatives/links + withTenantDb for cross-tenant progress rollup.
        'org-security-initiative.ts',
        // Epic E.3 — request-scoped portfolio data helper. Memoises
        // tenants + snapshots reads via the AsyncLocalStorage
        // RequestContext + WeakMap. The repository methods it calls
        // are themselves org-scoped (not tenant-scoped), so the
        // helper proxies them at the global prisma layer.
        'portfolio-data.ts',
        // Epic O-3 — portfolio aggregation uses `runInGlobalContext` for
        // ComplianceSnapshot reads (org-wide aggregates, no business data)
        // and switches to per-tenant `withTenantDb(tid, ...)` for drill-
        // downs. The cross-tenant fan-out can't fit `runInTenantContext`'s
        // single-tenant RequestContext shape — the WITH_TENANT_DB_ALLOWLIST
        // entry below covers that side.
        'portfolio.ts',
        // Epic 47 — global search reads cross-tenant `Framework` rows
        // (frameworks are not tenant-scoped: they're shared catalogue
        // data). The tenant-scoped portion of the search runs through
        // `runInTenantContext` already; the framework lookup uses the
        // global prisma client because Framework has no `tenantId`
        // column to filter on. Authorization gate: the route's
        // `getTenantCtx` already enforces tenant membership; framework
        // metadata leaks no business data.
        'search.ts',
        // Epic G-3 — public token-gated vendor questionnaire response
        // surface. Token verification (SHA-256 hash compare) precedes
        // tenant resolution: the external respondent has no session
        // and no tenantId until after the token matches an assessment
        // row. `loadResponseByToken` and `submitResponse` therefore
        // use the global prisma client to look up the assessment by
        // hash, then continue under that row's tenantId. RLS bypass
        // is intentional and bounded — every subsequent write goes
        // through `runWithAuditContext` bound to the matched
        // assessment's tenantId. See
        // src/lib/security/external-assessment-access.ts for the
        // verifier and src/lib/errors/route-exemptions.ts for the
        // route-level anti-enumeration shape.
        'vendor-assessment-response.ts',
        // Audit S3 (2026-05-22) — daily cron that sweeps APPROVED
        // evidence past its `nextReviewDate` to NEEDS_REVIEW. Runs
        // either tenant-scoped (one tenant) OR sweep-all (all tenants
        // in one query). The sweep-all mode can't fit
        // `runInTenantContext`'s single-tenant shape; the global
        // prisma + tenantId-optional updateMany is the right call.
        // Pure write-only transition (no business data read), bounded
        // by the WHERE clause.
        'evidence-stale-review-sweep.ts',
        // Audit S6 (2026-05-22) — `notifyAssessmentReviewed` runs
        // post-commit, after `runInTenantContext` has returned, so
        // it needs a non-tenant-bound prisma client to look up the
        // recipient's email and tenant slug. Pre-this-allowlist the
        // file used `require('@/lib/prisma')` inline; the static
        // import is honest about the dependency and the audit
        // confirms it's correctly scoped (email lookup only).
        'vendor-assessment-review.ts',
        // Audit S6 (2026-05-22) — vendor re-assessment reminder cron.
        // Same shape as the evidence-stale-review-sweep above: sweeps
        // all tenants OR scopes to one; bounded WHERE clause; writes
        // a deduped Notification row per overdue vendor's owner. It no
        // longer writes the vendor row at all (#4462).
        'vendor-reassessment-reminder.ts',
        // Regwatch 2A — the framework-version delta engine. Two of its
        // functions run WITHOUT a tenant RequestContext: `recordFrameworkVersionDiff`
        // / `recordDiffFromVersionHistory` write the GLOBAL `FrameworkVersionDiff`
        // table (no `tenantId`, not in TENANT_SCOPED_MODELS), and
        // `propagateFrameworkDelta` is a cross-tenant fan-out invoked by the
        // library importer (post-import, no caller ctx). The tenant-scoped
        // read/review paths (list/get/review/materialize) all use
        // `runInTenantContext`. Same shape as portfolio.ts / org-security-initiative.ts.
        'framework-delta.ts',
        // Infleqt Audit 4b — the firm dashboard reads each client the caller
        // is a member of inside `withTenantDb(tid, ...)`, one workspace at a
        // time (same shape as portfolio.ts).
        'firm-dashboard.ts',
    ];

    const usecases = readFilesInDir(path.join(SRC_ROOT, 'app-layer/usecases'));

    for (const file of usecases) {
        if (USECASE_ALLOWLIST.includes(file.name)) continue;

        it(`${file.name} must NOT import global prisma`, () => {
            const hasPrismaImport =
                file.content.includes("from '@/lib/prisma'") ||
                file.content.includes('from "@/lib/prisma"');

            expect(hasPrismaImport).toBe(false);
        });
    }

    // ─── Usecases must use runInTenantContext, not raw withTenantDb ───
    // Exception: background-job modules that accept raw tenantId (no RequestContext)
    // legitimately use the lower-level withTenantDb wrapper. RLS is still enforced.
    const WITH_TENANT_DB_ALLOWLIST = [
        'evidence-maintenance.ts',
        // Epic O-3 — cross-tenant drill-down loops over the org's tenants,
        // running each per-tenant query inside `withTenantDb(tid, ...)`.
        // RLS is preserved per-call (the CISO's auto-provisioned AUDITOR
        // membership is what grants read access). Can't use
        // `runInTenantContext` because that expects a single tenant id
        // on the RequestContext — drill-down is many tenants.
        'portfolio.ts',
        // ORG_INITIATIVES progress rollup resolves linked work per tenant via
        // withTenantDb(tid) — the sanctioned cross-tenant read (RLS enforced).
        'org-security-initiative.ts',
        // Regwatch 2A — `propagateFrameworkDelta` fans a framework-version diff
        // out to every INSTALLED tenant, running each tenant's flag/upsert/notify
        // inside `withTenantDb(tid, ...)`. Cross-tenant fan-out can't fit
        // `runInTenantContext`'s single-tenant shape (same as portfolio.ts).
        'framework-delta.ts',
        // Infleqt Audit 4b — the firm dashboard reads each client the caller
        // is a member of inside `withTenantDb(tid, ...)`, one workspace at a
        // time (same shape as portfolio.ts).
        'firm-dashboard.ts',
    ];

    for (const file of usecases) {
        if (WITH_TENANT_DB_ALLOWLIST.includes(file.name)) continue;

        it(`${file.name} must use runInTenantContext (not raw withTenantDb)`, () => {
            const hasWithTenantDb = file.content.includes('withTenantDb(');
            expect(hasWithTenantDb).toBe(false);
        });
    }

    // ─── ALL route handlers (tenant-scoped + legacy) ───
    // Auth routes are explicitly excluded — they handle registration/login with global tables
    const ROUTE_DIR_ALLOWLIST = [
        'auth', 'health', 'staging', 'scim', 'integrations',
        // PR-8 — public trust-center download route consumes a single-use
        // token then loads the FileRecord + storage under the table-owner
        // role (no tenant session); the request path uses the isolated
        // gated module.
        'trust',
        // SP-4 — the MS Graph change-notification receiver verifies clientState
        // against policy.spSubscriptionId + enqueues a pull job. Caller is Graph
        // (no tenant context); the cross-tenant policy lookup is by id + the
        // verified clientState, not a tenant filter.
        'webhooks',
        // Epic O-1/O-2 — org routes operate at the org-management plane,
        // above tenant scope. They legitimately query the global prisma
        // for Organization + OrgMembership rows (user-scoped, not
        // tenant-scoped — see org_isolation policy). Cross-tenant
        // drill-down INSIDE these routes still uses withTenantDb per-
        // tenant — see `src/app-layer/usecases/portfolio.ts` security-
        // invariant block.
        'org',
        // System-level callbacks invoked by external services without
        // a tenant context. The AV webhook in particular is called by
        // ClamAV / Defender ATP after a scan — it looks up a
        // FileRecord by id (cross-tenant) and updates scan status.
        // The Epic C cast removal exposed this previously-hidden
        // direct-prisma usage; the access pattern is correct, the
        // allowlist entry codifies it.
        'storage',
    ];

    const apiDir = path.join(SRC_ROOT, 'app/api');
    const allRouteFiles = walkDir(apiDir).filter((f) => f.endsWith('route.ts'));

    for (const filePath of allRouteFiles) {
        const relPath = filePath.replace(SRC_ROOT + path.sep, '');

        // Skip allowlisted auth routes
        const pathParts = relPath.split(path.sep);
        const isAllowlisted = ROUTE_DIR_ALLOWLIST.some((dir) =>
            pathParts.includes(dir)
        );
        if (isAllowlisted) continue;

        const content = fs.readFileSync(filePath, 'utf8');
        const nonCommentLines = getNonCommentLines(content);

        it(`route ${relPath} must NOT call prisma directly`, () => {
            const violations = nonCommentLines.filter((line) =>
                /\bprisma\.\w+\b/.test(line) &&
                !line.includes('customPrisma') &&
                !line.includes('globalPrisma')
            );
            expect(violations).toEqual([]);
        });

        it(`route ${relPath} must NOT call logAudit directly`, () => {
            const violations = nonCommentLines.filter((line) =>
                /\blogAudit\s*\(/.test(line)
            );
            expect(violations).toEqual([]);
        });

        it(`route ${relPath} must NOT call requireRole directly`, () => {
            const violations = nonCommentLines.filter((line) =>
                /\brequireRole\s*\(/.test(line)
            );
            expect(violations).toEqual([]);
        });
    }
});
