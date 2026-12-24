/** One month in both systems (Inflect Business P27.2): what is compared, what a difference may be explained with, and what a certificate has to hold. */
import {
    compareParallel, isParallelLine, isRounding, isSecondPayrollCheck, PARALLEL_CERTIFICATE_CONTRACT, PARALLEL_CHECK_KINDS, parallelAmount, parallelGaps, parallelLineCodes, parallelScope,
    parseParallelCertificate, pastedFigures, readFormerSide, type ParallelCertificate, type ParallelCheckKind, type ParallelLine,
} from '@/lib/erp/cutover/parallel';

const stated = (kind: ParallelCheckKind, figures: Record<string, string> = {}) =>
    [...new Set([...parallelLineCodes(kind), ...Object.keys(figures)])].map((lineCode) => ({ lineCode, figure: figures[lineCode] ?? '0' }));
const read = (kind: ParallelCheckKind, figures: Record<string, string>): ParallelLine[] => {
    const side = readFormerSide(kind, stated(kind, figures));
    if ('refused' in side) throw new Error(side.refused);
    return side.lines;
};
const refusal = (kind: ParallelCheckKind, figures: unknown) => {
    const side = readFormerSide(kind, figures);
    return 'refused' in side ? side.refused : null;
};

describe('what a month compares', () => {
    it('leaves out only the areas the book does not have', () => {
        expect(parallelScope({ payroll: true, stock: true, vat: true })).toEqual([...PARALLEL_CHECK_KINDS]);
        expect(parallelScope({ payroll: false, stock: false, vat: false })).toEqual(['SALES', 'PURCHASES', 'TRIAL_BALANCE', 'BANK', 'CLOSE']);
    });

    it('takes a line only in the check it belongs to', () => {
        expect([isParallelLine('SALES', 'INVOICE.NET'), isParallelLine('SALES', 'USD.INVOICE.NET'), isParallelLine('TRIAL_BALANCE', '411')]).toEqual([true, true, true]);
        expect([isParallelLine('SALES', '411'), isParallelLine('SALES', 'USD.VOIDED.COUNT'), isParallelLine('VAT', '411'), isParallelLine('PAYROLL', 'USD.NET_PAY'), isParallelLine('BANK', 'TURNOVER.DEBIT')])
            .toEqual([false, false, false, false, false]);
    });
});

