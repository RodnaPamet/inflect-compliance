/**
 * Request schemas for the PM module's working calendars (Islestone module
 * A14; Islestone's `src/lib/schemas/working-calendar.ts`, same licensor).
 * Every body is strict: a field the route does not take is a 400.
 */
import { z } from 'zod';

import { WORKING_CALENDAR_LIMITS } from '@/lib/pm/scheduling/working-calendar';
import { DateOnly } from './date-only.schemas';

export const SetWorkingCalendarSchema = z
    .object({
        name: z.string().trim().min(1).max(WORKING_CALENDAR_LIMITS.nameMax).optional(),
        timeZone: z.string().trim().min(1).max(64),
        workingWeekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    })
    .strict();

export const AddHolidaysSchema = z
    .object({
        holidays: z
            .array(z.object({ day: DateOnly, name: z.string().trim().min(1).max(WORKING_CALENDAR_LIMITS.holidayNameMax) }).strict())
            .min(1)
            .max(WORKING_CALENDAR_LIMITS.holidaysPerRequest),
    })
    .strict();

export type SetWorkingCalendarInput = z.infer<typeof SetWorkingCalendarSchema>;
export type AddHolidaysInput = z.infer<typeof AddHolidaysSchema>;
