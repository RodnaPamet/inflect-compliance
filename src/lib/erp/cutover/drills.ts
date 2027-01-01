/**
 * The drills a company runs before ERP takes over (Inflect Business P27.2),
 * and which of them count. Pure, and safe in the browser.
 *
 * A drill is a record of something somebody did, with what was measured. Only
 * one that passed and was confirmed by its review counts; a failed one stays.
 */
export const ERP_DRILL_KINDS = [
    'NAP_OUTAGE', 'REJECTED_FILE', 'AUTHORIZED_FALLBACK', 'DEADLINE_TIMEOUT', 'SIGNER_LOST', 'RESTORE', 'SECOND_WRITER', 'ROLLBACK', 'CORRECTION', 'CAPACITY',
] as const;
export type ErpDrillKind = (typeof ERP_DRILL_KINDS)[number];

/** The drills about filing with the authorities. */
export const ERP_FILING_DRILL_KINDS = ['NAP_OUTAGE', 'REJECTED_FILE', 'AUTHORIZED_FALLBACK', 'DEADLINE_TIMEOUT', 'SIGNER_LOST'] as const satisfies readonly ErpDrillKind[];

export const ERP_DRILL_OUTCOMES = ['PASSED', 'FAILED'] as const;
export type ErpDrillOutcome = (typeof ERP_DRILL_OUTCOMES)[number];

export type ErpDrillMeasures = Readonly<Record<string, number>>;

const MEASURE_CODE = /^[A-Z][A-Z0-9_]{1,39}$/;
export const ERP_DRILL_MEASURES_MAX = 20;

/** Codes with whole numbers, in order, or null. At least one: a drill that measured nothing shows nothing. */
export function readDrillMeasures(value: unknown): ErpDrillMeasures | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const rows = Object.entries(value as Record<string, unknown>);
    if (rows.length === 0 || rows.length > ERP_DRILL_MEASURES_MAX) return null;
    if (!rows.every(([code, n]) => MEASURE_CODE.test(code) && Number.isSafeInteger(n) && (n as number) >= 0)) return null;
    return Object.fromEntries((rows as Array<[string, number]>).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export interface ErpDrillFact {
    readonly id: string;
    readonly drillKind: string;
    readonly drillOutcome: string;
    readonly reviewOutcome: string | null;
    readonly finishedAt: Date;
    readonly approvedAlone: boolean;
}

export interface ErpDrillStanding {
    readonly drillId: string;
    readonly finishedAt: Date;
    readonly ageDays: number;
    /** The person who ran it confirmed it too, which the book allows. */
    readonly approvedAlone: boolean;
}

export const drillCounts = (d: Pick<ErpDrillFact, 'drillOutcome' | 'reviewOutcome'>): boolean => d.drillOutcome === 'PASSED' && d.reviewOutcome === 'CONFIRMED';

/** The newest REVIEWED drill of each kind when it counts, or null for the kind. One that failed later, or was refused, takes the place of an older pass. */
export function drillStanding(drills: readonly ErpDrillFact[], now: Date): Record<ErpDrillKind, ErpDrillStanding | null> {
    const of = (kind: ErpDrillKind): ErpDrillStanding | null => {
        const newest = drills.filter((d) => d.drillKind === kind && d.reviewOutcome !== null).sort((a, b) => b.finishedAt.getTime() - a.finishedAt.getTime())[0];
        if (!newest || !drillCounts(newest)) return null;
        return { drillId: newest.id, finishedAt: newest.finishedAt, ageDays: Math.floor((now.getTime() - newest.finishedAt.getTime()) / 86_400_000), approvedAlone: newest.approvedAlone };
    };
    return Object.fromEntries(ERP_DRILL_KINDS.map((k) => [k, of(k)])) as Record<ErpDrillKind, ErpDrillStanding | null>;
}
