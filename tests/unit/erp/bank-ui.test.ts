/**
 * What the ERP bank screens share (Inflect Business P20.3c). The client copy
 * of the bank file reader's value lists is held equal to the server's, a
 * mapping the form builds is one the server takes, and the paths, the feed's
 * state and a statement's body are what the routes expect.
 */
import { BANK_CONSENT_MAX_DAYS } from '@/lib/erp/bank-feed/contract';
import { BANK_FILE_AMOUNT_STYLES, BANK_FILE_COLUMNS, BANK_FILE_DATE_FORMATS, BANK_FILE_DELIMITERS, BANK_FILE_ENCODINGS, mappingRefusal } from '@/lib/erp/bank-file';
import {
    bankAmountText,
    bankFeedFreshness,
    bankReconciliationPath,
    bankStatementsPath,
    blankMappingForm,
    ERP_BANK_AMOUNT_STYLES,
    ERP_BANK_COLUMNS,
    ERP_BANK_CONSENT_MAX_DAYS,
    ERP_BANK_DATE_FORMATS,
    ERP_BANK_DELIMITERS,
    ERP_BANK_ENCODINGS,
    isZeroAmount,
    mappingBody,
    mappingFormOf,
    rollBackTarget,
    statementFormData,
    statementMissing,
    type MappingForm,
    type StatementForm,
} from '@/lib/erp/bank-ui';

describe('the lists copied from the server', () => {
    it('are the server\'s own', () => {
        expect([...ERP_BANK_DELIMITERS]).toEqual([...BANK_FILE_DELIMITERS]);
        expect([...ERP_BANK_DATE_FORMATS]).toEqual([...BANK_FILE_DATE_FORMATS]);
        expect([...ERP_BANK_ENCODINGS]).toEqual([...BANK_FILE_ENCODINGS]);
        expect([...ERP_BANK_AMOUNT_STYLES]).toEqual([...BANK_FILE_AMOUNT_STYLES]);
        expect([...ERP_BANK_COLUMNS].sort()).toEqual([...BANK_FILE_COLUMNS].sort());
        expect(ERP_BANK_CONSENT_MAX_DAYS).toBe(BANK_CONSENT_MAX_DAYS);
    });
});

describe('mappingBody', () => {
    const form = (over: Partial<MappingForm> = {}): MappingForm => ({ ...blankMappingForm(), label: ' DSK ', columns: { bookingDay: 'Date', amount: 'Amount', payer: ' Name ' }, ...over });

    it.each([
        ['SIGNED', form()],
        ['DEBIT_CREDIT', form({ amountStyle: 'DEBIT_CREDIT', columns: { bookingDay: 'Date', debit: 'Out', credit: 'In' } })],
        ['INDICATOR', form({ amountStyle: 'INDICATOR', debitIndicator: 'D', columns: { bookingDay: 'Date', amount: 'Amount', indicator: 'DC' } })],
    ])('builds a %s mapping the server takes', (_style, f) => {
        const built = mappingBody(f);
        expect(built.ok).toBe(true);
        if (built.ok) expect(mappingRefusal(built.body.mapping)).toBeNull();
    });

    it('trims, and leaves out columns the amount style does not use', () => {
        const built = mappingBody(form({ columns: { bookingDay: 'Date', amount: 'Amount', payer: ' Name ', debit: 'Out', narrative: ' ' } }));
        expect(built).toEqual({ ok: true, body: { label: 'DSK', mapping: expect.objectContaining({ headerLine: 1, columns: { bookingDay: 'Date', amount: 'Amount', payer: 'Name' } }) } });
        expect(built.ok && 'debitIndicator' in built.body.mapping).toBe(false);
    });

    it.each([
        ['label', form({ label: ' ' })],
        ['headerLine', form({ headerLine: '0' })],
        ['headerLine', form({ headerLine: '51' })],
        ['bookingDay', form({ columns: { amount: 'Amount' } })],
        ['amountColumns', form({ amountStyle: 'DEBIT_CREDIT', columns: { bookingDay: 'Date', debit: 'Out' } })],
        ['debitIndicator', form({ amountStyle: 'INDICATOR', columns: { bookingDay: 'Date', amount: 'Amount', indicator: 'DC' } })],
        ['columnTwice', form({ columns: { bookingDay: 'Date', amount: 'Amount', payer: 'amount' } })],
    ])('names %s as missing', (missing, f) => {
        expect(mappingBody(f)).toEqual({ ok: false, missing });
    });

    it('reads a saved profile back into the same mapping', () => {
        const built = mappingBody(form());
        if (!built.ok) throw new Error('unreachable');
        expect(mappingBody(mappingFormOf(built.body))).toEqual(built);
    });
});

