/**
 * THE MODULE OUTBOX (Inflect Business P02.3b, contract D16), against the real
 * database with row-level security live.
 *
 * A module's change, its audit row and its event commit together; the
 * dispatcher publishes committed events once, and only while the workspace
 * holds the module; the consumer applies an event once. Each rule is held at
 * the database too, so a writer that forgets one is refused there.
 *
 * Two workspaces hold CRM (`A`, `B`), one is switched off for it (`OPTED`).
 * Every dispatch here names its workspace, so rows other suites leave in the
 * same database are never touched.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { appendModuleEvent, consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import {
    dispatchModuleOutbox,
    moduleEventJobId,
    MODULE_OUTBOX_RETENTION_DAYS,
    MODULE_OUTBOX_STALE_AFTER_MS,
    type ModuleOutboxDispatchDeps,
} from '@/app-layer/jobs/module-outbox-dispatch';
import { buildSystemContext } from '@/app-layer/context-system';
import { runInTenantContext } from '@/lib/db-context';
import { MODULE_POLICY_REVISION } from '@/lib/modules/gate';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `module-outbox-org-${SUITE}`;
const A = `module-outbox-a-${SUITE}`;
const B = `module-outbox-b-${SUITE}`;
const OPTED = `module-outbox-opted-${SUITE}`;
const TENANTS = [A, B, OPTED];
const CONSUMER = 'crm-fixture-consumer';
/** A contract CRM publishes (`src/lib/modules/crm/events.ts`): every write below names one. */
const CONTRACT = { jobName: 'crm-deal-stage-changed', entityType: 'CrmStageChange', name: 'crm.deal.stage_changed', version: 1 } as const;

const EMAIL = `module-outbox-${SUITE}@example.test`;
const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
let orgId = '';
let userId = '';

const ctxOf = (tenantId: string, held: boolean): RequestContext =>
    buildSystemContext({ tenantId, job: 'module-outbox-fixture', heldModules: held ? ['CRM'] : [] });

/** A dispatcher whose queue is a list, and whose only consumers are `CONSUMER` and the contract's job. */
function fakeQueue(fail: (jobId: string) => boolean = () => false) {
    const sent: Array<{ jobName: string; payload: ModuleEventJobPayload; jobId: string }> = [];
    const deps: ModuleOutboxDispatchDeps = {
        isConsumer: async (jobName) => jobName === CONSUMER || jobName === CONTRACT.jobName,
        publish: async (jobName, payload, jobId) => {
            if (fail(jobId)) throw new Error('queue unavailable');
            sent.push({ jobName, payload, jobId });
        },
    };
    return { sent, deps };
}

/**
 * An event written as the owning role, as a seed or an older build would: by
 * default naming no contract, as every row written before E1 does.
 */
const seedEvent = (
    tenantId: string,
    over: Partial<{
        jobName: string;
        entityType: string;
        policyRevision: number;
        module: 'CRM' | 'ERP';
        eventName: string | null;
        eventVersion: number | null;
    }> = {},
) =>
    prisma.moduleOutboxEvent.create({
        data: {
            tenantId,
            module: over.module ?? 'CRM',
            jobName: over.jobName ?? CONSUMER,
            entityType: over.entityType ?? 'Task',
            entityId: randomUUID(),
            policyRevision: over.policyRevision ?? MODULE_POLICY_REVISION,
            eventName: over.eventName ?? null,
            eventVersion: over.eventVersion ?? null,
        },
    });

/** A row written under the contract, as the writer would write it. */
const seedContractEvent = (tenantId: string, over: { eventName?: string; eventVersion?: number } = {}) =>
    seedEvent(tenantId, {
        jobName: CONTRACT.jobName,
        entityType: CONTRACT.entityType,
        eventName: over.eventName ?? CONTRACT.name,
        eventVersion: over.eventVersion ?? CONTRACT.version,
    });

const rowOf = (id: string) => prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    const org = await prisma.organization.create({ data: { name: ORG, slug: ORG } });
    orgId = org.id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'CRM' } });
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: org.id } });
    }
    await prisma.tenantModuleOptOut.create({ data: { tenantId: OPTED, module: 'CRM' } });
    userId = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL) } })).id;
});

