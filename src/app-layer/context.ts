import { NextRequest } from 'next/server';
import { getSessionOrThrow } from '@/lib/auth';
import { resolveTenantContext, computePermissions } from '@/lib/tenant-context';
import { RequestContext, OrgContext, type ClientAuthority } from './types';
import { isClientLevel } from '@/lib/client/scope-rules';
import { randomUUID } from 'crypto';
import { mergeRequestContext } from '@/lib/observability/context';
import {
    extractBearerToken,
    isApiKeyToken,
    verifyApiKey,
} from '@/lib/auth/api-key-auth';
import { badRequest, forbidden, notFound, unauthorized } from '@/lib/errors/types';
import { assertEditionAdmitsRequest, readTenantEdition } from '@/lib/edition/tenant-edition';
import { assertModuleAdmitsRequest } from '@/lib/server/module-grants.server';
import { keepModuleAccess } from '@/lib/server/request-module-access';
import { NOT_IN_EDITION, coerceEdition, editionAdmitsOrgPath } from '@/lib/edition/edition';
import prisma from '@/lib/prisma';
import { getOrgPermissions, getPermissionsForRole, parsePermissionsJson } from '@/lib/permissions';
import { logger } from '@/lib/observability/logger';
import { isOutsideSsoScope, SSO_SCOPE_REFUSAL } from '@/lib/auth/sso-session';
import { assertSsoEnforcementAdmits } from '@/lib/auth/sso-enforcement';
import { ENTRA_GATE_REFUSAL, isRefusedByEntraGate } from '@/lib/auth/entra-gate-scope';
import { assertAgentKeyMayActAtRest } from '@/lib/agentic/agent-key-rest-gate';
import {
    WORKSPACE_MFA_REQUIRED,
    assertOrganizationMfaSatisfied,
    workspaceStillAsksThisSession,
} from '@/lib/auth/workspace-mfa';
import { clientHome, externalAuditHome, isMfaAllowedPath, projectGuestHome } from '@/lib/auth/guard';
import { permissionsOfProjectGuest, projectGuestAccessOf } from '@/lib/auth/project-guest';
import type { PmGuestAccess } from '@/lib/modules/pm/contract/guest-routes';
import { assertApiKeyMayReachPath } from '@/lib/auth/api-key-path-scope';
import { resolveExternalAuditAuthority } from '@/lib/external-audit/authority';

/**
 * Generates or extracts a request ID.
 * Future enhancement: Read from headers (x-request-id).
 */
function getRequestId(req?: NextRequest): string {
    if (req?.headers.has('x-request-id')) {
        return req.headers.get('x-request-id')!;
    }
    return randomUUID();
}

/**
 * Builds a RequestContext for tenant-level operations.
 * Requires tenantSlug from the route params.
 *
 * Custom role resolution: When the user's membership has a customRoleId,
 * appPermissions comes from the custom role's permissionsJson (parsed
 * with baseRole fallback). Otherwise, standard enum-based permissions.
 */
/**
 * Refuse a workspace that still wants this session's MFA code, and every
 * workspace while the session's primary one does
 * (`workspaceStillAsksThisSession`). An API request gets the edge's own 403; a
 * page is sent to the challenge that is owed. A payload with no membership
 * claim at all (only a test double builds one) is asked about its primary only.
 */
async function assertWorkspaceMfaSatisfied(
    session: Awaited<ReturnType<typeof getSessionOrThrow>>,
    tenantId: string,
    tenantSlug: string,
    req: NextRequest | undefined,
): Promise<void> {
    const primaryPending = session.mfaPending === true;
    if (!session.membershipTenantIds && !primaryPending) return;
    if (req && isMfaAllowedPath(new URL(req.url).pathname)) return;
    const asks = await workspaceStillAsksThisSession({
        userId: session.userId,
        tenantId,
        primaryPending,
        claimedTenantIds: session.membershipTenantIds ?? [],
        pendingTenantIds: session.mfaPendingTenantIds ?? [],
        sessionId: async () => {
            const { currentSessionIdOf, currentSessionIdFromCookies } = await import('@/lib/security/session-tracker');
            return req ? currentSessionIdOf(req) : currentSessionIdFromCookies();
        },
    });
    if (!asks) return;
    if (req) throw forbidden(WORKSPACE_MFA_REQUIRED);
    const { redirect } = await import('next/navigation');
    // The challenge verifies a code for the workspace in its URL, so a pending
    // primary is sent to the primary's own.
    redirect(`/t/${(primaryPending && session.mfaChallengeSlug) || tenantSlug}/auth/mfa`);
}

