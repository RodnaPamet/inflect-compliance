/**
 * The electrical checks and what each follows (Islestone module A34a;
 * Islestone's `src/lib/electrical/checks/catalogue.ts`, sub-phase 4.6c, same
 * licensor; its owner decisions 406 and 407; the 4.6 map's "Electrical rule
 * checks on connectivity" and "Calculations"; its ADR 0006 "Electrical check").
 *
 * Each check is informational: its result is "Within limits", "Warning" or
 * "Not checked" (a value it needs is missing), never a verification. A
 * check's basis is one of three:
 *
 *   - `drawing`: the drawing's own connections (the connectivity rules);
 *   - `manufacturer`: a limit the manufacturer states (the MPPT window, the
 *     input's operating current, the DC/AC ratio the inverter allows);
 *   - `standard`: the standard and edition its rule is taken from, named on
 *     every result (decision 407: a new edition is a reviewed change here).
 *
 * The editions are the current ones the 4.6 map lists ("Standard editions").
 * The formulas are the map's ("Calculations"), from secondary sources: the
 * standards' own text was not read when they were written (Islestone's `docs/electrical.md`,
 * "Checks", says so). 4.6f's two combiner box checks apply the map's own
 * Voc,max and design current to a combiner box's ratings, after the same
 * edition of IEC 62548-1, likewise not read against its text; no check
 * judges a medium-voltage symbol (decision 400: no operator data,
 * short-circuit level or protection coordination).
 *
 * Client-safe and pure.
 */

/** The three results (decision 407; Islestone's ADR 0006 bans Pass and Fail for them). */
export const CHECK_STATUSES = ['warning', 'notChecked', 'withinLimits'] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

/** IEC 62548-1:2023 with its 2025 amendment: the PV array's design (string voltage, currents, string fuses). */
export const IEC_62548_1 = 'IEC 62548-1:2023+AMD1:2025';
/** IEC 60364-5-52, consolidated edition 3.1 (2024): the informative Annex G's voltage drop. */
export const IEC_60364_5_52 = 'IEC 60364-5-52, consolidated edition 3.1 (2024), Annex G';
/** IEC 60364-7-712:2025: PV installations (the AC protection, the RCD type, the DC surge protection). */
export const IEC_60364_7_712 = 'IEC 60364-7-712:2025';

/**
 * IEC 60445:2021, the identification of equipment terminals and conductors:
 * where a multi-line drawing's core names come from (`+` and `−` for DC; L1,
 * L2, L3 and N for AC; 4.6h). Named in Islestone's `docs/electrical.md`, never on a
 * result: the polarity and phase-to-neutral checks judge the drawing's own
 * connections (basis `drawing`), and the standard's text was not read.
 */
export const IEC_60445 = 'IEC 60445:2021';

export type CheckBasis = { kind: 'drawing' } | { kind: 'manufacturer' } | { kind: 'standard'; reference: string };

export interface CheckDefinition {
    group: 'connectivity' | 'calculation';
    basis: CheckBasis;
}

const DRAWING: CheckBasis = { kind: 'drawing' };
const MANUFACTURER: CheckBasis = { kind: 'manufacturer' };
const standard = (reference: string): CheckBasis => ({ kind: 'standard', reference });

/** Every check, in the order the panel lists them within a result's status. */
export const ELECTRICAL_CHECKS = {
    // Connectivity (the map's "Electrical rule checks on connectivity").
    unconnectedSymbol: { group: 'connectivity', basis: DRAWING },
    unconnectedTerminal: { group: 'connectivity', basis: DRAWING },
    looseConductorEnd: { group: 'connectivity', basis: DRAWING },
    systemMismatch: { group: 'connectivity', basis: DRAWING },
    outputsJoined: { group: 'connectivity', basis: DRAWING },
    stringOnTwoInputs: { group: 'connectivity', basis: DRAWING },
    mixedStringsOnInput: { group: 'connectivity', basis: DRAWING },
    // The multi-line drawing's cores (4.6h; the map's "In a multi-line drawing
    // only (4.6h; decision 404): polarity reversed (+ to −), and a phase
    // conductor to a neutral terminal"): the drawing's own connections, the
    // cores named after IEC 60445 (`IEC_60445`), whose text was not read.
    polarityReversed: { group: 'connectivity', basis: DRAWING },
    phaseToNeutral: { group: 'connectivity', basis: DRAWING },
    // Calculations (the map's "Calculations").
    stringVoltageInverter: { group: 'calculation', basis: standard(IEC_62548_1) },
    stringVoltageModule: { group: 'calculation', basis: standard(IEC_62548_1) },
    mpptWindow: { group: 'calculation', basis: MANUFACTURER },
    mpptShortCircuitCurrent: { group: 'calculation', basis: standard(IEC_62548_1) },
    mpptOperatingCurrent: { group: 'calculation', basis: MANUFACTURER },
    dcAcRatio: { group: 'calculation', basis: MANUFACTURER },
    stringFuses: { group: 'calculation', basis: standard(IEC_62548_1) },
    voltageDrop: { group: 'calculation', basis: standard(IEC_60364_5_52) },
    breakerInverter: { group: 'calculation', basis: standard(IEC_60364_7_712) },
    rcdType: { group: 'calculation', basis: standard(IEC_60364_7_712) },
    spdVoltage: { group: 'calculation', basis: standard(IEC_60364_7_712) },
    // Utility scale (4.6f; decision 400: "combiner boxes at scale"): the map's
    // own Voc,max and design current, judged against a combiner box's ratings.
    combinerVoltage: { group: 'calculation', basis: standard(IEC_62548_1) },
    combinerCurrent: { group: 'calculation', basis: standard(IEC_62548_1) },
} as const satisfies Record<string, CheckDefinition>;
export type ElectricalCheckId = keyof typeof ELECTRICAL_CHECKS;
export const ELECTRICAL_CHECK_IDS = Object.keys(ELECTRICAL_CHECKS) as ElectricalCheckId[];

/** A named value a result shows: an input, a computed figure or a limit, with its unit (none for a count or a ratio). */
export interface CheckValue {
    name: string;
    value: number | string;
    unit?: string;
}

/** One check's result about one part of the drawing. */
export interface ElectricalCheckResult {
    /** Stable for one check over one subject: the check, its subjects and its terminal. */
    key: string;
    check: ElectricalCheckId;
    status: CheckStatus;
    /** The shapes it is about, the first the one it is mainly about; markers go on them. */
    subjects: string[];
    /** The terminal it is about (an unconnected terminal, an MPPT input, a mismatched end). */
    terminalId?: string;
    /** Why, in a word a message names: a connectivity reason, or what made a check impossible. */
    reason?: string;
    inputs: CheckValue[];
    /** What the check computed (a string's highest voltage, a voltage drop). */
    figures: CheckValue[];
    /** What it was compared with. */
    limits: CheckValue[];
    /** The values it needs and the drawing lacks (`notChecked`): field names, design basis names or a part's name. */
    missing: string[];
}

const STATUS_ORDER: Record<CheckStatus, number> = { warning: 0, notChecked: 1, withinLimits: 2 };
const CHECK_ORDER = new Map(ELECTRICAL_CHECK_IDS.map((id, i) => [id, i]));

/** Warnings first, then what could not be checked, then what is within limits; by check, then key. */
export function compareResults(a: ElectricalCheckResult, b: ElectricalCheckResult): number {
    return (
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        CHECK_ORDER.get(a.check)! - CHECK_ORDER.get(b.check)! ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    );
}
