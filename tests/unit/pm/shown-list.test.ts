/**
 * What the assistant's list tool answers (roadmap 7.3), with its reads mocked:
 * at its largest and its oddest it fits one result and passes the content
 * guard, which reads the names of the fields too, and the reads are only those
 * a request needs. On real rows: `tests/integration/pm-shown-list.test.ts`.
 */
const reads = { config: jest.fn(), members: jest.fn(), delegates: jest.fn(), rows: jest.fn(), count: jest.fn() };

jest.mock('@/app-layer/policies/pm/work-item', () => ({ assertCanReadWorkItems: jest.fn(async () => undefined) }));
jest.mock('@/app-layer/usecases/pm/work-item-views', () => ({ getPmWorkItemViewConfig: (...a: unknown[]) => reads.config(...a), listPmMembers: (...a: unknown[]) => reads.members(...a) }));
jest.mock('@/app-layer/usecases/pm/delegate-lists', () => ({ listDelegatesInUse: (...a: unknown[]) => reads.delegates(...a) }));
jest.mock('@/app-layer/usecases/pm/work-item', () => ({ listWorkItems: (...a: unknown[]) => reads.rows(...a), countWorkItems: (...a: unknown[]) => reads.count(...a) }));

import { DEFAULT_LOOP_BOUNDS } from '@/app-layer/ai/assistant/tool-loop';
import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { LEFT_OUT_CHARS, LEFT_OUT_MAX, showList, SHOWN_ITEMS } from '@/app-layer/usecases/pm/shown-list';
import { pmShowListTool } from '@/lib/modules/pm/agent-tools';
import { shownList } from '@/lib/modules/pm/assistant-records';
import type { WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { makeRequestContext } from '../../helpers/make-context';
import { field, LIST_CONFIG, LIST_GROUND, WEB_GROUND } from '../../helpers/pm-list-ground';

const ctx = makeRequestContext('EDITOR', { tenantId: 't1', userId: 'u-ivan', heldModules: ['PM'] });
const id = (kind: string, n: number) => `c${kind}${String(n).padStart(24 - kind.length, '0')}`;
const eight = Array.from({ length: 8 }, (_, i) => i);
/** As long as a name gets, in letters of two bytes, with what a text of its own would have. */
const long = (n: number, what = 'име') => `${what} ${n} "\\ {names} <b> \n`.padEnd(200, 'ж');
/** One result as the model reads it. */
const text = (result: unknown): string => JSON.stringify(result, null, 2);

const HUGE = {
    ...LIST_CONFIG,
    teams: [{ id: id('t', 0), name: long(0) }, { id: id('t', 1), name: long(1) }],
    projects: eight.map((n) => ({ id: id('p', n), teamId: id('t', 0), name: long(n), keyPrefix: `PROJECTK${n}`, archived: true })),
    states: eight.map((n) => ({ id: id('s', n), teamId: id('t', 0), name: long(n), category: 'DONE', isDefault: false })),
    types: eight.map((n) => ({ id: id('y', n), name: long(n), icon: null, color: null })),
    labels: eight.map((n) => ({ id: id('l', n), teamId: id('t', 0), name: long(n), color: null })),
    cycles: eight.map((n) => ({ id: id('c', n), teamId: id('t', 0), number: n, name: long(n), startsOn: '2026-12-01', endsOn: '2026-12-14', status: 'active' })),
    milestones: eight.map((n) => ({ id: id('m', n), projectId: id('p', 0), name: long(n), dueDate: null })),
    goals: eight.map((n) => ({ id: id('g', n), title: long(n) })),
    initiatives: eight.map((n) => ({ id: id('i', n), name: long(n) })),
    customFields: eight.map((n) => ({ ...field(id('f', n), long(n), 'SELECT'), options: eight.map((o) => ({ id: id(`o${n}`, o), name: long(o), color: null, archived: false })) })),
} as unknown as WorkItemViewConfig;
const PEOPLE = eight.map((n) => ({ id: id('u', n), name: long(n), email: `${'x'.repeat(200)}${n}@example.test`, image: null }));

/** Every filter with as many names as it takes; `one` project's page has its statuses and its fields as well. */
const everything = (one: boolean) => ({
    project: one ? [id('p', 0)] : eight.map((n) => id('p', n)),
    ...(one ? { status: eight.map((n) => id('s', n)), fields: eight.map((n) => `${long(n).trim()} = ${id(`o${n}`, n)}`) } : {}),
    statusGroup: ['open', 'done', 'cancelled'] as const,
    priority: ['URGENT', 'HIGH', 'MEDIUM', 'LOW', 'NONE'] as const,
    ...Object.fromEntries([['type', 'y'], ['label', 'l'], ['assignee', 'u'], ['waitingOn', 'u'], ['reviewer', 'u'], ['agent', 'a'], ['cycle', 'c'], ['milestone', 'm'], ['goal', 'g'], ['initiative', 'i']].map(([arg, kind]) => [arg!, eight.map((n) => id(kind!, n))])),
    due: 'this_week' as const,
    words: 'ж'.repeat(200),
    sort: 'due',
    groupBy: 'waiting_on',
    leftOut: Array.from({ length: 20 }, (_, n) => `${n} ${'щ'.repeat(490)}`),
});

beforeEach(() => {
    reads.config.mockImplementation(async (_ctx, opts: { projectKeyPrefix?: string }) => (opts.projectKeyPrefix ? WEB_GROUND.config : LIST_CONFIG));
    reads.members.mockImplementation(async () => LIST_GROUND.members);
    reads.delegates.mockImplementation(async () => LIST_GROUND.delegates);
    reads.rows.mockImplementation(async () => ({ items: [{ id: id('w', 1), key: 'WEB-1', title: 'Fix the login' }], pageInfo: { hasNextPage: false } }));
    reads.count.mockImplementation(async () => 4321);
});
afterEach(() => jest.clearAllMocks());

describe('what the tool answers', () => {
    it.each([false, true])('fits one result at its largest, and passes the guard (one project: %s)', async (one) => {
        reads.config.mockImplementation(async () => HUGE);
        reads.members.mockImplementation(async () => PEOPLE);
        reads.delegates.mockImplementation(async () => eight.map((n) => ({ id: id('a', n), name: long(n) })));
        reads.rows.mockImplementation(async () => ({ items: eight.slice(0, SHOWN_ITEMS).map((n) => ({ id: id('w', n), key: `PROJECTK${n}-1000${n}`, title: 'ж'.repeat(500) })), pageInfo: { hasNextPage: true, nextCursor: 'x' } }));
        const request = everything(one);
        const args = pmShowListTool.argsSchema.parse(JSON.parse(JSON.stringify({ ...request, ...(one ? { fields: request.fields!.map((f) => f.slice(0, 200)) } : {}) })));
        // A field and a value of 200 letters each are more than one name may be, so the fields are given by what fits.
        const got = await showList(ctx, { ...args, ...(one ? { fields: request.fields } : {}) });
        expect(got).toMatchObject({ shown: true, count: 4321, notes: [{ code: 'WEEK' }, { code: 'DUE_IS_OPEN' }, { code: 'ARCHIVED' }, { code: 'ORDER_IN_LIST' }] });
        expect(Buffer.byteLength(text(got))).toBeLessThan(DEFAULT_LOOP_BOUNDS.resultBytes - 1_000);
        expect(scanInjection(text(got)).ruleIds).toEqual([]);
        // What the browser gets of it is an address the page reads, however long.
        const { leftOut, path } = shownList(JSON.parse(text(got)))!;
        expect([leftOut.length, Math.max(...leftOut.map((l) => l.length))]).toEqual([LEFT_OUT_MAX, LEFT_OUT_CHARS]);
        expect(path.length).toBeLessThan(6_000);
    });

    it('fits when nothing in it is clear', async () => {
        reads.config.mockImplementation(async () => HUGE);
        reads.members.mockImplementation(async () => PEOPLE.map((p) => ({ ...p, name: long(1) })));
        reads.delegates.mockImplementation(async () => []);
        const names = eight.map((n) => long(1).trim().slice(0, 190) + n);
        const got = await showList(ctx, { type: names, label: names, assignee: eight.map(() => long(1).trim()), cycle: names, milestone: names, leftOut: [] });
        expect(got).toMatchObject({ shown: false, unclear: expect.any(Array), alsoUnclear: 35 });
        expect(Buffer.byteLength(text(got))).toBeLessThan(DEFAULT_LOOP_BOUNDS.resultBytes - 1_000);
        expect(scanInjection(text(got)).ruleIds).toEqual([]);
        // A member's address tells two apart on a page, and is not sent to a model.
        expect(text(got)).not.toContain('@example.test');
    });

    it('passes the guard for every reason and every small answer', async () => {
        const asked = [
            { project: ['nobody'], status: ['In QA'] },
            { status: ['In QA'], fields: ['Severity'], groupBy: 'Severity', sort: 'Owner' },
            { project: ['WEB'], fields: ['Ticket = 4', 'Approved = yes', 'Approved = no', 'Severity = 7'], groupBy: 'Ticket' },
            { assignee: ['bare@example.test'], reviewer: ['me'] },
            { label: ['Urgent fix'], cycle: ['4'] },
            { leftOut: ['created by Maria', 'more than 3 comments'] },
            {},
        ];
        const whys = new Set<string>();
        for (const request of asked) {
            const got = await showList(ctx, { leftOut: [], ...request });
            expect({ request, rules: scanInjection(text(got)).ruleIds }).toEqual({ request, rules: [] });
            expect(text(got)).not.toContain('@example.test');
            for (const u of ('unclear' in got && got.unclear) || []) whys.add(u.why);
        }
        expect(whys.size).toBe(6);
    });
});

describe('what it reads', () => {
    it('is the roster and the agents only where one is named, and a second page only for one project', async () => {
        await showList(ctx, { due: 'overdue', leftOut: [] });
        expect([reads.members, reads.delegates, reads.config].map((m) => m.mock.calls.length)).toEqual([0, 0, 1]);
        await showList(ctx, { project: ['WEB'], fields: ['Owner = me'], leftOut: [] });
        expect([reads.members, reads.delegates, reads.config].map((m) => m.mock.calls.length)).toEqual([1, 0, 3]);
        expect(reads.config).toHaveBeenLastCalledWith(ctx, { projectKeyPrefix: 'WEB' });
    });

    it('is the list’s own rows with the list’s own query, and their number is counted only where there are more', async () => {
        const got = await showList(ctx, { project: ['WEB'], fields: ['Severity = High', 'Ticket = none'], due: 'next_7_days', sort: 'Severity', words: 'login', leftOut: [] });
        expect(reads.rows).toHaveBeenCalledWith(ctx, { projectId: 'p-web', due: 'next7d', q: 'login', includeArchived: false, customFields: { 'f-sev': 'any:f-sev-high', 'f-ref': 'empty' }, limit: SHOWN_ITEMS, order: 'cf:f-sev' });
        expect(got).toMatchObject({ count: 1, understood: 'Due in the next 7 days, Severity: High, Ticket: No value, with the words “login”, sorted by Severity.' });
        expect(reads.count).not.toHaveBeenCalled();
    });
});
