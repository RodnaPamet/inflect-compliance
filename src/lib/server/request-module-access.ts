/**
 * What a request read of its workspace's modules, kept with the context built from it, so
 * that the data gate of each use case it calls (`assertTenantHoldsModule`) does not read
 * the same rows again: with a board and a list asking at once, a third of a request's
 * statements were this question.
 *
 * It widens nothing. The answer is the one the request's own keys were made from, a moment
 * earlier in the same request. It hangs on the context OBJECT, so a copy of it, or a
 * context built elsewhere (a job, a test), has none and is asked about; it never outlives
 * `REQUEST_ACCESS_STANDS_MS`; and only a yes is taken from it.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { WorkspaceModuleAccess } from './module-grants.server';

/**
 * How long the answer stands. A request asks its data gates within moments of coming in.
 * What keeps its context longer (an open stream, an export, an agent's run) is asked
 * afresh, so a module withdrawn meanwhile is refused to it too.
 */
export const REQUEST_ACCESS_STANDS_MS = 5_000;

const accessOf = new WeakMap<object, { readonly tenantId: string; readonly access: WorkspaceModuleAccess; readonly at: number }>();

/**
 * Keep `access` with `ctx`, the context just built from it, and return `ctx`. For the
 * context builders of `src/app-layer/context.ts` alone
 * (`tests/guards/request-module-access.test.ts`).
 */
export function keepModuleAccess<T extends { readonly tenantId?: string | null }>(ctx: T, access: WorkspaceModuleAccess | undefined): T {
    if (access && ctx.tenantId) accessOf.set(ctx, { tenantId: ctx.tenantId, access, at: performance.now() });
    return ctx;
}

/**
 * Whether the request itself has just read that its workspace may read `module`: in full,
 * read-only, or in full with no seat for this person, since the data gate asks about the
 * workspace. False says nothing: the caller then reads.
 */
export function requestReadThatItHolds(ctx: { readonly tenantId?: string | null }, module: GrantedModuleId): boolean {
    const kept = accessOf.get(ctx);
    if (!kept || kept.tenantId !== ctx.tenantId || performance.now() - kept.at > REQUEST_ACCESS_STANDS_MS) return false;
    const { full, readOnly, unseated = [] } = kept.access;
    return full.includes(module) || readOnly.includes(module) || unseated.includes(module);
}
