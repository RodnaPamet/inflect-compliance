/**
 * The PM module's change-notice collector (Islestone; module map, F2;
 * Islestone's owner decisions 427, 428 and 437): recording into the
 * transaction's collector, row resolution before the commit through each
 * repository's resolver, coalescing and the resync threshold, the
 * workspace's rate, that only a committed transaction publishes, and the
 * strict schema. Adapted from Islestone's `tests/unit/live/collector.test.ts`
 * and `notice-schema-and-filter.test.ts`, same licensor.
 */
const mockPublish = jest.fn(async (..._args: unknown[]) => true);
jest.mock('@/lib/pm/live/publish', () => {
    const actual = jest.requireActual('@/lib/pm/live/publish');
    return { ...actual, publishChangeNotices: (...args: unknown[]) => mockPublish(...args) };
});
jest.mock('@/lib/observability/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import {
    NOTICE_INTENT_MAX,
    RESYNC_THRESHOLD,
    accessNotices,
    coalesceNotices,
    collectorOf,
    deferAfterCommit,
    notificationNotices,
    openNoticeCollector,
    publishCollectedNotices,
    recordNotice,
    refuseNotices,
    resolveCollectedNotices,
    rowNotices,
    runAfterCommit,
    type RowResolver,
} from '@/lib/pm/live/collector';
import { NOTICE_RATE_BURST, NOTICE_RATE_PER_SECOND, _resetNoticeRateForTesting, admitNotices } from '@/lib/pm/live/notice-rate';
import { CHANGE_NOTICE_KINDS, ChangeNoticeSchema, NOTICE_MAX_LENGTH, parseChangeNotice, type ChangeNotice } from '@/lib/pm/live/notice-schema';
import { pmNoticeChannel, tenantOfPmChannel } from '@/lib/pm/live/publish';

beforeEach(() => {
    mockPublish.mockClear();
    _resetNoticeRateForTesting();
});

/** A fake transaction client: its `$queryRaw` is what a resolver reads through. */
function fakeTx() {
    return { $queryRaw: jest.fn(async () => [] as unknown[]) };
}

const item = (id: string, version: number, projectId = 'p1'): ChangeNotice => ({ kind: 'workItem', op: 'upsert', id, projectId, version });

describe('recording', () => {
    it('records into the collector bound to the transaction, and nowhere else', () => {
        const tx = fakeTx();
        const other = fakeTx();
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', item('a', 1));
        recordNotice(other, 't1', item('b', 1));
        expect(collector.intents).toEqual([item('a', 1)]);
        expect(collectorOf(other)).toBeUndefined();
    });

    it('a read context refuses to record: a read that writes is a programming error', () => {
        const tx = fakeTx();
        refuseNotices(tx, 't1');
        expect(() => recordNotice(tx, 't1', item('a', 1))).toThrow(/read context/);
    });

    it('a notice for another workspace than the transaction is dropped', () => {
        const tx = fakeTx();
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't2', item('a', 1));
        expect(collector.intents).toEqual([]);
    });

    it('counts and drops what passes the per-transaction bound', () => {
        const tx = fakeTx();
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', ...Array.from({ length: NOTICE_INTENT_MAX + 3 }, (_, i) => item(`i${i}`, 1)));
        expect(collector.intents).toHaveLength(NOTICE_INTENT_MAX);
        expect(collector.overflow).toBe(3);
    });

    it('a write through no module transaction publishes nothing', async () => {
        recordNotice({ $transaction: jest.fn() }, 't1', item('a', 1));
        await new Promise((r) => setImmediate(r));
        expect(mockPublish).not.toHaveBeenCalled();
    });

    it('the helpers carry ids and nothing else', () => {
        expect(notificationNotices(['u1', 'u1', 'u2'])).toEqual([{ kind: 'notification', userId: 'u1' }, { kind: 'notification', userId: 'u2' }]);
        expect(accessNotices(['u1'])).toEqual([{ kind: 'access', userId: 'u1' }]);
        expect(rowNotices(jest.fn(), [])).toEqual([]);
    });
});

