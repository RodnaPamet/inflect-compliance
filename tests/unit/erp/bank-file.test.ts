/**
 * P20.1 — reading a bank's statement file under a mapping: dates, amounts and
 * columns read strictly, one named refusal with its line otherwise.
 */
import { mappingRefusal, readBankAmount, readBankFile, type BankFileMapping } from '@/lib/erp/bank-file';

const M: BankFileMapping = {
    delimiter: ';', encoding: 'utf-8', headerLine: 1, dateFormat: 'DD.MM.YYYY', decimalSeparator: ',', amountStyle: 'SIGNED',
    columns: { bookingDay: 'Date', amount: 'Amount', externalId: 'Id', reference: 'Ref', payer: 'Payer', currency: 'Ccy', balanceAfter: 'Balance' },
};
const file = (...rows: string[]) => Buffer.from(['Date;Amount;Id;Ref;Payer;Ccy;Balance', ...rows].join('\r\n'), 'utf8');

describe('amounts as banks write them', () => {
    test.each([
        ['300,00', ',', 30000], ['-2,50', ',', -250], ['1.234,56', ',', 123456], ['1 234,56', ',', 123456], ['+7,00', ',', 700],
        ['1,234.56', '.', 123456], ["1'234.5", '.', 123450], ['0,00', ',', 0], ['12.345.678,90', ',', 1234567890],
    ] as const)('%s with %s', (text, sep, minor) => expect(readBankAmount(text, sep)).toBe(minor));

    // Read under the wrong separator, "300.00" would be thirty thousand.
    test.each([['300.00', ','], ['1,5', '.'], ['12,34,567.00', '.'], ['1,005', ','], ['abc', ','], ['', ','], ['1e3', '.'], ['--1', '.']] as const)(
        '%s with %s is refused, never guessed', (text, sep) => expect(readBankAmount(text, sep)).toBeNull());
});

describe('reading a file', () => {
    test('lines keep their order, texts and original', () => {
        const r = readBankFile(file('05.02.2026;300,00;TX-1;INV 7;"Buyer; OOD";EUR;1.300,00', '', '06.02.2026;-2,50;;;;;'), M, 'EUR');
        if (!r.ok) throw new Error(r.reason);
        expect(r.entries).toHaveLength(2);
        expect(r.entries[0]).toMatchObject({ lineNo: 1, bookingDay: '2026-02-05', valueDay: '2026-02-05', signedMinor: 30000, externalId: 'TX-1', reference: 'INV 7', payer: 'Buyer; OOD', balanceAfterMinor: 130000 });
        expect(r.entries[0].original).toBe('05.02.2026;300,00;TX-1;INV 7;"Buyer; OOD";EUR;1.300,00');
        expect(r.entries[1]).toMatchObject({ lineNo: 2, signedMinor: -250, externalId: null, reference: null, balanceAfterMinor: null });
    });

    test('a bad line refuses the file and names its line and column', () => {
        expect(readBankFile(file('05.02.2026;300,00;;;;;', '31.02.2026;1,00;;;;;'), M, 'EUR')).toEqual({ ok: false, reason: 'ERP_BANK_FILE_LINE_INVALID', line: 3, column: 'bookingDay' });
        expect(readBankFile(file('05.02.2026;0,00;;;;;'), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_LINE_INVALID', column: 'amount' });
        expect(readBankFile(file('05.02.2026;1,00;;;;USD;'), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_LINE_INVALID', column: 'currency' });
        expect(readBankFile(file('05.02.2026;1,00;;;;;x'), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_LINE_INVALID', column: 'balanceAfter' });
    });

    test('files that are not what the mapping says are refused whole', () => {
        expect(readBankFile(new Uint8Array(), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_EMPTY' });
        expect(readBankFile(Buffer.from([0xff, 0xfe, 0x00]), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_NOT_TEXT' });
        expect(readBankFile(file('05.02.2026;"1,00;;;;;'), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_QUOTE' });
        expect(readBankFile(Buffer.from('When;Amount\n'), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_COLUMN_MISSING', column: 'bookingDay' });
        expect(readBankFile(Buffer.alloc(2 * 1024 * 1024 + 1, 32), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_TOO_LARGE' });
        expect(readBankFile(file(...Array.from({ length: 5001 }, () => '05.02.2026;1,00;;;;;')), M, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_TOO_MANY_LINES' });
        expect(readBankFile(file('05.02.2026;1,00;;;;;'), { ...M, headerLine: 9 }, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_EMPTY' });
    });

    test('debit and credit columns, an indicator, a preamble and windows-1251', () => {
        const dc: BankFileMapping = { ...M, headerLine: 3, amountStyle: 'DEBIT_CREDIT', columns: { bookingDay: 'Дата', debit: 'Дебит', credit: 'Кредит' }, encoding: 'windows-1251' };
        const cp1251 = (s: string) => Buffer.from([...s].map((c) => { const p = c.codePointAt(0) as number; return p >= 0x410 && p <= 0x44f ? p - 0x350 : p; }));
        const bytes = cp1251('Извлечение\nСметка\nДата;Дебит;Кредит\n05.02.2026;;300,00\n06.02.2026;2,50;\n07.02.2026;-1,00;\n');
        const r = readBankFile(bytes, dc, 'EUR');
        expect(r.ok && r.entries.map((e) => e.signedMinor)).toEqual([30000, -250, -100]);
        expect(readBankFile(cp1251('a\nb\nДата;Дебит;Кредит\n05.02.2026;1,00;1,00\n'), dc, 'EUR')).toMatchObject({ reason: 'ERP_BANK_FILE_LINE_INVALID', line: 4 });
        const ind: BankFileMapping = { ...M, delimiter: ',', decimalSeparator: '.', dateFormat: 'YYYYMMDD', amountStyle: 'INDICATOR', debitIndicator: 'DR', columns: { bookingDay: 'd', amount: 'a', indicator: 'i' } };
        const q = readBankFile(Buffer.from('d,a,i\n20260205,5.00,dr\n20260205,6.00,CR\n'), ind, 'EUR');
        expect(q.ok && q.entries.map((e) => e.signedMinor)).toEqual([-500, 600]);
        expect(readBankFile(Buffer.from('d,a,i\n20260205,-5.00,dr\n'), ind, 'EUR').ok).toBe(false);
    });
});

describe('a mapping is checked before it is kept', () => {
    test.each([
        ['delimiter', { delimiter: '|' }], ['encoding', { encoding: 'latin1' }], ['headerLine', { headerLine: 0 }], ['dateFormat', { dateFormat: 'D/M' }],
        ['decimalSeparator', { decimalSeparator: ' ' }], ['amountStyle', { amountStyle: 'X' }], ['columns.bookingDay', { columns: { amount: 'A' } }],
        ['columns.amount', { columns: { bookingDay: 'D' } }], ['columns', { columns: { bookingDay: 'D', amount: 'd' } }], ['columns', { columns: { bookingDay: 'D', amount: 'A', other: 'B' } }],
        ['debitIndicator', { amountStyle: 'INDICATOR', columns: { bookingDay: 'D', amount: 'A', indicator: 'I' } }],
    ])('%s', (field, patch) => expect(mappingRefusal({ ...M, ...patch } as BankFileMapping)?.field).toBe(field));
    test('a whole mapping passes', () => expect(mappingRefusal(M)).toBeNull());
});
