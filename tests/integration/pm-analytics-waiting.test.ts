/**
 * Time waiting through its usecase and its route, on a real database
 * (Islestone module A22b; Islestone's `tests/integration/analytics-waiting.test.ts`,
 * same licensor; its owner decisions 76, 313, 317, 329, 330, 332, 335 and 336):
 *
 *   - field waits from the record (a run naming one person, ended by
 *     another person, no one or a close; running at the moment of reading)
 *     and review waits from the review rows, made through the review
 *     usecases (a reviewer who signed off, one still asked), by hand, in
 *     working days on a Monday-to-Friday calendar;
 *   - the totals: time waited, of it as a reviewer, open item time
 *     (Unstarted and Started, never Backlog) and the share spent waiting (two
 *     reviewers at once count the item once), the items, the ended waits'
 *     median and 85th percentile, what waits now;
 *   - a deactivated member by name, every removed member as one anonymous
 *     row;
 *   - who sees what: the module's Owners and Admins every party and the
 *     totals, every other role its own row only (`people` and `totals`
 *     absent, never empty), a guest refused; a caller that is not a person
 *     reads no row and no totals;
 *   - the SQL read equals the pure rule (`segmentsOf`, `relevantSegments`)
 *     on random planted histories in several scopes;
 *   - nothing is audited.
 *
 * Review rows are written through the review usecases with the clock (Date
 * only) set to the planted timeline; the record's rows are then replaced by
 * planted, back-dated ones (the test client, the login role).
 */
import fc from 'fast-check';
import type { PrismaClient, WorkflowStateCategory } from '@prisma/client';

