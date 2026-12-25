/**
 * P20.3 — the bank's balance against the ledger's: every difference named, and
 * what cannot be named never hidden in another figure.
 */
import { reconcile, type ReconcileFacts } from '@/lib/erp/bank-reconcile';

const facts = (over: Partial<ReconcileFacts> = {}): ReconcileFacts => ({
    bankClosingMinor: 130000, firstOpeningMinor: 100000, movementsMinor: 30000, inBooksMinor: 30000, ledgerMinor: 130000, ledgerOpeningMinor: 100000, linesInReview: 0, otherCurrencyLines: 0, ...over,
});

test('equal on both sides is reconciled', () => {
    expect(reconcile(facts())).toEqual({ state: 'RECONCILED', differenceMinor: 0, startingDifferenceMinor: 0, unmatchedMinor: 0, onlyInBooksMinor: 0, unexplainedMinor: 0 });
});

test('an unmatched receipt explains the difference', () => {
    expect(reconcile(facts({ inBooksMinor: 0, ledgerMinor: 100000 }))).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', differenceMinor: 30000, unmatchedMinor: 30000, unexplainedMinor: 0 });
});

test('an entry the bank does not show is only in the books', () => {
    expect(reconcile(facts({ ledgerMinor: 125000 }))).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', differenceMinor: 5000, onlyInBooksMinor: -5000, unexplainedMinor: 0 });
});

test('two items that cancel are still named, never called reconciled', () => {
    expect(reconcile(facts({ inBooksMinor: 25000, ledgerMinor: 130000 }))).toMatchObject({ state: 'RECONCILED_WITH_ITEMS', differenceMinor: 0, unmatchedMinor: 5000, onlyInBooksMinor: 5000 });
});

test.each([
    ['a different start', { ledgerOpeningMinor: 99000, ledgerMinor: 129000 }, { startingDifferenceMinor: 1000 }],
    ['money no statement shows', { bankClosingMinor: 130250 }, { unexplainedMinor: 250 }],
    ['a ledger line in another currency', { otherCurrencyLines: 1 }, { differenceMinor: 0 }],
    ['a line nobody has decided', { linesInReview: 1 }, { differenceMinor: 0 }],
])('%s is not reconciled', (_n, over, want) => expect(reconcile(facts(over))).toMatchObject({ state: 'NOT_RECONCILED', ...want }));

test('no statement is never reconciled, whatever the ledger says', () => {
    expect(reconcile(facts({ bankClosingMinor: null, movementsMinor: 0, inBooksMinor: 0, firstOpeningMinor: 0, ledgerMinor: 0, ledgerOpeningMinor: 0 })).state).toBe('NO_STATEMENT');
});

test('the parts always add up to the difference', () => {
    for (let i = 0; i < 500; i++) {
        const n = () => Math.floor(Math.random() * 200000) - 100000;
        const f = facts({ bankClosingMinor: n(), firstOpeningMinor: n(), movementsMinor: n(), inBooksMinor: n(), ledgerMinor: n(), ledgerOpeningMinor: n() });
        const r = reconcile(f);
        expect(r.startingDifferenceMinor + r.unmatchedMinor - r.onlyInBooksMinor + r.unexplainedMinor).toBe(r.differenceMinor);
    }
});
