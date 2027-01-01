import { z } from 'zod';
import { DUTY_FIRST_YEAR, DUTY_LAST_YEAR } from '@/lib/erp/duties/catalogue';

/**
 * Request bodies of ERP's checks and deadlines (Inflect Business P30). Strict:
 * a body never names a workspace, a person or an answer VIES gave.
 */
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const period = z.string().regex(/^\d{4}(-(0[1-9]|1[0-2])(-\d{2})?|-Q[1-4])?$/);

export const ErpVatCheckQuery = z.object({ partyKind: z.enum(['CUSTOMER', 'SUPPLIER']), partyId: id }).strict();
export const ErpVatCheckBody = z.object({ registrationId: id, bookId: id, commandId }).strict();
export const ErpVatCheckRecordBody = z
    .object({ registrationId: id, bookId: id, outcome: z.enum(['VALID', 'INVALID']), consultationNumber: z.string().min(1).max(60), answeredOn: day, commandId })
    .strict();

export const ErpRateProposalQuery = z.object({ currency: z.string().regex(/^[A-Z]{3}$/), day }).strict();
export const ErpRateReadBody = z.object({}).strict();

export const ErpDeadlinesQuery = z.object({ bookId: id, year: z.coerce.number().int().min(DUTY_FIRST_YEAR).max(DUTY_LAST_YEAR) }).strict();
export const ErpDutyHistoryQuery = z.object({ bookId: id, dutyCode: z.string().min(1).max(60), period }).strict();
export const ErpDutyRecordBody = z
    .object({
        bookId: id, dutyCode: z.string().min(1).max(60), period, state: z.enum(['OPEN', 'DONE', 'NOT_OWED', 'WITHDRAWN']),
        authorityReference: z.string().max(200).nullable().optional(), doneOn: day.nullable().optional(), expectedRecordNo: z.number().int().min(0), commandId,
    })
    .strict();
export const ErpDutyTaskBody = z.object({ bookId: id, dutyCode: z.string().min(1).max(60), period, assigneeUserId: id.nullable().optional() }).strict();