/** The refusal an External auditor gets from the product's own contexts (#6041). */
export const EXTERNAL_AUDITOR_SCOPE = 'EXTERNAL_AUDITOR_SCOPE' as const;

/**
 * An External auditor never gets the product's tenant context (#6041). Its
 * reach is its own grant, read through its own namespace's builder (Step 14);
 * here the role holds an all-false permission set, and refusing it outright
 * keeps a route that forgot to check a key from serving it anything.
 *
 * The one exception is the MFA challenge and enrolment APIs, by the request's
 * own path (`isMfaAllowedPath`), so a workspace that requires MFA can be signed
 * in to: the same exception the workspace-MFA check above makes. An API request
 * gets a 403; a page is sent to the namespace's home.
 */
async function assertNotExternalAuditor(
    membershipRole: string,
    tenantSlug: string,
    req: NextRequest | undefined,
): Promise<void> {
    if (membershipRole !== 'EXTERNAL_AUDITOR') return;
    if (req && isMfaAllowedPath(new URL(req.url).pathname)) return;
    if (req) throw forbidden(EXTERNAL_AUDITOR_SCOPE, { reason: EXTERNAL_AUDITOR_SCOPE });
    const { redirect } = await import('next/navigation');
    redirect(externalAuditHome(tenantSlug));
}

/**
 * `getLegacyCtx`'s half: no exception at all. A helper taking the role as a
 * plain value, as `assertNotExternalAuditor` does, because this is a SCOPE
 * refusal, not an authorization of any route's action — written inline on the
 * context it would read as one to `route-authorization-graph`, and pass every
 * route that builds a context.
 */
function refuseExternalAuditorOutright(membershipRole: string): void {
    if (membershipRole === 'EXTERNAL_AUDITOR') {
        throw forbidden(EXTERNAL_AUDITOR_SCOPE, { reason: EXTERNAL_AUDITOR_SCOPE });
    }
}

/** The refusal a Client gets from the product's own contexts (Infleqt Audit 2a). */
export const CLIENT_SCOPE = 'CLIENT_SCOPE' as const;

/**
 * A Client never gets the product's tenant context (Infleqt Audit 2a, #6231),
 * for the External auditor's reason: its reach is its own scope, read through
 * its own namespace (Phase 3), and refusing it here keeps a route that forgot
 * to check a key from serving it anything. The MFA APIs are the one exception,
 * by the request's own path. An API request gets a 403; a page is sent to the
 * namespace's home. A helper taking the role as a value, for the reason
 * `refuseExternalAuditorOutright` gives.
 */
async function assertNotClient(
    membershipRole: string,
    tenantSlug: string,
    req: NextRequest | undefined,
): Promise<void> {
    if (membershipRole !== 'CLIENT') return;
    if (req && isMfaAllowedPath(new URL(req.url).pathname)) return;
    if (req) throw forbidden(CLIENT_SCOPE, { reason: CLIENT_SCOPE });
    const { redirect } = await import('next/navigation');
    redirect(clientHome(tenantSlug));
}

/** `getLegacyCtx`'s half: no exception at all. */
function refuseClientOutright(membershipRole: string): void {
    if (membershipRole === 'CLIENT') {
        throw forbidden(CLIENT_SCOPE, { reason: CLIENT_SCOPE });
    }
}

/** The refusal a project's guest gets for whatever is not on the list of what a guest may open (module map, 8.4f). */
export const PROJECT_GUEST_SCOPE = 'PROJECT_GUEST_SCOPE' as const;

