/**
 * What a migration pack's rows say and prove, before anything is loaded
 * (Inflect Business P27.1): strict rows, the euro of each line, the cents as a
 * line of their own, and every figure that has to agree with another.
 */
import { bgnMinorToEurMinor } from '@/lib/erp/books';
import {
    balanceDayOf, compareAmounts, controlsOf, detailsOf, isSourceId, MIGRATION_KINDS, openedByAccount, payrollTotals, planOpening, proveAssets, proveBanks,
    proveHistory, proveReferences, proveStock, readingAccepts, readMigrationContent, setAsideNeedsConfirming, sourceMinor, standingCents,
    type BalanceContent, type MigrationAccount, type MigrationReadingPart, type OpenItemContent, type StandingBooks, type StockContent,
} from '@/lib/erp/cutover/migration';

const lev = (minor: bigint) => bgnMinorToEurMinor(minor);
const same = (minor: bigint) => minor;
const rows = <T,>(...content: T[]) => content.map((c, i) => ({ lineNo: i + 1, sourceId: `R${i + 1}`, content: c }));
const bal = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string): BalanceContent => ({ accountCode, side, amount });
const item = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string): OpenItemContent => ({ accountCode, side, amount, partySourceId: 'P1', documentRef: 'D', documentDay: '2025-12-01' });
const account = (code: string, controlKind: string | null = null, postable = true): [string, MigrationAccount] => [code, { code, controlKind, postable }];
const ACCOUNTS = new Map([account('304', 'INVENTORY'), account('411', 'RECEIVABLE'), account('401', 'PAYABLE'), account('503', 'BANK'), account('101'), account('709'), account('123')]);
const plan = (r: Parameters<typeof planOpening>[0]['rows'], over: Partial<Parameters<typeof planOpening>[0]> = {}) => planOpening({
    rows: r, accounts: ACCOUNTS, toEuro: lev, details: new Map(), roundingAccountCode: '709', maxLines: 5_000, maxMinor: 2_000_000_000, ...over,
});
/** An opening posted earlier, one line an account, in cents of euro. */
const standing = (held: Record<string, number>, source: 'BGN' | 'EUR' = 'BGN'): StandingBooks => ({
    held: new Map(Object.entries(held).map(([code, n]) => [code, BigInt(n)])), lines: new Map(Object.keys(held).map((code) => [code, 1])), source, toEuro: source === 'BGN' ? lev : same,
});
const codes = (findings: ReadonlyArray<{ code: string }>) => findings.map((f) => f.code);

describe('a row is read strictly', () => {
    it('keeps each field in its one form', () => {
        expect(readMigrationContent('OPENING_BALANCES', { accountCode: ' 411 ', side: 'DEBIT', amount: '1200.5' })).toEqual({ content: { accountCode: '411', side: 'DEBIT', amount: '1200.50' } });
        expect(readMigrationContent('CUSTOMERS', { legalName: '  Synthetic EOOD ', countryCode: 'BG', currency: '' })).toEqual({ content: { legalName: 'Synthetic EOOD', countryCode: 'BG' } });
    });

    it('names the field and what is wrong, and never what was typed', () => {
        const read = readMigrationContent('ASSETS', {
            label: 'x'.repeat(201), classCode: 'COMP', reference: 'A1', acquiredOn: '2025-02-30', inServiceOn: '2025-02-01', secretKey: 'typed',
            components: [{ label: 'Body', cost: '1,200.00', lifeMonths: 0 }],
        });
        expect(read).toEqual({ problems: expect.arrayContaining([
            { field: 'content', problem: 'UNKNOWN_FIELD' }, { field: 'label', problem: 'TOO_LONG' }, { field: 'acquiredOn', problem: 'UNREADABLE' },
            { field: 'components.0.cost', problem: 'UNREADABLE' }, { field: 'components.0.lifeMonths', problem: 'UNREADABLE' },
        ]) });
        expect(JSON.stringify(read)).not.toMatch(/secretKey|typed|1,200/);
        expect(readMigrationContent('LEAVE_BALANCES', null)).toEqual({ problems: [{ field: 'content', problem: 'UNREADABLE' }] });
    });

    it.each(['0', '-5.00', '1.234', '1e3', ' 5', 'NaN', 5, '01.00'])('takes %p for no amount', (amount) => {
        expect(readMigrationContent('OPENING_BALANCES', { accountCode: '411', side: 'DEBIT', amount })).toHaveProperty('problems');
    });

    it('reads amounts by their digits, and a minus only where a balance may be below nothing', () => {
        expect(sourceMinor('999999999999.99')).toBe(BigInt('99999999999999'));
        expect(sourceMinor('-0.05')).toBe(BigInt(-5));
        const bank = { identifierKind: 'LOCAL', identifier: 'ACC1', accountCode: '503', currency: 'EUR', statementDay: '2025-12-31' };
        expect(readMigrationContent('BANK_CUTOFFS', { ...bank, statementBalance: '-0.05' })).toHaveProperty('content.statementBalance', '-0.05');
    });

    it('reads a former id of letters, digits and a few marks', () => {
        expect(['K-1', 'Клиент 7', '10/2025'].every(isSourceId)).toBe(true);
        expect(['', ' K1', '<b>', 'a'.repeat(121), 7].some(isSourceId)).toBe(false);
    });
});

