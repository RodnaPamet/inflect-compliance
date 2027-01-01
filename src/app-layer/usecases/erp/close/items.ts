/**
 * The checklist of a close run (Inflect Business P18.2): reading every line
 * again, marking the ones that moved, and keeping each line's task in the
 * shared task engine in step. A figure never goes into a task.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { changeModuleTaskInTx, createModuleTaskInTx, listModuleTasksInTx, moduleTaskFingerprint } from '@/app-layer/usecases/task-module';
import { ERP_CLOSE_TASK_TITLES, closeItemsOf, type ErpCloseItemCode, type ErpCloseItemStatus } from '@/lib/erp/close/codes';
import { ERP_CLOSE_STEPS, type CloseSourceReading, type ErpCloseSourceCode, type ErpCloseStepCode } from '@/lib/erp/close/contract';
import { nextItemStatus, type CloseItemReading } from '@/lib/erp/close/readings';
import type { FrozenClose } from '@/lib/erp/close/snapshot';
import { erpStaleVersion } from '../policy';
import { invalidateStatementsInTx, type StatementsAffected } from '../statements/invalidate';
import { readCloseScopeInTx, type CloseScope } from './scope';
import { frozenCloseOfInTx } from './snapshot';
import { readCloseSourceInTx, readCloseSourcesInTx } from './sources';
import { readCloseStepInTx } from './steps';
import type { CloseRunRow } from './support';

/**
 * Most close steps read every source of the month in one transaction (the
 * run's detail does too), which takes longer than the default five seconds
 * on a busy database. Every close transaction that may read them declares
 * this limit, as the other heavy ERP steps do.
 */
export const CLOSE_TX = { timeout: 30_000 } as const;

export const closeItemSelect = {
    id: true, itemCode: true, itemKind: true, itemStatus: true, signedWatermark: true, signedReadingJson: true, signedByUserId: true, signedAt: true, version: true,
} satisfies Prisma.ErpCloseItemSelect;
export type CloseItemRow = Prisma.ErpCloseItemGetPayload<{ select: typeof closeItemSelect }>;

/** A month has at most this many lines: its sources and its steps. */
const ITEMS_MAX = 20;

export async function readCloseItemsInTx(db: PrismaTx, run: Pick<CloseRunRow, 'id' | 'periodCode'>): Promise<CloseItemRow[]> {
    const rows = await db.erpCloseItem.findMany({ where: { closeRunId: run.id }, select: closeItemSelect, take: ITEMS_MAX });
    const place = new Map(closeItemsOf(run.periodCode).map((i, n) => [i.itemCode as string, n]));
    return rows.sort((a, b) => (place.get(a.itemCode) ?? ITEMS_MAX) - (place.get(b.itemCode) ?? ITEMS_MAX));
}

export async function readCloseItemInTx(db: PrismaTx, scope: CloseScope, code: ErpCloseItemCode): Promise<CloseItemReading> {
    return (ERP_CLOSE_STEPS as readonly string[]).includes(code)
        ? readCloseStepInTx(db, scope, code as ErpCloseStepCode)
        : readCloseSourceInTx(db, scope, code as ErpCloseSourceCode);
}

export interface CloseReadings {
    readonly scope: CloseScope;
    readonly sources: readonly CloseSourceReading[];
    readonly byCode: ReadonlyMap<string, CloseItemReading>;
}

/** Every line of the month's checklist, read now. */
export async function readCloseReadingsInTx(db: PrismaTx, tenantId: string, bookId: string, periodCode: string): Promise<CloseReadings> {
    const scope = await readCloseScopeInTx(db, tenantId, bookId, periodCode);
    const sources = await readCloseSourcesInTx(db, scope);
    const byCode = new Map<string, CloseItemReading>(sources.map((s) => [s.code, s]));
    for (const { itemCode, itemKind } of closeItemsOf(periodCode)) {
        if (itemKind === 'STEP') byCode.set(itemCode, await readCloseStepInTx(db, scope, itemCode as ErpCloseStepCode));
    }
    return { scope, sources, byCode };
}

// ─── Tasks ────────────────────────────────────────────────────────────────

