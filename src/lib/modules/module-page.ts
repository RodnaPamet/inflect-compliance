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
 * clean: the layout performs the redirect. The refusal is the same as the
 * edge's for a page: back to the workspace's dashboard, naming nothing of the
 * module.
 */
import { editionHome } from '@/lib/edition/edition';
import { tenantSlugMayReadModule } from '@/lib/server/module-grants.server';
import type { GrantedModuleId } from './gate';

/** Where a module page sends a workspace that does not hold `module`, or `null` to render it. */
export async function modulePageRefusalTarget(module: GrantedModuleId, tenantSlug: string): Promise<string | null> {
    return (await tenantSlugMayReadModule(tenantSlug, module)) ? null : editionHome(tenantSlug);
}