describe('the opening journal the rows become', () => {
    it('converts each line and puts the cents on the named account, not over the lines', () => {
        // 0.01 lev is 0.0051 euro, so each of the three rounds up to a cent, and 0.03 lev rounds to two.
        const p = plan({ OPENING_BALANCES: rows(bal('101', 'CREDIT', '0.03'), bal('123', 'DEBIT', '0.01'), bal('123', 'DEBIT', '0.01'), bal('123', 'DEBIT', '0.01')) });
        expect(p.findings).toEqual([]);
        expect(p.lines.map((l) => [l.accountCode, l.side, Number(l.amountMinor), l.lineNo])).toEqual([
            ['101', 'CREDIT', 2, 1], ['123', 'DEBIT', 1, 2], ['123', 'DEBIT', 1, 3], ['123', 'DEBIT', 1, 4], ['709', 'CREDIT', 1, null],
        ]);
        expect(Number(p.roundingMinor)).toBe(-1);
        expect([...openedByAccount(p).values()].reduce((a, b) => a + b, BigInt(0))).toBe(BigInt(0));
    });

    it('has no rounding line when the former books were in euro', () => {
        const p = plan({ OPENING_BALANCES: rows(bal('101', 'CREDIT', '0.03'), bal('123', 'DEBIT', '0.03')) }, { toEuro: same, roundingAccountCode: null });
        expect(p.findings).toEqual([]);
        expect(p.lines).toHaveLength(2);
    });

    it('asks for a rounding account that is no control account', () => {
        const r = { OPENING_BALANCES: rows(bal('101', 'CREDIT', '0.03'), bal('123', 'DEBIT', '0.01'), bal('123', 'DEBIT', '0.01'), bal('123', 'DEBIT', '0.01')) };
        expect(codes(plan(r, { roundingAccountCode: null }).findings)).toEqual(['ERP_MIGRATION_ROUNDING_ACCOUNT']);
        expect(codes(plan(r, { roundingAccountCode: '411' }).findings)).toEqual(['ERP_MIGRATION_ROUNDING_ACCOUNT']);
    });

    it('enters a receivable account as its open items, and refuses one they do not come to', () => {
        const ok = plan({ OPENING_BALANCES: rows(bal('411', 'DEBIT', '100.00'), bal('101', 'CREDIT', '100.00')), OPEN_RECEIVABLES: rows(item('411', 'DEBIT', '120.00'), item('411', 'CREDIT', '20.00')) }, { toEuro: same });
        expect(ok.findings).toEqual([]);
        expect(ok.lines.filter((l) => l.accountCode === '411').map((l) => l.rowKind)).toEqual(['OPEN_RECEIVABLES', 'OPEN_RECEIVABLES']);
        expect(ok.controlMinor.get('411')).toBe(BigInt(10_000));
        const off = plan({ OPENING_BALANCES: rows(bal('411', 'DEBIT', '100.00'), bal('101', 'CREDIT', '100.00')), OPEN_RECEIVABLES: rows(item('411', 'DEBIT', '99.99')) }, { toEuro: same });
        expect(off.findings).toContainEqual({ code: 'ERP_MIGRATION_CONTROL_DIFFERS', rowKind: 'OPEN_RECEIVABLES', accounts: ['411'], amounts: { balance: '100.00', openItems: '99.99', difference: '-0.01' } });
    });

    it('refuses a control account with a balance and no open item, and the reverse', () => {
        expect(codes(plan({ OPENING_BALANCES: rows(bal('401', 'CREDIT', '5.00'), bal('123', 'DEBIT', '5.00')) }, { toEuro: same }).findings)).toEqual(['ERP_MIGRATION_CONTROL_DIFFERS']);
        expect(codes(plan({ OPEN_PAYABLES: rows(item('401', 'CREDIT', '5.00')) }).findings)).toEqual(expect.arrayContaining(['ERP_MIGRATION_OPENING_MISSING', 'ERP_MIGRATION_CONTROL_DIFFERS']));
    });

    it('refuses balances that do not agree, unknown accounts, the wrong control account and an opening too large', () => {
        expect(plan({ OPENING_BALANCES: rows(bal('101', 'CREDIT', '5.00'), bal('123', 'DEBIT', '5.01')) }).findings)
            .toContainEqual({ code: 'ERP_MIGRATION_UNBALANCED', rowKind: 'OPENING_BALANCES', amounts: { debit: '5.01', credit: '5.00' } });
        expect(plan({ OPENING_BALANCES: rows(bal('999', 'CREDIT', '5.00'), bal('123', 'DEBIT', '5.00')) }, { toEuro: same }).findings)
            .toContainEqual(expect.objectContaining({ code: 'ERP_MIGRATION_ACCOUNT_UNKNOWN', accounts: ['999'] }));
        expect(codes(plan({ OPENING_BALANCES: rows(bal('401', 'DEBIT', '5.00'), bal('101', 'CREDIT', '5.00')), OPEN_RECEIVABLES: rows(item('401', 'DEBIT', '5.00')) }, { toEuro: same }).findings)).toContain('ERP_MIGRATION_ACCOUNT_KIND');
        const two = { OPENING_BALANCES: rows(bal('101', 'CREDIT', '5.00'), bal('123', 'DEBIT', '5.00')) };
        expect(codes(plan(two, { toEuro: same, maxLines: 1 }).findings)).toEqual(['ERP_MIGRATION_OPENING_TOO_LARGE']);
        expect(codes(plan(two, { toEuro: same, maxMinor: 499 }).findings)).toEqual(['ERP_MIGRATION_OPENING_TOO_LARGE']);
    });

    it('opens an account brought record by record at what the records come to in euro', () => {
        const layer = (layerValue: string): StockContent => ({ warehouseCode: 'W', binCode: 'A', itemSourceId: 'I', quantity: '1', layerValue, accountCode: '304' });
        const r = { OPENING_BALANCES: rows(bal('304', 'DEBIT', '0.03'), bal('101', 'CREDIT', '0.03')), STOCK_LAYERS: rows(layer('0.01'), layer('0.01'), layer('0.01')) };
        const p = plan(r, { details: detailsOf(r, 'BGN', new Map(), lev) });
        expect(openedByAccount(p).get('304')).toBe(BigInt(3));
        expect(p.lines.filter((l) => l.lineNo === null).map((l) => [l.accountCode, l.side, Number(l.amountMinor)])).toEqual([['304', 'DEBIT', 1], ['709', 'CREDIT', 1]]);
    });
});

