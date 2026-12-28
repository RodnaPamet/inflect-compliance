/**
 * What a module's AI came to, month by month, and how a month stands against what the
 * seats include (Islestone module 8.1c), on real rows and on the servers of both kinds:
 *
 *   - agents' runs that the module started and questions it asked are in it, once, and
 *     nothing else is: another module's, a run nobody's module asked for, the assistant;
 *   - a run counts in the UTC month it started in, a question in the one it was asked in;
 *   - a month whose rows may be gone is not told;
 *   - one workspace never reads another's, with row-level security live;
 *   - there is no limit today, and none of the reading that one would need. With a
 *     stand-in amount it is the organization's, over all its workspaces, and holds
 *     nobody who does not buy the module by the seat.
 */
import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';

import { readModuleAiStanding, readModuleAiUse, type ModuleAiUseRow } from '@/app-layer/usecases/module-ai-use';
import { countedMonths, moduleAiUse } from '@/lib/agentic/module-ai-use';
import { runInTenantContext } from '@/lib/db-context';
import { MODULE_AGENT_RUN_RETENTION_DAYS } from '@/lib/modules/agent-run-types';
import appPrisma from '@/lib/prisma';

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { withAiAllowance } from '../helpers/module-ai-allowance';
import { ModuleAiRows } from '../helpers/module-ai-rows';
import { withModuleOnSale } from '../helpers/module-on-sale';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

let mockMode: 'SAAS' | 'SELFHOSTED' = 'SAAS';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockMode }));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const at = (iso: string) => new Date(`${iso}Z`);
/** A made-up "now" in the middle of a month, with a month before it on either side of the year. */
const NOW = at('2027-01-20T12:00:00');
const day = (d: Date) => d.toISOString().slice(0, 10);

describe('the months that can be told whole', () => {
    it.each([
        ['2027-01-20T12:00:00', ['2027-01-01', '2026-12-01', '2026-11-01']],
        // The first moment of a month is that month's already.
        ['2027-03-01T00:00:00', ['2027-03-01', '2027-02-01', '2027-01-01', '2026-12-01']],
        ['2027-02-28T23:59:59.999', ['2027-02-01', '2027-01-01', '2026-12-01']],
        // Ninety days before 31 May is 2 March, so the first of March may be gone.
        ['2027-05-31T00:00:00', ['2027-05-01', '2027-04-01']],
    ])('at %s', (now, months) => {
        expect(countedMonths(at(now)).map(day)).toEqual(months);
    });

    it('are always this one and the one before, and never one a row of which may be gone', () => {
        for (let t = at('2027-01-01T00:00:00').getTime(); t < at('2029-01-01T00:00:00').getTime(); t += 86_400_000) {
            const months = countedMonths(new Date(t));
            expect(months.length).toBeGreaterThanOrEqual(2);
            expect(t - months.at(-1)!.getTime()).toBeLessThanOrEqual(MODULE_AGENT_RUN_RETENTION_DAYS * 86_400_000);
        }
    });
});

