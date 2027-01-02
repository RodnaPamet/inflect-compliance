/** What the month-close pages say about a month, a line of its checklist and what holds it back. */
import {
    accountsReadFromBank, adjustmentKindsOf, balancesToRemeasure, closeAmountInput, closeBlockerKey, closeBlockerPlace, closeCodeKey, closeFigureKey, closeHoldsOf, closeItemStanding, closeMoney,
    closeMonthsOf, closeRefusalKey, closeRefusalNames, closeReopeningsPath, closeRunHref, closeRunsPath, closeSourceStated, closeVariant, closeViewOf, closeWaitOf,
    CLOSE_CLOSED_CODES, CLOSE_IMPORT_VARIANT, dayAfterMonth, groupBlockers, hasDueReversals, isCloseBalance, isCloseRef, isReversingKind, isWorkingClose, mayFreeze,
    maySignItem, mayStartClose, type CloseBlockerWire, type CloseItemWire, type ClosePeriod, type CloseRights, type CloseRunRow, type CloseRunWire,
} from '@/lib/erp/close/close-ui';

const period = (periodCode: string, status = 'OPEN') => ({ id: periodCode, periodCode, status }) as unknown as ClosePeriod;
const made = (periodCode: string, closeStatus: string, revision = 1) => ({ periodCode, closeStatus, revision }) as unknown as CloseRunRow;
interface ItemOver { itemCode?: string; itemStatus?: string; current?: boolean; reading?: { applies?: boolean; agrees?: boolean; blockers?: CloseBlockerWire[] } | null }
const item = ({ reading = {}, ...over }: ItemOver = {}) => ({
    itemCode: 'BANK', itemStatus: 'OPEN', current: false, ...over, reading: reading && { applies: true, agrees: true, blockers: [], figures: [], ...reading },
}) as unknown as CloseItemWire;
const run = (over: { closeStatus?: string; frozenIsCurrent?: boolean; items?: CloseItemWire[] } = {}) =>
    ({ closeStatus: 'OPEN', frozenIsCurrent: null, frozenByUserId: 'ana', items: [], ...over }) as unknown as CloseRunWire;
