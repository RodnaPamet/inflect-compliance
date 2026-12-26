/**
 * The module's rows, reached in a workspace that may hold the module no longer
 * (Islestone module A1; its own file since 8.4e).
 *
 * The module's row policy (`module_visibility`) reads `app.held_modules`, so whoever has
 * to clean up after a member who leaves, or after the module itself was withdrawn, adds
 * `PM` to the transaction's setting for its own statements and puts it back after. Never
 * for anything a person asked to see.
 */
import type { PrismaTx } from '@/lib/db-context';

/** Run `fn` with `PM` in the transaction's held modules, then restore them. */
export async function withPmRowsVisible<T>(db: PrismaTx, fn: () => Promise<T>): Promise<T> {
    const [{ held }] = await db.$queryRaw<Array<{ held: string | null }>>`
        SELECT current_setting('app.held_modules', true) AS held`;
    const before = held ?? '';
    const listed = before.split(',').filter((m) => m !== '');
    if (listed.includes('PM')) return fn();
    await db.$executeRaw`SELECT set_config('app.held_modules', ${[...listed, 'PM'].join(',')}, true)`;
    try {
        return await fn();
    } finally {
        await db.$executeRaw`SELECT set_config('app.held_modules', ${before}, true)`;
    }
}
