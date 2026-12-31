/**
 * P08.2a — CRM: THE TEAM INBOX (Inflect Business), against the real database
 * with row-level security live, through the synthetic mailbox.
 *
 * The rules this part carries: a mailbox is read into conversations keyed by
 * the connection and the provider's ids, so one message delivered three
 * times is one message, and an expired cursor reads again from the start
 * without a second copy; a revocation, a pause or a grant the provider
 * withdrew stops a synchronisation before it writes; a conversation goes to
 * private review when an address is ambiguous or names a private record, and
 * is shared otherwise, linked to the one person it matched; only the members
 * a mailbox names see its conversations, shared ones only unless they review
 * private mail, never through a key; a member taken off the mailbox is taken
 * off its conversations; bodies are kept only with the content opt-in and
 * removed when it is turned off or the grant revoked, while conversations
 * and links stay; triage commands name the version read and replay when
 * already in effect; a manager's request is applied once by the CRM job; the
 * database refuses a conversation that does not start fresh and any change
 * to a message but removing its body; and another workspace, or one without
 * CRM, sees and changes nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { withSeatsFor } from '../helpers/module-seats';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { syntheticChannelAdapter } from '@/lib/crm/channels/synthetic';
import {
    createCrmChannelConnection,
    revokeCrmChannelConnection,
    updateCrmChannelConnection,
} from '@/app-layer/usecases/crm/channel-connections';
import { syncCrmMailbox } from '@/app-layer/usecases/crm/mail-sync';
import { requestCrmChannelSync } from '@/app-layer/usecases/crm/channel-sync';
import {
    assignCrmMailThread,
    closeCrmMailThread,
    getCrmMailThread,
    linkCrmMailThread,
    listCrmInboxMailboxes,
    listCrmMailThreads,
    reopenCrmMailThread,
    shareCrmMailThread,
    unlinkCrmMailThread,
} from '@/app-layer/usecases/crm/mail-threads';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqmail-a-${SUITE}`;
const ORG_B = `cqmail-b-${SUITE}`;
const ORG_C = `cqmail-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqmail-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqmail-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqmail-t3-${SUITE}`;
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
const nextAddress = (tag = '') => `inbox${++seq}${tag ? `+${tag}` : ''}@sales-${SUITE}.example.test`;
const customer = (name: string) => `${name}@client-${SUITE}.example.test`;

interface Mailbox {
    id: string;
    address: string;
}

/** A mailbox shared with the manager and both sellers, with bodies kept unless told otherwise. */
async function connectMailbox(opts: { content?: boolean; members?: string[]; tag?: string } = {}): Promise<Mailbox> {
    const manager = await ctxOf(T1, user.manager);
    const address = nextAddress(opts.tag);
    const created = await createCrmChannelConnection(manager, {
        kind: 'MAILBOX',
        provider: 'SYNTHETIC',
        connectionLabel: `Входяща поща ${SUITE} ${seq}`,
        channelAddress: address,
    });
    await updateCrmChannelConnection(manager, created.id, {
        expectedVersion: created.version,
        assigneeUserIds: opts.members ?? [user.manager, user.seller, user.seller2],
        ...(opts.content === false ? {} : { content: true }),
    });
    return { id: created.id, address };
}

const places = new Map<string, number>();

interface Delivered {
    id: string;
    thread: string;
    direction?: 'INBOUND' | 'OUTBOUND';
    sender?: string;
    recipients?: string[];
    subject?: string;
    body?: string;
    minute?: number;
}

/** Put messages in the synthetic mailbox, in order. */
async function deliver(box: Mailbox, messages: Delivered[]): Promise<void> {
    for (const m of messages) {
        const place = (places.get(box.id) ?? 0) + 1;
        places.set(box.id, place);
        const inbound = (m.direction ?? 'INBOUND') === 'INBOUND';
        await prisma.crmChannelFixtureMessage.create({
            data: {
                tenantId: T1,
                connectionId: box.id,
                seq: place,
                providerMessageId: m.id,
                providerThreadId: m.thread,
                direction: m.direction ?? 'INBOUND',
                fixtureSender: m.sender ?? (inbound ? customer('someone') : box.address),
                fixtureRecipients: m.recipients ?? (inbound ? [box.address] : [customer('someone')]),
                fixtureSubject: m.subject ?? `Subject ${m.thread}`,
                fixtureBody: m.body ?? `Body of ${m.id}`,
                fixtureSentAt: new Date(Date.UTC(2026, 11, 1, 9, m.minute ?? place)),
            },
        });
    }
}