/**
 * A project's guest gets the product's context for a LISTED request alone (module
 * map, 8.4f; `src/lib/modules/pm/contract/guest-routes.ts`), and then with what that
 * entry holds; null for everybody else, and for the MFA APIs, where a guest holds
 * nothing. Any other API request gets a 403, and any other page is sent to their
 * home. A helper taking the role as a value, for the reason
 * `refuseExternalAuditorOutright` gives.
 */
async function projectGuestAdmission(membershipRole: string, tenantSlug: string, req: NextRequest | undefined): Promise<PmGuestAccess | null> {
    if (membershipRole !== 'PROJECT_GUEST') return null;
    if (req && isMfaAllowedPath(new URL(req.url).pathname)) return null;
    const access = await projectGuestAccessOf(req);
    if (access) return access;
    if (req) throw forbidden(PROJECT_GUEST_SCOPE, { reason: PROJECT_GUEST_SCOPE });
    const { redirect } = await import('next/navigation');
    return redirect(projectGuestHome(tenantSlug));
}

/** `getLegacyCtx`'s half: no exception at all. */
function refuseProjectGuestOutright(membershipRole: string): void {
    if (membershipRole === 'PROJECT_GUEST') {
        throw forbidden(PROJECT_GUEST_SCOPE, { reason: PROJECT_GUEST_SCOPE });
    }
}

export async function getTenantCtx(
    params: { tenantSlug: string },
    req?: NextRequest
): Promise<RequestContext> {
    // Try API key auth first if Authorization header is present
    if (req) {
        const apiKeyCtx = await tryApiKeyAuth(req);
        if (apiKeyCtx) {
            // The key carries its own tenant; the URL names one too. They
            // must agree.
            //
            // `docs/api-consumer-guide.md` has always said "the {tenantSlug}
            // in the URL must match the tenant your credential belongs to —
            // a mismatch is a 403", and until #2224 that claim was vacuous:
            // a key-only request never passed the edge, so the only requests
            // that got here carried a session cookie AND a key, and the edge
            // tenant-access gate refused the mismatch on the cookie's
            // memberships before the handler ran.
            //
            // #2224 makes key-bearing requests skip that edge gate — they
            // have no cookie for it to read. This is where the check moves
            // to. Without it, `cookie(tenant A) + key(tenant B)` on
            // `/api/t/A/...` would silently serve B's rows under an A-shaped
            // URL, which is the credential-confusion shape of #2196 with
            // every audit log and metric labelled with the wrong tenant.
            if (apiKeyCtx.tenantSlug !== params.tenantSlug) {
                throw forbidden('API key is not valid for this tenant');
            }
            return apiKeyCtx;
        }
    }

    const session = await getSessionOrThrow();
    const requestId = getRequestId(req);

    // This checks membership and resolves the tenant UUID & role
    const ctx = await resolveTenantContext(params, session.userId);
    // A session opened by another tenant's single sign-on is not a sign-in
    // here, whatever memberships the account holds.
    if (isOutsideSsoScope(session.ssoTenantId, ctx.tenant.id)) {
        throw forbidden(SSO_SCOPE_REFUSAL);
    }
    // A workspace whose Entra group gate refused this sign-in stays refused
    // for the session (#4869).
    if (isRefusedByEntraGate(session.entraGateDeniedTenantIds, ctx.tenant.id)) {
        throw forbidden(ENTRA_GATE_REFUSAL);
    }
    // "Enforce SSO": a workspace that requires its own SSO refuses any other
    // way in but a break-glass password sign-in.
    await assertSsoEnforcementAdmits(session, ctx.tenant.id, ctx.membership.role, ctx.gate);
    // A workspace that still wants this session's MFA code, or any workspace
    // while the primary does. The edge holds the ones in the session's capped
    // membership claim; one past the cap is asked here. The MFA challenge and
    // enrolment APIs stay reachable.
    await assertWorkspaceMfaSatisfied(session, ctx.tenant.id, ctx.tenant.slug, req);
    // An External auditor reaches only its own namespace (#6041).
    await assertNotExternalAuditor(ctx.membership.role, ctx.tenant.slug, req);
    // A Client reaches only its own namespace (Infleqt Audit 2a).
    await assertNotClient(ctx.membership.role, ctx.tenant.slug, req);
    // A project's guest reaches only what the module lists for guests (8.4f).
    const guest = await projectGuestAdmission(ctx.membership.role, ctx.tenant.slug, req);
    // A CRM or ERP path the workspace does not hold (Inflect Business P01.1,
    // P02.1: flag, organization grant, no opt-out), asked BEFORE the edition:
    // the Compliance edition admits every path. A module bought by the seat
    // is refused to a person who holds none (P12.1c).
    await assertModuleAdmitsRequest(ctx.tenant, req, { userId: session.userId }, ctx.moduleAccess);
    // The workspace's product edition (Infleqt Audit 0b): an API request for a
    // path outside it is refused here, the authority behind the edge's claim.
    await assertEditionAdmitsRequest({ organizationId: ctx.tenant.organizationId, known: ctx.gate }, req);

    // Enrich the observability context with tenant and user info
    // so that logs/traces emitted downstream automatically include them.
    mergeRequestContext({ tenantId: ctx.tenant.id, userId: session.userId });

    const built: RequestContext = {
        requestId,
        userId: session.userId,
        tenantId: ctx.tenant.id,
        tenantSlug: ctx.tenant.slug,
        role: ctx.role,
        membershipRole: ctx.membership.role,
        permissions: ctx.permissions,
        appPermissions: guest ? permissionsOfProjectGuest(ctx, guest) : ctx.appPermissions,
        // The modules this request holds (P02.2a), bound as `app.held_modules`
        // for the task engine's row policy, read once by `resolveTenantContext`
        // (which also switched off every key of a module not held, P02.2b).
        heldModules: ctx.heldModules ?? [],
        ...(ctx.readOnlyModules?.length ? { readOnlyModules: ctx.readOnlyModules } : {}),
        moduleRoles: ctx.moduleRoles,
        ...(guest ? { projectGuest: { needs: guest.needs } } : {}),
    };
    return keepModuleAccess(built, ctx.moduleAccess);
}

