/** P27: ERP's release gate, on facts alone: what fails it, and what no fact can close. */
import { ERP_RELEASE_GATE_CODES, ERP_RELEASE_STILL_OPEN, ERP_RELEASE_STILL_OPEN_WITH_CRM, evaluateErpReleaseGate, type ErpReleaseFacts, type ErpReleaseGateCode } from '@/lib/erp/release-gate';

const good: ErpReleaseFacts = {
    withCrm: true, cutoverStatus: 'ACTIVE', nativeAreas: 5, areasNotMoved: 0, payrollMoved: true, lockedCloses: 1, reopenedCloses: 0, parallelMonths: 1, payrollComparisons: 2,
    openVariances: 0, duplicateDocuments: 0, duplicateSettlements: 0, duplicateFilings: 0, unsettledEffects: 0, unsettledTruncated: false, openRestoreHolds: 0,
    restoreDrills: 1, correctionDrills: 1, crmHandoffs: 1, rollbackDrills: 1,
};
const empty: ErpReleaseFacts = {
    ...good, cutoverStatus: null, nativeAreas: 0, payrollMoved: false, lockedCloses: 0, parallelMonths: 0, payrollComparisons: 0, restoreDrills: 0, correctionDrills: 0, crmHandoffs: 0, rollbackDrills: 0,
};
const FAILS: Record<ErpReleaseGateCode, Partial<ErpReleaseFacts>> = {
    CUTOVER_NOT_ACTIVE: { cutoverStatus: 'RETURNED' }, AREA_NOT_MOVED: { areasNotMoved: 1 }, CLOSE_NOT_LOCKED: { lockedCloses: 0 }, CLOSE_REOPENED: { reopenedCloses: 1 },
    PARALLEL_MONTH_MISSING: { parallelMonths: 0 }, PAYROLL_COMPARISON_MISSING: { payrollComparisons: 1 }, VARIANCE_UNEXPLAINED: { openVariances: 1 },
    DUPLICATE_DOCUMENT: { duplicateDocuments: 1 }, DUPLICATE_SETTLEMENT: { duplicateSettlements: 1 }, DUPLICATE_FILING: { duplicateFilings: 1 },
    EFFECT_UNSETTLED: { unsettledEffects: 1 }, RESTORE_HOLD_OPEN: { openRestoreHolds: 1 }, RESTORE_DRILL_MISSING: { restoreDrills: 0 },
    CORRECTION_DRILL_MISSING: { correctionDrills: 0 }, CRM_HANDOFF_MISSING: { crmHandoffs: 0 }, ROLLBACK_DRILL_MISSING: { rollbackDrills: 0 },
};

describe('the release gate', () => {
    it('passes on the facts and still lists what only people and production can say', () => {
        const gate = evaluateErpReleaseGate(good);
        expect(gate).toMatchObject({ factsPass: true, codes: [] });
        expect(gate.stillOpen).toEqual([...ERP_RELEASE_STILL_OPEN, ...ERP_RELEASE_STILL_OPEN_WITH_CRM]);
        expect(evaluateErpReleaseGate({ ...good, withCrm: false }).stillOpen).toEqual(ERP_RELEASE_STILL_OPEN);
    });

    it.each(ERP_RELEASE_GATE_CODES.map((code) => [code] as const))('%s fails it alone', (code) => {
        expect(evaluateErpReleaseGate({ ...good, ...FAILS[code] })).toMatchObject({ factsPass: false, codes: [code] });
    });

    it('reads a book with nothing in it as not passed', () => {
        expect(evaluateErpReleaseGate({ ...empty, withCrm: false }).codes).toEqual(['CUTOVER_NOT_ACTIVE', 'CLOSE_NOT_LOCKED', 'PARALLEL_MONTH_MISSING', 'RESTORE_DRILL_MISSING', 'CORRECTION_DRILL_MISSING']);
        expect(evaluateErpReleaseGate(empty).codes).toEqual(expect.arrayContaining(['CRM_HANDOFF_MISSING', 'ROLLBACK_DRILL_MISSING']));
    });

    it('asks for payroll and CRM proof only where they moved, and never trusts a cut-off list', () => {
        expect(evaluateErpReleaseGate({ ...good, payrollMoved: false, payrollComparisons: 0, withCrm: false, crmHandoffs: 0, rollbackDrills: 0 }).factsPass).toBe(true);
        expect(evaluateErpReleaseGate({ ...good, unsettledTruncated: true }).codes).toEqual(['EFFECT_UNSETTLED']);
        expect(evaluateErpReleaseGate({ ...good, cutoverStatus: 'CLOSED' }).factsPass).toBe(true);
    });
});
