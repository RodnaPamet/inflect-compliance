/**
 * The stock file's figures from ERP's own stock (Inflect Business P26.2):
 * quantities and values from the value entries, what moved and why from the
 * stock journal, and where they are booked from the ledger.
 *
 * A file is made only for days whose months are all closed, with every
 * movement valued and posted and the inventory accounts equal to the stock.
 * Days before a warehouse came into the book were never kept here, so a
 * period starts on or after that day; the opening quantities stand as stock on
 * hand and not as a movement.
 *
 * A movement stands in the period its value was booked in, dated on the day it
 * happened. Where the two differ the file says both days and the packet names
 * the movement. Goods between two warehouses are listed at a place of their
 * own. A change of value alone is a movement of no quantity.
 */
import type { PrismaTx } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import type { ErpValueEffect } from '@/lib/erp/costing/contract';
import { purchaseOrderLabel } from '@/lib/erp/purchasing';
import { quantityOf } from '@/lib/erp/quantity';
import { SERVICE_COMMODITY_CODE } from '@/lib/erp/saft/codes';
import type { SaftStockMovement, SaftStockMovementLine } from '@/lib/erp/saft/records';
import { SAFT_ON_THE_WAY, saftMovementType, saftStockKind, saftUnitPrice } from '@/lib/erp/saft/stock';
import { salesOrderLabel } from '@/lib/erp/sales-orders';
import { stockTransferLabel } from '@/lib/erp/stock-transfers';
import type { StockMovementKind, StockSourceKind } from '@/lib/erp/stock';
import { stockAccountsInTx, stockIsNotCosted, stockPositionsInTx } from '../costing/month-stock';
import { BOOK_ROWS_MAX, readWhole } from '../costing/stored-reads';
import { nraAccountOf, type SaftCompany } from './company';
import { accountSumsInTx, closingOf } from './sections/ledger-sums';
import { loadSaftParties } from './sections/parties';
import { loadProducts } from './sections/products';
import type { SaftStockScope, SaftStockSource } from './stock-source';

const PAGE = 200;
const ZERO = BigInt(0);
const NOBODY = '0';

type Scope = SaftStockScope;
const entriesOf = (s: Scope) => Prisma.sql`e."tenantId" = ${s.tenantId} AND e."bookId" = ${s.bookId}`;
const inScope = (s: Scope) => Prisma.sql`${entriesOf(s)} AND e."entryDay" BETWEEN ${s.startsOn}::date AND ${s.endsOn}::date`;
/** An entry that moved goods or their value. An opening quantity is stock on hand, not a movement. */
const MOVES = Prisma.sql`e."effect" <> 'OPENING' AND (e."quantityDelta" <> 0 OR e."valueDeltaMinor" <> 0)`;

/**
 * Each item in each warehouse, and between warehouses under an empty
 * warehouse id, before the period and at its end.
 */