async function sync(box: Mailbox) {
    return syncCrmMailbox(await ctxOf(T1, user.manager), box.id);
}

async function threadOf(box: Mailbox, providerThreadId: string) {
    return prisma.crmMailThread.findFirstOrThrow({ where: { tenantId: T1, connectionId: box.id, providerThreadId } });
}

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
        const email = `cqmail-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQMAIL ${k}` } })).id;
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
    await prisma.crmMailMessage.deleteMany(inTenants);
    await prisma.crmMailThread.deleteMany(inTenants);
    await prisma.crmChannelFixtureMessage.deleteMany(inTenants);
    await prisma.crmChannelConnection.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccountPerson.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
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

describe('reading a mailbox', () => {
    it('makes one message of three copies of one event, and one conversation of its thread', async () => {
        const box = await connectMailbox();
        await deliver(box, [
            { id: 'evt-1', thread: 'thr-1' },
            { id: 'evt-1', thread: 'thr-1' },
            { id: 'evt-1', thread: 'thr-1' },
        ]);
        const first = await sync(box);
        expect(first).toMatchObject({ outcome: 'SYNCED', messagesRead: 3, messagesAdded: 1, threadsAdded: 1 });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(1);

        // Read again, and delivered a fourth time later: still one.
        expect(await sync(box)).toMatchObject({ outcome: 'SYNCED', messagesAdded: 0 });
        await deliver(box, [{ id: 'evt-1', thread: 'thr-1' }, { id: 'evt-2', thread: 'thr-1' }]);
        expect(await sync(box)).toMatchObject({ outcome: 'SYNCED', messagesAdded: 1, threadsAdded: 0 });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(2);
        const thread = await threadOf(box, 'thr-1');
        expect(thread).toMatchObject({ messageCount: 2, version: 2, visibility: 'SHARED', status: 'OPEN' });
        const lastSync = await prisma.crmChannelConnection.findUniqueOrThrow({
            where: { id: box.id },
            select: { lastSyncOutcome: true, lastSyncCode: true, syncCursor: true },
        });
        expect(lastSync).toEqual({ lastSyncOutcome: 'OK', lastSyncCode: null, syncCursor: 'syn-mail.5' });
    });

    it('reads again from the start when its cursor expired, without a second copy', async () => {
        const box = await connectMailbox();
        await deliver(box, [
            { id: 'exp-1', thread: 'exp' },
            { id: 'exp-2', thread: 'exp' },
        ]);
        expect(await sync(box)).toMatchObject({ outcome: 'SYNCED', messagesAdded: 2 });
        // The provider forgets what it held and keeps receiving.
        await prisma.crmChannelFixtureMessage.deleteMany({ where: { tenantId: T1, connectionId: box.id } });
        await deliver(box, [{ id: 'exp-2', thread: 'exp' }]);
        places.set(box.id, 10);
        await deliver(box, [{ id: 'exp-3', thread: 'exp' }]);
        await prisma.crmChannelFixtureMessage.deleteMany({ where: { tenantId: T1, connectionId: box.id, seq: 3 } });
        const again = await sync(box);
        expect(again).toMatchObject({ outcome: 'SYNCED', restarted: true, messagesAdded: 1 });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(3);
    });

    it('reads a long mailbox in pages and says when more waits', async () => {
        const box = await connectMailbox({ content: false });
        await deliver(
            box,
            Array.from({ length: 1001 }, (_, i) => ({ id: `long-${i}`, thread: `long-${i % 7}`, minute: i % 59 })),
        );
        const first = await sync(box);
        expect(first).toMatchObject({ outcome: 'MORE_TO_READ', pages: 10, messagesAdded: 1000 });
        expect((await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id } })).lastSyncCode).toBe('CRM_MAIL_SYNC_MORE_TO_READ');
        expect(await sync(box)).toMatchObject({ outcome: 'SYNCED', messagesAdded: 1 });
        expect(await prisma.crmMailThread.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(7);
    });

    it('stops before it writes when the grant is revoked during a read', async () => {
        const box = await connectMailbox();
        await deliver(box, [{ id: 'rev-1', thread: 'rev' }]);
        const manager = await ctxOf(T1, user.manager);
        const original = syntheticChannelAdapter.listMail.bind(syntheticChannelAdapter);
        jest.spyOn(syntheticChannelAdapter, 'listMail').mockImplementation(async (token, request, mailbox) => {
            const row = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id }, select: { version: true } });
            await revokeCrmChannelConnection(manager, box.id, { expectedVersion: row.version });
            return original(token, request, mailbox);
        });
        expect(await sync(box)).toMatchObject({ outcome: 'REVOKED', messagesAdded: 0 });
        jest.restoreAllMocks();
        expect(await prisma.crmMailThread.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(0);
        // And a revoked mailbox is never read again.
        expect(await sync(box)).toMatchObject({ outcome: 'REVOKED', pages: 0 });
    });

    it('records a grant the provider withdrew, and reads nothing while paused', async () => {
        const withdrawn = await connectMailbox({ tag: 'revoked' });
        await deliver(withdrawn, [{ id: 'wd-1', thread: 'wd' }]);
        expect(await sync(withdrawn)).toMatchObject({ outcome: 'GRANT_REVOKED', failure: 'GRANT_REVOKED' });
        expect(await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: withdrawn.id } })).toMatchObject({
            lastSyncOutcome: 'REVOKED',
            lastSyncCode: 'GRANT_REVOKED',
            syncFailureCount: 1,
        });

        const box = await connectMailbox();
        await deliver(box, [{ id: 'ps-1', thread: 'ps' }]);
        const manager = await ctxOf(T1, user.manager);
        const row = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id }, select: { version: true } });
        await updateCrmChannelConnection(manager, box.id, { expectedVersion: row.version, syncPaused: true });
        expect(await sync(box)).toMatchObject({ outcome: 'PAUSED', pages: 0 });
        await expect(requestCrmChannelSync(manager, box.id)).rejects.toMatchObject({ status: 409 });
        expect(await prisma.crmMailThread.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(0);
    });

    it('keeps bodies only with the content opt-in, and removes them when it is turned off or the grant revoked', async () => {
        const manager = await ctxOf(T1, user.manager);
        const plain = await connectMailbox({ content: false });
        await deliver(plain, [{ id: 'pl-1', thread: 'pl', body: 'Never kept' }]);
        await sync(plain);
        const plainThread = await threadOf(plain, 'pl');
        expect((await getCrmMailThread(manager, plainThread.id)).messages[0]).toMatchObject({ body: null, bodyRemovedAt: null });

        const box = await connectMailbox();
        await deliver(box, [{ id: 'bd-1', thread: 'bd', body: 'Please quote <b>40 seats</b>' }]);
        await sync(box);
        const thread = await threadOf(box, 'bd');
        const before = await getCrmMailThread(manager, thread.id);
        expect(before.messages[0].body).toBe('Please quote 40 seats');
        // Stored encrypted.
        const raw = await prisma.$queryRawUnsafe<{ messageBody: string }[]>(
            `SELECT "messageBody" FROM "CrmMailMessage" WHERE "threadId" = $1`,
            thread.id,
        );
        expect(raw[0].messageBody).toMatch(/^v[12]:/);

        const row = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id }, select: { version: true } });
        await updateCrmChannelConnection(manager, box.id, { expectedVersion: row.version, content: false });
        const after = await getCrmMailThread(manager, thread.id);
        expect(after.messages[0].body).toBeNull();
        expect(after.messages[0].bodyRemovedAt).not.toBeNull();
        expect(after.messages[0].subject).toBe('Subject bd');

        const revoked = await connectMailbox();
        await deliver(revoked, [{ id: 'rv-1', thread: 'rv' }]);
        await sync(revoked);
        const revokedThread = await threadOf(revoked, 'rv');
        const version = (await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: revoked.id } })).version;
        await revokeCrmChannelConnection(manager, revoked.id, { expectedVersion: version });
        const kept = await getCrmMailThread(manager, revokedThread.id);
        expect(kept).toMatchObject({ connectionRevoked: true, messageCount: 1 });
        expect(kept.messages[0].body).toBeNull();
    });
});

