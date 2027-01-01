/**
 * Values a person gives (Inflect Business P26.1): the cost of goods that came
 * with none, late freight and duty, write-downs and their reversal, and what
 * is left on goods received that no bill will come for.
 *
 * One person prepares it with its evidence, another approves the same
 * content, and only then does it change a value. What it changes is booked in
 * the approval's own transaction; the next run posts it.
 *
 * @module usecases/erp/costing/adjustments
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { EURO_CHANGEOVER_DATE, dateAsDay, dayAsDate } from '@/lib/erp/books';
import { ERP_MAX_MINOR, parseAmountMinor } from '@/lib/erp/ledger';
import { quantityOf } from '@/lib/erp/quantity';
import {
    ERP_ADJUSTMENT_CAUSES, ERP_ADJUSTMENT_KINDS, ERP_ADJUSTMENT_LINES_MAX, ERP_SHARE_BASES, ERP_STATED_HOLD_CODES, type ErpAdjustmentKind, type ErpAdjustmentTarget, type ErpShareBasis,
} from '@/lib/erp/costing/contract';
import { shareByWeight } from '@/lib/erp/costing/engine';
import { NoOpenMonth, StockValuing } from '@/lib/erp/costing/run';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { approvedAloneInTx } from '../close/approver';
import { assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { cleanTaxRef, oneOf } from '../tax-support';
import { readMovedGoods } from './bills';
import { loadCostingFacts, storeValuing, type CostingBook } from './facts';
import {
    assertCostingAccounts, assertCostingActive, audit, cleanCostingAccount, cleanCostingDay, COSTING_CLOSED_CODES, dayInZone, lockCostingBook, refuseOwnApproval, runCostingTx,
    type CostingClosedCode,
} from './support';

const ZERO = BigInt(0);

export const adjustmentSelect = {
    id: true, bookId: true, adjustmentNo: true, adjustmentKind: true, shareBasis: true, adjustmentDay: true, amountMinor: true, otherAccount: true, causeCode: true, evidenceReference: true,
    evidenceSha256: true, contentHash: true, adjustmentStatus: true, preparedByUserId: true, decidedByUserId: true, decidedAt: true, approvedAlone: true, closedCode: true, version: true, createdAt: true,
} satisfies Prisma.ErpCostAdjustmentSelect;
export type AdjustmentRow = Prisma.ErpCostAdjustmentGetPayload<{ select: typeof adjustmentSelect }>;

export function adjustmentView(row: AdjustmentRow, ctx: RequestContext) {
    return {
        ...row, adjustmentDay: dateAsDay(row.adjustmentDay),
        can: {
            approve: row.adjustmentStatus === 'PREPARED' && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve'),
            reject: row.adjustmentStatus === 'PREPARED' && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage'),
        },
    };
}

export interface ErpCostAdjustmentInput {
    commandId: string;
    kind: ErpAdjustmentKind;
    day: string;
    causeCode: string;
    /** Decimal text. Only a late cost gives one, shared over its receipts by `shareBasis`. */
    amount?: string;
    shareBasis?: ErpShareBasis;
    /** The account the value comes from or goes to, where the policy does not say. */
    otherAccount?: string | null;
    evidenceReference: string;
    evidenceSha256?: string | null;
    /** Decimal text each; a late cost's are worked out from the whole. */
    lines: readonly { targetId: string; amount?: string }[];
}

interface Target {
    kind: ErpAdjustmentTarget;
    id: string;
    warehouseId: string;
    itemId: string;
    amountMinor: number;
    purchaseOrderLineId: string | null;
    /** A receipt's quantity and entry. */
    quantity: bigint;
    entryId: string | null;
}

const invalid = (field: string, message: string, reason = 'ERP_FIELD_INVALID') => badRequest(message, { reason, field });

function amountOf(raw: unknown, field: string, signed: boolean): number {
    const text = typeof raw === 'string' ? raw.trim() : '';
    const negative = signed && text.startsWith('-');
    if (/^0+(\.0{1,2})?$/.test(text)) return 0;
    const minor = parseAmountMinor(negative ? text.slice(1) : text);
    if (minor === null) throw invalid(field, 'An amount is a decimal number with at most two places.');
    return negative ? -minor : minor;
}