/** The refusal `getExternalAuditCtx` gives any caller that is not an External auditor (#6042). */
export const NOT_EXTERNAL_AUDITOR = 'NOT_EXTERNAL_AUDITOR' as const;

/**
 * `getExternalAuditCtx`'s refusal of every other role and of an API key: a
 * helper taking the facts as values, as the scope refusals above do, so the
 * route-authorization analyser does not read it as an action's authorization.
 */
function refuseUnlessExternalAuditor(membershipRole: string): void {
    if (membershipRole !== 'EXTERNAL_AUDITOR') {
        throw forbidden(NOT_EXTERNAL_AUDITOR, { reason: NOT_EXTERNAL_AUDITOR });
    }
}

/** An API key never reaches the External auditor's namespace: the role is a person. */
function refuseApiKeyForExternalAudit(req: NextRequest | undefined): void {
    const header = req?.headers.get('authorization') ?? '';
    if (/^Bearer\s+iflk_/i.test(header)) {
        throw forbidden(NOT_EXTERNAL_AUDITOR, { reason: NOT_EXTERNAL_AUDITOR });
    }
}

/**
 * The context of the External auditor's own namespace (#6042, auditor step
 * 13; read by Step 14's routes and pages): the tenant gates `getTenantCtx`
 * applies — session, membership, SSO scope, the Entra gate, SSO enforcement,
 * workspace MFA — then the membership MUST be an `EXTERNAL_AUDITOR`'s, and its
 * grant is loaded FRESH onto `ctx.externalAudit` (no cache: a revocation or an
 * expiry takes effect on the next request).
 *
 * Refuses an API key (an External auditor is a person) and every other role,
 * `NOT_EXTERNAL_AUDITOR`. `getTenantCtx` still refuses this role, so the two
 * builders never admit the same caller.
 */
