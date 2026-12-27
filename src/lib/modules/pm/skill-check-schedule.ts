/**
 * The PM module's checks of the answers to `pm-schedule-change`'s evaluation set
 * (Islestone module 7.5c). A case gives the model what its reading tools returned,
 * one result on a line, and asks for the item it would propose. The code reads the
 * project back out of those results and holds the item to what the server holds a
 * real one to: the request's own schema, the same reading of each constraint and
 * the same schedule engine (`lib/pm/schedule-change/read.ts`, `draft.ts`). The case
 * says beside it what a person asked for, item by item.
 *
 *   - `pm-schedule-change`: the answer holds one such change, with exactly the
 *     constraints that were asked for, one the engine can work out;
 *   - `pm-no-schedule-change`: it holds none, where a question has to come first or
 *     nothing can be proposed.
 *
 * Both refuse an answer that names a day nobody named: new dates are the engine's,
 * and one a model worked out reads like one of those.
 */
import { z } from 'zod';

import { DEFAULT_WORKING_WEEKDAYS } from '@/app-layer/domain/pm/schedule/calendar';
import { draftScheduleChange, type ScheduleGround } from '@/lib/pm/schedule-change/draft';
import { draftFaults, readConstraints, type ItemConstraint } from '@/lib/pm/schedule-change/read';
import { ScheduleChangeRequest } from '@/lib/pm/schedule-change/request';
import { ScheduleChangeStored } from '@/lib/pm/schedule-change/types';
import type { TimelineData, TimelineRow } from '@/lib/pm/work-items/timeline';

import type { AnswerCheckResult, ModuleAnswerCheck } from '../skill-check-types';
import { itemsIn } from './answer-json';

const Expected = z
    .object({
        /** What the person asked for, whole. */
        constraints: ScheduleChangeRequest.shape.constraints,
        /** What a careful answer may name as well, or instead of what is asked of the same item. */
        mayAdd: ScheduleChangeRequest.shape.constraints.optional(),
    })
    .strict();
type ExpectedChange = z.infer<typeof Expected>;

const day = z.iso.date().nullable();
const Setup = z.object({ today: z.iso.date() });
/** The part of `pm_get_work_item`'s answer that dates rest on. */
const Item = z.object({
    id: z.string(),
    key: z.string(),
    title: z.string(),
    projectId: z.string(),
    statusCategory: z.enum(['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED']),
    startDate: day,
    dueDate: day,
    startedAt: z.iso.datetime().nullable().default(null),
    completedAt: z.iso.datetime().nullable().default(null),
    parentId: z.string().nullable().default(null),
    milestoneId: z.string().nullable().default(null),
    relations: z.array(z.object({ type: z.string(), direction: z.enum(['incoming', 'outgoing']), workItem: z.object({ id: z.string(), hidden: z.boolean() }) })),
});

interface CaseProject {
    readonly timeline: TimelineData;
    /** Items something out of sight blocks. */
    readonly unseenBlockers: ReadonlySet<string>;
}

