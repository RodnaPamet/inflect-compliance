/**
 * Server-side tenant context resolver.
 *
 * This module provides RSC-safe (React Server Component) tenant resolution
 * that can be used in layouts, pages, and server-side data loaders WITHOUT
 * depending on client-only hooks like useTenantApiUrl().
 *
 * Key design decisions:
 *   - Returns PLAIN serializable objects (no Prisma model types)
 *   - No 'use client' dependency — safe for server components
 *   - Reuses the authoritative resolveTenantContext() for membership/permission checks
 *   - Separate lightweight resolveTenantBySlug() for cases where auth isn't established
 *
 * @module server/tenant-context.server
 */
import prisma from '@/lib/prisma';
import type { ProductEdition } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { isAssistantOpenToModules } from '@/app-layer/ai/assistant/asker';
import { assistantAccess, type AssistantAccess } from '@/lib/modules/assistant-access';
import type { GrantedModuleId, HeldModuleFlags } from '@/lib/modules/gate';
import { offeredPagesOf } from '@/lib/server/module-policy-surface.server';
import { readHeldModuleFlags, readTenantModulePolicy } from '@/lib/server/module-grants.server';
import { resolveTenantContext } from '@/lib/tenant-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { isOutsideSsoScope, SSO_SCOPE_REFUSAL } from '@/lib/auth/sso-session';
import { assertSsoEnforcementAdmits, type SignInMethod } from '@/lib/auth/sso-enforcement';
import { ENTRA_GATE_REFUSAL, isRefusedByEntraGate } from '@/lib/auth/entra-gate-scope';
import type { SessionMfaClaims } from '@/lib/auth/session-mfa';
import { WORKSPACE_MFA_REQUIRED, workspaceStillAsksThisSession } from '@/lib/auth/workspace-mfa';
import { projectGuestPageAccess, permissionsOfProjectGuest } from '@/lib/auth/project-guest';
import { isOwnMfaPage } from '@/lib/server/external-auditor-frame.server';
import type { Role } from '@prisma/client';
import type { Permissions } from '@/lib/tenant-context';
import type { PermissionSet } from '@/lib/permissions';

// ─── Public types (serializable — safe for RSC boundaries) ───

/**
 * Lightweight tenant record — no Prisma model, just plain data.
 */
export interface TenantRecord {
    /** The tenant's internal CUID */
    id: string;
    /** URL-safe slug used in routing (e.g. "acme-corp") */
    slug: string;
    /** Display name */
    name: string;
    /** RQ3-OB-A — display currency for monetary surfaces (default €). */
    currencySymbol: string;
}

/**
 * Full server-side tenant context, including the requesting user's
 * role and computed permissions within the tenant.
 *
 * This is a plain serializable object — safe to pass as props across
 * RSC → client component boundaries.
 */
export interface TenantServerContext {
    /** Tenant identifiers */
    tenant: TenantRecord;
    /** The user's role within this tenant */
    role: Role;
    /**
     * The role on the user's own membership row, before any custom role — what
     * the edge's admin gate reads. See `RequestContext.membershipRole`.
     */
    membershipRole: Role;
    /** Coarse-grained permission flags */
    permissions: Permissions;
    /** Fine-grained UI permission set */
    appPermissions: PermissionSet;
    /**
     * Optional modules this tenant has.
     *
     * NOT a permission, and kept out of `appPermissions` for that reason: a
     * permission says whether this USER may act, a module says whether the
     * product offers the surface to this TENANT at all. Conflating them makes
     * an absent module look like a denied user.
     */
    modules: TenantModules;
    /** The held modules the workspace may only read (P12.1b), so that their pages say so. */
    readOnlyModules: GrantedModuleId[];
    /** The workspace's product edition, read from its organization (Infleqt Audit 0b). */
    edition: ProductEdition;
    /**
     * The pages the screens offer in an EXPLICIT module workspace (Inflect
     * Business P02.1b); `undefined`, which offers every page, in any other.
     */
    offeredPages: string[] | undefined;
    /**
     * What the assistant is for this person (Islestone module 6.4d), or `null`
     * where they do not have it: the answer the assistant's routes give, so
     * the shell offers it to nobody they refuse. Whether AI is switched on is
     * asked apart, by the layout that draws it.
     */
    assistant: AssistantAccess | null;
}

