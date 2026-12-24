/**
 * One shared task for each effect nobody confirmed (Inflect Business P27).
 *
 * Asked by the event `erp.effect.unconfirmed`, and once a day for each
 * workspace, which catches what no event told: a handoff a person never came
 * back to is only late once a day has passed.
 *
 * It opens a task and does nothing else. It never sends, repeats or settles an
 * effect, because what has no answer may have happened. The task's key is the
 * effect's, so a second look opens nothing, and a task a person closed stays
 * closed. A book whose ERP was never switched on by a cutover gets no daily
 * task; what a restore lost always does.
 */
import type { RequestContext } from '@/app-layer/types';
import { consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { createModuleTaskInTx, listModuleTasksInTx, moduleTaskFingerprint, moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import type { UnsettledEffect } from '@/lib/erp/cutover/unsettled';
import { UNSETTLED_EFFECT_ENTITY, watchSubjectOf, watchTitleOf } from '@/lib/erp/cutover/watch';
import { controllerFor, readErpControllersInTx, type ErpController } from './controllers';
import { ERP_UNCONFIRMED_EFFECT_WATCH_JOB } from './events';
import { UNSETTLED_SOURCE_MAX, readUnsettledErpEffectsInTx } from './unsettled-effects';

/** The most tasks one daily look opens; the rest come the next day, the most urgent first. */
export const WATCH_TASKS_MAX = 50;

export interface ErpUnconfirmedWatchRun {
    readonly outcome: 'WATCHED' | 'ALREADY_CONSUMED' | 'NOTHING_UNCONFIRMED';
    /** What one task is about each: a payment batch counts once. */
    readonly unconfirmed: number;
    readonly opened: number;
    /** More to open than one look opens, or more rows than one read takes. */
    readonly truncated: boolean;
}

/** Hashed: the key travels with the task to people who may not know what it is about. */
const watchKeyOf = (e: UnsettledEffect): string => `erp-unconfirmed:${moduleTaskFingerprint([watchSubjectOf(e)])}`;

async function openWatchTaskInTx(db: PrismaTx, ctx: RequestContext, e: UnsettledEffect, people: readonly ErpController[]): Promise<boolean> {
    const createKey = watchKeyOf(e);
    const payment = e.kind === 'PAYMENT_DISPATCH' || e.kind === 'PAYMENT_LINE';
    const { replayed } = await createModuleTaskInTx(db, ctx, 'ERP', {
        title: watchTitleOf(e),
        assigneeUserId: controllerFor(people, e.access, e.ownerUserId),
        // No link says what else it is: the kind of a link would tell what the title does not.
        links: [payment ? { entityType: 'PAYMENT_BATCH', entityId: e.subjectId } : { entityType: 'CUTOVER_ITEM', entityId: e.access === 'BOOKS' ? e.id : e.bookId }],
        createKey, createFingerprint: moduleTaskFingerprint([createKey]),
        auditEvent: 'erp_unconfirmed_effect_task_opened',
    }, 'ERP_UNCONFIRMED_TASK_KEY_REUSED');
    return !replayed;
}

/** One event: the effect it names, if it is still unconfirmed now. */
export async function applyErpEffectUnconfirmed(payload: ModuleEventJobPayload, now = new Date()): Promise<ErpUnconfirmedWatchRun> {
    const ctx = await buildTenantSystemJobContext({ tenantId: payload.tenantId, job: ERP_UNCONFIRMED_EFFECT_WATCH_JOB, discriminator: payload.outboxEventId });
    const run = await runInTenantContext(ctx, async (db): Promise<ErpUnconfirmedWatchRun> => {
        if (!(await consumeModuleEventInTx(db, ctx, payload.outboxEventId))) return { outcome: 'ALREADY_CONSUMED', unconfirmed: 0, opened: 0, truncated: false };
        const read = await readUnsettledErpEffectsInTx(db, ctx.tenantId, { now });
        const effect = read.effects.find((e) => e.id === payload.entityId && UNSETTLED_EFFECT_ENTITY[e.kind] === payload.entityType);
        if (!effect) return { outcome: 'NOTHING_UNCONFIRMED', unconfirmed: 0, opened: 0, truncated: read.truncated };
        const opened = await openWatchTaskInTx(db, ctx, effect, await readErpControllersInTx(db, ctx.tenantId));
        return { outcome: 'WATCHED', unconfirmed: 1, opened: opened ? 1 : 0, truncated: read.truncated };
    });
    if (run.opened > 0) await moduleTasksChanged(ctx);
    return run;
}

/** One workspace's daily look. */
export async function watchUnconfirmedErpEffects(tenantId: string, now = new Date()): Promise<ErpUnconfirmedWatchRun> {
    const ctx = await buildTenantSystemJobContext({ tenantId, job: ERP_UNCONFIRMED_EFFECT_WATCH_JOB });
    const plan = await runInTenantReadContext(ctx, async (db) => {
        const moved = await db.erpCutoverDomain.findMany({ where: { tenantId }, distinct: ['bookId'], select: { bookId: true }, take: UNSETTLED_SOURCE_MAX });
        const books = new Set(moved.map((d) => d.bookId));
        const read = await readUnsettledErpEffectsInTx(db, tenantId, { now });
        const subjects = new Map<string, UnsettledEffect>();
        for (const e of read.effects) {
            const key = watchKeyOf(e);
            if ((e.kind === 'LOST_EFFECT' || books.has(e.bookId)) && !subjects.has(key)) subjects.set(key, e);
        }
        const keys = [...subjects.keys()];
        const had = keys.length === 0 ? [] : await listModuleTasksInTx(db, ctx, 'ERP', { createKeys: keys }, { take: keys.length });
        const known = new Set(had.map((t) => t.createKey));
        const missing = keys.filter((k) => !known.has(k)).flatMap((k) => subjects.get(k) ?? []);
        return { unconfirmed: keys.length, missing, truncated: read.truncated, people: missing.length === 0 ? [] : await readErpControllersInTx(db, tenantId) };
    });
    if (plan.unconfirmed === 0) return { outcome: 'NOTHING_UNCONFIRMED', unconfirmed: 0, opened: 0, truncated: plan.truncated };
    let opened = 0;
    // Each in its own transaction, so one that fails keeps the ones before it.
    for (const e of plan.missing.slice(0, WATCH_TASKS_MAX)) {
        if (await runInTenantContext(ctx, (db) => openWatchTaskInTx(db, ctx, e, plan.people))) opened += 1;
    }
    if (opened > 0) await moduleTasksChanged(ctx);
    return { outcome: 'WATCHED', unconfirmed: plan.unconfirmed, opened, truncated: plan.truncated || plan.missing.length > WATCH_TASKS_MAX };
}
