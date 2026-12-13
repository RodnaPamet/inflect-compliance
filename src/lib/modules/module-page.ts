/**
 * The page gate each module's own layout asks (Inflect Business P01.3).
 *
 * The `(app)` layout already refuses a module page for a workspace without
 * the grant, but a layout is not re-rendered on a client navigation inside
 * it: a module's own layout is what judges every navigation into the module.
 * `tests/unit/module-registry.test.ts` holds that every module page renders
 * under a layout that asks this and redirects on its answer.
 *
 * Pure, so worker-reachable code under `src/lib` imports nothing Next-only:
 * the layout performs the redirect. The refusal is the same as the edge's for
 * a page: back to the workspace's dashboard, naming nothing of the module.
 */
import { editionHome } from '@/lib/edition/edition';
import type { GrantedModuleId } from './gate';
import { tenantHoldsModule } from './tenant-modules';

/** Where a module page sends a workspace that does not hold `module`, or `null` to render it. */
export function modulePageRefusalTarget(module: GrantedModuleId, tenantSlug: string): string | null {
    return tenantHoldsModule(module, tenantSlug) ? null : editionHome(tenantSlug);
}
