/**
 * ERP's stock for another module's read-only adapter (Inflect Business
 * P25.3c). Reached only through the registry (`src/lib/modules/stock-read.ts`),
 * which has checked that the workspace holds both modules and opened a READ
 * ONLY transaction for it; there is no gate of a person here because the
 * asking module's own gate let the person in, and what is answered is the
 * workspace's. Nothing here writes, and nothing carries a cost.
 *
 * Availability is ERP's own rule: what may be sent is what lies in a storage
 * bin and has not expired, less what is reserved. A frozen warehouse answers
 * the figure confirmed when it was frozen and promises nothing. A warehouse
 * another system keeps has NO figure here, and while one is in use the answer
 * says it is not whole, so nobody reads the rest as everything.
 *
 * Movements are the journal's: a dispatch goes out, a customer's or an
 * undelivered return comes in, and a correction that UNDOES one of them goes
 * the other way under its own number. The journal never takes an entry back,
 * so an undone dispatch is told as two movements that cancel out; a reader who
 * has already counted the first needs to hear the second.
 *
 * A company that is still moving to ERP has another system answering for its
 * stock, so ERP answers only where it is the writer (P27). A rehearsal, and a
 * workspace held after a database restore, answer nothing at all. A warehouse
 * in the books of a company whose stock is not ERP's yet has no figure and no
 * movements here; once it is, its movements are told from that first day on,
 * with those made before the warehouse joined any company's books. A warehouse
 * in nobody's books is not part of a cutover.
 *
 * @module usecases/erp/stock-provider-read
 */
import { readOpenModuleDispatchHold } from '@/app-layer/automation/module-dispatch-hold';
import type { PrismaTx } from '@/lib/db-context';
import { stockDayOf } from '@/lib/erp/stock';
import type {
    ModuleStockAnswer,
    ModuleStockFigure,
    ModuleStockItem,
    ModuleStockItemPage,
    ModuleStockMovementPage,
    ModuleStockOrderMovementLine,
    ModuleStockScope,
} from '@/lib/modules/stock-read-types';
import { isErpRehearsalInTx } from './cutover/authority';
import { isErpRecordId } from './policy';
import { quantityText, warehousesWithWriter } from './stock-reads';
import { escapeLike } from '@/lib/db/like-text';

/** The day a book's stock became ERP's, joined to a warehouse `wb` and its book `bk`; no row before that day. */
const STOCK_AREA = `LEFT JOIN "ErpCutoverDomain" ar ON ar."tenantId" = wb."tenantId" AND ar."bookId" = wb."bookId" AND ar."domain" = 'STOCK'
                      AND ar."domainState" = 'NATIVE' AND ar."nativeFrom" <= (now() AT TIME ZONE bk."timeZone")::date`;

/** Whether ERP answers for this workspace's stock to anybody outside it. */
async function answersInTx(db: PrismaTx, scope: ModuleStockScope): Promise<boolean> {
    if (await readOpenModuleDispatchHold(db, scope.tenantId, 'ERP')) return false;
    return !(await isErpRehearsalInTx(db, scope.tenantId));
}

/** The warehouses in the books of a company whose stock another system still keeps. */
async function notYetOursInTx(db: PrismaTx, scope: ModuleStockScope): Promise<Set<string>> {
    const rows = await db.$queryRawUnsafe<{ warehouseId: string }[]>(
        `SELECT wb."warehouseId" FROM "ErpWarehouseBook" wb
           JOIN "ErpBook" bk ON bk."tenantId" = wb."tenantId" AND bk."id" = wb."bookId"
           ${STOCK_AREA}
          WHERE wb."tenantId" = $1 AND ar."id" IS NULL`,
        scope.tenantId,
    );
    return new Set(rows.map((r) => r.warehouseId));
}

const itemSelect = { id: true, sku: true, itemLabel: true, unit: { select: { unitCode: true } } } as const;

function itemOf(row: { id: string; sku: string; itemLabel: string; unit: { unitCode: string } }): ModuleStockItem {
    return { itemId: row.id, sku: row.sku, itemLabel: row.itemLabel, unitCode: row.unit.unitCode.trim() };
}

