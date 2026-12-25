/**
 * The dated rules of the Bulgarian SAF-T file (Inflect Business P19). Pure
 * and client-safe: the page's own words read it, so a Node built-in reached
 * from here fails the client import guard. The object is hashed into every packet, so a changed rule
 * makes an unfinished packet stale and asks for the accountant's opinion again.
 *
 * The day a file is FILED decides its schema, not its period: a correction of
 * an old month follows the schema in force when it leaves.
 */
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { lastDayOf, nextPeriodOf } from './months';

export interface SaftSchemaVersion {
    readonly auditFileVersion: string;
    readonly submittedFrom: string;
    /** The last day, or null while it is in force. */
    readonly submittedTo: string | null;
}

export const SAFT_RULES = {
    version: 'BG-SAFT/1.0.3-2026.1',
    retrievedOn: '2026-12-22',
    /** Nobody outside this product has read these rules yet. Changed only by an accountant's recorded answer. */
    reviewStatus: 'NOT_REVIEWED' as 'NOT_REVIEWED' | 'REVIEWED',
    schemas: [
        { auditFileVersion: '1.0.2', submittedFrom: '2026-04-01', submittedTo: '2026-10-31' },
        { auditFileVersion: '1.0.3', submittedFrom: '2026-11-01', submittedTo: null },
    ] as readonly SaftSchemaVersion[],
    /** The one schema this build writes. */
    writes: '1.0.3',
    schemaSha256: 'a152c5d02f359d7d1c132121d82db63492eed23cf0475b85f27069a2074d188f',
    monthlyFrom: '2026-01',
    annualFrom: '2026',
    onDemandFrom: '2026-07-01',
    /** A file of the duty's first year may be replaced to the end of the following February (§17 ал. 2). */
    firstYearReplaceTo: '03-01',
    /** The last January a company's duty can start in. */
    lastFirstYear: 2030,
    /** Afterwards: seven days from НАП's notice (ДОПК чл. 71к ал. 7). */
    noticeDays: 7,
    /** Months of free correction once the first-year rule no longer applies (ДОПК чл. 71к ал. 6). */
    laterCorrectionMonths: 6,
    software: { companyName: 'Inflect', id: 'Inflect ERP', version: '1' },
    maxFileBytes: 32 * 1024 * 1024,
    openQuestions: [
        'PLACEHOLDERS_OF_CUSTOMERS_SUPPLIERS_PRODUCTS_ASSETS',
        'BG_PREFIX_IN_TAX_REGISTRATION_NUMBER',
        'SELF_ASSESSED_PROTOCOL_PARTY_IN_SALES_INVOICES',
        'ONE_COUNTERPARTY_WITH_SEVERAL_CONTROL_ACCOUNTS',
        'QUANTITY_OF_A_LINE_WITHOUT_ONE',
        'FIRST_YEAR_OF_THE_DUTY',
        'CORRECTION_WINDOW_OF_THE_FIRST_ANNUAL_FILE',
        'SIGN_OF_TOTAL_QUANTITY_ISSUED',
        'MAXIMUM_FILE_SIZE',
    ],
    sources: [
        { title: 'НАП, SAF-T Приложение 2 (версия 1.0.3 от 13.10.2026) и XSD', confidence: 'PRIMARY' },
        { title: 'НАП, SAF-T Приложение 3 (версия 1.0.1)', confidence: 'PRIMARY' },
        { title: 'НАП, въпроси и отговори за SAF-T', confidence: 'SECONDARY' },
    ],
} as const;

/** The schema version a file filed on this day must follow, or null when none is known. */
export function saftSchemaOn(filingDay: string): SaftSchemaVersion | null {
    return SAFT_RULES.schemas.find((s) => s.submittedFrom <= filingDay && (s.submittedTo === null || filingDay <= s.submittedTo)) ?? null;
}

/** Whether these rules know files of this period at all. */
export function saftCoversPeriod(periodLabel: string): boolean {
    if (/^\d{4}-\d{2}$/.test(periodLabel)) return periodLabel >= SAFT_RULES.monthlyFrom;
    if (/^\d{4}$/.test(periodLabel)) return periodLabel >= SAFT_RULES.annualFrom;
    // The order must come after the function existed; the period it asks for may not start earlier.
    return periodLabel.slice(0, 10) >= SAFT_RULES.onDemandFrom;
}

/**
 * The last day an accepted MONTHLY file may be replaced without a notice from
 * НАП. Every company's duty starts in January of 2026 to 2030, and its first
 * year's files stay open to the end of the following February. Which of those
 * years is this company's first is a fact of its scope decision and is not
 * known here, so the window is given for each of them; the approver of a
 * correction checks it is theirs. Later: six months from the month's end.
 */
export function freeCorrectionEnds(monthLabel: string): string {
    const year = Number(monthLabel.slice(0, 4));
    if (year > SAFT_RULES.lastFirstYear) {
        let label = monthLabel;
        for (let i = 0; i < SAFT_RULES.laterCorrectionMonths; i += 1) label = nextPeriodOf(label);
        return toWorkingDay(lastDayOf(label));
    }
    return toWorkingDay(addCalendarDays(`${year + 1}-${SAFT_RULES.firstYearReplaceTo}`, -1));
}

function toWorkingDay(day: string): string {
    let at = day;
    while (!isWorkingDay(at)) at = addCalendarDays(at, 1);
    return at;
}
