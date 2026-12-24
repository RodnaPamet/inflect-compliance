/**
 * ERP's release gate (Inflect Business P27). Pure: no database, no clock.
 *
 * It reads what the database can prove about one company's books and names each
 * fact that does not pass. It never says "released": capacity, a bank, НАП, the
 * SAF-T checker, the accountant and the signatures are outside the database, so
 * they are listed as open on every reading, whatever the facts say. Nothing found
 * is a refusal, never a pass: no locked month is not a clean close.
 */
export const ERP_RELEASE_GATE_CODES = [
    /** No area of the book is ERP's, or the move was abandoned or handed back. */
    'CUTOVER_NOT_ACTIVE',
    /** An area is still planned or frozen. */
    'AREA_NOT_MOVED',
    /** No month since the move is closed and locked. */
    'CLOSE_NOT_LOCKED',
    /** A closed month was opened again and not locked since. */
    'CLOSE_REOPENED',
    /** No parallel month is signed off, here or in the rehearsal workspace. */
    'PARALLEL_MONTH_MISSING',
    /** Payroll moved without two compared payrolls. */
    'PAYROLL_COMPARISON_MISSING',
    /** A difference with the former system has no cause. */
    'VARIANCE_UNEXPLAINED',
    /** One sale has two live invoices, from ERP or from the former system. */
    'DUPLICATE_DOCUMENT',
    /** More was paid or matched than was owed. */
    'DUPLICATE_SETTLEMENT',
    /** One content was received twice by an authority. */
    'DUPLICATE_FILING',
    /** Something went out and nobody confirmed how it ended. */
    'EFFECT_UNSETTLED',
    /** The workspace is held after a restore. */
    'RESTORE_HOLD_OPEN',
    'RESTORE_DRILL_MISSING',
    'CORRECTION_DRILL_MISSING',
    /** With CRM: no CRM sale became an ERP invoice yet. */
    'CRM_HANDOFF_MISSING',
    /** With CRM: nobody proved that one of the two can go back alone. */
    'ROLLBACK_DRILL_MISSING',
] as const;
export type ErpReleaseGateCode = (typeof ERP_RELEASE_GATE_CODES)[number];

/** What only people or production can say; listed on every reading. */
export const ERP_RELEASE_STILL_OPEN = [
    'U08_PRODUCTION_CAPACITY',
    'U10_ACCOUNTANT_READING',
    'U11_SAFT_CHECKER',
    'U12_BANK_CHANNEL',
    'U17_NAP_CHANNELS',
    'SIGNATURES',
] as const;
/** The same for CRM and ERP together. */
export const ERP_RELEASE_STILL_OPEN_WITH_CRM = [
    'CRM_ERP_EVENTS_RECONCILED',
    'EACH_MODULE_DISCONNECTED',
] as const;
export type ErpReleaseOpenItem = (typeof ERP_RELEASE_STILL_OPEN)[number] | (typeof ERP_RELEASE_STILL_OPEN_WITH_CRM)[number];

export const ERP_RELEASE_PAYROLL_COMPARISONS = 2;

export interface ErpReleaseFacts {
    readonly withCrm: boolean;
    readonly cutoverStatus: string | null;
    readonly nativeAreas: number;
    readonly areasNotMoved: number;
    readonly payrollMoved: boolean;
    readonly lockedCloses: number;
    readonly reopenedCloses: number;
    readonly parallelMonths: number;
    readonly payrollComparisons: number;
    readonly openVariances: number;
    readonly duplicateDocuments: number;
    readonly duplicateSettlements: number;
    readonly duplicateFilings: number;
    readonly unsettledEffects: number;
    /** A register was longer than one reading takes, so the count above is not whole. */
    readonly unsettledTruncated: boolean;
    readonly openRestoreHolds: number;
    readonly restoreDrills: number;
    readonly correctionDrills: number;
    readonly crmHandoffs: number;
    readonly rollbackDrills: number;
}

export interface ErpReleaseGate {
    /** The database's facts pass. Never the whole gate: `stillOpen` is what remains. */
    readonly factsPass: boolean;
    readonly codes: ErpReleaseGateCode[];
    readonly facts: ErpReleaseFacts;
    readonly stillOpen: readonly ErpReleaseOpenItem[];
}

export function evaluateErpReleaseGate(facts: ErpReleaseFacts): ErpReleaseGate {
    const fails: Record<ErpReleaseGateCode, boolean> = {
        CUTOVER_NOT_ACTIVE: !(facts.cutoverStatus === 'ACTIVE' || facts.cutoverStatus === 'CLOSED') || facts.nativeAreas < 1,
        AREA_NOT_MOVED: facts.areasNotMoved > 0,
        CLOSE_NOT_LOCKED: facts.lockedCloses < 1,
        CLOSE_REOPENED: facts.reopenedCloses > 0,
        PARALLEL_MONTH_MISSING: facts.parallelMonths < 1,
        PAYROLL_COMPARISON_MISSING: facts.payrollMoved && facts.payrollComparisons < ERP_RELEASE_PAYROLL_COMPARISONS,
        VARIANCE_UNEXPLAINED: facts.openVariances > 0,
        DUPLICATE_DOCUMENT: facts.duplicateDocuments > 0,
        DUPLICATE_SETTLEMENT: facts.duplicateSettlements > 0,
        DUPLICATE_FILING: facts.duplicateFilings > 0,
        EFFECT_UNSETTLED: facts.unsettledEffects > 0 || facts.unsettledTruncated,
        RESTORE_HOLD_OPEN: facts.openRestoreHolds > 0,
        RESTORE_DRILL_MISSING: facts.restoreDrills < 1,
        CORRECTION_DRILL_MISSING: facts.correctionDrills < 1,
        CRM_HANDOFF_MISSING: facts.withCrm && facts.crmHandoffs < 1,
        ROLLBACK_DRILL_MISSING: facts.withCrm && facts.rollbackDrills < 1,
    };
    const codes = ERP_RELEASE_GATE_CODES.filter((c) => fails[c]);
    return {
        factsPass: codes.length === 0,
        codes,
        facts,
        stillOpen: facts.withCrm ? [...ERP_RELEASE_STILL_OPEN, ...ERP_RELEASE_STILL_OPEN_WITH_CRM] : ERP_RELEASE_STILL_OPEN,
    };
}
