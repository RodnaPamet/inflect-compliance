/**
 * P32.2: the text files of declarations 1 and 6, field by field.
 */
import type { D1Record, D6Column } from '@/lib/erp/declarations/contract';
import { writeDeclaration1, writeDeclaration6 } from '@/lib/erp/official/nap-declarations';
import { decodeCp1251 } from '@/lib/erp/vat/cp1251';

const MAKER = '999999999';
const record: D1Record = {
    periodLabel: '2026-09', employerId: '123456789', personId: '8001014509', personIdKind: '0', insuredType: '01', familyName: 'Петрова', initials: 'АИ',
    occupationGroup: '2', activityCode: '6201', activityRow: '70', startDay: 7, endDay: null, insuredDays: 18, legalDailyHours: 8, agreedDailyHours: 4,
    paidDays: 17, fundSickDays: 0, unpaidLeaveDays: 1, employerSickDays: 0, hours: 68, overtimeHours: 0, sickHealthIncomeMinor: 0, sickHealthRateBp: 0,
    insurableIncomeMinor: 150005, stateEmployerBp: 1012, stateEmployeeBp: 808, healthEmployerBp: 480, healthEmployeeBp: 320, accidentBp: 40, pensionFundEmployerBp: 280, pensionFundEmployeeBp: 220,
    healthOnlyIncomeMinor: 0, healthOnlyRateBp: 0, grossPayMinor: 150005, taxableIncomeMinor: 129334, incomeTaxMinor: 12933, netPayMinor: 116401,
};
const linesOf = (bytes: Uint8Array) => {
    expect(bytes.at(-1)).toBe(0x1a);
    const lines = decodeCp1251(bytes.slice(0, -1)).split('\r\n');
    expect(lines.pop()).toBe('');
    return lines.map((l) => l.split(','));
};

describe('declaration 1', () => {
    it('writes the 53 fields in НАП’s order, in capitals, with 0 where there is nothing', () => {
        const file = writeDeclaration1([{ recordCode: 'INITIAL', record }], MAKER);
        if (!file.ok) throw new Error(JSON.stringify(file.problems));
        expect(linesOf(file.bytes)).toEqual([[
            '9', '2026', '"123456789"', '"8001014509"', '0', '"ПЕТРОВА"', '"АИ"', '1', '7', '0', '0', '0', '0', '0', '0', '0', '0', '0',
            '"1884"', '17', '0', '0', '0', '1', '0', '68', '0', '2', '"6201"', '70', '"0000"',
            '0.00', '0.00', '1500.05', '10.12', '8.08', '4.80', '3.20', '0.40', '0', '0', '2.80', '2.20', '0.00', '0.00', '1500.05', '0', '1293.34', '129.33', '1164.01',
            '0', '0', '"999999999"',
        ]]);
    });

    it('states a correction by 1 and a deletion by 8', () => {
        const file = writeDeclaration1([{ recordCode: 'CORRECTION', record }, { recordCode: 'DELETION', record: { ...record, personId: '8001014510' } }], MAKER);
        if (!file.ok) throw new Error('problems');
        expect(linesOf(file.bytes).map((l) => l[51])).toEqual(['1', '8']);
    });

    it('cuts nothing: what does not fit is named by its field', () => {
        const long = { ...record, familyName: 'П'.repeat(26), employerId: '12', insurableIncomeMinor: 1_000_000, netPayMinor: -1, initials: 'ł' };
        const file = writeDeclaration1([{ recordCode: 'INITIAL', record }, { recordCode: 'INITIAL', record: long }], MAKER);
        expect(file).toEqual({ ok: false, problems: [
            { record: 2, item: '4', code: 'WRONG_LENGTH' }, { record: 2, item: '6', code: 'TOO_LONG' }, { record: 2, item: '7', code: 'LETTERS_NOT_ALLOWED' },
            { record: 2, item: '21', code: 'TOO_LONG' }, { record: 2, item: '34', code: 'NEGATIVE' },
        ] });
    });
});

it('takes a name in Cyrillic letters only, as the document asks', () => {
    const file = writeDeclaration1([{ recordCode: 'INITIAL', record: { ...record, familyName: 'Smith', initials: 'JК' } }], '208694564');
    expect(file).toEqual({ ok: false, problems: [{ record: 1, item: '6', code: 'LETTERS_NOT_ALLOWED' }, { record: 1, item: '7', code: 'LETTERS_NOT_ALLOWED' }] });
});

describe('declaration 6', () => {
    const filer = { employerId: '123456789', title: 'Примерна фирма, ООД', email: null, phone: null };
    const column = (month: string, code: D6Column['columnCode'] = 'REGULAR'): D6Column => ({
        columnMonth: month, columnDay: '2026-10-05', paymentCode: '5', columnCode: code,
        amounts: { stateInsuranceMinor: 27901, universalPensionMinor: 7500, professionalPensionMinor: 0, healthInsuranceMinor: 12000, incomeTaxMinor: 12933 },
    });

    it('writes the 59 fields, and nothing at all where there is nothing', () => {
        const file = writeDeclaration6(filer, [column('2026-09')]);
        if (!file.ok) throw new Error(JSON.stringify(file.problems));
        expect(linesOf(file.bytes)).toEqual([[
            '"123456789"', '"ПРИМЕРНА ФИРМА ООД"', '0', '', '', '',
            '09', '2026', '05/10/2026', '0', '5', '279.01', '', '75.00', '0.00', '120.00', '', '129.33', '',
            ...Array.from({ length: 39 }, () => ''), '',
        ]]);
    });

    it('states a phone in digits alone', () => {
        const phoneOf = (phone: string) => { const file = writeDeclaration6({ ...filer, phone }, [column('2026-09')]); return file.ok ? linesOf(file.bytes)[0][4] : file.problems; };
        expect([phoneOf('02 000-00 00'), phoneOf('+359 (2) 000 0000')]).toEqual(['"020000000"', '"0035920000000"']);
    });

    it('starts another record after the fourth column', () => {
        const months = ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];
        const file = writeDeclaration6(filer, months.map((m) => column(m, 'CORRECTION')));
        if (!file.ok) throw new Error('problems');
        const lines = linesOf(file.bytes);
        expect(lines.map((l) => l.length)).toEqual([59, 59]);
        expect([lines[0]?.[45], lines[1]?.[6], lines[1]?.[9], lines[1]?.[19]]).toEqual(['08', '09', '1', '']);
    });
});