const positionsOf = (s: Scope) => Prisma.sql`
    SELECT x."warehouseId", x."itemId", MIN(x."accountCode") AS "accountCode", COALESCE(SUM(x."quantity") FILTER (WHERE x."before"), 0) AS "openingQuantity", COALESCE(SUM(x."minor") FILTER (WHERE x."before"), 0) AS "openingMinor",
           SUM(x."quantity") AS "closingQuantity", SUM(x."minor") AS "closingMinor" FROM (
        SELECT e."warehouseId", e."itemId", p."inventoryAccount" AS "accountCode", e."quantityDelta" AS "quantity", e."valueDeltaMinor"::bigint AS "minor", (e."entryDay" < ${s.startsOn}::date OR e."effect" = 'OPENING') AS "before"
          FROM "ErpValueEntry" e JOIN "ErpCostPolicy" p ON p."tenantId" = e."tenantId" AND p."id" = e."policyId" WHERE ${entriesOf(s)} AND e."entryDay" <= ${s.endsOn}::date
        UNION ALL
        SELECT '', e."itemId", p."inventoryAccount", -e."quantityDelta",
               COALESCE((SELECT SUM(l."amountMinor") FROM "ErpValueEntryLine" l WHERE l."tenantId" = e."tenantId" AND l."entryId" = e."id" AND l."accountRole" = 'TRANSIT'), 0), e."entryDay" < ${s.startsOn}::date
          FROM "ErpValueEntry" e JOIN "ErpCostPolicy" p ON p."tenantId" = e."tenantId" AND p."id" = e."policyId" LEFT JOIN "ErpValueEntry" was ON was."tenantId" = e."tenantId" AND was."id" = e."undoesEntryId"
         WHERE ${entriesOf(s)} AND e."entryDay" <= ${s.endsOn}::date AND (e."effect" IN ('TRANSFER_OUT', 'TRANSFER_IN') OR e."effect" = 'UNDO' AND was."effect" IN ('TRANSFER_OUT', 'TRANSFER_IN'))
    ) x GROUP BY 1, 2
    HAVING COALESCE(SUM(x."quantity") FILTER (WHERE x."before"), 0) <> 0 OR COALESCE(SUM(x."minor") FILTER (WHERE x."before"), 0) <> 0 OR SUM(x."quantity") <> 0 OR SUM(x."minor") <> 0
        OR x."warehouseId" <> '' AND bool_or(NOT x."before" AND (x."quantity" <> 0 OR x."minor" <> 0))`;

/** What the ledger holds on the accounts stock is kept on, before the period and at its end. */
async function ledgerValues(db: PrismaTx, s: Scope, c: SaftCompany): Promise<{ openingMinor: bigint; closingMinor: bigint }> {
    const kept = new Set((await stockAccountsInTx(db, s.tenantId, s.bookId, s.endsOn)).filter((a) => a.accountKind === 'INVENTORY').map((a) => a.accountCode));
    const sums = [...(await accountSumsInTx(db, c))].filter(([id]) => { const a = c.accounts.get(id); return a !== undefined && (kept.has(a.code) || a.controlKind === 'INVENTORY'); }).map(([, sum]) => sum);
    // Opening values booked within the period belong to what was on hand when it began.
    const [stated] = await db.$queryRaw<Array<{ minor: string }>>`
        SELECT COALESCE(SUM(l."amountMinor"), 0)::text AS "minor" FROM "ErpValueEntry" e JOIN "ErpValueEntryLine" l ON l."tenantId" = e."tenantId" AND l."entryId" = e."id"
         WHERE ${inScope(s)} AND e."effect" = 'OPENING' AND l."accountCode" = ANY(${[...kept]}::text[])`;
    return { openingMinor: sums.reduce((x, a) => x + a.openingMinor, BigInt(stated.minor)), closingMinor: sums.reduce((x, a) => x + closingOf(a), ZERO) };
}

/** Whether the inventory accounts hold exactly the stock at the end of the day. */
async function ledgerAgrees(db: PrismaTx, s: Scope): Promise<boolean> {
    const stock = (await stockAccountsInTx(db, s.tenantId, s.bookId, s.endsOn)).filter((a) => a.accountKind === 'INVENTORY');
    const booked = new Map((await db.$queryRaw<Array<{ code: string; minor: string }>>`
        SELECT a."code", SUM(l."debitMinor"::bigint - l."creditMinor")::text AS "minor" FROM "ErpAccount" a JOIN "ErpJournalLine" l ON l."tenantId" = a."tenantId" AND l."accountId" = a."id"
          JOIN "ErpJournal" j ON j."tenantId" = l."tenantId" AND j."id" = l."journalId" AND j."status" = 'POSTED' AND j."entryDate" <= ${s.endsOn}::date AND j."currency" = 'EUR'
         WHERE a."tenantId" = ${s.tenantId} AND a."bookId" = ${s.bookId} AND (a."controlKind" = 'INVENTORY' OR a."code" = ANY(${stock.map((a) => a.accountCode)}::text[])) GROUP BY 1`).map((r) => [r.code, BigInt(r.minor)]));
    const values = new Map(stock.map((a) => [a.accountCode, a.valueMinor]));
    return [...new Set([...booked.keys(), ...values.keys()])].every((code) => (booked.get(code) ?? ZERO) === (values.get(code) ?? ZERO));
}

