/**
 * P08.1 — CRM: MAILBOX AND CALENDAR CONNECTIONS (Inflect Business), against
 * the real database with row-level security live.
 *
 * The rules this part carries: only a manager, a person, connects a team
 * mailbox or a calendar; each starts at its kind's least access, and nothing
 * is written when the provider does not grant it; content, replies (which
 * need content) and calendar writes are each a further opt-in the provider
 * must grant again, while turning one off applies at once; the address and
 * the provider's token are stored encrypted, and one live connection holds
 * an address per kind; the members a connection names are active here and
 * read CRM; a check and a sync result move no version, a manager's change
 * moves it by one; revoking clears the token first, is final, and is
 * reported when the provider cannot release the grant; the database refuses
 * a connection that does not start fresh, a frozen column changed, a version
 * that skips or a revoked connection changed, while admitting the
 * key-rotation re-wrap; and another workspace, or one without CRM, sees and
 * changes nothing.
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
    checkCrmChannelConnection,
    createCrmChannelConnection,
    getCrmChannelConnection,
    listCrmChannelConnections,
    revokeCrmChannelConnection,
    updateCrmChannelConnection,
} from '@/app-layer/usecases/crm/channel-connections';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** Digits only, so no fixture name can spell a word another suite matches on. */
const SUITE = randomUUID().replace(/[^0-9]/g, '').slice(0, 8).padEnd(8, '0');
const ORG_A = `cqchn-a-${SUITE}`;
const ORG_B = `cqchn-b-${SUITE}`;
const ORG_C = `cqchn-c-${SUITE}`;
/** CRM alone (EXPLICIT policy, CRM granted). */
const T1 = `cqchn-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cqchn-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqchn-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'reader' | 'left' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    reader: '',
    left: '',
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
const nextLabel = () => `Пощенска кутия ${SUITE} ${++seq}`;
const nextAddress = (tag = '') => `team${++seq}${tag ? `+${tag}` : ''}@sales-${SUITE}.example.test`;

/** The stored row as the database holds it: ciphertext, not what the client decrypts. */
async function rawRow(id: string): Promise<{ channelAddress: string; grantToken: string | null; channelAddressHash: string; version: number }> {
    const rows = await prisma.$queryRawUnsafe<{ channelAddress: string; grantToken: string | null; channelAddressHash: string; version: number }[]>(
        `SELECT "channelAddress", "grantToken", "channelAddressHash", "version" FROM "CrmChannelConnection" WHERE id = $1`,
        id,
    );
    return rows[0];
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

async function mailbox(manager: RequestContext, tag = '') {
    return createCrmChannelConnection(manager, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: nextAddress(tag) });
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
        const email = `cqchn-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQCHN ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T1, userId: user.left, role: Role.EDITOR, status: 'DEACTIVATED' },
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
    await prisma.crmChannelConnection.deleteMany(inTenants);
    const userIds = Object.values(user);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('connecting a mailbox or a calendar', () => {
    it('is a manager’s, a person’s', async () => {
        const manager = await ctxOf(T1, user.manager);
        for (const who of [await ctxOf(T1, user.seller), await ctxOf(T1, user.reader), { ...manager, apiKeyId: 'key-1' }]) {
            await expect(listCrmChannelConnections(who)).rejects.toMatchObject({ status: 403 });
            await expect(
                createCrmChannelConnection(who, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: nextAddress() }),
            ).rejects.toMatchObject({ status: 403 });
        }
        const denials = await prisma.auditLog.count({ where: { tenantId: T1, action: 'AUTHZ_DENIED', entity: 'CrmChannelConnection' } });
        expect(denials).toBeGreaterThanOrEqual(6);
        const owner = await ctxOf(T1, user.owner);
        const detail = await mailbox(owner);
        expect((await listCrmChannelConnections(manager)).connections.map((c) => c.id)).toContain(detail.id);
    });

    it('starts at the least access, with the address and token encrypted and the address matched by its hash', async () => {
        const manager = await ctxOf(T1, user.manager);
        const typed = `  Sales.Desk${++seq}@Sales-${SUITE}.Example.Test `;
        const address = typed.trim().toLowerCase();
        const detail = await createCrmChannelConnection(manager, {
            kind: 'MAILBOX',
            provider: 'SYNTHETIC',
            connectionLabel: `  ${nextLabel()}  `,
            channelAddress: typed,
        });
        expect(detail).toMatchObject({
            kind: 'MAILBOX',
            provider: 'SYNTHETIC',
            channelAddress: address,
            scopes: ['MAIL_METADATA'],
            content: null,
            reply: null,
            write: null,
            assigneeUserIds: [],
            lastSync: null,
            lastCheck: null,
            syncPaused: null,
            revoked: null,
            version: 1,
            optIns: { content: true, reply: true, write: false },
            can: { edit: true, check: true, revoke: true },
        });
        expect(detail).not.toHaveProperty('grantToken');
        expect(detail.connectionLabel).toBe(detail.connectionLabel.trim());
        const raw = await rawRow(detail.id);
        expect(raw.channelAddress).toMatch(/^v[12]:/);
        expect(raw.grantToken).toMatch(/^v[12]:/);
        expect(raw.channelAddressHash).toBe(hashForLookup(`crm:channel:${address}`));

        const calendar = await createCrmChannelConnection(manager, {
            kind: 'CALENDAR',
            provider: 'SYNTHETIC',
            connectionLabel: nextLabel(),
            channelAddress: address.toUpperCase(),
        });
        expect(calendar).toMatchObject({ kind: 'CALENDAR', scopes: ['CALENDAR_FREEBUSY'], optIns: { content: false, reply: false, write: true } });

        await expect(createCrmChannelConnection(manager, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: address }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_CHANNEL_ALREADY_CONNECTED' } });
        await expect(
            createCrmChannelConnection(manager, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: detail.connectionLabel.toUpperCase(), channelAddress: nextAddress() }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_CHANNEL_LABEL_TAKEN' } });
        for (const bad of ['not an address', '', `${'a'.repeat(250)}@x.test`]) {
            await expect(createCrmChannelConnection(manager, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: bad }))
                .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_ADDRESS_INVALID' } });
        }
        await expect(createCrmChannelConnection(manager, { kind: 'INBOX', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: nextAddress() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_KIND_INVALID' } });
        await expect(createCrmChannelConnection(manager, { kind: 'MAILBOX', provider: 'GMAIL', connectionLabel: nextLabel(), channelAddress: nextAddress() }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_PROVIDER_INVALID' } });
    });

    it('writes nothing when the provider does not grant the least access', async () => {
        const manager = await ctxOf(T1, user.manager);
        const before = await prisma.crmChannelConnection.count({ where: { tenantId: T1 } });
        for (const [tag, failure] of [['refuse', 'REFUSED'], ['unavailable', 'UNAVAILABLE'], ['timeout', 'TIMEOUT']] as const) {
            await expect(mailbox(manager, tag)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_CHANNEL_GRANT_FAILED', failure } });
        }
        // A provider granting less than asked is refused too, and its grant released.
        jest.spyOn(syntheticChannelAdapter, 'authorize').mockResolvedValueOnce({ ok: true, value: { token: 'syn1.e30.x', scopes: [] } });
        const release = jest.spyOn(syntheticChannelAdapter, 'revoke');
        await expect(mailbox(manager)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_CHANNEL_GRANT_FAILED', failure: 'REFUSED' } });
        expect(release).toHaveBeenCalledWith('syn1.e30.x');
        expect(await prisma.crmChannelConnection.count({ where: { tenantId: T1 } })).toBe(before);
    });
});

describe('opting in to more access', () => {
    it('asks the provider again for content and replies, and replies need content', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const token1 = (await rawRow(created.id)).grantToken;

        await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, reply: true }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_REPLY_NEEDS_CONTENT' } });
        await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, write: true }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_OPT_IN_NOT_OFFERED' } });

        const release = jest.spyOn(syntheticChannelAdapter, 'revoke');
        const content = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, content: true });
        expect(content.providerNarrowed).toBeNull();
        expect(content.connection).toMatchObject({ version: 2, scopes: ['MAIL_METADATA', 'MAIL_CONTENT'], content: { byUserId: user.manager } });
        const token2 = (await rawRow(created.id)).grantToken;
        expect(token2).not.toBe(token1);
        expect(release).toHaveBeenCalledTimes(1);

        const replies = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 2, reply: true });
        expect(replies.connection).toMatchObject({ version: 3, scopes: ['MAIL_METADATA', 'MAIL_CONTENT', 'MAIL_SEND'] });

        // Turning content off turns replies off with it.
        const off = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 3, content: false });
        expect(off.providerNarrowed).toBe(true);
        expect(off.connection).toMatchObject({ version: 4, scopes: ['MAIL_METADATA'], content: null, reply: null });

        await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 3, content: true }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION', currentVersion: 4 } });
    });

    it('lets a calendar write events and nothing else', async () => {
        const manager = await ctxOf(T1, user.manager);
        const calendar = await createCrmChannelConnection(manager, { kind: 'CALENDAR', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: nextAddress() });
        for (const field of ['content', 'reply'] as const) {
            await expect(updateCrmChannelConnection(manager, calendar.id, { expectedVersion: 1, [field]: true }))
                .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_OPT_IN_NOT_OFFERED' } });
        }
        const write = await updateCrmChannelConnection(manager, calendar.id, { expectedVersion: 1, write: true });
        expect(write.connection).toMatchObject({ version: 2, scopes: ['CALENDAR_FREEBUSY', 'CALENDAR_EVENTS_WRITE'], write: { byUserId: user.manager } });
    });

    it('refuses an opt-in the provider will not grant, and changes nothing', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const token = (await rawRow(created.id)).grantToken;
        jest.spyOn(syntheticChannelAdapter, 'authorize').mockResolvedValueOnce({ ok: false, failure: 'REFUSED' });
        await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, content: true, connectionLabel: nextLabel() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_CHANNEL_GRANT_FAILED', failure: 'REFUSED' } });
        const after = await getCrmChannelConnection(manager, created.id);
        expect(after).toMatchObject({ version: 1, content: null, connectionLabel: created.connectionLabel });
        expect((await rawRow(created.id)).grantToken).toBe(token);
    });

    it('turns an opt-in off here even when the provider cannot narrow the grant, and says so', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const on = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, content: true });
        const token = (await rawRow(created.id)).grantToken;
        jest.spyOn(syntheticChannelAdapter, 'authorize').mockResolvedValueOnce({ ok: false, failure: 'UNAVAILABLE' });
        const off = await updateCrmChannelConnection(manager, created.id, { expectedVersion: on.connection.version, content: false });
        expect(off.providerNarrowed).toBe(false);
        expect(off.connection).toMatchObject({ scopes: ['MAIL_METADATA'], content: null });
        expect((await rawRow(created.id)).grantToken).toBe(token);
        const audit = await prisma.auditLog.findFirst({
            where: { tenantId: T1, entityId: created.id, action: 'CRM_CHANNEL_CONNECTION_UPDATED' },
            orderBy: { createdAt: 'desc' },
        });
        expect(audit?.detailsJson).toMatchObject({ providerNarrowed: false, changedFields: ['content'] });
    });
});