export async function listStockItems(
    db: PrismaTx,
    scope: ModuleStockScope,
    input: { search: string | null; cursor: string | null; take: number },
): Promise<ModuleStockItemPage> {
    if (!(await answersInTx(db, scope))) return { items: [], nextCursor: null };
    const rows = await db.erpItem.findMany({
        where: {
            tenantId: scope.tenantId,
            itemKind: 'GOODS',
            status: 'ACTIVE',
            ...(input.search
                ? { OR: [{ sku: { contains: escapeLike(input.search), mode: 'insensitive' as const } }, { itemLabel: { contains: escapeLike(input.search), mode: 'insensitive' as const } }] }
                : {}),
        },
        orderBy: [{ sku: 'asc' }, { id: 'asc' }],
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        take: input.take + 1,
        select: itemSelect,
    });
    const page = rows.slice(0, input.take);
    return { items: page.map(itemOf), nextCursor: rows.length > input.take ? page[page.length - 1].id : null };
}

export async function readStockItem(db: PrismaTx, scope: ModuleStockScope, itemId: string): Promise<ModuleStockItem | null> {
    if (!isErpRecordId(itemId) || !(await answersInTx(db, scope))) return null;
    const row = await db.erpItem.findFirst({ where: { tenantId: scope.tenantId, id: itemId, itemKind: 'GOODS' }, select: itemSelect });
    return row ? itemOf(row) : null;
}

export async function readStockFigures(db: PrismaTx, scope: ModuleStockScope, itemIds: readonly string[]): Promise<ModuleStockAnswer[]> {
    // No answer at all reads as unavailable; an answer without figures could read as zero.
    if (!(await answersInTx(db, scope))) return [];
    // Taken before the reads, so a figure is never said to be newer than it is.
    const answeredAt = new Date();
    const items = await db.erpItem.findMany({
        where: { tenantId: scope.tenantId, id: { in: [...itemIds] }, itemKind: 'GOODS' },
        select: { id: true, unit: { select: { unitCode: true } } },
        take: Math.max(itemIds.length, 1),
    });
    const warehouses = await warehousesWithWriter(db, scope);
    const others = await notYetOursInTx(db, scope);
    const kept = new Map(warehouses.filter((w) => w.label !== 'EXTERNAL' && !others.has(w.id)).map((w) => [w.id, w]));
    const rows = await db.$queryRawUnsafe<{ itemId: string; warehouseId: string; onHand: string; reserved: string }[]>(
        `SELECT b."itemId", b."warehouseId", sum(b."onHand")::text AS "onHand", sum(b."reserved")::text AS "reserved"
           FROM "ErpStockBalance" b
           JOIN "ErpBin" n ON n."tenantId" = b."tenantId" AND n."id" = b."binId"
           LEFT JOIN "ErpStockLot" l ON l."tenantId" = b."tenantId" AND l."id" = b."lotId"
          WHERE b."tenantId" = $1 AND b."itemId" = ANY ($2::text[]) AND b."warehouseId" = ANY ($3::text[])
            AND n."binUse" = 'STORAGE' AND NOT coalesce(l."expiryDay" < $4::date, false)
          GROUP BY 1, 2`,
        scope.tenantId, items.map((i) => i.id), [...kept.keys()], stockDayOf(answeredAt),
    );
    const figures = new Map<string, ModuleStockFigure[]>(items.map((i) => [i.id, []]));
    for (const r of rows) {
        const w = kept.get(r.warehouseId);
        if (!w) continue;
        const frozen = w.label === 'FROZEN';
        figures.get(r.itemId)?.push({
            warehouseCode: w.warehouseCode,
            onHand: quantityText(r.onHand),
            reserved: quantityText(r.reserved),
            asOf: frozen && w.frozenAt ? w.frozenAt : answeredAt,
            promised: !frozen,
        });
    }
    const whole = kept.size > 0 && kept.size === warehouses.length;
    return items.map((i) => ({ itemId: i.id, unitCode: i.unit.unitCode.trim(), answeredAt, figures: figures.get(i.id) ?? [], whole }));
}

/** The kinds of a customer order's movements, and which way each goes. */
const ORDER_KINDS = { DISPATCH: 'OUT', CUSTOMER_RETURN: 'IN', UNDELIVERED_RETURN: 'IN' } as const;
type OrderKind = keyof typeof ORDER_KINDS;

interface MovementRow {
    journalEnd: number;
    id: string | null;
    movementNumber: number;
    baseKind: OrderKind;
    undoes: number | null;
    orderReference: string;
    documentRef: string | null;
    warehouseCode: string;
    occurredAt: Date;
}