/** Write an adjustment down for approval. */
export async function prepareErpCostAdjustment(ctx: RequestContext, bookId: string, input: ErpCostAdjustmentInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCostAdjustment', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const kind = oneOf(input.kind, ERP_ADJUSTMENT_KINDS, 'kind');
    const causeCode = oneOf(input.causeCode, ERP_ADJUSTMENT_CAUSES[kind], 'causeCode');
    const day = cleanCostingDay(input.day, 'day');
    if (day < EURO_CHANGEOVER_DATE) throw invalid('day', 'Stock is valued in euro, from January 2026.', 'ERP_COST_BEFORE_EURO');
    const shareBasis = kind === 'LANDED_COST' ? oneOf(input.shareBasis, ERP_SHARE_BASES, 'shareBasis') : null;
    const otherAccount = input.otherAccount ? cleanCostingAccount(input.otherAccount, 'otherAccount') : null;
    if (otherAccount === null && (kind === 'LANDED_COST' || kind === 'SETTLEMENT')) throw invalid('otherAccount', 'Name the account this comes from.');
    const evidenceReference = cleanTaxRef(input.evidenceReference, 'evidenceReference');
    const evidenceSha256 = input.evidenceSha256 ? input.evidenceSha256.toLowerCase() : null;
    if (evidenceSha256 !== null && !/^[0-9a-f]{64}$/.test(evidenceSha256)) throw invalid('evidenceSha256', 'A SHA-256 is 64 hexadecimal digits.');
    if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > ERP_ADJUSTMENT_LINES_MAX) throw invalid('lines', 'An adjustment names 1 to 2000 records.');
    const ids = input.lines.map((l) => l.targetId);
    if (ids.some((id) => !isErpRecordId(id))) throw notFound('Record not found.');
    if (new Set(ids).size !== ids.length) throw invalid('lines', 'Each record is named once.');
    const whole = kind === 'LANDED_COST' ? amountOf(input.amount, 'amount', true) : null;
    if (whole === 0) throw invalid('amount', 'An amount of nothing changes nothing.');
    const given = whole === null ? input.lines.map((l) => amountOf(l.amount, 'lines', kind === 'SETTLEMENT')) : [];
    if (kind !== 'STATED_COST' && given.some((a) => a === 0)) throw invalid('lines', 'An amount of nothing changes nothing.');

    return runCostingTx(ctx, async (db) => {
        const book = await lockCostingBook(db, ctx, bookId);
        const commandHash = erpFingerprint({ bookId, kind, causeCode, day, shareBasis, otherAccount, evidenceReference, evidenceSha256, whole, lines: ids.map((id, i) => [id, given[i] ?? null]), by: ctx.userId });
        const earlier = await db.erpCostAdjustment.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { ...adjustmentSelect, commandHash: true } });
        if (earlier) {
            const { commandHash: stored, ...row } = earlier;
            if (stored !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...adjustmentView(row, ctx), replayed: true };
        }
        assertCostingActive();
        if (day > dayInZone(new Date(), book.timeZone)) throw invalid('day', 'An adjustment is not dated ahead.', 'ERP_COST_DAY_AHEAD');
        const targets = await readTargets(db, ctx.tenantId, book.id, kind, ids.map((id, i) => ({ id, amountMinor: given[i] ?? 0 })));
        if (whole !== null) {
            const weights = shareBasis === 'QUANTITY' ? targets.map((t) => t.quantity) : await receiptValues(db, ctx.tenantId, targets);
            if (weights.every((w) => w === ZERO)) throw invalid('shareBasis', 'These receipts have no value to share by. Share by quantity.', 'ERP_COST_NO_WEIGHT');
            shareByWeight(whole, weights).forEach((amount, i) => { targets[i].amountMinor = amount; });
        }
        await assertAllowed(db, ctx, book.id, kind, otherAccount, targets);
        const total = targets.reduce((sum, t) => sum + t.amountMinor, 0);
        if (Math.abs(total) > ERP_MAX_MINOR) throw invalid('lines', 'This is more than one journal may hold.', 'ERP_COST_TOO_LARGE');
        const lines = targets.map((t, i) => ({ lineNo: i + 1, targetKind: t.kind, targetId: t.id, amountMinor: t.amountMinor }));
        const contentHash = contentHashOf({ bookId, kind, causeCode, day, shareBasis, otherAccount, evidenceReference, evidenceSha256, lines });
        const state = await db.erpCostingState.findFirst({ where: { tenantId: ctx.tenantId, bookId }, select: { lastAdjustmentNo: true } });
        if (!state) throw new ConflictError('No warehouse is valued in this book yet.', { reason: 'ERP_COST_NOT_SET_UP' });
        const row = await db.erpCostAdjustment.create({
            data: {
                tenantId: ctx.tenantId, bookId, adjustmentNo: state.lastAdjustmentNo + 1, adjustmentKind: kind, shareBasis, adjustmentDay: dayAsDate(day), amountMinor: total, otherAccount, causeCode,
                evidenceReference, evidenceSha256, contentHash, preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: adjustmentSelect,
        });
        await db.erpCostAdjustmentLine.createMany({ data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, adjustmentId: row.id })) });
        await logEvent(db, ctx, {
            action: 'ERP_COST_ADJUSTMENT_PREPARED', entityType: 'ErpCostAdjustment', entityId: row.id,
            detailsJson: audit('erp_cost_adjustment_prepared', { bookId, adjustmentNo: row.adjustmentNo, kind, causeCode, day, amountMinor: total, lineCount: lines.length, contentHash }),
        });
        return { ...adjustmentView(row, ctx), replayed: false };
    });
}

