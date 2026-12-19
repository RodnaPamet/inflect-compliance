/**
 * The PM module's plan checks, on the seeded database (Islestone; module map,
 * F3; Islestone's owner decisions 168 and 830, its Hardening H2a).
 *
 *   npx tsx scripts/pm-seed-scale/seed.ts --shape 10k
 *   PM_PERF_SHAPE=10k npm run test:pm-perf
 *
 * Every query in `PM_PLAN_CHECKED_QUERIES` runs through its real repository
 * method as `app_user` under row-level security, in the module's read
 * transaction, as the heavy workspace's owner; its captured plans read no
 * guarded table with a sequential scan, use the indexes the entry names,
 * search the indexes it names on their columns, and touch at most the shape's
 * buffer budget. Before any query, the run proves the seed holds its shape and
 * that the capture sees a statement under row-level security, so a run that
 * measured nothing fails.
 *
 * The list is empty until A1 and A2; each feature area adds its queries and
 * their runners here.
 */
import { capturePlans } from './plan-env';

import type { RequestContext } from '@/app-layer/types';
import { resolveMemberContext } from '@/app-layer/context-system';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { prisma } from '@/lib/prisma';

import { memberEmail, shapeOf, type Shape } from '../../scripts/pm-seed-scale/shapes';
import { verifyShape } from '../../scripts/pm-seed-scale/seed';
import { hashForLookup } from '@/lib/security/encryption';

import { conditionMisses, judgePlans } from './plan-capture';
import { bufferBudgetAt, PM_PLAN_CHECKED_QUERIES } from './plan-checked-queries';

jest.setTimeout(300_000);

type Runner = (db: PrismaTx, ctx: RequestContext) => Promise<unknown>;

/** One runner per listed query, by name. */
const RUNNERS: Record<string, Runner> = {};

const shape: Shape = shapeOf(process.env.PM_PERF_SHAPE ?? '10k');
let ctx: RequestContext;

beforeAll(async () => {
    const tenant = await prisma.tenant.findUnique({ where: { slug: shape.slug }, select: { id: true } });
    if (!tenant) throw new Error(`pm-perf: ${shape.slug} is not seeded (run scripts/pm-seed-scale/seed.ts --shape ${shape.name})`);
    const owner = await prisma.user.findUnique({ where: { emailHash: hashForLookup(memberEmail(shape.slug, 0)) }, select: { id: true } });
    if (!owner) throw new Error(`pm-perf: ${shape.slug} has no owner`);
    const resolved = await resolveMemberContext({ tenantId: tenant.id, userId: owner.id, job: 'pm-perf' });
    if (!resolved) throw new Error(`pm-perf: the owner of ${shape.slug} does not resolve`);
    ctx = resolved;
});

afterAll(async () => {
    await prisma.$disconnect();
});

describe(`the PM module's plan checks (${process.env.PM_PERF_SHAPE ?? '10k'})`, () => {
    it('the seed holds its shape', async () => {
        await expect(verifyShape(shape)).resolves.toEqual([]);
    });

    it('the workspace holds PM for the run (MODULE_PREVIEW_PM_TENANTS names it)', () => {
        expect(ctx.heldModules ?? []).toContain('PM');
    });

    it('the capture sees a statement run as app_user under row-level security', async () => {
        const plans = await capturePlans(() => runInPmReadContext(ctx, (db) => db.tenantMembership.count({ where: { tenantId: ctx.tenantId } })));
        const counted = plans.filter((p) => /"TenantMembership"/.test(p.query));
        expect(counted.length).toBeGreaterThanOrEqual(1);
        expect(counted[0]!.plan['Node Type']).toBeTruthy();
    });

    it('every listed query has a runner, and every runner a listed query', () => {
        expect(Object.keys(RUNNERS).sort()).toEqual(PM_PLAN_CHECKED_QUERIES.map((q) => q.name).sort());
    });

    for (const q of PM_PLAN_CHECKED_QUERIES) {
        it(`${q.name}: no sequential scan of a guarded table, its indexes, within its budget`, async () => {
            const run = RUNNERS[q.name]!;
            const plans = await capturePlans(() => runInPmReadContext(ctx, (db) => run(db, ctx)));
            const verdict = judgePlans(plans, q.indexes);
            expect(verdict.statements).toBeGreaterThan(0);
            expect(verdict.seqScans).toEqual([]);
            expect(verdict.missingIndexes).toEqual([]);
            expect(conditionMisses(plans, q.conditions ?? [])).toEqual([]);
            const budget = bufferBudgetAt(q, shape.name);
            if (budget !== null) expect(verdict.buffers).toBeLessThanOrEqual(budget);
        });
    }
});
