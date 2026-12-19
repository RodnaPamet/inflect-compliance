/**
 * module-automation-sweep-dispatch (Inflect Business P11.3a): every four
 * hours, enqueue one module's automation sweep per workspace that has an
 * enabled rule of that module.
 *
 * A module's rule (`AutomationRule.sourceModule`, today only CRM's idle-deal
 * rule) is not fired by a legacy domain event: its module's sweep finds what
 * is due and emits the module's own event on the one automation bus. This
 * Platform job only decides WHICH workspaces to sweep, from the rules table,
 * and names no module's logic: the sweep job is the module's, and the
 * executor registry asks that the workspace still holds the module before it
 * runs one (D16), so a workspace that has lost the module is paused there,
 * never swept.
 *
 * One job per (workspace, module, four-hour bucket): a second dispatch in the
 * same bucket is a BullMQ dedupe, and a sweep that runs twice still creates
 * one follow-up per idle period (the module's firing is unique by rule, deal
 * and period).
 */
import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { enqueue } from './queue';
import { dispatchJobId, fanOut, FOUR_HOURLY_BUCKET_MS } from './fan-out';
import type { JobName } from './types';

const COMPONENT = 'module-automation-sweep-dispatch';

/** Each module's sweep job, or null for a module that keeps no rules of its own. */
export const MODULE_AUTOMATION_SWEEP_JOBS: Readonly<Record<GrantedModuleId, JobName | null>> = {
    CRM: 'crm-automation-sweep',
    ERP: null,
    PM: null,
};

/** Workspaces read per page; the loop drains every page. */
const PAGE_SIZE = 500;

interface SweepTarget {
    tenantId: string;
    sourceModule: GrantedModuleId;
}

export interface ModuleAutomationSweepDispatchResult {
    targets: number;
    dispatched: number;
    failed: number;
    byModule: Record<string, number>;
}

export async function runModuleAutomationSweepDispatch(now: number = Date.now()): Promise<ModuleAutomationSweepDispatchResult> {
    const byModule: Record<string, number> = {};
    let targets = 0;
    let dispatched = 0;
    let failed = 0;
    // Each page is one grouped read over the rules table, not a read per
    // workspace: the loop drains pages until one comes back short.
    for (let skip = 0; ; skip += PAGE_SIZE) { // guardrail-allow: n+1 — page drain over one grouped read, not a per-row read
        const page = await prisma.automationRule.groupBy({
            by: ['tenantId', 'sourceModule'],
            where: { sourceModule: { not: null }, status: 'ENABLED', deletedAt: null, tenant: { deletedAt: null } },
            orderBy: [{ tenantId: 'asc' }, { sourceModule: 'asc' }],
            take: PAGE_SIZE,
            skip,
        });
        const routable: SweepTarget[] = [];
        for (const row of page) {
            targets += 1;
            if (row.sourceModule && MODULE_AUTOMATION_SWEEP_JOBS[row.sourceModule]) {
                routable.push({ tenantId: row.tenantId, sourceModule: row.sourceModule });
            }
        }
        const r = await fanOut(
            routable,
            COMPONENT,
            (t) => ({ tenantId: t.tenantId, module: t.sourceModule }),
            async (t) => {
                // Non-null: `routable` kept only modules with a sweep job.
                const job = MODULE_AUTOMATION_SWEEP_JOBS[t.sourceModule]!;
                await enqueue(job, { tenantId: t.tenantId }, { jobId: dispatchJobId(job, t.tenantId, FOUR_HOURLY_BUCKET_MS, now) });
                byModule[t.sourceModule] = (byModule[t.sourceModule] ?? 0) + 1;
            },
        );
        dispatched += r.dispatched;
        failed += r.failed;
        if (page.length < PAGE_SIZE) break;
    }

    logger.info('module-automation-sweep-dispatch complete', { component: COMPONENT, targets, dispatched, failed, byModule });
    // Nothing got out at all: a clean result would report sweeps that never ran.
    if (failed > 0 && dispatched === 0) {
        throw new Error(`module-automation-sweep-dispatch: all ${failed} enqueues failed`);
    }
    return { targets, dispatched, failed, byModule };
}