describe('the former journal proves the closing balances', () => {
    const line = (lineKind: 'BALANCE' | 'ENTRY', entryRef: string, accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string) => ({ lineKind, entryRef, entryDay: '2025-12-15', accountCode, side, amount });
    const history = rows(
        line('BALANCE', 'OB', '123', 'DEBIT', '10.00'), line('BALANCE', 'OB', '101', 'CREDIT', '10.00'),
        line('ENTRY', 'E1', '123', 'DEBIT', '2.00'), line('ENTRY', 'E1', '101', 'CREDIT', '2.00'),
    );

    it('agrees when what stood before plus the entries is what the pack brings', () => {
        expect(proveHistory({ JOURNAL_LINES: history, OPENING_BALANCES: rows(bal('123', 'DEBIT', '12.00'), bal('101', 'CREDIT', '12.00')) })).toEqual([]);
        expect(controlsOf('JOURNAL_LINES', { JOURNAL_LINES: history })).toEqual({ debit: '2.00', credit: '2.00', entryCount: 1, firstDay: '2025-12-15', lastDay: '2025-12-15' });
    });

    it('is held to the opening that is posted already when the pack brings none, a cent of its conversion apart', () => {
        expect(proveHistory({ JOURNAL_LINES: history }, standing({ 123: 614, 101: -614 }))).toEqual([]);
        expect(proveHistory({ JOURNAL_LINES: history }, standing({ 123: 615, 101: -615 }))).toEqual([]);
        expect(proveHistory({ JOURNAL_LINES: history }, standing({ 123: 616, 101: -614 })))
            .toEqual([{ code: 'ERP_MIGRATION_HISTORY_BESIDE_OPENING', rowKind: 'JOURNAL_LINES', count: 1, accounts: ['123'], amounts: { 123: '-0.02' } }]);
        // A company that kept euro has no conversion to be a cent apart for.
        expect(codes(proveHistory({ JOURNAL_LINES: history }, standing({ 123: 1201, 101: -1200 }, 'EUR')))).toEqual(['ERP_MIGRATION_HISTORY_BESIDE_OPENING']);
    });

    it('names the account that does not come out, and the entry that does not balance', () => {
        expect(proveHistory({ JOURNAL_LINES: history, OPENING_BALANCES: rows(bal('123', 'DEBIT', '12.50'), bal('101', 'CREDIT', '12.50')) }))
            .toEqual([{ code: 'ERP_MIGRATION_HISTORY_UNPROVEN', rowKind: 'JOURNAL_LINES', count: 2, accounts: ['101', '123'], amounts: { 101: '0.50', 123: '-0.50' } }]);
        const broken = history.slice(0, 3);
        expect(proveHistory({ JOURNAL_LINES: broken, OPENING_BALANCES: rows(bal('123', 'DEBIT', '12.00'), bal('101', 'CREDIT', '10.00')) }))
            .toEqual([{ code: 'ERP_MIGRATION_ENTRY_UNBALANCED', rowKind: 'JOURNAL_LINES', count: 1, lines: [3] }]);
    });
});

