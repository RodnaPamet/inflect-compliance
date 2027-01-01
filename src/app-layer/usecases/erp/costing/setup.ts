/**
 * What a company's stock is valued by (Inflect Business P26.1): which
 * warehouses are in its books, the cost classes of its items, and the dated
 * policies that name a method and the accounts.
 *
 * A warehouse joins a company's books once, for good. What is on hand at that
 * moment is an OPENING quantity that waits for a stated cost; what moved
 * before it is never valued. A policy is written by one person and takes
 * effect when another approves it. The account stock is kept on, and the one
 * for goods not billed yet, never change for stock that has been valued, so a
 * balance never sits on an account nothing clears any more.
 *
 * @module usecases/erp/costing/setup
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { EURO_CHANGEOVER_DATE, dateAsDay, dayAsDate } from '@/lib/erp/books';
import { ERP_COST_METHODS, type ErpCostMethod } from '@/lib/erp/costing/contract';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { approvedAloneInTx } from '../close/approver';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { oneOf } from '../tax-support';
import {
    assertCostingAccounts, assertCostingActive, audit, cleanCostingAccount, cleanCostingDay, cleanCostingLabel, COSTING_CLOSED_CODES, dayInZone, lockCostingBook,
    readCostingBook, refuseOwnApproval, runCostingTx, type CostingClosedCode,
} from './support';

const CLASS_CODE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/;
export const COST_CLASSES_MAX = 200;
export const COST_CLASS_ITEMS_MAX = 500;
const POLICY_HISTORY_MAX = 100;

// ─── Warehouses ───────────────────────────────────────────────────────────

const warehouseBookSelect = {
    id: true, warehouseId: true, warehouseCode: true, bookId: true, startAfterNumber: true, openingDay: true, openingCount: true, createdAt: true,
} as const;

function warehouseView(row: Prisma.ErpWarehouseBookGetPayload<{ select: typeof warehouseBookSelect }>) {
    return { ...row, openingDay: dateAsDay(row.openingDay) };
}

/**
 * Put a warehouse in a company's books. Final: its stock is this company's
 * from here on, and what it holds now waits for its opening cost.
 */
