/**
 * The pure rules of a month's close (Inflect Business P18.2): the checklist a
 * month gets, what a source's answer does to a signature, the frozen
 * snapshot, and the entries the server computes.
 */
import {
    atRate, closingTransferPlan, fxDifferences, fxLines, linesBalance, mirrorLines, openForeignMinor, type AdjustmentLine, type FxBalance,
} from '@/lib/erp/close/adjustments';
import { closeItemsOf, ERP_CLOSE_TASK_TITLES, isExternalCloseSource, isYearEndPeriod, parseBalanceMinor } from '@/lib/erp/close/codes';
import { ERP_CLOSE_SOURCES, ERP_CLOSE_STEPS } from '@/lib/erp/close/contract';
import { blockersOf, CLOSE_BLOCKER_REFS, closeFigure, closeReading, nextItemStatus, withWarnings } from '@/lib/erp/close/readings';
import { closeDifferences, freezeClose, type FrozenBalance } from '@/lib/erp/close/snapshot';
import { ERP_MAX_JOURNAL_LINES, ERP_MAX_MINOR } from '@/lib/erp/ledger';

const big = (v: number | string) => BigInt(v);

describe('the checklist', () => {
    it('holds every source and step in December, and no transfer in any other month', () => {
        expect(closeItemsOf('2026-12').map((i) => i.itemCode)).toEqual([...ERP_CLOSE_SOURCES, ...ERP_CLOSE_STEPS]);
        expect(closeItemsOf('2026-11').map((i) => i.itemCode)).toEqual([...ERP_CLOSE_SOURCES, 'ACCRUALS', 'FX_REMEASUREMENT']);
        expect([isYearEndPeriod('2026-12'), isYearEndPeriod('2026-02')]).toEqual([true, false]);
    });

    it('names a task for every line, without a digit in it', () => {
        for (const { itemCode } of closeItemsOf('2026-12')) expect(ERP_CLOSE_TASK_TITLES[itemCode]).toMatch(/^\D{10,}$/);
    });

    it('takes an import only for what ERP does not keep', () => {
        expect(ERP_CLOSE_SOURCES.filter(isExternalCloseSource)).toEqual(['BANK', 'PAYROLL', 'INVENTORY']);
    });
});

describe('a reading', () => {
    it('agrees only when it applies, nothing blocks and every difference is zero', () => {
        const equal = closeFigure('ACCOUNT_BALANCE', 'EUR', big(500), big(500), '503');
        const off = closeFigure('ACCOUNT_BALANCE', 'EUR', big(500), big(499), '503');
        expect(off.differenceMinor).toBe('1');
        expect(closeReading('BANK', true, [equal], [], {}).agrees).toBe(true);
        expect(closeReading('BANK', true, [off], [], {}).agrees).toBe(false);
        expect(closeReading('BANK', true, [equal], blockersOf('X', ['1']), {}).agrees).toBe(false);
        expect(closeReading('BANK', false, [], [], {}).agrees).toBe(false);
    });

    it('changes its watermark with anything it read, and with nothing else', () => {
        const of = (facts: unknown) => closeReading('BANK', true, [], [], facts).watermark;
        expect(of({ a: 1, b: 2 })).toBe(of({ b: 2, a: 1 }));
        expect(of({ a: 1 })).not.toBe(of({ a: 2 }));
        expect(closeReading('PAYROLL', true, [], [], { a: 1 }).watermark).not.toBe(of({ a: 1 }));
    });

    it('names a bounded number of records and counts them all', () => {
        const refs = Array.from({ length: 30 }, (_, i) => `R${i}`);
        const blockers = blockersOf('DRAFT', refs);
        expect(blockers).toHaveLength(CLOSE_BLOCKER_REFS);
        expect(blockers.every((b) => b.count === 30)).toBe(true);
        expect(blockersOf('DRAFT', [null, null])).toEqual([{ code: 'DRAFT', count: 2 }]);
        expect(blockersOf('DRAFT', [])).toEqual([]);
    });
});

describe('a signature', () => {
    const read = (watermark: string, applies = true) => ({ applies, watermark });
    it('holds for the figures it was given for and goes stale with any other', () => {
        expect(nextItemStatus({ itemStatus: 'SIGNED', signedWatermark: 'a' }, read('a'))).toBe('SIGNED');
        expect(nextItemStatus({ itemStatus: 'SIGNED', signedWatermark: 'a' }, read('b'))).toBe('STALE');
    });
    it('does not come back when the figures do', () => {
        expect(nextItemStatus({ itemStatus: 'STALE', signedWatermark: 'a' }, read('a'))).toBe('STALE');
    });
    it('is not asked for while the source has nothing, and is asked for again once it does', () => {
        expect(nextItemStatus({ itemStatus: 'SIGNED', signedWatermark: 'a' }, read('b', false))).toBe('NOT_APPLICABLE');
        expect(nextItemStatus({ itemStatus: 'NOT_APPLICABLE', signedWatermark: 'a' }, read('a'))).toBe('STALE');
        expect(nextItemStatus({ itemStatus: 'NOT_APPLICABLE', signedWatermark: null }, read('a'))).toBe('OPEN');
    });
});