describe('routing', () => {
    it('shares a known customer’s conversation and links the person and their one account', async () => {
        const manager = await ctxOf(T1, user.manager);
        const account = await createCrmAccount(manager, { name: `Acme ${SUITE}` });
        const person = await createCrmPerson(manager, { fullName: 'Ana Petrova', email: customer('ana'), accountId: account.id });
        const box = await connectMailbox();
        await deliver(box, [{ id: 'rt-1', thread: 'rt', sender: customer('ana').toUpperCase() }]);
        await sync(box);
        expect(await threadOf(box, 'rt')).toMatchObject({
            visibility: 'SHARED',
            privateReason: null,
            personId: person.id,
            accountId: account.id,
            linkedByUserId: null,
        });
        expect((await threadOf(box, 'rt')).linkedAt).not.toBeNull();
    });

    it('sends a private record’s or an ambiguous conversation to private review', async () => {
        const manager = await ctxOf(T1, user.manager);
        await createCrmPerson(manager, { fullName: 'Private Contact', email: customer('private'), visibility: 'PRIVATE' });
        const box = await connectMailbox();
        await deliver(box, [
            { id: 'pr-1', thread: 'pr', sender: customer('private') },
            {
                id: 'amb-1',
                thread: 'amb',
                direction: 'OUTBOUND',
                recipients: Array.from({ length: 21 }, (_, i) => customer(`many${i}`)),
            },
        ]);
        await sync(box);
        expect(await threadOf(box, 'pr')).toMatchObject({ visibility: 'PRIVATE', privateReason: 'PRIVATE_RECORD', personId: null });
        expect(await threadOf(box, 'amb')).toMatchObject({ visibility: 'PRIVATE', privateReason: 'AMBIGUOUS_SENDER' });

        // A shared conversation goes back to review when a private address writes into it.
        await deliver(box, [{ id: 'sh-1', thread: 'sh', sender: customer('newcomer') }]);
        await sync(box);
        expect(await threadOf(box, 'sh')).toMatchObject({ visibility: 'SHARED' });
        await deliver(box, [{ id: 'sh-2', thread: 'sh', sender: customer('private') }]);
        await sync(box);
        expect(await threadOf(box, 'sh')).toMatchObject({ visibility: 'PRIVATE', privateReason: 'PRIVATE_RECORD' });
    });
});