/**
 * The granted modules (Inflect Business P01.2, P02.1), one flag per root of the
 * registry, as `readHeldModuleFlags` answers them (release flag, organization
 * grant, no workspace opt-out): the shell's switcher and rail read these.
 * Navigation only; the module gate refuses the paths on the server either way.
 *
 * @see TenantServerContext.modules
 */
export type TenantModules = {
    /** The process canvas surface. Defaults OFF — see `process-canvas-module`. */
    processCanvas: boolean;
} & HeldModuleFlags;

// ─── Resolvers ───

/**
 * Resolves a tenant record by its URL slug.
 *
 * Use this when you need the tenant identity but do NOT have (or need)
 * the requesting user's session — e.g., building meta tags or breadcrumbs.
 *
 * Throws AppError (NOT_FOUND) if the slug does not match any tenant.
 *
 * @param slug - The tenant URL slug (e.g. "acme-corp")
 * @returns Plain TenantRecord (id, slug, name)
 */
export async function resolveTenantBySlug(slug: string): Promise<TenantRecord> {
    const tenant = await prisma.tenant.findUnique({
        where: { slug },
        select: { id: true, slug: true, name: true, currencySymbol: true },
    });
    if (!tenant) {
        throw notFound('Tenant not found');
    }
    return tenant;
}

/**
 * The layout's half of the workspace-MFA hold `getTenantCtx` applies, by the
 * same rule. It throws the edge's own refusal; the layout sends the person to
 * the challenge.
 */
async function assertMfaSatisfied(
    params: { tenantSlug: string; userId: string; mfa: SessionMfaClaims; pathname: string | null | undefined },
    tenantId: string,
): Promise<void> {
    if (isOwnMfaPage(params.pathname, params.tenantSlug)) return;
    const primaryPending = params.mfa.mfaPending === true;
    // A session with no membership claim is only ever a test double's.
    if (!params.mfa.memberships && !primaryPending) return;
    const asks = await workspaceStillAsksThisSession({
        userId: params.userId,
        tenantId,
        primaryPending,
        claimedTenantIds: (params.mfa.memberships ?? []).map((m) => m.tenantId),
        pendingTenantIds: params.mfa.mfaPendingTenantIds ?? [],
        sessionId: async () => {
            const { currentSessionIdFromCookies } = await import('@/lib/security/session-tracker');
            return currentSessionIdFromCookies();
        },
    });
    if (asks) throw forbidden(WORKSPACE_MFA_REQUIRED);
}

/**
 * Resolves full server-side tenant context for an authenticated user.
 *
 * This is the primary resolver for RSC pages and layouts. It:
 * 1. Looks up the tenant by slug
 * 2. Verifies the user's membership (active, not deactivated/removed)
 * 3. Computes role-based permissions
 *
 * Returns a plain serializable object — no Prisma model types.
 *
 * Throws:
 * - AppError NOT_FOUND if the tenant doesn't exist
 * - AppError FORBIDDEN if the user has no active membership, the session was
 *   opened by another tenant's single sign-on, or it still owes an MFA code
 *   (`isWorkspaceMfaRefusal` tells that one apart)
 *
 * @example
 * ```ts
 * // In a server component or layout:
 * const session = await auth();
 * const ctx = await getTenantServerContext({
 *   tenantSlug: params.tenantSlug,
 *   userId: session.user.id,
 *   ssoTenantId: session.user.ssoTenantId,
 *   signInMethod: session.user.signInMethod,
 *   entraGateDeniedTenantIds: session.user.entraGateDeniedTenantIds,
 *   mfa: session.user,
 *   pathname: (await headers()).get(PATHNAME_HEADER),
 * });
 * // ctx.tenant.id, ctx.role, ctx.permissions, ctx.appPermissions
 * ```
 */
