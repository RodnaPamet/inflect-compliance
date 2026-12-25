/**
 * What a workspace's shared (Platform) surfaces may hold of GRC (Inflect
 * Business P02.1b), for the server.
 *
 * The gates refuse an EXPLICIT workspace every GRC path. The Platform surfaces
 * it does reach still name GRC records: a task links a control, the calendar
 * reads twenty GRC sources, an agent's proposal creates a risk, and scheduled
 * jobs write and mail GRC posture for every workspace. This module is the one
 * question they ask. Its answer is `policy.ts`'s allowlists, through the page
 * a record kind or permission domain belongs to (`legacy-surfaces.ts`), and it
 * admits everything in LEGACY mode.
 */
import { badRequest } from '@/lib/errors/types';
import { pageOfPermissionDomain, pageOfRecordKind } from '@/lib/modules/legacy-surfaces';
import { explicitOfferedPages, explicitPolicyAdmitsTenantPath, type ModulePolicyMode } from '@/lib/modules/policy';
import type { PermissionSet } from '@/lib/permissions';
import { readTenantModulePolicy } from '@/lib/server/module-grants.server';

/** `details.reason` when a Platform surface is asked to hold a GRC record in an EXPLICIT workspace. */
export const COMPLIANCE_NOT_IN_WORKSPACE = 'COMPLIANCE_NOT_IN_WORKSPACE' as const;

/** Whether a workspace in `mode` reaches a page, given after the workspace (`/controls`). */
export function policyReachesPage(mode: ModulePolicyMode, page: string): boolean {
    return mode === 'LEGACY' || explicitPolicyAdmitsTenantPath(`/t/workspace${page}`);
}

/** The pages a workspace's screens offer: `undefined`, every page, in LEGACY mode. */
export function offeredPagesOf(mode: ModulePolicyMode): string[] | undefined {
    return mode === 'LEGACY' ? undefined : explicitOfferedPages();
}

/** The workspace's mode, by the context's workspace. */
export function readPolicyOf(ctx: { readonly tenantId: string }): Promise<ModulePolicyMode> {
    return readTenantModulePolicy({ tenantId: ctx.tenantId });
}

/**
 * Refuse a Platform write that names GRC records in a workspace that reaches
 * none. `pages` are the pages of what the write names; `null` is a kind that
 * is not GRC's. The mode is read only when a GRC page is named, so a plain
 * write costs nothing.
 */
export async function assertReachesPages(
    ctx: { readonly tenantId: string },
    pages: ReadonlyArray<string | null | undefined>,
): Promise<void> {
    const named = pages.filter((p): p is string => typeof p === 'string');
    if (named.length === 0) return;
    const mode = await readPolicyOf(ctx);
    if (named.every((page) => policyReachesPage(mode, page))) return;
    throw badRequest('This workspace does not include compliance records.', { reason: COMPLIANCE_NOT_IN_WORKSPACE });
}

/** Refuse a GRC record kind (`CONTROL`, `RISK`, …) where the workspace reaches no page of it. */
export function assertHoldsRecordKind(ctx: { readonly tenantId: string }, kind: string): Promise<void> {
    return assertReachesPages(ctx, [pageOfRecordKind(kind)]);
}

/**
 * `set` with every key of a GRC domain an explicit workspace does not reach
 * switched off: `withHeldModules`, for the legacy product. LEGACY returns the
 * same object. Never widens.
 */
export function withPolicyDomains(set: PermissionSet, mode: ModulePolicyMode): PermissionSet {
    if (mode === 'LEGACY') return set;
    return Object.fromEntries(
        Object.entries(set).map(([domain, actions]) => {
            const page = pageOfPermissionDomain(domain);
            if (page === null || policyReachesPage(mode, page)) return [domain, actions];
            return [domain, Object.fromEntries(Object.keys(actions).map((action) => [action, false]))];
        }),
    ) as unknown as PermissionSet;
}
