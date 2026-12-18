/**
 * Request shapes of CRM's booking schedules and bookings (Inflect Business
 * P08.3b). Every body is strict: a member the route does not take is a 400,
 * never ignored, so a body cannot name a host's busy times, a status, a hold
 * expiry, a link or a workspace. The customer's link takes only a new start,
 * and only a reschedule link takes that.
 */
import { z } from 'zod';
import type { CrmBookingScheduleStatus, CrmBookingStatus } from '@prisma/client';

const booleanParam = z.enum(['true', 'false']).transform((v) => v === 'true');
const intParam = z
    .string()
    .regex(/^\d{1,3}$/)
    .transform((v) => Number(v));

/** Spelled out so a request never depends on which build of the client runs; a unit test holds them to the enums. */
export const CRM_BOOKING_SCHEDULE_STATUS_VALUES = ['ACTIVE', 'PAUSED', 'RETIRED'] as const satisfies readonly CrmBookingScheduleStatus[];
export const CRM_BOOKING_STATUS_VALUES = [
    'HELD',
    'CONFIRMED',
    'EXPIRED',
    'CANCELLED',
    'RESCHEDULED',
    'ATTENDED',
    'NO_SHOW',
] as const satisfies readonly CrmBookingStatus[];

const weeklyWindow = z
    .object({
        weekday: z.number().int(),
        startMinute: z.number().int(),
        endMinute: z.number().int(),
    })
    .strict();

/** A schedule's rules; the usecase checks every bound and says which is out of range. */
const scheduleRules = {
    scheduleLabel: z.string().max(400),
    timeZone: z.string().max(64),
    durationMinutes: z.number().int(),
    slotStepMinutes: z.number().int(),
    bufferBeforeMinutes: z.number().int(),
    bufferAfterMinutes: z.number().int(),
    minimumNoticeMinutes: z.number().int(),
    horizonDays: z.number().int(),
    holdMinutes: z.number().int(),
    weeklyHours: z.array(weeklyWindow).max(100),
    closedDates: z.array(z.string().max(10)).max(1000),
};

/** Add a schedule: its host and calendar are fixed once it exists. */
export const CrmBookingScheduleCreateBody = z
    .object({
        hostUserId: z.string().min(1).max(64),
        connectionId: z.string().min(1).max(64),
        scheduleLabel: scheduleRules.scheduleLabel,
        timeZone: scheduleRules.timeZone,
        durationMinutes: scheduleRules.durationMinutes,
        slotStepMinutes: scheduleRules.slotStepMinutes,
        bufferBeforeMinutes: scheduleRules.bufferBeforeMinutes.optional(),
        bufferAfterMinutes: scheduleRules.bufferAfterMinutes.optional(),
        minimumNoticeMinutes: scheduleRules.minimumNoticeMinutes.optional(),
        horizonDays: scheduleRules.horizonDays,
        holdMinutes: scheduleRules.holdMinutes,
        weeklyHours: scheduleRules.weeklyHours,
        closedDates: scheduleRules.closedDates.optional(),
    })
    .strict();

/** Change a schedule's rules or status, naming the version read. */
export const CrmBookingScheduleUpdateBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        scheduleLabel: scheduleRules.scheduleLabel.optional(),
        timeZone: scheduleRules.timeZone.optional(),
        durationMinutes: scheduleRules.durationMinutes.optional(),
        slotStepMinutes: scheduleRules.slotStepMinutes.optional(),
        bufferBeforeMinutes: scheduleRules.bufferBeforeMinutes.optional(),
        bufferAfterMinutes: scheduleRules.bufferAfterMinutes.optional(),
        minimumNoticeMinutes: scheduleRules.minimumNoticeMinutes.optional(),
        horizonDays: scheduleRules.horizonDays.optional(),
        holdMinutes: scheduleRules.holdMinutes.optional(),
        weeklyHours: scheduleRules.weeklyHours.optional(),
        closedDates: scheduleRules.closedDates.optional(),
        status: z.enum(CRM_BOOKING_SCHEDULE_STATUS_VALUES).optional(),
    })
    .strict();

/** The schedule list's filter: paused and retired schedules too (a manager's only). */
export const CrmBookingScheduleListQuery = z
    .object({
        includeInactive: booleanParam.optional(),
    })
    .strip();

/** The slots over a range of the schedule's local days. */
export const CrmBookingSlotQuery = z
    .object({
        fromDate: z.string().max(10).optional(),
        days: intParam.optional(),
    })
    .strip();

/** Hold an offered slot for a person; the command id may come in the `Idempotency-Key` header instead. */
export const CrmBookingHoldBody = z
    .object({
        scheduleId: z.string().min(1).max(64),
        personId: z.string().min(1).max(64),
        startsAt: z.string().max(40),
        commandId: z.string().max(100).optional(),
    })
    .strict();

/** The booking list's filters. */
export const CrmBookingListQuery = z
    .object({
        scheduleId: z.string().max(64).optional(),
        personId: z.string().max(64).optional(),
        hostUserId: z.string().max(64).optional(),
        status: z.enum(CRM_BOOKING_STATUS_VALUES).optional(),
        from: z.string().max(40).optional(),
        to: z.string().max(40).optional(),
        conflictsOnly: booleanParam.optional(),
    })
    .strip();

/** Cancel a booking, naming the version read and, optionally, why. */
export const CrmBookingCancelBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        reason: z.enum(['CUSTOMER_REQUEST', 'SELLER_REQUEST', 'HOST_UNAVAILABLE', 'CALENDAR_CONFLICT', 'OTHER']).optional(),
    })
    .strict();

/** Record whether a confirmed meeting happened, naming the version read. */
export const CrmBookingOutcomeBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        outcome: z.enum(['ATTENDED', 'NO_SHOW']),
    })
    .strict();

/** Issue the customer's links again; the command id may come in the `Idempotency-Key` header instead. */
export const CrmBookingLinksBody = z
    .object({
        commandId: z.string().max(100).optional(),
    })
    .strict();

/** The customer's link: a reschedule link reads the times from a day of the schedule's zone. */
export const CrmBookingLinkQuery = z
    .object({
        fromDate: z.string().max(10).optional(),
    })
    .strip();

/** The customer's link: confirm and cancel take nothing, a reschedule names the new start. */
export const CrmBookingLinkActBody = z
    .object({
        startsAt: z.string().max(40).optional(),
    })
    .strict();
