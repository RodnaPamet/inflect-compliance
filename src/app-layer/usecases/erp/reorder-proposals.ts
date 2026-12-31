/**
 * Reorder proposals (Inflect Business P25.1c): what a warehouse is running low
 * on, asked for by a person and decided by a person.
 *
 * Rules a careless edit undoes:
 * - Nothing runs by itself. A person asks a warehouse for its proposals, and
 *   a proposal orders nothing: it becomes a DRAFT purchase order, which then
 *   needs its own approval by a second person (P25.1b).
 * - One OPEN proposal per warehouse and item. Asking takes one lock per
 *   workspace, the partial unique index holds the same, and asking again
 *   answers with the open ones.
 * - The figures are ERP's own, read in ONE statement: what is available now,
 *   and what is on its way to that warehouse: what approved orders will still
 *   bring, and what transfers from other warehouses carry. Units of a transfer
 *   reported missing are not on their way until somebody finds them. A frozen
 *   warehouse, an archived one, or one whose stock another system keeps is
 *   refused by name (trigger too), so a stale or foreign figure never
 *   suggests a purchase.
 * - An item whose last proposal is still a draft or submitted order is left
 *   alone: that order does not count as inbound before its approval, and
 *   suggesting the same goods twice would buy them twice.
 * - Ordering reads everything again. The need gone, or a different quantity
 *   now due, is a 409 with the figures as they are, never the old suggestion.
 * - Lock order: the item, the warehouse, the proposal, then the order number.
 */