describe('who sees a conversation', () => {
    it('is the mailbox’s members, shared ones only unless they review private mail, and never a key', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const outsider = await ctxOf(T1, user.outsider);
        await createCrmPerson(manager, { fullName: 'Hidden Contact', email: customer('hidden'), visibility: 'PRIVATE' });
        const box = await connectMailbox();
        await deliver(box, [
            { id: 'v-1', thread: 'v-shared' },
            { id: 'v-2', thread: 'v-private', sender: customer('hidden') },
        ]);
        await sync(box);
        const shared = await threadOf(box, 'v-shared');
        const priv = await threadOf(box, 'v-private');

        const sellerAll = (await listCrmMailThreads(seller, { view: 'all', connectionId: box.id })).items.map((t) => t.id);
        expect(sellerAll).toEqual([shared.id]);
        await expect(getCrmMailThread(seller, priv.id)).rejects.toMatchObject({ status: 404 });

        const review = (await listCrmMailThreads(manager, { view: 'review', connectionId: box.id })).items.map((t) => t.id);
        expect(review).toEqual([priv.id]);

        expect((await listCrmMailThreads(outsider, { view: 'all', connectionId: box.id })).items).toEqual([]);
        await expect(getCrmMailThread(outsider, shared.id)).rejects.toMatchObject({ status: 404 });
        expect((await listCrmMailThreads({ ...manager, apiKeyId: 'key-1' }, { view: 'all', connectionId: box.id })).items).toEqual([]);

        // The inbox's mailbox filter names the mailboxes that name the reader, and nothing for anybody else.
        expect((await listCrmInboxMailboxes(seller)).map((m) => m.id)).toContain(box.id);
        expect((await listCrmInboxMailboxes(seller)).find((m) => m.id === box.id)).toEqual({ id: box.id, label: expect.any(String), revoked: false });
        expect((await listCrmInboxMailboxes(outsider)).map((m) => m.id)).not.toContain(box.id);
        expect(await listCrmInboxMailboxes({ ...manager, apiKeyId: 'key-1' })).toEqual([]);
    });

    it('takes a member off the mailbox’s conversations when they are taken off the mailbox', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const box = await connectMailbox();
        await deliver(box, [{ id: 'off-1', thread: 'off' }]);
        await sync(box);
        const thread = await threadOf(box, 'off');
        const taken = await assignCrmMailThread(seller, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller });
        expect(taken.thread.assigneeUserId).toBe(user.seller);

        const row = await prisma.crmChannelConnection.findUniqueOrThrow({ where: { id: box.id }, select: { version: true } });
        await updateCrmChannelConnection(manager, box.id, { expectedVersion: row.version, assigneeUserIds: [user.manager] });
        expect(await threadOf(box, 'off')).toMatchObject({ assigneeUserId: null, version: taken.thread.version + 1 });
        expect((await listCrmMailThreads(seller, { view: 'all', connectionId: box.id })).items).toEqual([]);
        await expect(getCrmMailThread(seller, thread.id)).rejects.toMatchObject({ status: 404 });
        await expect(assignCrmMailThread(seller, thread.id, { expectedVersion: thread.version + 2, assigneeUserId: user.seller })).rejects.toMatchObject({
            status: 404,
        });
    });
});