describe('a statement', () => {
    const file = new File(['a;b'], 'march.csv');
    const form = (over: Partial<StatementForm> = {}): StatementForm => ({ file, profileId: 'p1', periodFrom: '2026-03-01', periodTo: '2026-03-31', opening: ' 100.00', closing: '-5.10', ...over });

    it.each([
        ['file', { file: null }],
        ['profile', { profileId: '' }],
        ['period', { periodFrom: '' }],
        ['period', { periodFrom: '2026-04-01' }],
        ['opening', { opening: '100,00' }],
        ['closing', { closing: '' }],
    ] as Array<[string, Partial<StatementForm>]>)('still needs its %s', (missing, over) => {
        expect(statementMissing(form(over))).toBe(missing);
    });

    it('sends the fields the route takes, and asks for a preview only when told to', () => {
        expect(statementMissing(form())).toBeNull();
        const data = statementFormData(form(), 'cmd-1', false);
        expect(Object.fromEntries([...data.entries()].filter(([k]) => k !== 'file'))).toEqual({
            commandId: 'cmd-1', profileId: 'p1', periodFrom: '2026-03-01', periodTo: '2026-03-31', opening: '100.00', closing: '-5.10',
        });
        expect((data.get('file') as File).name).toBe('march.csv');
        expect(statementFormData(form(), 'cmd-1', true).get('preview')).toBe('true');
    });
});

describe('a feed', () => {
    const feed = { gapOpen: false, paused: false, consentExpiresOn: '2026-04-30', lastSuccessAt: '2026-03-31T06:00:00.000Z' };

    it('says first what stops it', () => {
        expect(bankFeedFreshness(null, '2026-04-01')).toBe('NONE');
        expect(bankFeedFreshness({ ...feed, gapOpen: true, paused: true }, '2026-04-01')).toBe('GAP');
        expect(bankFeedFreshness({ ...feed, paused: true }, '2026-04-01')).toBe('PAUSED');
        expect(bankFeedFreshness(feed, '2026-05-01')).toBe('CONSENT_EXPIRED');
        expect(bankFeedFreshness(feed, '2026-04-30')).toBe('READ');
        expect(bankFeedFreshness({ ...feed, lastSuccessAt: null }, '2026-04-01')).toBe('NEVER_READ');
    });

    it('goes back to the newest checkpoint it may stand on, or to its start', () => {
        const at = (sequence: number, canRollBackTo: boolean) => ({ id: `c${sequence}`, sequence, canRollBackTo });
        expect(rollBackTarget([at(1, true), at(3, false), at(2, true)])).toBe('c2');
        expect(rollBackTarget([at(1, false)])).toBeNull();
    });
});

describe('paths and figures', () => {
    it('ask for a statement and a rate only when one is chosen', () => {
        expect(bankReconciliationPath('a1')).toBe('/erp/bank-accounts/a1/reconciliation');
        expect(bankReconciliationPath('a1', { statementId: 's1', closingRate: '1.95583' })).toBe('/erp/bank-accounts/a1/reconciliation?statementId=s1&closingRate=1.95583');
        expect(bankStatementsPath('a1', 'x y')).toBe('/erp/bank-accounts/a1/statements?limit=100&cursor=x%20y');
    });

    it('show a zero as a zero, never as a minus, and nothing as a dash', () => {
        expect(isZeroAmount('-0.00')).toBe(true);
        expect(isZeroAmount('0.01')).toBe(false);
        expect(bankAmountText('-0.00', 'EUR', 'en')).toBe('€0.00');
        expect(bankAmountText('-12.50', 'EUR', 'en')).toBe('-€12.50');
        expect(bankAmountText(null, 'EUR', 'en')).toBe('—');
    });
});