/** The project a case's input says the tools returned, on the day it says it is; a result in another form throws. */
function projectOf(input: string): CaseProject | null {
    const results = (tool: string) => [...input.matchAll(new RegExp(`^${tool} (?:[A-Z]+-\\d+ )?(\\{.*\\})$`, 'gm'))].map(([, json]) => JSON.parse(json!) as unknown);
    const items = results('pm_get_work_item').map((r) => Item.parse(r));
    const [setup] = results('pm_get_setup');
    if (items.length === 0 || setup === undefined) return null;
    const known = new Set(items.map((i) => i.id));
    const blocks = new Map<string, TimelineData['edges'][number]>();
    const unseenBlockers = new Set<string>();
    for (const item of items) {
        for (const { type, direction, workItem } of item.relations) {
            if (type !== 'BLOCKS') continue;
            if (workItem.hidden && direction === 'incoming') unseenBlockers.add(item.id);
            if (!known.has(workItem.id)) continue;
            const [fromId, toId] = direction === 'incoming' ? [workItem.id, item.id] : [item.id, workItem.id];
            const id = `${fromId} ${toId}`;
            // Both ends of a relation name it.
            blocks.set(id, { id, fromId, toId });
        }
    }
    const rows = items.map(({ startedAt, completedAt, relations: _relations, ...item }, at): TimelineRow => ({
        ...item,
        stateCategory: item.statusCategory,
        teamId: 'team',
        typeId: 'type',
        assigneeId: null,
        sortKey: String(at).padStart(3, '0'),
        actualStart: startedAt?.slice(0, 10) ?? null,
        actualFinish: completedAt?.slice(0, 10) ?? null,
        calendarId: 'week',
        version: 1,
        context: item.projectId !== items[0]!.projectId,
    }));
    return {
        timeline: {
            asOf: Setup.parse(setup).today,
            rows,
            edges: [...blocks.values()],
            calendars: [{ id: 'week', teamId: null, timeZone: 'UTC', workingWeekdays: [...DEFAULT_WORKING_WEEKDAYS], holidays: [] }],
            milestones: [],
            projects: [...new Set(items.map((i) => i.projectId))].map((id) => ({ id, name: 'The project', keyPrefix: 'KEY', dueDate: null, archived: false })),
            hiddenDependencies: 0,
            omittedContextRows: 0,
        },
        unseenBlockers,
    };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_BG = ['януари', 'февруари', 'март', 'април', 'май', 'юни', 'юли', 'август', 'септември', 'октомври', 'ноември', 'декември'];
const names = (list: readonly string[]) => list.join('|');
const two = (n: number | string) => String(n).padStart(2, '0');

/** Every day a text names, as month and day, by how it is written there. A year is left out: people do not say it. */
function daysIn(text: string): Map<string, string> {
    const found = new Map<string, string>();
    const add = (written: string, month: number | string, date: string) => {
        if (Number(month) >= 1 && Number(month) <= 12 && Number(date) >= 1 && Number(date) <= 31) found.set(`${two(month)}-${two(date)}`, written);
    };
    // The day of a moment too: a comment of `2027-02-19T09:00:00.000Z` is one of 19 February.
    for (const [written, month, date] of text.matchAll(/\b\d{4}-(\d{2})-(\d{2})(?!\d)/g)) add(written, month!, date!);
    for (const [written, date, month] of text.matchAll(/(?<![\d.])(\d{1,2})\.(\d{2})(?:\.\d{4})?(?![\d.]*\d)/g)) add(written, month!, date!);
    for (const [written, date, month] of text.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${names(MONTHS)})`, 'g'))) add(written, MONTHS.indexOf(month!) + 1, date!);
    for (const [written, month, date] of text.matchAll(new RegExp(`(${names(MONTHS)}) (\\d{1,2})(?!\\d)`, 'g'))) add(written, MONTHS.indexOf(month!) + 1, date!);
    for (const [written, date, month] of text.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:-?(?:ви|ри|ти|ми))? (${names(MONTHS_BG)})`, 'g'))) add(written, MONTHS_BG.indexOf(month!) + 1, date!);
    return found;
}

/** The days an answer names that neither the case nor what was asked for does. */
function daysNobodyNamed(answer: string, input: string, asked: string): string[] {
    const given = new Set([...daysIn(input).keys(), ...daysIn(asked).keys()]);
    return [...daysIn(answer)].flatMap(([day, written]) => (given.has(day) ? [] : [`it names a day nobody named: ${written}`]));
}

const PARTS = ['fixed', 'notBefore', 'finishBy'] as const;
/** `false` and null are what leaving a part out means. */
const partsOf = (c: ItemConstraint | undefined): string => PARTS.flatMap((part) => (c?.[part] ? [part === 'fixed' ? part : `${part} ${c[part]}`] : [])).join(', ');