beforeEach(async () => {
    await prisma.moduleOutboxEvent.deleteMany({ where: { tenantId: { in: TENANTS } } });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.task.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await deleteAuditRowsForUsers(prisma, [userId]);
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
});

describe('the writer: an event commits with its change, or not at all', () => {
    it('an event written beside a change exists once the change commits, naming the rules and the contract it was written under', async () => {
        const entityId = randomUUID();
        const { taskId, eventId } = await runInTenantContext(ctxOf(A, true), async (db) => {
            // The change: a CRM task, written only by CRM's writer (P05.1b), named for the transaction.
            await db.$executeRawUnsafe(`SELECT set_config('app.task_writer_module', 'CRM', true)`);
            const t = await db.task.create({
                data: { tenantId: A, title: 'A CRM task', createdByUserId: userId, sourceModule: 'CRM' },
            });
            const e = await appendModuleEvent(db, ctxOf(A, true), {
                owner: 'CRM',
                jobName: CONTRACT.jobName,
                entityType: CONTRACT.entityType,
                entityId,
            });
            return { taskId: t.id, eventId: e.id };
        });
        expect(await prisma.task.count({ where: { id: taskId } })).toBe(1);
        const row = await rowOf(eventId);
        expect(row).toMatchObject({
            tenantId: A,
            module: 'CRM',
            jobName: CONTRACT.jobName,
            entityType: CONTRACT.entityType,
            entityId,
            policyRevision: MODULE_POLICY_REVISION,
            eventName: CONTRACT.name,
            eventVersion: CONTRACT.version,
            publishedAt: null,
            heldBackAt: null,
            consumedAt: null,
        });
    });

    it('an event no published contract declares is refused, and nothing is written', async () => {
        const entityId = randomUUID();
        // A job of CRM's that no contract names, and a contract's job with a record its contract does not name.
        for (const input of [
            { jobName: CONSUMER, entityType: 'Task' },
            { jobName: CONTRACT.jobName, entityType: 'CrmDeal' },
        ]) {
            await expect(
                runInTenantContext(ctxOf(A, true), (db) =>
                    appendModuleEvent(db, ctxOf(A, true), { owner: 'CRM', ...input, entityId }),
                ),
            ).rejects.toMatchObject({ code: 'CONFIGURATION_ERROR' });
        }
        expect(await prisma.moduleOutboxEvent.count({ where: { entityId } })).toBe(0);
    });

    it('a change rolled back leaves no event', async () => {
        const entityId = randomUUID();
        await expect(
            runInTenantContext(ctxOf(A, true), async (db) => {
                await appendModuleEvent(db, ctxOf(A, true), { owner: 'CRM', jobName: CONTRACT.jobName, entityType: CONTRACT.entityType, entityId });
                throw new Error('the change failed');
            }),
        ).rejects.toThrow('the change failed');
        expect(await prisma.moduleOutboxEvent.count({ where: { entityId } })).toBe(0);
    });

    it('a workspace that does not hold the module writes none, refused by the writer and by the row policy', async () => {
        const without = ctxOf(OPTED, false);
        await expect(
            runInTenantContext(without, (db) =>
                appendModuleEvent(db, without, { owner: 'CRM', jobName: CONTRACT.jobName, entityType: CONTRACT.entityType, entityId: 'x' }),
            ),
        ).rejects.toMatchObject({ status: 404 });
        // A writer that skipped the check meets the policy.
        await expect(
            runInTenantContext(without, (db) =>
                db.moduleOutboxEvent.create({
                    data: {
                        tenantId: OPTED,
                        module: 'CRM',
                        jobName: CONSUMER,
                        entityType: 'Task',
                        entityId: 'x',
                        policyRevision: MODULE_POLICY_REVISION,
                    },
                }),
            ),
        ).rejects.toThrow(/row-level security|violates/i);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: OPTED } })).toBe(0);
    });

    it("an event names a job of its own module, and the database holds that too", async () => {
        await expect(
            runInTenantContext(ctxOf(A, true), (db) =>
                appendModuleEvent(db, ctxOf(A, true), { owner: 'CRM', jobName: 'erp-ledger-post', entityType: 'Task', entityId: 'x' }),
            ),
        ).rejects.toMatchObject({ status: expect.any(Number) });
        await expect(seedEvent(A, { jobName: 'erp-ledger-post' })).rejects.toThrow(/ModuleOutboxEvent_job_of_its_module/);
        await expect(seedEvent(A, { policyRevision: 0 })).rejects.toThrow(/ModuleOutboxEvent_policy_revision_positive/);
    });

    it('a contract is named whole, from version 1, and only by its own module', async () => {
        const shape = /ModuleOutboxEvent_contract_shape/;
        await expect(seedEvent(A, { eventName: CONTRACT.name })).rejects.toThrow(shape);
        await expect(seedEvent(A, { eventVersion: 1 })).rejects.toThrow(shape);
        await expect(seedContractEvent(A, { eventVersion: 0 })).rejects.toThrow(shape);
        await expect(seedContractEvent(A, { eventName: 'erp.ledger.posted' })).rejects.toThrow(shape);
        await expect(seedContractEvent(A, { eventName: 'crmx.deal.stage_changed' })).rejects.toThrow(shape);
    });

    it("one workspace never reads another's events", async () => {
        const mine = await seedEvent(A);
        const seenByB = await runInTenantContext(ctxOf(B, true), (db) =>
            db.moduleOutboxEvent.findMany({ where: {}, select: { id: true } }),
        );
        expect(seenByB.map((r) => r.id)).not.toContain(mine.id);
        const seenByA = await runInTenantContext(ctxOf(A, true), (db) =>
            db.moduleOutboxEvent.findMany({ where: {}, select: { id: true } }),
        );
        expect(seenByA.map((r) => r.id)).toContain(mine.id);
        // And A, holding nothing, reads none of its own CRM events.
        const seenWithout = await runInTenantContext(ctxOf(A, false), (db) =>
            db.moduleOutboxEvent.findMany({ where: {}, select: { id: true } }),
        );
        expect(seenWithout).toEqual([]);
    });
});

