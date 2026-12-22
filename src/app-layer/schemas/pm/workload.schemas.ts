/**
 * Request schemas for the PM module's capacity, time off and workload (Islestone
 * module A21; Islestone's `src/lib/schemas/workload.ts`, sub-phase 3.5, same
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

const People = WORKLOAD_LIMITS.peopleFilterMax;

export const WorkloadQuerySchema = z
    .object({
        /** A Monday, not before the current week; the current week when absent. */
        from: DateOnly.optional(),
        weeks: z.coerce.number().int().min(1).max(WORKLOAD_LIMITS.weeksMax).optional(),
        /** One person or several, comma-separated (`me` for the caller); at most `peopleFilterMax`. */
        userId: z
            .string()
            .min(1)
            .max(People * 65)
            .refine((v) => v.split(',').length <= People && v.split(',').every((id) => id.length >= 1 && id.length <= 64), `At most ${People} people.`)
            .optional(),
        /** People with counted work in this project in the window; their cells show its share. */
        projectId: Id.optional(),
        /** People with counted work in this team's projects in the window. */
        teamId: Id.optional(),
        /** The people a recipient list of the workspace resolves to. */
        recipientListId: Id.optional(),
        /** Only people over capacity in some week of the window. */
        over: z.enum(['true', 'false']).optional(),
    })
    .strict();

export const WorkloadCellQuerySchema = z
    .object({
        /** `me` the caller, `unassigned` the work assigned to nobody. */
        userId: Id,
        /** The week's Monday, not before the current week. */
        week: DateOnly,
    })
    .strict();

export type WorkloadQuery = z.infer<typeof WorkloadQuerySchema>;
export type WorkloadCellQuery = z.infer<typeof WorkloadCellQuerySchema>;
export type WorkloadSettingsInput = z.infer<typeof WorkloadSettingsSchema>;
export type SetMemberCapacityInput = z.infer<typeof SetMemberCapacitySchema>;
export type SetTimeOffDaysInput = z.infer<typeof SetTimeOffDaysSchema>;
export type RemoveTimeOffDaysInput = z.infer<typeof RemoveTimeOffDaysSchema>;
