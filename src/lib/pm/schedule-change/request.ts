/**
 * A change of dates as an agent asks for it (Islestone module 7.5b): work items
 * and, for each, one or two constraints. There is no field for a new date of an
 * item, because the schedule engine gives those. The shape alone is held here,
 * with bounds far above the change's own: those are checked with its other faults
 * (`usecases/pm/schedule-change.ts`), which name every item at fault at once.
 */
import { z } from 'zod';

const MANY = 500;

/** For an agent that sends a date it computed, or a person. */
const NOT_ASKED = 'A constraint has workItem, fixed, notBefore and finishBy, and nothing else. Leave these out: new dates are computed, and nobody is reassigned.';

export const ScheduleChangeRequest = z
    .object({
        constraints: z
            .array(
                z.strictObject(
                    {
                        /** An id or a key. */
                        workItem: z.string().min(1).max(200),
                        /** `false` is what leaving it out means. */
                        fixed: z.boolean().optional(),
                        notBefore: z.iso.date().nullable().optional(),
                        finishBy: z.iso.date().nullable().optional(),
                    },
                    { error: (issue) => (issue.code === 'unrecognized_keys' ? NOT_ASKED : undefined) },
                ),
            )
            .min(1)
            .max(MANY),
    })
    .strict();

export type ScheduleChangeRequestItem = z.infer<typeof ScheduleChangeRequest>;
