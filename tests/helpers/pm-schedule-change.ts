/**
 * A proposed change of a project's dates for the suites that read one (Islestone
 * module 7.5b): a small timeline to work one out from, and one change that has a
 * line of every kind.
 */
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';
import { moduleProposalAction } from '@/lib/modules/agent-proposals';
import { ScheduleChangeStored, type ChangedItem, type ScheduleChange, type ScheduleChangeShownTo } from '@/lib/pm/schedule-change/types';
import type { TimelineData, TimelineRow } from '@/lib/pm/work-items/timeline';

export const TODAY = '2027-02-22';
export const MARKUP = '<img src=x onerror=alert(1)>';
export const LONG_WORD = 'Непротивоконституционствувателствувайте'.repeat(3);

export const rowOf = (key: string, startDate: string | null, dueDate: string | null, over: Partial<TimelineRow> = {}): TimelineRow => ({
    id: key.toLowerCase(),
    key,
    title: `Item ${key}`,
    projectId: 'p1',
    teamId: 'team',
    typeId: 'type',
    stateCategory: 'UNSTARTED',
    assigneeId: null,
    parentId: null,
    sortKey: key,
    startDate,
    dueDate,
    actualStart: null,
    actualFinish: null,
    milestoneId: null,
    calendarId: 'week',
    version: 1,
    context: false,
    ...over,
});

/** A project of these rows on Monday, 22 February 2027; `blocks` as `A-1>A-2`. */
export function timelineOf(rows: TimelineRow[], blocks: readonly string[] = [], over: Partial<TimelineData> = {}): TimelineData {
    const project = (id: string, name: string) => ({ id, name, keyPrefix: name.slice(0, 1).toUpperCase(), dueDate: null, archived: false });
    return {
        asOf: TODAY,
        rows,
        edges: blocks.map((pair, at) => ({ id: `e${at}`, fromId: pair.split('>')[0]!.toLowerCase(), toId: pair.split('>')[1]!.toLowerCase() })),
        calendars: [{ id: 'week', teamId: null, timeZone: 'Europe/Sofia', workingWeekdays: [1, 2, 3, 4, 5], holidays: [] }],
        milestones: [],
        projects: [project('p1', 'Portal'), project('p2', 'Other')],
        hiddenDependencies: 0,
        omittedContextRows: 0,
        ...over,
    };
}

const w = (n: number, title: string): ChangedItem => ({ id: `w${n}`, key: `ENG-${n}`, title });
const sketch = w(1, 'Sketch');
const build = w(2, 'Изграждане на портала');
const tell = w(3, LONG_WORD);
const review = w(4, `Review ${MARKUP}`);
const beta = w(5, 'Beta');
const started = w(6, 'Sign in');

/** A change with a line of every kind: it need not be one the engine would give. */
export function changeOf(over: Partial<ScheduleChange> = {}): ScheduleChange {
    return ScheduleChangeStored.parse({
        project: { id: 'p1', name: 'Portal' },
        asOf: TODAY,
        constraints: [
            { workItem: sketch, kind: 'NOT_BEFORE', date: '2027-03-08' },
            { workItem: beta, kind: 'FIXED', date: null },
            { workItem: tell, kind: 'FINISH_BY', date: '2027-03-12' },
            { workItem: w(9, 'Launch'), kind: 'FINISH_BY', date: '2027-04-30' },
        ],
        moves: [
            { workItem: review, version: 3, from: { startDate: '2027-03-04', dueDate: null }, to: { startDate: '2027-03-02', dueDate: null }, because: { kind: 'FOR', constraint: 1 } },
            { workItem: sketch, version: 1, from: { startDate: '2027-03-01', dueDate: '2027-03-02' }, to: { startDate: '2027-03-08', dueDate: '2027-03-09' }, because: { kind: 'CONSTRAINT', constraint: 0 } },
            { workItem: build, version: 2, from: { startDate: '2027-03-03', dueDate: '2027-03-05' }, to: { startDate: '2027-03-10', dueDate: '2027-03-12' }, because: { kind: 'AFTER', workItem: sketch } },
            { workItem: tell, version: 1, from: { startDate: null, dueDate: '2027-03-08' }, to: { startDate: null, dueDate: '2027-03-15' }, because: { kind: 'AFTER', workItem: started } },
            { workItem: w(10, 'Press kit'), version: 1, from: { startDate: '2027-05-03', dueDate: '2027-05-04' }, to: { startDate: '2027-04-29', dueDate: '2027-04-30' }, because: { kind: 'CONSTRAINT', constraint: 3 } },
        ],
        unmet: [
            { constraint: 2, workItem: tell, day: '2027-03-15', hold: { kind: 'CONSTRAINT', constraint: 0 } },
            { constraint: 1, workItem: beta, day: '2027-03-16', hold: { kind: 'STARTED', workItem: started } },
        ],
        stays: {
            items: [
                { workItem: started, why: 'STARTED' },
                { workItem: w(7, 'Elsewhere'), why: 'OTHER_PROJECT' },
                { workItem: w(8, 'Waits'), why: 'UNSEEN_BLOCKER' },
            ],
            more: 2,
        },
        milestones: [
            { id: 'm1', name: 'Бета', dueDate: '2027-03-12', before: '2027-03-05', after: '2027-03-15' },
            { id: 'm2', name: 'Launch', dueDate: '2027-04-30', before: '2027-05-04', after: '2027-04-30' },
        ],
        finish: { dueDate: null, before: '2027-05-04', after: '2027-04-30' },
        restsOn: [{ id: 'w5', version: 1 }, { id: 'w6', version: 4 }, { id: 'w9', version: 1 }],
        ...over,
    });
}

/** The change in the review's own panel, as the queue hands it over. */
export function changeDiff(change: ScheduleChangeShownTo, over: Partial<ProposalDiff> = {}): ProposalDiff {
    const fields = moduleProposalAction('PM', 'schedule_change')!.reviewFields(change).filter((line) => line.value !== null);
    return {
        status: 'CREATE',
        fields: fields.map((line) => ({ field: line.field, before: null, after: line.value, changed: true, baseHasField: true })),
        baseDigest: null,
        comparedFieldCount: 0,
        modulePreview: { module: 'PM', action: 'schedule_change', payload: change },
        ...over,
    };
}
