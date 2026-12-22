/**
 * P18 — the small checks the asset, close and statement commands share, each
 * with the value at its edge and the one past it.
 */
import { cleanShares, cleanMinor, cleanMonths, refuseBeforeEuro } from '@/app-layer/usecases/erp/assets/support';
import { assertVersion, assertWorking, cleanDay, closeAudit } from '@/app-layer/usecases/erp/close/support';
import { cleanEvidence, cleanPastDay, asStored } from '@/app-layer/usecases/erp/statements/support';
import { cleanFiscalYear, currencyOfYear } from '@/app-layer/usecases/erp/statements/source';

const field = (fn: () => unknown): string => {
    try {
        fn();
    } catch (err) {
        const e = err as { details?: { reason?: string; field?: string } };
        return `${e.details?.reason}:${e.details?.field}`;
    }
    return 'accepted';
};

describe('what an asset command takes', () => {
    it('shares add up to exactly the whole cost', () => {
        expect(cleanShares(undefined)).toEqual([{ costCenter: null, department: null, shareBp: 10_000 }]);
        expect(cleanShares([{ costCenter: 'cc-a', shareBp: 4_000 }, { costCenter: 'cc-b', shareBp: 6_000 }]).map((s) => s.costCenter)).toEqual(['CC-A', 'CC-B']);
        expect(field(() => cleanShares([{ costCenter: 'cc-a', shareBp: 9_999 }]))).toBe('ERP_ASSET_SHARES:shares');
        expect(field(() => cleanShares([{ costCenter: 'cc-a', shareBp: 5_000 }, { costCenter: 'CC-A', shareBp: 5_000 }]))).toBe('ERP_ASSET_SHARES:shares');
        expect(field(() => cleanShares(Array.from({ length: 21 }, () => ({ shareBp: 1 }))))).toBe('ERP_FIELD_INVALID:shares');
    });

    it('amounts and lives are whole and within bounds, and nothing is dated before the euro', () => {
        expect(cleanMinor(1, 'costMinor', 1)).toBe(1);
        for (const bad of [0, 1.5, '1', Number.MAX_SAFE_INTEGER]) expect(field(() => cleanMinor(bad, 'costMinor', 1))).toBe('ERP_FIELD_INVALID:costMinor');
        expect(cleanMonths(1200, 'lifeMonths')).toBe(1200);
        for (const bad of [0, 1201]) expect(field(() => cleanMonths(bad, 'lifeMonths'))).toBe('ERP_FIELD_INVALID:lifeMonths');
        expect(field(() => refuseBeforeEuro('2026-01-01', 'acquiredOn'))).toBe('accepted');
        expect(field(() => refuseBeforeEuro('2025-12-31', 'acquiredOn'))).toBe('ERP_ASSET_BEFORE_EURO:acquiredOn');
    });
});

describe('what a close command takes', () => {
    it('works only on a run that is not finished', () => {
        for (const closeStatus of ['OPEN', 'PROVISIONAL']) expect(() => assertWorking({ closeStatus })).not.toThrow();
        expect(() => assertWorking({ closeStatus: 'LOCKED' })).toThrow('This close is finished.');
    });

    it('names a version and a real day', () => {
        expect(assertVersion(1)).toBe(1);
        for (const bad of [0, 1.5, '1', undefined]) expect(field(() => assertVersion(bad))).toBe('ERP_FIELD_INVALID:expectedVersion');
        expect(cleanDay('2026-02-28', 'day')).toBe('2026-02-28');
        expect(field(() => cleanDay('2026-02-30', 'day'))).toBe('ERP_FIELD_INVALID:day');
    });

    it('names the month and the revision in every audit row', () => {
        expect(closeAudit('erp_close_started', { bookId: 'b', periodCode: '2026-01', revision: 2 }, { lines: 3 }))
            .toEqual({ category: 'custom', event: 'erp_close_started', bookId: 'b', periodCode: '2026-01', revision: 2, lines: 3 });
    });
});

describe('what a statement command takes', () => {
    it('evidence carries the fingerprint of the file, in lower case', () => {
        const sha256 = 'a'.repeat(64);
        expect(cleanEvidence({ evidenceReference: ' DMS-1 ', sha256 }, 'audit')).toEqual({ evidenceReference: 'DMS-1', sha256 });
        expect(field(() => cleanEvidence({ evidenceReference: 'DMS-1', sha256: sha256.toUpperCase() }, 'audit'))).toBe('ERP_FIELD_INVALID:audit.sha256');
    });

    it('a day is past in Sofia, and not before the statements', () => {
        // 23:30 UTC on 1 March is 2 March in Sofia.
        const now = new Date('2027-03-01T23:30:00Z');
        expect(cleanPastDay('2027-03-02', 'signedOn', now)).toBe('2027-03-02');
        expect(field(() => cleanPastDay('2027-03-03', 'signedOn', now))).toBe('ERP_FIELD_INVALID:signedOn');
        expect(field(() => cleanPastDay('2027-02-01', 'signedOn', now, '2027-02-02'))).toBe('ERP_FIELD_INVALID:signedOn');
    });

    it('a year is kept in the currency of its January, and a value reads as it was stored', () => {
        expect([currencyOfYear(2025), currencyOfYear(2026)]).toEqual(['BGN', 'EUR']);
        expect(field(() => cleanFiscalYear(1999))).toBe('ERP_FIELD_INVALID:fiscalYear');
        expect(asStored({ a: undefined, on: new Date(0) })).toEqual({ on: '1970-01-01T00:00:00.000Z' });
    });
});
