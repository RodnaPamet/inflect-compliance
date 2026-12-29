/**
 * Inflect Business P25.2a — ERP stock moves through one function.
 *
 * `postStockMovementInTx` writes a movement and its lines; the line trigger
 * moves everything derived from them. A second writer would be stock moved
 * without the locks, the replay or the audit row, and a figure written beside
 * the journal would be one the reconciliation cannot explain. So:
 *
 *   - only `stock-journal.ts` creates a movement or a line, and nothing in
 *     `src/` changes or deletes one, through any client or in raw SQL;
 *   - balances, reservations and cost events are written by no code at all;
 *   - issuing, billing and posting a document never move stock: those usecases
 *     import nothing of the stock journal.
 *   - an order's quantities are the trigger's: no code writes one, and no
 *     document touches an order (P25.3a).
 */
import * as fs from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const WRITER = 'src/app-layer/usecases/erp/stock-journal.ts';
const DOCUMENTS = ['sales-documents', 'supplier-bills', 'document-posting', 'journals', 'open-items', 'bill-matches', 'bill-order-needs', 'bill-order-statements', 'routing'].map((f) => `src/app-layer/usecases/erp/${f}.ts`);

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

const JOURNAL = /\.(erpStockMovement|erpStockMovementLine)\.(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/g;
const DERIVED = /\.(erpStockBalance|erpStockReservation|erpCostEvent)\.(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/;
const ORDERS = /\.(erpSalesOrder|erpSalesOrderLine|erpDeliveryOutcome)\.(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/g;
const RAW = /(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"(?:ErpStock(?:Movement|MovementLine|Balance|Reservation|Lot|Serial)|ErpCostEvent)"/i;

describe('ERP stock has one writer', () => {
    it('finds the writer it judges, writing both tables', () => {
        const writer = sources.find((s) => s.rel === WRITER)?.code ?? '';
        expect([...writer.matchAll(JOURNAL)].map((m) => `${m[1]}.${m[2]}`).sort()).toEqual(['erpStockMovement.create', 'erpStockMovementLine.createMany']);
    });

    it('nothing else writes a movement or a line', () => {
        expect(sources.filter((s) => s.rel !== WRITER && s.code.search(JOURNAL) >= 0).map((s) => s.rel)).toEqual([]);
    });

    it('nothing writes a balance, a reservation or a cost event, and no raw SQL writes any of it', () => {
        expect(sources.filter((s) => DERIVED.test(s.code) || RAW.test(s.code)).map((s) => s.rel)).toEqual([]);
        expect(RAW.test('UPDATE "ErpStockBalance" SET "onHand" = 1')).toBe(true);
        expect(DERIVED.test('db.erpStockBalance.update({})')).toBe(true);
    });

    it('a document that is issued, billed or posted moves no stock', () => {
        const judged = sources.filter((s) => DOCUMENTS.includes(s.rel));
        expect(judged.map((s) => s.rel).sort()).toEqual([...DOCUMENTS].sort());
        expect(judged.filter((s) => /from '[^']*(?:\/stock|\.\/stock)(?:-[a-z]+)?'/.test(s.code)).map((s) => s.rel)).toEqual([]);
        expect(judged.filter((s) => /\.erpStock\w+\./.test(s.code)).map((s) => s.rel)).toEqual([]);
    });

    it('a document reaches no sales order, so an invoice and a dispatch never both take the goods', () => {
        const judged = sources.filter((s) => DOCUMENTS.includes(s.rel));
        expect(judged.filter((s) => /from '[^']*(?:sales-order|delivery-outcomes)[^']*'/.test(s.code)).map((s) => s.rel)).toEqual([]);
        expect(judged.filter((s) => /\.erp(?:SalesOrder|SalesOrderLine|DeliveryOutcome)\./.test(s.code)).map((s) => s.rel)).toEqual([]);
    });

    it('an order is written by its own usecase, an outcome is only recorded, and no code writes a line’s progress', () => {
        const writes = sources.flatMap((s) => [...s.code.matchAll(ORDERS)].map((m) => `${s.rel.split('/').pop()} ${m[1]}.${m[2]}`)).sort();
        expect(writes).toEqual([
            'delivery-outcomes.ts erpDeliveryOutcome.create', 'sales-orders.ts erpSalesOrder.create',
            'sales-orders.ts erpSalesOrder.updateMany', 'sales-orders.ts erpSalesOrderLine.createMany',
        ]);
        expect(sources.filter((s) => /(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"Erp(?:SalesOrder|SalesOrderLine|DeliveryOutcome)"/i.test(s.code)).map((s) => s.rel)).toEqual([]);
    });
});
