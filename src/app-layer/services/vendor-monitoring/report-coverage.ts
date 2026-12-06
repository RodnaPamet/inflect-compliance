/**
 * ISA 402 report coverage (#6017): does a service organisation's SOC 1 Type 2
 * report, extended by a bridge letter, cover the workspace's last completed
 * financial year up to its year end?
 *
 * Pure: no database, no clock of its own. The monitor run and the posture read
 * both call `evaluateReportCoverage`, so the vendor page and the posture event
 * can never disagree.
 *
 * The grades, decided by the owner (2026-12-05):
 *
 *   NOT_APPLICABLE         the vendor has no SOC 1 report or bridge letter on
 *                          record, so it is not relied on this way.
 *   NOT_MEASURED           the workspace has not set its financial year end.
 *                          Never assume 31 December.
 *   COVERED                the period reaches the year end.
 *   GAP                    an uncovered gap of up to three months. MEDIUM.
 *   GAP_OVER_THREE_MONTHS  a longer gap. HIGH.
 *   NO_TYPE2               no SOC 1 Type 2 with a known period overlaps the
 *                          year. HIGH. A Type 1 describes design at one date
 *                          and evidences no period.
 *
 * Rules that are easy to undo:
 *
 *   - A report with no known period counts for nothing. It is reported in
 *     `reportsWithoutPeriod`, never read as covering the year.
 *   - A bridge letter extends coverage only from where the report ends: it
 *     must start no later than the day after the covered end (or name no
 *     start), and only a bridge letter, never a SOC 2, extends a SOC 1.
 *   - The year judged is the last COMPLETED one, the year an auditor audits.
 */
import {
    financialYearStart,
    latestCompletedYearEnd,
    type FinancialYearEnd,
} from '@/lib/financial-year-end';

export interface CoverageReport {
    documentId: string;
    /** `VendorDocument.type`. */
    type: string;
    periodStart: Date | null;
    periodEnd: Date | null;
    /** Where the period came from: typed on the document, or read by extraction. */
    periodSource: 'RECORDED' | 'EXTRACTED' | null;
}

export type CoverageGrade =
    | 'NOT_APPLICABLE'
    | 'NOT_MEASURED'
    | 'COVERED'
    | 'GAP'
    | 'GAP_OVER_THREE_MONTHS'
    | 'NO_TYPE2';

export interface CoverageVerdict {
    grade: CoverageGrade;
    /** The financial year judged; null when not measured or not applicable. */
    yearStart: Date | null;
    yearEnd: Date | null;
    /** The last day the reports cover; null when nothing covers the year. */
    coveredUntil: Date | null;
    /** Days from `coveredUntil` to the year end; null when not a gap. */
    gapDays: number | null;
    /** The SOC 1 Type 2 report coverage starts from. */
    governingReportId: string | null;
    /** The bridge letters that extended it, in order. */
    bridgeLetterIds: string[];
    /** SOC 1 reports and bridge letters with no known period end. */
    reportsWithoutPeriod: number;
}

const DAY_MS = 86_400_000;
const COVERAGE_TYPES = new Set(['SOC1_TYPE1', 'SOC1_TYPE2', 'BRIDGE_LETTER']);

function addMonthsUtc(d: Date, months: number): Date {
    const r = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
    const lastDay = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate();
    r.setUTCDate(Math.min(d.getUTCDate(), lastDay));
    return r;
}

/** Midnight UTC of the date part: periods are whole days. */
function dayOf(d: Date): Date {
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/** The grade's posture severity, or null when it raises nothing. */
export function coverageSeverity(grade: CoverageGrade): 'MEDIUM' | 'HIGH' | null {
    if (grade === 'GAP') return 'MEDIUM';
    if (grade === 'GAP_OVER_THREE_MONTHS' || grade === 'NO_TYPE2') return 'HIGH';
    return null;
}

export function evaluateReportCoverage(
    reports: readonly CoverageReport[],
    fye: FinancialYearEnd | null,
    now: Date,
): CoverageVerdict {
    const relevant = reports.filter((r) => COVERAGE_TYPES.has(r.type));
    const reportsWithoutPeriod = relevant.filter((r) => r.periodEnd == null).length;
    const empty: CoverageVerdict = {
        grade: 'NOT_APPLICABLE',
        yearStart: null,
        yearEnd: null,
        coveredUntil: null,
        gapDays: null,
        governingReportId: null,
        bridgeLetterIds: [],
        reportsWithoutPeriod,
    };
    if (relevant.length === 0) return empty;
    if (!fye) return { ...empty, grade: 'NOT_MEASURED' };

    const yearEnd = latestCompletedYearEnd(fye, now);
    const yearStart = financialYearStart(yearEnd);
    const base = { ...empty, yearStart, yearEnd };

    // SOC 1 Type 2 reports whose known period reaches into the year.
    const type2 = relevant
        .filter((r) => r.type === 'SOC1_TYPE2' && r.periodEnd != null)
        .map((r) => ({ ...r, end: dayOf(r.periodEnd!), start: r.periodStart ? dayOf(r.periodStart) : null }))
        .filter((r) => r.end.getTime() >= yearStart.getTime() && (r.start == null || r.start.getTime() <= yearEnd.getTime()))
        .sort((a, b) => b.end.getTime() - a.end.getTime() || a.documentId.localeCompare(b.documentId));
    if (type2.length === 0) return { ...base, grade: 'NO_TYPE2' };

    const governing = type2[0];
    let coveredUntil = governing.end;
    const bridges = relevant
        .filter((r) => r.type === 'BRIDGE_LETTER' && r.periodEnd != null)
        .map((r) => ({ ...r, end: dayOf(r.periodEnd!), start: r.periodStart ? dayOf(r.periodStart) : null }));
    const used: string[] = [];
    // Extend as far as a chain of bridge letters reaches, each starting no
    // later than the day after the coverage so far.
    for (;;) {
        const next = bridges
            .filter((b) => !used.includes(b.documentId))
            .filter((b) => b.end.getTime() > coveredUntil.getTime())
            .filter((b) => b.start == null || b.start.getTime() <= coveredUntil.getTime() + DAY_MS)
            .sort((a, b) => b.end.getTime() - a.end.getTime() || a.documentId.localeCompare(b.documentId))[0];
        if (!next) break;
        used.push(next.documentId);
        coveredUntil = next.end;
    }

    const verdict = { ...base, coveredUntil, governingReportId: governing.documentId, bridgeLetterIds: used };
    if (coveredUntil.getTime() >= yearEnd.getTime()) return { ...verdict, grade: 'COVERED' };
    const gapDays = Math.round((yearEnd.getTime() - coveredUntil.getTime()) / DAY_MS);
    const threeMonthsBefore = addMonthsUtc(yearEnd, -3);
    return {
        ...verdict,
        gapDays,
        grade: coveredUntil.getTime() < threeMonthsBefore.getTime() ? 'GAP_OVER_THREE_MONTHS' : 'GAP',
    };
}