export async function getTenantServerContext(params: {
    tenantSlug: string;
    userId: string;
    /**
     * The session's single-sign-on scope (`session.user.ssoTenantId`).
     * Required so no caller can forget it: `null` for a session that did not
     * come from SSO.
     */
    ssoTenantId: string | null | undefined;
    /** How the session was opened (`session.user.signInMethod`); "Enforce SSO" reads it. */
    signInMethod: SignInMethod | null | undefined;
    /**
     * Workspaces the Entra group gate refused at sign-in
     * (`session.user.entraGateDeniedTenantIds`). Required for the same reason
     * as `ssoTenantId`.
     */
    entraGateDeniedTenantIds: readonly string[] | null | undefined;
    /** The session's MFA claims (`session.user`). Required for the same reason. */
    mfa: SessionMfaClaims;
    /**
     * The path asked for, as the edge stamped it (`PATHNAME_HEADER`): this
     * workspace's challenge and enrolment pages stay reachable while a code is
     * owed. With no path to judge, the page is refused.
     */
    pathname: string | null | undefined;
}): Promise<TenantServerContext> {
    // Delegate to the authoritative resolver which handles:
    // - Tenant lookup
    // - Membership verification
    // - Deactivation/removal checks
    // - Permission computation
    const ctx = await resolveTenantContext(
        { tenantSlug: params.tenantSlug },
        params.userId,
    );
    if (isOutsideSsoScope(params.ssoTenantId, ctx.tenant.id)) {
        throw forbidden(SSO_SCOPE_REFUSAL);
    }
    if (isRefusedByEntraGate(params.entraGateDeniedTenantIds, ctx.tenant.id)) {
        throw forbidden(ENTRA_GATE_REFUSAL);
    }
    await assertSsoEnforcementAdmits(params, ctx.tenant.id, ctx.membership.role, ctx.gate);
    await assertMfaSatisfied(params, ctx.tenant.id);

    // One extra indexed read on a table already keyed by tenantId. It happens
    // here rather than in the consuming layout so there is a single place that
    // decides what a tenant's modules are — a second reader would drift, and
    // the nav and the route guard disagreeing about whether a module is on is
    // the worst version of this bug: a visible link to a 404.
    //
    // ABSENT ROW READS AS OFF, matching `isProcessCanvasEnabled`. A tenant
    // nobody has configured has not been given the module.
    const settings = await prisma.tenantSecuritySettings.findUnique({
        where: { tenantId: ctx.tenant.id },
        select: { processCanvasEnabled: true },
    });

    // The granted modules: no read at all unless the release flag names this
    // workspace (every workspace in production today).
    // A module bought by the seat shows only to a person holding one (P12.1c).
    const held = await readHeldModuleFlags(ctx.tenant, { userId: params.userId });

    const policy = await readTenantModulePolicy({ organizationId: ctx.tenant.organizationId });

    // A project's guest: what the page they opened holds (module map, 8.4f), so the
    // screens offer what its reads give and no act; on any other page nothing.
    const guest = ctx.membership.role === 'PROJECT_GUEST' ? projectGuestPageAccess(params.pathname) : null;

    // Map to a plain serializable shape (strip Prisma model internals)
    return {
        tenant: {
            id: ctx.tenant.id,
            slug: ctx.tenant.slug,
            name: ctx.tenant.name,
            currencySymbol: ctx.tenant.currencySymbol ?? '€',
        },
        role: ctx.role,
        membershipRole: ctx.membership.role,
        permissions: ctx.permissions,
        appPermissions: guest ? permissionsOfProjectGuest(ctx, guest) : ctx.appPermissions,
        // Every root of the registry, none named here: while this named CRM and
        // ERP, a workspace holding PM got no switcher and no rail.
        modules: { ...held, processCanvas: settings?.processCanvasEnabled === true },
        readOnlyModules: ctx.readOnlyModules ?? [],
        edition: await readTenantEdition({ organizationId: ctx.tenant.organizationId }),
        offeredPages: offeredPagesOf(policy),
        assistant: assistantAccess({ ...ctx, person: true }, { policy, modulesOpen: isAssistantOpenToModules() }),
    };
}