const rights = (over: Partial<CloseRights> = {}): CloseRights => ({ prepare: true, approve: true, userId: 'me', onePersonAllowed: false, ...over });
/** `Intl` puts a non-breaking space before a currency; the figure is what matters. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('the months of a book', () => {
    const states = (periods: ClosePeriod[], runs: CloseRunRow[]) => closeMonthsOf(periods, runs).map((m) => [m.period.periodCode, m.state]);

    it.each([
        ['nobody began', 'OPEN', null, 'OPEN'],
        ['under way', 'OPEN', 'OPEN', 'IN_PROGRESS'],
        ['frozen', 'OPEN', 'PROVISIONAL', 'FROZEN'],
        ['locked by its close', 'CLOSED', 'LOCKED', 'LOCKED'],
        ['closed empty, with no close', 'CLOSED', null, 'CLOSED'],
        ['opened again', 'OPEN', 'REOPENED', 'OPEN'],
    ])('shows a month %s', (_name, status, closeStatus, state) => {
        expect(states([period('2026-01', status)], closeStatus ? [made('2026-01', closeStatus)] : [])).toEqual([['2026-01', state]]);
    });
    it('reads the newest close of a month, in whatever order they come', () => {
        const runs = [made('2026-01', 'REOPENED', 1), made('2026-01', 'PROVISIONAL', 3), made('2026-01', 'REOPENED', 2)];
        const [m] = closeMonthsOf([period('2026-01')], runs);
        expect([m.state, m.run?.revision]).toEqual(['FROZEN', 3]);
    });
    it('is newest first; the first open month is next and the last closed one opens again', () => {
        const months = closeMonthsOf([period('2026-01', 'CLOSED'), period('2026-04'), period('2026-02', 'CLOSED'), period('2026-03')], []);
        expect(months.map((m) => [m.period.periodCode, m.next, m.reopenable])).toEqual([
            ['2026-04', false, false], ['2026-03', true, false], ['2026-02', false, true], ['2026-01', false, false],
        ]);
        expect(months.map(mayStartClose)).toEqual([true, true, false, false]);
    });
    it('has no next month once every one is closed', () => {
        expect(closeMonthsOf([period('2026-01', 'CLOSED')], []).some((m) => m.next)).toBe(false);
    });
});

describe('a line of the checklist', () => {
    it.each<[string, ItemOver, string]>([
        ['signed and unmoved', { itemStatus: 'SIGNED', current: true }, 'SIGNED'],
        ['signed, then moved', { itemStatus: 'SIGNED' }, 'CHANGED'],
        ['stale, agreeing again', { itemStatus: 'STALE' }, 'CHANGED'],
        ['agreeing, never signed', {}, 'READY'],
        ['holding something for the first time', { itemStatus: 'NOT_APPLICABLE' }, 'READY'],
        ['with a difference', { reading: { agrees: false } }, 'HELD'],
        ['signed, then disagreeing', { itemStatus: 'SIGNED', reading: { agrees: false } }, 'HELD'],
        ['with nothing in the month', { itemStatus: 'SIGNED', current: true, reading: { applies: false } }, 'NOTHING'],
        ['never read, kept as not needed', { itemStatus: 'NOT_APPLICABLE', reading: null }, 'NOTHING'],
        ['never read', { reading: null }, 'HELD'],
    ])('%s', (_name, over, standing) => {
        expect(closeItemStanding(item(over))).toBe(standing);
    });
    it('takes a signature only while it agrees, in a close under way, from who prepares', () => {
        expect(maySignItem(run(), item(), rights())).toBe(true);
        expect(maySignItem(run({ closeStatus: 'PROVISIONAL' }), item({ itemStatus: 'STALE' }), rights())).toBe(true);
        expect(maySignItem(run(), item({ reading: { agrees: false } }), rights())).toBe(false);
        expect(maySignItem(run({ closeStatus: 'LOCKED' }), item(), rights())).toBe(false);
        expect(maySignItem(run(), item(), rights({ prepare: false }))).toBe(false);
    });
    it('holds the month until it is signed or has nothing', () => {
        const lines = [item({ itemCode: 'VAT' }), item({ itemStatus: 'SIGNED', current: true }), item({ reading: { applies: false } }), item({ itemCode: 'PAYROLL', reading: null })];
        expect(closeHoldsOf(run({ items: lines })).map((i) => i.itemCode)).toEqual(['VAT', 'PAYROLL']);
    });
    it.each([
        ['nobody stated a balance', ['IMPORT_MISSING'], '0', false],
        ['a balance waits for review', ['IMPORT_NOT_REVIEWED'], '500', true],
        ['the approved balance is zero', [], '0', true],
        ['something else holds it', ['ITEM_PENDING'], '0', true],
    ])('knows whether a zero is a figure: %s', (_name, codes, sourceMinor, stated) => {
        const figure = { figure: 'ACCOUNT_BALANCE', currency: 'EUR', ledgerMinor: '5', sourceMinor, differenceMinor: '5' };
        expect(closeSourceStated({ figures: [figure], blockers: codes.map((code) => ({ code })) })).toBe(stated);
    });

    it('knows which accounts are read from the bank, with a statement or waiting for one', () => {
        const figure = (code: string, accountCode?: string) => ({ figure: code, accountCode, currency: 'EUR', ledgerMinor: '0', sourceMinor: '0', differenceMinor: '0' });
        expect(accountsReadFromBank({
            figures: [figure('BANK_STATEMENT_BALANCE', '505'), figure('BANK_STATEMENT_BALANCE', '503'), figure('BANK_STATEMENT_BALANCE', '503'), figure('BANK_STATEMENT_BALANCE'), figure('ACCOUNT_BALANCE', '504')],
            blockers: [{ code: 'BANK_STATEMENT_MISSING', ref: '506' }, { code: 'BANK_STATEMENT_MISSING' }, { code: 'BANK_STATEMENT_GAP', ref: '507' }],
        })).toEqual(['503', '505', '506']);
        expect(accountsReadFromBank(null)).toEqual([]);
    });
});

describe('what a close waits for', () => {
    it('is nothing once it is locked, and the lines before everything else', () => {
        expect(closeWaitOf(run({ closeStatus: 'LOCKED' }), rights())).toBeNull();
        expect(closeWaitOf(run({ closeStatus: 'PROVISIONAL', frozenIsCurrent: false, items: [item()] }), rights({ approve: false }))).toBe('LINES');
    });
    it('freezes again only when the figures moved, by who prepares', () => {
        expect(mayFreeze(run(), rights())).toBe(true);
        expect(mayFreeze(run({ closeStatus: 'PROVISIONAL', frozenIsCurrent: false }), rights())).toBe(true);
        expect(mayFreeze(run({ closeStatus: 'PROVISIONAL', frozenIsCurrent: true }), rights())).toBe(false);
        expect(mayFreeze(run({ closeStatus: 'REOPENED' }), rights())).toBe(false);
        expect(mayFreeze(run(), rights({ prepare: false }))).toBe(false);
        expect([isWorkingClose('OPEN'), isWorkingClose('REOPENED')]).toEqual([true, false]);
    });
});

describe('blockers', () => {
    it('gives one line per cause with every record it names and the whole count', () => {
        expect(groupBlockers([
            { code: 'DRAFT_JOURNAL', ref: 'J-1', count: 7 }, { code: 'ASSETS_AWAITING_APPROVAL', ref: 'A-1, A-2', count: 2 }, { code: 'DRAFT_JOURNAL', ref: 'J-2', count: 7 },
        ])).toEqual([{ code: 'DRAFT_JOURNAL', refs: ['J-1', 'J-2'], count: 7 }, { code: 'ASSETS_AWAITING_APPROVAL', refs: ['A-1', 'A-2'], count: 2 }]);
    });
    it('keeps the amount the records come to, and makes up none that is not known', () => {
        const named = (ref: string, amountMinor?: string) => ({ code: 'VAT_NOT_CLAIMED', ref, count: 2, ...(amountMinor ? { amountMinor } : {}) });
        expect(groupBlockers([named('1', '1160'), named('2', '1160')])).toEqual([{ code: 'VAT_NOT_CLAIMED', refs: ['1', '2'], count: 2, amountMinor: '1160' }]);
        expect(groupBlockers([named('1'), named('2')])[0]).not.toHaveProperty('amountMinor');
    });
    it('counts the lines where no count came, and prints no code as a record', () => {
        expect(groupBlockers([{ code: 'SALE_HELD', ref: 'NO_RATE' }, { code: 'SALE_HELD', ref: 'NO_ACCOUNT' }, { code: 'VAT_RULES_MISSING' }])).toEqual([
            { code: 'SALE_HELD', refs: [], count: 2 }, { code: 'VAT_RULES_MISSING', refs: [], count: 1 },
        ]);
    });
    it.each([
        ['IMPORT_MISSING', 'balances'], ['ITEM_PENDING', 'balances'], ['REVERSAL_DUE', 'entries'], ['RESULT_NOT_TRANSFERRED', 'entries'], ['DRAFT_JOURNAL', 'journals'],
        ['VAT_RETURN_MISSING', 'vat'], ['VAT_NOT_REGISTERED', null], ['VAT_NOT_CLAIMED', 'bills'], ['VAT_COST_CHANGED', 'bills'], ['VAT_YEAR_NOT_IN_COST', 'bills'], ['VAT_YEAR_COST_CHANGED', 'bills'], ['VAT_COST_IN_ASSET', 'bills'], ['ASSET_CHANGES_UNDECIDED', 'assets'], ['DEPRECIATION_NOT_POSTED', 'assets'], ['BILL_NOT_POSTED', null],
        ['BANK_MATCH_NOT_APPROVED', 'bankMatches'], ['BANK_UNMATCH_NOT_APPROVED', 'bankMatches'], ['BANK_STATEMENT_GAP', 'bank'], ['BANK_OTHER_CURRENCY', null],
    ])('sends a person who clears %s to %p', (code, place) => {
        expect(closeBlockerPlace(code)).toBe(place);
    });
    it('names the foreign balances to value again, and nothing it cannot read', () => {
        const fx = item({
            itemCode: 'FX_REMEASUREMENT',
            reading: { blockers: [{ code: 'NOT_REMEASURED', ref: 'BANK USD' }, { code: 'NOT_REMEASURED', ref: 'BANK' }, { code: 'NOT_REMEASURED', ref: 'LOAN USD' }, { code: 'NOT_REMEASURED' }, { code: 'OTHER', ref: 'BANK CHF' }] },
        });
        expect(balancesToRemeasure(run({ items: [item(), fx] }))).toEqual([{ kind: 'BANK', currency: 'USD' }]);
        expect(balancesToRemeasure(run())).toEqual([]);
        expect(balancesToRemeasure(run({ items: [item({ itemCode: 'FX_REMEASUREMENT', reading: null })] }))).toEqual([]);
    });
    it('sees a reversal due on any line, also beside one never read', () => {
        expect(hasDueReversals(run({ items: [item({ reading: null }), item({ reading: { blockers: [{ code: 'REVERSAL_DUE' }] } })] }))).toBe(true);
        expect(hasDueReversals(run({ items: [item({ reading: null }), item()] }))).toBe(false);
    });
});

describe('codes and entries', () => {
    it('has a general sentence for a code it does not know', () => {
        expect([closeBlockerKey('SALE_HELD'), closeBlockerKey('NEW')]).toEqual(['SALE_HELD', 'generic']);
        expect([closeFigureKey('ASSET_COST'), closeFigureKey('NEW')]).toEqual(['ASSET_COST', 'generic']);
        expect([closeRefusalKey('ERP_CLOSE_NOT_FROZEN'), closeRefusalKey('NEW'), closeRefusalKey(undefined)]).toEqual(['ERP_CLOSE_NOT_FROZEN', 'generic', 'generic']);
        expect([closeCodeKey(CLOSE_CLOSED_CODES, 'REPLACED'), closeCodeKey(CLOSE_CLOSED_CODES, 'NEW')]).toEqual(['REPLACED', 'generic']);
        expect([closeCodeKey(CLOSE_IMPORT_VARIANT, 'APPROVED'), closeCodeKey(CLOSE_IMPORT_VARIANT, 'toString')]).toEqual(['APPROVED', 'generic']);
        expect([closeVariant(CLOSE_IMPORT_VARIANT, 'APPROVED'), closeVariant(CLOSE_IMPORT_VARIANT, 'NEW')]).toEqual(['success', 'neutral']);
    });
    it('transfers the result only in December', () => {
        expect(adjustmentKindsOf('2026-11')).not.toContain('CLOSING_TRANSFER');
        expect(adjustmentKindsOf('2026-12')).toContain('CLOSING_TRANSFER');
        expect([isReversingKind('ACCRUAL'), isReversingKind('OTHER')]).toEqual([true, false]);
    });
    it.each([['2026-01', '2026-02-01'], ['2026-09', '2026-10-01'], ['2026-12', '2027-01-01']])('takes an accrual of %s back on %s', (code, day) => {
        expect(dayAfterMonth(code)).toBe(day);
    });
    it.each([
        ['currencies', { currencies: ['USD', 5, 'CHF'] }, ['USD', 'CHF']],
        ['accounts', { accountCodes: ['501'] }, ['501']],
        ['the later month', { latest: '2026-03' }, ['2026-03']],
        ['a latest record that is no name', { latest: { version: 2 } }, []],
        ['nothing', {}, []],
        ['no details', null, []],
    ])('names %s beside a refusal', (_name, details, names) => {
        expect(closeRefusalNames(details)).toEqual(names);
    });
    it('names twenty at most', () => {
        expect(closeRefusalNames({ accountCodes: Array.from({ length: 25 }, (_, i) => `${i}`) })).toHaveLength(20);
    });
});

describe('what a person types and reads', () => {
    it.each([[' 1 234,50 ', '1234.50', true], ['-12.3', '-12.3', true], ['0', '0', true], ['25 000 000,00', '25000000.00', true], ['1.234', '1.234', false], ['', '', false]])('reads the balance %p', (text, sent, valid) => {
        expect(closeAmountInput(text)).toBe(sent);
        expect(isCloseBalance(text)).toBe(valid);
    });
    it.each([
        ['a Bulgarian reference', ' Извлечение №12/2026 ', true], ['a sign first', '-12', false], ['nothing', ' ', false], ['120 signs', 'a'.repeat(120), true], ['121 signs', 'a'.repeat(121), false],
    ])('checks a reference: %s', (_name, text, valid) => {
        expect(isCloseRef(text)).toBe(valid);
    });
    it('prints zero as a figure and keeps a currency that is no code', () => {
        expect(closeMoney('0', 'EUR', 'en-GB')).toBe('€0.00');
        expect(plain(closeMoney('-123456', 'EUR', 'bg'))).toBe('-1234,56 €');
        expect(closeMoney('150', 'EURO', 'en-GB')).toBe('1.50 EURO');
    });
    it('spells its paths with the book', () => {
        expect(closeRunsPath('b/1')).toBe('/erp/books/b%2F1/close/runs?limit=100');
        expect(closeReopeningsPath('b1')).toBe('/erp/books/b1/close/reopenings?limit=100');
        expect(closeRunHref('acme', 'b&1', 'r1')).toBe('/t/acme/erp/close/r1?book=b%261');
        expect([closeViewOf('reopenings'), closeViewOf('other'), closeViewOf(null)]).toEqual(['reopenings', 'months', 'months']);
    });
});
