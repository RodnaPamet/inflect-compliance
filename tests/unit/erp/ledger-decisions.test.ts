/**
 * What ERP's pure ledger rules DECIDE at their edges (Inflect Business P14,
 * P15): which text is an amount, which day a period or a policy answers for,
 * which filter a screen may send, and where an opening's open items do not
 * sum to what the import declared.
 */
import { bgnMinorToEurMinor, isCalendarDay, isKnownTimeZone, isPeriodCode, policyInForce, sortSeries } from '@/lib/erp/books';
import { convertMinor, isRateText, openingMismatches, parseSignedMinor } from '@/lib/erp/ledger';
import {
    accountLedgerPath,
    isLedgerRecordId,
    isPeriodText,
    journalDraftBody,
    journalFormTotals,
    journalListPath,
    ledgerAmountText,
    newErpCommandId,
    toWire,
    trialBalancePath,
    type JournalFormLine,
} from '@/lib/erp/ledger-ui';

describe('ERP book rules at their edges', () => {
    it('reads no day from anything but a whole YYYY-MM-DD text', () => {
        expect(isCalendarDay(20260101)).toBe(false);
        expect(isCalendarDay(new Date('2026-01-01T00:00:00Z'))).toBe(false);
        expect(isCalendarDay('2026-1-1')).toBe(false);
        expect(isCalendarDay('2026-01-01T00:00:00Z')).toBe(false);
        expect(isCalendarDay('2026-13-01')).toBe(false);
        expect(isCalendarDay('2026-01-01')).toBe(true);
        expect(isPeriodCode(202601)).toBe(false);
        expect(isPeriodCode('2026-00')).toBe(false);
        expect(isPeriodCode('2026-12')).toBe(true);
    });

    it('refuses a zone that is not a name before asking the runtime', () => {
        expect(isKnownTimeZone(null)).toBe(false);
        expect(isKnownTimeZone('EU')).toBe(false);
        expect(isKnownTimeZone('E'.repeat(65))).toBe(false);
        expect(isKnownTimeZone('UTC')).toBe(true);
    });

    it('answers the policy in force whatever order the revisions are read in', () => {
        const older = { id: 'older', status: 'APPROVED', effectiveFrom: '2025-01-01' };
        const newer = { id: 'newer', status: 'APPROVED', effectiveFrom: '2026-01-01' };
        expect(policyInForce([newer, older], '2026-06-01')?.id).toBe('newer');
        expect(policyInForce([older, newer], '2026-06-01')?.id).toBe('newer');
        expect(policyInForce([newer, older], '2025-06-01')?.id).toBe('older');
    });

    it('orders series by document kind and keeps only what a series is', () => {
        const extra = { documentKind: 'INVOICE', prefix: 'A', nextNumber: 2, note: 'not a series field' };
        expect(sortSeries([extra, { documentKind: 'CREDIT_NOTE', prefix: '', nextNumber: 1 }, { documentKind: 'INVOICE', prefix: 'B', nextNumber: 3 }])).toEqual([
            { documentKind: 'CREDIT_NOTE', prefix: '', nextNumber: 1 },
            { documentKind: 'INVOICE', prefix: 'A', nextNumber: 2 },
            { documentKind: 'INVOICE', prefix: 'B', nextNumber: 3 },
        ]);
    });

    it('rounds a lev debt away from zero as it rounds a lev claim', () => {
        // 1.00 BGN is 0.5113 EUR (down) and 3.00 BGN is 1.5339 EUR (down); 0.01 BGN is 0.0051 EUR (up).
        for (const [bgn, eur] of [[100, 51], [300, 153], [1, 1], [195583, 100000]] as const) {
            expect(bgnMinorToEurMinor(BigInt(bgn))).toBe(BigInt(eur));
            expect(bgnMinorToEurMinor(BigInt(-bgn))).toBe(BigInt(-eur));
        }
        // 0.03 BGN is 0.01534 EUR (up to 0.02), on both sides of zero.
        expect(bgnMinorToEurMinor(BigInt(3))).toBe(BigInt(2));
        expect(bgnMinorToEurMinor(BigInt(-3))).toBe(BigInt(-2));
    });
});

describe('ERP ledger amounts at their edges', () => {
    it('converts at a whole rate exactly, and takes only positive decimal text as a rate', () => {
        expect(convertMinor(1250, '2')).toBe(2500);
        expect(convertMinor(1250, '1')).toBe(1250);
        expect(isRateText('2')).toBe(true);
        for (const bad of [2, undefined, '', '-1', '0.000', '1e1', '1234567']) expect(isRateText(bad)).toBe(false);
    });

    it('reads a signed control total, and nothing that is not one', () => {
        expect(parseSignedMinor('240.00')).toBe(24000);
        expect(parseSignedMinor('-90.5')).toBe(-9050);
        expect(parseSignedMinor('0')).toBe(0);
        expect(parseSignedMinor('0.00')).toBe(0);
        for (const bad of [240, null, '-0', '--1', '+1', '1.005', 'ten', '-']) expect(parseSignedMinor(bad)).toBeNull();
    });

    it('sums an opening per control account and names every account that differs, declared or not', () => {
        const lines = [
            { accountCode: '411', controlKind: 'RECEIVABLE', debitMinor: 10000, creditMinor: 0 },
            { accountCode: '411', controlKind: 'RECEIVABLE', debitMinor: 5000, creditMinor: 0 },
            { accountCode: '411', controlKind: 'RECEIVABLE', debitMinor: 0, creditMinor: 1000 },
            { accountCode: '401', controlKind: 'PAYABLE', debitMinor: 0, creditMinor: 9000 },
            { accountCode: '304', controlKind: 'INVENTORY', debitMinor: 60000, creditMinor: 0 },
            { accountCode: '101', controlKind: 'NONE', debitMinor: 0, creditMinor: 65000 },
        ];
        expect(openingMismatches(lines, { '411': 14000, '401': -9000 })).toEqual([]);
        // The sign counts: a payable declared as a debit does not match, and an
        // account declared with no open item behind it is named as well.
        expect(openingMismatches(lines, { '411': 14000, '401': 9000, '402': -100 })).toEqual([
            { accountCode: '401', declared: '90.00', lines: '-90.00' },
            { accountCode: '402', declared: '-1.00', lines: '0.00' },
        ]);
        expect(openingMismatches(lines, {})).toEqual([
            { accountCode: '401', declared: null, lines: '-90.00' },
            { accountCode: '411', declared: null, lines: '140.00' },
        ]);
        // An account declared at zero with nothing open on it matches.
        expect(openingMismatches([], { '411': 0 })).toEqual([]);
    });
});

