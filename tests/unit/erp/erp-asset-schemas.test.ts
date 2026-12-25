/** What the asset routes accept and refuse before a usecase runs (Inflect Business P18.1). */
import {
    ErpAssetDraftBody, ErpAssetEventBody, ErpAssetExportQuery, ErpAssetListQuery, ErpAssetStepBody, ErpDepreciationPrepareBody,
} from '@/app-layer/schemas/erp/assets.schemas';

const draft = (over: Record<string, unknown> = {}, component: Record<string, unknown> = {}) => ({
    commandId: 'command-1', label: 'Laptop', classId: 'class-1', source: { kind: 'SUPPLIER_BILL', billId: 'bill-1' }, reference: 'INV-1',
    acquiredOn: '2026-01-10', inServiceOn: '2026-01-10', components: [{ label: 'Laptop', cost: '1200.00', ...component }], ...over,
});

describe('a draft', () => {
    it('reads decimal text as whole cents', () => {
        const read = ErpAssetDraftBody.parse(draft({}, { residual: '0', priorBook: '0.10' }));
        expect(read.components[0]).toMatchObject({ costMinor: 120_000, residualMinor: 0, priorBookMinor: 10 });
    });

    it.each([
        ['a JSON number', { cost: 1200 }],
        ['a minus', { cost: '-1.00' }],
        ['a third decimal', { cost: '1.005' }],
        ['an exponent', { cost: '1e3' }],
        ['a computed figure', { costMinor: 120_000 }],
        ['a rate above the whole', { taxRateBp: 10_001 }],
    ])('refuses %s', (_name, component) => {
        expect(ErpAssetDraftBody.safeParse(draft({}, component)).success).toBe(false);
    });

    it.each([
        ['a tenant', { tenantId: 't' }],
        ['a status', { assetStatus: 'ACTIVE' }],
        ['a source it does not know', { source: { kind: 'GIFT' } }],
        ['a source with another one\'s fields', { source: { kind: 'OPENING', openingPeriod: '2026-01', billId: 'bill-1' } }],
        ['no component', { components: [] }],
        ['an empty share', { shares: [{ costCenter: 'A', shareBp: 0 }] }],
    ])('refuses %s', (_name, over) => {
        expect(ErpAssetDraftBody.safeParse(draft(over)).success).toBe(false);
    });
});

describe('a change, a step and a query', () => {
    const change = (c: Record<string, unknown>) => ({ commandId: 'command-2', effectiveOn: '2026-05-10', reference: 'PROT-1', change: c });

    it('reads each kind of change', () => {
        expect(ErpAssetEventBody.parse(change({ kind: 'DISPOSAL', proceeds: '0' })).change).toEqual({ kind: 'DISPOSAL', proceedsMinor: 0 });
        expect(ErpAssetEventBody.parse(change({ kind: 'IMPAIRMENT', components: [{ componentNo: 1, amount: '50.50' }] })).change)
            .toEqual({ kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 5_050 }] });
        expect(ErpAssetEventBody.parse(change({ kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 24, residual: '100.00' }] })).change)
            .toEqual({ kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 24, residualMinor: 10_000 }] });
        expect(ErpAssetEventBody.safeParse(change({ kind: 'DISPOSAL', proceeds: '0', gain: '10.00' })).success).toBe(false);
        expect(ErpAssetEventBody.safeParse(change({ kind: 'SPLIT' })).success).toBe(false);
    });

    it('asks a step for the version it read, and nothing else', () => {
        expect(ErpAssetStepBody.safeParse({}).success).toBe(false);
        expect(ErpAssetStepBody.safeParse({ expectedVersion: 1, approvedByUserId: 'u' }).success).toBe(false);
        expect(ErpDepreciationPrepareBody.safeParse({ commandId: 'command-3', periodCode: '2026-13' }).success).toBe(false);
    });

    it('bounds a list and names a real month', () => {
        expect(ErpAssetListQuery.parse({ limit: '50' }).limit).toBe(50);
        expect(ErpAssetListQuery.safeParse({ limit: '500' }).success).toBe(false);
        expect(ErpAssetListQuery.safeParse({ assetStatus: 'SOLD' }).success).toBe(false);
        expect(ErpAssetExportQuery.safeParse({}).success).toBe(false);
    });
});