export async function approveErpCostAdjustment(ctx: RequestContext, adjustmentId: string, input: { expectedVersion: number; contentHash: string }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCostAdjustment', adjustmentId);
    const outcome = await decide(ctx, adjustmentId, input.expectedVersion, 'APPROVED', async (db, row, book) => {
        if (row.contentHash !== input.contentHash) throw new ConflictError('This is not the content you read.', { reason: 'ERP_CONTENT_CHANGED' });
        assertCostingActive();
        const alone = await approvedAloneInTx(db, ctx, row.bookId, row.preparedByUserId);
        if (alone === null) return null;
        const kind = row.adjustmentKind as ErpAdjustmentKind;
        const lines = await db.erpCostAdjustmentLine.findMany({
            where: { tenantId: ctx.tenantId, adjustmentId: row.id }, orderBy: { lineNo: 'asc' }, select: { id: true, targetId: true, amountMinor: true }, take: ERP_ADJUSTMENT_LINES_MAX,
        });
        const targets = await readTargets(db, ctx.tenantId, row.bookId, kind, lines.map((l) => ({ id: l.targetId, amountMinor: l.amountMinor })));
        await assertAllowed(db, ctx, row.bookId, kind, row.otherAccount, targets);
        if (kind !== 'STATED_COST') await assertCurrent(db, ctx.tenantId, row.bookId, [...new Set(targets.map((t) => t.itemId))]);
        return { decision: { approvedAlone: alone }, after: () => apply(db, ctx.tenantId, book, row, targets.map((t, i) => ({ ...t, lineId: lines[i].id }))) };
    });
    if (outcome === null) return refuseOwnApproval(ctx, 'ErpCostAdjustment', adjustmentId);
    return outcome;
}

export async function rejectErpCostAdjustment(ctx: RequestContext, adjustmentId: string, input: { expectedVersion: number; closedCode: CostingClosedCode }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCostAdjustment', adjustmentId);
    const closedCode = oneOf(input.closedCode, COSTING_CLOSED_CODES, 'closedCode');
    return decide(ctx, adjustmentId, input.expectedVersion, 'REJECTED', async () => ({ decision: { closedCode }, after: async () => undefined }));
}

