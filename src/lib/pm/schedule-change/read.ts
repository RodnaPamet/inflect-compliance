/**
 * A change of a project's dates as an agent asked for it, held against the
 * project's timeline (Islestone module 7.5b, 7.5c): the constraints the schedule
 * engine is given, or what is wrong with them. Every fault is said to the agent
 * in a sentence it can act on: which work item, which constraint of it, why, and
 * what to send instead. Pure, so that the use case and the evaluation of the
 * skill (`lib/modules/pm/skill-check-schedule.ts`) hold an answer to one rule.
 */
import { itemTree } from '@/app-layer/domain/pm/schedule/tree';
import { scheduleInputOf, scheduleStatusOf, type TimelineData, type TimelineRow } from '@/lib/pm/work-items/timeline';

import { staysBecause, type AskedConstraint, type DraftedChange, type ScheduleGround } from './draft';
import type { ScheduleChangeRequestItem } from './request';
import { SCHEDULE_CHANGE_LIMITS, type ScheduleChange, type StayReason } from './types';

export interface ScheduleFault {
    /** As the agent named the item, or its key; null for the request as a whole. */
    ref: string | null;
    says: string;
}

/** What was asked of one item. */
export type ItemConstraint = ScheduleChangeRequestItem['constraints'][number];
export type KeyedConstraint = AskedConstraint & { key: string };

const STAYS_SAYS: Record<Exclude<StayReason, 'PARENT' | 'OTHER_PROJECT'>, string> = {
    STARTED: 'it has started, so its dates stay as they are. Leave it out.',
    NO_DATES: 'it has no dates to move. It needs a start or a due date first.',
    REVERSED: 'its start date is after its due date. That has to be corrected first.',
    HIDDEN_DATES: 'its type does not show a date it has, so its dates stay as they are. Leave it out.',
    UNSEEN_BLOCKER: 'it waits for a work item you cannot see, so its dates stay as they are. Leave it out.',
};

/** What is wrong with one item's constraints, read by themselves. */
function faultsOf({ fixed, notBefore, finishBy }: ItemConstraint, asOf: string): string[] {
    if (!fixed && !notBefore && !finishBy) return ['name fixed, notBefore or finishBy for it.'];
    if (fixed && (notBefore || finishBy)) return ['fixed keeps both its dates. Leave notBefore and finishBy out, or leave fixed out.'];
    const latest = `${Number(asOf.slice(0, 4)) + SCHEDULE_CHANGE_LIMITS.yearsAhead}${asOf.slice(4)}`;
    const faults = Object.entries({ notBefore, finishBy }).flatMap(([field, date]) => {
        if (!date) return [];
        if (date < asOf) return [`${field} has passed: today is ${asOf}.`];
        return date > latest ? [`${field} is more than ${SCHEDULE_CHANGE_LIMITS.yearsAhead} years ahead.`] : [];
    });
    return notBefore && finishBy && notBefore > finishBy ? [...faults, 'notBefore is after finishBy.'] : faults;
}

/** What was asked of the items of a timeline, for the engine, and everything that is wrong with it. */
export function readConstraints(named: ReadonlyArray<{ asked: ItemConstraint; row: TimelineRow }>, timeline: TimelineData, ground: ScheduleGround): { constraints: KeyedConstraint[]; faults: ScheduleFault[] } {
    const tree = itemTree(scheduleInputOf(timeline).items);
    const rows = new Map(timeline.rows.map((r) => [r.id, r]));
    const constraints: KeyedConstraint[] = [];
    const faults: ScheduleFault[] = [];
    const seen = new Set<string>();
    for (const { asked: c, row } of named) {
        const say = (says: string) => faults.push({ ref: row.key, says });
        if (seen.has(row.id)) say('it is named more than once. Give all that is asked of it together.');
        seen.add(row.id);
        faultsOf(c, timeline.asOf).forEach(say);
        const status = scheduleStatusOf(row.stateCategory);
        if (status === null || status === 'done') {
            say('it is closed; its dates are history. Leave it out.');
            continue;
        }
        const own = tree.children.has(row.id) ? null : staysBecause(row, ground);
        if (own !== null) say(STAYS_SAYS[own as keyof typeof STAYS_SAYS]);
        else if (tree.children.has(row.id) && tree.leavesOf(row.id).every((id) => scheduleStatusOf(rows.get(id)!.stateCategory) !== 'open' || staysBecause(rows.get(id)!, ground) !== null)) {
            say('it has its dates from its sub-items, and none of those can be moved. Leave it out.');
        }
        const of = { id: row.id, key: row.key };
        if (c.fixed) constraints.push({ ...of, kind: 'FIXED', date: null });
        if (c.notBefore) constraints.push({ ...of, kind: 'NOT_BEFORE', date: c.notBefore });
        if (c.finishBy) constraints.push({ ...of, kind: 'FINISH_BY', date: c.finishBy });
    }
    return { constraints, faults };
}