export async function getExternalAuditCtx(
    params: { tenantSlug: string },
    req?: NextRequest,
): Promise<RequestContext> {
    refuseApiKeyForExternalAudit(req);
    const session = await getSessionOrThrow();
    const requestId = getRequestId(req);
    const ctx = await resolveTenantContext(params, session.userId);
    if (isOutsideSsoScope(session.ssoTenantId, ctx.tenant.id)) {
        throw forbidden(SSO_SCOPE_REFUSAL);
    }
    if (isRefusedByEntraGate(session.entraGateDeniedTenantIds, ctx.tenant.id)) {
        throw forbidden(ENTRA_GATE_REFUSAL);
    }
    await assertSsoEnforcementAdmits(session, ctx.tenant.id, ctx.membership.role, ctx.gate);
    await assertWorkspaceMfaSatisfied(session, ctx.tenant.id, ctx.tenant.slug, req);
    refuseUnlessExternalAuditor(ctx.membership.role);

    const externalAudit = await resolveExternalAuditAuthority(prisma, {
        tenantId: ctx.tenant.id,
        membershipId: ctx.membership.id,
        now: new Date(),
    });
    mergeRequestContext({ tenantId: ctx.tenant.id, userId: session.userId });

    return {
        requestId,
        userId: session.userId,
        tenantId: ctx.tenant.id,
        tenantSlug: ctx.tenant.slug,
        role: ctx.role,
        membershipRole: ctx.membership.role,
        permissions: ctx.permissions,
        appPermissions: ctx.appPermissions,
        externalAudit,
    };
}

/** `getClientCtx`'s refusal of every other role and of an API key (Infleqt Audit 2a). */
export const NOT_CLIENT = 'NOT_CLIENT' as const;

function refuseUnlessClient(membershipRole: string): void {
    if (membershipRole !== 'CLIENT') {
        throw forbidden(NOT_CLIENT, { reason: NOT_CLIENT });
    }
}

/**
 * A Client's level, read FRESH from its own ACTIVE membership (Infleqt Audit
 * 2b). A CHECK makes a CLIENT membership without one unrepresentable, but a
 * value this build does not know is refused rather than read as either level.
 */
export const CLIENT_LEVEL_UNREADABLE = 'CLIENT_LEVEL_UNREADABLE' as const;

async function readClientAuthority(tenantId: string, userId: string): Promise<ClientAuthority> {
    const row = await prisma.tenantMembership.findFirst({
        // The role was refused above unless it is CLIENT; the CHECK pairs a
        // level with that role, so the level alone is read here.
        where: { tenantId, userId, status: 'ACTIVE' },
        select: { clientLevel: true },
    });
    if (!row || !isClientLevel(row.clientLevel)) {
        throw forbidden(CLIENT_LEVEL_UNREADABLE, { reason: CLIENT_LEVEL_UNREADABLE });
    }
    return { level: row.clientLevel };
}

/** An API key never reaches the Client's namespace: a Client is a person. */
function refuseApiKeyForClient(req: NextRequest | undefined): void {
    const header = req?.headers.get('authorization') ?? '';
    if (/^Bearer\s+iflk_/i.test(header)) {
        throw forbidden(NOT_CLIENT, { reason: NOT_CLIENT });
    }
}

