/** Inflect Business P17.3: the bridge between the VAT accounts and the return. */
import { BRIDGE_GROUPS, BRIDGE_SIGNOFF_CODES, buildBridge, type BridgeEntryFact, type LedgerVatFact } from '@/lib/erp/vat/bridge';

const sale = { kind: 'SALES_DOCUMENT' as const, id: 's1' };
const bill = { kind: 'SUPPLIER_BILL' as const, id: 'b1' };
const journal = (id: string, source: LedgerVatFact['source'], netMinor: number): LedgerVatFact => ({ journalId: id, journalNumber: 1, source, netMinor });
const fact = (entryId: string, source: BridgeEntryFact['source'], over: Partial<BridgeEntryFact> = {}): BridgeEntryFact => ({
    entryId, source, outputMinor: 0, fullCreditMinor: 0, partialTaxMinor: 0, partialCreditMinor: 0, nonDeductibleMinor: 0, adjustmentMinor: 0,
    selfCharged: false, corrects: false, ...over,
});
const bridge = (ledger: LedgerVatFact[], entries: BridgeEntryFact[], netReturnMinor: number, elsewhere: string[] = []) =>
    buildBridge({ ledger, entries, netReturnMinor, reportedElsewhere: new Set(elsewhere) });
const shape = (b: ReturnType<typeof bridge>) => Object.fromEntries(b.groups.map((g) => [g.code, g.differenceMinor]));

describe('the VAT bridge', () => {
    it('needs no signature when every document is posted as it is reported', () => {
        const b = bridge([journal('j1', sale, 8000), journal('j2', bill, -3000)],
            [fact('e1', sale, { outputMinor: 8000 }), fact('e2', bill, { fullCreditMinor: 3000 })], 5000);
        expect(b).toMatchObject({ ledgerMinor: 5000, returnMinor: 5000, differenceMinor: 0, needsSignoff: [] });
    });

    it.each([
        ['TIMING', [], [fact('e', sale, { outputMinor: 100 })], 100, []],
        ['TIMING', [journal('j', sale, 100)], [], 0, ['SALES_DOCUMENT:s1']],
        ['UNEXPLAINED', [journal('j', sale, 100)], [], 0, []],
        ['UNEXPLAINED', [journal('j', sale, 90)], [fact('e', sale, { outputMinor: 100 })], 100, []],
        ['LEDGER_ONLY', [journal('j', null, -700)], [], 0, []],
        ['NON_DEDUCTIBLE', [journal('j', bill, -200)], [fact('e', bill, { nonDeductibleMinor: 200 })], 0, []],
        ['PARTIAL', [journal('j', bill, -200)], [fact('e', bill, { partialTaxMinor: 200, partialCreditMinor: 74 })], -74, []],
        ['PRIOR_CORRECTION', [], [fact('e', sale, { outputMinor: -500, corrects: true })], -500, []],
        ['SELF_CHARGE', [], [fact('e', bill, { outputMinor: 400, selfCharged: true })], 400, []],
    ] as const)('puts a difference in %s and asks for a signature', (code, ledger, entries, net, elsewhere) => {
        const b = bridge([...ledger], [...entries], net, [...elsewhere]);
        expect(b.needsSignoff).toEqual([code]);
        expect(shape(b)[code]).toBe(b.differenceMinor);
        expect(b.returnMinor).toBe(net);
    });

    it('splits a bill that is part partial credit and part cost', () => {
        const b = bridge([journal('j', bill, -500)], [fact('e', bill, { partialTaxMinor: 200, partialCreditMinor: 74, nonDeductibleMinor: 300 })], -74);
        expect(shape(b)).toEqual({ NON_DEDUCTIBLE: 300, PARTIAL: 126 });
        expect(b.differenceMinor).toBe(426);
    });

    it('keeps the cent the coefficient leaves, and a group whose items cancel out still needs a person', () => {
        expect(shape(bridge([], [], -1))).toEqual({ PARTIAL: -1 });
        const b = bridge([journal('j1', null, 300), journal('j2', null, -300)], [], 0);
        expect(b).toMatchObject({ differenceMinor: 0, needsSignoff: ['LEDGER_ONLY'] });
    });

    it('has at least one reason for every group that can need one', () => {
        expect(Object.keys(BRIDGE_SIGNOFF_CODES).sort()).toEqual(BRIDGE_GROUPS.filter((g) => g !== 'MATCHED').sort());
        expect(Object.values(BRIDGE_SIGNOFF_CODES).every((c) => c.length > 0)).toBe(true);
    });
});
