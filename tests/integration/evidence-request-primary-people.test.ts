/**
 * Infleqt Audit 4Ui (#6452) against a real database: a primary owner among a
 * request's requesters and a primary requestee among its requestees (owner
 * decisions 132-135).
 *
 *   - always one while a side has anybody, the first person by default (133):
 *     the creator is the primary owner, the first person asked the primary
 *     requestee, unless the form chooses another;
 *   - the chosen primary must be on that side;
 *   - removing the primary makes the next person in order primary;
 *   - only the firm moves it (134), through the request's own edit; a Client
 *     cannot, and a client manager adding colleagues leaves it as it was;
 *   - the client sees both primaries (135);
 *   - copying forward keeps the prior primaries while they are still on;
 *   - the database holds the rule for every writer: a row added to a side
 *     with no primary becomes it, deleting the primary promotes the next, a
 *     change that leaves a side without one is refused at commit, and a
 *     second primary is refused at once.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    getEvidenceRequest,
    openEvidenceRequests,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { addClientRequestColleagues, getClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const ORG = 'req-primary-firm';
const A = 'req-primary-a';
const EMAIL = '@req-primary-it.test';
const KEYS = ['lead', 'senior', 'junior', 'alice', 'bob', 'carol'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let nextAuditId = '';

async function clear() {
    await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
    await prisma.notification.deleteMany({ where: { tenantId: A } });
    await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: A } });
    await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: A } });
    await prisma.audit.deleteMany({ where: { tenantId: A } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
    await deleteAuditRowsForTenants(prisma, [A]);
    await prisma.tenant.deleteMany({ where: { id: A } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, role: Role, clientLevel?: 'MANAGER' | 'CONTRIBUTOR') {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId: A,
        tenantSlug: A,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

/** Each side's primary by name, and the side in the order the page shows it. */
async function sides(requestId: string) {
    const r = await getEvidenceRequest(ctx.lead, requestId);
    const nameOf = (id: string) => KEYS.find((k) => people[k] === id);
    return {
        owner: nameOf(r.requesters.find((p) => p.primary)?.id ?? ''),
        requestee: nameOf(r.requestees.find((p) => p.primary)?.id ?? ''),
        requesters: r.requesters.map((p) => nameOf(p.id)),
        requestees: r.requestees.map((p) => nameOf(p.id)),
    };
}

beforeAll(async () => {
    await clear();
    // An audit firm's client workspace: requests are asked of its Clients.
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await member('lead', Role.AUDITOR);
    await member('senior', Role.AUDITOR);
    await member('junior', Role.AUDITOR);
    await member('alice', Role.CLIENT, 'MANAGER');
    await member('bob', Role.CLIENT, 'CONTRIBUTOR');
    await member('carol', Role.CLIENT, 'CONTRIBUTOR');
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    nextAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2027 audit', status: 'PLANNED' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('one primary a side, the first by default (decision 133)', () => {
    it('the creator is the primary owner and the first person asked the primary requestee', async () => {
        const r = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Bank confirmations',
            requesterIds: [people.senior],
            requesteeIds: [people.bob, people.alice],
        });
        expect(await sides(r.id)).toMatchObject({ owner: 'lead', requestee: 'bob' });
    });

    it('the form chooses another, which the page then lists first', async () => {
        const r = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Stock count',
            requesterIds: [people.senior, people.junior],
            requesteeIds: [people.bob, people.alice],
            primaryRequesterId: people.senior,
            primaryRequesteeId: people.alice,
        });
        expect(await sides(r.id)).toEqual({
            owner: 'senior',
            requestee: 'alice',
            requesters: ['senior', 'lead', 'junior'],
            requestees: ['alice', 'bob'],
        });
    });

    it('refuses a primary who is not on that side', async () => {
        await expect(
            createEvidenceRequest(ctx.lead, {
                auditId,
                title: 'Not on the side',
                requesteeIds: [people.bob],
                primaryRequesteeId: people.alice,
            }),
        ).rejects.toMatchObject({ status: 400, details: { reason: 'PRIMARY_NOT_ON_REQUEST' } });
        // A requester named as the primary requestee is not on that side either.
        await expect(
            createEvidenceRequest(ctx.lead, {
                auditId,
                title: 'Wrong side',
                requesteeIds: [people.bob],
                primaryRequesteeId: people.lead,
            }),
        ).rejects.toMatchObject({ status: 400 });
    });
});

