/**
 * Infleqt Audit 3c (#6238) against a real database: a Client manager adds
 * colleagues to a request, and an auditor's own switch for request status
 * bells (owner decisions 46, 47, 67-70).
 *
 *   - a manager reads the company's active people and adds colleagues; it only
 *     adds, refuses somebody not an active Client here, and keeps the request
 *     to five people; a contributor can do neither;
 *   - the person added is told (the bell an auditor's addition rings);
 *   - in an audit edition workspace the auditors hear a status change only
 *     with their own switch on, which is off by default and each person's own;
 *     a person asked to answer is always told, and a comment's bell is never
 *     held back;
 *   - in Inflect Compliance the switch is not offered and the auditors are
 *     told as before;
 *   - two tenants: a Client manager of another workspace adds nothing here,
 *     through the real usecases with its own tenant bound
 *     (`tests/guardrails/tenant-isolation-forward-lock.test.ts`).
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createEvidenceRequest, openEvidenceRequests, transitionEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import {
    addClientRequestColleagues,
    getClientEvidenceRequest,
    listClientColleagues,
    recallClientEvidenceRequest,
    submitClientEvidenceRequest,
} from '@/app-layer/usecases/client-evidence-requests';
import { getRequestStatusBells, setRequestStatusBells } from '@/app-layer/usecases/request-status-bells';
import { addClientRequestComment } from '@/app-layer/usecases/comments';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-colleagues-it-a';
const B = 'client-colleagues-it-b';
const C = 'client-colleagues-it-c';
const ORG = 'client-colleagues-it-org';
const EMAIL = '@client-colleagues-it.test';
const PEOPLE = [
    'auditor',
    'auditor2',
    'contributor',
    'colleague',
    'colleague2',
    'manager',
    'leaver',
    'outsider',
    'cAuditor',
    'cAuditor2',
    'cAnswer',
    'extra',
    'extra2',
];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let requestId = '';

async function clear() {
    for (const t of [A, B, C]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.comment.deleteMany({ where: { tenantId: t, parentId: { not: null } } });
        await prisma.comment.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B, C] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    // The address is encrypted at rest, so a suffix match finds nothing: delete by the lookup hash.
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role, clientLevel?: ClientLevel) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

/** The bells a person holds for a request, by title. */
async function bells(tenantId: string, key: string): Promise<string[]> {
    const rows = await prisma.notification.findMany({
        where: { tenantId, userId: people[key] },
        select: { title: true },
        orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => r.title);
}

async function openRequest(tenantId: string, auditor: string, requester: string, requestees: string[]): Promise<string> {
    const auditId = (await prisma.audit.create({ data: { tenantId, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    const r = await createEvidenceRequest(ctx[auditor], {
        auditId,
        title: 'Leaver list',
        requesteeIds: requestees.map((k) => people[k]),
        requesterIds: [people[requester]],
    });
    await openEvidenceRequests(ctx[auditor], { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C } });
    await member('auditor', A, Role.ADMIN);
    await member('auditor2', A, Role.AUDITOR);
    await member('contributor', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague2', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('leaver', A, Role.CLIENT, 'CONTRIBUTOR');
    await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: people.leaver }, data: { status: 'DEACTIVATED' } });
    await member('outsider', B, Role.CLIENT, 'MANAGER');
    await member('cAuditor', C, Role.ADMIN);
    await member('cAuditor2', C, Role.AUDITOR);
    await member('cAnswer', C, Role.EDITOR);
    requestId = await openRequest(A, 'auditor', 'auditor2', ['contributor']);
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a Client manager adds colleagues', () => {
    it('reads the company’s active people; a contributor reads none', async () => {
        const { colleagues } = await listClientColleagues(ctx.manager);
        expect(colleagues.map((c) => c.id).sort()).toEqual(
            [people.contributor, people.colleague, people.colleague2, people.manager].sort(),
        );
        await expect(listClientColleagues(ctx.contributor)).rejects.toMatchObject({ status: 404 });
    });

    it('a contributor adds nobody', async () => {
        await expect(
            addClientRequestColleagues(ctx.contributor, requestId, { userIds: [people.colleague] }),
        ).rejects.toMatchObject({ status: 403 });
    });

    it('somebody who is not an active Client here is refused, and so is a firm member', async () => {
        await expect(addClientRequestColleagues(ctx.manager, requestId, { userIds: [people.leaver] })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'CLIENT_REASSIGN_NOT_A_COLLEAGUE' },
        });
        await expect(addClientRequestColleagues(ctx.manager, requestId, { userIds: [people.auditor] })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'CLIENT_REASSIGN_NOT_A_COLLEAGUE' },
        });
        await expect(addClientRequestColleagues(ctx.manager, requestId, { userIds: [people.contributor] })).rejects.toMatchObject({
            status: 400,
            details: { reason: 'CLIENT_REASSIGN_NOTHING_ADDED' },
        });
    });

    it('adds a colleague and keeps everybody already on it; the colleague is told and the auditors are not', async () => {
        const view = await addClientRequestColleagues(ctx.manager, requestId, { userIds: [people.colleague] });
        expect(view.requestees.map((p) => p.id).sort()).toEqual([people.contributor, people.colleague].sort());
        expect(await bells(A, 'colleague')).toEqual(['Evidence requested']);
        // The auditors left their switch off (the default).
        expect(await bells(A, 'auditor')).toEqual([]);
        expect(await bells(A, 'auditor2')).toEqual([]);
        const trail = await prisma.auditLog.findMany({
            where: { tenantId: A, action: 'EVIDENCE_REQUEST_CLIENT_COLLEAGUES_ADDED' },
            select: { detailsJson: true, entityId: true },
        });
        expect(trail).toHaveLength(1);
        expect(trail[0].entityId).toBe(requestId);
        expect(trail[0].detailsJson).toMatchObject({ addedUserIds: [people.colleague], by: 'client' });
        // The colleague now acts on it.
        expect((await getClientEvidenceRequest(ctx.colleague, requestId)).actions.SUBMIT).toBe(true);
    });

    it('moves the request’s own updatedAt, so an auditor’s edit form opened before it is refused', async () => {
        const id = await openRequest(A, 'auditor', 'auditor2', ['contributor']);
        const at = async () => (await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id } })).updatedAt.getTime();
        const before = await at();
        await addClientRequestColleagues(ctx.manager, id, { userIds: [people.colleague2] });
        expect(await at()).toBeGreaterThan(before);
    });

    it('keeps the request to five people', async () => {
        const many = await openRequest(A, 'auditor', 'auditor2', ['contributor', 'colleague', 'colleague2', 'manager']);
        const extra = 'extra';
        await member(extra, A, Role.CLIENT, 'CONTRIBUTOR');
        const extra2 = 'extra2';
        await member(extra2, A, Role.CLIENT, 'CONTRIBUTOR');
        await expect(
            addClientRequestColleagues(ctx.manager, many, { userIds: [people[extra], people[extra2]] }),
        ).rejects.toMatchObject({ status: 400, details: { reason: 'CLIENT_REASSIGN_TOO_MANY_REQUESTEES' } });
        const view = await addClientRequestColleagues(ctx.manager, many, { userIds: [people[extra]] });
        expect(view.requestees).toHaveLength(5);
    });

    it('a manager of another workspace adds nothing here', async () => {
        await expect(
            addClientRequestColleagues(ctx.outsider, requestId, { userIds: [people.colleague2] }),
        ).rejects.toMatchObject({ status: 404 });
        const rows = await prisma.auditEvidenceRequestRequestee.findMany({ where: { tenantId: A, requestId } });
        expect(rows.map((r) => r.userId)).not.toContain(people.colleague2);
        expect((await listClientColleagues(ctx.outsider)).colleagues.map((c) => c.id)).toEqual([people.outsider]);
    });
});

