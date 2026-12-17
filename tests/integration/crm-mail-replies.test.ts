/**
 * P08.2 — CRM: REPLYING FROM THE INBOX (Inflect Business), against the real
 * database with row-level security live, through the synthetic mailbox.
 *
 * The rules this part carries: a reply is written by the member working the
 * conversation, or a sales manager, on an open conversation of a mailbox
 * whose reply opt-in is on, to the sender of its latest inbound message and
 * never to an address whose latest consent fact withdraws it; it is queued
 * with its outbox event and sent by the CRM job, once, which asks everything
 * again first (the author, the mailbox, the text, the recipient) and records
 * the attempt before the provider is asked; the provider's answer settles it
 * once, an unknown outcome is never sent again and waits for its author or a
 * manager to record what happened; a queued reply can be cancelled; a bounce
 * is a failed delivery and never a withdrawal; the database refuses a reply
 * that does not start queued and every step out of order; and another
 * workspace, one without CRM, or a key, sees and changes nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { sendSyntheticMail, syntheticChannelAdapter } from '@/lib/crm/channels/synthetic';
import {
    createCrmChannelConnection,
    revokeCrmChannelConnection,
    updateCrmChannelConnection,
} from '@/app-layer/usecases/crm/channel-connections';
import { syncCrmMailbox } from '@/app-layer/usecases/crm/mail-sync';
import { assignCrmMailThread, closeCrmMailThread, getCrmMailThread, reopenCrmMailThread } from '@/app-layer/usecases/crm/mail-threads';
import {
    CRM_MAIL_REPLY_SEND_GRACE_MS,
    cancelCrmMailReply,
    queueCrmMailReply,
    resolveCrmMailReply,
} from '@/app-layer/usecases/crm/mail-replies';
import { readCrmConsentEligibility, recordCrmConsentWithdrawal } from '@/app-layer/usecases/crm/consent';
import { crmEmailHash } from '@/app-layer/usecases/crm/records';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqrep-a-${SUITE}`;
const ORG_B = `cqrep-b-${SUITE}`;
const ORG_C = `cqrep-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqrep-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqrep-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqrep-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'outsider' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    outsider: '',
    owner2: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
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
    });
}

let seq = 0;
const nextAddress = (tag = '') => `desk${++seq}${tag ? `+${tag}` : ''}@sales-${SUITE}.example.test`;
const customer = (name: string) => `${name}@client-${SUITE}.example.test`;
let commands = 0;
const command = () => `reply-${SUITE}-${++commands}`;

interface Mailbox {
    id: string;
    address: string;
}

/** A mailbox shared with the manager and both sellers, keeping bodies, replies on unless told otherwise. */
async function connectMailbox(opts: { reply?: boolean; tag?: string } = {}): Promise<Mailbox> {
    const manager = await ctxOf(T1, user.manager);
    const address = nextAddress(opts.tag);
    const created = await createCrmChannelConnection(manager, {
        kind: 'MAILBOX',
        provider: 'SYNTHETIC',
        connectionLabel: `Отговори ${SUITE} ${seq}`,
        channelAddress: address,
    });
    await updateCrmChannelConnection(manager, created.id, {
        expectedVersion: created.version,
        assigneeUserIds: [user.manager, user.seller, user.seller2],
        content: true,
        reply: opts.reply ?? true,
    });
    return { id: created.id, address };
}

async function versionOf(box: Mailbox): Promise<number> {
    return (await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id }, select: { version: true } })).version;
}

const places = new Map<string, number>();

