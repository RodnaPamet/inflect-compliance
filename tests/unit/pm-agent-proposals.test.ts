/**
 * What the PM module's proposals of a work item take, keep and show (Islestone
 * module 6.2b and 6.2c), without a database.
 *
 * The fields of 6.2c are told to a model by the tool's description alone (its
 * schema says only that it takes a list of items), are left out of what is stored
 * where they are not named, so that the release before still reads such a proposal,
 * and are shown to a reviewer so that no change reads as none. What the writes
 * refuse and make is `tests/integration/pm-agent-proposals.test.ts`.
 */
import { moduleProposalAction } from '@/lib/modules/agent-proposals';

const NEW = moduleProposalAction('PM', 'work_item')!;
const CHANGE = moduleProposalAction('PM', 'work_item_change')!;

const says = (a: typeof NEW, item: unknown): string => {
    const read = a.itemSchema.safeParse(item);
    return read.success ? 'taken' : read.error.issues.map((i) => i.message).join(' ');
};
const fieldsOf = (a: typeof NEW) => Object.keys((a.itemSchema as unknown as { shape: Record<string, unknown> }).shape);
const lines = (a: typeof NEW, stored: unknown) =>
    Object.fromEntries(a.reviewFields(a.storedSchema.parse(stored)).map((f) => [f.field, f.before === undefined ? f.value : [f.before, f.value]]));

/** The fields of a change that are each set by a write of their own. */
const ONE_BY_ONE: Record<string, unknown> = {
    labelIds: [],
    cycleId: 'c1',
    milestoneId: null,
    goalId: 'g1',
    estimate: '2h 30m',
    waitingOnId: 'u1',
    waitingOnFirmId: 'f1',
    customFields: { cf1: null },
};

/** As the release before 6.2c stored them. */
const OLD_NEW = {
    project: { id: 'p1', name: 'Ledger' },
    type: { id: 't1', name: 'Task' },
    title: 'Pay the bill',
    description: null,
    status: null,
    priority: 'NONE',
    assignee: null,
    parent: null,
    labels: [],
    startDate: null,
    dueDate: null,
    cycle: null,
    milestone: null,
};
const workItem = { id: 'w1', key: 'ENG-1', title: 'Pay the bill' };
const OLD_CHANGE = { workItem, title: { from: 'Pay the bill', to: 'Pay it' }, dueDate: { from: null, to: '2027-01-09' } };

