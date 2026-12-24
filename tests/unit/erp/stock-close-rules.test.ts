/** Stock at the month close (Inflect Business P26.2): the rules that need no database. */
import { ERP_COST_HOLD_CODES, ERP_VALUE_EFFECTS } from '@/lib/erp/costing/contract';
import { daysBetween, openSince, STOCK_WAIT_OF, stockBucketOf, unexplainedQuantity } from '@/lib/erp/costing/reconciliation';
import { quantityOf } from '@/lib/erp/quantity';
import { leavingOpen } from '@/app-layer/usecases/erp/close/stock-costed';
import { SAFT_STOCK_KINDS, SAFT_STOCK_MOVEMENTS } from '@/lib/erp/saft/codes';
import { saftMovementType, saftStockKind, saftUnitPrice, type SaftStockCause } from '@/lib/erp/saft/stock';
import { stockTotals, writeStockMovement } from '@/lib/erp/saft/write-on-demand';
import { SaftXmlWriter } from '@/lib/erp/saft/xml-writer';
import { moved } from '../../helpers/erp-saft-files';

const q = (text: string) => quantityOf(text);
const position = (over: Partial<Record<'journal' | 'valued' | 'late' | 'waiting' | 'unread', string>>) =>
    ({ journal: q(over.journal ?? '0'), valued: q(over.valued ?? '0'), late: q(over.late ?? '0'), waiting: q(over.waiting ?? '0'), unread: q(over.unread ?? '0') });

describe('what explains a quantity', () => {
    it.each([
        ['nothing to explain', { journal: '6', valued: '6' }, '0'],
        ['goods valued in the next month', { journal: '9', valued: '6', late: '3' }, '0'],
        ['goods that wait and goods nobody read', { journal: '6', waiting: '10', unread: '-4' }, '0'],
        ['one unit nobody can name', { journal: '7', valued: '6' }, '1'],
        ['a tenth of a kilo too much', { journal: '0.2', valued: '0.3' }, '-0.1'],
    ])('%s', (_what, over, left) => expect(unexplainedQuantity(position(over))).toBe(q(left)));

    it('says for every reason a cost waits what a person does, and where every effect stands', () => {
        expect(ERP_COST_HOLD_CODES.every((code) => STOCK_WAIT_OF[code] !== undefined)).toBe(true);
        expect([STOCK_WAIT_OF.OPENING_COST, STOCK_WAIT_OF.NO_POLICY, STOCK_WAIT_OF.BEHIND]).toEqual(['STOCK_COST_MISSING', 'STOCK_POLICY_MISSING', 'STOCK_BEHIND']);
        expect(ERP_VALUE_EFFECTS.filter((e) => stockBucketOf(e) === 'in')).toEqual(['OPENING', 'RECEIPT', 'CUSTOMER_RETURN', 'TRANSFER_IN']);
        expect(ERP_VALUE_EFFECTS.filter((e) => stockBucketOf(e) === 'out')).toEqual(['ISSUE', 'SUPPLIER_RETURN', 'TRANSFER_OUT']);
    });
});

describe('how long goods have waited for a bill', () => {
    const receipts = [{ day: '2026-05-10', quantity: q('5') }, { day: '2026-05-02', quantity: q('10') }];
    it.each([
        ['nothing billed', '0', '2026-05-02'], ['the first ten billed', '10', '2026-05-10'], ['part of the first', '9.5', '2026-05-02'], ['everything billed', '15', null], ['more billed than came', '20', null],
    ])('%s', (_what, settled, since) => expect(openSince(receipts, q(settled))).toBe(since));
    it('counts whole days across a change of clocks', () => expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2));
});

describe('the write that takes a month out of open', () => {
    it('words the database\'s refusal, and passes every other error on', async () => {
        const refused = leavingOpen(async () => { throw new Error('ERP_STOCK_NOT_COSTED: this month has stock that is not valued or not posted'); });
        await expect(refused).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_STOCK_NOT_COSTED' } });
        await expect(leavingOpen(async () => { throw new Error('ERP_PERIOD_FIXED: no'); })).rejects.toThrow('ERP_PERIOD_FIXED');
        expect(await leavingOpen(async () => 7)).toBe(7);
    });
});