interface MovedRow {
    entryNo: number; effect: ErpValueEffect; quantity: string; valueMinor: number; occurredDay: string; entryDay: string; accountCode: string; itemId: string;
    movementNumber: number | null; movementKind: StockMovementKind | null; sourceKind: StockSourceKind | null; documentRef: string | null; correctionReason: string | null; correctionNumber: number | null;
    transferNumber: number | null; purchaseOrder: number | null; supplierId: string | null; salesOrder: number | null; customerId: string | null; adjustmentNo: number | null; billNumber: string | null; journalNumber: number | null;
}

/** The entries of one page with everything that names them. `which` picks them. */
const movedRows = (db: PrismaTx, s: Scope, which: Prisma.Sql) => db.$queryRaw<MovedRow[]>`
    SELECT e."entryNo", e."effect", e."quantityDelta"::text AS "quantity", e."valueDeltaMinor" AS "valueMinor", to_char(e."occurredDay", 'YYYY-MM-DD') AS "occurredDay", to_char(e."entryDay", 'YYYY-MM-DD') AS "entryDay",
           p."inventoryAccount" AS "accountCode", e."itemId", e."movementNumber", m."kind"::text AS "movementKind", m."sourceKind"::text AS "sourceKind", m."documentRef", c."reasonCode"::text AS "correctionReason", c."correctionNumber",
           t."transferNumber", po."orderNumber" AS "purchaseOrder", po."supplierId", so."orderNumber" AS "salesOrder", so."customerId", d."adjustmentNo", sb."billNumber", j."number" AS "journalNumber"
      FROM "ErpValueEntry" e JOIN "ErpCostPolicy" p ON p."tenantId" = e."tenantId" AND p."id" = e."policyId"
      LEFT JOIN "ErpStockMovementLine" l ON l."tenantId" = e."tenantId" AND l."id" = e."movementLineId" LEFT JOIN "ErpStockMovement" m ON m."tenantId" = l."tenantId" AND m."id" = l."movementId"
      LEFT JOIN "ErpStockCorrection" c ON c."tenantId" = m."tenantId" AND m."sourceKind" = 'CORRECTION' AND c."id" = m."sourceId"
      LEFT JOIN "ErpStockTransfer" t ON t."tenantId" = m."tenantId" AND m."sourceKind" = 'TRANSFER' AND t."id" = m."sourceId"
      LEFT JOIN "ErpPurchaseOrderLine" pl ON pl."tenantId" = e."tenantId" AND pl."id" = e."purchaseOrderLineId" LEFT JOIN "ErpPurchaseOrder" po ON po."tenantId" = pl."tenantId" AND po."id" = pl."orderId"
      LEFT JOIN "ErpSalesOrderLine" sl ON sl."tenantId" = e."tenantId" AND sl."id" = e."salesOrderLineId" LEFT JOIN "ErpSalesOrder" so ON so."tenantId" = sl."tenantId" AND so."id" = sl."orderId"
      LEFT JOIN "ErpCostAdjustmentLine" dl ON dl."tenantId" = e."tenantId" AND dl."id" = e."adjustmentLineId" LEFT JOIN "ErpCostAdjustment" d ON d."tenantId" = dl."tenantId" AND d."id" = dl."adjustmentId"
      LEFT JOIN "ErpBillMatchLine" bl ON bl."tenantId" = e."tenantId" AND bl."id" = e."billMatchLineId" LEFT JOIN "ErpBillMatch" bm ON bm."tenantId" = bl."tenantId" AND bm."id" = bl."matchId"
      LEFT JOIN "ErpSupplierBill" sb ON sb."tenantId" = bm."tenantId" AND sb."id" = bm."billId"
      LEFT JOIN "ErpValueBatch" b ON b."tenantId" = e."tenantId" AND b."id" = e."batchId" LEFT JOIN "ErpJournal" j ON j."tenantId" = b."tenantId" AND j."id" = b."journalId"
     WHERE ${inScope(s)} AND ${MOVES} AND ${which} ORDER BY e."movementNumber", e."entryNo"`;

