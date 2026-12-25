/** What the financial-statement pages read, print and add up while a person types. */
import { STATEMENT_LINES, defaultCashFlowLine, isCashLine, linesOfStatement, placementOf, statementLineOf } from '@/lib/erp/statements/catalogue';
import {
    defaultStatementYear, filedLines, filedTotals, isStatementAmount, isStatementRef, isStatementSha, lineDepth, priorOf, PUBLICATION_VARIANT, statementAmountInput,
    statementCataloguePath, statementCodeKey, statementComparativesPath, statementEntriesPath, statementExact, statementLabel, statementMappingsPath, statementProfilesPath,
    statementPublicationsPath, statementSetHref, statementSetsPath, statementSha, statementStatusKey, statementStatusVariant, statementThousands, statementViewOf,
    statementYears, STATEMENT_CHECKS, STATEMENT_SET_VARIANT, type StatementSetWire,
} from '@/lib/erp/statements/statements-ui';

describe('views, years and paths', () => {
    it('opens a view it knows, else the statements', () => {
        expect([statementViewOf('prior'), statementViewOf('other'), statementViewOf(null)]).toEqual(['prior', 'statements', 'statements']);
    });
    it('lists each year once, newest first, and nothing that is no year', () => {
        expect(statementYears(['2026-01', '2025-12', '2026-02', 'bad', ''])).toEqual(['2026', '2025']);
    });
    it.each([
        ['the last year that ended', ['2027', '2026', '2025'], '2027-02-01', '2026'],
        ['the newest where none has ended', ['2027', '2026'], '2026-05-01', '2027'],
        ['no year for a book without months', [], '2026-05-01', null],
    ])('opens a form on %s', (_name, years, today, year) => {
        expect(defaultStatementYear(years, today)).toBe(year);
    });
    it('spells its paths, leaving out what is not given', () => {
        const root = '/erp/books/b1/financial-statements';
        expect(statementSetsPath('b1', '2026')).toBe(`${root}/sets?fiscalYear=2026&limit=100`);
        expect(statementProfilesPath('b1', '')).toBe(`${root}/profiles`);
        expect(statementComparativesPath('b1', '2026')).toBe(`${root}/comparatives?fiscalYear=2026`);
        expect(statementPublicationsPath('b1', 2026)).toBe(`${root}/publications?fiscalYear=2026`);
        expect([statementMappingsPath('b1'), statementCataloguePath('b1')]).toEqual([`${root}/mappings`, `${root}/catalogue`]);
        expect(statementEntriesPath('b1', 's1', 'BS.A/1', 'acc', null)).toBe(`${root}/sets/s1/lines/BS.A%2F1/accounts/acc?limit=100`);
        expect(statementEntriesPath('b1', 's1', 'PL.1', 'acc', 'c 1')).toBe(`${root}/sets/s1/lines/PL.1/accounts/acc?limit=100&cursor=c+1`);
        expect(statementSetHref('acme', 'b&1', 's1')).toBe('/t/acme/erp/financial-statements/s1?book=b%261');
    });
});

describe('states and codes', () => {
    it('never shows a state it does not know as a code', () => {
        expect([statementStatusKey(STATEMENT_SET_VARIANT, 'APPROVED'), statementStatusVariant(STATEMENT_SET_VARIANT, 'APPROVED')]).toEqual(['APPROVED', 'success']);
        expect([statementStatusKey(PUBLICATION_VARIANT, 'SENT'), statementStatusVariant(PUBLICATION_VARIANT, 'SENT')]).toEqual(['generic', 'neutral']);
        // An inherited name is no state either.
        expect(statementStatusKey(PUBLICATION_VARIANT, 'toString')).toBe('generic');
        expect([statementCodeKey(STATEMENT_CHECKS, 'CASH'), statementCodeKey(STATEMENT_CHECKS, 'NEW'), statementCodeKey(STATEMENT_CHECKS, undefined)]).toEqual(['CASH', 'generic', 'generic']);
    });
});

describe('figures', () => {
    it('prints cents exactly and thousands whole', () => {
        expect(statementExact('-123456', 'en-GB')).toBe('-1,234.56');
        expect(statementExact(5, 'en-GB')).toBe('0.05');
        expect(statementThousands('1234', 'en-GB')).toBe('1,234');
    });
    it('names a line in the reader\'s language', () => {
        const label = { bg: 'Парични средства', en: 'Cash' };
        expect([statementLabel(label, 'bg-BG'), statementLabel(label, 'en-GB')]).toEqual(['Парични средства', 'Cash']);
    });
    it('indents a line by the totals over it, and stops where a total is missing', () => {
        const lines = STATEMENT_LINES.map((l) => ({ line: l.code, parent: l.parent }));
        expect([lineDepth(lines, 'BS.ASSETS'), lineDepth(lines, 'BS.B.IV.1'), lineDepth(lines, 'NEW')]).toEqual([0, 3, 0]);
        expect(lineDepth([{ line: 'B', parent: 'A' }], 'B')).toBe(0);
    });
    it('does not run on when two lines name each other', () => {
        expect(lineDepth([{ line: 'A', parent: 'B' }, { line: 'B', parent: 'A' }], 'A')).toBe(6);
    });

    const prior = (over: object = {}) => ({ source: 'FILED_FIGURES', cashFlowGiven: true, lines: [{ line: 'PL.1', minor: '500000', thousands: '5' }], ...over }) as unknown as StatementSetWire['comparatives'];
    it.each([
        ['a figure', prior(), 'PL.1', { minor: '500000', thousands: '5' }],
        ['a line nobody filed, which is zero', prior(), 'PL.2', { minor: '0', thousands: '0' }],
        ['a cash line that was given', prior(), 'CF.A.1', { minor: '0', thousands: '0' }],
        ['no cash line where the cash flow was not filed', prior({ cashFlowGiven: false }), 'CF.A.1', null],
        ['nothing without a prior year', prior({ source: 'NONE' }), 'PL.1', null],
    ])('reads the prior year: %s', (_name, comparatives, line, expected) => {
        expect(priorOf(comparatives, line)).toEqual(expected);
    });
});