describe('triage', () => {
    it('takes, gives, links, closes and reopens, naming the version read and replaying what is already in effect', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const box = await connectMailbox();
        await deliver(box, [{ id: 'tr-1', thread: 'tr' }]);
        await sync(box);
        let thread = await threadOf(box, 'tr');

        // A seller takes an unassigned conversation; the same take again replays.
        const taken = await assignCrmMailThread(seller, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller });
        expect(taken).toMatchObject({ replayed: false, thread: { assigneeUserId: user.seller, version: thread.version + 1 } });
        expect(await assignCrmMailThread(seller, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller })).toMatchObject({
            replayed: true,
        });
        // A stale version is refused with the latest.
        await expect(closeCrmMailThread(seller, thread.id, { expectedVersion: thread.version })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_STALE_VERSION' },
        });
        thread = await threadOf(box, 'tr');

        // Giving it to somebody else is a manager's, and only to a member who may work it.
        await expect(assignCrmMailThread(seller, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller2 })).rejects.toMatchObject({
            status: 403,
        });
        await expect(assignCrmMailThread(manager, thread.id, { expectedVersion: thread.version, assigneeUserId: user.outsider })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'CRM_MAIL_ASSIGNEE_NOT_ELIGIBLE' },
        });
        // Nor somebody without a seat, where CRM is bought by the seat (#6939).
        await withSeatsFor(prisma, manager.tenantId, 'CRM', [user.manager], () =>
            expect(assignCrmMailThread(manager, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller2 })).rejects.toMatchObject({
                status: 400,
                details: { reason: 'CRM_PERSON_WITHOUT_SEAT', field: 'assigneeUserId' },
            }),
        );
        const given = await assignCrmMailThread(manager, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller2 });
        expect(given.thread.assigneeUserId).toBe(user.seller2);

        const account = await createCrmAccount(manager, { name: `Linked ${SUITE}` });
        const privateAccount = await createCrmAccount(manager, { name: `Private ${SUITE}`, visibility: 'PRIVATE' });
        await expect(
            linkCrmMailThread(manager, thread.id, { expectedVersion: given.thread.version, accountId: privateAccount.id }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_MAIL_THREAD_PRIVATE_RECORD' } });
        await expect(
            linkCrmMailThread(seller, thread.id, { expectedVersion: given.thread.version, accountId: privateAccount.id }),
        ).rejects.toMatchObject({ status: 404 });
        const linked = await linkCrmMailThread(seller, thread.id, { expectedVersion: given.thread.version, accountId: account.id });
        expect(linked.thread).toMatchObject({ account: { id: account.id }, linkedByMember: true });

        const messagesBefore = await prisma.crmMailMessage.findMany({ where: { threadId: thread.id }, orderBy: { id: 'asc' } });
        const unlinked = await unlinkCrmMailThread(seller, thread.id, { expectedVersion: linked.thread.version });
        expect(unlinked.thread).toMatchObject({ account: null, person: null, linkedAt: null });
        // Unlinking leaves the mail as it was.
        expect(await prisma.crmMailMessage.findMany({ where: { threadId: thread.id }, orderBy: { id: 'asc' } })).toEqual(messagesBefore);

        const closed = await closeCrmMailThread(seller, thread.id, { expectedVersion: unlinked.thread.version });
        expect(closed.thread.status).toBe('CLOSED');
        expect((await listCrmMailThreads(seller, { view: 'closed', connectionId: box.id })).items.map((t) => t.id)).toEqual([thread.id]);
        const reopened = await reopenCrmMailThread(seller, thread.id, { expectedVersion: closed.thread.version });
        expect(reopened.thread.status).toBe('OPEN');

        // A customer writing again reopens a closed conversation.
        const closedAgain = await closeCrmMailThread(seller, thread.id, { expectedVersion: reopened.thread.version });
        await deliver(box, [{ id: 'tr-2', thread: 'tr' }]);
        await sync(box);
        expect(await threadOf(box, 'tr')).toMatchObject({ status: 'OPEN', closedAt: null, version: closedAgain.thread.version + 1 });

        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: thread.id }, select: { action: true } });
        expect(audit.map((a) => a.action)).toEqual(
            expect.arrayContaining(['CRM_MAIL_THREAD_ASSIGNED', 'CRM_MAIL_THREAD_LINKED', 'CRM_MAIL_THREAD_UNLINKED', 'CRM_MAIL_THREAD_CLOSED', 'CRM_MAIL_THREAD_REOPENED']),
        );
    });

    it('lets only a reviewer of private mail share a private conversation, and never give it to a seller first', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const box = await connectMailbox();
        await deliver(box, [
            {
                id: 'rv-amb',
                thread: 'rv-amb',
                direction: 'OUTBOUND',
                recipients: Array.from({ length: 25 }, (_, i) => customer(`crowd${i}`)),
            },
        ]);
        await sync(box);
        const thread = await threadOf(box, 'rv-amb');
        await expect(assignCrmMailThread(manager, thread.id, { expectedVersion: thread.version, assigneeUserId: user.seller })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'CRM_MAIL_ASSIGNEE_NOT_ELIGIBLE' },
        });
        await expect(shareCrmMailThread(seller, thread.id, { expectedVersion: thread.version })).rejects.toMatchObject({ status: 404 });
        const shared = await shareCrmMailThread(manager, thread.id, { expectedVersion: thread.version });
        expect(shared.thread).toMatchObject({ visibility: 'SHARED', privateReason: null });
        expect(shared.thread.sharedAt).not.toBeNull();
        expect((await getCrmMailThread(seller, thread.id)).id).toBe(thread.id);
    });
});