describe('the former system\'s side', () => {
    it('refuses to compare with nothing', () => {
        expect(refusal('SALES', [])).toBe('NONE');
        expect(refusal('SALES', undefined)).toBe('NONE');
        expect(refusal('SALES', stated('SALES'))).toBe('ALL_ZERO');
        expect(refusal('STOCK', [{ lineCode: '302', figure: '0.00' }])).toBe('ALL_ZERO');
    });

    it('takes a month of zeros for sales or purchases only when a person states there was nothing', () => {
        for (const kind of ['SALES', 'PURCHASES'] as const) {
            expect(readFormerSide(kind, stated(kind), true)).toEqual({ lines: read(kind, { [parallelLineCodes(kind)[0]]: '1' }).map((l) => ({ ...l, amount: '0' })) });
        }
        // Not beside a figure, not without the lines, and not for an area every month has.
        expect(readFormerSide('SALES', stated('SALES', { 'INVOICE.COUNT': '1' }), true)).toEqual({ refused: 'NOT_NONE' });
        expect(readFormerSide('SALES', [], true)).toEqual({ refused: 'NONE' });
        expect(PARALLEL_CHECK_KINDS.filter((k) => 'lines' in readFormerSide(k, stated(k, k === 'STOCK' || k === 'BANK' ? { '302': '0' } : {}), true))).toEqual(['SALES', 'PURCHASES']);
    });

    it('wants every known line, once, and only those', () => {
        expect(readFormerSide('PURCHASES', [{ lineCode: 'BILL.NET', figure: '10' }])).toEqual({ refused: 'LINE_MISSING', lineCodes: ['BILL.COUNT', 'BILL.VAT', 'BILL.GROSS'] });
        expect(refusal('PURCHASES', [...stated('PURCHASES', { 'BILL.NET': '1' }), { lineCode: 'BILL.NET', figure: '1' }])).toBe('LINE_TWICE');
        expect(refusal('PURCHASES', stated('PURCHASES', { 'BILL.NET': '1', 'INVOICE.NET': '1' }))).toBe('LINE_UNKNOWN');
        expect(refusal('BANK', Array.from({ length: 2_101 }, (_, i) => ({ lineCode: String(i), figure: '1' })))).toBe('TOO_MANY');
    });

    it('reads cents exactly and guesses at nothing', () => {
        expect(['1200.5', '-0.01', '0', '123456789012345.67'].map((f) => parallelAmount('BILL.NET', f))).toEqual(['120050', '-1', '0', '12345678901234567']);
        expect(['1,200.50', '1 200', '1.234', '1e3', '', '+1', 12].map((f) => parallelAmount('BILL.NET', f))).toEqual([null, null, null, null, null, null, null]);
        expect([parallelAmount('BILL.COUNT', '3'), parallelAmount('BILL.COUNT', '3.0'), parallelAmount('COEFFICIENT.BP', '5000')]).toEqual(['3', null, '5000']);
    });

    it('reads rows pasted from a sheet, or none of them', () => {
        expect(pastedFigures('411\t1200,50\r\n401;-3\n\n')).toEqual([{ lineCode: '411', figure: '1200.50' }, { lineCode: '401', figure: '-3' }]);
        expect([pastedFigures(''), pastedFigures('411\t1.200,50'), pastedFigures('411 1200'), pastedFigures('411\t1\nTotal')]).toEqual([null, null, null, null]);
    });
});

describe('comparing', () => {
    const erp = (figures: Record<string, string>): ParallelLine[] => read('PURCHASES', figures);

    it('matches only where every line is the same on both sides', () => {
        const figures = { 'BILL.COUNT': '2', 'BILL.NET': '100', 'BILL.VAT': '20', 'BILL.GROSS': '120' };
        expect(compareParallel('PURCHASES', read('PURCHASES', figures), erp(figures))).toEqual({ result: 'MATCHES', linesCompared: 4, differences: [] });
        expect(compareParallel('PURCHASES', read('PURCHASES', figures), erp({ ...figures, 'BILL.NET': '99.99' })).differences)
            .toEqual([{ lineCode: 'BILL.NET', formerAmount: '10000', erpAmount: '9999', differenceAmount: '-1' }]);
    });

    it('never takes a missing side for a zero', () => {
        const former = read('PURCHASES', { 'BILL.COUNT': '1', 'BILL.NET': '1', 'BILL.GROSS': '1' });
        const nothing = compareParallel('PURCHASES', former, []);
        expect([nothing.result, nothing.linesCompared, nothing.differences.length]).toEqual(['DIFFERS', 4, 4]);
        expect(compareParallel('BANK', [], []).result).toBe('DIFFERS');
    });

    it('compares an account that only one side names', () => {
        const found = compareParallel('STOCK', [{ lineCode: '302', amount: '500' }, { lineCode: '304', amount: '7' }], [{ lineCode: '302', amount: '500' }, { lineCode: '303', amount: '0' }]);
        expect(found).toEqual({ result: 'DIFFERS', linesCompared: 3, differences: [{ lineCode: '304', formerAmount: '7', erpAmount: null, differenceAmount: null }] });
    });

    it('lets rounding explain one cent on one line of money', () => {
        expect([isRounding('BILL.NET', '1'), isRounding('411', '-1')]).toEqual([true, true]);
        expect([isRounding('BILL.NET', '2'), isRounding('BILL.COUNT', '1'), isRounding('COEFFICIENT.BP', '1'), isRounding('411', null)]).toEqual([false, false, false, false]);
    });
});