describe('an auditor’s own switch for request status bells', () => {
    it('is offered in the audit edition, off by default, and only the person sets their own', async () => {
        expect(await getRequestStatusBells(ctx.auditor2)).toEqual({ available: true, on: false });
        await expect(setRequestStatusBells({ ...ctx.auditor2, apiKeyId: 'key-1' }, true)).rejects.toMatchObject({
            status: 403,
        });
        expect(await setRequestStatusBells(ctx.auditor2, true)).toEqual({ available: true, on: true });
        expect(await getRequestStatusBells(ctx.auditor2)).toEqual({ available: true, on: true });
        expect(await getRequestStatusBells(ctx.auditor)).toEqual({ available: true, on: false });
    });

    it('rings a status change for an auditor with it on, and holds it back for one with it off', async () => {
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await submitClientEvidenceRequest(ctx.contributor, requestId, { responseNote: 'Here it is' });
        await recallClientEvidenceRequest(ctx.colleague, requestId);
        expect(await bells(A, 'auditor2')).toEqual(['Evidence submitted', 'Evidence request recalled']);
        expect(await bells(A, 'auditor')).toEqual([]);
        await addClientRequestColleagues(ctx.manager, requestId, { userIds: [people.colleague2] });
        expect(await bells(A, 'auditor2')).toEqual(['Evidence submitted', 'Evidence request recalled', 'Client added colleagues']);
        expect(await bells(A, 'auditor')).toEqual([]);
    });

    it('never holds back a comment’s bell', async () => {
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await setRequestStatusBells(ctx.auditor2, false);
        await addClientRequestComment(ctx.contributor, requestId, { body: 'One question about the list' });
        expect((await bells(A, 'auditor')).length).toBe(1);
        expect((await bells(A, 'auditor2')).length).toBe(1);
    });
});

describe('Inflect Compliance rings as before', () => {
    it('offers no switch and tells the requesters of a submission', async () => {
        expect(await getRequestStatusBells(ctx.cAuditor)).toEqual({ available: false, on: false });
        await expect(setRequestStatusBells(ctx.cAuditor, true)).rejects.toMatchObject({ status: 404 });
        const id = await openRequest(C, 'cAuditor', 'cAuditor2', ['cAnswer']);
        await prisma.notification.deleteMany({ where: { tenantId: C } });
        await transitionEvidenceRequest(ctx.cAnswer, id, { transition: 'SUBMIT', responseNote: 'Attached' });
        expect(await bells(C, 'cAuditor2')).toEqual(['Evidence submitted']);
    });
});