describe("CRM's outbox: a requested read is applied once", () => {
    it('joins a second request to the first, runs the job, and does nothing when it is delivered again', async () => {
        const manager = await ctxOf(T1, user.manager);
        const box = await connectMailbox();
        await deliver(box, [{ id: 'job-1', thread: 'job' }]);
        const first = await requestCrmChannelSync(manager, box.id);
        const second = await requestCrmChannelSync(manager, box.id);
        expect(first.requested).toBe(true);
        expect(second.requested).toBe(false);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: T1, entityId: box.id, jobName: 'crm-channel-sync' } })).toBe(1);
        await expect(requestCrmChannelSync(await ctxOf(T1, user.seller), box.id)).rejects.toMatchObject({ status: 403 });

        const queued: Array<{ jobName: string; payload: ModuleEventJobPayload }> = [];
        const deps = {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                queued.push({ jobName, payload });
            },
        };
        await dispatchModuleOutbox({ tenantId: T1 }, deps);
        const ours = queued.filter((q) => q.payload.entityId === box.id);
        expect(ours.map((q) => q.jobName)).toEqual(['crm-channel-sync']);
        const result = await executorRegistry.execute('crm-channel-sync', ours[0].payload);
        expect(result.success).toBe(true);
        expect(result.details).toMatchObject({ outcome: 'SYNCED' });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(1);

        const again = await executorRegistry.execute('crm-channel-sync', ours[0].payload);
        expect(again.details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });
        expect(await prisma.crmMailMessage.count({ where: { tenantId: T1, connectionId: box.id } })).toBe(1);
    });
});

