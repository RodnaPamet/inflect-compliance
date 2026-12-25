/**
 * The `evidence-gap-prevalence` VM check asks the question the panel's
 * projection answers, in SQL written a third time, so it is held to the
 * projection here: the statement is lifted out of `deploy/vm-check/remote.sh`
 * and run on a database where one more tenant moves its counts by exactly what
 * the projection says of that tenant.
 */
import { readFileSync } from 'fs';
import path from 'path';

import { DB_AVAILABLE } from './db-helper';
import { evidenceGapFixtures } from '../helpers/evidence-gap-fixtures';
import { REPO_ROOT } from '../helpers/repo-files';
import { projectEvidenceGaps } from '@/app-layer/services/evidence-gap-projection';
import { prisma } from '@/lib/prisma';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

const TENANT = 'egprev-tenant';
const DELETED = 'egprev-deleted';
const fx = evidenceGapFixtures(prisma as never, 'egprev');

const QUERY = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0])
    .find((sql) => sql.includes('controls_losing_it'))!;

async function counts(): Promise<Record<string, number>> {
    const rows = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return tx.$queryRawUnsafe<Array<Record<string, bigint>>>(QUERY);
    });
    expect(rows).toHaveLength(1);
    return Object.fromEntries(Object.entries(rows[0]).map(([k, v]) => [k, Number(v)]));
}

describeFn('the evidence-gap-prevalence VM check', () => {
    afterAll(async () => {
        await fx.cleanup();
        await prisma.$disconnect();
    });

    it('counts what the projection counts, leaves a deleted workspace out, and writes nothing', async () => {
        const before = await counts();
        const inDays = (n: number) => new Date(Date.now() + n * 86_400_000);
        const seed = async (tenantId: string) => {
            await fx.tenant(tenantId, { panel: true });
            const c = async (code: string) => fx.control(tenantId, code, []);
            await fx.evidence(tenantId, 'archived in ten days', [await c('LOSS-1'), await c('LOSS-2')], { retentionUntil: inDays(10) });
            await fx.evidence(tenantId, 'expires in ten days', [await c('LOSS-3')], { expiredAt: inDays(10) });
            await fx.evidence(tenantId, 'due in ten days', [await c('DUE')], { nextReviewDate: inDays(10) });
            await fx.evidence(tenantId, 'archived in forty', [await c('KEPT-1')], { retentionUntil: inDays(40) });
            await fx.evidence(tenantId, 'kept', [await c('KEPT-2')]);
            await fx.evidence(tenantId, 'expired yesterday', [await c('NONE-1')], { expiredAt: inDays(-1) });
            await fx.evidence(tenantId, 'a draft', [await c('NONE-2')], { status: 'DRAFT' });
        };
        await seed(TENANT);
        await seed(DELETED);
        await prisma.tenant.update({ where: { id: DELETED }, data: { deletedAt: new Date() } });

        const p = await projectEvidenceGaps(fx.ctx(TENANT), { horizonDays: 30 });
        if (p.status !== 'COMPLETE') throw new Error(`expected COMPLETE, got ${p.status}`);
        expect([p.counts.supportedNow, p.controls.length, p.reviewDue.controls.length]).toEqual([6, 3, 1]);

        const after = await counts();
        const moved = Object.fromEntries(Object.keys(after).map((k) => [k, after[k] - before[k]]));
        expect(moved).toEqual({
            tenants_assessed: 1,
            tenants_with_a_loss: 1,
            tenants_with_a_review_due: 1,
            controls_with_evidence: p.counts.supportedNow,
            controls_losing_it: p.controls.length,
            controls_due_for_review: p.reviewDue.controls.length,
            tenants_with_the_panel_on: 1,
        });
    });
});