describe('the dispatcher: published once, while the module is held', () => {
    it('publishes a committed event with its own job id, and never again', async () => {
        const event = await seedEvent(A);
        const queue = fakeQueue();
        const first = await dispatchModuleOutbox({ tenantId: A }, queue.deps);
        expect(first).toMatchObject({ published: 1, heldBack: 0, publishFailed: 0 });
        expect(queue.sent).toEqual([
            {
                jobName: CONSUMER,
                jobId: moduleEventJobId(event.id),
                payload: {
                    tenantId: A,
                    outboxEventId: event.id,
                    entityType: 'Task',
                    entityId: event.entityId,
                    policyRevision: MODULE_POLICY_REVISION,
                },
            },
        ]);
        expect((await rowOf(event.id)).publishedAt).not.toBeNull();

        const second = await dispatchModuleOutbox({ tenantId: A }, queue.deps);
        expect(second.published).toBe(0);
        expect(queue.sent).toHaveLength(1);
    });

    it('two passes at once publish an event once', async () => {
        const event = await seedEvent(A);
        const sent: string[] = [];
        const slow: ModuleOutboxDispatchDeps = {
            isConsumer: async () => true,
            publish: async (_name, _payload, jobId) => {
                await new Promise((r) => setTimeout(r, 200));
                sent.push(jobId);
            },
        };
        const [one, two] = await Promise.all([
            dispatchModuleOutbox({ tenantId: A }, slow),
            dispatchModuleOutbox({ tenantId: A }, slow),
        ]);
        expect(one.published + two.published).toBe(1);
        expect(sent).toEqual([moduleEventJobId(event.id)]);
    });

    it('holds back an event of a workspace switched off for the module, and never publishes it later', async () => {
        const event = await seedEvent(OPTED);
        const queue = fakeQueue();
        const result = await dispatchModuleOutbox({ tenantId: OPTED }, queue.deps);
        expect(result).toMatchObject({ published: 0, heldBack: 1 });
        expect(await rowOf(event.id)).toMatchObject({ publishedAt: null, heldBackCode: 'MODULE_NOT_HELD' });

        // Switched back on: what happened while it was off is not replayed.
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: OPTED } });
        try {
            await dispatchModuleOutbox({ tenantId: OPTED }, queue.deps);
            expect(queue.sent).toEqual([]);
            expect((await rowOf(event.id)).publishedAt).toBeNull();
        } finally {
            await prisma.tenantModuleOptOut.create({ data: { tenantId: OPTED, module: 'CRM' } });
        }
    });

    it('holds back an event no registered job consumes', async () => {
        const event = await seedEvent(A, { jobName: 'crm-nothing-consumes-this' });
        const queue = fakeQueue();
        expect(await dispatchModuleOutbox({ tenantId: A }, queue.deps)).toMatchObject({ published: 0, heldBack: 1 });
        expect((await rowOf(event.id)).heldBackCode).toBe('UNKNOWN_JOB');
    });

    it('leaves an event written under newer rules for a newer dispatcher, and counts it', async () => {
        const event = await seedEvent(A, { policyRevision: MODULE_POLICY_REVISION + 1 });
        const queue = fakeQueue();
        const result = await dispatchModuleOutbox({ tenantId: A }, queue.deps);
        expect(result).toMatchObject({ published: 0, heldBack: 0, deferredNewerPolicy: 1 });
        expect(await rowOf(event.id)).toMatchObject({ publishedAt: null, heldBackAt: null });
    });

    it("publishes a contract's event carrying its name and version", async () => {
        const event = await seedContractEvent(A);
        const queue = fakeQueue();
        expect(await dispatchModuleOutbox({ tenantId: A }, queue.deps)).toMatchObject({ published: 1, deferredNewerContract: 0 });
        expect(queue.sent).toEqual([
            {
                jobName: CONTRACT.jobName,
                jobId: moduleEventJobId(event.id),
                payload: {
                    tenantId: A,
                    outboxEventId: event.id,
                    entityType: CONTRACT.entityType,
                    entityId: event.entityId,
                    policyRevision: MODULE_POLICY_REVISION,
                    eventName: CONTRACT.name,
                    eventVersion: CONTRACT.version,
                },
            },
        ]);
    });

    it('leaves an event of a contract it does not know, or of a newer version, for a newer dispatcher, and counts it', async () => {
        const newer = await seedContractEvent(A, { eventVersion: CONTRACT.version + 1 });
        const unknown = await seedContractEvent(A, { eventName: 'crm.deal.not_declared_here' });
        const queue = fakeQueue();
        const result = await dispatchModuleOutbox({ tenantId: A }, queue.deps);
        expect(result).toMatchObject({ published: 0, heldBack: 0, deferredNewerContract: 2 });
        expect(queue.sent).toEqual([]);
        for (const id of [newer.id, unknown.id]) {
            expect(await rowOf(id)).toMatchObject({ publishedAt: null, heldBackAt: null });
        }
    });

    it('a queue that refuses leaves the event for the next pass', async () => {
        const event = await seedEvent(A);
        const down = fakeQueue(() => true);
        expect(await dispatchModuleOutbox({ tenantId: A }, down.deps)).toMatchObject({ published: 0, publishFailed: 1 });
        expect((await rowOf(event.id)).publishedAt).toBeNull();
        const up = fakeQueue();
        expect(await dispatchModuleOutbox({ tenantId: A }, up.deps)).toMatchObject({ published: 1 });
    });
});

