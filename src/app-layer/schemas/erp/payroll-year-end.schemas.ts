/**
 * Request schemas for the year end of payroll (Inflect Business P32.3).
 * Strict: a state, a worked-out amount or an approver in a body is a 400.
 * A command id may come in the `Idempotency-Key` header instead of the body.
 */
import { z } from 'zod';
import { UNTAXED_SORTS, YEAR_DISCARD_CODES } from '@/lib/erp/hr/year-end/contract';

const id = z.string().min(1).max(40);
const version = z.number().int().min(1);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const commandId = z.string().min(1).max(200).optional();
const year = z.number().int().min(2026).max(2100);
const day = z.string().max(10);
const paperOn = day.nullable();
const minor = z.number().int().min(0);
const text = z.string().max(600);
const paid = z.object({ amountMinor: minor, paperOn }).strict().nullable();
const counted = z.object({ count: z.number().int(), paperOn }).strict().nullable();

const FactsBody = z
    .object({
        firstName: text, middleName: text, familyName: text, mainEmployer: z.boolean(), statementReference: text, debts: z.enum(['NONE', 'WILL_FILE_RETURN']).nullable(), debtsPaperOn: paperOn,
        capacity: z.object({ paperOn }).strict().nullable(), insurance: paid, lifeHealth: paid, retirement: paid,
        donations: z.object({ amounts: z.object({ '01': minor, '02': minor, '03': minor }).strict(), paperOn }).strict().nullable(), children: counted, disabledChildren: counted,
        otherEmployers: z.array(z.object({
            employerId: z.string().max(10), name: text, taxableMinor: minor, contributionsMinor: minor, abroadMinor: minor, taxMinor: minor, capacityMinor: minor, insuranceMinor: minor, lifeHealthMinor: minor, reference: text,
        }).strict()).max(20),
        untaxed: z.array(z.object({ code: z.enum(UNTAXED_SORTS), amountMinor: minor }).strict()).max(UNTAXED_SORTS.length),
        typedReliefs: z.object({ capacity: minor, insurance: minor, lifeHealth: minor, children: minor, disabledChildren: minor }).strict().nullable(),
        sickPay: z.enum(['TAXED', 'EXEMPT']).nullable(), rounding: z.enum(['WHOLE_EURO', 'EXACT']).nullable(),
    })
    .strict();

export const YearQuery = z.object({ bookId: id, taxYear: z.coerce.number().int().min(2026).max(2100) }).strict();
export const YearSettlementBody = z.object({ bookId: id, taxYear: year, employeeId: id, facts: FactsBody, commandId }).strict();
export const YearStatementBody = z.object({ bookId: id, taxYear: year, commandId }).strict();
export const YearApproveBody = z.object({ expectedVersion: version, contentHash: hash, acceptedWarnings: z.array(z.string().max(60)).max(20) }).strict();
export const YearDiscardBody = z.object({ expectedVersion: version, discardCode: z.enum(YEAR_DISCARD_CODES) }).strict();
/** Above zero was withheld, below was given back. */
export const YearDifferenceBody = z.object({ expectedVersion: version, movedMinor: z.number().int(), movedOn: day.nullable(), reference: text }).strict();
export const YearStatementResultBody = z.object({ expectedVersion: version, result: z.enum(['ACCEPTED', 'REFUSED']), reference: text, resultOn: day }).strict();