import { byItem, pictureAt } from '@/app-layer/domain/pm/analytics/record';
import { relevantSegments, segmentsOf, type WaitFact } from '@/app-layer/domain/pm/analytics/waiting';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { WorkItemTransitionRepository, type RecordScope } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import type { RequestContext } from '@/app-layer/types';
import { getTimeWaiting } from '@/app-layer/usecases/pm/analytics-waiting';
import { createFirm, putPersonInFirm, updateFirm } from '@/app-layer/usecases/pm/firms';
import { createProject } from '@/app-layer/usecases/pm/project';
import { getWorkItemReview, respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { firmKey, waitingOnColumns } from '@/lib/pm/firms/firm';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

/** The moment of reading: Friday 21 March 2031, noon UTC. Mondays: 3, 10, 17 March. */
const NOW = new Date('2031-03-21T12:00:00.000Z');
const at = (s: string) => new Date(`2031-${s}:00.000Z`);
const WINDOW = { from: '2031-03-03', to: '2031-03-21' };

describeFn('PM time waiting', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-anw');
    let owner: RequestContext;
    let backlogProjectId = '';
    let emptyProjectId = '';

    /** Run `fn` with the clock (Date alone) at `when`. */
    async function atTime<T>(when: Date, fn: () => Promise<T>): Promise<T> {
        jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
        jest.setSystemTime(when);
        try {
            return await fn();
        } finally {
            jest.useRealTimers();
        }
    }

    beforeAll(async () => {
        await w.open();
        owner = w.as('owner');
        for (const [key, name] of [['ana', 'Ana'], ['ben', 'Ben'], ['deb', 'Deb'], ['former', 'Former']] as const) await w.addMember(key, 'EDITOR', name);
        backlogProjectId = (await createProject(owner, { teamId: w.teamId, name: 'Backlog', keyPrefix: 'BKL' })).id;
        emptyProjectId = (await createProject(owner, { teamId: w.teamId, name: 'Quiet', keyPrefix: 'QUI' })).id;
        const r1 = await w.item('r1', 'UNSTARTED');
        for (const title of ['w1', 'w2', 'w3']) await w.item(title, 'UNSTARTED');
        await w.item('b1', 'UNSTARTED', backlogProjectId);

        // r1: sent for review Wednesday 5 09:00 to Ana and Ben; Ana signs off Thursday 6 09:00; Ben is still asked.
        await setWorkItemReviewSteps(owner, r1, { steps: [{ name: 'Review', mode: 'ALL', dueInWorkingDays: 3, memberIds: [w.users.ana!, w.users.ben!], recipientListIds: [] }] });
        await atTime(at('03-05T09:00'), () => sendWorkItemReview(owner, r1));
        const stepId = (await getWorkItemReview(owner, r1)).rounds.find((r) => r.status === 'OPEN')!.steps[0]!.id;
        await atTime(at('03-06T09:00'), () => respondToReviewStep(w.as('ana', 'MEMBER'), r1, stepId, { outcome: 'SIGNED_OFF' }));

        await w.history('r1', [
            { at: at('03-03T09:00'), category: 'UNSTARTED' },
            { at: at('03-04T09:00'), category: 'STARTED' },
        ]);
        // w1: waits on Ana Monday 10 to Wednesday 12 (2 days), then on Ben to now.
        await w.history('w1', [
            { at: at('03-03T09:00'), category: 'UNSTARTED' },
            { at: at('03-10T09:00'), category: 'UNSTARTED', waitingOn: w.users.ana },
            { at: at('03-12T09:00'), category: 'STARTED', waitingOn: w.users.ben },
        ]);
        // w2: waits on Deb (deactivated) Tuesday 11 to Thursday 13, closed then.
        await w.history('w2', [
            { at: at('03-03T09:00'), category: 'UNSTARTED' },
            { at: at('03-11T09:00'), category: 'STARTED', waitingOn: w.users.deb },
            { at: at('03-13T09:00'), category: 'DONE' },
        ]);
        // w3: waits on a removed member one day, later on the Owner one day.
        await w.history('w3', [
            { at: at('03-03T09:00'), category: 'UNSTARTED' },
            { at: at('03-04T09:00'), category: 'UNSTARTED', waitingOn: w.users.former },
            { at: at('03-05T09:00'), category: 'UNSTARTED' },
            { at: at('03-17T09:00'), category: 'UNSTARTED', waitingOn: w.users.owner },
            { at: at('03-18T09:00'), category: 'UNSTARTED' },
        ]);
        // b1 (its own project): waits on Ana Monday 10 to Wednesday 12 while in the backlog, then is Unstarted to now.
        await w.history('b1', [
            { at: at('03-03T09:00'), category: 'BACKLOG', projectId: backlogProjectId },
            { at: at('03-10T09:00'), category: 'BACKLOG', projectId: backlogProjectId, waitingOn: w.users.ana },
            { at: at('03-12T09:00'), category: 'UNSTARTED', projectId: backlogProjectId },
        ]);
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users.deb }, data: { status: 'DEACTIVATED' } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: w.tenantId, userId: w.users.former } });
    });
    afterAll(() => w.close());

    const here = () => ({ ...WINDOW, projectId: w.projectId });
    const row = (r: { party: { kind: string; name?: string | null } }) => (r.party.kind === 'former' ? 'former' : r.party.name);

    it('measures field and review waits in working days, with the totals and what waits now', async () => {
        const out = await getTimeWaiting(owner, here(), NOW);
        expect(out.items).toBe(4);
        expect(out.totals).toEqual({
            // 3 (Ana) + 19.25 (Ben) + 2 (Deb) + 1 (removed) + 1 (Owner).
            waited: 26.3,
            asReviewer: 13.1,
            // r1 12.125 (two reviewers at once, the item once) + w1 9.125 + w2 2 + w3 2.
            itemTimeWaiting: 25.3,
            openItemTime: 50.4,
            share: 0.501,
            items: 4,
            ended: { count: 5, p50: 1, p85: 2 },
            waitingNow: 2,
        });
        expect(out.people!.map(row)).toEqual(['Ben', 'Ana', 'Deb', 'owner', 'former']);
        const [ben, anaRow, deb, own, former] = out.people!;
        expect(ben).toMatchObject({ waited: 19.3, asReviewer: 12.1, items: 2, ended: { count: 0, p50: null, p85: null }, waitingNow: 2 });
        expect(ben!.waitingNowItems.map((w) => [w.key, w.asReviewer, w.age])).toEqual([
            ['PLT-1', true, 12.1],
            ['PLT-2', false, 7.1],
        ]);
        expect(anaRow).toMatchObject({ party: { kind: 'member', userId: w.users.ana, name: 'Ana', active: true }, waited: 3, asReviewer: 1, items: 2, ended: { count: 2, p50: 1, p85: 2 }, waitingNow: 0, waitingNowItems: [] });
        expect(deb).toMatchObject({ party: { kind: 'member', name: 'Deb', active: false }, waited: 2, ended: { count: 1, p50: 2, p85: 2 } });
        expect(own).toMatchObject({ party: { kind: 'member', userId: w.users.owner }, waited: 1 });
        expect(former).toEqual(expect.objectContaining({ party: { kind: 'former' }, waited: 1, items: 1 }));
        // The removed member is never named, by id or otherwise.
        expect(JSON.stringify(out).includes(w.users.former!)).toBe(false);
        expect(out.self).toEqual(own);
        expect(out.waitingNowCut).toBe(false);
    });

    it('cuts the window: a wait counts only its overlap, and an ended wait its whole length', async () => {
        const out = await getTimeWaiting(owner, { from: '2031-03-12', to: '2031-03-21', projectId: w.projectId }, NOW);
        const anaRow = out.people!.find((r) => row(r) === 'Ana');
        // Neither of Ana's waits reaches Wednesday 12 00:00 … w1's ends at 09:00 that day: 0.4 days in the window.
        expect(anaRow).toMatchObject({ waited: 0.4, items: 1, ended: { count: 1, p50: 2, p85: 2 } });
        expect(out.people!.some((r) => r.party.kind === 'former')).toBe(false);
    });

    it('shows an Admin every party, the caller among them with zeros (decision 329)', async () => {
        const admin = await getTimeWaiting(w.as('admin'), here(), NOW);
        expect(admin.people!.map(row)).toEqual(['Ben', 'Ana', 'Deb', 'owner', 'former', 'admin']);
        expect(admin.self).toMatchObject({ party: { name: 'admin' }, waited: 0, items: 0, waitingNow: 0 });
        expect(admin.totals!.waited).toBe(26.3);
    });

    it.each(['member', 'viewer'] as const)('shows a %s their own row alone: no other row, no totals, nobody else\'s id (decision 335)', async (key) => {
        const out = await getTimeWaiting(w.as(key), here(), NOW);
        expect(Object.keys(out).filter((k) => k === 'people' || k === 'totals')).toEqual([]);
        expect(out.self).toMatchObject({ party: { kind: 'member', name: key }, waited: 0 });
        const text = JSON.stringify(out);
        expect(['ana', 'ben', 'deb', 'former', 'owner'].filter((other) => text.includes(w.users[other]!))).toEqual([]);
    });

    it("shows a Member the time others' work waited on them, and refuses a guest", async () => {
        const mine = await getTimeWaiting(w.as('ana', 'MEMBER'), here(), NOW);
        expect(Object.keys(mine).filter((k) => k === 'people' || k === 'totals')).toEqual([]);
        expect(mine.self).toMatchObject({ party: { userId: w.users.ana, name: 'Ana' }, waited: 3, asReviewer: 1 });
        await expect(getTimeWaiting(w.as('guest'), here(), NOW)).rejects.toMatchObject({ status: 403 });
    });

    it.each([
        ['an API key', { apiKeyId: 'key_1' }],
        ['an agent', { agentId: 'agent_1' }],
        ['a job', { actorType: 'JOB' as const }],
    ])("gives %s no row and no totals, its owner's role notwithstanding (decisions 332 and 335)", async (_who, over) => {
        const out = await getTimeWaiting({ ...owner, ...over }, here(), NOW);
        expect(Object.keys(out).filter((k) => ['people', 'self', 'totals', 'items'].includes(k))).toEqual([]);
        expect(out.from).toBe(WINDOW.from);
    });

    it('leaves Backlog time out of open time and the share, and counts the wait itself (decision 336)', async () => {
        const out = await getTimeWaiting(owner, { ...WINDOW, projectId: backlogProjectId }, NOW);
        // Unstarted from Wednesday 12 09:00 to Friday 21 12:00, the weekend removed: 7.125 days; the wait was in the backlog.
        expect(out.totals).toMatchObject({ waited: 2, openItemTime: 7.1, itemTimeWaiting: 0, share: 0, items: 1 });
        expect(out.people!.find((r) => row(r) === 'Ana')).toMatchObject({ waited: 2, ended: { count: 1, p50: 2, p85: 2 } });
    });

    it("judges the scope as recorded: another project's waits are not this one's", async () => {
        const out = await getTimeWaiting(owner, { ...WINDOW, projectId: emptyProjectId }, NOW);
        expect(out.totals).toMatchObject({ waited: 0, items: 0, openItemTime: 0, share: null });
        expect(out.people!.map(row)).toEqual(['owner']);
    });

    it('counts a wait on a firm for the firm, retired or not, and tells it to nobody without the people key (8.4h)', async () => {
        const projectId = (await createProject(owner, { teamId: w.teamId, name: 'Partners', keyPrefix: 'PAR' })).id;
        const { firmId } = await createFirm(owner, { name: 'Acme Sofia' });
        await putPersonInFirm(owner, firmId, w.users.ana!);
        await w.item('f1', 'UNSTARTED', projectId);
        // On the firm from Monday 10 to Wednesday 12, on Ana to Thursday 13, and on the firm again to now.
        await w.history('f1', [
            { at: at('03-10T09:00'), projectId, category: 'STARTED', waitingOnFirm: firmId },
            { at: at('03-12T09:00'), projectId, category: 'STARTED', waitingOn: w.users.ana },
            { at: at('03-13T09:00'), projectId, category: 'STARTED', waitingOnFirm: firmId },
        ]);
        await updateFirm(owner, firmId, { retired: true });
        const out = await getTimeWaiting(owner, { ...WINDOW, projectId }, NOW);
        expect(out.people!.map((r) => [r.party, r.waited, r.ended.count, r.waitingNowItems.map((n) => n.key)])).toEqual([
            [{ kind: 'firm', firmId, name: 'Acme Sofia' }, 8.1, 1, ['PAR-1']],
            [{ kind: 'member', userId: w.users.ana, name: 'Ana', active: true, firm: 'Acme Sofia' }, 1, 1, []],
            [{ kind: 'member', userId: w.users.owner, name: 'owner', active: true }, 0, 0, []],
        ]);
        expect(out.totals).toMatchObject({ waited: 9.1, share: 1, waitingNow: 1 });
        const theirs = JSON.stringify(await getTimeWaiting(w.as('ana', 'MEMBER'), { ...WINDOW, projectId }, NOW));
        expect([theirs.includes(firmId), theirs.includes('Acme')]).toEqual([false, false]);
    });

    it('writes nothing to the audit trail', async () => {
        const before = await prisma.auditLog.count({ where: { tenantId: w.tenantId } });
        await getTimeWaiting(owner, here(), NOW);
        expect(await prisma.auditLog.count({ where: { tenantId: w.tenantId } })).toBe(before);
    });

    describe('the SQL read equals the pure rule on random histories', () => {
        // Two of them are firms (8.4h).
        const PARTIES = ['u1', 'u2', firmKey('f1'), firmKey('u1')] as const;
        const ROW = fc.record({
            item: fc.integer({ min: 0, max: 7 }),
            hour: fc.integer({ min: 0, max: 30 * 24 }),
            ms: fc.integer({ min: 0, max: 2 }),
            category: fc.constantFrom<WorkflowStateCategory>('BACKLOG', 'UNSTARTED', 'STARTED', 'STARTED', 'DONE', 'CANCELLED'),
            waiting: fc.constantFrom<string | null>(null, null, ...PARTIES),
            project: fc.constantFrom<'p' | 'q'>('p', 'p', 'q'),
            deleted: fc.integer({ min: 0, max: 6 }).map((n) => n === 0),
        });
        /** A change of an item's dates alone (7.0): in the database, never among the facts. */
        const DATE_ROW = fc.record({ item: fc.integer({ min: 0, max: 8 }), hour: fc.integer({ min: 0, max: 30 * 24 }) });
        const BASE = Date.UTC(2031, 5, 2);
        let round = 0;

        it('segments, positions and the read bound, in several zones and scopes', async () => {
            await fc.assert(
                fc.asyncProperty(fc.array(ROW, { minLength: 1, maxLength: 40 }), fc.array(DATE_ROW, { maxLength: 12 }), fc.integer({ min: 0, max: 30 * 24 }), fc.integer({ min: 1, max: 30 * 24 }), async (raw, dateRows, startH, lenH) => {
                    round += 1;
                    const prefix = `${w.suite}-w${round}-`;
                    await prisma.workItemTransition.deleteMany({ where: { tenantId: w.tenantId, workItemId: { startsWith: `${w.suite}-w` } } });
                    await prisma.workItemTransition.createMany({
                        data: raw.map((r) => ({
                            tenantId: w.tenantId,
                            workItemId: `${prefix}${r.item}`,
                            projectId: r.project === 'p' ? w.projectId : w.otherProjectId,
                            teamId: w.teamId,
                            stateId: w.states[r.category],
                            stateCategory: r.category,
                            ...waitingOnColumns(r.waiting),
                            deleted: r.deleted,
                            at: new Date(BASE + r.hour * 3_600_000 + r.ms * 1_800_000),
                        })),
                    });
                    const rows = await prisma.workItemTransition.findMany({ where: { tenantId: w.tenantId, workItemId: { startsWith: prefix } } });
                    const facts: WaitFact[] = rows.map((r) => ({
                        workItemId: r.workItemId,
                        projectId: r.projectId,
                        teamId: r.teamId,
                        stateCategory: r.stateCategory,
                        cycleId: r.cycleId,
                        deleted: r.deleted,
                        at: r.at,
                        seq: Number(r.id),
                        waitingOnUserId: r.waitingOnUserId,
                        waitingOnFirmId: r.waitingOnFirmId,
                    }));
                    const pictures = byItem(rows.map((r) => ({ ...r, seq: Number(r.id) })));
                    await prisma.workItemTransition.createMany({
                        data: dateRows.map((d) => {
                            const at = new Date(BASE + d.hour * 3_600_000);
                            const own = pictures.get(`${prefix}${d.item}`) ?? [];
                            const p = pictureAt(own, at.getTime()) ?? own[0];
                            const category = p?.stateCategory ?? 'STARTED';
                            return {
                                tenantId: w.tenantId,
                                workItemId: `${prefix}${d.item}`,
                                projectId: p?.projectId ?? w.projectId,
                                teamId: w.teamId,
                                stateId: w.states[category],
                                stateCategory: category,
                                fromStateCategory: category,
                                waitingOnUserId: p?.waitingOnUserId ?? null,
                                deleted: p?.deleted ?? false,
                                datesRecorded: true,
                                datesOnly: true,
                                at,
                            };
                        }),
                    });
                    const start = new Date(BASE + startH * 3_600_000);
                    const asOf = new Date(start.getTime() + lenH * 3_600_000);
                    const R = asOf.getTime();
                    for (const sc of [
                        { visibility: { kind: 'ALL' } as ProjectVisibility, projectIds: null as string[] | null },
                        { visibility: { kind: 'ALL' } as ProjectVisibility, projectIds: [w.projectId] },
                        { visibility: { kind: 'GRANTED', projectIds: [w.otherProjectId] } as ProjectVisibility, projectIds: null },
                    ]) {
                        // The planted items only (the cases above are in the same workspace).
                        const itemIds = [...new Set([...raw, ...dateRows].map((r) => `${prefix}${r.item}`))];
                        const scope: RecordScope = { visibility: sc.visibility, projectIds: sc.projectIds, teamIds: null, cycle: null, milestone: null, itemIds };
                        const inScope = (r: WaitFact) => (sc.visibility.kind === 'ALL' || sc.visibility.projectIds.includes(r.projectId)) && (!sc.projectIds || sc.projectIds.includes(r.projectId));
                        const items = [...byItem(facts).values()].filter((list) => list.some((r) => r.at.getTime() <= R && inScope(r)));
                        // Some items have a review span: every live, in-scope segment of theirs is read.
                        const reviewItemIds = itemIds.filter((_, i) => i % 3 === 0);
                        const expected = relevantSegments(
                            items.flatMap((list) => segmentsOf(list, inScope, R)),
                            start.getTime(),
                            new Set(reviewItemIds),
                        );
                        const got = await runInPmReadContext(owner, (db) => WorkItemTransitionRepository.waitSpans(db, owner, scope, { start, asOf, itemLimit: 1000, reviewItemIds, openReviewItemIds: reviewItemIds }));
                        const key = (s: { workItemId: string; ord: number }) => `${s.workItemId}#${String(s.ord).padStart(3, '0')}`;
                        const sort = <T extends { workItemId: string; ord: number }>(xs: T[]) => [...xs].sort((a, b) => (key(a) < key(b) ? -1 : 1));
                        expect({ sc, items: got.items, segments: sort(got.segments) }).toEqual({ sc, items: items.length, segments: sort(expected) });
                    }
                }),
                { numRuns: 40 },
            );
        }, 300_000);
    });
});
