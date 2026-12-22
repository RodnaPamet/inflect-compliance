/**
 * Request schemas for the PM module's capacity and time off (Islestone module
 * A21a; Islestone's `src/lib/schemas/workload.ts`, sub-phase 3.5a, same
 * licensor). Every body is strict; dates are date-only (`YYYY-MM-DD`); minutes
 * whole. A time-off type is one of three closed codes, so there is no free text
 * to sanitise.
 */
import { z } from 'zod';

import { TIME_OFF_TYPES, WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';

import { DateOnly } from './date-only.schemas';

const Id = z.string().min(1).max(64);
const WeeklyMinutes = z.number().int().min(0).max(WORKLOAD_LIMITS.weeklyMinutesMax);
const Version = z.number().int().min(1);

export const TimeOffTypeSchema = z.enum(TIME_OFF_TYPES);

export const WorkloadSettingsSchema = z.object({ defaultWeeklyMinutes: WeeklyMinutes }).strict();

export const SetMemberCapacitySchema = z
    .object({
        /** A Monday (400 `NOT_A_MONDAY` in the usecase). */
        effectiveFrom: DateOnly,
        weeklyMinutes: WeeklyMinutes,
        /** The team whose working calendar counts (decision 285); NULL: the workspace's. */
        calendarTeamId: Id.nullable(),
    })
    .strict();

export const TimeOffQuerySchema = z
    .object({
        from: DateOnly,
        to: DateOnly,
        /** Another member's dates; one's own when absent. */
        userId: Id.optional(),
    })
    .strict();

const TimeOffDayInputSchema = z
    .object({
        day: DateOnly,
        /** NULL: the whole day. */
        minutes: z.number().int().min(1).max(WORKLOAD_LIMITS.timeOffMinutesMax).nullable(),
        type: TimeOffTypeSchema,
        /** The version read; absent for a date that holds no time off yet. */
        version: Version.optional(),
    })
    .strict();

export const SetTimeOffDaysSchema = z
    .object({
        userId: Id.optional(),
        days: z.array(TimeOffDayInputSchema).min(1).max(WORKLOAD_LIMITS.timeOffDaysPerWrite),
    })
    .strict();

export const RemoveTimeOffDaysSchema = z
    .object({
        userId: Id.optional(),
        days: z.array(z.object({ day: DateOnly, version: Version }).strict()).min(1).max(WORKLOAD_LIMITS.timeOffDaysPerWrite),
    })
    .strict();

export type WorkloadSettingsInput = z.infer<typeof WorkloadSettingsSchema>;
export type SetMemberCapacityInput = z.infer<typeof SetMemberCapacitySchema>;
export type SetTimeOffDaysInput = z.infer<typeof SetTimeOffDaysSchema>;
export type RemoveTimeOffDaysInput = z.infer<typeof RemoveTimeOffDaysSchema>;