describe('moving the primary (decision 134)', () => {
    it('a requester moves either side through the request’s own edit, and it is audited', async () => {
        const r = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Payroll walkthrough',
            requesterIds: [people.senior],
            requesteeIds: [people.bob, people.alice],
        });
        await openEvidenceRequests(ctx.lead, { requestIds: [r.id], notifyByEmail: false });
        const moved = await updateEvidenceRequest(ctx.lead, r.id, { primaryRequesteeId: people.alice });
        expect(moved.requestees.map((p) => [p.id, p.primary])).toEqual([
            [people.alice, true],
            [people.bob, false],
        ]);
        await updateEvidenceRequest(ctx.lead, r.id, { primaryRequesterId: people.senior });
        expect(await sides(r.id)).toMatchObject({ owner: 'senior', requestee: 'alice' });
        const rows = await prisma.auditLog.findMany({
            where: { tenantId: A, entityId: r.id, action: 'EVIDENCE_REQUEST_UPDATED' },
            select: { detailsJson: true },
        });
        expect(rows.map((x) => (x.detailsJson as { changedFields?: string[] }).changedFields)).toContainEqual(['primary']);
    });

    it('naming the current primary again changes nothing', async () => {
        const r = await createEvidenceRequest(ctx.lead, { auditId, title: 'Same again', requesteeIds: [people.bob] });
        await updateEvidenceRequest(ctx.lead, r.id, { primaryRequesteeId: people.bob });
        const row = await prisma.auditLog.findFirst({
            where: { tenantId: A, entityId: r.id, action: 'EVIDENCE_REQUEST_UPDATED' },
            select: { detailsJson: true },
        });
        expect((row?.detailsJson as { changedFields?: string[] }).changedFields).toEqual([]);
    });

    it('removing the primary makes the next person in order primary', async () => {
        const r = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Fixed assets',
            requesteeIds: [people.bob, people.alice, people.carol],
        });
        await updateEvidenceRequest(ctx.lead, r.id, { requesteeIds: [people.alice, people.carol] });
        expect(await sides(r.id)).toMatchObject({ requestee: 'alice', requestees: ['alice', 'carol'] });
        // The edit may name a new primary in the same breath.
        await updateEvidenceRequest(ctx.lead, r.id, { requesteeIds: [people.carol, people.bob], primaryRequesteeId: people.bob });
        expect(await sides(r.id)).toMatchObject({ requestee: 'bob' });
    });

    it('refuses a primary who is not on the request', async () => {
        const r = await createEvidenceRequest(ctx.lead, { auditId, title: 'Refused move', requesteeIds: [people.bob] });
        await expect(updateEvidenceRequest(ctx.lead, r.id, { primaryRequesteeId: people.alice })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'PRIMARY_NOT_ON_REQUEST' },
        });
        expect(await sides(r.id)).toMatchObject({ requestee: 'bob' });
    });

    it('a client manager adding colleagues leaves the primary as it was', async () => {
        const r = await createEvidenceRequest(ctx.lead, { auditId, title: 'Leases', requesteeIds: [people.bob] });
        await openEvidenceRequests(ctx.lead, { requestIds: [r.id], notifyByEmail: false });
        // Bob is not asked by Alice: she is a manager and sees every request.
        const view = await addClientRequestColleagues(ctx.alice, r.id, { userIds: [people.carol] });
        expect(view.requestees.map((p) => [p.id, p.primary])).toEqual([
            [people.bob, true],
            [people.carol, false],
        ]);
    });
});