describe('an outside balance', () => {
    it.each([['0', '0'], ['-0.05', '-5'], ['1234567890123.45', '123456789012345'], ['12.5', '1250']])('reads %s', (text, minor) => {
        expect(parseBalanceMinor(text)?.toString()).toBe(minor);
    });
    it.each(['1,5', '1.234', '01', '--1', '', '1e3', ' 1'])('refuses %p', (text) => expect(parseBalanceMinor(text)).toBeNull());
    it('refuses a number, which has already lost its cents', () => expect(parseBalanceMinor(1.1)).toBeNull());
});

describe('the frozen snapshot', () => {
    const balance = (accountCode: string, debitMinor: string, creditMinor: string, statementLine: string | null = 'PL.1'): FrozenBalance =>
        ({ accountCode, currency: 'EUR', statementLine, debitMinor, creditMinor });
    const source = (facts: string, blocked = false) => closeReading('PAYROLL', true, [], blocked ? blockersOf('ITEM_PENDING', ['P1']) : [], facts);
    const base = { bookId: 'b', periodCode: '2026-01', currency: 'EUR', resultBeforeTaxMinor: '100' };

    it('has one hash for one set of figures, whatever order they are read in', () => {
        const [a, b] = [balance('501', '10', '0'), balance('702', '0', '10')];
        const one = freezeClose({ ...base, trialBalance: [a, b], sources: [source('x')] });
        const two = freezeClose({ ...base, trialBalance: [b, a], sources: [source('x')] });
        expect(one.hash).toBe(two.hash);
        expect(one.hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('stays the same whatever a source only warns of, so a warning undoes no signature and no freeze', () => {
        const plain = source('x');
        const warned = withWarnings(plain, [{ code: 'VIES_NOT_PREPARED' }]);
        expect(warned).toMatchObject({ agrees: true, blockers: [], watermark: plain.watermark, warnings: [{ code: 'VIES_NOT_PREPARED' }] });
        expect(freezeClose({ ...base, trialBalance: [], sources: [warned] })).toEqual(freezeClose({ ...base, trialBalance: [], sources: [plain] }));
        expect(withWarnings(plain, [])).toBe(plain);
    });

    it('names the sources that did not agree', () => {
        expect(freezeClose({ ...base, trialBalance: [], sources: [source('x', true)] }).content.unresolved).toEqual(['PAYROLL']);
    });

    it('says which accounts, sources and result moved, and nothing when none did', () => {
        const before = freezeClose({ ...base, trialBalance: [balance('501', '10', '0'), balance('601', '5', '0')], sources: [source('x', true)] }).content;
        const after = freezeClose({
            ...base, resultBeforeTaxMinor: '90', trialBalance: [balance('501', '10', '0'), balance('601', '15', '0'), balance('602', '7', '0')], sources: [source('x')],
        }).content;
        expect(closeDifferences(before, before)).toEqual([]);
        expect(closeDifferences(before, after)).toEqual([
            { kind: 'ACCOUNT', accountCode: '601', currency: 'EUR', fromMinor: '5', toMinor: '15' },
            { kind: 'ACCOUNT', accountCode: '602', currency: 'EUR', fromMinor: '0', toMinor: '7' },
            { kind: 'SOURCE', code: 'PAYROLL', fromAgrees: false, toAgrees: true },
            { kind: 'RESULT_BEFORE_TAX', fromMinor: '100', toMinor: '90' },
        ]);
    });
});

describe('remeasuring foreign balances', () => {
    const usd: FxBalance = { balanceKind: 'RECEIVABLE', currency: 'USD', foreignMinor: '10000', carryingMinor: '9000' };
    const accounts = { valuation: { RECEIVABLE: '498', PAYABLE: '499' }, gain: '724', loss: '624' };

    it('leaves the open share of a foreign amount, half away from zero', () => {
        expect(openForeignMinor(big(10000), big(9000), big(9000)).toString()).toBe('10000');
        expect(openForeignMinor(big(10000), big(9000), big(3000)).toString()).toBe('3333');
        expect(openForeignMinor(big(-5), big(-10), big(-5)).toString()).toBe('-3');
        expect(openForeignMinor(big(1), big(0), big(0)).toString()).toBe('0');
    });

    it('restates each balance at the closing rate, on its own side', () => {
        expect(atRate(big(10000), '0.95').toString()).toBe('9500');
        expect(atRate(big(-10000), '0.95').toString()).toBe('-9500');
        expect(fxDifferences([usd], { USD: '0.95' }, [])).toEqual([{ balanceKind: 'RECEIVABLE', currency: 'USD', differenceMinor: '500' }]);
    });

    it('covers only what an earlier entry of the month did not, and takes back what was settled since', () => {
        const posted = [{ balanceKind: 'RECEIVABLE' as const, currency: 'USD', differenceMinor: '300' }, { balanceKind: 'PAYABLE' as const, currency: 'GBP', differenceMinor: '-40' }];
        expect(fxDifferences([usd], { USD: '0.95' }, posted)).toEqual([
            { balanceKind: 'RECEIVABLE', currency: 'USD', differenceMinor: '200' }, { balanceKind: 'PAYABLE', currency: 'GBP', differenceMinor: '40' },
        ]);
    });

    it('books a gain and a loss against the valuation accounts, balanced', () => {
        const lines = fxLines([
            { balanceKind: 'RECEIVABLE', currency: 'USD', differenceMinor: '500' }, { balanceKind: 'PAYABLE', currency: 'USD', differenceMinor: '-70' },
            { balanceKind: 'PAYABLE', currency: 'GBP', differenceMinor: '0' },
        ], accounts);
        expect(lines).toEqual([
            { accountCode: '498', side: 'DEBIT', amountMinor: '500' }, { accountCode: '724', side: 'CREDIT', amountMinor: '500' },
            { accountCode: '624', side: 'DEBIT', amountMinor: '70' }, { accountCode: '499', side: 'CREDIT', amountMinor: '70' },
        ]);
        expect(linesBalance(lines as AdjustmentLine[])).toBe(true);
    });

    it('asks for the valuation account a balance needs', () => {
        expect(fxLines([{ balanceKind: 'BANK', currency: 'USD', differenceMinor: '1' }], accounts)).toEqual({ missingValuation: 'BANK' });
    });
});

describe('the year-end transfer', () => {
    it('brings every balance to zero and credits a profit to the result', () => {
        const plan = closingTransferPlan([{ accountCode: '702', netMinor: big(-1000) }, { accountCode: '601', netMinor: big(300), project: 'P1' }, { accountCode: '602', netMinor: big(0) }], '123');
        expect(plan).toEqual({
            remaining: 0,
            lines: [
                { accountCode: '702', side: 'DEBIT', amountMinor: '1000' }, { accountCode: '601', side: 'CREDIT', amountMinor: '300', project: 'P1' },
                { accountCode: '123', side: 'CREDIT', amountMinor: '700' },
            ],
        });
        expect(linesBalance(plan.lines)).toBe(true);
    });

    it('debits a loss to the result, and has nothing to do once all is moved', () => {
        expect(closingTransferPlan([{ accountCode: '601', netMinor: big(5) }], '123').lines[1]).toEqual({ accountCode: '123', side: 'DEBIT', amountMinor: '5' });
        expect(closingTransferPlan([{ accountCode: '601', netMinor: big(0) }], '123')).toEqual({ lines: [], remaining: 0 });
    });

    it('moves what one journal holds and counts the rest', () => {
        const many = Array.from({ length: ERP_MAX_JOURNAL_LINES + 5 }, (_, i) => ({ accountCode: `6${i}`, netMinor: big(1) }));
        const plan = closingTransferPlan(many, '123');
        expect(plan.lines).toHaveLength(ERP_MAX_JOURNAL_LINES);
        expect(plan.remaining).toBe(6);
        expect(linesBalance(plan.lines)).toBe(true);
        const over = closingTransferPlan([{ accountCode: '702', netMinor: -(big(ERP_MAX_MINOR) + big(7)) }], '123');
        expect(over.remaining).toBe(1);
        expect(over.lines[0].amountMinor).toBe(String(ERP_MAX_MINOR));
    });
});

it('takes an entry back with its sides swapped and its dimensions kept', () => {
    const lines: AdjustmentLine[] = [{ accountCode: '602', side: 'DEBIT', amountMinor: '5', costCenter: 'C1' }, { accountCode: '498', side: 'CREDIT', amountMinor: '5' }];
    expect(mirrorLines(lines)).toEqual([{ accountCode: '602', side: 'CREDIT', amountMinor: '5', costCenter: 'C1' }, { accountCode: '498', side: 'DEBIT', amountMinor: '5' }]);
    expect(linesBalance([lines[0]])).toBe(false);
});