/** The paper a movement was recorded from, or else our own record of why it happened. */
function documentOf(r: MovedRow, reference: string): { documentType: string; documentNumber: string } {
    const of = (documentType: string, documentNumber: string) => ({ documentType, documentNumber });
    if (r.correctionNumber !== null) return of('Протокол за корекция', String(r.correctionNumber));
    if (r.transferNumber !== null) return of('Вътрешен трансфер', stockTransferLabel(r.transferNumber));
    if (r.documentRef) return of('Придружителен документ', r.documentRef);
    if (r.movementNumber === null && r.billNumber) return of('Фактура от доставчик', r.billNumber);
    if (r.movementNumber === null && r.adjustmentNo !== null) return of('Протокол за стойност', String(r.adjustmentNo));
    if (r.purchaseOrder !== null) return of('Поръчка към доставчик', purchaseOrderLabel(r.purchaseOrder));
    if (r.salesOrder !== null) return of('Поръчка от клиент', salesOrderLabel(r.salesOrder));
    return of('Складова бележка', reference);
}

async function movementsOf(db: PrismaTx, c: SaftCompany, rows: readonly MovedRow[]): Promise<SaftStockMovement[]> {
    const items = await productsById(db, c, rows.map((r) => r.itemId));
    const customers = await loadSaftParties(db, c, 'CUSTOMER', rows.flatMap((r) => (r.customerId ? [r.customerId] : [])));
    const suppliers = await loadSaftParties(db, c, 'SUPPLIER', rows.flatMap((r) => (r.supplierId ? [r.supplierId] : [])));
    const groups = new Map<string, { own: string; type: string; rows: MovedRow[] }>();
    for (const r of rows) {
        const own = r.movementNumber === null ? `SV-${r.entryNo}` : `SM-${r.movementNumber}`;
        const adds = r.quantity.startsWith('-') ? false : quantityOf(r.quantity) !== ZERO || r.valueMinor > 0;
        const type = saftMovementType({ effect: r.effect, movementKind: r.movementKind, sourceKind: r.sourceKind, correctionReason: r.correctionReason, adds });
        const group = groups.get(`${own}/${type}`) ?? { own, type, rows: [] };
        groups.set(`${own}/${type}`, group);
        group.rows.push(r);
    }
    const kinds = new Map<string, number>();
    for (const g of groups.values()) kinds.set(g.own, (kinds.get(g.own) ?? 0) + 1);
    return [...groups.values()].map(({ own, type, rows: lines }) => {
        // A count that found some goods and missed others is two movements of НАП's list.
        const reference = (kinds.get(own) ?? 1) > 1 ? `${own}/${type}` : own;
        const [first] = lines;
        const postedDay = lines.reduce((day, r) => (r.entryDay > day ? r.entryDay : day), first.entryDay);
        if (postedDay !== first.occurredDay) c.findings.warn('STOCK_VALUED_LATER', reference, { day: first.occurredDay });
        return {
            reference, type, day: first.occurredDay, ...(postedDay === first.occurredDay ? {} : { postedDay }), ...documentOf(first, reference),
            lines: lines.map((r): SaftStockMovementLine => ({
                accountId: nraAccountOf(c, c.byCode.get(r.accountCode)),
                // Goods moved between warehouses of one account change no account, so no ledger entry stands behind them.
                transactionId: r.journalNumber === null ? NOBODY : String(r.journalNumber),
                customerId: (r.customerId && customers.get(r.customerId)?.id) || NOBODY, supplierId: (r.supplierId && suppliers.get(r.supplierId)?.id) || NOBODY,
                productCode: items.get(r.itemId)?.code ?? '', quantityMicro: quantityOf(r.quantity), unit: items.get(r.itemId)?.unit ?? '', bookMinor: BigInt(r.valueMinor),
            })),
        };
    });
}