describe('who sees a mailbox’s shared conversations', () => {
    it('names active members who read CRM, once each and at most fifty', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const named = await updateCrmChannelConnection(manager, created.id, {
            expectedVersion: 1,
            assigneeUserIds: [user.seller, user.manager, user.seller],
        });
        expect(named.connection).toMatchObject({ version: 2, assigneeUserIds: [user.seller, user.manager] });
        for (const outsider of [user.owner3, user.left, 'cl-nobody']) {
            await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 2, assigneeUserIds: [user.seller, outsider] }))
                .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_ASSIGNEE_NOT_ELIGIBLE', userIds: [outsider] } });
        }
        // Nor a newcomer without a seat, where CRM is bought by the seat (#6939). Whoever is named already stays, whatever became of theirs.
        const kept = await withSeatsFor(prisma, T1, 'CRM', [user.manager], async () => {
            await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 2, assigneeUserIds: [user.seller, user.manager, user.owner] }))
                .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_PERSON_WITHOUT_SEAT', field: 'assigneeUserIds' } });
            return updateCrmChannelConnection(manager, created.id, { expectedVersion: 2, assigneeUserIds: [user.manager, user.seller] });
        });
        expect(kept.connection).toMatchObject({ version: 3, assigneeUserIds: [user.manager, user.seller] });
        const many = Array.from({ length: 51 }, (_, i) => `cl-member-${i}`);
        await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 3, assigneeUserIds: many }))
            .rejects.toMatchObject({ status: 400, details: { reason: 'CRM_CHANNEL_ASSIGNEES_TOO_MANY' } });
        // The same list again is no change, and moves no version.
        const same = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 3, assigneeUserIds: [user.manager, user.seller] });
        expect(same.connection.version).toBe(3);
        const cleared = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 3, assigneeUserIds: [] });
        expect(cleared.connection).toMatchObject({ version: 4, assigneeUserIds: [] });
    });
});