describe('the database', () => {
    it('refuses a conversation that does not start fresh and any change to a message but removing its body', async () => {
        const box = await connectMailbox();
        await deliver(box, [{ id: 'db-1', thread: 'db' }]);
        await sync(box);
        const thread = await threadOf(box, 'db');
        const [message] = await prisma.crmMailMessage.findMany({ where: { threadId: thread.id } });

        await expect(
            prisma.crmMailThread.create({
                data: {
                    tenantId: T1,
                    connectionId: box.id,
                    providerThreadId: `planted-${SUITE}`,
                    visibility: 'SHARED',
                    firstMessageAt: new Date(),
                    lastMessageAt: new Date(),
                    status: 'OPEN',
                    version: 2,
                },
            }),
        ).rejects.toThrow(/CRM_MAIL_THREAD_FRESH/);
        await expect(prisma.crmMailThread.update({ where: { id: thread.id }, data: { providerThreadId: 'moved' } })).rejects.toThrow();
        await expect(prisma.crmMailThread.update({ where: { id: thread.id }, data: { messageCount: 0, version: { increment: 1 } } })).rejects.toThrow();
        await expect(prisma.crmMailMessage.update({ where: { id: message.id }, data: { providerMessageId: 'moved' } })).rejects.toThrow();
        await expect(prisma.crmMailMessage.update({ where: { id: message.id }, data: { sentAt: new Date(0) } })).rejects.toThrow();
        await prisma.$executeRawUnsafe(
            `UPDATE "CrmMailMessage" SET "messageBody" = NULL, "bodyRemovedAt" = now() WHERE id = $1`,
            message.id,
        );
        await expect(
            prisma.$executeRawUnsafe(`UPDATE "CrmMailMessage" SET "bodyRemovedAt" = NULL WHERE id = $1`, message.id),
        ).rejects.toThrow();

        // The application role may neither change nor delete a test mailbox message, nor delete mail.
        await expect(
            asAppUser(T1, (tx) => tx.$executeRawUnsafe(`UPDATE "CrmChannelFixtureMessage" SET "fixtureSubject" = 'x' WHERE "connectionId" = $1`, box.id)),
        ).rejects.toThrow();
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmMailMessage" WHERE id = $1`, message.id))).rejects.toThrow();
        await expect(asAppUser(T1, (tx) => tx.$executeRawUnsafe(`DELETE FROM "CrmMailThread" WHERE id = $1`, thread.id))).rejects.toThrow();
    });
});

describe('another workspace, and one without CRM', () => {
    it('sees and changes none of it', async () => {
        const box = await connectMailbox();
        await deliver(box, [{ id: 'iso-1', thread: 'iso' }]);
        await sync(box);
        const thread = await threadOf(box, 'iso');
        const owner3 = await ctxOf(T3, user.owner3);
        expect((await listCrmMailThreads(owner3, { view: 'all' })).items).toEqual([]);
        await expect(getCrmMailThread(owner3, thread.id)).rejects.toMatchObject({ status: 404 });
        await expect(closeCrmMailThread(owner3, thread.id, { expectedVersion: thread.version })).rejects.toMatchObject({ status: 404 });
        await expect(requestCrmChannelSync(owner3, box.id)).rejects.toMatchObject({ status: 404 });
        // A synchronisation run in another workspace's context reads nothing of A's.
        expect(await syncCrmMailbox(owner3, box.id)).toMatchObject({ outcome: 'NOT_FOUND' });

        const owner2 = await ctxOf(T2, user.owner2);
        await expect(listCrmMailThreads(owner2, { view: 'all' })).rejects.toMatchObject({ status: 404 });
        await expect(getCrmMailThread(owner2, thread.id)).rejects.toMatchObject({ status: 404 });
        expect(await threadOf(box, 'iso')).toMatchObject({ version: thread.version, status: 'OPEN' });
    });
});
