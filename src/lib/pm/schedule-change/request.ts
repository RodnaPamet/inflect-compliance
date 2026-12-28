/**
 * A change of dates as an agent asks for it (Islestone module 7.5b): work items
 * and, for each, one or two constraints. There is no field for a new date of an
 * item, because the schedule engine gives those. The shape alone is held here,
 * with bounds far above the change's own: those are checked with its other faults
 * (`usecases/pm/schedule-change.ts`), which name every item at fault at once.
 */
import { z } from 'zod';

const MANY = 500;

export const ScheduleChangeRequest = z
    .object({
        constraints: z
            .array(
                z
                    .object({
                        /** An id or a key. */
                        workItem: z.string().min(1).max(200),
                        /** `false` is what leaving it out means. */
                        fixed: z.boolean().optional(),
                        notBefore: z.iso.date().nullable().optional(),
                        finishBy: z.iso.date().nullable().optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(MANY),
    })
    .strict();

export type ScheduleChangeRequestItem = z.infer<typeof ScheduleChangeRequest>;