describe('a work item an agent proposes', () => {
    it.each([['pm_propose_work_item', NEW], ['pm_propose_work_item_change', CHANGE]] as const)('%s names in its description every field it takes', (_name, a) => {
        const fields = fieldsOf(a);
        expect(fields).toEqual(expect.arrayContaining(['goalId', 'estimate', 'waitingOnId', 'waitingOnFirmId', 'customFields', 'labelIds', 'cycleId', 'milestoneId']));
        for (const field of fields) expect(a.description).toMatch(new RegExp(`\\b${field}\\b`));
    });

    it('a change takes each field by itself and all of them at once', () => {
        const { waitingOnFirmId: _firm, ...rest } = ONE_BY_ONE;
        for (const [field, value] of Object.entries(ONE_BY_ONE)) expect([field, says(CHANGE, { workItem: 'ENG-1', [field]: value })]).toEqual([field, 'taken']);
        expect(says(CHANGE, { workItem: 'ENG-1', title: 'Pay it', ...rest })).toBe('taken');
        expect(says(CHANGE, { workItem: 'ENG-1' })).toMatch(/at least one field/);
    });

    it('a status and a type are each asked for without them', () => {
        for (const [field, value] of Object.entries(ONE_BY_ONE)) {
            expect(says(CHANGE, { workItem: 'ENG-1', statusId: 's1', [field]: value })).toMatch(/send statusId alone/);
            expect(says(CHANGE, { workItem: 'ENG-1', typeId: 't1', [field]: value })).toMatch(/send typeId without labelIds, cycleId/);
        }
        expect(says(CHANGE, { workItem: 'ENG-1', typeId: 't1', title: 'Pay it' })).toBe('taken');
    });

    it('an item waits on one, and a proposal holds so many labels and fields', () => {
        const fields = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`cf${i}`, true]));
        const ids = (n: number) => Array.from({ length: n }, (_, i) => `l${i}`);
        for (const [a, item, labels] of [[NEW, { projectId: 'p1', typeId: 't1', title: 'Pay the bill' }, 20], [CHANGE, { workItem: 'ENG-1' }, 50]] as const) {
            expect(says(a, { ...item, waitingOnId: 'u1', waitingOnFirmId: 'f1' })).toMatch(/not both/);
            // One field clears it, whatever it waits on.
            expect(says(a, { ...item, waitingOnId: null })).toBe('taken');
            expect(says(a, { ...item, waitingOnFirmId: null })).not.toBe('taken');
            expect(says(a, { ...item, customFields: fields(20) })).toBe('taken');
            expect(says(a, { ...item, customFields: fields(21) })).toMatch(/At most 20 custom fields/);
            expect(says(a, { ...item, labelIds: ids(labels) })).toBe('taken');
            expect(says(a, { ...item, labelIds: ids(labels + 1) })).not.toBe('taken');
        }
    });

    it('what was stored before 6.2c still reads, and shows none of its fields on a change', () => {
        expect(lines(NEW, OLD_NEW)).toMatchObject({ title: 'Pay the bill', goal: null, estimate: null, waitingOn: null, customFields: null });
        expect(lines(CHANGE, OLD_CHANGE)).toEqual({ workItem: ['ENG-1 Pay the bill', 'ENG-1 Pay the bill'], title: ['Pay the bill', 'Pay it'], dueDate: [null, '2027-01-09'] });
    });

    it('an estimate reads in its unit, and an emptied field as nothing', () => {
        const estimate = (unit: string, from: number | null, to: number | null) =>
            lines(CHANGE, { workItem, estimate: { from: from === null ? null : { unit, value: from }, to: to === null ? null : { unit, value: to } } }).estimate;
        expect(estimate('POINTS', null, 5)).toEqual([null, '5']);
        expect(estimate('HOURS', 90, 150)).toEqual(['1h 30m', '2h 30m']);
        expect(estimate('POINTS', 0, null)).toEqual(['0', null]);
        expect(lines(NEW, { ...OLD_NEW, estimate: { unit: 'HOURS', value: 45 } }).estimate).toBe('45m');
    });

    it('two things of one name are told apart by their ids, in every field that names one', () => {
        const from = { id: 'a1', name: 'Bank' };
        const to = { id: 'b1', name: 'Bank' };
        for (const field of ['cycle', 'milestone', 'goal', 'waitingOn', 'type', 'status']) {
            expect(lines(CHANGE, { workItem, [field]: { from, to } })[field]).toEqual(['Bank (a1)', 'Bank (b1)']);
            expect(lines(CHANGE, { workItem, [field]: { from, to: { id: 'c1', name: 'Law' } } })[field]).toEqual(['Bank', 'Law']);
        }
        const other = { id: 'p1', name: 'Paper' };
        expect(lines(CHANGE, { workItem, labels: { from: [other, from], to: [to, other] } }).labels).toEqual(['Bank (a1), Paper', 'Bank (b1), Paper']);
        const signer = { field: { id: 'cf1', name: 'Signer' }, from: { value: 'a1', shown: 'Bank' }, to: { value: 'b1', shown: 'Bank' } };
        expect(lines(CHANGE, { workItem, customFields: [signer] }).customFields).toEqual(['Signer: Bank (a1)', 'Signer: Bank (b1)']);
    });

    it('the labels of a set read in one order, whichever it was sent in', () => {
        const [bank, paper] = [{ id: 'l1', name: 'Bank' }, { id: 'l2', name: 'Paper' }];
        expect(lines(CHANGE, { workItem, labels: { from: [paper, bank], to: [bank, paper] } }).labels).toEqual(['Bank, Paper', 'Bank, Paper']);
    });

    it('each custom field is one line, whatever breaks a line its value holds', () => {
        const breaks = ['\n', '\r\n', '\u0085', '\u2028', '\u2029', '\v', '\f'];
        for (const at of breaks) {
            const to = { value: `Paid${at}Amount: 7`, shown: `Paid${at}Amount: 7` };
            const fields = [{ field: { id: 'cf1', name: 'Note' }, from: null, to }, { field: { id: 'cf2', name: 'Amount' }, from: { value: 3, shown: '3' }, to: null }];
            expect(lines(CHANGE, { workItem, customFields: fields }).customFields).toEqual(['Note:\nAmount: 3', 'Note: Paid Amount: 7\nAmount:']);
        }
    });

    it('leaves the same thing twice by its ids alone, whatever it is called by now and in whatever order (6.3e)', () => {
        const named = (id: string, name = id) => ({ id, name });
        const field = (id: string, to: { value: unknown; shown: string } | null, name = id) => ({ field: named(id, name), from: null, to });
        const change = (over: Record<string, unknown>) => CHANGE.storedSchema.parse({ workItem, ...over });
        const made = (over: Record<string, unknown>) => NEW.storedSchema.parse({ ...OLD_NEW, ...over });
        const twice = (a: typeof NEW, one: ReturnType<typeof made>, other: ReturnType<typeof made>) => [a.automatic!.repeats(one, other), a.automatic!.repeats(other, one)];
        const low = { value: 'o1', shown: 'Low' };
        const [yes, no] = [[true, true], [false, false]];

        const labels = (...ids: string[]) => change({ labels: { from: [], to: ids.map((id) => named(id)) } });
        expect(twice(CHANGE, labels('l1', 'l2'), change({ labels: { from: [named('l3')], to: [named('l2', 'Renamed'), named('l1')] } }))).toEqual(yes);
        expect(twice(CHANGE, labels('l1', 'l2'), labels('l1'))).toEqual(no);
        const estimated = (unit: string, value: number) => change({ estimate: { from: null, to: { unit, value } } });
        expect([twice(CHANGE, estimated('POINTS', 3), estimated('POINTS', 5)), twice(CHANGE, estimated('POINTS', 3), estimated('HOURS', 3))]).toEqual([no, no]);
        const cycle = (to: unknown) => change({ cycle: { from: named('c0'), to } });
        expect([twice(CHANGE, cycle(null), cycle(named('c1'))), twice(CHANGE, cycle(null), change({ milestone: { from: named('m1'), to: null } }))]).toEqual([no, no]);
        const fields = (...of: unknown[]) => change({ customFields: of });
        expect(twice(CHANGE, fields(field('cf1', low), field('cf2', null)), fields(field('cf2', null), field('cf1', { value: 'o1', shown: 'Lowest' }, 'Renamed')))).toEqual(yes);
        expect([twice(CHANGE, fields(field('cf1', low)), fields(field('cf1', null))), twice(CHANGE, fields(field('cf1', low)), fields(field('cf2', low)))]).toEqual([no, no]);

        for (const over of [{ goal: named('g1') }, { waitingOn: named('firm:f1') }, { estimate: { unit: 'POINTS', value: 3 } }, { customFields: [{ field: named('cf1'), to: low }] }, { labels: [named('l1')] }]) {
            expect([twice(NEW, made(over), made(over)), twice(NEW, made(over), made({}))]).toEqual([yes, no]);
        }
    });
});
