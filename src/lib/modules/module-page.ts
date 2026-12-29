/**
 * The page gate each module's own layout asks (Inflect Business P01.3, P02.1).
 *
 * The `(app)` layout already refuses a module page the release flag does not
 * name, but a layout is not re-rendered on a client navigation inside it: a
 * module's own layout is what judges every navigation into the module, and it
 * asks the whole question, flag and grant (`tenantSlugMayReadModule`).
 * `tests/unit/module-registry.test.ts` holds that every module page renders
 * under a layout that asks this and redirects on its answer.
 *
 * Imports nothing Next-only, so worker-reachable code under `src/lib` stays
 * clean: the layout performs the redirect. The refusal leads where the edge's
 * for a page does, back to the workspace's dashboard, which says that the page
 * is of a module that is not open to them (`moduleClosedHome`) and names neither
 * the module nor what the link was to.
 *
 * The layout passes the signed-in person (P12.1c): a module the organization
 * buys by the seat opens only to a person holding a seat for it. The layout
 * reads the session, so this file stays free of Next-only imports.
 */
import { moduleClosedHome } from '@/lib/modules/closed-home';
import { tenantSlugMayReadModule } from '@/lib/server/module-grants.server';
import type { GrantedModuleId } from './gate';

/**
 * Where a module page sends a workspace that does not hold `module`, or a
 * person there without a seat for it, or `null` to render it.
 */
export async function modulePageRefusalTarget(
    module: GrantedModuleId,
    tenantSlug: string,
    userId?: string | null,
): Promise<string | null> {
    const person = userId ? { userId } : undefined;
    return (await tenantSlugMayReadModule(tenantSlug, module, person)) ? null : moduleClosedHome(tenantSlug);
}