describe('resolution before the commit', () => {
    it('expands row intents through their repository resolver, once per resolver with every key', async () => {
        const tx = fakeTx();
        const resolve: jest.MockedFunction<RowResolver> = jest.fn(async (_db, _tenantId, keys) => keys.map((k) => item(k, 2)));
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', ...rowNotices(resolve, ['a', 'b']), { kind: 'notification', userId: 'u1' });
        recordNotice(tx, 't1', ...rowNotices(resolve, ['b', 'c']));
        await resolveCollectedNotices(tx, collector);
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(resolve.mock.calls[0]![1]).toBe('t1');
        expect([...resolve.mock.calls[0]![2]].sort()).toEqual(['a', 'b', 'c']);
        expect(collector.resolved).toEqual([{ kind: 'notification', userId: 'u1' }, item('a', 2), item('b', 2), item('c', 2)]);
    });

    it('a resolver reads through the transaction it was recorded in', async () => {
        const tx = fakeTx();
        const resolve: RowResolver = async (db) => {
            await (db.$queryRaw as unknown as () => Promise<unknown>)();
            return [];
        };
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', ...rowNotices(resolve, ['a']));
        await resolveCollectedNotices(tx, collector);
        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('a failed resolver drops its notices and keeps the rest', async () => {
        const tx = fakeTx();
        const broken: RowResolver = async () => {
            throw new Error('gone');
        };
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', ...rowNotices(broken, ['a']), { kind: 'notification', userId: 'u1' });
        await resolveCollectedNotices(tx, collector);
        expect(collector.resolved).toEqual([{ kind: 'notification', userId: 'u1' }]);
    });

    it('drops a resolved notice that is not one (a resolver may not add content)', async () => {
        const tx = fakeTx();
        const leaky = (async () => [{ ...item('a', 1), title: 'Quarterly salaries' }]) as unknown as RowResolver;
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', ...rowNotices(leaky, ['a']));
        await resolveCollectedNotices(tx, collector);
        expect(collector.resolved).toEqual([]);
    });
});

describe('after the commit', () => {
    it('publishes what was resolved, coalesced, through the one publish function, then runs the deferred work', async () => {
        const tx = fakeTx();
        const order: string[] = [];
        mockPublish.mockImplementationOnce(async () => {
            order.push('publish');
            return true;
        });
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', item('a', 1), item('a', 3), item('b', 1));
        expect(deferAfterCommit(tx, 't1', () => void order.push('deferred'))).toBe(true);
        await resolveCollectedNotices(tx, collector);
        await publishCollectedNotices(collector);
        await runAfterCommit(collector);
        expect(mockPublish).toHaveBeenCalledWith('t1', [item('a', 3), item('b', 1)]);
        expect(order).toEqual(['publish', 'deferred']);
    });

    it('a collector never resolved (the transaction threw before its commit) publishes nothing', async () => {
        const tx = fakeTx();
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', item('a', 1));
        await publishCollectedNotices(collector);
        expect(mockPublish).not.toHaveBeenCalled();
    });

    it('a failed publish and failed deferred work never throw into the write they follow', async () => {
        const tx = fakeTx();
        mockPublish.mockRejectedValueOnce(new Error('redis down'));
        const collector = openNoticeCollector(tx, 't1');
        recordNotice(tx, 't1', item('a', 1));
        deferAfterCommit(tx, 't1', () => {
            throw new Error('boom');
        });
        await resolveCollectedNotices(tx, collector);
        await expect(publishCollectedNotices(collector)).resolves.toBeUndefined();
        await expect(runAfterCommit(collector)).resolves.toBeUndefined();
    });

    it('a read context defers nothing: the caller does the work at once', () => {
        const tx = fakeTx();
        refuseNotices(tx, 't1');
        expect(deferAfterCommit(tx, 't1', jest.fn())).toBe(false);
        expect(deferAfterCommit(fakeTx(), 't1', jest.fn())).toBe(false);
    });
});

describe('coalescing (decision 437)', () => {
    const item = (id: string, version: number, projectId = 'p1', extra: Partial<ChangeNotice> = {}): ChangeNotice =>
        ({ kind: 'workItem', op: 'upsert', id, projectId, version, ...extra }) as ChangeNotice;

    it('one notice per id and kind: the last operation, the highest version, a move\'s first project kept', () => {
        expect(
            coalesceNotices([
                item('a', 2, 'p1'),
                item('a', 3, 'p2', { fromProjectId: 'p1' } as Partial<ChangeNotice>),
                item('a', 4, 'p3', { fromProjectId: 'p2' } as Partial<ChangeNotice>),
                { kind: 'workItemOrder', id: 'a', projectId: 'p3' },
                { kind: 'workItemOrder', id: 'b', projectId: 'p1' },
            ]),
        ).toEqual([
            { kind: 'workItem', op: 'upsert', id: 'a', projectId: 'p3', fromProjectId: 'p1', version: 4 },
            { kind: 'workItemOrder', id: 'b', projectId: 'p1' },
        ]);
    });

    it(`more than ${RESYNC_THRESHOLD} item notices for one project become one resync, and a moved item's old project resyncs too`, () => {
        const many = Array.from({ length: RESYNC_THRESHOLD + 1 }, (_, i) => item(`i${i}`, 1, 'p1'));
        const moved = item('m', 1, 'p1', { fromProjectId: 'p0' } as Partial<ChangeNotice>);
        const out = coalesceNotices([...many, moved, item('other', 1, 'p2'), { kind: 'notification', userId: 'u1' }]);
        expect(out).toEqual([
            item('other', 1, 'p2'),
            { kind: 'notification', userId: 'u1' },
            { kind: 'resync', projectId: 'p1' },
            { kind: 'resync', projectId: 'p0' },
        ]);
    });

    it(`exactly ${RESYNC_THRESHOLD} stay as they are`, () => {
        const fifty = Array.from({ length: RESYNC_THRESHOLD }, (_, i) => item(`i${i}`, 1, 'p1'));
        expect(coalesceNotices(fifty)).toHaveLength(RESYNC_THRESHOLD);
    });
});

describe('the workspace rate (decision 437)', () => {
    const n = (i: number, projectId = 'p1'): ChangeNotice => ({ kind: 'workItem', op: 'upsert', id: `i${i}`, projectId, version: 1 });

    it(`admits a burst of ${NOTICE_RATE_BURST}, then one resync per project for the rest of the second`, () => {
        const burst = Array.from({ length: NOTICE_RATE_BURST }, (_, i) => n(i));
        expect(admitNotices('t1', burst, 1_000).admitted).toHaveLength(NOTICE_RATE_BURST);
        const { admitted, dropped } = admitNotices('t1', [n(1000), n(1001), n(1002, 'p2'), { kind: 'notification', userId: 'u1' }], 1_000);
        expect(admitted).toEqual([{ kind: 'resync', projectId: 'p1' }, { kind: 'resync', projectId: 'p2' }]);
        expect(dropped).toHaveLength(2);
    });

    it(`refills at ${NOTICE_RATE_PER_SECOND} a second, per workspace`, () => {
        admitNotices('t1', Array.from({ length: NOTICE_RATE_BURST }, (_, i) => n(i)), 0);
        expect(admitNotices('t2', [n(1)], 0).admitted).toHaveLength(1);
        expect(admitNotices('t1', Array.from({ length: 100 }, (_, i) => n(i)), 1_000).admitted).toHaveLength(100);
    });

    it('always admits an access notice: it takes access away', () => {
        admitNotices('t1', Array.from({ length: NOTICE_RATE_BURST }, (_, i) => n(i)), 0);
        expect(admitNotices('t1', [{ kind: 'access', userId: 'u1' }], 0).admitted).toEqual([{ kind: 'access', userId: 'u1' }]);
    });
});

/** One valid notice of every kind. */
const ONE_OF_EACH: Record<ChangeNotice['kind'], ChangeNotice> = {
    access: { kind: 'access', userId: 'u1' },
    page: { kind: 'page', op: 'move', pageId: 'pg1' },
    workItem: { kind: 'workItem', op: 'upsert', id: 'w1', projectId: 'p1', version: 3 },
    workItemOrder: { kind: 'workItemOrder', id: 'w1', projectId: 'p1' },
    workItemPart: { kind: 'workItemPart', id: 'w1', projectId: 'p1', part: 'comments' },
    resync: { kind: 'resync', projectId: 'p1' },
    project: { kind: 'project', op: 'upsert', id: 'p1', version: 2 },
    cycle: { kind: 'cycle', op: 'delete', id: 'c1' },
    milestone: { kind: 'milestone', op: 'upsert', id: 'm1', projectId: 'p1' },
    savedView: { kind: 'savedView', op: 'upsert', id: 'v1', userId: 'u1' },
    notification: { kind: 'notification', userId: 'u1' },
    pageTree: { kind: 'pageTree', projectId: 'p1' },
    checklist: { kind: 'checklist', op: 'upsert', id: 'cl1', projectId: 'p1' },
    checklistRecord: { kind: 'checklistRecord', op: 'upsert', id: 'cw1', projectId: 'p1', version: 2 },
    automationRule: { kind: 'automationRule', id: 'ar1', projectId: 'p1' },
};

describe('the change-notice schema and its channel', () => {
    it('names every kind once', () => {
        expect([...CHANGE_NOTICE_KINDS].sort()).toEqual(Object.keys(ONE_OF_EACH).sort());
    });

    it.each(Object.values(ONE_OF_EACH))('accepts %o and refuses it with any content added', (notice) => {
        expect(ChangeNoticeSchema.safeParse(notice).success).toBe(true);
        for (const field of ['title', 'name', 'body', 'value', 'text', 'description']) {
            expect(ChangeNoticeSchema.safeParse({ ...notice, [field]: 'Quarterly salaries' }).success).toBe(false);
        }
    });

    it('refuses an id that is not one, a negative version and an unknown part', () => {
        expect(ChangeNoticeSchema.safeParse({ kind: 'notification', userId: 'a b' }).success).toBe(false);
        expect(ChangeNoticeSchema.safeParse({ kind: 'notification', userId: 'x'.repeat(65) }).success).toBe(false);
        expect(ChangeNoticeSchema.safeParse({ ...ONE_OF_EACH.workItem, version: -1 }).success).toBe(false);
        expect(ChangeNoticeSchema.safeParse({ ...ONE_OF_EACH.workItemPart, part: 'description' }).success).toBe(false);
    });

    it("a page notice's ops are 4.1b's three and `comments` (decision 487), and nothing else", () => {
        for (const op of ['delete', 'move', 'scope', 'comments']) expect(ChangeNoticeSchema.safeParse({ kind: 'page', op, pageId: 'pg1' }).success).toBe(true);
        expect(ChangeNoticeSchema.safeParse({ kind: 'page', op: 'edit', pageId: 'pg1' }).success).toBe(false);
        expect(ChangeNoticeSchema.safeParse({ kind: 'page', op: 'comments', pageId: 'pg1', commentId: 'c1' }).success).toBe(false);
    });

    it('parses at most NOTICE_MAX_LENGTH characters, and nothing malformed', () => {
        expect(parseChangeNotice(JSON.stringify(ONE_OF_EACH.workItem))).toEqual(ONE_OF_EACH.workItem);
        expect(parseChangeNotice(`${JSON.stringify(ONE_OF_EACH.notification)}${' '.repeat(NOTICE_MAX_LENGTH)}`)).toBeNull();
        expect(parseChangeNotice('{')).toBeNull();
        expect(parseChangeNotice(JSON.stringify({ kind: 'nope' }))).toBeNull();
        // The longest real notice fits with room to spare.
        const longest: ChangeNotice = { kind: 'workItem', op: 'upsert', id: 'x'.repeat(64), projectId: 'y'.repeat(64), fromProjectId: 'z'.repeat(64), version: 2_147_483_647 };
        expect(JSON.stringify(longest).length).toBeLessThan(NOTICE_MAX_LENGTH);
    });
});

describe("the module's channel", () => {
    it('is the module\'s own prefix per workspace, and reads back', () => {
        expect(pmNoticeChannel('t1')).toBe('pm:notices:t1');
        expect(tenantOfPmChannel('pm:notices:t1')).toBe('t1');
        expect(tenantOfPmChannel('islestone:notices:t1')).toBeNull();
        expect(tenantOfPmChannel('pm:notices:a b')).toBeNull();
        expect(() => pmNoticeChannel('a b')).toThrow();
    });
});