/** One inbound message from `sender` on `thread` (or an outbound one to them), read into CRM. */
async function conversation(box: Mailbox, thread: string, sender: string, direction: 'INBOUND' | 'OUTBOUND' = 'INBOUND') {
    const place = (places.get(box.id) ?? 0) + 1;
    places.set(box.id, place);
    await prisma.crmChannelFixtureMessage.create({
        data: {
            tenantId: T1,
            connectionId: box.id,
            seq: place,
            providerMessageId: `${thread}-m${place}`,
            providerThreadId: thread,
            direction,
            fixtureSender: direction === 'INBOUND' ? sender : box.address,
            fixtureRecipients: direction === 'INBOUND' ? [box.address] : [sender],
            fixtureSubject: `Запитване ${thread}`,
            fixtureBody: `Body of ${thread}`,
            fixtureSentAt: new Date(Date.UTC(2026, 11, 1, 9, place)),
        },
    });
    await syncCrmMailbox(await ctxOf(T1, user.manager), box.id);
    return prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: T1, connectionId: box.id, providerThreadId: thread } });
}

/** A conversation taken by the seller. */
async function taken(box: Mailbox, thread: string, sender: string) {
    const row = await conversation(box, thread, sender);
    const seller = await ctxOf(T1, user.seller);
    return (await assignCrmMailThread(seller, row.id, { expectedVersion: row.version, assigneeUserId: user.seller })).thread;
}

/** Publish the outbox and run the send job for one reply, as the worker would. */
async function runSend(replyId: string) {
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
    const ours = queued.filter((q) => q.payload.entityId === replyId);
    expect(ours.map((q) => q.jobName)).toEqual(['crm-mail-reply-send']);
    const result = await executorRegistry.execute('crm-mail-reply-send', ours[0].payload);
    return { result, payload: ours[0].payload };
}

const replyRow = (id: string) => prisma.crmMailReply.findUniqueOrThrow({ where: { id } });

