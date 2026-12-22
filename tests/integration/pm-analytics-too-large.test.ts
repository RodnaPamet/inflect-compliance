/**
 * The PM analytics reads' bounds (Islestone module A22; Islestone's
 * `tests/integration/analytics-too-large.test.ts`, same licensor; its owner
 * decision 331): over a bound the read is a 422 `ANALYTICS_TOO_LARGE` carrying
 * what was over and the count, never a cut answer; the points beyond
 * `ANALYTICS_POINT_LIMIT` are the newest, said so. The bounds are lowered here
 * (the module's constants) so a handful of items crosses them; the code path
 * is the real one.
 */
import type { PrismaClient } from '@prisma/client';

jest.mock('@/lib/pm/analytics/types', () => ({
    ...jest.requireActual('@/lib/pm/analytics/types'),
    ANALYTICS_COMPLETION_LIMIT: 3,
    ANALYTICS_FLOW_ITEM_LIMIT: 3,
    ANALYTICS_FILTER_ITEM_LIMIT: 3,
    ANALYTICS_POINT_LIMIT: 2,
    ANALYTICS_REVIEW_SPAN_LIMIT: 1,
}));

import { getDurations, getFlow, getThroughput } from '@/app-layer/usecases/pm/analytics';
import { getForecast } from '@/app-layer/usecases/pm/analytics-forecast';
import { getTimeWaiting } from '@/app-layer/usecases/pm/analytics-waiting';
import { sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);
const NOW = new Date('2031-03-21T12:00:00.000Z');
const WINDOW = { from: '2031-03-03', to: '2031-03-21' };

describeFn('the PM analytics bounds', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-anb');

    beforeAll(async () => {
        await w.open();
        for (let i = 0; i < 4; i++) {
            await w.item(`item ${i}`, 'DONE');
            await w.history(`item ${i}`, [
                { at: new Date(`2031-03-0${4 + i}T09:00:00Z`), category: 'UNSTARTED' },
                { at: new Date(`2031-03-1${i}T09:00:00Z`), category: 'DONE' },
            ]);
        }
    });
    afterAll(() => w.close());

    it('refuses more completions than the bound with the count, and reads a narrower window', async () => {
        const owner = w.as('owner');
        const { projectId } = w;
        await expect(getThroughput(owner, { ...WINDOW, projectId }, NOW)).rejects.toMatchObject({ status: 422, details: { reason: 'ANALYTICS_TOO_LARGE', what: 'completions', count: 4, limit: 3 } });
        await expect(getDurations(owner, { ...WINDOW, projectId }, NOW)).rejects.toMatchObject({ status: 422, details: { what: 'completions' } });
        const narrow = await getDurations(owner, { from: '2031-03-11', to: '2031-03-21', projectId }, NOW);
        expect(narrow.leadTime.count).toBe(3);
        expect(narrow.pointsNewestOnly).toBe(true);
        expect(narrow.points.map((x) => x.completedOn)).toEqual(['2031-03-13', '2031-03-12']);
    });

    it("refuses a forecast whose history holds more completions than the bound", async () => {
        await w.item('still open', 'UNSTARTED', w.projectId);
        await expect(getForecast(w.as('owner'), { projectId: w.projectId }, NOW)).rejects.toMatchObject({ status: 422, details: { reason: 'ANALYTICS_TOO_LARGE', what: 'completions', count: 4, limit: 3 } });
    });

    it('refuses a flow over more items than the bound, and a filter on current values selecting more', async () => {
        const owner = w.as('owner');
        await expect(getFlow(owner, { ...WINDOW, projectId: w.projectId }, NOW)).rejects.toMatchObject({ status: 422, details: { what: 'items', count: 4, limit: 3 } });
        await expect(getThroughput(owner, { ...WINDOW, assigneeId: 'none' }, NOW)).rejects.toMatchObject({ status: 422, details: { what: 'filter', count: 4, limit: 3 } });
    });

    it('refuses time waiting over more items than the bound, and over more review requests', async () => {
        const owner = w.as('owner');
        await expect(getTimeWaiting(owner, { ...WINDOW, projectId: w.projectId }, NOW)).rejects.toMatchObject({ status: 422, details: { what: 'items', count: 4, limit: 3 } });
        const asked = await w.item('asked', 'UNSTARTED', w.otherProjectId);
        await setWorkItemReviewSteps(owner, asked, { steps: [{ name: 'Review', mode: 'ALL', dueInWorkingDays: 3, memberIds: [w.users.member!, w.users.admin!], recipientListIds: [] }] });
        await sendWorkItemReview(owner, asked);
        await expect(getTimeWaiting(owner, { ...WINDOW, projectId: w.otherProjectId }, NOW)).rejects.toMatchObject({ status: 422, details: { reason: 'ANALYTICS_TOO_LARGE', what: 'reviews', count: 2, limit: 1 } });
    });
});