const FIELD = { FIXED: 'fixed', NOT_BEFORE: 'notBefore', FINISH_BY: 'finishBy' } as const;
/** A constraint as the agent sent it: `ENG-4 notBefore 2027-03-01`. */
const sent = ({ key, kind, date }: KeyedConstraint): string => [key, FIELD[kind], date].filter(Boolean).join(' ');

/** Why a constraint cannot be met, for the agent, which may ask for something else. */
function unmetSays(constraints: readonly KeyedConstraint[], u: ScheduleChange['unmet'][number]): string {
    const c = constraints[u.constraint]!;
    const other = u.hold.kind === 'CONSTRAINT' ? constraints[u.hold.constraint]! : null;
    const about = { FIXED: 'keeps its dates', NOT_BEFORE: 'may not start earlier', FINISH_BY: 'must be done by its own day' };
    const why =
        u.hold.kind === 'CONSTRAINT'
            ? `${other!.key} ${about[other!.kind]}`
            : { TODAY: `there are too few working days from today on, beginning with ${u.hold.workItem.key}`, STARTED: `${u.hold.workItem.key} has started and ends when it ends`, STAYS: `the dates of ${u.hold.workItem.key} cannot be moved here` }[u.hold.kind];
    if (c.kind === 'FINISH_BY') return `${u.workItem.key} cannot be done by ${c.date}: ${u.day} is the earliest, because ${why}.`;
    if (c.kind === 'FIXED') return `${u.workItem.key} cannot keep its dates: it can start on ${u.day} at the earliest, because ${why}.`;
    return `${u.workItem.key} starts on ${u.day}, before ${c.date}, because ${why}.`;
}

/** Items one sentence names. */
const NAMES_TOLD = 5;

/** Why the engine worked out no change that could be proposed. */
export function draftFaults(drafted: Exclude<DraftedChange, { ok: true }>, constraints: readonly KeyedConstraint[]): ScheduleFault[] {
    const whole = (says: string): ScheduleFault[] => [{ ref: null, says }];
    switch (drafted.error) {
        case 'CYCLE': {
            const loop = drafted.keys.length > NAMES_TOLD ? `${drafted.keys.slice(0, NAMES_TOLD).join(', ')} (+${drafted.keys.length - NAMES_TOLD})` : drafted.keys.join(', ');
            return whole(`work items of this project block each other in a loop, so no date can be computed: ${loop}. No other constraint helps. A person has to take one of those relations out first.`);
        }
        case 'TOO_LARGE':
            return whole('the project has too many work items for its dates to be computed.');
        case 'TOO_MANY_MOVES': {
            const most = drafted.by.slice(0, 3).map(({ constraint, count }) => `${count} because of ${sent(constraints[constraint]!)}`);
            return whole(`it would move ${drafted.count} work items, and one change moves at most ${SCHEDULE_CHANGE_LIMITS.moves}: ${most.join(', ')}. Leave out the constraint that moves the most, or give it a day nearer to the dates there are.`);
        }
        case 'NOTHING_MOVES':
            if (drafted.unmet.length === 0) return whole('the dates hold all of this already, so there is nothing to change.');
            return drafted.unmet.map((u) => ({ ref: null, says: unmetSays(constraints, u) }));
    }
}