/** Run raw SQL as the application role, inside one tenant, so the triggers and RLS both apply. */
async function asAppUser<T>(tenantId: string, fn: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
        await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenantId);
        await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'CRM', true)`);
        return fn(tx);
    });
}

afterEach(() => {
    jest.restoreAllMocks();
});

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_C], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqrep-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQREP ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.outsider, role: Role.EDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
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
    await prisma.crmMailReply.deleteMany(inTenants);
    await prisma.crmMailMessage.deleteMany(inTenants);
    await prisma.crmMailThread.deleteMany(inTenants);
    await prisma.crmChannelFixtureMessage.deleteMany(inTenants);
    await prisma.crmChannelConnection.deleteMany(inTenants);
    await prisma.crmConsentEvent.deleteMany(inTenants);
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

describe('queueing a reply', () => {
    it('queues it for the conversation’s worker and sends it once, with its copy and delivery', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const box = await connectMailbox();
        const thread = await taken(box, 'send', customer('Ana'));
        const key = command();

        const first = await queueCrmMailReply(seller, thread.id, { body: 'Здравейте, ето офертата.', commandId: key });
        expect(first).toMatchObject({
            replayed: false,
            reply: {
                status: 'QUEUED',
                recipient: customer('ana'),
                subject: 'Re: Запитване send',
                body: 'Здравейте, ето офертата.',
                authorUserId: user.seller,
                can: { cancel: true, resolve: false },
            },
        });
        // The same command again answers the first; anything else under it is refused.
        expect(await queueCrmMailReply(seller, thread.id, { body: 'Здравейте, ето офертата.', commandId: key })).toMatchObject({
            replayed: true,
            reply: { id: first.reply.id },
        });
        await expect(queueCrmMailReply(seller, thread.id, { body: 'Друг текст', commandId: key })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_MAIL_REPLY_COMMAND_REUSED' },
        });
        await expect(queueCrmMailReply(seller2, thread.id, { body: 'Здравейте, ето офертата.', commandId: key })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_MAIL_REPLY_COMMAND_REUSED' },
        });
        expect(await prisma.crmMailReply.count({ where: { tenantId: T1, threadId: thread.id } })).toBe(1);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: T1, entityId: first.reply.id, jobName: 'crm-mail-reply-send' } })).toBe(1);
        // Nothing has left CRM yet.
        const detail = await getCrmMailThread(seller, thread.id);
        expect(detail.can.reply).toBe(true);
        expect(detail.replies.map((r) => [r.id, r.status])).toEqual([[first.reply.id, 'QUEUED']]);

        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');
        const { result, payload } = await runSend(first.reply.id);
        expect(result.success).toBe(true);
        expect(result.details).toMatchObject({ outcome: 'SENT' });
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][1]).toMatchObject({ providerThreadId: 'send', recipient: customer('ana'), subject: 'Re: Запитване send' });

        const sent = await replyRow(first.reply.id);
        expect(sent).toMatchObject({ status: 'SENT', outcomeCode: null, deliveryState: 'DELIVERED', version: 3 });
        expect(sent.providerMessageId).toMatch(/^syn-sent\.d\./);
        expect(sent.sendingAt).not.toBeNull();
        const copy = await prisma.crmMailMessage.findUniqueOrThrow({ where: { id: sent.sentMessageId as string } });
        expect(copy).toMatchObject({ threadId: thread.id, direction: 'OUTBOUND', providerMessageId: sent.providerMessageId });
        expect(copy.messageBody).toMatch(/^v2:/);
        const shown = await getCrmMailThread(seller, thread.id);
        expect(shown.messages.find((m) => m.id === copy.id)).toMatchObject({ direction: 'OUTBOUND', body: 'Здравейте, ето офертата.' });
        expect(shown.replies[0]).toMatchObject({ status: 'SENT', deliveryState: 'DELIVERED', can: { cancel: false, resolve: false } });
        expect(await prisma.crmMailThread.findUniqueOrThrow({ where: { id: thread.id } })).toMatchObject({ messageCount: 2 });

        // Delivered again: nothing more is sent.
        const again = await executorRegistry.execute('crm-mail-reply-send', payload);
        expect(again.details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });
        expect(send).toHaveBeenCalledTimes(1);
        // A synchronisation that later reads the provider's copy adds no second one.
        await prisma.crmChannelFixtureMessage.create({
            data: {
                tenantId: T1,
                connectionId: box.id,
                seq: (places.get(box.id) ?? 0) + 1,
                providerMessageId: sent.providerMessageId as string,
                providerThreadId: 'send',
                direction: 'OUTBOUND',
                fixtureSender: box.address,
                fixtureRecipients: [customer('ana')],
                fixtureSubject: 'Re: Запитване send',
                fixtureBody: 'Здравейте, ето офертата.',
                fixtureSentAt: new Date(),
            },
        });
        places.set(box.id, (places.get(box.id) ?? 0) + 1);
        await syncCrmMailbox(await ctxOf(T1, user.manager), box.id);
        expect(await prisma.crmMailMessage.count({ where: { tenantId: T1, threadId: thread.id, direction: 'OUTBOUND' } })).toBe(1);

        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: first.reply.id }, select: { action: true } });
        expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['CRM_MAIL_REPLY_QUEUED', 'CRM_MAIL_REPLY_SETTLED']));
        expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: first.reply.id } }))).not.toContain('офертата');
    });

    it('refuses a reply from somebody not working the conversation, on a closed one, without the opt-in, or to an address that withdrew', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const outsider = await ctxOf(T1, user.outsider);
        const box = await connectMailbox();
        const open = await conversation(box, 'who', customer('bob'));

        await expect(queueCrmMailReply(seller, open.id, { body: 'Hi', commandId: command() })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'CRM_MAIL_REPLY_NOT_ASSIGNEE' },
        });
        expect((await getCrmMailThread(seller, open.id)).can.reply).toBe(false);
        await expect(queueCrmMailReply(outsider, open.id, { body: 'Hi', commandId: command() })).rejects.toMatchObject({ status: 404 });
        await expect(queueCrmMailReply({ ...manager, apiKeyId: 'key-1' }, open.id, { body: 'Hi', commandId: command() })).rejects.toMatchObject({
            status: 404,
        });
        // A sales manager may answer an unassigned conversation.
        expect((await queueCrmMailReply(manager, open.id, { body: 'Hi', commandId: command() })).reply.status).toBe('QUEUED');

        const mine = await taken(box, 'closed', customer('cid'));
        const closed = await closeCrmMailThread(seller, mine.id, { expectedVersion: mine.version });
        await expect(queueCrmMailReply(seller, mine.id, { body: 'Hi', commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_MAIL_THREAD_CLOSED' },
        });
        await reopenCrmMailThread(seller, mine.id, { expectedVersion: closed.thread.version });

        for (const [body, reason] of [
            ['', 'CRM_FIELD_REQUIRED'],
            ['<b></b>', 'CRM_FIELD_REQUIRED'],
            ['x'.repeat(20_001), 'CRM_FIELD_TOO_LONG'],
        ] as const) {
            await expect(queueCrmMailReply(seller, mine.id, { body, commandId: command() })).rejects.toMatchObject({ status: 400, details: { reason } });
        }
        await expect(queueCrmMailReply(seller, mine.id, { body: 'Hi', commandId: 'short' })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'CRM_COMMAND_ID_INVALID' },
        });

        // Only an address withdrawn from replies, or from everything, is refused.
        await recordCrmConsentWithdrawal(seller, { channel: 'EMAIL', value: customer('cid'), purposeKey: 'newsletter', code: 'UNSUBSCRIBED' });
        expect((await queueCrmMailReply(seller, mine.id, { body: 'Still fine', commandId: command() })).reply.status).toBe('QUEUED');
        await recordCrmConsentWithdrawal(seller, { channel: 'EMAIL', value: customer('CID'), purposeKey: 'mail_reply', code: 'PROSPECT_REQUEST' });
        await expect(queueCrmMailReply(seller, mine.id, { body: 'Hi again', commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_MAIL_RECIPIENT_SUPPRESSED' },
        });

        // A conversation CRM wrote first has nobody to answer.
        const outgoing = await conversation(box, 'outgoing', customer('dee'), 'OUTBOUND');
        const outTaken = await assignCrmMailThread(seller, outgoing.id, { expectedVersion: outgoing.version, assigneeUserId: user.seller });
        await expect(queueCrmMailReply(seller, outTaken.thread.id, { body: 'Hi', commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_MAIL_REPLY_NO_RECIPIENT' },
        });

        // A mailbox without the reply opt-in sends nothing.
        const quiet = await connectMailbox({ reply: false });
        const quietThread = await taken(quiet, 'quiet', customer('eli'));
        expect((await getCrmMailThread(seller, quietThread.id)).can.reply).toBe(false);
        await expect(queueCrmMailReply(seller, quietThread.id, { body: 'Hi', commandId: command() })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_MAIL_REPLY_NOT_ENABLED' },
        });
    });
});

describe('sending asks everything again', () => {
    it('refuses a recipient who withdrew, an author no longer working it, a paused or narrowed mailbox, and a revoked one', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');
        const box = await connectMailbox();

        // The recipient withdrew from everything after the reply was written.
        const a = await taken(box, 'later-out', customer('fia'));
        const toFia = await queueCrmMailReply(seller, a.id, { body: 'One', commandId: command() });
        await recordCrmConsentWithdrawal(manager, { channel: 'EMAIL', value: customer('fia'), purposeKey: '*', code: 'COMPLAINT' });
        const suppressed = await runSend(toFia.reply.id);
        expect(suppressed.result).toMatchObject({ success: true, details: { outcome: 'SUPPRESSED' } });
        expect(await replyRow(toFia.reply.id)).toMatchObject({ status: 'SUPPRESSED', outcomeCode: 'RECIPIENT_SUPPRESSED', sendingAt: null });

        // The conversation was given to somebody else.
        const b = await taken(box, 'given', customer('gil'));
        const byGone = await queueCrmMailReply(seller, b.id, { body: 'Two', commandId: command() });
        await assignCrmMailThread(manager, b.id, { expectedVersion: b.version, assigneeUserId: user.seller2 });
        expect((await runSend(byGone.reply.id)).result).toMatchObject({ success: true, details: { outcome: 'REFUSED' } });
        expect(await replyRow(byGone.reply.id)).toMatchObject({ status: 'FAILED', outcomeCode: 'AUTHOR_NOT_ALLOWED', sendingAt: null });

        // The mailbox was paused.
        const c = await taken(box, 'paused', customer('hal'));
        const whilePaused = await queueCrmMailReply(seller, c.id, { body: 'Three', commandId: command() });
        await updateCrmChannelConnection(manager, box.id, { expectedVersion: await versionOf(box), syncPaused: true });
        expect((await runSend(whilePaused.reply.id)).result.details).toMatchObject({ outcome: 'REFUSED' });
        expect(await replyRow(whilePaused.reply.id)).toMatchObject({ status: 'FAILED', outcomeCode: 'CONNECTION_PAUSED' });
        await updateCrmChannelConnection(manager, box.id, { expectedVersion: await versionOf(box), syncPaused: false });

        // Content was turned off: the reply's text went with it, and it is not sent.
        const d = await taken(box, 'narrowed', customer('ivy'));
        const narrowed = await queueCrmMailReply(seller, d.id, { body: 'Four', commandId: command() });
        await updateCrmChannelConnection(manager, box.id, { expectedVersion: await versionOf(box), content: false });
        const removed = await replyRow(narrowed.reply.id);
        expect(removed.replyBody).toBeNull();
        expect(removed.bodyRemovedAt).not.toBeNull();
        expect((await runSend(narrowed.reply.id)).result.details).toMatchObject({ outcome: 'REFUSED' });
        expect(await replyRow(narrowed.reply.id)).toMatchObject({ status: 'FAILED', outcomeCode: 'SENDING_NOT_GRANTED' });

        // The mailbox was revoked.
        const other = await connectMailbox();
        const e = await taken(other, 'revoked', customer('jon'));
        const beforeRevoke = await queueCrmMailReply(seller, e.id, { body: 'Five', commandId: command() });
        await revokeCrmChannelConnection(manager, other.id, { expectedVersion: await versionOf(other) });
        expect((await runSend(beforeRevoke.reply.id)).result.details).toMatchObject({ outcome: 'REFUSED' });
        expect(await replyRow(beforeRevoke.reply.id)).toMatchObject({ status: 'FAILED', outcomeCode: 'CONNECTION_REVOKED', replyBody: null });

        expect(send).not.toHaveBeenCalled();
    });
});

describe('an outcome nobody knows', () => {
    it('is never sent again, and its author or a manager records what happened', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const box = await connectMailbox();
        const thread = await taken(box, 'timeout', customer('kim+timeout'));
        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');

        const timedOut = await queueCrmMailReply(seller, thread.id, { body: 'Maybe sent', commandId: command() });
        const run = await runSend(timedOut.reply.id);
        expect(run.result).toMatchObject({ success: false, noRetry: true, details: { outcome: 'UNKNOWN' } });
        const unknown = await replyRow(timedOut.reply.id);
        expect(unknown).toMatchObject({ status: 'UNKNOWN', outcomeCode: 'TIMEOUT' });
        expect(unknown.sendingAt).not.toBeNull();
        expect((await executorRegistry.execute('crm-mail-reply-send', run.payload)).details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });
        expect(send).toHaveBeenCalledTimes(1);

        const shown = (await getCrmMailThread(seller, thread.id)).replies.find((r) => r.id === timedOut.reply.id);
        expect(shown).toMatchObject({ status: 'UNKNOWN', can: { cancel: false, resolve: true } });
        await expect(
            resolveCrmMailReply(seller2, timedOut.reply.id, { expectedVersion: unknown.version, outcome: 'SENT' }),
        ).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_MAIL_REPLY_NOT_YOURS' } });
        await expect(
            resolveCrmMailReply(manager, timedOut.reply.id, { expectedVersion: unknown.version - 1, outcome: 'SENT' }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        await expect(resolveCrmMailReply(manager, timedOut.reply.id, { expectedVersion: unknown.version, outcome: 'maybe' })).rejects.toMatchObject({
            status: 400,
        });
        const resolved = await resolveCrmMailReply(manager, timedOut.reply.id, { expectedVersion: unknown.version, outcome: 'SENT' });
        expect(resolved).toMatchObject({ replayed: false, reply: { status: 'RESOLVED_SENT', outcomeCode: 'TIMEOUT', resolvedByUserId: user.manager } });
        expect((await resolveCrmMailReply(manager, timedOut.reply.id, { expectedVersion: unknown.version, outcome: 'SENT' })).replayed).toBe(true);

        // A run that claimed a reply and stopped leaves it sending: after the
        // grace it reads unknown, the queued event sends nothing, and its
        // author records the outcome.
        const left = await queueCrmMailReply(seller, thread.id, { body: 'Left sending', commandId: command() });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
            await tx.$executeRawUnsafe(
                `UPDATE "CrmMailReply" SET "status" = 'SENDING', "sendingAt" = $2, "version" = 2 WHERE "id" = $1`,
                left.reply.id,
                new Date(Date.now() - CRM_MAIL_REPLY_SEND_GRACE_MS - 60_000),
            );
        });
        expect((await runSend(left.reply.id)).result.details).toMatchObject({ outcome: 'NOT_QUEUED' });
        expect(send).toHaveBeenCalledTimes(1);
        const stalled = (await getCrmMailThread(seller, thread.id)).replies.find((r) => r.id === left.reply.id);
        expect(stalled).toMatchObject({ status: 'UNKNOWN', outcomeCode: 'STALLED', can: { resolve: true } });
        const notSent = await resolveCrmMailReply(seller, left.reply.id, { expectedVersion: 2, outcome: 'NOT_SENT' });
        expect(notSent.reply).toMatchObject({ status: 'RESOLVED_NOT_SENT', outcomeCode: 'STALLED', version: 4 });

        // A reply with a known outcome has nothing to resolve.
        const fine = await taken(box, 'fine', customer('lou'));
        const sent = await queueCrmMailReply(seller, fine.id, { body: 'Sent', commandId: command() });
        await runSend(sent.reply.id);
        await expect(
            resolveCrmMailReply(seller, sent.reply.id, { expectedVersion: (await replyRow(sent.reply.id)).version, outcome: 'NOT_SENT' }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_MAIL_REPLY_NOT_UNKNOWN' } });
    });
});

describe('cancelling', () => {
    it('stops a queued reply, and is refused once it is being sent', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const box = await connectMailbox();
        const thread = await taken(box, 'cancel', customer('max'));
        const send = jest.spyOn(syntheticChannelAdapter, 'sendMail');

        const queued = await queueCrmMailReply(seller, thread.id, { body: 'Never mind', commandId: command() });
        await expect(cancelCrmMailReply(seller2, queued.reply.id, { expectedVersion: 1 })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'CRM_MAIL_REPLY_NOT_YOURS' },
        });
        const cancelled = await cancelCrmMailReply(seller, queued.reply.id, { expectedVersion: 1 });
        expect(cancelled.reply).toMatchObject({ status: 'CANCELLED', cancelledByUserId: user.seller, version: 2 });
        expect((await cancelCrmMailReply(seller, queued.reply.id, { expectedVersion: 1 })).replayed).toBe(true);
        expect((await runSend(queued.reply.id)).result.details).toMatchObject({ outcome: 'NOT_QUEUED' });
        expect(send).not.toHaveBeenCalled();

        // While the provider is being asked, the reply is no longer waiting.
        const racing = await queueCrmMailReply(seller, thread.id, { body: 'Racing', commandId: command() });
        send.mockImplementation(async (token, reply) => {
            await expect(cancelCrmMailReply(seller, racing.reply.id, { expectedVersion: 1 })).rejects.toMatchObject({
                status: 409,
                details: { reason: 'CRM_MAIL_REPLY_NOT_QUEUED' },
            });
            return sendSyntheticMail(token, reply);
        });
        expect((await runSend(racing.reply.id)).result.details).toMatchObject({ outcome: 'SENT' });
        expect(await replyRow(racing.reply.id)).toMatchObject({ status: 'SENT' });
    });
});

describe('the provider’s answer and delivery', () => {
    it('fails a refused send, and records a bounce as a failed delivery, never as a withdrawal', async () => {
        const seller = await ctxOf(T1, user.seller);
        const box = await connectMailbox();

        const refusedThread = await taken(box, 'refused', customer('ned+refuse'));
        const refused = await queueCrmMailReply(seller, refusedThread.id, { body: 'No', commandId: command() });
        expect((await runSend(refused.reply.id)).result).toMatchObject({ success: false, noRetry: true, details: { outcome: 'FAILED' } });
        const failedRow = await replyRow(refused.reply.id);
        expect(failedRow).toMatchObject({ status: 'FAILED', outcomeCode: 'PROVIDER_REFUSED' });
        expect(failedRow.sendingAt).not.toBeNull();

        const bounceThread = await taken(box, 'bounce', customer('oli+bounce'));
        const bounced = await queueCrmMailReply(seller, bounceThread.id, { body: 'Bounce', commandId: command() });
        expect((await runSend(bounced.reply.id)).result.details).toMatchObject({ outcome: 'SENT' });
        expect(await replyRow(bounced.reply.id)).toMatchObject({ status: 'SENT', deliveryState: 'FAILED' });
        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: bounced.reply.id }, select: { action: true } });
        expect(audit.map((a) => a.action)).toContain('CRM_MAIL_REPLY_DELIVERY_FAILED');
        expect(await prisma.crmConsentEvent.count({ where: { tenantId: T1, contactHash: crmEmailHash(customer('oli+bounce')) as string } })).toBe(0);
        expect(
            await readCrmConsentEligibility(seller, { channel: 'EMAIL', value: customer('oli+bounce'), purposeKey: 'mail_reply' }),
        ).toMatchObject({ reason: 'NO_CONSENT_RECORDED' });

        // A delivery still pending is asked again with the next synchronisation.
        const deferredThread = await taken(box, 'deferred', customer('pat+deferred'));
        const deferred = await queueCrmMailReply(seller, deferredThread.id, { body: 'Later', commandId: command() });
        await runSend(deferred.reply.id);
        const pending = await replyRow(deferred.reply.id);
        expect(pending).toMatchObject({ status: 'SENT', deliveryState: 'PENDING' });
        await syncCrmMailbox(await ctxOf(T1, user.manager), box.id);
        const checked = await replyRow(deferred.reply.id);
        expect(checked).toMatchObject({ deliveryState: 'PENDING', version: pending.version });
        expect(checked.deliveryCheckedAt).not.toBeNull();
    });
});

describe('the database', () => {
    it('refuses a reply that does not start queued, and every step out of order', async () => {
        const seller = await ctxOf(T1, user.seller);
        const box = await connectMailbox();
        const thread = await taken(box, 'db', customer('quinn'));
        const queued = await queueCrmMailReply(seller, thread.id, { body: 'Guarded', commandId: command() });
        const row = await replyRow(queued.reply.id);
        const [inbound] = await prisma.crmMailMessage.findMany({ where: { threadId: thread.id, direction: 'INBOUND' } });

        const fresh = {
            tenantId: T1,
            connectionId: box.id,
            threadId: thread.id,
            inReplyToMessageId: inbound.id,
            authorUserId: user.seller,
            commandFingerprint: 'a'.repeat(64),
            replyRecipient: customer('quinn'),
            replyRecipientHash: 'b'.repeat(64),
            replySubject: 'Re: x',
            replyBody: 'planted',
        };
        await expect(prisma.crmMailReply.create({ data: { ...fresh, commandId: command(), status: 'SENT' } })).rejects.toThrow(/CRM_MAIL_REPLY_FRESH/);
        const otherBox = await connectMailbox();
        await expect(prisma.crmMailReply.create({ data: { ...fresh, commandId: command(), connectionId: otherBox.id } })).rejects.toThrow(
            /CRM_MAIL_REPLY_CONNECTION/,
        );
        // Written as plain text, so it cannot pass for a key rotation's re-wrap.
        await expect(
            prisma.$executeRawUnsafe(`UPDATE "CrmMailReply" SET "replyRecipient" = $2 WHERE id = $1`, row.id, customer('mallory')),
        ).rejects.toThrow(/CRM_MAIL_REPLY_FROZEN/);
        await expect(prisma.$executeRawUnsafe(`UPDATE "CrmMailReply" SET "replyBody" = 'changed' WHERE id = $1`, row.id)).rejects.toThrow(
            /CRM_MAIL_REPLY_FROZEN/,
        );
        await expect(
            prisma.crmMailReply.update({ where: { id: row.id }, data: { status: 'RESOLVED_SENT', outcomeCode: 'TIMEOUT', sendingAt: new Date(), settledAt: new Date(), resolvedAt: new Date(), resolvedByUserId: user.seller, version: { increment: 1 } } }),
        ).rejects.toThrow(/CRM_MAIL_REPLY_STEP/);
        await expect(
            prisma.crmMailReply.update({ where: { id: row.id }, data: { status: 'SENDING', sendingAt: new Date(), version: { increment: 2 } } }),
        ).rejects.toThrow(/CRM_MAIL_REPLY_STEP/);
        await expect(
            prisma.crmMailReply.update({ where: { id: row.id }, data: { authorUserId: user.manager, version: { increment: 1 }, status: 'CANCELLED', cancelledByUserId: user.seller, settledAt: new Date() } }),
        ).rejects.toThrow(/CRM_MAIL_REPLY_FROZEN/);

        // A delivery moves once from pending; the application role deletes nothing.
        await runSend(queued.reply.id);
        const sent = await replyRow(queued.reply.id);
        expect(sent.deliveryState).toBe('DELIVERED');
        await expect(
            prisma.crmMailReply.update({ where: { id: row.id }, data: { deliveryState: 'PENDING', deliveryCheckedAt: new Date() } }),
        ).rejects.toThrow(/CRM_MAIL_REPLY_STEP/);
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmMailReply" WHERE id = $1`, row.id))).rejects.toThrow();
    });
});