describe('what a ledger screen may send', () => {
    it('sends a known filter and leaves an unknown one out', () => {
        expect(journalListPath('b1', { status: 'POSTED', kind: 'OPENING', periodCode: '2026-01' }, 'c1'))
            .toBe('/erp/books/b1/journals?status=POSTED&kind=OPENING&periodCode=2026-01&limit=100&cursor=c1');
        expect(journalListPath('b1', { status: 'posted', kind: 'ANY', periodCode: '2026-13' })).toBe('/erp/books/b1/journals?limit=100');
        expect(journalListPath('b1', {})).toBe('/erp/books/b1/journals?limit=100');
        expect(trialBalancePath('b1', {})).toBe('/erp/books/b1/trial-balance');
        expect(accountLedgerPath('a1', { from: '2026-01', to: '2026-02' })).toBe('/erp/accounts/a1/ledger?from=2026-01&to=2026-02&limit=100');
    });

    it('takes a period code and a record id only in the shape the API takes', () => {
        expect(isPeriodText('2026-12')).toBe(true);
        for (const bad of ['2026-13', '2026-1', '', null, 202612]) expect(isPeriodText(bad)).toBe(false);
        expect(isLedgerRecordId('a')).toBe(true);
        expect(isLedgerRecordId('x'.repeat(64))).toBe(true);
        for (const bad of ['', 'x'.repeat(65), 7, undefined]) expect(isLedgerRecordId(bad)).toBe(false);
    });

    it('makes a new command id each time, with or without the browser\'s generator', () => {
        const first = newErpCommandId('journal');
        expect(first).toMatch(/^journal-[0-9a-f-]{36}$/);
        expect(newErpCommandId('journal')).not.toBe(first);
        const own = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        try {
            // An insecure origin has a crypto object without randomUUID; an old one has none.
            for (const value of [{}, undefined]) {
                Object.defineProperty(globalThis, 'crypto', { value, configurable: true, writable: true });
                const a = newErpCommandId('journal');
                const b = newErpCommandId('journal');
                expect(a).toMatch(/^journal-[0-9]{13}-[0-9a-z]+$/);
                expect(a).not.toBe(b);
            }
        } finally {
            if (own) Object.defineProperty(globalThis, 'crypto', own);
            else Reflect.deleteProperty(globalThis, 'crypto');
        }
    });

    it('shows the server\'s text as it is when it is no amount or the currency is no currency', () => {
        expect(ledgerAmountText('-0.00', 'EUR', 'en')).toBe('—');
        expect(ledgerAmountText('n/a', 'EUR', 'en')).toBe('n/a');
        expect(ledgerAmountText('12.30', 'EURO', 'en')).toBe('12.30 EURO');
        expect(ledgerAmountText('-12.30', 'EUR', 'en')).toBe('-€12.30');
    });

    it('carries a journal\'s own memo only when it says something', () => {
        const line = (side: 'DEBIT' | 'CREDIT'): JournalFormLine => ({ accountCode: '501', side, amount: '5', memo: '' });
        const lines = [line('DEBIT'), line('CREDIT')];
        const said = journalDraftBody({ entryDate: '2026-01-02', memo: ' Rent ', lines }, 'cmd-1');
        expect(said).toMatchObject({ ok: true, body: { memo: 'Rent' } });
        const silent = journalDraftBody({ entryDate: '2026-01-02', memo: '   ', lines }, 'cmd-1');
        expect(silent.ok && 'memo' in silent.body).toBe(false);
        // A half-typed form still totals what is there, and does not balance.
        expect(journalFormTotals([line('DEBIT'), { ...line('CREDIT'), amount: ' ' }])).toEqual({ debit: '5.00', credit: '0.00', balanced: false });
    });

    it('crosses to the browser with its dates as text and nothing undefined', () => {
        const wire = toWire({ postedAt: new Date('2026-01-02T03:04:05.000Z'), lines: [{ memo: undefined, lineNo: 1 }], number: null });
        expect(wire).toEqual({ postedAt: '2026-01-02T03:04:05.000Z', lines: [{ lineNo: 1 }], number: null });
        expect('memo' in wire.lines[0]).toBe(false);
    });
});
