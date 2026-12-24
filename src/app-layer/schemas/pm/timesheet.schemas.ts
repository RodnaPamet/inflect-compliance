/**
 * Request schemas for the PM module's timesheets and time tracking settings
 * (Islestone module A20a; Islestone's `src/lib/schemas/timesheet.ts`, same
 * licensor). Every body is strict; a week is any date in it (`YYYY-MM-DD`). An
 * explanation is sanitised by the usecase before it is stored, and its
 * plaintext length is checked there too.
 */
import { z } from 'zod';

import { TIMESHEET_LIMITS } from '@/lib/pm/time/timesheets';
import { DateOnly } from './date-only.schemas';

const Id = z.string().min(1).max(64);
const Explanation = z.string().trim().min(1).max(TIMESHEET_LIMITS.explanationMax);

export const SubmitTimesheetSchema = z
    .object({
        /** Any date of the week; the week is the Monday-to-Sunday holding it. */
        week: DateOnly,
    })
    .strict();

export const TimesheetExplanationSchema = z
    .object({
        /** Why it is returned or reopened (decision 270): shown to the person, never audited or notified. */
        explanation: Explanation,
    })
    .strict();

export const TimesheetWeekQuerySchema = z
    .object({
        week: DateOnly,
        userId: Id.optional(),
    })
    .strict();

export const TimesheetListQuerySchema = z
    .object({
        /** Waiting for a decision, oldest first; or decided in the last 12 weeks, newest first. */
        status: z.enum(['SUBMITTED', 'DECIDED']).default('SUBMITTED'),
        cursor: z.string().min(1).max(1024).optional(),
    })
    .strict();

export const TimeSettingsSchema = z
    .object({
        approvalRequired: z.boolean().optional(),
        /** A live workspace recipient list, or null for every holder of `pm_time.approve` (decision 269). */
        approvalRecipientListId: Id.nullable().optional(),
        /** An ISO 4217 code, or null for none; checked in the usecase. */
        currency: z.string().length(3).nullable().optional(),
    })
    .strict()
    .refine((v) => Object.keys(v).length > 0, { message: 'Name at least one setting to change.' });

export type SubmitTimesheetInput = z.infer<typeof SubmitTimesheetSchema>;
export type TimesheetExplanationInput = z.infer<typeof TimesheetExplanationSchema>;
export type TimesheetListQuery = z.infer<typeof TimesheetListQuerySchema>;
export type TimeSettingsInput = z.infer<typeof TimeSettingsSchema>;
