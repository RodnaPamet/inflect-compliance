/**
 * The PM module's transaction wrappers (Islestone; module map, F2).
 *
 * Every PM usecase and job opens its transactions here, never through
 * `runInTenantContext` directly (`tests/guards/pm-change-notice-seams.test.ts`).
 * Each wraps Platform's wrapper of the same name, unchanged (row-level
 * security as `app_user`, `app.tenant_id`, the held modules and the person
 * bound, the audit context), and adds the module's change-notice collector:
 *
 *   - `runInPmContext` binds a collector to the transaction client, makes the
 *     writes deferred to its end (`deferBeforeCommit`), resolves what it
 *     collected before the commit, and after the commit publishes it
 *     and runs the work deferred to then (`deferAfterCommit`). A rolled-back
 *     or thrown transaction publishes nothing and runs nothing.
 *   - `runInPmReadContext` binds a refusing collector: a read records nothing.
 *
 * Islestone bound its collector inside `runInTenantContext` itself; here the
 * module's wrappers carry it, so Platform's transaction path is unchanged for
 * every other subsystem.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';

import {
    openNoticeCollector,
    publishCollectedNotices,
    refuseNotices,
    resolveCollectedNotices,
    runAfterCommit,
    runBeforeCommit,
    type NoticeCollector,
} from './live/collector';

type TxOptions = { timeout?: number; maxWait?: number };

/**
 * A module write transaction: Platform's `runInTenantContext` with the
 * module's collector bound, its notices published and its deferred work run
 * once the transaction has committed.
 */
export async function runInPmContext<T>(ctx: RequestContext, callback: (db: PrismaTx) => Promise<T>, options?: TxOptions): Promise<T> {
    let collector: NoticeCollector | undefined;
    const result = await runInTenantContext(
        ctx,
        async (tx) => {
            collector = openNoticeCollector(tx, ctx.tenantId);
            const value = await callback(tx);
            await runBeforeCommit(collector);
            await resolveCollectedNotices(tx, collector);
            return value;
        },
        options,
    );
    // Committed: publish, then the deferred work.
    if (collector) {
        await publishCollectedNotices(collector);
        await runAfterCommit(collector);
    }
    return result;
}

/** A module read transaction: Platform's `runInTenantReadContext` with a refusing collector. */
export async function runInPmReadContext<T>(ctx: RequestContext, callback: (db: PrismaTx) => Promise<T>, options?: TxOptions): Promise<T> {
    return runInTenantReadContext(
        ctx,
        async (tx) => {
            refuseNotices(tx, ctx.tenantId);
            return callback(tx);
        },
        options,
    );
}
