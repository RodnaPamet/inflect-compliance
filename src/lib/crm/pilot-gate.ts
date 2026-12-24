/**
 * CRM's pilot expansion gate (Inflect Business P13.3). Pure: no database, no
 * clock but the one passed in.
 *
 * CRM is piloted in one workspace with ERP, GRC and Audit off, and expands
 * only after 24 hours with support and recovery evidence. The gate reads
 * what the database can prove (CRM held, no open restore hold, no duplicate
 * financial effect, no import left half done, optional channels off) and
 * names the three things only a person can attest (no tenant isolation
 * failure, no unresolved critical defect, the recovery target met). It is
 * ready only when every fact passes and the pilot has run 24 hours; the
 * attestations are always listed, never assumed.
 */

/** How long a pilot runs before CRM may expand. */
export const CRM_PILOT_MIN_MS = 24 * 60 * 60 * 1000;

export const CRM_PILOT_GATE_CODES = [
    /** The workspace does not hold CRM. */
    'CRM_NOT_HELD',
    /** No pilot start was given, or it is in the future. */
    'PILOT_START_INVALID',
    /** The pilot has run less than 24 hours. */
    'PILOT_UNDER_24_HOURS',
    /** CRM is held after a restore. */
    'RESTORE_HOLD_OPEN',
    /** A finance entry was handed off twice, issued twice, or both. */
    'DUPLICATE_FINANCIAL_EFFECT',
    /** An import is committing or paused half way. */
    'IMPORT_UNSETTLED',
    /** A mailbox or calendar is connected, or a campaign is past its draft, before its own gate. */
    'OPTIONAL_CHANNEL_LIVE',
] as const;
export type CrmPilotGateCode = (typeof CRM_PILOT_GATE_CODES)[number];

/** What only a person can attest; listed on every reading. */
export const CRM_PILOT_ATTESTATIONS = [
    'NO_TENANT_ISOLATION_FAILURE',
    'NO_UNRESOLVED_CRITICAL_DEFECT',
    'RECOVERY_TARGET_MET',
] as const;

export interface CrmPilotFacts {
    crmHeld: boolean;
    openRestoreHold: boolean;
    /** Finance entries with more than one financial effect. */
    duplicateFinancialEffects: number;
    unsettledImports: number;
    liveChannelConnections: number;
    campaignsPastDraft: number;
}

export interface CrmPilotGate {
    ready: boolean;
    codes: CrmPilotGateCode[];
    pilotHours: number | null;
    facts: CrmPilotFacts;
    attestationsRequired: readonly string[];
}

export function evaluateCrmPilotGate(facts: CrmPilotFacts, pilotStartedAt: Date | null, now: Date): CrmPilotGate {
    const codes: CrmPilotGateCode[] = [];
    if (!facts.crmHeld) codes.push('CRM_NOT_HELD');
    const elapsed = pilotStartedAt ? now.getTime() - pilotStartedAt.getTime() : NaN;
    if (!Number.isFinite(elapsed) || elapsed < 0) codes.push('PILOT_START_INVALID');
    else if (elapsed < CRM_PILOT_MIN_MS) codes.push('PILOT_UNDER_24_HOURS');
    if (facts.openRestoreHold) codes.push('RESTORE_HOLD_OPEN');
    if (facts.duplicateFinancialEffects > 0) codes.push('DUPLICATE_FINANCIAL_EFFECT');
    if (facts.unsettledImports > 0) codes.push('IMPORT_UNSETTLED');
    if (facts.liveChannelConnections > 0 || facts.campaignsPastDraft > 0) codes.push('OPTIONAL_CHANNEL_LIVE');
    return {
        ready: codes.length === 0,
        codes,
        pilotHours: Number.isFinite(elapsed) && elapsed >= 0 ? Math.floor(elapsed / 3_600_000) : null,
        facts,
        attestationsRequired: CRM_PILOT_ATTESTATIONS,
    };
}