async function decide(
    ctx: RequestContext, adjustmentId: string, expectedVersion: number, to: 'APPROVED' | 'REJECTED',
    ask: (db: PrismaTx, row: AdjustmentRow, book: CostingBook) => Promise<{ decision: { approvedAlone?: boolean; closedCode?: string }; after: () => Promise<void> } | null>,
) {
    if (!isErpRecordId(adjustmentId)) throw notFound('Adjustment not found.');
    return runCostingTx(ctx, async (db) => {
        const where = { id: adjustmentId, tenantId: ctx.tenantId };
        const found = await db.erpCostAdjustment.findFirst({ where, select: { bookId: true } });
        if (!found) throw notFound('Adjustment not found.');
        const book = await lockCostingBook(db, ctx, found.bookId);
        const row = await db.erpCostAdjustment.findFirst({ where, select: adjustmentSelect });
        if (!row) throw notFound('Adjustment not found.');
        if (row.adjustmentStatus === to && row.decidedByUserId === ctx.userId && row.version === expectedVersion + 1) return { ...adjustmentView(row, ctx), replayed: true };
        if (row.version !== expectedVersion) throw erpStaleVersion('cost adjustment', adjustmentView(row, ctx));
        if (row.adjustmentStatus !== 'PREPARED') throw new ConflictError('This was decided already.', { reason: 'ERP_COST_DECIDED' });
        const answer = await ask(db, row, book);
        if (answer === null) return null;
        const saved = await db.erpCostAdjustment.update({
            where: { id: row.id }, data: { ...answer.decision, adjustmentStatus: to, decidedByUserId: ctx.userId, decidedAt: new Date(), version: row.version + 1 }, select: adjustmentSelect,
        });
        await answer.after();
        await logEvent(db, ctx, {
            action: to === 'APPROVED' ? 'ERP_COST_ADJUSTMENT_APPROVED' : 'ERP_COST_ADJUSTMENT_REJECTED', entityType: 'ErpCostAdjustment', entityId: row.id,
            detailsJson: audit(to === 'APPROVED' ? 'erp_cost_adjustment_approved' : 'erp_cost_adjustment_rejected', { bookId: row.bookId, adjustmentNo: row.adjustmentNo, contentHash: row.contentHash, ...answer.decision }),
        });
        return { ...adjustmentView(saved, ctx), replayed: false };
    });
}

// ─── What an adjustment names ─────────────────────────────────────────────

const TARGET_SQL: Record<ErpAdjustmentTarget, string> = {
    HOLD: `SELECT h."id", h."warehouseId", h."itemId", h."quantity"::text AS "quantity", NULL AS "orderLineId", NULL AS "entryId" FROM "ErpCostHold" h
            WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."id" = ANY($3::text[])`,
    RECEIPT: `SELECT e."movementLineId" AS "id", e."warehouseId", e."itemId", e."quantityDelta"::text AS "quantity", e."purchaseOrderLineId" AS "orderLineId", e."id" AS "entryId" FROM "ErpValueEntry" e
               WHERE e."tenantId" = $1 AND e."bookId" = $2 AND e."movementLineId" = ANY($3::text[]) AND e."effect" = 'RECEIPT'
                 AND NOT EXISTS (SELECT 1 FROM "ErpValueEntry" u WHERE u."tenantId" = $1 AND u."undoesEntryId" = e."id")`,
    POOL: `SELECT p."id", p."warehouseId", p."itemId", p."quantity"::text AS "quantity", NULL AS "orderLineId", NULL AS "entryId" FROM "ErpValuePool" p
            WHERE p."tenantId" = $1 AND p."bookId" = $2 AND p."id" = ANY($3::text[])`,
    ORDER_LINE: `SELECT l."id", o."warehouseId", l."itemId", l."baseQuantity"::text AS "quantity", l."id" AS "orderLineId", NULL AS "entryId" FROM "ErpPurchaseOrderLine" l
                   JOIN "ErpPurchaseOrder" o ON o."tenantId" = $1 AND o."id" = l."orderId" JOIN "ErpValuePool" p ON p."tenantId" = $1 AND p."bookId" = $2 AND p."warehouseId" = o."warehouseId" AND p."itemId" = l."itemId"
                  WHERE l."tenantId" = $1 AND l."id" = ANY($3::text[])`,
};

