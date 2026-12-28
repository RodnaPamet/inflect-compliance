/**
 * A proposed change of a project's dates (Islestone module 7.5b): its limits, and
 * the form it is stored and shown in. What an agent sends names items and
 * constraints and no new date (`request.ts`); every new date here is one the
 * module's schedule engine computed (`draft.ts`), stored with the version of each
 * item it was read from, so approving can refuse once one of them has changed.
 *
 * Client-safe: the review draws it as one reader is shown it
 * (`ScheduleChangeShown`), where an item they may not see is null.
 */
import { z } from 'zod';

import { CONSTRAINT_KINDS } from '@/app-layer/domain/pm/schedule/solve';
import { RESCHEDULE_MAX } from '@/lib/pm/work-items/reschedule';

export const SCHEDULE_CHANGE_LIMITS = {
    /** Items one request may name. */
    items: 100,
    /** Items one approval moves: what one change of dates on the timeline may (owner decision 194). */
    moves: RESCHEDULE_MAX,
    /** Items named among those that stay; the rest are counted. */
    stays: 30,
    /** Milestones whose end changes: at most one an item that moves, and those of what the engine shifts behind them. */
    milestones: 200,
    /** How far ahead a constraint may lie, in years. */
    yearsAhead: 5,
} as const;

/** Why an item the change would move stays where it is, or what the change does to a parent. */
export const STAY_REASONS = [
    'STARTED',
    'OTHER_PROJECT',
    /** Something it waits for is in a project the proposer may not see, so what it could move to is not known. */
    'UNSEEN_BLOCKER',
    'NO_DATES',
    'HIDDEN_DATES',
    'REVERSED',
    /** Its own dates no longer hold its sub-items'. They are its own, and nobody asked for them. */
    'PARENT',
] as const;
export type StayReason = (typeof STAY_REASONS)[number];

const id = z.string().min(1).max(64);
const name = z.string().min(1).max(500);
const day = z.iso.date();
const version = z.number().int().min(1);
const workItem = z.object({ id, key: z.string().min(1).max(64), title: name }).strict();
const dates = z.object({ startDate: day.nullable(), dueDate: day.nullable() }).strict();
/** A position in `constraints`. */
const constraint = z.number().int().min(0);
/** The last day of something by the engine's word, before and after; null where it has no dates. */
const ends = { before: day.nullable(), after: day.nullable() };

/** What was asked for one item; `date` is null for `FIXED`. */
const asked = z.object({ workItem, kind: z.enum(CONSTRAINT_KINDS), date: day.nullable() }).strict();

const moveBecause = <Ref extends z.ZodType>(ref: Ref) =>
    z
        .object({
            workItem,
            version,
            from: dates,
            to: dates,
            because: z.discriminatedUnion('kind', [
                /** What was asked of it, or of a parent of it. */
                z.object({ kind: z.literal('CONSTRAINT'), constraint }).strict(),
                /** It waits for this one, and can start no earlier. */
                z.object({ kind: z.literal('AFTER'), workItem: ref }).strict(),
                /** Earlier, so that what was asked of a later item can be met. */
                z.object({ kind: z.literal('FOR'), constraint }).strict(),
            ]),
        })
        .strict();

const unmetBy = <Ref extends z.ZodType>(ref: Ref) =>
    z
        .object({
            constraint,
            /** The item that misses it: the one named, or a sub-item of it. */
            workItem,
            /** The nearest day there is: its end for `FINISH_BY`, its start for the other two. */
            day,
            /** What holds it there. */
            hold: z.discriminatedUnion('kind', [
                /** Too few working days from today on, beginning with this item. */
                z.object({ kind: z.literal('TODAY'), workItem: ref }).strict(),
                z.object({ kind: z.literal('CONSTRAINT'), constraint }).strict(),
                z.object({ kind: z.literal('STARTED'), workItem: ref }).strict(),
                /** Its dates do not move here. */
                z.object({ kind: z.literal('STAYS'), workItem: ref }).strict(),
            ]),
        })
        .strict();

const stayingFor = <Why extends z.ZodType>(why: Why) => z.object({ workItem, why }).strict();

const changeOf = <Asked extends z.ZodType, Move extends z.ZodType, Unmet extends z.ZodType, Stay extends z.ZodType>(of: { asked: Asked; move: Move; unmet: Unmet; stay: Stay }) =>
    z
        .object({
            project: z.object({ id, name }).strict(),
            /** The day it was worked out on: no new date lies before it. */
            asOf: day,
            constraints: z
                .array(of.asked)
                .min(1)
                .max(SCHEDULE_CHANGE_LIMITS.items * 2),
            moves: z.array(of.move).min(1).max(SCHEDULE_CHANGE_LIMITS.moves),
            /** Constraints that cannot be met together with the rest. */
            unmet: z.array(of.unmet).max(SCHEDULE_CHANGE_LIMITS.items * 2),
            stays: z.object({ items: z.array(of.stay).max(SCHEDULE_CHANGE_LIMITS.stays), more: z.number().int().min(0) }).strict(),
            milestones: z.array(z.object({ id, name, dueDate: day.nullable(), ...ends }).strict()).max(SCHEDULE_CHANGE_LIMITS.milestones),
            /** The project's own end. */
            finish: z.object({ dueDate: day.nullable(), ...ends }).strict(),
            /** The items whose dates stay and that a new date rests on: a change of one makes the proposal old. */
            restsOn: z.array(z.object({ id, version }).strict()).max(SCHEDULE_CHANGE_LIMITS.items * 10),
        })
        .strict()
        // Every reader looks a position up, so one that names nothing is a payload nobody can read.
        .refine((c) => pointsWithin(c as unknown as Positions), { message: 'A position in the change names nothing.' });

interface Positions {
    constraints: readonly unknown[];
    moves: ReadonlyArray<{ because: { kind: string; constraint?: number } } | null>;
    unmet: ReadonlyArray<{ constraint: number; hold: { kind: string; constraint?: number } } | null>;
}

function pointsWithin({ constraints, moves, unmet }: Positions): boolean {
    const names = (at: number | undefined) => at === undefined || at < constraints.length;
    return moves.every((m) => m === null || names(m.because.constraint)) && unmet.every((u) => u === null || (names(u.constraint) && names(u.hold.constraint)));
}

export const ScheduleChangeStored = changeOf({ asked, move: moveBecause(workItem), unmet: unmetBy(workItem), stay: stayingFor(z.enum(STAY_REASONS)) });
/**
 * The change as one reader is shown it (8.4c). A line about an item they may not
 * see is null, with its dates; where the line of another item leads to one, that
 * place is null. `UNSEEN_BY_READER`: what the item waits for is hidden from this
 * reader too, and not only from whoever proposed the change.
 */
export const ScheduleChangeShown = changeOf({
    asked: asked.nullable(),
    move: moveBecause(workItem.nullable()).nullable(),
    unmet: unmetBy(workItem.nullable()).nullable(),
    stay: stayingFor(z.enum([...STAY_REASONS, 'UNSEEN_BY_READER'])).nullable(),
});

export type ScheduleChange = z.infer<typeof ScheduleChangeStored>;
export type ScheduleChangeShownTo = z.infer<typeof ScheduleChangeShown>;
export type ChangedItem = z.infer<typeof workItem>;