export async function assignErpWarehouseBook(ctx: RequestContext, bookId: string, input: { warehouseId: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpWarehouseBook', input.warehouseId);
    if (!isErpRecordId(input.warehouseId)) throw notFound('Warehouse not found.');
    return runCostingTx(ctx, async (db) => {
        const book = await lockCostingBook(db, ctx, bookId);
        const already = await db.erpWarehouseBook.findFirst({ where: { tenantId: ctx.tenantId, warehouseId: input.warehouseId }, select: warehouseBookSelect });
        if (already?.bookId === book.id) return { ...warehouseView(already), replayed: true };
        if (already) throw new ConflictError('This warehouse is in the books of another company.', { reason: 'ERP_COST_WAREHOUSE_TAKEN', bookId: already.bookId });
        assertCostingActive();
        // Every movement under way in the warehouse lands before this reads what it holds.
        const [warehouse] = await db.$queryRawUnsafe<{ warehouseCode: string }[]>(
            'SELECT "warehouseCode" FROM "ErpWarehouse" WHERE "tenantId" = $1 AND "id" = $2 FOR NO KEY UPDATE', ctx.tenantId, input.warehouseId,
        );
        if (!warehouse) throw notFound('Warehouse not found.');
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-stock-number:${ctx.tenantId}`);
        const last = await db.erpStockMovement.aggregate({ where: { tenantId: ctx.tenantId }, _max: { movementNumber: true } });
        const openingDay = dayInZone(new Date(), book.timeZone);
        const state = await db.erpCostingState.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id }, select: { id: true } });
        if (!state) await db.erpCostingState.create({ data: { tenantId: ctx.tenantId, bookId: book.id } });
        const [{ count: openingCount }] = await db.$queryRawUnsafe<{ count: number }[]>(
            'SELECT COUNT(*)::int AS "count" FROM (SELECT 1 FROM "ErpStockBalance" WHERE "tenantId" = $1 AND "warehouseId" = $2 GROUP BY "itemId" HAVING SUM("onHand") > 0) AS held',
            ctx.tenantId, input.warehouseId,
        );
        const row = await db.erpWarehouseBook.create({
            data: {
                tenantId: ctx.tenantId, warehouseId: input.warehouseId, warehouseCode: warehouse.warehouseCode, bookId: book.id,
                startAfterNumber: last._max.movementNumber ?? 0, openingDay: dayAsDate(openingDay), openingCount, assignedByUserId: ctx.userId as string,
            },
            select: warehouseBookSelect,
        });
        await db.$executeRawUnsafe(
            `INSERT INTO "ErpCostHold" ("id", "tenantId", "bookId", "warehouseId", "itemId", "movementNumber", "lineNo", "quantity", "occurredDay", "holdCode")
             SELECT 'c' || substr(md5($1 || $2 || b."itemId"), 1, 24), $1, $3, $2, b."itemId", 0, (row_number() OVER (ORDER BY b."itemId"))::int, SUM(b."onHand"), $4::date, 'OPENING_COST'
               FROM "ErpStockBalance" b WHERE b."tenantId" = $1 AND b."warehouseId" = $2 GROUP BY b."itemId" HAVING SUM(b."onHand") > 0`,
            ctx.tenantId, input.warehouseId, book.id, openingDay,
        );
        await logEvent(db, ctx, {
            action: 'ERP_WAREHOUSE_BOOK_ASSIGNED', entityType: 'ErpWarehouseBook', entityId: row.id,
            detailsJson: audit('erp_warehouse_book_assigned', { bookId: book.id, warehouseId: row.warehouseId, startAfterNumber: row.startAfterNumber, openingDay, openingCount }),
        });
        return { ...warehouseView(row), replayed: false };
    });
}

// ─── Cost classes ─────────────────────────────────────────────────────────

const classSelect = { id: true, code: true, label: true, active: true, version: true } as const;

export async function createErpCostClass(ctx: RequestContext, input: { code: string; label: string }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCostClass');
    const code = typeof input.code === 'string' ? input.code.trim().toUpperCase() : '';
    if (!CLASS_CODE.test(code)) throw badRequest('A class code is 1 to 32 capitals, digits, - or _.', { reason: 'ERP_FIELD_INVALID', field: 'code' });
    const label = cleanCostingLabel(input.label);
    return runCostingTx(ctx, async (db) => {
        await lockClasses(db, ctx);
        const existing = await db.erpCostClass.findFirst({ where: { tenantId: ctx.tenantId, code }, select: classSelect });
        if (existing) {
            if (existing.label === label) return { ...existing, replayed: true };
            throw new ConflictError('A cost class with this code exists already.', { reason: 'ERP_COST_CLASS_TAKEN', classId: existing.id });
        }
        if ((await db.erpCostClass.count({ where: { tenantId: ctx.tenantId } })) >= COST_CLASSES_MAX) {
            throw new ConflictError('This workspace has as many cost classes as it may keep.', { reason: 'ERP_COST_CLASS_LIMIT' });
        }
        const row = await db.erpCostClass.create({ data: { tenantId: ctx.tenantId, code, label, createdByUserId: ctx.userId as string }, select: classSelect });
        await logEvent(db, ctx, { action: 'ERP_COST_CLASS_CREATED', entityType: 'ErpCostClass', entityId: row.id, detailsJson: audit('erp_cost_class_created', { code }) });
        return { ...row, replayed: false };
    });
}

export async function updateErpCostClass(ctx: RequestContext, classId: string, change: { expectedVersion: number; label?: string; active?: boolean }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCostClass', classId);
    if (!isErpRecordId(classId)) throw notFound('Cost class not found.');
    return runCostingTx(ctx, async (db) => {
        await lockClasses(db, ctx);
        const row = await db.erpCostClass.findFirst({ where: { id: classId, tenantId: ctx.tenantId }, select: classSelect });
        if (!row) throw notFound('Cost class not found.');
        const next = { label: change.label === undefined ? row.label : cleanCostingLabel(change.label), active: change.active ?? row.active };
        const same = next.label === row.label && next.active === row.active;
        if (same && (row.version === change.expectedVersion || row.version === change.expectedVersion + 1)) return { ...row, replayed: true };
        if (row.version !== change.expectedVersion) throw erpStaleVersion('cost class', row);
        const saved = await db.erpCostClass.update({ where: { id: row.id }, data: { ...next, version: row.version + 1 }, select: classSelect });
        await logEvent(db, ctx, { action: 'ERP_COST_CLASS_CHANGED', entityType: 'ErpCostClass', entityId: row.id, detailsJson: audit('erp_cost_class_changed', { code: row.code, active: saved.active, version: saved.version }) });
        return { ...saved, replayed: false };
    });
}

async function lockClasses(db: PrismaTx, ctx: RequestContext): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-cost-class:${ctx.tenantId}`);
}

/** Give up to 500 items a cost class. An item keeps its class once it has been valued. */
export async function assignErpItemCostClass(ctx: RequestContext, classId: string, input: { itemIds: readonly string[] }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCostClass', classId);
    const itemIds = [...new Set(input.itemIds)].sort();
    if (!isErpRecordId(classId)) throw notFound('Cost class not found.');
    if (itemIds.length < 1 || itemIds.length > COST_CLASS_ITEMS_MAX || !itemIds.every(isErpRecordId)) {
        throw badRequest('Name 1 to 500 items.', { reason: 'ERP_FIELD_INVALID', field: 'itemIds' });
    }
    return runCostingTx(ctx, async (db) => {
        await lockClasses(db, ctx);
        const cls = await db.erpCostClass.findFirst({ where: { id: classId, tenantId: ctx.tenantId }, select: classSelect });
        if (!cls) throw notFound('Cost class not found.');
        if (!cls.active) throw new ConflictError('This cost class takes no more items.', { reason: 'ERP_COST_CLASS_INACTIVE' });
        const items = await db.erpItem.findMany({ where: { tenantId: ctx.tenantId, id: { in: itemIds } }, select: { id: true, itemKind: true }, take: itemIds.length });
        if (items.length !== itemIds.length) throw notFound('Item not found.');
        if (items.some((i) => i.itemKind !== 'GOODS')) throw badRequest('Only goods are kept in stock.', { reason: 'ERP_ITEM_NOT_GOODS', field: 'itemIds' });
        const held = await db.erpItemCostClass.findMany({ where: { tenantId: ctx.tenantId, itemId: { in: itemIds } }, select: { id: true, itemId: true, costClassId: true, version: true }, take: itemIds.length });
        const byItem = new Map(held.map((h) => [h.itemId, h]));
        const fresh = itemIds.filter((id) => !byItem.has(id));
        const moved = held.filter((h) => h.costClassId !== cls.id);
        if (fresh.length > 0) {
            await db.erpItemCostClass.createMany({ data: fresh.map((itemId) => ({ tenantId: ctx.tenantId, itemId, costClassId: cls.id, assignedByUserId: ctx.userId as string })) });
        }
        if (moved.length > 0) {
            await db.erpItemCostClass.updateMany({
                where: { tenantId: ctx.tenantId, id: { in: moved.map((m) => m.id) } }, data: { costClassId: cls.id, assignedByUserId: ctx.userId as string, version: { increment: 1 } },
            });
        }
        if (fresh.length + moved.length > 0) {
            await logEvent(db, ctx, { action: 'ERP_COST_CLASS_ASSIGNED', entityType: 'ErpCostClass', entityId: cls.id, detailsJson: audit('erp_cost_class_assigned', { code: cls.code, added: fresh.length, moved: moved.length }) });
        }
        return { classId: cls.id, added: fresh.length, moved: moved.length };
    });
}

// ─── Policies ─────────────────────────────────────────────────────────────

const policySelect = {
    id: true, bookId: true, costClassId: true, revision: true, effectiveFrom: true, costMethod: true, inventoryAccount: true, costOfSalesAccount: true, receivedAccount: true,
    gainAccount: true, lossAccount: true, writeDownAccount: true, contentHash: true, policyStatus: true, preparedByUserId: true, decidedByUserId: true, decidedAt: true,
    approvedAlone: true, closedCode: true, version: true, createdAt: true,
} satisfies Prisma.ErpCostPolicySelect;
type PolicyRow = Prisma.ErpCostPolicyGetPayload<{ select: typeof policySelect }>;

export const COST_POLICY_ACCOUNTS = ['inventoryAccount', 'costOfSalesAccount', 'receivedAccount', 'gainAccount', 'lossAccount', 'writeDownAccount'] as const;

export interface ErpCostPolicyInput extends Record<(typeof COST_POLICY_ACCOUNTS)[number], string> {
    commandId: string;
    /** Left out: every item no class policy names. */
    costClassId?: string | null;
    effectiveFrom: string;
    costMethod: ErpCostMethod;
}

function policyView(row: PolicyRow, ctx: RequestContext) {
    return {
        ...row, effectiveFrom: dateAsDay(row.effectiveFrom),
        can: { decide: row.policyStatus === 'PREPARED' && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') },
    };
}

/** Write a policy down for approval. Nothing is valued by it until somebody else approves it. */
export async function prepareErpCostPolicy(ctx: RequestContext, bookId: string, input: ErpCostPolicyInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCostPolicy', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const costClassId = input.costClassId ?? null;
    const effectiveFrom = cleanCostingDay(input.effectiveFrom, 'effectiveFrom');
    if (effectiveFrom < EURO_CHANGEOVER_DATE) throw badRequest('Stock is valued in euro, from January 2026.', { reason: 'ERP_COST_BEFORE_EURO', field: 'effectiveFrom' });
    const costMethod = oneOf(input.costMethod, ERP_COST_METHODS, 'costMethod');
    const accounts = Object.fromEntries(COST_POLICY_ACCOUNTS.map((f) => [f, cleanCostingAccount(input[f], f)])) as Record<(typeof COST_POLICY_ACCOUNTS)[number], string>;
    if (COST_POLICY_ACCOUNTS.some((f) => f !== 'receivedAccount' && accounts[f] === accounts.receivedAccount)) {
        throw badRequest('Goods not billed yet have an account of their own.', { reason: 'ERP_COST_ACCOUNTS_MIXED', field: 'receivedAccount' });
    }
    const content = { bookId, costClassId, effectiveFrom, costMethod, ...accounts };
    const contentHash = contentHashOf(content);
    return runCostingTx(ctx, async (db) => {
        const book = await lockCostingBook(db, ctx, bookId);
        const earlier = await db.erpCostPolicy.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { ...policySelect, commandHash: true } });
        const commandHash = erpFingerprint({ ...content, by: ctx.userId });
        if (earlier) {
            const { commandHash: stored, ...row } = earlier;
            if (stored !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...policyView(row, ctx), replayed: true };
        }
        if (costClassId !== null) {
            const cls = isErpRecordId(costClassId) ? await db.erpCostClass.findFirst({ where: { id: costClassId, tenantId: ctx.tenantId }, select: { id: true } }) : null;
            if (!cls) throw notFound('Cost class not found.');
        }
        await assertCostingAccounts(db, ctx, book.id, COST_POLICY_ACCOUNTS.map((field) => ({ field, code: accounts[field], ...(field === 'inventoryAccount' ? { keeps: 'INVENTORY' as const } : {}) })));
        const last = await db.erpCostPolicy.aggregate({ where: { tenantId: ctx.tenantId, bookId: book.id }, _max: { revision: true } });
        const row = await db.erpCostPolicy.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, costClassId, revision: (last._max.revision ?? 0) + 1, effectiveFrom: dayAsDate(effectiveFrom), costMethod, ...accounts,
                contentHash, preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: policySelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_COST_POLICY_PREPARED', entityType: 'ErpCostPolicy', entityId: row.id,
            detailsJson: audit('erp_cost_policy_prepared', { bookId: book.id, revision: row.revision, costClassId, effectiveFrom, costMethod, ...accounts, contentHash }),
        });
        return { ...policyView(row, ctx), replayed: false };
    });
}