import { randomUUID } from 'node:crypto';
import type { ErpReorderProposalStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { createModuleTaskInTx, moduleTaskFingerprint, moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { readWorkspaceLocale, workspaceTranslator } from '@/lib/i18n/workspace-text';
import { ERP_DEFAULT_TIME_ZONE, isCalendarDay } from '@/lib/erp/books';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import {
    ERP_REORDER_DISMISS_CODES,
    reorderNeeded,
    reorderProposalLabel,
    reorderQuantityFor,
    type ReorderQuantity,
} from '@/lib/erp/reorder';
import { addDays } from '@/lib/erp/sales';
import { stockDayOf } from '@/lib/erp/stock';
import { assertSeatsInTx } from '@/lib/server/module-seat-people';
import { assertErpInventory, assertErpInventoryPerson, erpPageSize, erpStaleVersion, isErpRecordId } from './policy';
import { draftErpPurchaseOrderInTx, memberHoldsErpInventoryKeyInTx, settleErpTaskInTx, purchaseOrderViewInTx, type ErpPurchaseOrderView } from './purchase-orders';
import { readOpenStockWindowInTx } from './stock-activations';
import { lockStockInTx, runStockTx } from './stock-journal';

/** The most proposals one request writes; the answer says when more are due. */
export const ERP_REORDER_CREATE_MAX = 50;
/** The most items running low one request looks at. */
const NEED_READ_MAX = 500;

// ─── Views ────────────────────────────────────────────────────────────────

const proposalSelect = {
    id: true, proposalNumber: true, warehouseId: true, itemId: true, supplierId: true, ruleId: true,
    reorderPoint: true, reorderQuantity: true, availableQuantity: true, inboundQuantity: true, figuresAt: true,
    suggestedQuantity: true, orderUnitId: true, orderUnitCode: true, orderQuantityText: true, status: true,
    taskId: true, purchaseOrderId: true, dismissCode: true, requestedByUserId: true, decidedByUserId: true,
    decidedAt: true, version: true, createdAt: true,
    warehouse: { select: { warehouseCode: true, warehouseLabel: true } },
    item: { select: { sku: true, itemLabel: true, unit: { select: { unitCode: true } } } },
    supplier: { select: { supplierNumber: true, legalName: true } },
} satisfies Prisma.ErpReorderProposalSelect;
type ProposalRow = Prisma.ErpReorderProposalGetPayload<{ select: typeof proposalSelect }>;

/** A stored decimal as canonical text. */
function text(value: Prisma.Decimal | string): string {
    return formatQuantity(quantityOf(value));
}

function proposalView(row: ProposalRow) {
    return {
        ...row,
        proposalLabel: reorderProposalLabel(row.proposalNumber),
        reorderPoint: text(row.reorderPoint), reorderQuantity: text(row.reorderQuantity),
        availableQuantity: text(row.availableQuantity), inboundQuantity: text(row.inboundQuantity),
        suggestedQuantity: text(row.suggestedQuantity),
    };
}
export type ErpReorderProposalView = ReturnType<typeof proposalView>;

async function readProposal(db: PrismaTx, ctx: RequestContext, proposalId: string): Promise<ProposalRow> {
    const row = isErpRecordId(proposalId)
        ? await db.erpReorderProposal.findFirst({ where: { tenantId: ctx.tenantId, id: proposalId }, select: proposalSelect })
        : null;
    if (!row) throw notFound('Reorder proposal not found.');
    return row;
}

// ─── The figures ──────────────────────────────────────────────────────────

/** A rule with the stock, the terms and the units it is judged by, as they read now. */
interface ReorderFacts {
    ruleId: string;
    active: boolean;
    itemId: string;
    itemSku: string;
    itemActive: boolean;
    supplierId: string;
    supplierActive: boolean;
    reorderPoint: string;
    reorderQuantity: string;
    available: string;
    /** On its way: from suppliers, and from other warehouses. */
    inbound: string;
    /** The part of `inbound` that comes from other warehouses. */
    inTransit: string;
    baseDecimals: number;
    /** The supplier's terms in use for the item; null without any. */
    unitId: string | null;
    unitCode: string | null;
    unitDecimals: number | null;
    unitActive: boolean | null;
    minQuantity: string | null;
    leadTimeDays: number | null;
    currency: string | null;
    numerator: number | null;
    denominator: number | null;
    /** An order an earlier proposal became, which nobody has approved yet. */
    pendingOrderId: string | null;
}

/**
 * The rules of one warehouse with their figures, in one statement, so stock
 * received beside this read, from a supplier or another warehouse, is counted
 * once: as inbound or as available.
 * With `itemId`, that item's rule whatever it says; without, the rules in use
 * whose item is running low and has no open proposal, the ones nobody is
 * buying yet first.
 */
async function readFacts(
    db: PrismaTx, ctx: RequestContext, warehouseId: string, itemId: string | null, asOf: Date, limit: number,
): Promise<ReorderFacts[]> {
    const rows = await db.$queryRawUnsafe<ReorderFacts[]>(
        `WITH stock AS (
             SELECT b."itemId", sum(b."onHand" - b."reserved") AS available
               FROM "ErpStockBalance" b
               JOIN "ErpBin" n ON n."tenantId" = b."tenantId" AND n."id" = b."binId" AND n."binUse" = 'STORAGE'
               LEFT JOIN "ErpStockLot" l ON l."tenantId" = b."tenantId" AND l."id" = b."lotId"
              WHERE b."tenantId" = $1 AND b."warehouseId" = $2 AND ($3::text IS NULL OR b."itemId" = $3)
                AND NOT coalesce(l."expiryDay" < $4::date, false)
              GROUP BY b."itemId"
         ), ordered AS (
             SELECT l."itemId", sum(greatest(l."baseQuantity" - (l."receivedQuantity" - l."returnedQuantity"), 0)) AS inbound
               FROM "ErpPurchaseOrder" o
               JOIN "ErpPurchaseOrderLine" l ON l."tenantId" = o."tenantId" AND l."orderId" = o."id" AND l."revision" = o."revision"
              WHERE o."tenantId" = $1 AND o."warehouseId" = $2 AND o."status" IN ('APPROVED', 'PARTIALLY_RECEIVED')
                AND ($3::text IS NULL OR l."itemId" = $3)
              GROUP BY l."itemId"
         ), transit AS (
             SELECT l."itemId", sum(l."sent" - l."received" - coalesce(e.missing, 0)) AS units
               FROM "ErpStockTransfer" t
               JOIN "ErpStockTransferLine" l ON l."tenantId" = t."tenantId" AND l."transferId" = t."id"
               LEFT JOIN LATERAL (
                    SELECT sum(x."quantity") AS missing FROM "ErpStockException" x
                     WHERE x."tenantId" = l."tenantId" AND x."transferLineId" = l."id" AND x."state" = 'OPEN') e ON true
              WHERE t."tenantId" = $1 AND t."toWarehouseId" = $2 AND t."status" IN ('IN_TRANSIT', 'PARTIALLY_RECEIVED')
                AND ($3::text IS NULL OR l."itemId" = $3) AND NOT coalesce(l."expiryDay" < $4::date, false)
              GROUP BY l."itemId"
         ), pending AS (
             SELECT p."itemId", min(o."id") AS "orderId"
               FROM "ErpReorderProposal" p
               JOIN "ErpPurchaseOrder" o ON o."tenantId" = p."tenantId" AND o."id" = p."purchaseOrderId"
                AND o."warehouseId" = p."warehouseId" AND o."status" IN ('DRAFT', 'SUBMITTED')
               JOIN "ErpPurchaseOrderLine" l ON l."tenantId" = o."tenantId" AND l."orderId" = o."id"
                AND l."revision" = o."revision" AND l."itemId" = p."itemId"
              WHERE p."tenantId" = $1 AND p."warehouseId" = $2 AND p."status" = 'ORDERED'
              GROUP BY p."itemId"
         )
         SELECT r."id" AS "ruleId", r."active", r."itemId", i."sku" AS "itemSku", i."status" = 'ACTIVE' AS "itemActive",
                r."supplierId", s."status" = 'ACTIVE' AS "supplierActive",
                r."reorderPoint"::text AS "reorderPoint", r."reorderQuantity"::text AS "reorderQuantity",
                coalesce(k.available, 0)::text AS "available", (coalesce(d.inbound, 0) + coalesce(v.units, 0))::text AS "inbound",
                coalesce(v.units, 0)::text AS "inTransit",
                bu."quantityDecimals" AS "baseDecimals",
                t."purchaseUnitId" AS "unitId", pu."unitCode", pu."quantityDecimals" AS "unitDecimals", pu."active" AS "unitActive",
                t."minQuantity", t."leadTimeDays", t."currency",
                CASE WHEN t."purchaseUnitId" = i."unitId" THEN 1 ELSE c."numerator" END AS "numerator",
                CASE WHEN t."purchaseUnitId" = i."unitId" THEN 1 ELSE c."denominator" END AS "denominator",
                w."orderId" AS "pendingOrderId"
           FROM "ErpReorderRule" r
           JOIN "ErpItem" i ON i."tenantId" = r."tenantId" AND i."id" = r."itemId"
           JOIN "ErpUnit" bu ON bu."tenantId" = i."tenantId" AND bu."id" = i."unitId"
           JOIN "ErpSupplier" s ON s."tenantId" = r."tenantId" AND s."id" = r."supplierId"
           LEFT JOIN stock k ON k."itemId" = r."itemId"
           LEFT JOIN ordered d ON d."itemId" = r."itemId"
           LEFT JOIN transit v ON v."itemId" = r."itemId"
           LEFT JOIN pending w ON w."itemId" = r."itemId"
           LEFT JOIN "ErpSupplierItemTerm" t ON t."tenantId" = r."tenantId" AND t."supplierId" = r."supplierId"
            AND t."itemId" = r."itemId" AND t."active"
           LEFT JOIN "ErpUnit" pu ON pu."tenantId" = t."tenantId" AND pu."id" = t."purchaseUnitId"
           LEFT JOIN "ErpItemUnitConversion" c ON c."tenantId" = t."tenantId" AND c."itemId" = t."itemId"
            AND c."unitId" = t."purchaseUnitId" AND c."active"
          WHERE r."tenantId" = $1 AND r."warehouseId" = $2
            AND CASE WHEN $3::text IS NOT NULL THEN r."itemId" = $3
                ELSE r."active" AND coalesce(k.available, 0) + coalesce(d.inbound, 0) + coalesce(v.units, 0) <= r."reorderPoint"
                     AND NOT EXISTS (SELECT 1 FROM "ErpReorderProposal" p WHERE p."tenantId" = r."tenantId"
                                        AND p."warehouseId" = r."warehouseId" AND p."itemId" = r."itemId" AND p."status" = 'OPEN') END
          ORDER BY (w."orderId" IS NOT NULL), i."sku", r."id"
          LIMIT $5`,
        ctx.tenantId, warehouseId, itemId, stockDayOf(asOf), limit,
    );
    return rows.map((r) => ({
        ...r, reorderPoint: text(r.reorderPoint), reorderQuantity: text(r.reorderQuantity),
        available: text(r.available), inbound: text(r.inbound), inTransit: text(r.inTransit),
    }));
}

/** Why an item running low gets no proposal; each is a person's to put right. */
export type ErpReorderSkipCode = 'ORDER_PENDING' | 'ITEM_ARCHIVED' | 'SUPPLIER_INACTIVE' | 'NO_TERMS' | 'UNIT_NOT_ORDERABLE' | 'QUANTITY_TOO_LARGE';

interface Suggestion extends ReorderQuantity {
    unitId: string;
    unitCode: string;
    currency: string;
    leadTimeDays: number;
}

/** What these facts suggest buying, or why nothing can be suggested. */
function suggestionFor(f: ReorderFacts): { suggestion: Suggestion } | { skip: ErpReorderSkipCode } {
    if (!f.itemActive) return { skip: 'ITEM_ARCHIVED' };
    if (!f.supplierActive) return { skip: 'SUPPLIER_INACTIVE' };
    if (f.unitId === null || f.unitCode === null || f.minQuantity === null || f.currency === null) return { skip: 'NO_TERMS' };
    if (!f.unitActive || f.numerator === null || f.denominator === null) return { skip: 'UNIT_NOT_ORDERABLE' };
    const quantity = reorderQuantityFor(f.reorderQuantity, {
        ratio: { numerator: f.numerator, denominator: f.denominator },
        unitDecimals: f.unitDecimals ?? 0, baseDecimals: f.baseDecimals, minQuantity: f.minQuantity,
    });
    if (!quantity) return { skip: 'QUANTITY_TOO_LARGE' };
    return { suggestion: { ...quantity, unitId: f.unitId, unitCode: f.unitCode, currency: f.currency, leadTimeDays: f.leadTimeDays ?? 0 } };
}

/** The figures a caller is shown when what a proposal said no longer holds. */
function currentFigures(f: ReorderFacts, asOf: Date) {
    const planned = suggestionFor(f);
    return {
        asOf: asOf.toISOString(), ruleActive: f.active, reorderPoint: f.reorderPoint, reorderQuantity: f.reorderQuantity,
        available: f.available, inbound: f.inbound, inTransit: f.inTransit, needed: f.active && reorderNeeded(f, f),
        suggestedQuantity: 'suggestion' in planned ? planned.suggestion.baseQuantity : null,
    };
}

/** Whether ERP's own figures of the warehouse hold now, or a refusal that says why not. */
async function assertWarehouseFigures(db: PrismaTx, ctx: RequestContext, warehouseId: string): Promise<void> {
    const warehouse = await db.erpWarehouse.findFirst({ where: { tenantId: ctx.tenantId, id: warehouseId }, select: { status: true } });
    if (!warehouse) throw notFound('Warehouse not found.');
    if (warehouse.status === 'FROZEN') {
        throw new ConflictError('The warehouse is frozen, so its stock figures are not used for buying.', { reason: 'ERP_WAREHOUSE_FROZEN' });
    }
    if (warehouse.status !== 'ACTIVE') throw new ConflictError('The warehouse is archived.', { reason: 'ERP_WAREHOUSE_ARCHIVED' });
    const window = await readOpenStockWindowInTx(db, ctx, warehouseId);
    if (window?.writer !== 'ERP') {
        throw new ConflictError('Another system keeps the stock of this warehouse.', { reason: 'ERP_STOCK_WRITER_EXTERNAL' });
    }
}

// ─── Asking ───────────────────────────────────────────────────────────────

export interface ErpReorderSkip {
    itemId: string;
    itemSku: string;
    code: ErpReorderSkipCode;
    purchaseOrderId: string | null;
}

/**
 * Ask a warehouse what it is running low on. Every item at or below its
 * reorder point gets one open proposal and its buyer one task; an item with an
 * open proposal keeps it. The buyer is the person who asks, or a named one who
 * may purchase. Asking twice writes nothing new.
 */
export async function requestErpReorderProposals(ctx: RequestContext, input: { warehouseId: string; buyerUserId?: string | null }) {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpReorderProposal');
    const { warehouseId } = input;
    if (!isErpRecordId(warehouseId)) throw notFound('Warehouse not found.');
    const buyerUserId = input.buyerUserId ?? ctx.userId;
    const result = await runStockTx(ctx, async (db) => {
        // A freeze or a hand-back waits for this, or this for it.
        await lockStockInTx(db, ctx, { warehouseIds: [warehouseId], itemIds: [] });
        await assertWarehouseFigures(db, ctx, warehouseId);
        if (buyerUserId !== ctx.userId) {
            const ineligible = badRequest('Choose a buyer who may purchase.', { reason: 'ERP_REORDER_BUYER_INELIGIBLE', field: 'buyerUserId' });
            if (!isErpRecordId(buyerUserId) || !(await memberHoldsErpInventoryKeyInTx(db, ctx, buyerUserId, 'purchasing'))) throw ineligible;
            await assertSeatsInTx(db, ctx, 'ERP', [buyerUserId], ineligible);
        }
        // One request at a time writes proposals, so the open ones and the next number are settled.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-reorder-number:${ctx.tenantId}`);
        const asOf = new Date();
        const due = await readFacts(db, ctx, warehouseId, null, asOf, NEED_READ_MAX + 1);
        const looked = due.slice(0, NEED_READ_MAX);
        const skipped: ErpReorderSkip[] = [];
        const wanted: Array<{ facts: ReorderFacts; suggestion: Suggestion }> = [];
        for (const facts of looked) {
            const skip = (code: ErpReorderSkipCode) => skipped.push({ itemId: facts.itemId, itemSku: facts.itemSku, code, purchaseOrderId: facts.pendingOrderId });
            if (facts.pendingOrderId) {
                skip('ORDER_PENDING');
                continue;
            }
            const planned = suggestionFor(facts);
            if ('skip' in planned) skip(planned.skip);
            else wanted.push({ facts, suggestion: planned.suggestion });
        }
        const writing = wanted.slice(0, ERP_REORDER_CREATE_MAX);
        if (writing.length > 0) await writeProposals(db, ctx, { warehouseId, buyerUserId, asOf, writing });
        const open = await db.erpReorderProposal.findMany({
            where: { tenantId: ctx.tenantId, warehouseId, status: 'OPEN' },
            orderBy: { proposalNumber: 'desc' }, take: 100, select: proposalSelect,
        });
        return {
            warehouseId, asOf: asOf.toISOString(), created: writing.length, proposals: open.map(proposalView), skipped,
            /** More items are due than one request writes: ask again. */
            more: wanted.length > writing.length || due.length > looked.length,
        };
    });
    if (result.created > 0) await moduleTasksChanged(ctx);
    return result;
}

async function writeProposals(
    db: PrismaTx, ctx: RequestContext,
    input: { warehouseId: string; buyerUserId: string; asOf: Date; writing: Array<{ facts: ReorderFacts; suggestion: Suggestion }> },
): Promise<void> {
    const last = await db.erpReorderProposal.aggregate({ where: { tenantId: ctx.tenantId }, _max: { proposalNumber: true } });
    const t = await workspaceTranslator(await readWorkspaceLocale(db, ctx.tenantId), 'workspaceText.erpReorderProposal');
    const tomorrow = addDays(stockDayOf(input.asOf), 1);
    let proposalNumber = last._max.proposalNumber ?? 0;
    for (const { facts, suggestion } of input.writing) {
        proposalNumber += 1;
        const id = randomUUID();
        const { task } = await createModuleTaskInTx(db, ctx, 'ERP', {
            title: t('title', { proposal: reorderProposalLabel(proposalNumber), item: facts.itemSku }),
            assigneeUserId: input.buyerUserId,
            deadline: { kind: 'DATE', on: tomorrow, timeZone: ERP_DEFAULT_TIME_ZONE },
            links: [{ entityType: 'REORDER_PROPOSAL', entityId: id }],
            createKey: `erp:reorder-proposal:${id}`,
            createFingerprint: moduleTaskFingerprint([id, input.buyerUserId, facts.itemId, suggestion.baseQuantity]),
            auditEvent: 'erp_reorder_proposed',
        });
        await db.erpReorderProposal.create({
            data: {
                id, tenantId: ctx.tenantId, proposalNumber, warehouseId: input.warehouseId, itemId: facts.itemId,
                supplierId: facts.supplierId, ruleId: facts.ruleId,
                reorderPoint: facts.reorderPoint, reorderQuantity: facts.reorderQuantity,
                availableQuantity: facts.available, inboundQuantity: facts.inbound, figuresAt: input.asOf,
                suggestedQuantity: suggestion.baseQuantity, orderUnitId: suggestion.unitId, orderUnitCode: suggestion.unitCode,
                orderQuantityText: suggestion.orderQuantity, taskId: task.id, requestedByUserId: ctx.userId,
            },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_REORDER_PROPOSED', entityType: 'ErpReorderProposal', entityId: id,
            detailsJson: {
                category: 'custom', event: 'erp_reorder_proposed', proposalNumber, warehouseId: input.warehouseId, itemId: facts.itemId,
                supplierId: facts.supplierId, ruleId: facts.ruleId, reorderPoint: facts.reorderPoint, available: facts.available,
                inbound: facts.inbound, inTransit: facts.inTransit, suggestedQuantity: suggestion.baseQuantity, targetUserId: input.buyerUserId, taskId: task.id,
            },
        });
    }
}

// ─── Deciding ─────────────────────────────────────────────────────────────

/** Lock a proposal row until the end of the transaction, and read it. */
async function lockProposal(db: PrismaTx, ctx: RequestContext, proposalId: string): Promise<ProposalRow> {
    await db.$queryRawUnsafe('SELECT "id" FROM "ErpReorderProposal" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, proposalId);
    return readProposal(db, ctx, proposalId);
}

function alreadyDismissed(row: ProposalRow): ConflictError {
    return new ConflictError('The proposal was dismissed.', { reason: 'ERP_REORDER_PROPOSAL_DISMISSED', latest: proposalView(row) });
}

async function decide(
    db: PrismaTx, ctx: RequestContext, row: ProposalRow, data: Prisma.ErpReorderProposalUncheckedUpdateManyInput,
): Promise<ErpReorderProposalView> {
    const moved = await db.erpReorderProposal.updateMany({
        where: { tenantId: ctx.tenantId, id: row.id, status: 'OPEN', version: row.version },
        data: { ...data, decidedByUserId: ctx.userId, decidedAt: new Date(), version: { increment: 1 } },
    });
    const latest = proposalView(await readProposal(db, ctx, row.id));
    if (moved.count !== 1) throw erpStaleVersion('reorder proposal', latest);
    return latest;
}

/** Dismiss a proposal, with a reason from the list. A later request may suggest the item again. */
export async function dismissErpReorderProposal(
    ctx: RequestContext, proposalId: string, input: { expectedVersion: number; dismissCode: string },
): Promise<ErpReorderProposalView> {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpReorderProposal', proposalId);
    if (!(ERP_REORDER_DISMISS_CODES as readonly string[]).includes(input.dismissCode)) {
        throw badRequest('A dismissal gives one of the listed reasons.', { reason: 'ERP_FIELD_INVALID', field: 'dismissCode' });
    }
    const view = await runStockTx(ctx, async (db) => {
        const row = await lockProposal(db, ctx, proposalId);
        if (row.version !== input.expectedVersion || row.status !== 'OPEN') throw erpStaleVersion('reorder proposal', proposalView(row));
        const latest = await decide(db, ctx, row, { status: 'DISMISSED', dismissCode: input.dismissCode });
        await settleErpTaskInTx(db, ctx, row.taskId, 'CANCELED');
        await logEvent(db, ctx, {
            action: 'ERP_REORDER_PROPOSAL_DISMISSED', entityType: 'ErpReorderProposal', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_reorder_proposal_dismissed', proposalNumber: row.proposalNumber,
                warehouseId: row.warehouseId, itemId: row.itemId, dismissCode: input.dismissCode,
            },
        });
        return latest;
    });
    await moduleTasksChanged(ctx);
    return view;
}

/**
 * Turn a proposal into one draft purchase order from the rule's supplier, at
 * the supplier's terms. The stock is read again first. Ordering twice, or two
 * people at once, answers with the one order; it then needs its approval.
 */
export async function orderErpReorderProposal(
    ctx: RequestContext, proposalId: string, input: { expectedVersion: number; expectedDay?: string | null },
): Promise<{ proposal: ErpReorderProposalView; order: ErpPurchaseOrderView; replayed: boolean }> {
    await assertErpInventoryPerson(ctx, 'purchasing', 'ErpReorderProposal', proposalId);
    if (input.expectedDay && !isCalendarDay(input.expectedDay)) {
        throw badRequest('The expected day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'expectedDay' });
    }
    const result = await runStockTx(ctx, async (db) => {
        // The warehouse and item never change, so they may be read before the locks.
        const peek = await readProposal(db, ctx, proposalId);
        await lockStockInTx(db, ctx, { warehouseIds: [peek.warehouseId], itemIds: [peek.itemId] });
        const row = await lockProposal(db, ctx, proposalId);
        if (row.status === 'ORDERED' && row.purchaseOrderId) {
            return { proposal: proposalView(row), order: await purchaseOrderViewInTx(db, ctx, row.purchaseOrderId), replayed: true };
        }
        if (row.status !== 'OPEN') throw alreadyDismissed(row);
        if (row.version !== input.expectedVersion) throw erpStaleVersion('reorder proposal', proposalView(row));
        await assertWarehouseFigures(db, ctx, row.warehouseId);

        const asOf = new Date();
        const [facts] = await readFacts(db, ctx, row.warehouseId, row.itemId, asOf, 1);
        if (!facts) throw notFound('Reorder rule not found.');
        const current = currentFigures(facts, asOf);
        if (!current.needed) {
            throw new ConflictError('The item is no longer running low here. Dismiss the proposal.', { reason: 'ERP_REORDER_NEED_GONE', current });
        }
        const planned = suggestionFor(facts);
        if ('skip' in planned) {
            throw new ConflictError('The item cannot be bought as proposed now. Check the supplier, its terms and the unit.', {
                reason: 'ERP_REORDER_NOT_ORDERABLE', code: planned.skip, current,
            });
        }
        const { suggestion } = planned;
        if (facts.supplierId !== row.supplierId || suggestion.unitId !== row.orderUnitId || suggestion.orderQuantity !== row.orderQuantityText
            || suggestion.baseQuantity !== text(row.suggestedQuantity)) {
            throw new ConflictError('The rule or the supplier’s terms changed, so another quantity is due now. Dismiss the proposal and ask again.', {
                reason: 'ERP_REORDER_SUGGESTION_CHANGED', current,
            });
        }
        const { order } = await draftErpPurchaseOrderInTx(
            db, ctx,
            {
                supplierId: row.supplierId, warehouseId: row.warehouseId, currency: suggestion.currency,
                expectedDay: input.expectedDay ?? addDays(stockDayOf(asOf), suggestion.leadTimeDays),
                lines: [{ itemId: row.itemId, quantity: row.orderQuantityText, unitId: row.orderUnitId }],
            },
            `#reorder-proposal:${row.id}`,
        );
        const proposal = await decide(db, ctx, row, { status: 'ORDERED', purchaseOrderId: order.id });
        await settleErpTaskInTx(db, ctx, row.taskId, 'CLOSED');
        await logEvent(db, ctx, {
            action: 'ERP_REORDER_PROPOSAL_ORDERED', entityType: 'ErpReorderProposal', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_reorder_proposal_ordered', proposalNumber: row.proposalNumber, warehouseId: row.warehouseId,
                itemId: row.itemId, purchaseOrderId: order.id, orderNumber: order.orderNumber, available: facts.available, inbound: facts.inbound,
            },
        });
        return { proposal, order, replayed: false };
    });
    if (!result.replayed) await moduleTasksChanged(ctx);
    return result;
}

// ─── Reading ──────────────────────────────────────────────────────────────

export interface ErpReorderProposalListQuery {
    status?: ErpReorderProposalStatus;
    warehouseId?: string;
    itemId?: string;
    supplierId?: string;
    cursor?: string;
    pageSize?: number;
}

export async function listErpReorderProposals(ctx: RequestContext, query: ErpReorderProposalListQuery = {}) {
    await assertErpInventory(ctx, 'view', 'ErpReorderProposal');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpReorderProposal.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.status ? { status: query.status } : {}),
                ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
                ...(query.itemId ? { itemId: query.itemId } : {}),
                ...(query.supplierId ? { supplierId: query.supplierId } : {}),
            },
            orderBy: { proposalNumber: 'desc' },
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: proposalSelect,
        });
        const page = rows.slice(0, take);
        return { items: page.map(proposalView), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

/**
 * One proposal. An open one carries the figures as they read now beside the
 * ones it was made from; `current` is null once it is decided, and where ERP's
 * figures do not hold (the warehouse is frozen, or another system keeps it).
 */
export async function getErpReorderProposal(ctx: RequestContext, proposalId: string) {
    await assertErpInventory(ctx, 'view', 'ErpReorderProposal', proposalId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readProposal(db, ctx, proposalId);
        const warehouse = await db.erpWarehouse.findFirst({ where: { tenantId: ctx.tenantId, id: row.warehouseId }, select: { status: true } });
        const window = await readOpenStockWindowInTx(db, ctx, row.warehouseId);
        const asOf = new Date();
        const [facts] = row.status === 'OPEN' && warehouse?.status === 'ACTIVE' && window?.writer === 'ERP'
            ? await readFacts(db, ctx, row.warehouseId, row.itemId, asOf, 1)
            : [];
        return { ...proposalView(row), current: facts ? currentFigures(facts, asOf) : null };
    });
}
