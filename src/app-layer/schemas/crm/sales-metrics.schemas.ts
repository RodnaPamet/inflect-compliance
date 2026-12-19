/**
 * Query shapes of CRM's sales report (Inflect Business P11.1). Every value is
 * text from the URL; what it means (a calendar day, a zone, a member, a
 * currency) is the usecase's to decide, so a refusal names the value in
 * words. A parameter the report does not take is dropped, never read.
 */
import { z } from 'zod';

const id = z.string().min(1).max(64);
const day = z.string().max(10);

/** The filters every figure, its records and its export share, so a headline drills down to its rows. */
const filters = {
    from: day.optional(),
    to: day.optional(),
    /** The usecase refuses a length outside 1 to 366 in words. */
    days: z.coerce.number().int().optional(),
    timeZone: z.string().max(64).optional(),
    pipelineId: id.optional(),
    /** A member's id, `me`, or `none`. */
    ownerUserId: id.optional(),
    currency: z.string().max(8).optional(),
};

export const CrmSalesMetricsQuery = z.object(filters).strip();

export const CrmSalesMetricRecordsQuery = z
    .object({
        ...filters,
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strip();