/** The pools a policy of class $3 is for: that class, or with none the items no approved class policy covers. */
const GOVERNED_POOLS = `CASE WHEN $3::text IS NOT NULL
    THEN EXISTS (SELECT 1 FROM "ErpItemCostClass" k WHERE k."tenantId" = p."tenantId" AND k."itemId" = p."itemId" AND k."costClassId" = $3)
    ELSE NOT EXISTS (SELECT 1 FROM "ErpItemCostClass" k JOIN "ErpCostPolicy" q ON q."tenantId" = k."tenantId" AND q."bookId" = p."bookId"
                       AND q."costClassId" = k."costClassId" AND q."policyStatus" = 'APPROVED' WHERE k."tenantId" = p."tenantId" AND k."itemId" = p."itemId")
    END`;

/** Valued stock this policy would move to another stock account or another account for goods not billed. */
async function movesValuedAccounts(db: PrismaTx, ctx: RequestContext, row: PolicyRow): Promise<boolean> {
    const [{ moves }] = await db.$queryRawUnsafe<{ moves: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM "ErpValuePool" p JOIN "ErpCostPolicy" c ON c."tenantId" = p."tenantId" AND c."id" = p."policyId"
             WHERE p."tenantId" = $1 AND p."bookId" = $2 AND (c."inventoryAccount" <> $4 OR c."receivedAccount" <> $5) AND ${GOVERNED_POOLS}) AS "moves"`,
        ctx.tenantId, row.bookId, row.costClassId, row.inventoryAccount, row.receivedAccount,
    );
    return moves;
}

/** The last day a value was booked on for the goods this policy is for. */
async function lastValuedDay(db: PrismaTx, ctx: RequestContext, row: PolicyRow): Promise<string | null> {
    const [{ day }] = await db.$queryRawUnsafe<{ day: Date | null }[]>(
        `SELECT MAX(p."lastEntryDay") AS "day" FROM "ErpValuePool" p WHERE p."tenantId" = $1 AND p."bookId" = $2 AND ${GOVERNED_POOLS}`,
        ctx.tenantId, row.bookId, row.costClassId,
    );
    return day ? dateAsDay(day) : null;
}

export async function approveErpCostPolicy(ctx: RequestContext, policyId: string, input: { expectedVersion: number; contentHash: string }) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCostPolicy', policyId);
    const outcome = await decidePolicy(ctx, policyId, input.expectedVersion, 'APPROVED', async (db, row) => {
        if (row.contentHash !== input.contentHash) throw new ConflictError('This is not the content you read.', { reason: 'ERP_CONTENT_CHANGED' });
        assertCostingActive();
        const alone = await approvedAloneInTx(db, ctx, row.bookId, row.preparedByUserId);
        if (alone === null) return null;
        await assertCostingAccounts(db, ctx, row.bookId, COST_POLICY_ACCOUNTS.map((field) => ({ field, code: row[field], ...(field === 'inventoryAccount' ? { keeps: 'INVENTORY' as const } : {}) })));
        const day = dateAsDay(row.effectiveFrom);
        const inForce = await db.erpCostPolicy.findFirst({
            where: { tenantId: ctx.tenantId, bookId: row.bookId, costClassId: row.costClassId, policyStatus: 'APPROVED' }, select: { effectiveFrom: true, revision: true },
            orderBy: [{ effectiveFrom: 'desc' }, { revision: 'desc' }],
        });
        const valued = await lastValuedDay(db, ctx, row);
        if (valued !== null) {
            // A policy never reaches back: what was valued stays as it was.
            if (day <= valued) throw new ConflictError('Stock has been valued up to that day already. Let the policy start later.', { reason: 'ERP_COST_POLICY_TOO_EARLY', day: valued });
            if (await movesValuedAccounts(db, ctx, row)) {
                throw new ConflictError('Stock that has been valued keeps its accounts for stock and for goods not billed.', { reason: 'ERP_COST_POLICY_ACCOUNT_KEPT' });
            }
        }
        if (inForce && (inForce.revision > row.revision || dateAsDay(inForce.effectiveFrom) >= day)) {
            throw new ConflictError('A later policy is in force already.', { reason: 'ERP_COST_POLICY_SUPERSEDED', revision: inForce.revision });
        }
        return { approvedAlone: alone };
    });
    if (outcome === null) return refuseOwnApproval(ctx, 'ErpCostPolicy', policyId);
    return outcome;
}

export async function rejectErpCostPolicy(ctx: RequestContext, policyId: string, input: { expectedVersion: number; closedCode: CostingClosedCode }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpCostPolicy', policyId);
    const closedCode = oneOf(input.closedCode, COSTING_CLOSED_CODES, 'closedCode');
    return decidePolicy(ctx, policyId, input.expectedVersion, 'REJECTED', async () => ({ closedCode }));
}

async function decidePolicy(
    ctx: RequestContext, policyId: string, expectedVersion: number, to: 'APPROVED' | 'REJECTED',
    decide: (db: PrismaTx, row: PolicyRow) => Promise<{ approvedAlone?: boolean; closedCode?: string } | null>,
) {
    if (!isErpRecordId(policyId)) throw notFound('Cost policy not found.');
    return runCostingTx(ctx, async (db) => {
        const where = { id: policyId, tenantId: ctx.tenantId };
        const found = await db.erpCostPolicy.findFirst({ where, select: { bookId: true } });
        if (!found) throw notFound('Cost policy not found.');
        await lockCostingBook(db, ctx, found.bookId);
        const row = await db.erpCostPolicy.findFirst({ where, select: policySelect });
        if (!row) throw notFound('Cost policy not found.');
        if (row.policyStatus === to && row.decidedByUserId === ctx.userId && row.version === expectedVersion + 1) return { ...policyView(row, ctx), replayed: true };
        if (row.version !== expectedVersion) throw erpStaleVersion('cost policy', policyView(row, ctx));
        if (row.policyStatus !== 'PREPARED') throw new ConflictError('This was decided already.', { reason: 'ERP_COST_DECIDED' });
        const decision = await decide(db, row);
        if (decision === null) return null;
        const saved = await db.erpCostPolicy.update({
            where: { id: row.id }, data: { ...decision, policyStatus: to, decidedByUserId: ctx.userId, decidedAt: new Date(), version: row.version + 1 }, select: policySelect,
        });
        await logEvent(db, ctx, {
            action: to === 'APPROVED' ? 'ERP_COST_POLICY_APPROVED' : 'ERP_COST_POLICY_REJECTED', entityType: 'ErpCostPolicy', entityId: row.id,
            detailsJson: audit(to === 'APPROVED' ? 'erp_cost_policy_approved' : 'erp_cost_policy_rejected', { bookId: row.bookId, revision: row.revision, contentHash: row.contentHash, ...decision }),
        });
        return { ...policyView(saved, ctx), replayed: false };
    });
}

/** Everything a book's stock is valued by. */
export async function getErpCostingSetup(ctx: RequestContext, bookId: string) {
    await assertErp(ctx, 'view', 'ErpCostPolicy', bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readCostingBook(db, ctx, bookId);
        const warehouses = await db.erpWarehouseBook.findMany({ where: { tenantId: ctx.tenantId, bookId: book.id }, select: warehouseBookSelect, orderBy: { warehouseCode: 'asc' }, take: 500 });
        const taken = await db.erpWarehouseBook.findMany({ where: { tenantId: ctx.tenantId }, select: { warehouseId: true }, take: 2000 });
        const free = await db.erpWarehouse.findMany({
            where: { tenantId: ctx.tenantId, id: { notIn: taken.map((t) => t.warehouseId) } }, select: { id: true, warehouseCode: true, warehouseLabel: true, status: true },
            orderBy: { warehouseCode: 'asc' }, take: 500,
        });
        const classes = await db.erpCostClass.findMany({ where: { tenantId: ctx.tenantId }, select: classSelect, orderBy: { code: 'asc' }, take: COST_CLASSES_MAX });
        const counts = await db.erpItemCostClass.groupBy({ by: ['costClassId'], where: { tenantId: ctx.tenantId }, _count: { _all: true } });
        const policies = await db.erpCostPolicy.findMany({ where: { tenantId: ctx.tenantId, bookId: book.id }, select: policySelect, orderBy: { revision: 'desc' }, take: POLICY_HISTORY_MAX });
        const countOf = new Map(counts.map((c) => [c.costClassId, c._count._all]));
        const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
        return {
            bookId: book.id, warehouses: warehouses.map(warehouseView), freeWarehouses: free,
            classes: classes.map((c) => ({ ...c, itemCount: countOf.get(c.id) ?? 0 })),
            policies: policies.map((p) => policyView(p, ctx)),
            can: { manage: manages, approve: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') },
        };
    });
}