describe('the client sees both primaries (decision 135)', () => {
    it('marked on its own read of the request', async () => {
        const r = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Revenue cut-off',
            requesterIds: [people.senior],
            requesteeIds: [people.bob, people.alice],
            primaryRequesterId: people.senior,
            primaryRequesteeId: people.alice,
        });
        await openEvidenceRequests(ctx.lead, { requestIds: [r.id], notifyByEmail: false });
        const view = await getClientEvidenceRequest(ctx.bob, r.id);
        expect(view.requesters[0]).toMatchObject({ id: people.senior, primary: true });
        expect(view.requesters.filter((p) => p.primary)).toHaveLength(1);
        expect(view.requestees.map((p) => [p.id, p.primary])).toEqual([
            [people.alice, true],
            [people.bob, false],
        ]);
    });
});

describe('copying forward', () => {
    it('keeps the prior primaries while they are still on the copy', async () => {
        const source = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Related parties',
            requesterIds: [people.senior],
            requesteeIds: [people.bob, people.alice],
            primaryRequesterId: people.senior,
            primaryRequesteeId: people.alice,
        });
        const copy = await copyEvidenceRequestsForward(ctx.lead, {
            fromAuditId: auditId,
            toAuditId: nextAuditId,
            requestIds: [source.id],
            copyTemplates: false,
        });
        expect(await sides(copy.createdIds[0])).toMatchObject({ owner: 'senior', requestee: 'alice' });
    });
});

describe('the database holds the rule for every writer', () => {
    it('a row added to an empty side becomes primary; deleting the primary promotes the next', async () => {
        const r = await createEvidenceRequest(ctx.lead, { auditId, title: 'Raw rows' });
        await prisma.auditEvidenceRequestRequestee.createMany({
            data: [people.carol, people.bob].map((userId) => ({ tenantId: A, requestId: r.id, userId })),
        });
        const rows = await prisma.auditEvidenceRequestRequestee.findMany({
            where: { tenantId: A, requestId: r.id },
            select: { userId: true, isPrimary: true },
        });
        expect(rows.filter((x) => x.isPrimary).map((x) => x.userId)).toEqual([people.carol]);
        await prisma.auditEvidenceRequestRequestee.deleteMany({ where: { tenantId: A, requestId: r.id, userId: people.carol } });
        const after = await prisma.auditEvidenceRequestRequestee.findMany({
            where: { tenantId: A, requestId: r.id },
            select: { userId: true, isPrimary: true },
        });
        expect(after).toEqual([{ userId: people.bob, isPrimary: true }]);
    });

    it('refuses leaving a side without a primary, and a second primary', async () => {
        const r = await createEvidenceRequest(ctx.lead, {
            auditId,
            title: 'Guarded',
            requesteeIds: [people.bob, people.alice],
        });
        await expect(
            prisma.auditEvidenceRequestRequestee.updateMany({
                where: { tenantId: A, requestId: r.id, userId: people.bob },
                data: { isPrimary: false },
            }),
        ).rejects.toThrow(/EVIDENCE_REQUEST_PRIMARY/);
        await expect(
            prisma.auditEvidenceRequestRequestee.updateMany({
                where: { tenantId: A, requestId: r.id, userId: people.alice },
                data: { isPrimary: true },
            }),
        ).rejects.toThrow();
        expect(await sides(r.id)).toMatchObject({ requestee: 'bob' });
    });

    it('a request deleted with its people promotes nobody', async () => {
        const r = await createEvidenceRequest(ctx.lead, { auditId, title: 'Deleted', requesteeIds: [people.bob, people.alice] });
        await prisma.auditEvidenceRequest.delete({ where: { id: r.id } });
        expect(await prisma.auditEvidenceRequestRequestee.count({ where: { tenantId: A, requestId: r.id } })).toBe(0);
    });
});