describe('another workspace, one without CRM, and a key', () => {
    it('see and change none of it', async () => {
        const seller = await ctxOf(T1, user.seller);
        const box = await connectMailbox();
        const thread = await taken(box, 'iso', customer('rae'));
        const queued = await queueCrmMailReply(seller, thread.id, { body: 'Mine', commandId: command() });

        const owner3 = await ctxOf(T3, user.owner3);
        await expect(queueCrmMailReply(owner3, thread.id, { body: 'Theirs', commandId: command() })).rejects.toMatchObject({ status: 404 });
        await expect(cancelCrmMailReply(owner3, queued.reply.id, { expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
        await expect(resolveCrmMailReply(owner3, queued.reply.id, { expectedVersion: 1, outcome: 'SENT' })).rejects.toMatchObject({ status: 404 });
        const owner2 = await ctxOf(T2, user.owner2);
        await expect(queueCrmMailReply(owner2, thread.id, { body: 'Theirs', commandId: command() })).rejects.toMatchObject({ status: 404 });
        await expect(cancelCrmMailReply(owner2, queued.reply.id, { expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
        await expect(cancelCrmMailReply({ ...seller, apiKeyId: 'key-1' }, queued.reply.id, { expectedVersion: 1 })).rejects.toMatchObject({
            status: 404,
        });
        expect(await replyRow(queued.reply.id)).toMatchObject({ status: 'QUEUED', version: 1 });
        expect(await asAppUser(T3, (tx) => tx.crmMailReply.count({ where: { id: queued.reply.id } }))).toBe(0);
    });
});
