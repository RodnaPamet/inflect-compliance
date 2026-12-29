/**
 * A module's rows, reached by its own clean-up in a workspace that may hold the
 * module no longer, or for a caller who may not read it.
 *
 * A module's row policy (`module_visibility`) reads `app.held_modules`, so
 * whoever has to clean up after a member who leaves, or after the module itself
 * was withdrawn, adds it to the transaction's setting for its own statements
 * and puts it back after. Never for anything a person asked to see; a count of
 * what an act will stop is the most that leaves.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';

/** Run `fn` with `module` in the transaction's held modules, then restore them. */
export async function withModuleRowsVisible<T>(db: PrismaTx, module: GrantedModuleId, fn: () => Promise<T>): Promise<T> {
    const [{ held }] = await db.$queryRaw<Array<{ held: string | null }>>`
        SELECT current_setting('app.held_modules', true) AS held`;
    const before = held ?? '';
    const listed = before.split(',').filter((m) => m !== '');
    if (listed.includes(module)) return fn();
    await db.$executeRaw`SELECT set_config('app.held_modules', ${[...listed, module].join(',')}, true)`;
    try {
        return await fn();
    } finally {
        await db.$executeRaw`SELECT set_config('app.held_modules', ${before}, true)`;
    }
}