describe('pausing and checking', () => {
    it('pauses and resumes synchronisation, a manager’s change', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const paused = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, syncPaused: true });
        expect(paused.connection).toMatchObject({ version: 2, syncPaused: { byUserId: user.manager } });
        const resumed = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 2, syncPaused: false });
        expect(resumed.connection).toMatchObject({ version: 3, syncPaused: null });
    });

    it('records what the grant still allows, and moves no version', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const ok = await checkCrmChannelConnection(manager, created.id);
        expect(ok).toMatchObject({ version: 1, lastCheck: { outcome: 'OK', code: null, byUserId: user.manager } });

        jest.spyOn(syntheticChannelAdapter, 'probe').mockResolvedValueOnce({ ok: false, failure: 'UNAVAILABLE' });
        expect(await checkCrmChannelConnection(manager, created.id)).toMatchObject({ version: 1, lastCheck: { outcome: 'FAILED', code: 'UNAVAILABLE' } });

        jest.spyOn(syntheticChannelAdapter, 'probe').mockResolvedValueOnce({ ok: true, value: { scopes: [] } });
        expect(await checkCrmChannelConnection(manager, created.id)).toMatchObject({ lastCheck: { outcome: 'FAILED', code: 'CRM_CHANNEL_GRANT_NARROWER' } });

        const gone = await mailbox(manager, 'revoked');
        expect(await checkCrmChannelConnection(manager, gone.id)).toMatchObject({ revoked: null, lastCheck: { outcome: 'REVOKED', code: 'GRANT_REVOKED' } });

        // A manager's change after a check still names the same version.
        const renamed = await updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, connectionLabel: nextLabel() });
        expect(renamed.connection.version).toBe(2);
    });
});