describe('bank statements, assets and stock agree with the opening', () => {
    const cutoff = (identifier: string, currency: string, statementBalance: string, booksBalance?: string) =>
        ({ identifierKind: 'LOCAL' as const, identifier, accountCode: '503', currency, statementBalance, statementDay: '2025-12-31', ...(booksBalance ? { booksBalance } : {}) });
    const opening = rows(bal('503', 'DEBIT', '300.00'), bal('101', 'CREDIT', '300.00'));

    it('adds up the statements of one ledger account before it converts them', () => {
        expect(proveBanks({ OPENING_BALANCES: opening, BANK_CUTOFFS: rows(cutoff('A1', 'BGN', '100.01'), cutoff('A2', 'BGN', '199.99')) }, 'BGN', lev, '2025-12-31')).toEqual([]);
        expect(codes(proveBanks({ OPENING_BALANCES: opening, BANK_CUTOFFS: rows(cutoff('A1', 'BGN', '300.05')) }, 'BGN', lev, '2025-12-31'))).toEqual(['ERP_MIGRATION_BANK_DIFFERS']);
    });

    it('needs the books\' figure for a third currency, and takes one account once', () => {
        expect(codes(proveBanks({ OPENING_BALANCES: opening, BANK_CUTOFFS: rows(cutoff('U1', 'USD', '170.00')) }, 'BGN', lev, '2025-12-31'))).toContain('ERP_MIGRATION_BANK_DIFFERS');
        expect(proveBanks({ OPENING_BALANCES: opening, BANK_CUTOFFS: rows(cutoff('U1', 'USD', '170.00', '300.00')) }, 'BGN', lev, '2025-12-31')).toEqual([]);
        expect(codes(proveBanks({ OPENING_BALANCES: opening, BANK_CUTOFFS: rows(cutoff('A 1', 'BGN', '150.00'), cutoff('a1', 'BGN', '150.00')) }, 'BGN', lev, '2025-12-31'))).toEqual(['ERP_MIGRATION_BANK_TWICE']);
    });

    it('takes a statement of the balance day alone', () => {
        const late = { ...cutoff('A1', 'BGN', '300.00'), statementDay: '2026-01-05' };
        expect(proveBanks({ OPENING_BALANCES: opening, BANK_CUTOFFS: rows(late) }, 'BGN', lev, balanceDayOf('2026-01-01')))
            .toEqual([{ code: 'ERP_MIGRATION_BANK_DAY', rowKind: 'BANK_CUTOFFS', count: 1, lines: [1], day: '2025-12-31' }]);
        expect(balanceDayOf('2026-03-01')).toBe('2026-02-28');
    });

    it('holds a later pack\'s bank and assets to the opening that is posted already', () => {
        const bank = (held: number) => codes(proveBanks({ BANK_CUTOFFS: rows(cutoff('A1', 'BGN', '300.00')) }, 'BGN', lev, '2025-12-31', standing({ 503: held })));
        expect([15_339, 15_340, 15_341, 0].map(bank)).toEqual([[], [], ['ERP_MIGRATION_BANK_DIFFERS'], ['ERP_MIGRATION_BANK_DIFFERS']]);
        const classes = new Map([['COMP', { costAccount: '204', accumulatedAccount: '2414' }]]);
        const assets = rows({ label: 'A', classCode: 'COMP', reference: 'R', acquiredOn: '2024-01-01', inServiceOn: '2024-01-01', components: [{ label: 'B', cost: '100.00', lifeMonths: 24, priorBook: '40.00' }] });
        expect(proveAssets({ ASSETS: assets }, classes, standing({ 204: 5_113, 2414: -2_045 }))).toEqual([]);
        expect(proveAssets({ ASSETS: assets }, classes, standing({ 204: 5_113, 2414: 0 }))).toEqual([
            { code: 'ERP_MIGRATION_ASSET_VALUE_DIFFERS', rowKind: 'ASSETS', accounts: ['2414'], amounts: { euroOpening: '0.00', euroAssets: '-20.45', euroDifference: '-20.45' } },
        ]);
    });

    it('signs the cents an earlier opening holds beside the later pack\'s own records, by account', () => {
        const layer = { warehouseCode: 'W', binCode: 'A', itemSourceId: 'I', quantity: '1', layerValue: '50.00', accountCode: '304' };
        expect([...standingCents({ STOCK_LAYERS: rows(layer) }, new Map(), standing({ 304: 2_557, 101: -2_557 }))]).toEqual([['304', BigInt(1)]]);
        expect([...standingCents({ STOCK_LAYERS: rows(layer) }, new Map(), standing({ 101: 5 }))]).toEqual([]);
    });

    it('holds the assets\' cost and earlier depreciation to their two accounts', () => {
        const classes = new Map([['COMP', { costAccount: '204', accumulatedAccount: '2414' }]]);
        const assets = rows({ label: 'A', classCode: 'COMP', reference: 'R', acquiredOn: '2024-01-01', inServiceOn: '2024-01-01', components: [{ label: 'B', cost: '100.00', lifeMonths: 24, priorBook: '40.00' }] });
        const with_ = (accumulated: string) => ({ ASSETS: assets, OPENING_BALANCES: rows(bal('204', 'DEBIT', '100.00'), bal('2414', 'CREDIT', accumulated), bal('101', 'CREDIT', '60.00')) });
        expect(proveAssets(with_('40.00'), classes)).toEqual([]);
        expect(proveAssets(with_('41.00'), classes)).toEqual([{ code: 'ERP_MIGRATION_ASSET_VALUE_DIFFERS', rowKind: 'ASSETS', accounts: ['2414'], amounts: { balance: '-41.00', assets: '-40.00' } }]);
        expect(codes(proveAssets(with_('40.00'), new Map()))).toEqual(['ERP_MIGRATION_ASSET_CLASS_UNKNOWN']);
    });

    describe('stock value enters the books once', () => {
        const layer = (over: Partial<StockContent> = {}): StockContent => ({ warehouseCode: 'W', binCode: 'A', itemSourceId: 'I', quantity: '1', layerValue: '50.00', accountCode: '304', ...over });
        const stock = (opened: string | null, counter: string | null, layers = rows(layer())) => codes(proveStock(
            { STOCK_LAYERS: layers, OPENING_BALANCES: rows(...(opened ? [bal('304', 'DEBIT', opened)] : []), bal('101', 'CREDIT', '50.00')) },
            { accounts: ACCOUNTS, standing: null, stockCounterAccountCode: counter, toEuro: same },
        ));
        it('takes the opening that already holds exactly these layers, with no account to come from', () => expect(stock('50.00', null)).toEqual([]));
        it('takes an opening without them only when the pack names where the value comes from', () => {
            expect(stock(null, null)).toEqual(['ERP_MIGRATION_STOCK_COUNTER_ACCOUNT']);
            expect(stock(null, '411')).toEqual(['ERP_MIGRATION_STOCK_COUNTER_ACCOUNT']);
            expect(stock(null, '123')).toEqual([]);
        });
        it('refuses anything in between, whatever account is named', () => expect(stock('49.99', '123')).toEqual(['ERP_MIGRATION_STOCK_VALUE_DIFFERS']));
        it('refuses one item of a warehouse on two stock accounts', () => expect(stock('50.00', '123', rows(layer({ layerValue: '50.00' }), layer({ binCode: 'B', layerValue: '0', accountCode: '305' })))).toContain('ERP_MIGRATION_STOCK_ACCOUNT_TWICE'));
        it('asks an earlier opening in euro when the pack brings no balances', () => {
            const ask = (held: number) => codes(proveStock({ STOCK_LAYERS: rows(layer()) }, { accounts: ACCOUNTS, standing: standing({ 304: held }), stockCounterAccountCode: null, toEuro: lev }));
            expect(ask(2_556)).toEqual([]);
            expect(ask(2_557)).toEqual([]);
            expect(ask(2_558)).toEqual(['ERP_MIGRATION_STOCK_VALUE_DIFFERS']);
        });
    });

    it('names rows that point at nobody, and one month of pay given twice', () => {
        const pay = { employmentNumber: 'E1', periodCode: '2025-11', gross: '1.00', insurableIncome: '1.00', employeeInsurance: '0.00', taxableIncome: '1.00', incomeTax: '0.10', netPay: '0.90', employerInsurance: '0.20' };
        const none = { customers: new Set<string>(), suppliers: new Set<string>(), items: new Set<string>() };
        expect(proveReferences({ OPEN_RECEIVABLES: rows(item('411', 'DEBIT', '1.00')), PAYROLL_YTD: rows(pay, pay) }, none)).toEqual([
            { code: 'ERP_MIGRATION_PARTY_UNKNOWN', rowKind: 'OPEN_RECEIVABLES', count: 1, lines: [1] }, { code: 'ERP_MIGRATION_PAYROLL_TWICE', rowKind: 'PAYROLL_YTD', count: 1, lines: [2] },
        ]);
        expect(proveReferences({ OPEN_RECEIVABLES: rows(item('411', 'DEBIT', '1.00')) }, { ...none, customers: new Set(['P1']) })).toEqual([]);
        // The totals of pay are never a control total of the manifest.
        expect(controlsOf('PAYROLL_YTD', { PAYROLL_YTD: rows(pay) })).toEqual({});
        expect(payrollTotals([pay, pay]).netPay).toBe('1.80');
    });
});