async function productsById(db: PrismaTx, c: SaftCompany, itemIds: readonly string[]) {
    const ids = [...new Set(itemIds)];
    const skus = await db.erpItem.findMany({ where: { tenantId: c.tenantId, id: { in: ids } }, select: { id: true, sku: true }, take: Math.max(ids.length, 1) });
    const byCode = new Map((await loadProducts(db, c, ids)).map((p) => [p.code, p]));
    return new Map(skus.map((i) => [i.id, byCode.get(i.sku)]));
}

export const erpStockLedgerSource: SaftStockSource = {
    id: 'ERP_STOCK',

    async reconciled(db, s) {
        const [start, end] = [dayAsDate(s.startsOn), dayAsDate(s.endsOn)];
        const joined = await db.erpWarehouseBook.count({ where: { tenantId: s.tenantId, bookId: s.bookId, openingDay: { lte: start } } });
        if (joined === 0) return false;
        // Stock that came into the books in the middle of the period would have no place in it.
        if (await db.erpWarehouseBook.count({ where: { tenantId: s.tenantId, bookId: s.bookId, openingDay: { gt: start, lte: end } } }) > 0) return false;
        const months = readWhole(await db.erpFiscalPeriod.findMany({
            where: { tenantId: s.tenantId, bookId: s.bookId, startsOn: { lte: end }, endsOn: { gte: start } }, orderBy: { startsOn: 'asc' }, select: { startsOn: true, endsOn: true, status: true },
            take: BOOK_ROWS_MAX + 1,
        }), BOOK_ROWS_MAX);
        const last = months[months.length - 1];
        if (!last || months.some((m) => m.status !== 'CLOSED') || dateAsDay(months[0].startsOn) > s.startsOn || dateAsDay(last.endsOn) < s.endsOn) return false;
        if (await stockIsNotCosted(db, s.tenantId, s.bookId, s.endsOn)) return false;
        const positions = await stockPositionsInTx(db, s.tenantId, s.bookId, s.endsOn);
        return positions.differs.count === 0 && positions.layersDiffer.count === 0 && ledgerAgrees(db, s);
    },

    async fingerprint(db, s) {
        // Entries, movements and corrections are written once, so their ids stand for all they say.
        const [row] = await db.$queryRaw<Array<{ d: string }>>`
            SELECT md5(concat_ws('#',
                (SELECT string_agg(concat_ws('~', e."id", b."journalId"), '|' ORDER BY e."entryNo") FROM "ErpValueEntry" e LEFT JOIN "ErpValueBatch" b ON b."tenantId" = e."tenantId" AND b."id" = e."batchId" WHERE ${entriesOf(s)} AND e."entryDay" <= ${s.endsOn}::date),
                (SELECT string_agg(concat_ws('~', i."id", i."version", u."unitCode"), '|' ORDER BY i."id") FROM "ErpItem" i JOIN "ErpUnit" u ON u."tenantId" = i."tenantId" AND u."id" = i."unitId"
                  WHERE i."tenantId" = ${s.tenantId} AND EXISTS (SELECT 1 FROM "ErpValuePool" p WHERE p."tenantId" = ${s.tenantId} AND p."bookId" = ${s.bookId} AND p."itemId" = i."id")),
                (SELECT string_agg(concat_ws('~', w."warehouseId", w."warehouseCode"), '|' ORDER BY w."warehouseId") FROM "ErpWarehouseBook" w WHERE w."tenantId" = ${s.tenantId} AND w."bookId" = ${s.bookId}),
                (SELECT string_agg(concat_ws('~', k."id", k."version", (SELECT string_agg(concat_ws('=', r."id", r."validTo"::text), ',' ORDER BY r."id") FROM "ErpTaxRegistration" r WHERE r."tenantId" = k."tenantId" AND r."customerId" = k."id")), '|' ORDER BY k."id") FROM "ErpCustomer" k
                  WHERE k."tenantId" = ${s.tenantId} AND k."id" IN (SELECT o."customerId" FROM "ErpValueEntry" e JOIN "ErpSalesOrderLine" l ON l."tenantId" = e."tenantId" AND l."id" = e."salesOrderLineId" JOIN "ErpSalesOrder" o ON o."tenantId" = l."tenantId" AND o."id" = l."orderId" WHERE ${inScope(s)})),
                (SELECT string_agg(concat_ws('~', k."id", k."version", (SELECT string_agg(concat_ws('=', r."id", r."validTo"::text), ',' ORDER BY r."id") FROM "ErpTaxRegistration" r WHERE r."tenantId" = k."tenantId" AND r."supplierId" = k."id")), '|' ORDER BY k."id") FROM "ErpSupplier" k
                  WHERE k."tenantId" = ${s.tenantId} AND k."id" IN (SELECT o."supplierId" FROM "ErpValueEntry" e JOIN "ErpPurchaseOrderLine" l ON l."tenantId" = e."tenantId" AND l."id" = e."purchaseOrderLineId" JOIN "ErpPurchaseOrder" o ON o."tenantId" = l."tenantId" AND o."id" = l."orderId" WHERE ${inScope(s)}))
            )) AS "d"`;
        return row.d;
    },

    async totals(db, s) {
        const [row] = await db.$queryRaw<Array<{ lines: number; received: string; issued: string }>>`
            SELECT COUNT(*)::int AS "lines", COALESCE(SUM(e."quantityDelta") FILTER (WHERE e."quantityDelta" > 0), 0)::text AS "received", COALESCE(SUM(e."quantityDelta") FILTER (WHERE e."quantityDelta" < 0), 0)::text AS "issued"
              FROM "ErpValueEntry" e WHERE ${inScope(s)} AND ${MOVES}`;
        return { lines: row.lines, receivedMicro: quantityOf(row.received), issuedMicro: quantityOf(row.issued) };
    },

    values: ledgerValues,

    async movementTypes(db, s) {
        const rows = await db.$queryRaw<Array<{ effect: ErpValueEffect; movementKind: StockMovementKind | null; sourceKind: StockSourceKind | null; correctionReason: string | null; adds: boolean }>>`
            SELECT DISTINCT e."effect", m."kind"::text AS "movementKind", m."sourceKind"::text AS "sourceKind", c."reasonCode"::text AS "correctionReason",
                   (e."quantityDelta" > 0 OR e."quantityDelta" = 0 AND e."valueDeltaMinor" > 0) AS "adds"
              FROM "ErpValueEntry" e LEFT JOIN "ErpStockMovementLine" l ON l."tenantId" = e."tenantId" AND l."id" = e."movementLineId" LEFT JOIN "ErpStockMovement" m ON m."tenantId" = l."tenantId" AND m."id" = l."movementId"
              LEFT JOIN "ErpStockCorrection" c ON c."tenantId" = m."tenantId" AND m."sourceKind" = 'CORRECTION' AND c."id" = m."sourceId"
             WHERE ${inScope(s)} AND ${MOVES}`;
        return [...new Set(rows.map(saftMovementType))];
    },

    async products(db, s, after, c) {
        const rows = await db.$queryRaw<Array<{ itemId: string }>>`SELECT DISTINCT p."itemId" FROM (${positionsOf(s)}) p WHERE p."itemId" > ${after ?? ''} ORDER BY 1 LIMIT ${PAGE + 1}`;
        const page = rows.slice(0, PAGE).map((r) => r.itemId);
        return { rows: await loadProducts(db, c, page), next: rows.length > PAGE ? page[page.length - 1] : null };
    },

    async positions(db, s, after, c) {
        const [warehouseId, itemId] = after?.split('|') ?? ['', ''];
        const rows = await db.$queryRaw<Array<{ warehouseId: string; warehouseCode: string | null; itemId: string; accountCode: string; openingQuantity: string; openingMinor: string; closingQuantity: string; closingMinor: string }>>`
            SELECT p."warehouseId", w."warehouseCode", p."itemId", p."accountCode", p."openingQuantity"::text, p."openingMinor"::text, p."closingQuantity"::text, p."closingMinor"::text
              FROM (${positionsOf(s)}) p LEFT JOIN "ErpWarehouseBook" w ON w."tenantId" = ${s.tenantId} AND w."warehouseId" = p."warehouseId"
             WHERE (p."warehouseId", p."itemId") > (${warehouseId}, ${itemId}) ORDER BY p."warehouseId", p."itemId" LIMIT ${PAGE + 1}`;
        const page = rows.slice(0, PAGE);
        const last = page[page.length - 1];
        const items = await productsById(db, c, page.map((r) => r.itemId));
        return {
            rows: page.map((r) => {
                const account = c.byCode.get(r.accountCode);
                const stockKind = saftStockKind(account?.nra ?? null);
                if (account?.nra && stockKind === null) c.findings.block('STOCK_KIND_UNKNOWN', r.accountCode);
                else if (!account?.nra) nraAccountOf(c, account);
                const [openingMicro, closingMicro, openingMinor, closingMinor] = [quantityOf(r.openingQuantity), quantityOf(r.closingQuantity), BigInt(r.openingMinor), BigInt(r.closingMinor)];
                const item = items.get(r.itemId);
                return {
                    warehouseId: r.warehouseCode ?? SAFT_ON_THE_WAY, productCode: item?.code ?? '', stockKind: stockKind ?? '30', commodityCode: item?.commodityCode ?? SERVICE_COMMODITY_CODE, ownerId: c.ownId, unit: item?.unit ?? '',
                    unitPriceBeginMinor: saftUnitPrice(openingMinor, openingMicro), unitPriceEndMinor: saftUnitPrice(closingMinor, closingMicro), openingMicro, openingMinor, closingMicro, closingMinor,
                };
            }),
            next: rows.length > PAGE && last ? `${last.warehouseId}|${last.itemId}` : null,
        };
    },

    async movements(db, s, after, c) {
        // Movements of goods by their number, then changes of value alone by their entry's.
        if (after === null || after.startsWith('M')) {
            const from = after === null ? 0 : Number(after.slice(1));
            const numbers = (await db.$queryRaw<Array<{ n: number }>>`
                SELECT DISTINCT e."movementNumber" AS "n" FROM "ErpValueEntry" e WHERE ${inScope(s)} AND ${MOVES} AND e."movementNumber" > ${from} ORDER BY 1 LIMIT ${PAGE + 1}`).map((r) => r.n);
            const page = numbers.slice(0, PAGE);
            if (page.length > 0) return { rows: await movementsOf(db, c, await movedRows(db, s, Prisma.sql`e."movementNumber" = ANY(${page}::int[])`)), next: numbers.length > PAGE ? `M${page[page.length - 1]}` : 'V0' };
        }
        const from = after?.startsWith('V') ? Number(after.slice(1)) : 0;
        const rows = await movedRows(db, s, Prisma.sql`e."entryNo" IN (SELECT e."entryNo" FROM "ErpValueEntry" e WHERE ${inScope(s)} AND ${MOVES} AND e."movementNumber" IS NULL AND e."entryNo" > ${from} ORDER BY 1 LIMIT ${PAGE + 1})`);
        const page = rows.slice(0, PAGE);
        return { rows: page.length === 0 ? [] : await movementsOf(db, c, page), next: rows.length > PAGE ? `V${page[page.length - 1].entryNo}` : null };
    },
};
