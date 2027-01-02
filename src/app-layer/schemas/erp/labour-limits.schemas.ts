/**
 * Request schemas for the Labour Code's limits on overtime and leave (Inflect
 * Business P32.3). Strict: a `tenantId`, a finding, an amount or who recorded
 * something in a body is a 400, never ignored.
 */
import { z } from 'zod';
import { OVERTIME_CASES, OVERTIME_PERSON_STATEMENTS, type OvertimeCase } from '@/lib/erp/hr/labour-limits';
import { LEAVE_POSTPONED_FOR } from '@/lib/erp/hr/leave-years';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
/** The number of the record on screen: 0 before the first. */
const expectedNo = z.number().int().min(0);
const year = z.number().int().min(2000).max(2100);

export const OvertimeMonthQuery = z.object({ bookId: id.optional() }).strict();

export const OvertimeCaseBody = z
    .object({
        overtimeCase: z.number().int().refine((n): n is OvertimeCase => (OVERTIME_CASES as readonly number[]).includes(n)),
        orderNumber: z.string().min(1).max(100),
        orderedOn: day,
        person: z.enum(OVERTIME_PERSON_STATEMENTS),
        agreedOn: day.nullable(),
        restDayOn: day.nullable(),
        expectedNo,
    })
    .strict();

export const OvertimeAcknowledgementBody = z
    .object({ findingsHash: z.string().regex(/^[0-9a-f]{64}$/), reason: z.string().min(1).max(1_000), expectedNo })
    .strict();

export const OvertimeAgreementBody = z
    .object({ bookId: id, fromYear: year, yearHours: z.number().int(), sourceReference: z.string().min(1).max(500), expectedNumber: expectedNo })
    .strict();

export const OvertimeBookQuery = z.object({ bookId: id, year: z.coerce.number().int() }).strict();
export const OvertimeBookExportQuery = z.object({ bookId: id, year: z.coerce.number().int(), form: z.enum(['BOOK_CSV', 'BOOK_PDF', 'REPORT_PDF']) }).strict();

const evidence = z.string().min(1).max(500);
const days = z.number().int().min(0).max(1_000);
export const LeaveStatementBody = z.discriminatedUnion('statement', [
    z.object({ statement: z.literal('SERVICE_BEFORE'), months: z.number().int().min(0).max(720), evidence, expectedNo }).strict(),
    z.object({ statement: z.literal('OPENING_YEARS'), years: z.array(z.object({ year, days }).strict()).min(1).max(30), evidence, expectedNo }).strict(),
    z.object({
        statement: z.literal('LEAVE_POSTPONED'), year, days, reasonEndedIn: year.nullable(), postponedFor: z.enum(LEAVE_POSTPONED_FOR), expectedNo,
    }).strict(),
]);