export async function openCloseItemTaskInTx(
    db: PrismaTx, ctx: RequestContext, run: Pick<CloseRunRow, 'id' | 'periodCode'>, item: Pick<CloseItemRow, 'id' | 'itemCode'>, assigneeUserId: string | null,
): Promise<void> {
    await createModuleTaskInTx(db, ctx, 'ERP', {
        title: `Close ${run.periodCode}: ${ERP_CLOSE_TASK_TITLES[item.itemCode as ErpCloseItemCode]}`,
        assigneeUserId,
        links: [{ entityType: 'CLOSE_ITEM', entityId: item.id }],
        createKey: `erp-close:${run.id}:${item.itemCode}`,
        createFingerprint: moduleTaskFingerprint([run.id, item.itemCode]),
        auditEvent: 'erp_close_item_opened',
    }, 'ERP_CLOSE_TASK_KEY_REUSED');
}

/** The line's task follows its status: done when signed or not needed, open otherwise. */
export async function syncCloseItemTaskInTx(
    db: PrismaTx, ctx: RequestContext, run: Pick<CloseRunRow, 'id' | 'periodCode'>, item: Pick<CloseItemRow, 'id' | 'itemCode'>, status: ErpCloseItemStatus, now: Date,
): Promise<void> {
    const done = status === 'SIGNED' || status === 'NOT_APPLICABLE';
    const [task] = await listModuleTasksInTx(db, ctx, 'ERP', { about: { entityType: 'CLOSE_ITEM', entityId: item.id } }, { take: 1 });
    if (!task) {
        // A line that did not apply when the run started has no task until it does; it goes to whoever asked.
        if (!done) await openCloseItemTaskInTx(db, ctx, run, item, ctx.userId ?? null);
        return;
    }
    if ((task.completedAt !== null) === done) return;
    const moved = await changeModuleTaskInTx(db, ctx, 'ERP', task.id, task.version, done ? { status: 'CLOSED', completedAt: now } : { status: 'OPEN', completedAt: null });
    if (!moved) throw erpStaleVersion('close task', { id: task.id });
}

// ─── Refresh ──────────────────────────────────────────────────────────────

export interface RefreshedClose {
    readonly readings: CloseReadings;
    readonly items: readonly CloseItemRow[];
    readonly content: FrozenClose;
    readonly hash: string;
    /** The lines whose signature no longer covers what is read now. */
    readonly staled: readonly string[];
    /** Whether any line changed its status. */
    readonly changed: boolean;
    /** What a change since the last freeze did to the statements made from it. */
    readonly statements: StatementsAffected | null;
}

/**
 * Read every line again under the caller's lock on the book and record what
 * moved. A line signed on other figures becomes STALE and stays so until a
 * person signs it again.
 */
export async function refreshCloseRunInTx(db: PrismaTx, ctx: RequestContext, run: CloseRunRow, now: Date): Promise<RefreshedClose> {
    const readings = await readCloseReadingsInTx(db, ctx.tenantId, run.bookId, run.periodCode);
    const before = await readCloseItemsInTx(db, run);
    const staled: string[] = [];
    let changed = false;
    for (const item of before) {
        const reading = readings.byCode.get(item.itemCode);
        if (!reading) continue;
        const status = nextItemStatus({ itemStatus: item.itemStatus as ErpCloseItemStatus, signedWatermark: item.signedWatermark }, reading);
        if (status === item.itemStatus) continue;
        changed = true;
        if (status === 'STALE') staled.push(item.itemCode);
        await db.erpCloseItem.update({ where: { id: item.id }, data: { itemStatus: status, version: item.version + 1 } });
        await syncCloseItemTaskInTx(db, ctx, run, item, status, now);
    }
    const { content, hash } = await frozenCloseOfInTx(db, readings.scope, readings.sources);
    const statements = run.frozenHash !== null && run.frozenHash !== hash
        ? await invalidateStatementsInTx(db, ctx, run.bookId, { periodCode: run.periodCode, why: 'SOURCE_CHANGED' }, now)
        : null;
    return { readings, items: changed ? await readCloseItemsInTx(db, run) : before, content, hash, staled, changed, statements };
}

export function closeItemView(item: CloseItemRow, reading: CloseItemReading | null) {
    return {
        itemCode: item.itemCode, itemKind: item.itemKind, itemStatus: item.itemStatus, version: item.version,
        signedByUserId: item.signedByUserId, signedAt: item.signedAt, reading: reading ?? item.signedReadingJson,
        /** Whether the signature covers what is read now. */
        current: item.itemStatus === 'NOT_APPLICABLE' || (item.itemStatus === 'SIGNED' && (reading === null || reading.watermark === item.signedWatermark)),
    };
}