describe('what a sign-off still misses', () => {
    const check = (checkKind: ParallelCheckKind, more = {}) => ({ checkKind, recordedByUserId: 'u1', payRunId: null as string | null, openDifferences: 0, ...more });

    it('names the areas without a check and those with an open difference', () => {
        expect(parallelGaps(['SALES', 'PURCHASES', 'BANK'], [check('SALES'), check('BANK', { openDifferences: 1 }), check('STOCK', { openDifferences: 3 })]))
            .toEqual({ missing: ['PURCHASES'], unexplained: ['BANK'], secondNotSeparate: false });
    });

    it('wants the second payroll check to be a second look', () => {
        const first = { recordedByUserId: 'u1', payRunId: 'r1' };
        expect(isSecondPayrollCheck(first, { ...first })).toBe(false);
        expect(isSecondPayrollCheck(first, { ...first, payRunId: 'r2' })).toBe(true);
        expect(isSecondPayrollCheck(first, { ...first, recordedByUserId: 'u2' })).toBe(true);
        expect(parallelGaps(['PAYROLL', 'PAYROLL_SECOND'], [check('PAYROLL', first), check('PAYROLL_SECOND', first)]).secondNotSeparate).toBe(true);
    });
});

describe('the certificate', () => {
    const scope: ParallelCheckKind[] = ['SALES', 'PURCHASES', 'TRIAL_BALANCE', 'BANK', 'CLOSE'];
    const certificate = {
        contract: PARALLEL_CERTIFICATE_CONTRACT, runId: 'cabcdefgh1', periodCode: '2026-01', taxpayerDigest: 'a'.repeat(64), scope, notInScope: ['PAYROLL', 'PAYROLL_SECOND', 'PAYROLL_CORRECTION', 'STOCK', 'VAT'],
        checks: scope.map((checkKind) => ({ checkKind, revision: 1, checkResult: 'MATCHES', linesCompared: 3, contentHash: 'b'.repeat(64), causes: {} })),
        closeRevision: 1, closeFrozenHash: 'c'.repeat(64), approvedAlone: false, signedAt: '2026-02-03T10:00:00.000Z',
    } satisfies ParallelCertificate;
    const withCheck = (more: Record<string, unknown>) => ({ ...certificate, checks: [{ ...certificate.checks[0], ...more }, ...certificate.checks.slice(1)] });

    it('is read whole', () => {
        expect(parseParallelCertificate(JSON.parse(JSON.stringify(certificate)))).toEqual(certificate);
        expect(parseParallelCertificate(withCheck({ checkResult: 'DIFFERS', causes: { TIMING: 2 } }))).not.toBeNull();
    });

    it.each<[string, unknown]>([
        ['nothing', null], ['another contract', { ...certificate, contract: 'inflect-erp-parallel/2' }], ['a member more', { ...certificate, extra: 1 }], ['no checks', { ...certificate, checks: [] }],
        ['an area without its check', { ...certificate, checks: certificate.checks.slice(1) }], ['an area left out', { ...certificate, scope: scope.slice(1), checks: certificate.checks.slice(1) }],
        ['an area that is not said to be out', { ...certificate, notInScope: [] }], ['no line compared', withCheck({ linesCompared: 0 })], ['a match with a cause', withCheck({ causes: { TIMING: 1 } })],
        ['a difference without a cause', withCheck({ checkResult: 'DIFFERS' })], ['an unknown cause', withCheck({ checkResult: 'DIFFERS', causes: { LUCK: 1 } })],
        ['more causes than lines', withCheck({ checkResult: 'DIFFERS', causes: { TIMING: 4 } })], ['no hash', withCheck({ contentHash: 'x' })], ['no month', { ...certificate, periodCode: '2026-13' }], ['no time', { ...certificate, signedAt: 'today' }],
    ])('refuses %s', (_, value) => {
        expect(parseParallelCertificate(value)).toBeNull();
    });
});
