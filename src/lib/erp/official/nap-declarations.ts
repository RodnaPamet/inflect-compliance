/**
 * Declaration 1 and declaration 6 as the files НАП's program reads (Inflect
 * Business P32.2). Pure: what was approved goes in, the file's bytes or what
 * does not fit come out.
 */
import type { ColumnCode, D1Record, D6Column, RecordCode } from '@/lib/erp/declarations/contract';
import { D1_TABLE, D6_COLUMNS_A_RECORD, D6_TABLE } from './nap-tables';
import { writeTextFile, type RecordValues, type WrittenFile } from './text-file';

export const D1_FILE_NAME = 'EMPL2021.TXT';
export const D6_FILE_NAME = 'NRA62007.TXT';

const RECORD_DIGIT: Readonly<Record<RecordCode, number>> = { INITIAL: 0, CORRECTION: 1, DELETION: 8 };
const COLUMN_DIGIT: Readonly<Record<ColumnCode, number>> = { REGULAR: 0, CORRECTION: 1 };
export interface D1Entry {
    readonly recordCode: RecordCode;
    readonly record: D1Record;
}
const h = (hundredths: number) => ({ hundredths });

function d1Values({ recordCode, record: r }: D1Entry, softwareMakerId: string): RecordValues {
    return {
        1: Number(r.periodLabel.slice(5, 7)), 2: r.periodLabel.slice(0, 4), 3: r.employerId, 4: r.personId, 5: r.personIdKind, 6: r.familyName, 7: r.initials,
        8: Number(r.insuredType), 9: r.startDay, 10: r.endDay,
        // Days in insurance, then the legal and the agreed hours of a day, in one field of four.
        19: `${String(r.insuredDays).padStart(2, '0')}${r.legalDailyHours}${r.agreedDailyHours}`,
        20: r.paidDays, 21: r.fundSickDays, 24: r.unpaidLeaveDays, 25: r.employerSickDays, 26: r.hours, 27: r.overtimeHours,
        28: r.occupationGroup, 29: r.activityCode, 30: r.activityRow.padStart(2, '0'),
        // Working time is not added up over more than a month: payroll refuses anybody it is.
        31: '0000',
        32: h(r.sickHealthIncomeMinor), 33: h(r.sickHealthRateBp), 34: h(r.insurableIncomeMinor), 35: h(r.stateEmployerBp), 36: h(r.stateEmployeeBp),
        37: h(r.healthEmployerBp), 38: h(r.healthEmployeeBp), 39: h(r.accidentBp), 42: h(r.pensionFundEmployerBp), 43: h(r.pensionFundEmployeeBp),
        44: h(r.healthOnlyIncomeMinor), 45: h(r.healthOnlyRateBp), 46: h(r.grossPayMinor), 48: h(r.taxableIncomeMinor), 49: h(r.incomeTaxMinor), 50: h(r.netPayMinor),
        52: RECORD_DIGIT[recordCode],
        // The maker of the program that wrote the file.
        53: softwareMakerId,
    };
}

export function writeDeclaration1(records: readonly D1Entry[], softwareMakerId: string): WrittenFile {
    return writeTextFile(D1_TABLE, records.map((r) => d1Values(r, softwareMakerId)), { number: '0', text: '""', optional: [], cyrillic: [6, 7] });
}

export interface D6Filer {
    readonly employerId: string;
    readonly title: string;
    readonly email: string | null;
    readonly phone: string | null;
}

/** The form takes digits alone; a country code keeps its meaning as 00. */
const phoneDigits = (phone: string | null): string | null => phone?.replace(/^\s*\+/, '00').replace(/\D/g, '') || null;

/** Four columns to a record, so a fifth starts another record of the same filer. */
export function writeDeclaration6(filer: D6Filer, columns: readonly D6Column[]): WrittenFile {
    const records: RecordValues[] = [];
    for (let from = 0; from < columns.length; from += D6_COLUMNS_A_RECORD) {
        const values: Record<number, RecordValues[number]> = { 1: filer.employerId, 2: filer.title, 3: 0, 4: filer.email, 5: phoneDigits(filer.phone) };
        columns.slice(from, from + D6_COLUMNS_A_RECORD).forEach((c, i) => {
            const at = 7 + i * 13;
            Object.assign(values, {
                [at]: c.columnMonth.slice(5, 7), [at + 1]: c.columnMonth.slice(0, 4), [at + 2]: c.columnDay, [at + 3]: COLUMN_DIGIT[c.columnCode], [at + 4]: Number(c.paymentCode),
                [at + 5]: h(c.amounts.stateInsuranceMinor), [at + 7]: h(c.amounts.universalPensionMinor), [at + 8]: h(c.amounts.professionalPensionMinor),
                [at + 9]: h(c.amounts.healthInsuranceMinor), [at + 11]: h(c.amounts.incomeTaxMinor),
            });
        });
        records.push(values);
    }
    // An empty field holds nothing at all here, and the maker's number may be one.
    return writeTextFile(D6_TABLE, records, { number: '', text: '', optional: [59] });
}
