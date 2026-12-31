/**
 * The figures a migration client recomputes from the rows it received: what
 * an amount must look like, what a row that lacks a figure adds, and that a
 * figure only one side has is a difference.
 */
import {
    compareCrmMigrationSummaries,
    decimalToMinor,
    documentDigestInput,
    minorToDecimal,
    summarizeCrmMigrationRows,
    type CrmMigrationKind,
    type CrmMigrationRow,
} from '@/lib/crm/migration';

const digits = (currency: string) => (currency === 'JPY' ? 0 : 2);
const summarize = (rows: Partial<Record<CrmMigrationKind, readonly CrmMigrationRow[]>>) =>
    summarizeCrmMigrationRows(rows, digits, (text) => `digest of ${JSON.stringify(text)}`);

describe('an amount', () => {
    it('is read exactly, a negative one included', () => {
        expect(decimalToMinor(' -12.5 ', 2)).toBe(BigInt(-1250));
        expect(minorToDecimal(BigInt(-1250), 2)).toBe('-12.50');
        expect(minorToDecimal(BigInt(-7), 0)).toBe('-7');
        expect(minorToDecimal(BigInt(7), 0)).toBe('7');
    });

    it('is refused when it is not decimal text, or carries more decimals than its currency has', () => {
        for (const text of ['', '1,50', '1e3', '.5', '1.']) {
            expect(() => decimalToMinor(text, 2)).toThrow(new RangeError(`Not a decimal amount: ${text}`));
        }
        expect(() => decimalToMinor('1.005', 2)).toThrow(new RangeError('Too many decimals: 1.005'));
        expect(() => decimalToMinor('1.0', 0)).toThrow(RangeError);
    });
});

describe('the figures of a set of rows', () => {
    it('are all zero for no rows', () => {
        expect(summarize({})).toMatchObject({
            currencyTotals: { deals: {}, quoteRevisionsGross: {} },
            timeline: { byKind: {}, linkedTo: { account: 0, person: 0, lead: 0 } },
            documents: { count: 0, totalBytes: 0, digest: 'digest of ""' },
        });
    });

    it('total each currency apart, in currency order, and leave out a row with no amount or no currency', () => {
        const summary = summarize({
            deals: [
                { id: 'd1', currency: 'USD', amount: '1.00' },
                { id: 'd2', currency: 'EUR', amount: null },
                { id: 'd3', currency: null, amount: '9.00' },
                { id: 'd4', currency: 'BGN', amount: '2.00' },
            ],
            'quote-revisions': [
                { id: 'q1', currency: 'EUR', gross: '10.10' },
                { id: 'q2', currency: 'EUR', gross: '0.95' },
                { id: 'q3', currency: 'JPY', gross: '500' },
                { id: 'q4', currency: 'EUR' },
                { id: 'q5', gross: '3.00' },
            ],
        });
        expect(Object.entries(summary.currencyTotals.deals)).toEqual([['BGN', '2.00'], ['USD', '1.00']]);
        expect(summary.currencyTotals.quoteRevisionsGross).toEqual({ EUR: '11.05', JPY: '500' });
        // Left out of the total, never out of the count.
        expect(summary.counts).toMatchObject({ deals: 4, 'quote-revisions': 5 });
    });

    it('count which record each timeline fact names, and a fact with no kind under ?', () => {
        expect(
            summarize({
                'timeline-links': [
                    { id: 't1', kind: 'NOTE', accountId: 'a1', personId: 'p1', leadId: null },
                    { id: 't2', kind: 'NOTE', accountId: null, personId: null, leadId: 'l1' },
                    { id: 't3' },
                ],
            }).timeline,
        ).toEqual({ byKind: { NOTE: 2, '?': 1 }, linkedTo: { account: 1, person: 1, lead: 1 } });
    });

    it('digest the documents that name both an id and a checksum', () => {
        expect(
            summarize({
                documents: [
                    { id: 'b', sha256: 'bb', sizeBytes: 3 },
                    { id: 'a', sha256: 'aa' },
                    { id: 'c', sizeBytes: 5 },
                    { sha256: 'dd' },
                ],
            }).documents,
        ).toEqual({ count: 2, totalBytes: 8, digest: 'digest of "a:aa\\nb:bb"' });
        // Two rows of one id keep the order they came in.
        expect(documentDigestInput([{ id: 'a', sha256: '2' }, { id: 'a', sha256: '1' }])).toBe('a:2\na:1');
    });
});

it('a figure only one side has is a difference, null on the other', () => {
    const source = summarize({ deals: [{ id: 'd1', ownerUserId: 'u1', currency: 'EUR', amount: '5.00' }] });
    const target = summarize({ deals: [{ id: 'd1', ownerUserId: 'u2', currency: 'USD', amount: '5.00' }] });
    expect(compareCrmMigrationSummaries(source, target)).toEqual([
        { path: 'owners.deals.u1', expected: 1, actual: null },
        { path: 'owners.deals.u2', expected: null, actual: 1 },
        { path: 'currencyTotals.deals.EUR', expected: '5.00', actual: null },
        { path: 'currencyTotals.deals.USD', expected: null, actual: '5.00' },
    ]);
});