export async function listCustomerOrderMovements(
    db: PrismaTx,
    scope: ModuleStockScope,
    input: { after: number; take: number; orderPattern: string },
): Promise<ModuleStockMovementPage | null> {
    // An empty page at the same number, never null: null says the number was
    // never ours, and the reader would start again from the first movement.
    if (!(await answersInTx(db, scope))) return { movements: [], readTo: input.after, more: false };
    // One statement: the journal's end and the page are of one moment, so no
    // movement committed between them is passed over.
    const rows = await db.$queryRawUnsafe<MovementRow[]>(
        `WITH e AS (SELECT coalesce(max("movementNumber"), 0) AS n FROM "ErpStockMovement" WHERE "tenantId" = $1),
              p AS (SELECT m."id", m."movementNumber", coalesce(u."kind", m."kind")::text AS "baseKind", u."movementNumber" AS "undoes",
                           m."orderReference", m."documentRef", m."warehouseCode", m."occurredAt"
                      FROM "ErpStockMovement" m
                      LEFT JOIN "ErpStockMovement" u ON u."tenantId" = m."tenantId" AND u."id" = m."reversesMovementId"
                      LEFT JOIN "ErpWarehouseBook" wb ON wb."tenantId" = m."tenantId" AND wb."warehouseId" = m."warehouseId"
                      LEFT JOIN "ErpBook" bk ON bk."tenantId" = wb."tenantId" AND bk."id" = wb."bookId"
                      ${STOCK_AREA}
                     WHERE m."tenantId" = $1 AND m."movementNumber" > $2 AND m."orderReference" ~* $3
                       AND coalesce(u."kind", m."kind")::text = ANY ($4::text[])
                       AND (wb."id" IS NULL OR (ar."id" IS NOT NULL AND (coalesce(u."movementNumber", m."movementNumber") <= wb."startAfterNumber"
                            OR ((coalesce(u."occurredAt", m."occurredAt") AT TIME ZONE 'UTC') AT TIME ZONE bk."timeZone")::date >= ar."nativeFrom")))
                     ORDER BY m."movementNumber" LIMIT ${input.take + 1})
         SELECT e.n AS "journalEnd", p.* FROM e LEFT JOIN p ON true ORDER BY p."movementNumber"`,
        scope.tenantId, input.after, input.orderPattern, Object.keys(ORDER_KINDS),
    );
    const journalEnd = rows[0]?.journalEnd ?? 0;
    if (input.after > journalEnd) return null;
    const found = rows.filter((r): r is MovementRow & { id: string } => r.id !== null);
    const page = found.slice(0, input.take);
    const more = found.length > input.take;
    const lines = await linesOf(db, scope, page.map((m) => m.id));
    return {
        movements: page.map((m) => {
            const usual = ORDER_KINDS[m.baseKind];
            return {
                movementNumber: m.movementNumber,
                direction: m.undoes === null ? usual : usual === 'OUT' ? ('IN' as const) : ('OUT' as const),
                undoes: m.undoes,
                orderReference: m.orderReference,
                documentRef: m.documentRef,
                warehouseCode: m.warehouseCode,
                occurredAt: m.occurredAt,
                lines: lines.get(m.id) ?? [],
            };
        }),
        readTo: more ? page[page.length - 1].movementNumber : journalEnd,
        more,
    };
}

/** Each movement's goods by item and lot, in the item's own unit; bins and serial numbers stay ERP's. */
async function linesOf(db: PrismaTx, scope: ModuleStockScope, movementIds: string[]): Promise<Map<string, ModuleStockOrderMovementLine[]>> {
    const rows = await db.$queryRawUnsafe<{ movementId: string; itemId: string; unitCode: string; lotCode: string | null; quantity: string }[]>(
        `SELECT l."movementId", l."itemId", u."unitCode", l."lotCode", abs(sum(l."onHandDelta"))::text AS "quantity"
           FROM "ErpStockMovementLine" l
           JOIN "ErpItem" i ON i."tenantId" = l."tenantId" AND i."id" = l."itemId"
           JOIN "ErpUnit" u ON u."tenantId" = i."tenantId" AND u."id" = i."unitId"
          WHERE l."tenantId" = $1 AND l."movementId" = ANY ($2::text[])
          GROUP BY 1, 2, 3, 4
         HAVING sum(l."onHandDelta") <> 0
          ORDER BY 1, min(l."lineNo")`,
        scope.tenantId, movementIds,
    );
    const byMovement = new Map<string, ModuleStockOrderMovementLine[]>();
    for (const r of rows) {
        const line = { itemId: r.itemId, unitCode: r.unitCode.trim(), quantity: quantityText(r.quantity), lotCode: r.lotCode };
        const list = byMovement.get(r.movementId);
        if (list) list.push(line);
        else byMovement.set(r.movementId, [line]);
    }
    return byMovement;
}
