/**
 * What the public trust center keeps about a signed agent's visit: a count per
 * day and operator, and never more rows than the day's bound, whoever signs.
 *
 * Real Postgres, because every claim here is the database's: the lock that
 * makes the bound exact, the CHECK that refuses anything but an origin, and
 * the role that may only read.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { purgeTrustCenterAgentVisitsOlderThan } from '@/app-layer/jobs/data-lifecycle';
import { getAgentVisitSummary } from '@/app-layer/usecases/trust-center';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { countAgentVisit, MAX_OPERATORS_PER_DAY, OTHER_OPERATORS } from '@/lib/trust-center/agent-visits';

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE, DB_URL } from './db-helper';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const SUITE = `tcv-${randomUUID().slice(0, 8)}`;
const OPEN = `${SUITE}-open`;
const CLOSED = `${SUITE}-closed`;
const OTHER_TENANT = `${SUITE}-other`;
const TENANTS = [OPEN, CLOSED, OTHER_TENANT];
const NOW = new Date('2026-12-21T23:59:00.000Z');
const operator = (n: number) => `https://agent-${n}.example.com`;

const rowsOf = (tenantId: string) =>
    prisma.trustCenterAgentVisitDay.findMany({ where: { tenantId }, orderBy: [{ day: 'asc' }, { operatorOrigin: 'asc' }] });

describeFn('signed-agent visits to a trust center', () => {
    beforeAll(async () => {
        for (const id of TENANTS) {
            await prisma.tenant.create({ data: { id, name: id, slug: id } });
            await prisma.trustCenter.create({ data: { tenantId: id, slug: id, displayName: id, enabled: id !== CLOSED } });
        }
    });

    beforeEach(async () => {
        await prisma.trustCenterAgentVisitDay.deleteMany({ where: { tenantId: { in: TENANTS } } });
    });

    afterAll(async () => {
        await prisma.trustCenter.deleteMany({ where: { tenantId: { in: TENANTS } } });
        for (const id of TENANTS) await deleteAuditRowsForTenants(prisma, id).catch(() => {});
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } }).catch(() => {});
        await prisma.$disconnect();
    });

    it('adds to one row per operator and UTC day, and writes nothing else', async () => {
        const auditBefore = await prisma.auditLog.count({ where: { tenantId: OPEN } });

        expect(await countAgentVisit({ slug: OPEN }, operator(1), NOW)).toBe(true);
        expect(await countAgentVisit({ slug: OPEN }, operator(1), NOW)).toBe(true);
        expect(await countAgentVisit({ tenantId: OPEN }, operator(2), NOW)).toBe(true);
        // Two minutes later is another day in UTC.
        expect(await countAgentVisit({ slug: OPEN }, operator(1), new Date(NOW.getTime() + 120_000))).toBe(true);

        expect(await rowsOf(OPEN)).toEqual([
            { tenantId: OPEN, day: new Date('2026-12-21'), operatorOrigin: operator(1), visits: 2 },
            { tenantId: OPEN, day: new Date('2026-12-21'), operatorOrigin: operator(2), visits: 1 },
            { tenantId: OPEN, day: new Date('2026-12-22'), operatorOrigin: operator(1), visits: 1 },
        ]);
        expect(await prisma.auditLog.count({ where: { tenantId: OPEN } })).toBe(auditBefore);
    });

    it('counts nothing for a trust center that is switched off or does not exist', async () => {
        expect(await countAgentVisit({ slug: CLOSED }, operator(1), NOW)).toBe(false);
        expect(await countAgentVisit({ tenantId: CLOSED }, operator(1), NOW)).toBe(false);
        expect(await countAgentVisit({ slug: `${SUITE}-nobody` }, operator(1), NOW)).toBe(false);
        expect(await rowsOf(CLOSED)).toEqual([]);
    });

    it('names a bounded number of operators a day, however many arrive at once', async () => {
        const arriving = MAX_OPERATORS_PER_DAY + 15;
        await Promise.all(Array.from({ length: arriving }, (_, n) => countAgentVisit({ slug: OPEN }, operator(n), NOW)));

        const rows = await rowsOf(OPEN);
        const named = rows.filter((r) => r.operatorOrigin !== OTHER_OPERATORS);
        expect(named).toHaveLength(MAX_OPERATORS_PER_DAY);
        expect(rows).toHaveLength(MAX_OPERATORS_PER_DAY + 1);
        // No visit is lost to the bound.
        expect(rows.reduce((n, r) => n + r.visits, 0)).toBe(arriving);

        // An operator already named keeps its own row, and the next day starts again.
        await countAgentVisit({ slug: OPEN }, named[0].operatorOrigin, NOW);
        await countAgentVisit({ slug: OPEN }, operator(9999), new Date(NOW.getTime() + 120_000));
        const after = await rowsOf(OPEN);
        expect(after.find((r) => r.operatorOrigin === named[0].operatorOrigin)?.visits).toBe(named[0].visits + 1);
        expect(after.find((r) => r.operatorOrigin === operator(9999))?.visits).toBe(1);
    }, 60_000);

    it('does not give the last place of a day to two operators', async () => {
        for (let n = 1; n < MAX_OPERATORS_PER_DAY; n++) await countAgentVisit({ slug: OPEN }, operator(n), NOW);

        // Another visit is taking the last place and has not committed yet.
        let racing: Promise<boolean> | undefined;
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`trust-center-agent-visit:${OPEN}`}))`;
            await tx.trustCenterAgentVisitDay.create({ data: { tenantId: OPEN, day: NOW, operatorOrigin: operator(9001) } });
            racing = countAgentVisit({ slug: OPEN }, operator(9002), NOW);
            await new Promise((resolve) => setTimeout(resolve, 500));
        });
        expect(await racing).toBe(true);

        const names = (await rowsOf(OPEN)).map((r) => r.operatorOrigin);
        expect(names).toHaveLength(MAX_OPERATORS_PER_DAY + 1);
        expect(names).toEqual(expect.arrayContaining([operator(9001), OTHER_OPERATORS]));
        expect(names).not.toContain(operator(9002));
    }, 60_000);

    it.each([
        ['a path', 'https://agent.example.com/user/42'],
        ['an address', 'https://192.0.2.7'],
        ['plain http', 'http://agent.example.com'],
        ['free text', 'someone@example.com'],
    ])('cannot store %s in place of an operator', async (_what, value) => {
        await expect(countAgentVisit({ slug: OPEN }, value, NOW)).rejects.toThrow(/operator_shape/);
        expect(await rowsOf(OPEN)).toEqual([]);
    });

    it('is read by its own workspace alone, and written by no signed-in path', async () => {
        await countAgentVisit({ slug: OPEN }, operator(1), NOW);
        const read = (tenantId: string) =>
            runInTenantContext(makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId }), (db) =>
                db.trustCenterAgentVisitDay.findMany({ where: { operatorOrigin: operator(1) }, take: 10 }),
            );
        expect(await read(OPEN)).toHaveLength(1);
        expect(await read(OTHER_TENANT)).toEqual([]);

        await expect(
            runInTenantContext(makeRequestContext('OWNER', { tenantId: OPEN, tenantSlug: OPEN }), (db) =>
                db.trustCenterAgentVisitDay.create({ data: { tenantId: OPEN, day: NOW, operatorOrigin: operator(3) } }),
            ),
        ).rejects.toThrow();
        expect(await rowsOf(OPEN)).toHaveLength(1);
    });

    it('sums the last thirty days by operator for the admin page, most visits first', async () => {
        const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
        await countAgentVisit({ slug: OPEN }, operator(1), daysAgo(29));
        await countAgentVisit({ slug: OPEN }, operator(1), daysAgo(3));
        await countAgentVisit({ slug: OPEN }, operator(2), daysAgo(3));
        await countAgentVisit({ slug: OPEN }, operator(2), daysAgo(2));
        await countAgentVisit({ slug: OPEN }, operator(2), NOW);
        // The day before the window opens, and another workspace's visit.
        await countAgentVisit({ slug: OPEN }, operator(3), daysAgo(30));
        await countAgentVisit({ slug: OTHER_TENANT }, operator(4), NOW);

        const ctx = makeRequestContext('OWNER', { tenantId: OPEN, tenantSlug: OPEN });
        expect(await getAgentVisitSummary(ctx, NOW)).toEqual({
            days: 30,
            totalVisits: 5,
            otherVisits: 0,
            operators: [
                { origin: operator(2), visits: 3 },
                { origin: operator(1), visits: 2 },
            ],
            moreOperators: 0,
        });
        // The key of the page it is on.
        await expect(getAgentVisitSummary(makeRequestContext('EDITOR', { tenantId: OPEN, tenantSlug: OPEN }), NOW)).rejects.toMatchObject({ status: 403 });
    });

    it('is deleted after a year, with the count of rows attested and no operator named', async () => {
        const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
        await countAgentVisit({ slug: OPEN }, operator(1), daysAgo(366));
        await countAgentVisit({ slug: OPEN }, operator(2), daysAgo(365));
        await countAgentVisit({ slug: OPEN }, operator(3), NOW);

        const dry = await purgeTrustCenterAgentVisitsOlderThan({ tenantId: OPEN, now: NOW, dryRun: true, db: prisma as never });
        expect(dry).toMatchObject({ scanned: 1, purged: 0 });
        expect(await rowsOf(OPEN)).toHaveLength(3);

        const real = await purgeTrustCenterAgentVisitsOlderThan({ tenantId: OPEN, now: NOW, db: prisma as never });
        expect(real).toMatchObject({ scanned: 1, purged: 1, blocked: 0 });
        expect((await rowsOf(OPEN)).map((r) => r.operatorOrigin)).toEqual([operator(2), operator(3)]);

        const attested = await prisma.auditLog.findMany({
            where: { tenantId: OPEN, action: 'DATA_PURGED', entity: 'TrustCenterAgentVisitDay' },
        });
        expect(attested).toHaveLength(1);
        expect(JSON.parse(attested[0].details ?? '{}')).toMatchObject({ purged: 1, retentionDays: 365 });
        expect(JSON.stringify(attested[0])).not.toContain('agent-1');
    });
});
