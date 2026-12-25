/** What a provisional close freezes, and what is said to have changed since. */
import { closeDifferences, freezeClose, type FrozenBalance, type FrozenClose } from '@/lib/erp/close/snapshot';
import type { CloseSourceReading } from '@/lib/erp/close/contract';

const balance = (accountCode: string, debitMinor: string, creditMinor = '0', over: Partial<FrozenBalance> = {}): FrozenBalance => ({
    accountCode, currency: 'EUR', statementLine: null, debitMinor, creditMinor, ...over,
});
const source = (code: CloseSourceReading['code'], over: Partial<CloseSourceReading> = {}): CloseSourceReading => ({
    code, applies: true, agrees: true, watermark: `${code}-1`, figures: [], blockers: [], ...over,
});
type Input = Parameters<typeof freezeClose>[0];
const frozen = (over: Partial<Input> = {}) => freezeClose({
    bookId: 'b1', periodCode: '2026-03', currency: 'EUR', trialBalance: [balance('501', '100'), balance('701', '0', '100')], sources: [source('BANK')], resultBeforeTaxMinor: '100', ...over,
});
const between = (before: Partial<Input>, after: Partial<Input>) => closeDifferences(frozen(before).content, frozen(after).content);

describe('the frozen figures', () => {
    it('are the same whatever order the ledger is read in', () => {
        const usd = balance('501', '5', '0', { currency: 'USD' });
        const [a, b] = [frozen({ trialBalance: [usd, balance('701', '1'), balance('501', '1')] }), frozen({ trialBalance: [balance('501', '1'), usd, balance('701', '1')] })];
        expect(a.content.trialBalance.map((l) => `${l.currency}:${l.accountCode}`)).toEqual(['EUR:501', 'EUR:701', 'USD:501']);
        expect(a.hash).toBe(b.hash);
    });
    it('keep both of two lines on one account', () => {
        expect(frozen({ trialBalance: [balance('501', '1'), balance('501', '2')] }).content.trialBalance.map((l) => l.debitMinor)).toEqual(['1', '2']);
    });
    it('have another hash once anything in them moves', () => {
        expect(frozen({ resultBeforeTaxMinor: '101' }).hash).not.toBe(frozen().hash);
    });
    it('name the sources that do not agree, and not the ones with nothing in the month', () => {
        const sources = [source('BANK', { agrees: false }), source('PAYROLL', { applies: false, agrees: false }), source('VAT')];
        expect(frozen({ sources }).content.unresolved).toEqual(['BANK']);
    });
    it('do not reorder the caller\'s own list', () => {
        const trialBalance = [balance('701', '1'), balance('501', '1')];
        frozen({ trialBalance });
        expect(trialBalance.map((l) => l.accountCode)).toEqual(['701', '501']);
    });
});

describe('what changed between two closes', () => {
    const account = (accountCode: string, fromMinor: string, toMinor: string) => ({ kind: 'ACCOUNT', accountCode, currency: 'EUR', fromMinor, toMinor });

    it('is nothing for the same figures', () => {
        expect(between({}, {})).toEqual([]);
    });
    it.each<[string, FrozenBalance[], FrozenBalance[], object]>([
        ['a new account starts from zero', [], [balance('501', '30', '10')], account('501', '0', '20')],
        ['an account that is gone ends at zero', [balance('501', '10', '30')], [], account('501', '-20', '0')],
        ['equal movement on both sides is still a change', [balance('501', '10')], [balance('501', '15', '5')], account('501', '10', '10')],
        ['only the credit moved', [balance('501', '10')], [balance('501', '10', '4')], account('501', '10', '6')],
        ['only the statement line moved', [balance('501', '10')], [balance('501', '10', '0', { statementLine: 'BS.B.IV.1' })], account('501', '10', '10')],
    ])('%s', (_name, was, is, difference) => {
        expect(between({ trialBalance: was }, { trialBalance: is })).toEqual([difference]);
    });
    it('keeps one account in two currencies apart, in order', () => {
        const usd = (minor: string) => balance('501', minor, '0', { currency: 'USD' });
        const found = between({ trialBalance: [balance('501', '1'), usd('1')] }, { trialBalance: [balance('501', '2'), usd('3')] });
        expect(found).toEqual([account('501', '1', '2'), { ...account('501', '1', '3'), currency: 'USD' }]);
    });
    it('names a source read again to something else, and one read for the first time', () => {
        const after = [source('BANK', { watermark: 'BANK-2', agrees: false }), source('VAT')];
        expect(between({}, { sources: after })).toEqual([
            { kind: 'SOURCE', code: 'BANK', fromAgrees: true, toAgrees: false }, { kind: 'SOURCE', code: 'VAT', fromAgrees: false, toAgrees: true },
        ]);
    });
    it('names the result before tax last', () => {
        const before: FrozenClose = frozen().content;
        expect(closeDifferences(before, { ...before, resultBeforeTaxMinor: '-5' })).toEqual([{ kind: 'RESULT_BEFORE_TAX', fromMinor: '100', toMinor: '-5' }]);
    });
});