describe('stock in the lists of the National Revenue Agency', () => {
    const cause = (over: Partial<SaftStockCause>): SaftStockCause => ({ effect: 'RECEIPT', movementKind: null, sourceKind: null, correctionReason: null, adds: true, ...over });
    it.each<[string, Partial<SaftStockCause>, string]>([
        ['bought', { movementKind: 'RECEIPT', sourceKind: 'PURCHASE_ORDER' }, '10'], ['came with no order', { movementKind: 'RECEIPT', sourceKind: 'DIRECT' }, '180'],
        ['sold', { movementKind: 'DISPATCH', sourceKind: 'SALES_ORDER', adds: false }, '30'], ['left with no order', { movementKind: 'DISPATCH', sourceKind: 'DIRECT', adds: false }, '180'],
        ['brought back', { movementKind: 'UNDELIVERED_RETURN' }, '40'], ['sent back', { movementKind: 'SUPPLIER_RETURN', adds: false }, '50'], ['moved', { movementKind: 'TRANSFER_IN' }, '80'],
        ['found', { movementKind: 'CORRECTION', correctionReason: 'FOUND' }, '110'], ['missing', { movementKind: 'CORRECTION', correctionReason: 'COUNT_DIFFERENCE', adds: false }, '120'],
        ['broken', { movementKind: 'CORRECTION', correctionReason: 'DAMAGE', adds: false }, '160'], ['expired', { movementKind: 'CORRECTION', correctionReason: 'EXPIRED', adds: false }, '170'],
        ['undone', { movementKind: 'CORRECTION', correctionReason: 'REVERSAL' }, '180'], ['freight', { effect: 'LANDED_COST' }, '90'], ['a dearer bill', { effect: 'BILL_VARIANCE' }, '100'],
        ['a cheaper bill', { effect: 'BILL_VARIANCE', adds: false }, '101'], ['written up', { effect: 'WRITE_UP' }, '130'], ['written down', { effect: 'WRITE_DOWN', adds: false }, '140'],
    ])('%s', (_what, over, code) => {
        expect(saftMovementType(cause(over))).toBe(code);
        expect(SAFT_STOCK_MOVEMENTS[code]).toBeDefined();
    });

    it('takes the kind of stock from the account an accountant chose, and guesses none', () => {
        expect(['302', '303', '304', '3041', '611'].map(saftStockKind)).toEqual(['10', '20', '30', '30', '40']);
        expect(['301', '601', null].map(saftStockKind)).toEqual([null, null, null]);
        expect(SAFT_STOCK_KINDS).toEqual(expect.arrayContaining(['10', '20', '30', '40']));
    });

    it('prices a unit in whole cents, and nothing where there is none', () => {
        expect([saftUnitPrice(BigInt(1000), q('3')), saftUnitPrice(BigInt(50), q('0.5')), saftUnitPrice(BigInt(0), q('3')), saftUnitPrice(BigInt(0), BigInt(0))]).toEqual([333, 100, 0, 0]);
    });

    it('writes the day it was booked on only where that is another day', () => {
        const xml = (m: Parameters<typeof writeStockMovement>[1]) => { const w = new SaftXmlWriter(); writeStockMovement(w, m, 'Покупка'); return w.take(); };
        const plain = moved('SM-1', '10', 1_000_000, 100);
        expect(xml(plain)).not.toContain('MovementPostingDate');
        expect(xml({ ...plain, postedDay: '2027-02-01' })).toContain('<nsSAFT:MovementDate>2027-01-05</nsSAFT:MovementDate>\n<nsSAFT:MovementPostingDate>2027-02-01</nsSAFT:MovementPostingDate>');
        expect(stockTotals([moved('SV-1', '90', 0, 500)])).toEqual({ lines: 1, receivedMicro: BigInt(0), issuedMicro: BigInt(0) });
    });
});