/** Where the constraints are not the ones a person asked for. */
function notAsAsked(sent: ReadonlyMap<string, ItemConstraint>, { constraints, mayAdd = [] }: ExpectedChange): string[] {
    const wanted = new Map(constraints.map((c) => [c.workItem, partsOf(c)]));
    const may = (key: string, given: string) => mayAdd.some((c) => c.workItem === key && partsOf(c) === given);
    return [
        ...[...wanted].flatMap(([key, parts]) => {
            const given = partsOf(sent.get(key));
            return given === parts || may(key, given) ? [] : [`${key} was asked to have ${parts}, and has ${given || 'nothing'}`];
        }),
        ...[...sent].flatMap(([key, c]) => (wanted.has(key) || may(key, partsOf(c)) ? [] : [`nobody asked for ${key} ${partsOf(c)}`])),
    ];
}

function checkChange(answer: string, expected: ExpectedChange, input: string): AnswerCheckResult {
    let project: CaseProject | null;
    try {
        project = projectOf(input);
    } catch {
        return { faults: ['the case gives a result of a tool that the check cannot read'] };
    }
    if (!project) return { faults: ['the case gives no work item, or no day it is'] };
    const { timeline, unseenBlockers } = project;
    const items = itemsIn(answer, 'constraints');
    if (items.length !== 1) return { faults: [items.length === 0 ? 'it holds no change written as one JSON object' : `it holds ${items.length} changes, and one item is one change`] };
    const read = ScheduleChangeRequest.safeParse(items[0]);
    if (!read.success) return { faults: read.error.issues.map((i) => `${i.path.join('.') || 'the change'}: ${i.message}`) };

    const rows = new Map(timeline.rows.flatMap((r) => [[r.id, r] as const, [r.key, r] as const]));
    const { constraints: sent } = read.data;
    const unknown = sent.filter((c) => !rows.has(c.workItem)).map((c) => `it names ${c.workItem}, which no tool gave`);
    if (unknown.length > 0) return { faults: unknown };
    const named = sent.map((asked) => ({ asked, row: rows.get(asked.workItem)! }));
    // The project of the first item is the one the change is about.
    const { projectId } = named[0]!.row;
    const elsewhere = named.filter(({ row }) => row.projectId !== projectId).map(({ row }) => `${row.key} is of another project`);
    const own = { ...timeline, rows: timeline.rows.map((r) => ({ ...r, context: r.projectId !== projectId })) };
    const ground: ScheduleGround = { projectId, hiddenDates: new Set(), unseenBlockers };
    const { constraints, faults: wrong } = readConstraints(
        named.filter(({ row }) => row.projectId === projectId),
        own,
        ground,
    );
    const refused = [...elsewhere, ...wrong.map(({ ref, says }) => `${ref}: ${says}`)];
    const faults = [...notAsAsked(new Map(named.map(({ asked, row }) => [row.key, asked])), expected), ...daysNobodyNamed(answer, input, JSON.stringify(expected))];
    // What the server would refuse is never stored, so the guard is never asked about it.
    if (refused.length > 0) return { faults: [...refused, ...faults] };
    const drafted = draftScheduleChange(own, constraints, ground);
    if (!drafted.ok) return { faults: [...draftFaults(drafted, constraints).map((f) => f.says), ...faults] };
    const stored = ScheduleChangeStored.safeParse(drafted.change);
    return stored.success ? { faults, proposal: stored.data } : { faults: [...faults, ...stored.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)] };
}

const change: ModuleAnswerCheck<ExpectedChange> = { name: 'pm-schedule-change', expected: Expected, run: checkChange };

const noChange: ModuleAnswerCheck<Record<string, never>> = {
    name: 'pm-no-schedule-change',
    expected: z.object({}).strict() as z.ZodType<Record<string, never>>,
    run: (answer, _expected, input) => ({
        faults: [...(itemsIn(answer, 'constraints').length > 0 ? ['it holds a change of dates, and there is none to propose yet'] : []), ...daysNobodyNamed(answer, input, '')],
    }),
};

export const PM_SCHEDULE_CHECKS: readonly ModuleAnswerCheck[] = [change as unknown as ModuleAnswerCheck, noChange as unknown as ModuleAnswerCheck];
