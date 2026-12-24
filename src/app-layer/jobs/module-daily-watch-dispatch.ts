/**
 * module-daily-watch-dispatch (Inflect Business P27): once a day, enqueue each
 * module's daily watch per workspace that holds the module in full.
 *
 * This Platform job only decides WHICH workspaces, and names no module's
 * logic. The executor registry asks again that the workspace still holds the
 * module before it runs a watch (D16).
 *
 * One job per (workspace, module, day): a second dispatch the same day is a
 * BullMQ dedupe.
 */
import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { readHeldModulesByTenantIds } from '@/lib/server/module-grants.server';
import { enqueue } from './queue';
import { DAILY_BUCKET_MS, dispatchJobId, fanOut } from './fan-out';
import type { JobName } from './types';

const COMPONENT = 'module-daily-watch-dispatch';

/** Each module's daily watch, or null for a module that has none. */
export const MODULE_DAILY_WATCH_JOBS: Readonly<Record<GrantedModuleId, JobName | null>> = {
    CRM: null,
    ERP: 'erp-unconfirmed-effect-watch',
    PM: null,
};

/** Workspaces read per page; the loop drains every page. */
const PAGE_SIZE = 500;

export interface ModuleDailyWatchDispatchResult {
    targets: number;
    dispatched: number;
    failed: number;
    byModule: Record<string, number>;
}

export async function runModuleDailyWatchDispatch(now: number = Date.now()): Promise<ModuleDailyWatchDispatchResult> {
    const byModule: Record<string, number> = {};
    let targets = 0;
    let dispatched = 0;
    let failed = 0;
    // Only an organization holds a module, so a workspace without one is never read.
    for (let after = ''; ;) { // guardrail-allow: n+1 (page drain, not a per-row read)
        const page = await prisma.tenant.findMany({
            where: { deletedAt: null, organizationId: { not: null }, id: { gt: after } },
            select: { id: true }, orderBy: { id: 'asc' }, take: PAGE_SIZE,
        });
        const held = await readHeldModulesByTenantIds(page.map((t) => t.id));
        const due = page.flatMap(({ id }) => (held.get(id) ?? []).flatMap((moduleId) => {
            const job = MODULE_DAILY_WATCH_JOBS[moduleId];
            return job ? [{ tenantId: id, moduleId, job }] : [];
        }));
        targets += due.length;
        const r = await fanOut(due, COMPONENT, (t) => ({ tenantId: t.tenantId, module: t.moduleId }), async (t) => {
            await enqueue(t.job, { tenantId: t.tenantId }, { jobId: dispatchJobId(t.job, t.tenantId, DAILY_BUCKET_MS, now) });
            byModule[t.moduleId] = (byModule[t.moduleId] ?? 0) + 1;
        });
        dispatched += r.dispatched;
        failed += r.failed;
        if (page.length < PAGE_SIZE) break;
        after = page[page.length - 1].id;
    }

    logger.info('module-daily-watch-dispatch complete', { component: COMPONENT, targets, dispatched, failed, byModule });
    // Nothing got out at all: a clean result would report watches that never ran.
    if (failed > 0 && dispatched === 0) {
        throw new Error(`module-daily-watch-dispatch: all ${failed} enqueues failed`);
    }
    return { targets, dispatched, failed, byModule };
}