describe('revoking', () => {
    it('clears the token first, is final, and is answered as it is when repeated', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const release = jest.spyOn(syntheticChannelAdapter, 'revoke');
        await expect(revokeCrmChannelConnection(manager, created.id, { expectedVersion: 2 }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_STALE_VERSION' } });
        const revoked = await revokeCrmChannelConnection(manager, created.id, { expectedVersion: 1 });
        expect(revoked.providerRevoked).toBe(true);
        expect(release).toHaveBeenCalledTimes(1);
        expect(revoked.connection).toMatchObject({ version: 2, scopes: [], revoked: { byUserId: user.manager }, can: { edit: false, check: false, revoke: false } });
        expect((await rawRow(created.id)).grantToken).toBeNull();

        const again = await revokeCrmChannelConnection(manager, created.id, { expectedVersion: 1 });
        expect(again).toMatchObject({ providerRevoked: null, connection: { version: 2 } });
        expect(release).toHaveBeenCalledTimes(1);
        await expect(updateCrmChannelConnection(manager, created.id, { expectedVersion: 2, connectionLabel: nextLabel() }))
            .rejects.toMatchObject({ status: 409, details: { reason: 'CRM_CHANNEL_CONNECTION_REVOKED' } });
        await expect(checkCrmChannelConnection(manager, created.id)).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_CHANNEL_CONNECTION_REVOKED' } });

        // Revoked is out of the default list, in the full one, and the address may be connected again.
        expect((await listCrmChannelConnections(manager)).connections.map((c) => c.id)).not.toContain(created.id);
        expect((await listCrmChannelConnections(manager, { includeRevoked: true })).connections.map((c) => c.id)).toContain(created.id);
        const reconnected = await createCrmChannelConnection(manager, {
            kind: 'MAILBOX',
            provider: 'SYNTHETIC',
            connectionLabel: created.connectionLabel,
            channelAddress: created.channelAddress,
        });
        expect(reconnected.id).not.toBe(created.id);
    });

    it('is revoked here even when the provider cannot release the grant, and says so', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        jest.spyOn(syntheticChannelAdapter, 'revoke').mockResolvedValueOnce({ ok: false, failure: 'TIMEOUT' });
        const revoked = await revokeCrmChannelConnection(manager, created.id, { expectedVersion: 1 });
        expect(revoked.providerRevoked).toBe(false);
        expect(revoked.connection.revoked).not.toBeNull();
        const failed = await prisma.auditLog.findFirst({ where: { tenantId: T1, entityId: created.id, action: 'CRM_CHANNEL_GRANT_RELEASE_FAILED' } });
        expect(failed?.detailsJson).toMatchObject({ failure: 'TIMEOUT' });
    });

    it('never writes the address or the token into the audit trail', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        await updateCrmChannelConnection(manager, created.id, { expectedVersion: 1, content: true });
        await revokeCrmChannelConnection(manager, created.id, { expectedVersion: 2 });
        const rows = await prisma.auditLog.findMany({ where: { tenantId: T1, entityId: created.id } });
        expect(rows.length).toBeGreaterThanOrEqual(3);
        const text = JSON.stringify(rows);
        expect(text).not.toContain(created.channelAddress);
        expect(text).not.toContain('syn1.');
    });
});

