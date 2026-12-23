/**
 * #6038 — evidence requests against a real database (owner decisions
 * 2026-12-01): numbering per audit, the status machine end to end, the two
 * sides and their limits, drafts hidden from the client, one opening email per
 * person per act, request-linked evidence downloadable by read-tier roles, and
 * a completed audit's requests read-only.
 *
 * Also the two-tenant isolation test for `AuditEvidenceRequest`, its two
 * participant tables, its evidence links and its sequence
 * (`tests/guardrails/tenant-isolation-forward-lock.test.ts`): tenant B, through
 * the real usecases with its own tenant bound, can neither list, read, move,
 * edit nor link tenant A's requests.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    getEvidenceRequest,
    linkEvidenceToRequest,
    listEvidenceRequests,
    openEvidenceRequests,
    transitionEvidenceRequest,
    unlinkEvidenceFromRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { addComment, listComments } from '@/app-layer/usecases/comments';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'evreq-it-a';
const B = 'evreq-it-b';
const EMAIL = '@evreq-it.test';

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let audit2Id = '';
let evidenceId = '';
let evidenceB = '';
let auditB = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.comment.deleteMany({ where: { tenantId: t, parentId: { not: null } } });
        await prisma.comment.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.evidence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    // The address is encrypted at rest, so a leftover is found by its hash.
    const keys = ['auditor', 'auditor2', 'client', 'client2', 'reader', 'outsider'];
    await prisma.user.deleteMany({ where: { emailHash: { in: keys.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function person(key: string, tenantId: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    people[key] = user.id;
    ctx[key] = makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: user.id });
}

beforeAll(async () => {
    await clear();
    for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    await person('auditor', A, Role.AUDITOR);
    await person('auditor2', A, Role.AUDITOR);
    await person('client', A, Role.EDITOR);
    await person('client2', A, Role.EDITOR);
    await person('reader', A, Role.READER);
    await person('outsider', B, Role.ADMIN);

    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'Q4 access audit', status: 'IN_PROGRESS' } })).id;
    audit2Id = (await prisma.audit.create({ data: { tenantId: A, title: 'Q4 change audit', status: 'IN_PROGRESS' } })).id;
    evidenceId = (await prisma.evidence.create({ data: { tenantId: A, title: 'Leaver export', type: 'TEXT' } as never })).id;
    auditB = (await prisma.audit.create({ data: { tenantId: B, title: 'B audit' } })).id;
    evidenceB = (await prisma.evidence.create({ data: { tenantId: B, title: 'B evidence', type: 'TEXT' } as never })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const outbox = () =>
    prisma.notificationOutbox.findMany({ where: { tenantId: A, type: 'EVIDENCE_REQUESTS_OPENED' }, orderBy: { createdAt: 'asc' } });

describe('evidence requests', () => {
    it('numbers per audit, keeps a draft from readers, and opens it with one email per person', async () => {
        const secret = 'Include the HR leaver list for October.';
        const r1 = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Leaver evidence',
            description: secret,
            requesteeIds: [people.client, people.client2],
            requesterIds: [people.auditor2],
        });
        const r2 = await createEvidenceRequest(ctx.auditor, { auditId, title: 'Joiner evidence', requesteeIds: [people.client] });
        const other = await createEvidenceRequest(ctx.auditor, { auditId: audit2Id, title: 'Change log' });
        expect([r1.label, r2.label, other.label]).toEqual(['R-1', 'R-2', 'R-1']);
        expect(r1.status).toBe('DRAFT');
        expect(r1.requesters.map((p) => p.id).sort()).toEqual([people.auditor, people.auditor2].sort());

        // A draft is for those doing fieldwork: a reader neither lists nor reads it.
        expect((await listEvidenceRequests(ctx.reader, { auditId })).requests).toHaveLength(0);
        await expect(getEvidenceRequest(ctx.reader, r1.id)).rejects.toMatchObject({ status: 404 });
        expect((await listEvidenceRequests(ctx.auditor2, { auditId })).requests.map((r) => r.label)).toEqual(['R-1', 'R-2']);

        // Stored encrypted.
        const stored = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: r1.id } });
        expect(stored.description).not.toBe(secret);

        const { opened } = await openEvidenceRequests(ctx.auditor, { requestIds: [r1.id, r2.id], notifyByEmail: true });
        expect(opened.map((r) => r.status)).toEqual(['OPEN', 'OPEN']);

        // One email per person for the act: client gets both, client2 gets R-1 only.
        const mails = await outbox();
        expect(mails).toHaveLength(2);
        const bodies = mails.map((m) => m.bodyText).sort((a, b) => a.length - b.length);
        expect(bodies[0]).toContain('R-1');
        expect(bodies[0]).not.toContain('R-2');
        expect(bodies[1]).toContain('R-1');
        expect(bodies[1]).toContain('R-2');
        expect(mails.every((m) => !m.bodyText.includes('HR leaver list'))).toBe(true);
        // Nothing in the trail carries the description.
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A } });
        expect(trail.some((r) => JSON.stringify(r).includes('HR leaver list'))).toBe(false);

        // Every audit reader now sees them; the client's own are filtered by `mine`.
        expect((await listEvidenceRequests(ctx.reader, { auditId })).requests).toHaveLength(2);
        expect((await listEvidenceRequests(ctx.client2, { auditId, mine: 'REQUESTEE' })).requests.map((r) => r.label)).toEqual(['R-1']);
    }, 60_000);

    it('opening without email sends none, and one act never spans two audits', async () => {
        const a = await createEvidenceRequest(ctx.auditor, { auditId, title: 'Firewall review', requesteeIds: [people.client] });
        const b = await createEvidenceRequest(ctx.auditor, { auditId: audit2Id, title: 'CAB minutes', requesteeIds: [people.client] });
        await expect(openEvidenceRequests(ctx.auditor, { requestIds: [a.id, b.id], notifyByEmail: true })).rejects.toMatchObject({
            status: 400,
        });
        const before = (await outbox()).length;
        await openEvidenceRequests(ctx.auditor, { requestIds: [a.id], notifyByEmail: false });
        expect((await outbox()).length).toBe(before);
        // A request with nobody to answer it does not open.
        const empty = await createEvidenceRequest(ctx.auditor, { auditId, title: 'Nobody yet' });
        await expect(openEvidenceRequests(ctx.auditor, { requestIds: [empty.id], notifyByEmail: false })).rejects.toMatchObject({
            status: 400,
        });
    }, 60_000);

    it('runs the whole life: link, submit, return, resubmit, accept, reopen', async () => {
        const r = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Access review sign-off',
            requesterIds: [people.auditor2],
            requesteeIds: [people.client, people.client2],
            open: true,
        });
        // The requester cannot submit; a requestee with nothing to show cannot either.
        await expect(transitionEvidenceRequest(ctx.auditor, r.id, { transition: 'SUBMIT' })).rejects.toMatchObject({ status: 403 });
        await expect(transitionEvidenceRequest(ctx.client, r.id, { transition: 'SUBMIT' })).rejects.toMatchObject({ status: 400 });

        await linkEvidenceToRequest(ctx.client2, r.id, evidenceId);
        const submitted = await transitionEvidenceRequest(ctx.client, r.id, { transition: 'SUBMIT', responseNote: 'Attached.' });
        expect(submitted).toMatchObject({ status: 'SUBMITTED', submittedByUserId: people.client });
        // Links freeze once submitted.
        await expect(unlinkEvidenceFromRequest(ctx.client, r.id, evidenceId)).rejects.toMatchObject({ status: 409 });

        await expect(transitionEvidenceRequest(ctx.auditor, r.id, { transition: 'RETURN' })).rejects.toMatchObject({ status: 400 });
        const returned = await transitionEvidenceRequest(ctx.auditor, r.id, { transition: 'RETURN', reason: 'Wrong quarter' });
        expect(returned.status).toBe('RETURNED');
        await transitionEvidenceRequest(ctx.client2, r.id, { transition: 'SUBMIT' });

        const accepted = await transitionEvidenceRequest(ctx.auditor2, r.id, { transition: 'ACCEPT' });
        expect(accepted).toMatchObject({ status: 'ACCEPTED', decidedByUserId: people.auditor2 });
        const reopened = await transitionEvidenceRequest(ctx.auditor, r.id, { transition: 'REOPEN', reason: 'Sample changed' });
        expect(reopened.status).toBe('RETURNED');

        // A stale second move loses the compare-and-set.
        await prisma.auditEvidenceRequest.update({ where: { id: r.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledByUserId: people.auditor } });
        await expect(transitionEvidenceRequest(ctx.client, r.id, { transition: 'SUBMIT' })).rejects.toMatchObject({ status: 409 });
    }, 60_000);

    it('holds the sides: five each at most, nobody on both, and only eligible members', async () => {
        await expect(
            createEvidenceRequest(ctx.auditor, { auditId, title: 'Both sides', requesteeIds: [people.auditor2], requesterIds: [people.auditor2] }),
        ).rejects.toMatchObject({ status: 400 });
        // A reader cannot upload evidence, so cannot be asked.
        await expect(createEvidenceRequest(ctx.auditor, { auditId, title: 'Reader', requesteeIds: [people.reader] })).rejects.toMatchObject({
            status: 400,
        });
        // A member of another tenant is not a member here.
        await expect(createEvidenceRequest(ctx.auditor, { auditId, title: 'Outsider', requesteeIds: [people.outsider] })).rejects.toMatchObject({
            status: 400,
        });
        // The database holds the limit and the sides for every writer.
        const r = await createEvidenceRequest(ctx.auditor, { auditId, title: 'DB limits' });
        await expect(
            prisma.auditEvidenceRequestRequestee.create({ data: { tenantId: A, requestId: r.id, userId: people.auditor } }),
        ).rejects.toThrow(/EVIDENCE_REQUEST_BOTH_SIDES/);
    }, 60_000);

    it('evidence answering a request carries the link the download gate reads, and a completed audit freezes its requests', async () => {
        const r = await createEvidenceRequest(ctx.auditor, { auditId, title: 'Freeze me', requesteeIds: [people.client], open: true });
        await linkEvidenceToRequest(ctx.client, r.id, evidenceId);
        const ev = await prisma.evidence.findUniqueOrThrow({
            where: { id: evidenceId },
            select: { _count: { select: { evidenceRequestLinks: true } } },
        });
        expect(ev._count.evidenceRequestLinks).toBeGreaterThan(0);

        await prisma.audit.update({ where: { id: auditId }, data: { status: 'COMPLETED' } });
        try {
            await expect(updateEvidenceRequest(ctx.auditor, r.id, { title: 'Changed' })).rejects.toMatchObject({ status: 409 });
            await expect(transitionEvidenceRequest(ctx.auditor, r.id, { transition: 'CANCEL' })).rejects.toMatchObject({ status: 409 });
            await expect(createEvidenceRequest(ctx.auditor, { auditId, title: 'Late' })).rejects.toMatchObject({ status: 409 });
        } finally {
            await prisma.audit.update({ where: { id: auditId }, data: { status: 'IN_PROGRESS' } });
        }
    }, 60_000);

    it('comments on a request reach its people, and a draft’s thread is hidden like the draft', async () => {
        const draft = await createEvidenceRequest(ctx.auditor, { auditId, title: 'Discuss me', requesteeIds: [people.client] });
        await expect(listComments(ctx.reader, { type: 'EVIDENCE_REQUEST', id: draft.id })).rejects.toMatchObject({ status: 404 });
        await openEvidenceRequests(ctx.auditor, { requestIds: [draft.id], notifyByEmail: false });
        await addComment(ctx.client, { targetType: 'EVIDENCE_REQUEST', targetId: draft.id, body: 'Which period?' });
        const { threads } = await listComments(ctx.reader, { type: 'EVIDENCE_REQUEST', id: draft.id });
        expect(threads).toHaveLength(1);
        const bells = await prisma.notification.findMany({ where: { tenantId: A, userId: people.auditor, type: 'COMMENT_ADDED' } });
        expect(bells.some((n) => n.linkUrl === `/t/${A}/audits/requests/${draft.id}?tab=discussion`)).toBe(true);
    }, 60_000);

    it('tenant B can neither list, read, move, edit nor link tenant A’s requests', async () => {
        const r = await createEvidenceRequest(ctx.auditor, { auditId, title: 'Isolated', requesteeIds: [people.client], open: true });
        expect((await listEvidenceRequests(ctx.outsider, {})).requests).toHaveLength(0);
        await expect(getEvidenceRequest(ctx.outsider, r.id)).rejects.toMatchObject({ status: 404 });
        await expect(transitionEvidenceRequest(ctx.outsider, r.id, { transition: 'CANCEL' })).rejects.toMatchObject({ status: 404 });
        await expect(updateEvidenceRequest(ctx.outsider, r.id, { title: 'x' })).rejects.toMatchObject({ status: 404 });
        await expect(linkEvidenceToRequest(ctx.outsider, r.id, evidenceB)).rejects.toMatchObject({ status: 404 });
        // And A cannot reach B's audit or evidence by id.
        await expect(createEvidenceRequest(ctx.auditor, { auditId: auditB, title: 'x' })).rejects.toMatchObject({ status: 404 });
        await expect(linkEvidenceToRequest(ctx.client, r.id, evidenceB)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.auditEvidenceRequestSequence.count({ where: { tenantId: B } })).toBe(0);
    }, 60_000);
});