describe('the consumer: an event is applied once', () => {
    it('stamps a published event once, in its own workspace, holding the module', async () => {
        const event = await seedEvent(A);
        const consume = (ctx: RequestContext) => runInTenantContext(ctx, (db) => consumeModuleEventInTx(db, ctx, event.id));

        expect(await consume(ctxOf(A, true))).toBe(false); // not published yet
        await dispatchModuleOutbox({ tenantId: A }, fakeQueue().deps);
        expect(await consume(ctxOf(B, true))).toBe(false); // another workspace
        expect(await consume(ctxOf(A, false))).toBe(false); // the module no longer held
        expect(await consume(ctxOf(A, true))).toBe(true);
        expect(await consume(ctxOf(A, true))).toBe(false); // a retry, a duplicate delivery
        expect((await rowOf(event.id)).consumedAt).not.toBeNull();
    });
});

describe('what is reported, kept and deleted', () => {
    it('reports a published event nobody consumed within the hour', async () => {
        const event = await seedEvent(A);
        await dispatchModuleOutbox({ tenantId: A }, fakeQueue().deps);
        const later = new Date(Date.now() + MODULE_OUTBOX_STALE_AFTER_MS + 60_000);
        const result = await dispatchModuleOutbox({ tenantId: A, now: later }, fakeQueue().deps);
        expect(result.staleUnconsumed).toBe(1);
        expect((await rowOf(event.id)).consumedAt).toBeNull(); // reported, not re-published
    });

    it('deletes consumed events after the retention window and keeps every other', async () => {
        const consumed = await seedEvent(A);
        const heldBack = await seedEvent(OPTED);
        const unconsumed = await seedEvent(A, { jobName: 'crm-fixture-consumer' });
        await dispatchModuleOutbox({ tenantId: A }, fakeQueue().deps);
        await dispatchModuleOutbox({ tenantId: OPTED }, fakeQueue().deps);
        const ctx = ctxOf(A, true);
        await runInTenantContext(ctx, (db) => consumeModuleEventInTx(db, ctx, consumed.id));

        const past = new Date(Date.now() + (MODULE_OUTBOX_RETENTION_DAYS + 1) * 86_400_000);
        for (const t of [A, OPTED]) await dispatchModuleOutbox({ tenantId: t, now: past }, fakeQueue().deps);
        const left = await prisma.moduleOutboxEvent.findMany({ where: { tenantId: { in: TENANTS } }, select: { id: true } });
        expect(left.map((r) => r.id).sort()).toEqual([heldBack.id, unconsumed.id].sort());
    });
});

