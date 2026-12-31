/**
 * What every PM work-item page reads on the server (Islestone module A3;
 * Islestone's `work-item-pages.server.ts`, same licensor): the request
 * context (`getTenantCtx`: membership, the workspace MFA gate and the module
 * gate the API asks) and the view configuration the client renders with,
 * with what the page offers the reader. A refusal is a 404, never a page that
 * names what the reader may not do.
 */
import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { savedViewAffordances } from '@/app-layer/policies/pm/saved-view';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { isAppError } from '@/lib/errors/types';
import type { SavedViewAffordances, WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

export async function pmWorkItemPageContext(
    tenantSlug: string,
    opts: { projectKeyPrefix?: string } = {},
): Promise<{ ctx: RequestContext; config: WorkItemViewConfig; affordances: WorkItemAffordances; savedViews: SavedViewAffordances | null }> {
    try {
        const ctx = await getTenantCtx({ tenantSlug });
        const config = await getPmWorkItemViewConfig(ctx, opts);
        // A5c4: the views menu only for a reader of views; what it offers is the server's.
        const savedViews = holdsPmKey(ctx, 'pm_views', 'view') ? savedViewAffordances(ctx) : null;
        return { ctx, config, affordances: workItemAffordances(ctx, { config, ...opts }), savedViews };
    } catch (err) {
        // `next/navigation` is reached dynamically: nothing under `src/lib` may
        // import a Next-only module statically (the worker bundles this tree).
        if (isAppError(err) && (err.status === 404 || err.status === 403)) (await import('next/navigation')).notFound();
        throw err;
    }
}

/** The page's address filters as the filter system reads them (comma-joined strings). */
export function serverFiltersOf(searchParams: Record<string, string | string[] | undefined>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(searchParams)) {
        const v = Array.isArray(value) ? value[0] : value;
        if (typeof v === 'string' && v !== '') out[key] = v;
    }
    return out;
}

/** Run a page read; a 404 or 403 from the usecase is the page's 404. */
export async function orNotFound<T>(read: () => Promise<T>): Promise<T> {
    try {
        return await read();
    } catch (err) {
        if (isAppError(err) && (err.status === 404 || err.status === 403)) (await import('next/navigation')).notFound();
        throw err;
    }
}
