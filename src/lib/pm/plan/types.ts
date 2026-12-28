/**
 * A proposed plan of a project (Islestone module 7.1a): its limits, and the
 * form it is stored and shown in. An agent sends keys of its own, names, an
 * order and lengths; what is stored holds ids beside names, positions in place
 * of keys and the dates the code gave each item, so what a reviewer reads is
 * what approving makes.
 *
 * Client-safe: the review draws it as one reader is shown it (`PlanShown`).
 */
import { z } from 'zod';

import { ESTIMATE_UNITS } from '@/lib/pm/work-items/estimate';

/**
 * THE OWNER'S QUESTION "how large may one plan be?" (phase 7), here and nowhere
 * else. Sixty items is what one answer of the assistant can hold, and what one
 * approval makes well inside its transaction's bound.
 */
export const PLAN_LIMITS = {
    items: 60,
    milestones: 10,
    /** An item, its sub-items, and theirs. */
    levels: 3,
    /** "Waits for" links in the whole plan. */
    links: 100,
    labelsPerItem: 20,
    /** An item's length in working days: half a year, or it is a project. */
    days: 130,
    /** Existing work items it names as what it relied on. */
    reliedOn: 20,
    /** Assumptions, and open questions, each. */
    notes: 10,
    noteLength: 300,
    titleLength: 200,
    descriptionLength: 2_000,
    /** Every text of the plan together: a person reads all of it before they approve it. */
    textLength: 40_000,
    /** How far ahead a plan may finish. */
    yearsAhead: 5,
} as const;

const id = z.string().min(1).max(64);
const name = z.string().min(1).max(500);
const day = z.iso.date();
const position = z.number().int().min(0);
const named = z.object({ id, name }).strict();

const storedMilestone = z
    .object({
        name,
        /** One the project has already; null for one that approving makes. */
        existingId: id.nullable(),
        /** For a new one the day its last item finishes; for an existing one its own, as it was read. */
        dueDate: day.nullable(),
    })
    .strict();

const storedItem = z
    .object({
        title: z.string().min(1).max(PLAN_LIMITS.titleLength),
        description: z.string().max(PLAN_LIMITS.descriptionLength).nullable(),
        type: named,
        labels: z.array(named).max(PLAN_LIMITS.labelsPerItem),
        /** In the plan's `estimateUnit`: whole points, or minutes. */
        estimate: z.number().int().min(0).nullable(),
        /** Its length in working days; null for one that takes its dates from its sub-items. */
        days: z.number().int().min(1).max(PLAN_LIMITS.days).nullable(),
        startDate: day,
        dueDate: day,
        /** Positions in `items` and in `milestones`. A parent stands before its sub-items. */
        parent: position.nullable(),
        milestone: position.nullable(),
        waitsFor: z.array(position).max(PLAN_LIMITS.links),
    })
    .strict();

/** What the schedule says against a plan: it is laid out all the same, and the reviewer is told. */
export const PLAN_WARNINGS = ['AFTER_PROJECT_DUE', 'AFTER_MILESTONE_DUE', 'AFTER_WISHED_FINISH'] as const;

const storedWarning = z
    .object({
        code: z.enum(PLAN_WARNINGS),
        /** The day that is missed. */
        date: day,
        /** The items that finish after it. */
        items: z.array(position).max(PLAN_LIMITS.items),
        milestone: position.nullable(),
    })
    .strict();

const notes = z.array(z.string().min(1).max(PLAN_LIMITS.noteLength)).max(PLAN_LIMITS.notes);

/** A plan, with each existing item it relied on as `reliedOn` says. */
const planWith = <ReliedOn extends z.ZodType>(reliedOn: ReliedOn) =>
    z
        .object({
            title: z.string().min(1).max(PLAN_LIMITS.titleLength),
            project: named,
            startDate: day,
            finishDate: day,
            /** What the agent was asked for, at most one of the two. */
            wishedStart: day.nullable(),
            wishedFinish: day.nullable(),
            milestones: z.array(storedMilestone).max(PLAN_LIMITS.milestones),
            /** Milestone by milestone, those of none last, each parent before its sub-items. */
            items: z.array(storedItem).min(1).max(PLAN_LIMITS.items),
            /** The team's unit when the plan was made; null where no item has an estimate. */
            estimateUnit: z.enum(ESTIMATE_UNITS).nullable(),
            assumptions: notes,
            /** Not `questions`: the content guard takes that name, as a key, for a forged envelope of its own. */
            openQuestions: notes,
            reliedOn: z.array(reliedOn).max(PLAN_LIMITS.reliedOn),
            warnings: z.array(storedWarning).max(PLAN_LIMITS.milestones + 2),
        })
        .strict()
        // Approving reads every position, so one that names nothing is a payload nobody can approve.
        .refine((p) => p.items.every((item, at) => pointsWithin(p, item, at)) && p.warnings.every((w) => w.items.every((i) => i < p.items.length) && (w.milestone === null || w.milestone < p.milestones.length)), {
            message: 'A position in the plan names nothing.',
        });

const reliedOnItem = z.object({ id, key: z.string().min(1).max(64), title: name }).strict();

export const PlanStored = planWith(reliedOnItem);
/** The plan as one reader is shown it (8.4c): an item it relied on that they may not see is null, and nothing else differs. */
export const PlanShown = planWith(reliedOnItem.nullable());

function pointsWithin(p: { items: readonly unknown[]; milestones: readonly unknown[] }, item: z.infer<typeof storedItem>, at: number): boolean {
    return (
        (item.parent === null || item.parent < at) &&
        (item.milestone === null || item.milestone < p.milestones.length) &&
        item.waitsFor.every((other) => other !== at && other < p.items.length)
    );
}

export type PlanProposal = z.infer<typeof PlanStored>;
export type PlanShownTo = z.infer<typeof PlanShown>;
export type PlanItem = PlanProposal['items'][number];
export type PlanMilestone = PlanProposal['milestones'][number];
export type PlanWarning = PlanProposal['warnings'][number];
