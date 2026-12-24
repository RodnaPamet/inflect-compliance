/**
 * P13.2 — CRM: HOLDING AND RELEASING DISPATCH AFTER A RESTORE (Inflect
 * Business), against the real database with row-level security live.
 *
 * The rules this part carries: an operator places the hold once, with a
 * manifest of what the lost timeline deleted and suppressed, and every reply
 * still waiting to leave becomes UNKNOWN (`RESTORE_UNCERTAIN`), so the reply
 * outbox never sends it again; while held no CRM event is published and a
 * CRM job pauses; only a sales manager in person reads, checks and releases
 * it; the release runs four checks (deletions, suppressions, provider
 * records, stored objects) and is refused until every one passes; the
 * release hands back the events published and never consumed; and another
 * workspace sees nothing of it.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmChannelConnection, updateCrmChannelConnection } from '@/app-layer/usecases/crm/channel-connections';
import { syncCrmMailbox } from '@/app-layer/usecases/crm/mail-sync';
import { assignCrmMailThread } from '@/app-layer/usecases/crm/mail-threads';
import { queueCrmMailReply, resolveCrmMailReply } from '@/app-layer/usecases/crm/mail-replies';
import { recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { createCrmIntakeForm, publishCrmIntakeForm } from '@/app-layer/usecases/crm/intake-forms';
import { submitCrmIntake } from '@/app-layer/usecases/crm/intake-public';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import { placeCrmRestoreHold, readCrmRestoreHold } from '@/app-layer/usecases/crm/restore-hold';
import { releaseCrmRestoreHold, runCrmRestoreChecks } from '@/app-layer/usecases/crm/restore-checks';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { republishedEventJobId, type ModuleEventToRepublish } from '@/app-layer/automation/module-dispatch-hold';
import { syntheticChannelAdapter } from '@/lib/crm/channels/synthetic';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `crhold-a-${SUITE}`;
const ORG_C = `crhold-c-${SUITE}`;
const T1 = `crhold-t1-${SUITE}`;
const T3 = `crhold-t3-${SUITE}`;
const TENANTS = [T1, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'owner3', string> = { owner: '', manager: '', seller: '', owner3: '' };

async function ctxOf(tenantId: string, userId: string, over: Partial<RequestContext> = {}): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
        ...over,
    });
}

const customer = (name: string) => `${name}@client-${SUITE}.example.test`;
const deskAddress = `desk@sales-${SUITE}.example.test`;

/** Publish the workspace's outbox into a list, as the worker's queue would. */
async function publishOutbox() {
    const queued: Array<{ jobName: string; payload: ModuleEventJobPayload }> = [];
    await dispatchModuleOutbox(
        { tenantId: T1 },
        {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                queued.push({ jobName, payload });
            },
        },
    );
    return queued;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `crhold-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRHOLD ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.moduleDispatchHold.deleteMany(inTenants);
    await prisma.crmMailReply.deleteMany(inTenants);
    await prisma.crmMailMessage.deleteMany(inTenants);
    await prisma.crmMailThread.deleteMany(inTenants);
    await prisma.crmChannelFixtureMessage.deleteMany(inTenants);
    await prisma.crmChannelConnection.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
    await prisma.crmSuppression.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmIntakeSubmission.deleteMany(inTenants);
    await prisma.crmIntakeForm.deleteMany(inTenants);
    await prisma.crmLead.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('a restore hold', () => {
    it('stops CRM until every check passes, and never sends a reply the lost timeline may have sent', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);

        // The restored database: an account the lost timeline deleted, and a
        // reply queued before the backup was taken.
        const gone = await createCrmAccount(seller, { name: 'Restored Synthetic Ltd' });
        const box = await createCrmChannelConnection(manager, {
            kind: 'MAILBOX',
            provider: 'SYNTHETIC',
            connectionLabel: `Restore ${SUITE}`,
            channelAddress: deskAddress,
        });
        await updateCrmChannelConnection(manager, box.id, {
            expectedVersion: box.version,
            assigneeUserIds: [user.manager, user.seller],
            content: true,
            reply: true,
        });
        await prisma.crmChannelFixtureMessage.create({
            data: {
                tenantId: T1,
                connectionId: box.id,
                seq: 1,
                providerMessageId: 'restore-m1',
                providerThreadId: 'restore',
                direction: 'INBOUND',
                fixtureSender: customer('ana'),
                fixtureRecipients: [deskAddress],
                fixtureSubject: 'Запитване',
                fixtureBody: 'Body',
                fixtureSentAt: new Date(Date.UTC(2026, 11, 1, 9, 0)),
            },
        });
        await syncCrmMailbox(manager, box.id);
        const thread = await prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: T1, connectionId: box.id } });
        const taken = await assignCrmMailThread(seller, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller });
        const queued = await queueCrmMailReply(seller, taken.thread.id, { body: 'Ето офертата.', commandId: `r-${SUITE}` });
        // The lost timeline published the reply's event before the backup;
        // its job never ran in the restored world.
        const lost = await publishOutbox();
        expect(lost.map((j) => j.payload.entityId)).toContain(queued.reply.id);

        const manifest = {
            contract: 'crm-restore-manifest/1',
            deleted: { accounts: [gone.id] },
            suppressed: [{ channel: 'EMAIL', contactHash: crmEmailHash(customer('ana')) }],
        };
        const placed = await placeCrmRestoreHold({ tenantSlug: T1, restoredFromAt: new Date(Date.now() - 3_600_000), manifest });
        expect(placed).toMatchObject({ tenantId: T1, repliesMadeUncertain: 1, manifest: { deletedAccounts: 1, suppressed: 1 } });
        expect(await prisma.crmMailReply.findUniqueOrThrow({ where: { id: queued.reply.id } })).toMatchObject({
            status: 'UNKNOWN',
            outcomeCode: 'RESTORE_UNCERTAIN',
            version: 3,
        });
        await expect(
            placeCrmRestoreHold({ tenantSlug: T1, restoredFromAt: new Date(Date.now() - 3_600_000), manifest }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'MODULE_DISPATCH_ALREADY_HELD' } });
        await expect(
            placeCrmRestoreHold({ tenantSlug: T1, restoredFromAt: new Date(Date.now() - 3_600_000), manifest: { ...manifest, extra: 1 } }),
        ).rejects.toMatchObject({ code: 'UNKNOWN_MEMBER' });

        // Held: nothing is published, and the reply's job (already queued by the
        // lost timeline) pauses and sends nothing.
        expect(await publishOutbox()).toEqual([]);
        const event = await prisma.moduleOutboxEvent.findFirstOrThrow({ where: { tenantId: T1, entityId: queued.reply.id } });
        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');
        const paused = await executorRegistry.execute('crm-mail-reply-send', {
            tenantId: T1,
            outboxEventId: event.id,
            entityType: event.entityType,
            entityId: event.entityId,
            policyRevision: event.policyRevision,
        });
        expect(paused).toMatchObject({ success: true, pausedFor: { module: 'CRM', reason: 'DISPATCH_HELD' } });
        expect(send).not.toHaveBeenCalled();

        // Only a sales manager in person reads, checks and releases it; another
        // workspace sees no hold.
        await expect(readCrmRestoreHold(seller)).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_TEAM_MANAGE_REQUIRED' } });
        const key = await ctxOf(T1, user.manager, { apiKeyId: `key-${SUITE}` });
        await expect(runCrmRestoreChecks(key)).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_RESTORE_NEEDS_A_PERSON' } });
        expect(await readCrmRestoreHold(await ctxOf(T3, user.owner3))).toMatchObject({ held: false, hold: null });
        const read = await readCrmRestoreHold(manager);
        expect(read).toMatchObject({ held: true, canRelease: true, hold: { version: 1, lastChecks: null } });

        // The checks find the deleted account, the missing suppression and the
        // unresolved reply; the release is refused and records them.
        const checked = await runCrmRestoreChecks(manager);
        const byKind = Object.fromEntries((checked.hold?.lastChecks ?? []).map((c) => [c.kind, c]));
        expect(byKind.DELETIONS).toMatchObject({ passed: false, codes: ['DELETED_RECORD_PRESENT'], ids: [gone.id] });
        expect(byKind.SUPPRESSIONS).toMatchObject({ passed: false, codes: ['SUPPRESSION_MISSING'] });
        expect(byKind.PROVIDER_RECORDS).toMatchObject({ passed: false, codes: ['REPLY_UNRESOLVED'] });
        expect(byKind.OBJECTS).toMatchObject({ passed: true, codes: [] });
        expect(checked.hold?.version).toBe(2);
        await expect(releaseCrmRestoreHold(manager, { expectedVersion: 1 })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_STALE_VERSION' },
        });
        await expect(releaseCrmRestoreHold(manager, { expectedVersion: 2 })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_RESTORE_CHECKS_FAILED', version: 3 },
        });

        // Reconciled: the deletion applied again, the suppression recorded, the
        // reply's fate read from the mailbox.
        await prisma.crmTimelineEvent.deleteMany({ where: { tenantId: T1, accountId: gone.id } });
        await prisma.crmAccount.delete({ where: { id: gone.id } });
        await recordCrmConsentWithdrawal(manager, { channel: 'EMAIL', value: customer('ana'), purposeKey: '*', code: 'UNSUBSCRIBED' });
        // A form sent in after it does not lift it, so the release below passes.
        const owner = await ctxOf(T1, user.owner);
        const form = await createCrmIntakeForm(owner, { title: `Restore ${SUITE}` });
        const published = await publishCrmIntakeForm(owner, form.id, {
            expectedVersion: form.version,
            definition: {
                fields: [
                    { field: 'personName', required: true },
                    { field: 'email', required: true },
                ],
                consents: [{ key: 'newsletter', channel: 'EMAIL', label: 'Send me news.' }],
                sourceCode: 'website-newsletter',
                assigneeUserIds: [user.seller],
            } as never,
        });
        await submitCrmIntake(published.form.publicId, {
            submissionKey: `sub-${randomUUID()}`,
            formVersion: 1,
            fields: { personName: 'Ana Restored', email: customer('ana') },
            consents: { newsletter: true },
        });
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: T1, contactHash: crmEmailHash(customer('ana'))!, kind: 'GRANTED' } })).toBe(1);
        const unknown = await prisma.crmMailReply.findUniqueOrThrow({ where: { id: queued.reply.id } });
        await resolveCrmMailReply(seller, unknown.id, { expectedVersion: unknown.version, outcome: 'SENT' });

        // The event the lost timeline published was never consumed: handed back.
        const republished: ModuleEventToRepublish[] = [];
        const released = await releaseCrmRestoreHold(manager, { expectedVersion: 3 }, {
            republish: async (events) => {
                republished.push(...events);
                return { queued: events.length, failed: 0 };
            },
        });
        expect(released).toMatchObject({ held: false, canRelease: false, republished: 1, republishFailed: 0, republishTruncated: false });
        expect(republished.map((e) => [e.jobName, e.jobId])).toEqual([
            ['crm-mail-reply-send', republishedEventJobId(event.id, placed.holdId)],
        ]);
        expect(await prisma.moduleDispatchHold.findUniqueOrThrow({ where: { id: placed.holdId } })).toMatchObject({
            releasedByUserId: user.manager,
            republishedEvents: 1,
        });

        // Released: the re-published job runs and sends nothing, because the
        // reply was never QUEUED again.
        const ran = await executorRegistry.execute('crm-mail-reply-send', republished[0].payload);
        expect(ran.success).toBe(true);
        expect(ran.pausedFor).toBeUndefined();
        expect(send).not.toHaveBeenCalled();
        expect(await prisma.crmMailReply.findUniqueOrThrow({ where: { id: queued.reply.id } })).toMatchObject({ status: 'RESOLVED_SENT' });
        await expect(runCrmRestoreChecks(manager)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_RESTORE_NOT_HELD' } });

        const actions = await prisma.auditLog.findMany({
            where: { tenantId: T1, action: { startsWith: 'CRM_RESTORE_' } },
            select: { action: true },
            orderBy: { createdAt: 'asc' },
        });
        expect(actions.map((a) => a.action)).toEqual([
            'CRM_RESTORE_HOLD_PLACED',
            'CRM_RESTORE_CHECKS_RUN',
            'CRM_RESTORE_CHECKS_RUN',
            'CRM_RESTORE_HOLD_RELEASED',
        ]);
    });
});
