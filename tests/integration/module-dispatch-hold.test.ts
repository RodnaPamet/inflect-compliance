/**
 * A MODULE'S DISPATCH HOLD after a database restore (Inflect Business P13.2a),
 * against the real database with row-level security live.
 *
 * While a hold is open for a workspace and a module: the outbox dispatcher
 * leaves the module's events there unpublished (and every other workspace's
 * flow), every job of the module there is paused, and a sender asking
 * `assertModuleDispatchOpen` is refused. A hold is placed once by the owning
 * client (`app_user` inserts none), read only inside its own workspace, and
 * released once; the release hands back the module's events published and
 * never consumed, under a job id naming the hold.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import {
    MODULE_DISPATCH_HELD,
    assertModuleDispatchOpen,
    placeModuleDispatchHoldInTx,
    readOpenModuleDispatchHold,
    releaseModuleDispatchHoldInTx,
    republishedEventJobId,
} from '@/app-layer/automation/module-dispatch-hold';
import { dispatchModuleOutbox, type ModuleOutboxDispatchDeps } from '@/app-layer/jobs/module-outbox-dispatch';
import { buildSystemContext } from '@/app-layer/context-system';
import { runInTenantContext } from '@/lib/db-context';
import { readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `mdh-org-${SUITE}`;
const A = `mdh-a-${SUITE}`;
const B = `mdh-b-${SUITE}`;
const TENANTS = [A, B];
const JOB = 'crm-deal-stage-changed';
const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
let orgId = '';

const ctxOf = (tenantId: string): RequestContext =>
    buildSystemContext({ tenantId, job: 'module-dispatch-hold-fixture', heldModules: ['CRM'] });

function fakeQueue() {
    const sent: string[] = [];
    const deps: ModuleOutboxDispatchDeps = {
        isConsumer: async (jobName) => jobName === JOB,
        publish: async (_jobName, payload) => {
            sent.push(payload.outboxEventId);
        },
    };
    return { sent, deps };
}

/** An event as the writer leaves it: committed, under CRM's contract, not yet published. */
async function event(tenantId: string): Promise<string> {
    const row = await prisma.moduleOutboxEvent.create({
        data: {
            tenantId,
            module: 'CRM',
            jobName: JOB,
            entityType: 'CrmStageChange',
            entityId: randomUUID(),
            policyRevision: MODULE_POLICY_REVISION,
            eventName: 'crm.deal.stage_changed',
            eventVersion: 1,
        },
    });
    return row.id;
}

const place = (tenantId: string, now = new Date()) =>
    prisma.$transaction((tx) =>
        placeModuleDispatchHoldInTx(tx, {
            tenantId,
            module: 'CRM',
            reason: 'RESTORE',
            restoredFromAt: new Date(now.getTime() - 3_600_000),
            manifest: { contract: 'crm-restore-manifest/1', deleted: {}, suppressed: [] },
            now,
        }),
    );

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'CRM' } });
    for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.moduleDispatchHold.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.$disconnect();
});

describe('a held workspace module', () => {
    it('keeps its events unpublished, pauses its jobs and refuses its senders, and nobody else’s', async () => {
        const hold = await place(A);
        const heldEvent = await event(A);
        const freeEvent = await event(B);

        const queue = fakeQueue();
        await dispatchModuleOutbox({ tenantId: A }, queue.deps);
        await dispatchModuleOutbox({ tenantId: B }, queue.deps);
        expect(queue.sent).toEqual([freeEvent]);
        const kept = await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: heldEvent } });
        expect(kept).toMatchObject({ publishedAt: null, heldBackAt: null });

        expect(await readModuleJobAdmission('CRM', { tenantId: A })).toEqual({ admitted: false, reason: 'DISPATCH_HELD' });
        expect(await readModuleJobAdmission('CRM', { tenantId: B })).toMatchObject({ admitted: true });

        await expect(runInTenantContext(ctxOf(A), (db) => assertModuleDispatchOpen(db, A, 'CRM'))).rejects.toMatchObject({
            status: 409,
            details: { reason: MODULE_DISPATCH_HELD, holdId: hold.id },
        });
        await expect(runInTenantContext(ctxOf(B), (db) => assertModuleDispatchOpen(db, B, 'CRM'))).resolves.toBeUndefined();

        // Released: the event kept back is published by the next pass, and a
        // published one never consumed is handed back under the hold's job id.
        const stranded = await event(A);
        await prisma.moduleOutboxEvent.update({ where: { id: stranded }, data: { publishedAt: new Date() } });
        const released = await runInTenantContext(ctxOf(A), async (db) =>
            releaseModuleDispatchHoldInTx(db, {
                hold,
                releasedByUserId: 'operator-fixture',
                checks: [],
                now: new Date(),
            }),
        );
        expect(released?.republish.map((r) => r.jobId)).toEqual([republishedEventJobId(stranded, hold.id)]);
        expect(released?.hold).toMatchObject({ releasedByUserId: 'operator-fixture', republishedEvents: 1, version: 2 });
        await dispatchModuleOutbox({ tenantId: A }, queue.deps);
        expect(queue.sent).toEqual([freeEvent, heldEvent]);
        expect(await readModuleJobAdmission('CRM', { tenantId: A })).toMatchObject({ admitted: true });
    });

    it('is placed once and released once', async () => {
        const hold = await place(B);
        await expect(place(B)).rejects.toMatchObject({ status: 409, details: { reason: 'MODULE_DISPATCH_ALREADY_HELD' } });
        const release = () =>
            runInTenantContext(ctxOf(B), (db) =>
                releaseModuleDispatchHoldInTx(db, { hold, releasedByUserId: 'operator-fixture', checks: [], now: new Date() }),
            );
        expect(await release()).not.toBeNull();
        expect(await release()).toBeNull();
        // The trigger: what a hold says about the restore, and its release, are final.
        await expect(
            prisma.moduleDispatchHold.update({ where: { id: hold.id }, data: { restoredFromAt: new Date(0) } }),
        ).rejects.toThrow(/MODULE_DISPATCH_HOLD/);
        await expect(
            prisma.moduleDispatchHold.update({ where: { id: hold.id }, data: { releasedAt: null, releasedByUserId: null } }),
        ).rejects.toThrow();
        await expect(place(B, new Date(Date.now() - 10_000))).resolves.toMatchObject({ releasedAt: null });
    });

    it('row-level security: a workspace reads only its own holds, and app_user places none', async () => {
        const a = await runInTenantContext(ctxOf(A), (db) => db.moduleDispatchHold.findMany({ where: {}, take: 10 }));
        expect(a.length).toBeGreaterThan(0);
        expect(a.every((h) => h.tenantId === A)).toBe(true);
        const fromA = await runInTenantContext(ctxOf(A), (db) => readOpenModuleDispatchHold(db, B, 'CRM'));
        expect(fromA).toBeNull();
        await expect(
            runInTenantContext(ctxOf(A), (db) =>
                db.moduleDispatchHold.create({
                    data: { tenantId: A, module: 'ERP', holdReason: 'RESTORE', restoredFromAt: new Date(0), manifestJson: {} },
                }),
            ),
        ).rejects.toThrow();
        const bOpen = await prisma.moduleDispatchHold.findFirstOrThrow({ where: { tenantId: B, releasedAt: null } });
        const crossed = await runInTenantContext(ctxOf(A), (db) =>
            db.moduleDispatchHold.updateMany({ where: { id: bOpen.id }, data: { releasedAt: new Date(), releasedByUserId: 'x', republishedEvents: 0, lastChecksJson: [] } }),
        );
        expect(crossed.count).toBe(0);
    });
});