describe('the database', () => {
    it('admits only a fresh connection, at its kind’s shape', async () => {
        const base = {
            id: `cl-raw-${randomUUID()}`,
            hash: hashForLookup(`crm:channel:${nextAddress()}`),
        };
        const insert = (extra: string) =>
            asAppUser(T1, (tx) =>
                tx.$executeRawUnsafe(
                    `INSERT INTO "CrmChannelConnection" ("id","tenantId","kind","provider","connectionLabel","connectionLabelKey","channelAddress","channelAddressHash","grantToken","createdByUserId","updatedAt"${extra ? `,${extra.split('=')[0]}` : ''})
                     VALUES ($1,$2,'MAILBOX','SYNTHETIC','Raw','raw','v2:x',$3,'v2:y',$4,now()${extra ? `,${extra.split('=')[1]}` : ''})`,
                    `${base.id}-${++seq}`,
                    T1,
                    base.hash,
                    user.manager,
                ),
            );
        await expect(insert('"version"=2')).rejects.toThrow(/CRM_CHANNEL_CONNECTION_FRESH/);
        await expect(insert('"contentEnabledAt"=now()')).rejects.toThrow();
        await expect(insert('"lastCheckedAt"=now()')).rejects.toThrow();
        await expect(insert('"writeEnabledAt"=now()')).rejects.toThrow();
        await expect(
            asAppUser(T1, (tx) =>
                tx.$executeRawUnsafe(
                    `INSERT INTO "CrmChannelConnection" ("id","tenantId","kind","provider","connectionLabel","connectionLabelKey","channelAddress","channelAddressHash","grantToken","createdByUserId","updatedAt")
                     VALUES ($1,$2,'MAILBOX','SYNTHETIC','Raw','raw','v2:x',$3,NULL,$4,now())`,
                    `${base.id}-null`,
                    T1,
                    base.hash,
                    user.manager,
                ),
            ),
        ).rejects.toThrow(/CrmChannelConnection_shape/);
    });

    it('freezes kind and address, moves the version for a manager’s change only, and keeps a revoked row revoked', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const run = (sql: string) => asAppUser(T1, (tx) => tx.$executeRawUnsafe(sql, created.id));
        await expect(run(`UPDATE "CrmChannelConnection" SET "kind" = 'CALENDAR', "version" = "version" + 1 WHERE id = $1`)).rejects.toThrow(/FROZEN/);
        await expect(run(`UPDATE "CrmChannelConnection" SET "channelAddressHash" = repeat('a', 64), "version" = "version" + 1 WHERE id = $1`)).rejects.toThrow(/FROZEN/);
        await expect(run(`UPDATE "CrmChannelConnection" SET "connectionLabel" = 'Renamed' WHERE id = $1`)).rejects.toThrow(/VERSION/);
        await expect(run(`UPDATE "CrmChannelConnection" SET "connectionLabel" = 'Renamed', "version" = "version" + 2 WHERE id = $1`)).rejects.toThrow(/VERSION/);
        await expect(run(`UPDATE "CrmChannelConnection" SET "lastSyncAt" = now(), "lastSyncOutcome" = 'OK', "version" = "version" + 1 WHERE id = $1`)).rejects.toThrow(/VERSION/);
        expect(await run(`UPDATE "CrmChannelConnection" SET "lastSyncAt" = now(), "lastSyncOutcome" = 'OK', "syncCursor" = 'c1' WHERE id = $1`)).toBe(1);
        await expect(run(`DELETE FROM "CrmChannelConnection" WHERE id = $1`)).rejects.toThrow(/permission denied/);

        await revokeCrmChannelConnection(manager, created.id, { expectedVersion: 1 });
        await expect(run(`UPDATE "CrmChannelConnection" SET "lastSyncAt" = now(), "lastSyncOutcome" = 'REVOKED' WHERE id = $1`)).rejects.toThrow(/REVOKED/);
        await expect(run(`UPDATE "CrmChannelConnection" SET "grantToken" = 'v2:back', "revokedAt" = NULL, "revokedByUserId" = NULL, "version" = "version" + 1 WHERE id = $1`)).rejects.toThrow(/REVOKED/);
        // The key-rotation sweeps' re-wrap of the encrypted address still passes.
        expect(await run(`UPDATE "CrmChannelConnection" SET "channelAddress" = 'v2:rewrapped' WHERE id = $1`)).toBe(1);
        await expect(run(`UPDATE "CrmChannelConnection" SET "channelAddress" = 'plain' WHERE id = $1`)).rejects.toThrow(/REVOKED/);
    });

    it('holds one live connection per kind and address', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        await expect(
            asAppUser(T1, (tx) =>
                tx.$executeRawUnsafe(
                    `INSERT INTO "CrmChannelConnection" ("id","tenantId","kind","provider","connectionLabel","connectionLabelKey","channelAddress","channelAddressHash","grantToken","createdByUserId","updatedAt")
                     SELECT $1, "tenantId", "kind", "provider", 'Copy', 'copy', "channelAddress", "channelAddressHash", 'v2:z', "createdByUserId", now()
                       FROM "CrmChannelConnection" WHERE id = $2`,
                    `cl-copy-${randomUUID()}`,
                    created.id,
                ),
            ),
        ).rejects.toThrow(/one_live_per_address|unique/i);
    });
});

