/**
 * Request schemas for the PM module's billable rates, a project's billable
 * default and Time totals (Islestone module A20b; Islestone's
 * `src/lib/schemas/billable-rate.ts`, same licensor). Every body is `.strict()`.
 */
import { z } from 'zod';

import { DateOnly } from '@/app-layer/schemas/pm/work-item.schemas';
import { TIME_EXPORT_FORMATS } from '@/lib/pm/time/export';
import { RATE_MINOR_MAX } from '@/lib/pm/time/money';
import { TIME_TOTALS_GROUPS } from '@/lib/pm/time/totals';

const Id = z.string().min(1).max(64);

export const SetBillableRateSchema = z
    .object({
        /** The day the rate starts to apply. */
        effectiveFrom: DateOnly,
        /** Whole minor units of the workspace's currency per hour; null: no rate at this level from this date. */
        hourlyRateMinor: z.number().int().min(0).max(RATE_MINOR_MAX).nullable(),
    })
    .strict();
export type SetBillableRateInput = z.infer<typeof SetBillableRateSchema>;

export const ProjectBillableDefaultSchema = z
    .object({
        /** New time entries on the project are billable unless unticked (decision 271). */
        billableByDefault: z.boolean(),
    })
    .strict();

/** The filter Time totals and the export share. */
const totalsFilter = {
    from: DateOnly,
    to: DateOnly,
    projectId: Id.optional(),
    userId: Id.optional(),
    billable: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
};

export const TimeTotalsQuerySchema = z.object({ ...totalsFilter, groupBy: z.enum(TIME_TOTALS_GROUPS).default('project') }).strict();

/** The export (A20d): the same filter, as CSV unless Excel is asked for (A20g). */
export const TimeExportQuerySchema = z.object({ ...totalsFilter, format: z.enum(TIME_EXPORT_FORMATS).default('csv') }).strict();