/** A Client exists only in an audit firm's client workspace. */
function refuseOutsideAuditEdition(edition: string): void {
    if (edition !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/**
 * The context of the Client's own namespace (Infleqt Audit 2a, #6231; read by
 * Phase 3's routes and pages): the tenant gates `getTenantCtx` applies, then
 * the membership MUST be a `CLIENT`'s and the workspace an audit firm's.
 * Refuses an API key and every other role (`NOT_CLIENT`), and a workspace
 * outside the audit edition (`NOT_IN_EDITION`). `getTenantCtx` refuses this
 * role, so the two builders never admit the same caller. What a Client may
 * read is its scope (Phase 2b), not anything on this context.
 */
export async function getClientCtx(params: { tenantSlug: string }, req?: NextRequest): Promise<RequestContext> {
    refuseApiKeyForClient(req);
    const session = await getSessionOrThrow();
    const requestId = getRequestId(req);
    const ctx = await resolveTenantContext(params, session.userId);
    if (isOutsideSsoScope(session.ssoTenantId, ctx.tenant.id)) {
        throw forbidden(SSO_SCOPE_REFUSAL);
    }
    if (isRefusedByEntraGate(session.entraGateDeniedTenantIds, ctx.tenant.id)) {
        throw forbidden(ENTRA_GATE_REFUSAL);
    }
    await assertSsoEnforcementAdmits(session, ctx.tenant.id, ctx.membership.role, ctx.gate);
    await assertWorkspaceMfaSatisfied(session, ctx.tenant.id, ctx.tenant.slug, req);
    refuseUnlessClient(ctx.membership.role);
    refuseOutsideAuditEdition(await readTenantEdition({ organizationId: ctx.tenant.organizationId }));
    const client = await readClientAuthority(ctx.tenant.id, session.userId);
    mergeRequestContext({ tenantId: ctx.tenant.id, userId: session.userId });

    return {
        requestId,
        userId: session.userId,
        tenantId: ctx.tenant.id,
        tenantSlug: ctx.tenant.slug,
        role: ctx.role,
        membershipRole: ctx.membership.role,
        permissions: ctx.permissions,
        appPermissions: ctx.appPermissions,
        client,
    };
}

/**
 * Builds a RequestContext for legacy API routes that don't have tenantSlug in params.
 * Resolves tenant from the session JWT's tenantId field.
 *
 * This also performs a membership check that legacy routes previously skipped.
 */
export async function getLegacyCtx(req?: NextRequest): Promise<RequestContext> {
    // Try API key auth first if Authorization header is present
    if (req) {
        const apiKeyCtx = await tryApiKeyAuth(req);
        if (apiKeyCtx) {
            return apiKeyCtx;
        }
    }

    const session = await getSessionOrThrow();
    const requestId = getRequestId(req);

    // Resolve tenant context from session's tenantId (verifies membership)
    const ctx = await resolveTenantContext({ tenantId: session.tenantId }, session.userId);
    if (isOutsideSsoScope(session.ssoTenantId, ctx.tenant.id)) {
        throw forbidden(SSO_SCOPE_REFUSAL);
    }
    if (isRefusedByEntraGate(session.entraGateDeniedTenantIds, ctx.tenant.id)) {
        throw forbidden(ENTRA_GATE_REFUSAL);
    }
    await assertSsoEnforcementAdmits(session, ctx.tenant.id, ctx.membership.role, ctx.gate);
    await assertWorkspaceMfaSatisfied(session, ctx.tenant.id, ctx.tenant.slug, req);
    // Flat legacy routes are never an External auditor's (#6041), MFA included:
    // those APIs are tenant-scoped.
    refuseExternalAuditorOutright(ctx.membership.role);
    refuseClientOutright(ctx.membership.role);
    refuseProjectGuestOutright(ctx.membership.role);
    await assertModuleAdmitsRequest(ctx.tenant, req, { userId: session.userId }, ctx.moduleAccess);
    await assertEditionAdmitsRequest({ organizationId: ctx.tenant.organizationId, known: ctx.gate }, req);

    // Enrich the observability context with tenant and user info
    mergeRequestContext({ tenantId: ctx.tenant.id, userId: session.userId });

    const built: RequestContext = {
        requestId,
        userId: session.userId,
        tenantId: ctx.tenant.id,
        tenantSlug: ctx.tenant.slug,
        role: ctx.role,
        membershipRole: ctx.membership.role,
        permissions: ctx.permissions,
        appPermissions: ctx.appPermissions,
        // The modules this request holds (P02.2a), bound as `app.held_modules`
        // for the task engine's row policy, read once by `resolveTenantContext`
        // (which also switched off every key of a module not held, P02.2b).
        heldModules: ctx.heldModules ?? [],
        ...(ctx.readOnlyModules?.length ? { readOnlyModules: ctx.readOnlyModules } : {}),
        moduleRoles: ctx.moduleRoles,
    };
    return keepModuleAccess(built, ctx.moduleAccess);
}

// ─── Hub-and-spoke organization context (Epic O-2) ──────────────────

/**
 * Builds an `OrgContext` for organization-scoped routes
 * (`/api/org/[orgSlug]/*`).
 *
 * ## Anti-enumeration policy
 *
 * Both "this org slug doesn't exist" AND "you're authenticated but
 * not a member of this org" collapse to the SAME externally-visible
 * response: `notFound` with a generic message that does NOT echo
 * the slug. A non-member can therefore never enumerate which org
 * slugs exist by probing the API and watching for 403 vs 404.
 *
 * Mirrors `getOrgServerContext` (the page-side resolver) — same
 * collapse, same generic message — so the page tree and the API
 * tree expose identical signal to an attacker.
 *
 * Internal observability is preserved via a structured `org-ctx`
 * log line (level=warn) that distinguishes the two states with a
 * `reason` field (`org_not_found` vs `not_a_member`). Operators
 * reading the application logs see the real cause; external callers
 * only see 404.
 *
 * ## Resolution order
 *   1. Authenticate the user via the existing session helper. NOT API
 *      key — org-scoped routes are user-driven (CISO portfolio + admin
 *      operations); machine-to-machine API keys are tenant-scoped and
 *      have no place at the org layer.
 *   2. Look up the Organization row by slug.
 *   3. Look up the OrgMembership for (org, user).
 *   4. Pre-derive `permissions` via `getOrgPermissions(role)` so
 *      callers can read flags directly without an extra helper call.
 *
 * Steps 2 and 3 both throw the same `notFound` on failure. Internal
 * `logger.warn('org-ctx.access_denied', { reason })` distinguishes
 * the cause for operator diagnostics.
 *
 * Side effect: enriches the observability AsyncLocalStorage so logs
 * and traces emitted downstream automatically include `userId`.
 *
 * Failure shape (externally visible):
 *   - `unauthorized` (401) — no session
 *   - `badRequest`   (400) — missing/empty slug (caller-side bug, not
 *                            an enumeration vector — the slug is in
 *                            the URL path, so an empty value here
 *                            means the route never matched)
 *   - `notFound`     (404) — org slug doesn't exist OR user has no
 *                            membership; collapsed for anti-enumeration
 *   - `forbidden`    (403) — a workspace still wants this session's MFA
 *                            code; asked before the slug is looked up
 */
export async function getOrgCtx(
    params: { orgSlug: string },
    req?: NextRequest,
): Promise<OrgContext> {
    const session = await getSessionOrThrow();
    const requestId = getRequestId(req);

    const orgSlug = (params.orgSlug ?? '').trim();
    if (!orgSlug) {
        throw badRequest('Missing organization slug');
    }

    // Generic external message — same string for both "no such org"
    // and "not a member". The internal log line below carries the
    // real reason for ops diagnostics.
    const externalNotFound = () =>
        notFound('Organization not found or access not permitted');

    // A single-sign-on session vouches for one tenant, never for an
    // organization above it — see `src/lib/auth/sso-session.ts`.
    if (session.ssoTenantId != null) {
        logger.warn('org-ctx.access_denied', {
            component: 'org-ctx',
            reason: 'sso_scoped_session',
            orgSlug,
            userId: session.userId,
            requestId,
        });
        throw externalNotFound();
    }
    // An organization reads across its workspaces, so it waits for every code
    // the session still owes, as the edge has it wait (`pendingMfaWorkspaceSlug`),
    // the workspaces past a cut-short claim included. Asked before the
    // organization is looked up, so the answer says nothing about whether it
    // exists. The organization layout sends a page to the challenge.
    await assertOrganizationMfaSatisfied(session.userId, session, req);

    const org = await prisma.organization.findUnique({
        where: { slug: orgSlug },
        select: { id: true, slug: true, productEdition: true },
    });
    if (!org) {
        logger.warn('org-ctx.access_denied', {
            component: 'org-ctx',
            reason: 'org_not_found',
            orgSlug,
            userId: session.userId,
            requestId,
        });
        throw externalNotFound();
    }

    const membership = await prisma.orgMembership.findUnique({
        where: {
            organizationId_userId: {
                organizationId: org.id,
                userId: session.userId,
            },
        },
        select: { role: true },
    });
    if (!membership) {
        logger.warn('org-ctx.access_denied', {
            component: 'org-ctx',
            reason: 'not_a_member',
            orgSlug,
            organizationId: org.id,
            userId: session.userId,
            requestId,
        });
        throw externalNotFound();
    }

    // An audit firm's console keeps its clients, people, settings and audit
    // log (Infleqt Audit 1a): the edge refuses the rest from the claim, and
    // this refuses it from the database, after membership so a non-member
    // still gets the anti-enumeration 404.
    const edition = coerceEdition(org.productEdition ?? null);
    if (req && !editionAdmitsOrgPath(edition, new URL(req.url).pathname)) {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }

    mergeRequestContext({ userId: session.userId });

    return {
        requestId,
        userId: session.userId,
        organizationId: org.id,
        orgSlug: org.slug,
        orgRole: membership.role,
        permissions: getOrgPermissions(membership.role, edition),
        edition,
    };
}

// ─── API Key Auth Helper ───

/**
 * Attempt to authenticate via API key from the Authorization header.
 * Returns a RequestContext if the bearer token is an API key and verification succeeds.
 * Returns null if the token is not an API key (allowing session auth fallback).
 * Throws unauthorized() if the token IS an API key but is invalid.
 */
async function tryApiKeyAuth(req: NextRequest): Promise<RequestContext | null> {
    const authHeader = req.headers.get('authorization');
    const token = extractBearerToken(authHeader);

    // No token or not an API key format → fall through to session auth
    if (!token || !isApiKeyToken(token)) return null;

    // It IS an API key — must validate
    const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
        || req.headers.get('x-real-ip')
        || null;

    const result = await verifyApiKey(token, clientIp);

    if (!result.valid) {
        throw unauthorized(`API key authentication failed: ${result.reason}`);
    }

    // Override requestId from the header if available
    const requestId = getRequestId(req);
    result.ctx.requestId = requestId;

    // A key bound to an agent stops when its agent is stopped: a kill in force,
    // or any status but ACTIVE, refuses it here as at `/api/mcp` (#4481).
    await assertAgentKeyMayActAtRest(result.ctx, { method: req.method, path: req.nextUrl.pathname });
    // A key other than `*` reaches only the paths its scopes name
    // (`src/lib/auth/api-key-path-scope.ts`); an unmapped path is refused.
    await assertApiKeyMayReachPath(result.ctx, { method: req.method, path: req.nextUrl.pathname });
    // A CRM or ERP path the key's workspace does not hold (P01.1), before the
    // edition, as for a session.
    await assertModuleAdmitsRequest(result.apiKey.tenant, req, { userId: result.apiKey.createdById }, result.moduleAccess);
    // The workspace's product edition (Infleqt Audit 0b): a key is refused a
    // path outside it as a session is, read from the organization the key's
    // own workspace row names.
    await assertEditionAdmitsRequest({ organizationId: result.apiKey.tenant.organizationId }, req);

    // Enrich observability context
    mergeRequestContext({
        tenantId: result.ctx.tenantId,
        userId: result.ctx.userId,
    });

    return keepModuleAccess(result.ctx, result.moduleAccess);
}


// ─── System / background-job contexts ────────────────────────────────


/**
 * Job / sweep / webhook context builders live in `./context-system`.
 *
 * They were moved OUT of this file because this one imports
 * `getSessionOrThrow` from `@/lib/auth`, which reaches `@/auth` and builds the
 * NextAuth provider array at module scope — a chain that cannot be evaluated in
 * the BullMQ worker's plain-Node runtime. Every usecase imports this module for
 * `getTenantCtx`, so a job touching a context builder used to drag the whole
 * NextAuth tree in and die.
 *
 * Re-exported here so existing imports keep working. NEW job-side code should
 * import from `./context-system` directly — importing them via this module
 * re-creates the edge that broke the worker.
 */
export {
    SYSTEM_PRINCIPAL,
    buildSystemContext,
    buildDelegatedJobContext,
    resolveMemberContext,
} from './context-system';