describeFn('what a module’s AI came to', () => {
    const w = new PmAnalyticsWorld(prisma, 'ai-use');
    const other = new PmAnalyticsWorld(prismaTestClient(), 'ai-oth');
    /** A second workspace of the first one's organization. */
    const sister = `ai-sis-${randomUUID().slice(0, 8)}`;
    let here: ModuleAiRows;
    let there: ModuleAiRows;
    let beside: ModuleAiRows;
    let organizationId = '';

    const read = (ctx = w.as('owner'), now = NOW) => runInTenantContext(ctx, (db) => readModuleAiUse(db, ctx, 'PM', now));
    const sorted = (rows: ModuleAiUseRow[]) => rows.map((r) => [r.month, r.kind, r.groupId, r.count, r.tokens]).sort((a, b) => (String(a) < String(b) ? -1 : 1));
    const standing = (now = NOW, tenantId = w.tenantId) => readModuleAiStanding({ tenantId }, 'PM', now);
    const subscribe = (seats: number | null, status: 'ACTIVE' | 'TRIALING' = 'ACTIVE') =>
        prisma.organizationModuleSubscription.create({
            data: { organizationId, offer: 'PM', provider: 'OPERATOR', status, seats, lastEventAt: at('2027-01-01T00:00:00'), ...(status === 'TRIALING' ? { trialEndsAt: at('2099-01-01T00:00:00'), graceEndsAt: at('2099-01-08T00:00:00') } : {}) },
        });

    beforeAll(async () => {
        await w.open();
        await other.open();
        organizationId = (await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true } })).organizationId!;
        await prisma.tenant.create({ data: { id: sister, name: sister, slug: sister, organizationId } });
        here = new ModuleAiRows(prisma, w.tenantId, w.users.owner!);
        there = new ModuleAiRows(prisma, other.tenantId, other.users.owner!);
        beside = new ModuleAiRows(prisma, sister, w.users.owner!);
    });

    beforeEach(async () => {
        mockMode = 'SAAS';
        for (const rows of [here, there, beside]) await rows.clear();
        await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
    });

    afterAll(async () => {
        for (const rows of [here, there, beside]) await rows.close();
        await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
        await deleteAuditRowsForTenants(prisma, [sister]);
        await prisma.tenant.delete({ where: { id: sister } });
        await other.close();
        await w.close();
    });

    it('adds up the runs by project and the questions, and nothing that is not the module’s', async () => {
        await here.run(at('2027-01-05T09:00:00'), 100, { group: 'p1' });
        // One that is at work has used what it has used.
        await here.run(at('2027-01-06T09:00:00'), 20, { group: 'p1', status: 'RUNNING' });
        await here.run(at('2027-01-07T09:00:00'), 7, { group: 'p2', status: 'FAILED' });
        await here.run(at('2027-01-07T09:00:00'), 3);
        await here.answer(at('2027-01-08T09:00:00'), 900, 80);
        await here.answer(at('2027-01-08T10:00:00'), 400, 20, 'module-answer:pm-request-triage');
        // A call whose provider said no number was made all the same.
        await here.answer(at('2027-01-08T11:00:00'), null, null);
        // None of these is the module's, or nothing says that it is.
        await here.run(at('2027-01-05T09:00:00'), 5_000, { module: 'CRM', group: 'p1' });
        await here.alone(at('2027-01-05T09:00:00'), 6_000);
        for (const feature of ['assistant', 'risk-suggestions', 'agentic-run:delegation', 'module-answer:crm-made-up', 'module-answer:pmx-made-up']) await here.answer(at('2027-01-08T09:00:00'), 7_000, 0, feature);

        const { months, rows } = await read();
        expect(months.map(day)).toEqual(['2027-01-01', '2026-12-01', '2026-11-01']);
        expect(sorted(rows)).toEqual([
            ['2027-01', 'ANSWERS', null, 3, 1_400],
            ['2027-01', 'RUNS', null, 1, 3],
            ['2027-01', 'RUNS', 'p1', 2, 120],
            ['2027-01', 'RUNS', 'p2', 1, 7],
        ]);
    });

    it('counts a run in the UTC month it started in and a question in the one it was asked in, whatever the session’s zone', async () => {
        await here.run(at('2026-12-31T23:59:59.999'), 1, { group: 'p1' });
        await here.run(at('2027-01-01T00:00:00'), 10, { group: 'p1' });
        await here.answer(at('2026-12-31T23:59:59.999'), 100, 0);
        await here.answer(at('2027-01-01T00:00:00'), 1_000, 0);
        // A run of the last month that can be told, and one a moment too old.
        await here.run(at('2026-11-01T00:00:00'), 10_000, { group: 'p1' });
        await here.run(at('2026-10-31T23:59:59.999'), 100_000, { group: 'p1' });
        await here.answer(at('2026-10-31T23:59:59.999'), 100_000, 0);
        const told = [
            ['2026-11', 'RUNS', 'p1', 1, 10_000],
            ['2026-12', 'ANSWERS', null, 1, 100],
            ['2026-12', 'RUNS', 'p1', 1, 1],
            ['2027-01', 'ANSWERS', null, 1, 1_000],
            ['2027-01', 'RUNS', 'p1', 1, 10],
        ];
        expect(sorted((await read()).rows)).toEqual(told);
        const rows = await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'Pacific/Auckland'`);
            return moduleAiUse(tx as never, { tenantId: w.tenantId }, 'PM', at('2026-11-01T00:00:00'));
        });
        expect(sorted(rows)).toEqual(told);
    });

    it('never reads another workspace’s, not even when asked for it', async () => {
        await there.run(at('2027-01-05T09:00:00'), 999, { group: 'p1' });
        await there.answer(at('2027-01-05T09:00:00'), 999, 0);
        expect((await read()).rows).toEqual([]);
        expect(sorted((await read(other.as('owner'))).rows)).toHaveLength(2);
        // The database's own answer: the first workspace's session, asked for the second one's rows.
        expect(await runInTenantContext(w.as('owner'), (db) => moduleAiUse(db, { tenantId: other.tenantId }, 'PM', at('2027-01-01T00:00:00')))).toEqual([]);
    });

    describe('against what the seats include', () => {
        it('has no limit today, on either kind of server, and reads nothing to say so', async () => {
            await subscribe(5);
            const reads = [jest.spyOn(appPrisma, '$queryRaw'), jest.spyOn(appPrisma.tenant, 'findUniqueOrThrow'), jest.spyOn(appPrisma.organizationModuleSubscription, 'findMany')];
            try {
                for (const mode of ['SAAS', 'SELFHOSTED'] as const) {
                    mockMode = mode;
                    expect(await withModuleOnSale('PM', () => standing())).toBeNull();
                    expect(await standing()).toBeNull();
                }
                for (const spy of reads) expect(spy).not.toHaveBeenCalled();
            } finally {
                for (const spy of reads) spy.mockRestore();
            }
        });

        it('compares this month of the whole organization, a deleted workspace of it too, with the seats it pays for', async () => {
            await subscribe(3);
            await here.run(at('2027-01-05T09:00:00'), 1_000, { group: 'p1' });
            await beside.answer(at('2027-01-05T09:00:00'), 1_300, 100);
            // Last month's, and another organization's.
            await here.run(at('2026-12-31T23:59:59.999'), 9_000, { group: 'p1' });
            await there.run(at('2027-01-05T09:00:00'), 9_000, { group: 'p1' });
            await there.answer(at('2027-01-05T09:00:00'), 9_000, 0);
            await withAiAllowance('PM', 1_000, () =>
                withModuleOnSale('PM', async () => {
                    const near = { used: 2_400, allowance: 3_000, standing: 'NEAR', renewsAt: at('2027-02-01T00:00:00') };
                    expect(await standing()).toEqual(near);
                    expect(await standing(NOW, sister)).toEqual(near);
                    await beside.run(at('2027-01-06T09:00:00'), 600);
                    await prisma.tenant.update({ where: { id: sister }, data: { deletedAt: new Date() } });
                    expect(await standing()).toMatchObject({ used: 3_000, standing: 'USED_UP' });
                    // The first moment of the next month begins with nothing.
                    expect(await standing(at('2027-02-01T00:00:00'))).toEqual({ used: 0, allowance: 3_000, standing: 'FREE', renewsAt: at('2027-03-01T00:00:00') });
                }),
            );
            await prisma.tenant.update({ where: { id: sister }, data: { deletedAt: null } });
        });

        it('limits nobody who does not buy the module by the seat, and no server its operator runs', async () => {
            await here.run(at('2027-01-05T09:00:00'), 1_000_000, { group: 'p1' });
            await withAiAllowance('PM', 1, async () => {
                // Not sold: as today.
                await subscribe(1);
                expect(await standing()).toBeNull();
                await withModuleOnSale('PM', async () => {
                    expect(await standing()).toMatchObject({ allowance: 1, standing: 'USED_UP' });
                    mockMode = 'SELFHOSTED';
                    expect(await standing()).toBeNull();
                    mockMode = 'SAAS';
                    // Held before the sale and with no plan of it; a plan with no number of seats; a trial, which has none either.
                    for (const plan of [null, 'ACTIVE', 'TRIALING'] as const) {
                        await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
                        if (plan) await subscribe(null, plan);
                        expect({ plan, standing: await standing() }).toEqual({ plan, standing: null });
                    }
                });
            });
        });
    });
});