type TargetRow = { id: string; warehouseId: string; itemId: string; quantity: string; orderLineId: string | null; entryId: string | null };

/** The records an adjustment names, in the order it names them. One not of this book, or a receipt undone, is not found. */
async function readTargets(db: PrismaTx, tenantId: string, bookId: string, kind: ErpAdjustmentKind, asked: readonly { id: string; amountMinor: number }[]): Promise<Target[]> {
    const ids = asked.map((a) => a.id);
    const found = new Map<string, TargetRow & { kind: ErpAdjustmentTarget }>();
    const read = async (target: ErpAdjustmentTarget) => {
        for (const r of await db.$queryRawUnsafe<TargetRow[]>(TARGET_SQL[target], tenantId, bookId, ids)) found.set(r.id, { ...r, kind: target });
    };
    if (kind === 'STATED_COST') await read('HOLD');
    else if (kind === 'LANDED_COST') await read('RECEIPT');
    else await read('POOL');
    if (kind === 'SETTLEMENT') await read('ORDER_LINE');
    return asked.map(({ id, amountMinor }) => {
        const r = found.get(id);
        if (!r) throw notFound('Record not found.');
        return { kind: r.kind, id, warehouseId: r.warehouseId, itemId: r.itemId, amountMinor, purchaseOrderLineId: r.orderLineId, quantity: quantityOf(r.quantity), entryId: r.entryId };
    });
}

async function receiptValues(db: PrismaTx, tenantId: string, targets: readonly Target[]): Promise<bigint[]> {
    const rows = await db.erpValueEntry.findMany({ where: { tenantId, id: { in: targets.map((t) => t.entryId as string) } }, select: { id: true, valueDeltaMinor: true }, take: targets.length });
    const byId = new Map(rows.map((r) => [r.id, BigInt(r.valueDeltaMinor)]));
    return targets.map((t) => byId.get(t.entryId as string) ?? ZERO);
}

/** What may be stated of these records today. Asked when it is prepared and again when it is approved. */
async function assertAllowed(db: PrismaTx, ctx: RequestContext, bookId: string, kind: ErpAdjustmentKind, otherAccount: string | null, targets: readonly Target[]): Promise<void> {
    const { tenantId } = ctx;
    let opening = false;
    if (kind === 'STATED_COST') {
        const holds = await db.erpCostHold.findMany({
            where: { tenantId, bookId, id: { in: targets.map((t) => t.id) } }, select: { id: true, holdCode: true, statedLineId: true, clearedByEntryId: true, movementLineId: true }, take: targets.length,
        });
        if (holds.some((h) => h.clearedByEntryId !== null || h.statedLineId !== null)) throw new ConflictError('One of these has its cost already.', { reason: 'ERP_COST_STATED' });
        if (holds.some((h) => !(ERP_STATED_HOLD_CODES as readonly string[]).includes(h.holdCode))) throw new ConflictError('One of these waits for something else than a cost.', { reason: 'ERP_COST_NOT_ASKED' });
        opening = holds.some((h) => h.movementLineId === null);
        if (opening && holds.some((h) => h.movementLineId !== null)) throw invalid('lines', 'State opening costs apart from the others.', 'ERP_COST_MIXED');
        if (opening && otherAccount === null) throw invalid('otherAccount', 'Name the account this comes from.');
        // What an order's goods are owed for stays with goods not billed yet, where its bill clears it.
        if (otherAccount !== null && holds.some((h) => h.holdCode === 'OTHER_CURRENCY')) throw invalid('otherAccount', 'Goods on an order are booked as not billed yet.', 'ERP_COST_ORDER_ACCOUNT');
    }
    if (kind === 'WRITE_DOWN' || kind === 'WRITE_UP') {
        const pools = await db.erpValuePool.findMany({ where: { tenantId, id: { in: targets.map((t) => t.id) } }, select: { id: true, valueMinor: true, writtenDownMinor: true }, take: targets.length });
        const byId = new Map(pools.map((p) => [p.id, p]));
        for (const t of targets) {
            const p = byId.get(t.id);
            if (kind === 'WRITE_DOWN' && t.amountMinor > (p?.valueMinor ?? 0)) throw new ConflictError('Stock is not written down below nothing.', { reason: 'ERP_COST_WRITE_DOWN_TOO_MUCH', poolId: t.id });
            if (kind === 'WRITE_UP' && t.amountMinor > (p?.writtenDownMinor ?? 0)) throw new ConflictError('Stock is written up only by what it was written down.', { reason: 'ERP_COST_WRITE_UP_TOO_MUCH', poolId: t.id });
        }
    }
    if (kind === 'SETTLEMENT') {
        const owed = await openReceived(db, tenantId, bookId, targets);
        targets.forEach((t, i) => {
            if (Math.sign(t.amountMinor) !== Math.sign(owed[i]) || Math.abs(t.amountMinor) > Math.abs(owed[i])) {
                throw new ConflictError('This is more than is left on these goods.', { reason: 'ERP_COST_SETTLE_TOO_MUCH', targetId: t.id, openMinor: owed[i] });
            }
        });
    }
    if (otherAccount !== null) await assertCostingAccounts(db, ctx, bookId, [{ field: 'otherAccount', code: otherAccount, ...(opening ? { mayKeep: 'INVENTORY' as const } : {}) }]);
}

