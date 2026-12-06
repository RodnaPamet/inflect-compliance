/**
 * ISA 402 report coverage (#6017): the pure rule the monitor run and the
 * vendor page both read.
 *
 * Year end 31 December, judged on 15 March 2026: the year is 2025, and three
 * months before its end is 30 September 2025.
 */
import {
    coverageSeverity,
    evaluateReportCoverage,
    type CoverageReport,
} from '@/app-layer/services/vendor-monitoring/report-coverage';

const DEC = { month: 12, day: 31 };
const NOW = new Date('2026-03-15T09:00:00Z');
const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

function doc(
    documentId: string,
    type: string,
    periodStart: string | null,
    periodEnd: string | null,
): CoverageReport {
    return {
        documentId,
        type,
        periodStart: periodStart ? new Date(`${periodStart}T00:00:00Z`) : null,
        periodEnd: periodEnd ? new Date(`${periodEnd}T00:00:00Z`) : null,
        periodSource: periodEnd ? 'RECORDED' : null,
    };
}

describe('evaluateReportCoverage', () => {
    it('is not applicable to a vendor with no SOC 1 report or bridge letter', () => {
        expect(evaluateReportCoverage([], DEC, NOW).grade).toBe('NOT_APPLICABLE');
        // A SOC 2 says nothing about financial reporting controls.
        expect(evaluateReportCoverage([doc('s2', 'SOC2', '2025-01-01', '2025-12-31')], DEC, NOW).grade).toBe(
            'NOT_APPLICABLE',
        );
    });

    it('is not measured without a financial year end, and never assumes 31 December', () => {
        const v = evaluateReportCoverage([doc('r', 'SOC1_TYPE2', '2025-01-01', '2025-06-30')], null, NOW);
        expect(v.grade).toBe('NOT_MEASURED');
        expect(v.yearEnd).toBeNull();
        expect(coverageSeverity(v.grade)).toBeNull();
    });

    it('is covered when a Type 2 reaches the year end', () => {
        const v = evaluateReportCoverage([doc('r', 'SOC1_TYPE2', '2025-01-01', '2025-12-31')], DEC, NOW);
        expect(v).toMatchObject({ grade: 'COVERED', governingReportId: 'r', gapDays: null });
        expect(iso(v.yearStart)).toBe('2025-01-01');
        expect(iso(v.yearEnd)).toBe('2025-12-31');
        expect(iso(v.coveredUntil)).toBe('2025-12-31');
        expect(coverageSeverity(v.grade)).toBeNull();
    });

    it('a gap of exactly three months is GAP (MEDIUM); one day longer is HIGH', () => {
        const atBoundary = evaluateReportCoverage([doc('r', 'SOC1_TYPE2', '2024-10-01', '2025-09-30')], DEC, NOW);
        expect(atBoundary).toMatchObject({ grade: 'GAP', gapDays: 92 });
        expect(coverageSeverity(atBoundary.grade)).toBe('MEDIUM');

        const over = evaluateReportCoverage([doc('r', 'SOC1_TYPE2', '2024-10-01', '2025-09-29')], DEC, NOW);
        expect(over).toMatchObject({ grade: 'GAP_OVER_THREE_MONTHS', gapDays: 93 });
        expect(coverageSeverity(over.grade)).toBe('HIGH');
    });

    it('a Type 1 alone evidences no period: NO_TYPE2, HIGH', () => {
        const v = evaluateReportCoverage([doc('t1', 'SOC1_TYPE1', null, '2025-12-31')], DEC, NOW);
        expect(v.grade).toBe('NO_TYPE2');
        expect(coverageSeverity(v.grade)).toBe('HIGH');
    });

    it('a Type 2 with no recorded period counts for nothing and is reported', () => {
        const v = evaluateReportCoverage([doc('r', 'SOC1_TYPE2', null, null)], DEC, NOW);
        expect(v).toMatchObject({ grade: 'NO_TYPE2', reportsWithoutPeriod: 1, coveredUntil: null });
    });

    it('a Type 2 ending before the year began does not count', () => {
        const v = evaluateReportCoverage([doc('old', 'SOC1_TYPE2', '2023-01-01', '2024-12-31')], DEC, NOW);
        expect(v.grade).toBe('NO_TYPE2');
    });

    it('the Type 2 with the latest end governs', () => {
        const v = evaluateReportCoverage(
            [doc('a', 'SOC1_TYPE2', '2024-07-01', '2025-06-30'), doc('b', 'SOC1_TYPE2', '2024-10-01', '2025-09-30')],
            DEC,
            NOW,
        );
        expect(v).toMatchObject({ governingReportId: 'b', grade: 'GAP' });
    });

    it('a chain of bridge letters extends coverage to the year end', () => {
        const v = evaluateReportCoverage(
            [
                doc('r', 'SOC1_TYPE2', '2024-07-01', '2025-06-30'),
                doc('b1', 'BRIDGE_LETTER', '2025-07-01', '2025-09-30'),
                doc('b2', 'BRIDGE_LETTER', '2025-10-01', '2025-12-31'),
            ],
            DEC,
            NOW,
        );
        expect(v).toMatchObject({ grade: 'COVERED', bridgeLetterIds: ['b1', 'b2'] });
    });

    it('a bridge letter naming no start extends from where the report ends', () => {
        const v = evaluateReportCoverage(
            [doc('r', 'SOC1_TYPE2', '2024-07-01', '2025-06-30'), doc('b', 'BRIDGE_LETTER', null, '2025-12-31')],
            DEC,
            NOW,
        );
        expect(v).toMatchObject({ grade: 'COVERED', bridgeLetterIds: ['b'] });
    });

    it('a bridge letter starting after a gap extends nothing', () => {
        const v = evaluateReportCoverage(
            [doc('r', 'SOC1_TYPE2', '2024-07-01', '2025-06-30'), doc('b', 'BRIDGE_LETTER', '2025-07-05', '2025-12-31')],
            DEC,
            NOW,
        );
        expect(v).toMatchObject({ grade: 'GAP_OVER_THREE_MONTHS', bridgeLetterIds: [] });
        expect(iso(v.coveredUntil)).toBe('2025-06-30');
    });

    it('a bridge letter alone, with no Type 2, is NO_TYPE2', () => {
        const v = evaluateReportCoverage([doc('b', 'BRIDGE_LETTER', '2025-01-01', '2025-12-31')], DEC, NOW);
        expect(v.grade).toBe('NO_TYPE2');
    });

    it('a SOC 2 never extends a SOC 1', () => {
        const v = evaluateReportCoverage(
            [doc('r', 'SOC1_TYPE2', '2024-07-01', '2025-06-30'), doc('s2', 'SOC2', '2025-07-01', '2025-12-31')],
            DEC,
            NOW,
        );
        expect(v.grade).toBe('GAP_OVER_THREE_MONTHS');
    });

    it('judges a 30 June year end on the last completed year', () => {
        const jun = { month: 6, day: 30 };
        const v = evaluateReportCoverage([doc('r', 'SOC1_TYPE2', '2024-07-01', '2025-06-30')], jun, NOW);
        expect(v.grade).toBe('COVERED');
        expect(iso(v.yearStart)).toBe('2024-07-01');
        expect(iso(v.yearEnd)).toBe('2025-06-30');
    });

    it('reads the date part only: a time of day does not move a period end', () => {
        const r: CoverageReport = {
            documentId: 'r',
            type: 'SOC1_TYPE2',
            periodStart: new Date('2025-01-01T00:00:00Z'),
            periodEnd: new Date('2025-12-31T18:30:00Z'),
            periodSource: 'EXTRACTED',
        };
        expect(evaluateReportCoverage([r], DEC, NOW).grade).toBe('COVERED');
    });
});