describe('a reading is accepted only when something was signed and nothing differs', () => {
    const part = (state: MigrationReadingPart['state']): MigrationReadingPart => ({ rowKind: MIGRATION_KINDS[0], packNo: 1, state, signed: 0, loaded: 0, setAside: 0, waiting: 0, held: 0, differences: [] });
    it('refuses an empty pack', () => {
        expect(readingAccepts([])).toBe(false);
        expect(readingAccepts(MIGRATION_KINDS.map(() => part('NONE')))).toBe(false);
    });
    it('refuses one difference among many matches', () => {
        expect(readingAccepts([part('MATCHES'), part('NONE')])).toBe(true);
        expect(readingAccepts([part('MATCHES'), part('DIFFERS')])).toBe(false);
    });
    it('asks a person about a kind left out whole, and about value the opening still holds', () => {
        expect(readingAccepts([part('ALL_SET_ASIDE')])).toBe(false);
        expect([part('ALL_SET_ASIDE'), part('MATCHES'), { ...part('MATCHES'), setAsideValue: { amounts: { 304: '5.00' }, inOpening: true } }, { ...part('MATCHES'), setAsideValue: { amounts: {}, inOpening: false } }].map(setAsideNeedsConfirming))
            .toEqual([true, false, true, false]);
    });
    it('says which key differs, a missing one read as nothing', () => {
        expect(compareAmounts(new Map([['a', BigInt(5)], ['b', BigInt(1)]]), new Map([['a', BigInt(5)], ['c', BigInt(2)]]))).toEqual([
            { code: 'AMOUNT_DIFFERS', key: 'b', expected: '0.01', found: '0.00' }, { code: 'AMOUNT_DIFFERS', key: 'c', expected: '0.00', found: '0.02' },
        ]);
    });
});