/** What is still booked as received and not billed, per order line, or per pool for goods that came on no order. */
async function openReceived(db: PrismaTx, tenantId: string, bookId: string, targets: readonly Target[]): Promise<number[]> {
    const rows = await db.$queryRawUnsafe<{ id: string; minor: string }[]>(
        `SELECT COALESCE(e."purchaseOrderLineId", e."poolId") AS "id",
                (-SUM((SELECT COALESCE(SUM(l."amountMinor"), 0) FROM "ErpValueEntryLine" l WHERE l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'RECEIVED')))::text AS "minor" FROM "ErpValueEntry" e
          WHERE e."tenantId" = $1 AND e."bookId" = $2 AND (e."purchaseOrderLineId" = ANY($3::text[]) OR e."purchaseOrderLineId" IS NULL AND e."poolId" = ANY($3::text[])) GROUP BY 1`,
        tenantId, bookId, targets.map((t) => t.id),
    );
    const byId = new Map(rows.map((r) => [r.id, Number(r.minor)]));
    return targets.map((t) => byId.get(t.id) ?? 0);
}

/** A value is changed only where everything that happened to the goods is valued. */
async function assertCurrent(db: PrismaTx, tenantId: string, bookId: string, itemIds: readonly string[]): Promise<void> {
    const [{ behind }] = await db.$queryRawUnsafe<{ behind: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM "ErpCostHold" h WHERE h."tenantId" = $1 AND h."bookId" = $2 AND h."itemId" = ANY($3::text[]) AND h."clearedByEntryId" IS NULL)
             OR EXISTS (SELECT 1 FROM "ErpCostEvent" c JOIN "ErpStockMovementLine" l ON l."tenantId" = $1 AND l."id" = c."movementLineId" JOIN "ErpStockMovement" m ON m."tenantId" = $1 AND m."id" = l."movementId"
                          JOIN "ErpWarehouseBook" w ON w."tenantId" = $1 AND w."bookId" = $2 AND w."warehouseId" = l."warehouseId" AND m."movementNumber" > w."startAfterNumber"
                         WHERE c."tenantId" = $1 AND l."itemId" = ANY($3::text[])
                           AND m."movementNumber" > (SELECT s."throughMovementNumber" FROM "ErpCostingState" s WHERE s."tenantId" = $1 AND s."bookId" = $2)) AS "behind"`,
        tenantId, bookId, itemIds,
    );
    if (behind || (await readMovedGoods(db, tenantId, bookId, itemIds)).onTheWay.size > 0) {
        throw new ConflictError('Some of these goods are not valued yet, or are between warehouses. Value the stock first.', { reason: 'ERP_COST_NOT_CURRENT' });
    }
}

async function apply(db: PrismaTx, tenantId: string, book: CostingBook, row: AdjustmentRow, targets: readonly (Target & { lineId: string })[]): Promise<void> {
    const kind = row.adjustmentKind as ErpAdjustmentKind;
    if (kind === 'STATED_COST') {
        await db.$executeRawUnsafe(
            `UPDATE "ErpCostHold" h SET "statedLineId" = l."id" FROM "ErpCostAdjustmentLine" l
              WHERE h."tenantId" = $1 AND l."tenantId" = $1 AND l."adjustmentId" = $2 AND l."targetKind" = 'HOLD' AND l."targetId" = h."id" AND h."clearedByEntryId" IS NULL AND h."statedLineId" IS NULL`,
            tenantId, row.id,
        );
        return;
    }
    const occurredDay = dateAsDay(row.adjustmentDay);
    const itemIds = [...new Set(targets.map((t) => t.itemId))];
    const valuing = new StockValuing(await loadCostingFacts(db, tenantId, book, { lines: [], itemIds, fromDay: occurredDay }));
    const moved = await readMovedGoods(db, tenantId, book.id, itemIds);
    const layers = kind === 'LANDED_COST' ? await receiptLayers(db, tenantId, targets) : new Map<string, ReadonlySet<string>>();
    try {
        for (const t of targets) {
            const at = { warehouseId: t.warehouseId, itemId: t.itemId, occurredDay };
            const other = { role: 'OTHER' as const, accountCode: row.otherAccount as string };
            if (kind === 'LANDED_COST') {
                valuing.lateCost({
                    effect: kind, ...at, movedTo: moved.movedTo(t.warehouseId, t.itemId), received: t.quantity, amountMinor: t.amountMinor, purchaseOrderLineId: t.purchaseOrderLineId, from: other,
                    layerIds: layers.get(t.entryId as string), refs: { adjustmentLineId: t.lineId },
                });
            } else if (kind === 'SETTLEMENT') {
                valuing.valueOnly({
                    effect: kind, ...at, stockMinor: 0, refs: { adjustmentLineId: t.lineId, purchaseOrderLineId: t.purchaseOrderLineId ?? undefined },
                    lines: [{ role: 'RECEIVED', amountMinor: t.amountMinor }, { ...other, amountMinor: -t.amountMinor }],
                });
            } else {
                const stockMinor = kind === 'WRITE_DOWN' ? -t.amountMinor : t.amountMinor;
                valuing.valueOnly({
                    effect: kind, ...at, stockMinor, refs: { adjustmentLineId: t.lineId },
                    lines: [{ role: 'WRITE_DOWN', accountCode: row.otherAccount ?? undefined, amountMinor: -stockMinor }],
                });
            }
        }
    } catch (err) {
        if (err instanceof NoOpenMonth) throw new ConflictError('No month is open to book this in.', { reason: 'ERP_COST_PERIOD', day: err.day });
        throw err;
    }
    await storeValuing(db, tenantId, book.id, valuing);
}

/** The layers a receipt made, where its pool has kept to first in, first out ever since. */
async function receiptLayers(db: PrismaTx, tenantId: string, targets: readonly Target[]): Promise<Map<string, ReadonlySet<string>>> {
    const rows = await db.$queryRawUnsafe<{ entryId: string; ids: string[] }[]>(
        `SELECT y."originEntryId" AS "entryId", array_agg(y."id") AS "ids" FROM "ErpCostLayer" y JOIN "ErpValueEntry" e ON e."tenantId" = $1 AND e."id" = y."originEntryId"
          WHERE y."tenantId" = $1 AND y."originEntryId" = ANY($2::text[])
            AND NOT EXISTS (SELECT 1 FROM "ErpValueEntry" c WHERE c."tenantId" = $1 AND c."poolId" = e."poolId" AND c."effect" = 'METHOD_CHANGE' AND c."entryNo" > e."entryNo") GROUP BY 1`,
        tenantId, targets.map((t) => t.entryId as string),
    );
    return new Map(rows.map((r) => [r.entryId, new Set(r.ids)]));
}