describe('other workspaces', () => {
    it('another workspace holding CRM reads and changes none of these connections', async () => {
        const manager = await ctxOf(T1, user.manager);
        const created = await mailbox(manager);
        const other = await ctxOf(T3, user.owner3);
        expect((await listCrmChannelConnections(other, { includeRevoked: true })).connections.map((c) => c.id)).not.toContain(created.id);
        await expect(getCrmChannelConnection(other, created.id)).rejects.toMatchObject({ status: 404 });
        await expect(updateCrmChannelConnection(other, created.id, { expectedVersion: 1, content: true })).rejects.toMatchObject({ status: 404 });
        await expect(checkCrmChannelConnection(other, created.id)).rejects.toMatchObject({ status: 404 });
        await expect(revokeCrmChannelConnection(other, created.id, { expectedVersion: 1 })).rejects.toMatchObject({ status: 404 });
        expect(await getCrmChannelConnection(manager, created.id)).toMatchObject({ version: 1, revoked: null, lastCheck: null });
        // Another workspace may connect the same address for itself.
        const theirs = await createCrmChannelConnection(other, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: created.channelAddress });
        expect(theirs.id).not.toBe(created.id);
    });

    it('a workspace without CRM gets the module’s 404', async () => {
        const owner2 = await ctxOf(T2, user.owner2);
        await expect(listCrmChannelConnections(owner2)).rejects.toMatchObject({ status: 404 });
        await expect(
            createCrmChannelConnection(owner2, { kind: 'MAILBOX', provider: 'SYNTHETIC', connectionLabel: nextLabel(), channelAddress: nextAddress() }),
        ).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmChannelConnection.count({ where: { tenantId: T2 } })).toBe(0);
    });
});
