/**
 * How much of a bill's VAT belongs to its cost, in cents, each worked by hand.
 * The bill is EUR 80.00 and EUR 16.00 of tax unless a line says otherwise.
 */
import { taxLeftForCost, taxToCostStanding } from '@/lib/erp/vat/tax-to-cost';
import { standingOfBillTax, type PostedBillTax } from '@/app-layer/usecases/erp/bill-tax';
import { buildBridge, type LedgerVatFact } from '@/lib/erp/vat/bridge';

const big = (n: number | null) => (n === null ? null : BigInt(n));
const tax = (standsMinor: number, creditMinor: number | null, taxMinor: number | null = 1_600) => ({ standsMinor: BigInt(standsMinor), creditMinor: big(creditMinor), taxMinor: big(taxMinor) });

describe('what is left for the cost', () => {
    it.each([
        ['two fifths are claimed', tax(1_600, 640), 960],
        ['nothing is claimed', tax(1_600, 0), 1_600],
        ['all of it is claimed', tax(1_600, 1_600), 0],
        ['the year\'s share is not recorded', tax(1_600, null), null],
        ['nothing stands on the account, whatever is not known', tax(0, null), 0],
        ['the account owes it, as after a credit', tax(-1_600, 0), 0],
        ['the return does not say what the tax is', tax(1_600, null, null), 0],
        ['the books took 18.40 of a tax of 18.60, and 7.44 is claimed', tax(1_840, 744, 1_860), 1_096],
        ['the books took more than the tax, and the rest is no tax', tax(1_860, 736, 1_840), 1_104],
        ['the rest is in the cost already', tax(640, 640), 0],
        ['more is claimed than stands there', tax(600, 640), 0],
    ])('%s', (_what, bill, left) => {
        expect(taxLeftForCost(bill)).toBe(big(left));
    });
});

describe('how the bill stands', () => {
    const moved = (movedMinor: number, decidedSince = false) => ({ movedMinor: BigInt(movedMinor), decidedSince });
    it('is settled, or has something left, known or not', () => {
        expect(taxToCostStanding(tax(1_600, 1_600), null)).toEqual({ state: 'SETTLED' });
        expect(taxToCostStanding(tax(1_600, 640), null)).toEqual({ state: 'LEFT', leftMinor: BigInt(960) });
        expect(taxToCostStanding(tax(1_600, null), null)).toEqual({ state: 'LEFT', leftMinor: null });
    });
    it('stays settled when only the year\'s share changes after the entry', () => {
        expect(taxToCostStanding(tax(640, 640), moved(960))).toEqual({ state: 'SETTLED' });
        expect(taxToCostStanding(tax(640, 800), moved(960))).toEqual({ state: 'SETTLED' });
    });
    it('no longer fits once the bill is decided for another amount, and does for the same one', () => {
        expect(taxToCostStanding(tax(640, 1_600), moved(960, true))).toEqual({ state: 'MOVED_OTHERWISE' });
        expect(taxToCostStanding(tax(640, null), moved(960, true))).toEqual({ state: 'MOVED_OTHERWISE' });
        expect(taxToCostStanding(tax(640, 640), moved(960, true))).toEqual({ state: 'SETTLED' });
    });
});

describe('a bill as the books and its return have it', () => {
    const at = (day: number) => new Date(Date.UTC(2026, 1, day));
    const bill = (standsMinor: number, move: PostedBillTax['move'] = null): PostedBillTax =>
        ({ billId: 'b1', journalId: 'j1', periodId: 'p1', entryDate: at(24), vatAccountCode: '4531', standsMinor: BigInt(standsMinor), move });
    const entry = (creditMinor: number, decided: Date | null = null) => ({ entry: { createdAt: at(25), decidedAt: decided }, creditMinor: BigInt(creditMinor), taxMinor: BigInt(1_600) });
    const moved = (status: 'DRAFT' | 'POSTED') => ({ journalId: 'j2', status, createdAt: at(26), movedMinor: BigInt(1_600) });

    it('has moved nothing while the entry waits for a second person', () => {
        expect(standingOfBillTax(bill(1_600, moved('DRAFT')), entry(0))).toEqual({ state: 'LEFT', leftMinor: BigInt(1_600) });
        expect(standingOfBillTax(bill(0, moved('POSTED')), entry(0))).toEqual({ state: 'SETTLED' });
    });
    it('goes by the day of the last decision about it, a second person\'s included', () => {
        expect(standingOfBillTax(bill(0, moved('POSTED')), entry(1_600))).toEqual({ state: 'SETTLED' });
        expect(standingOfBillTax(bill(0, moved('POSTED')), entry(1_600, at(27)))).toEqual({ state: 'MOVED_OTHERWISE' });
    });
});

describe('the entry in the return\'s comparison with the books', () => {
    const fact = (journalId: string, netMinor: number, toCost = false): LedgerVatFact => ({ journalId, journalNumber: 1, source: { kind: 'SUPPLIER_BILL', id: 'b1' }, netMinor, ...(toCost ? { toCost } : {}) });
    it('in another month than the bill is tax that may not be deducted, not a matter of timing', () => {
        const bridge = buildBridge({ ledger: [fact('j1', -1_600), fact('j2', 960, true)], entries: [], reportedElsewhere: new Set(['SUPPLIER_BILL:b1']), netReturnMinor: 0 });
        expect(bridge.groups.map((g) => [g.code, g.ledgerMinor])).toEqual(expect.arrayContaining([['TIMING', -1_600], ['NON_DEDUCTIBLE', 960]]));
        expect(bridge.needsSignoff).toEqual(expect.arrayContaining(['TIMING', 'NON_DEDUCTIBLE']));
    });
});