describe('the prior-year form', () => {
    it.each([
        ['-1 234,5', '-1234.5', true], ['0', '0', true], ['1.234', '1.234', false], ['1,2,3', '1.2,3', false], ['', '', false], ['12345678901234', '12345678901234', false],
    ])('reads %p', (text, sent, valid) => {
        expect(statementAmountInput(text)).toBe(sent);
        expect(isStatementAmount(text)).toBe(valid);
    });
    it('adds up the statements as the catalogue says, taking expenses from the result', () => {
        const totals = filedTotals(STATEMENT_LINES, {
            'BS.B.IV.1': '100,50', 'BS.B.IV.2': '899.5', 'BS.A.II.1': '1000', 'BS.C.I': '1500', 'BS.C.VI': '500', 'PL.1': '900', 'PL.11': '300', 'PL.17': '100', 'CF.OPENING': '200', 'CF.A.1': '800',
        });
        expect(totals).toEqual({ assets: 200_000, funding: 200_000, result: 50_000, resultInEquity: 50_000, cash: 100_000, cashInBalance: 100_000, cashFlowGiven: true });
    });
    it('takes a loss as negative on both sides', () => {
        expect(filedTotals(STATEMENT_LINES, { 'PL.11': '10,05', 'BS.C.VI': '-10,05' })).toMatchObject({ result: -1_005, resultInEquity: -1_005, funding: -1_005 });
    });
    it('leaves out a total, a line it does not know and text that is no amount yet', () => {
        const nothing = { assets: 0, funding: 0, result: 0, resultInEquity: 0, cash: 0, cashInBalance: 0 };
        expect(filedTotals(STATEMENT_LINES, { 'BS.ASSETS': '5', 'BS.S': '', 'BS.X': '1.', NEW: '7', 'CF.A.1': ' ' })).toEqual({ ...nothing, cashFlowGiven: false });
    });
    it('sends the filled lines only', () => {
        expect(filedLines({ 'BS.S': ' 1 000,5 ', 'BS.X': ' ', 'PL.1': '0' })).toEqual([{ line: 'BS.S', amount: '1000.5' }, { line: 'PL.1', amount: '0' }]);
    });
    it('takes a reference and a checksum in the shape the server does', () => {
        expect([isStatementRef(' Протокол №3 '), isStatementRef('№3'), isStatementRef('a'.repeat(121))]).toEqual([true, false, false]);
        expect(statementSha(` ${'AB'.repeat(32)} `)).toBe('ab'.repeat(32));
        expect([isStatementSha('AB'.repeat(32)), isStatementSha('ab'.repeat(31)), isStatementSha('xy'.repeat(32))]).toEqual([true, false, false]);
    });
});

describe('where the catalogue puts an account', () => {
    it.each([
        ['no line', null, { at: 'UNMAPPED', why: 'NO_LINE' }],
        ['an empty line', '', { at: 'UNMAPPED', why: 'NO_LINE' }],
        ['off the balance sheet', 'OB.1', { at: 'OFF_BALANCE' }],
        ['a line that is not there', 'BS.Z', { at: 'UNMAPPED', why: 'UNKNOWN_LINE' }],
        ['a cash-flow line, which comes from movements', 'CF.A.1', { at: 'UNMAPPED', why: 'UNKNOWN_LINE' }],
        ['a total', 'BS.A.II', { at: 'UNMAPPED', why: 'LINE_IS_A_TOTAL' }],
    ])('%s', (_name, line, placement) => {
        expect(placementOf(line)).toEqual(placement);
    });
    it('gives the line itself for a leaf', () => {
        expect(placementOf('BS.A.II.2')).toEqual({ at: 'LINE', line: statementLineOf('BS.A.II.2') });
        expect(statementLineOf('BS.Z')).toBeNull();
        expect(linesOfStatement('CASH_FLOW').every((l) => l.code.startsWith('CF.'))).toBe(true);
    });
    it.each([
        ['the longest prefix wins', 'BS.A.III', 'CF.B.2'], ['a fixed asset', 'BS.A.II.1', 'CF.B.1'], ['one digit is not a prefix of two', 'BS.C.VI', 'CF.A.7'],
        ['a wage', 'PL.12', 'CF.A.3'], ['income of no other kind', 'PL.1', 'CF.A.1'], ['no line', null, 'CF.A.8'], ['a line of no group', 'BS.D.1', 'CF.A.8'],
    ])('leads its cash movements by default: %s', (_name, line, cash) => {
        expect(defaultCashFlowLine(line)).toBe(cash);
    });
    it('knows cash by its line', () => {
        expect([isCashLine('BS.B.IV.2'), isCashLine('BS.B.IV'), isCashLine(null)]).toEqual([true, false, false]);
    });
});
