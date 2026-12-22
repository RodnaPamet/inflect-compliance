/**
 * When a rule that no change starts fires (Islestone module A36a; Islestone's
 * `lib/automation/schedule.ts`, sub-phase 5.1d, same licensor; its owner
 * decisions 620, 632 and 633): the one schema a builder writes and a save reads.
 *
 *   - **A date trigger** (`DATE`; an item or a milestone due, a cycle started):
 *     so many days before (negative) or after the entity's own date, once per
 *     entity and date. A day, never a time.
 *   - **A recurring rule** (`RECURRING`; `RULE_SCHEDULE_FIRED`): not a cron
 *     string but every day, every working day of the rule's calendar, some
 *     weekdays, or one day a month (1 to 28, or the last), at a quarter hour. At
 *     most once a day, and about no item.
 *
 * Client-safe.
 */
import { z } from 'zod';

import { RULE_SCOPED_AUTOMATION_EVENTS, type RuleScopedAutomationEventName } from './events';

/** The recurring rule's trigger: its own schedule. */
export const RECURRING_TRIGGER = 'RULE_SCHEDULE_FIRED' as const satisfies RuleScopedAutomationEventName;

/** The triggers the nightly sweep finds a date for. */
export type DateTriggerName = Exclude<RuleScopedAutomationEventName, typeof RECURRING_TRIGGER>;
export const DATE_TRIGGERS: readonly DateTriggerName[] = RULE_SCOPED_AUTOMATION_EVENTS.filter((e): e is DateTriggerName => e !== RECURRING_TRIGGER);

/** Recurring rules On in a workspace, at most (its decision 632). */
export const RECURRING_RULES_MAX = 50;

/** A date trigger reaches a year either side of the date. */
export const DATE_OFFSET_MAX_DAYS = 365;

export const RECURRING_FREQUENCIES = ['DAILY', 'WORKING_DAYS', 'WEEKLY', 'MONTHLY'] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

const QUARTER_HOUR = /^([01]\d|2[0-3]):(00|15|30|45)$/;

const DateScheduleSchema = z
    .object({
        kind: z.literal('DATE'),
        /** Days after the entity's date (negative: before); 0 is the date itself. */
        offsetDays: z.number().int().min(-DATE_OFFSET_MAX_DAYS).max(DATE_OFFSET_MAX_DAYS),
    })
    .strict();

const RecurringScheduleSchema = z
    .object({
        kind: z.literal('RECURRING'),
        frequency: z.enum(RECURRING_FREQUENCIES),
        time: z.string().regex(QUARTER_HOUR, 'A time is HH:MM on a quarter hour.'),
        /** ISO weekdays (1 is Monday, 7 Sunday), for `WEEKLY` alone. */
        weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
        /** 1 to 28, or the month's last day, for `MONTHLY` alone. */
        dayOfMonth: z.union([z.number().int().min(1).max(28), z.literal('LAST')]).optional(),
    })
    .strict()
    .refine((s) => (s.frequency === 'WEEKLY') === (s.weekdays !== undefined), { message: 'Weekdays are named for a weekly schedule, and only for one.', path: ['weekdays'] })
    .refine((s) => (s.frequency === 'MONTHLY') === (s.dayOfMonth !== undefined), { message: 'A day of the month is named for a monthly schedule, and only for one.', path: ['dayOfMonth'] })
    .refine((s) => s.weekdays === undefined || new Set(s.weekdays).size === s.weekdays.length, { message: 'A weekday is named once.', path: ['weekdays'] });

export const ScheduleConfigSchema = z.union([DateScheduleSchema, RecurringScheduleSchema]);

export type DateSchedule = z.infer<typeof DateScheduleSchema>;
export type RecurringSchedule = z.infer<typeof RecurringScheduleSchema>;
export type ScheduleConfig = DateSchedule | RecurringSchedule;

export const isDateTrigger = (event: string): event is DateTriggerName => (DATE_TRIGGERS as readonly string[]).includes(event);

/** The kind of schedule a trigger takes; `null` for a change, which takes none. */
export function scheduleKindFor(event: string): ScheduleConfig['kind'] | null {
    if (event === RECURRING_TRIGGER) return 'RECURRING';
    return isDateTrigger(event) ? 'DATE' : null;
}

/** Parse a stored or sent schedule; `null` when it does not parse. */
export function parseScheduleConfig(raw: unknown): ScheduleConfig | null {
    const r = ScheduleConfigSchema.safeParse(raw);
    return r.success ? r.data : null;
}

/** A schedule's time as minutes after midnight. */
export function minuteOfDay(time: string): number {
    const [h, m] = time.split(':').map(Number) as [number, number];
    return h * 60 + m;
}