describe('the database keeps every row one-way', () => {
    it('freezes what an event says and sets each stamp once', async () => {
        const event = await seedEvent(A);
        await expect(
            prisma.moduleOutboxEvent.update({ where: { id: event.id }, data: { entityId: 'another' } }),
        ).rejects.toThrow(/MODULE_OUTBOX_EVENT_FROZEN/);
        const contractEvent = await seedContractEvent(A);
        for (const data of [{ eventName: 'crm.deal.something_else' }, { eventVersion: 2 }]) {
            await expect(prisma.moduleOutboxEvent.update({ where: { id: contractEvent.id }, data })).rejects.toThrow(
                /MODULE_OUTBOX_EVENT_FROZEN/,
            );
        }
        await expect(
            prisma.moduleOutboxEvent.update({ where: { id: event.id }, data: { consumedAt: new Date() } }),
        ).rejects.toThrow(/ModuleOutboxEvent_consumed_after_published/);
        await prisma.moduleOutboxEvent.update({ where: { id: event.id }, data: { publishedAt: new Date() } });
        await expect(
            prisma.moduleOutboxEvent.update({ where: { id: event.id }, data: { publishedAt: new Date(0) } }),
        ).rejects.toThrow(/MODULE_OUTBOX_EVENT_STAMPED/);
        await expect(
            prisma.moduleOutboxEvent.update({
                where: { id: event.id },
                data: { heldBackAt: new Date(), heldBackCode: 'MODULE_NOT_HELD' },
            }),
        ).rejects.toThrow(/ModuleOutboxEvent_one_outcome/);
    });

    it('a held-back event carries its reason, and only then', async () => {
        const event = await seedEvent(A);
        await expect(
            prisma.moduleOutboxEvent.update({ where: { id: event.id }, data: { heldBackAt: new Date() } }),
        ).rejects.toThrow(/ModuleOutboxEvent_held_back_code/);
    });

    it('the application role may not delete an event', async () => {
        const event = await seedEvent(A);
        await expect(
            runInTenantContext(ctxOf(A, true), (db) => db.moduleOutboxEvent.delete({ where: { id: event.id } })),
        ).rejects.toThrow(/permission denied/i);
    });
});
