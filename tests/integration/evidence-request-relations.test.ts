/**
 * Infleqt Audit 4Uo (#6458) against a real database: related requests (owner
 * decisions 160-163).
 *
 *   - any two requests of one workspace link, across audits; each shows the
 *     other, from either side; linking again changes nothing; a request never
 *     relates to itself; at most 20 a request;
 *   - firm only: someone doing fieldwork links and unlinks, a reader is refused
 *     with a recorded denial, and no client read carries a relation;
 *   - this year's request is related to one of last year's completed audit,
 *     and unlinked from this year's side; from the completed side nothing is
 *     linked or unlinked;
 *   - a draft a reader may not see, cancelled or not, is left out of their list;
 *   - every link and unlink is audited; nothing is copied forward;
 *   - outside the audit edition it is refused;
 *   - two tenants: a request of another workspace can never be linked, and
 *     another workspace's people reach neither side.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    openEvidenceRequests,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { getClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import {
    REQUEST_RELATION_CAP,
    linkRelatedRequest,
    listRelatedRequests,
    unlinkRelatedRequest,
} from '@/app-layer/usecases/evidence-request-relations';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'relations-it-a';
const B = 'relations-it-b';
const C = 'relations-it-c';
const ORG = 'relations-it-org';
const EMAIL = '@relations-it.test';
const PEOPLE = ['auditor', 'reader', 'client', 'bAuditor', 'bClient', 'cAuditor'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let thisYear = '';
let lastYear = '';
let closed = '';

async function clear() {
    for (const t of [A, B, C]) {
        await prisma.auditEvidenceRequestRelation.deleteMany({ where: { tenantId: t } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B, C] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role, clientLevel?: ClientLevel) {
    const email = `${key}${EMAIL}`;
    const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Person ${key}` } });
    people[key] = u.id;
    await prisma.tenantMembership.create({ data: { tenantId, userId: u.id, role, ...(clientLevel ? { clientLevel } : {}) } });
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: u.id,
        ...(clientLevel ? { client: { level: clientLevel } } : {}),
    });
}

async function request(auditId: string, title: string, open = true, who = 'auditor', asked = 'client') {
    const r = await createEvidenceRequest(ctx[who], { auditId, title, requesteeIds: [people[asked]] });
    if (open) await openEvidenceRequests(ctx[who], { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

async function reasonOf(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: unknown } }).details?.reason ?? (err as { status?: number }).status ?? (err as Error).name;
    }
    return 'RESOLVED';
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C } });
    await member('auditor', A, Role.ADMIN);
    await member('reader', A, Role.READER);
    await member('client', A, Role.CLIENT, 'MANAGER');
    await member('bAuditor', B, Role.ADMIN);
    await member('bClient', B, Role.CLIENT, 'CONTRIBUTOR');
    await member('cAuditor', C, Role.ADMIN);
    thisYear = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    lastYear = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2025 audit', status: 'IN_PROGRESS' } })).id;
    closed = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2024 audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('linking (decisions 160, 162)', () => {
    it('relates two requests across audits, shown from either side, once', async () => {
        const now = await request(thisYear, 'Bank statements 2026');
        const before = await request(lastYear, 'Bank statements 2025');
        const view = await linkRelatedRequest(ctx.auditor, now, before);
        expect(view.related.map((r) => r.title)).toEqual(['Bank statements 2025']);
        expect(view.related[0]).toMatchObject({ auditTitle: 'FY2025 audit', linkedBy: { name: 'Person auditor' } });
        expect((await listRelatedRequests(ctx.auditor, before)).related.map((r) => r.id)).toEqual([now]);

        await linkRelatedRequest(ctx.auditor, before, now);
        expect(await prisma.auditEvidenceRequestRelation.count({ where: { tenantId: A } })).toBe(1);
        const audited = await prisma.auditLog.count({ where: { tenantId: A, action: 'EVIDENCE_REQUEST_RELATED' } });
        expect(audited).toBe(1);

        await unlinkRelatedRequest(ctx.auditor, before, now);
        expect((await listRelatedRequests(ctx.auditor, now)).related).toEqual([]);
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'EVIDENCE_REQUEST_UNRELATED' } })).toBe(1);
        await expect(reasonOf(unlinkRelatedRequest(ctx.auditor, before, now))).resolves.toBe(404);
    });

    it('refuses a request related to itself and more than the cap', async () => {
        const hub = await request(thisYear, 'Hub');
        await expect(reasonOf(linkRelatedRequest(ctx.auditor, hub, hub))).resolves.toBe('RELATION_TO_ITSELF');
        for (let i = 0; i < REQUEST_RELATION_CAP; i++) {
            const spoke = await request(thisYear, `Spoke ${i}`, false);
            await linkRelatedRequest(ctx.auditor, hub, spoke);
        }
        const extra = await request(thisYear, 'One too many', false);
        await expect(reasonOf(linkRelatedRequest(ctx.auditor, hub, extra))).resolves.toBe('RELATION_CAP');
        expect((await listRelatedRequests(ctx.auditor, hub)).related).toHaveLength(REQUEST_RELATION_CAP);
    });

    it('the database holds each pair once, in id order', async () => {
        const x = await request(thisYear, 'Pair x', false);
        const y = await request(thisYear, 'Pair y', false);
        const [first, second] = [x, y].sort();
        await expect(
            prisma.auditEvidenceRequestRelation.create({
                data: { tenantId: A, firstRequestId: second, secondRequestId: first, linkedByUserId: people.auditor },
            }),
        ).rejects.toThrow();
    });
});

describe('firm only (decision 161)', () => {
    it('a reader may read but not link, and the refusal is recorded', async () => {
        const a = await request(thisYear, 'Reader a');
        const b = await request(thisYear, 'Reader b');
        await expect(reasonOf(linkRelatedRequest(ctx.reader, a, b))).resolves.toBe('NOT_FIELDWORK');
        expect(
            await prisma.auditLog.count({ where: { tenantId: A, entityId: a, action: 'AUTHZ_DENIED' } }),
        ).toBe(1);
        await expect(listRelatedRequests(ctx.reader, a)).resolves.toMatchObject({ related: [], editable: false });
    });

    it('leaves out a draft the reader may not see', async () => {
        const open = await request(thisYear, 'Open one');
        const draft = await request(thisYear, 'Still a draft', false);
        await linkRelatedRequest(ctx.auditor, open, draft);
        expect((await listRelatedRequests(ctx.auditor, open)).related.map((r) => r.title)).toEqual(['Still a draft']);
        expect((await listRelatedRequests(ctx.reader, open)).related).toEqual([]);

        // Cancelling the draft does not publish it; a request that was sent stays read.
        await transitionEvidenceRequest(ctx.auditor, draft, { transition: 'CANCEL' });
        const sent = await request(thisYear, 'Sent, then cancelled');
        await transitionEvidenceRequest(ctx.auditor, sent, { transition: 'CANCEL' });
        await linkRelatedRequest(ctx.auditor, open, sent);
        expect((await listRelatedRequests(ctx.auditor, open)).related).toHaveLength(2);
        expect((await listRelatedRequests(ctx.reader, open)).related.map((r) => r.title)).toEqual(['Sent, then cancelled']);
        await expect(reasonOf(listRelatedRequests(ctx.reader, draft))).resolves.toBe(404);
    });

    it('a client read carries no relation, and a client is refused the relation read', async () => {
        const a = await request(thisYear, 'Client a');
        const b = await request(thisYear, 'Client b');
        await linkRelatedRequest(ctx.auditor, a, b);
        const seen = await getClientEvidenceRequest(ctx.client, a);
        expect(JSON.stringify(seen)).not.toContain(b);
        await expect(reasonOf(listRelatedRequests(ctx.client, a))).resolves.toBe('NO_AUDIT_VIEW');
    });
});

describe('when it can change', () => {
    it('this year’s request is linked to and unlinked from a completed audit’s, never from the completed side', async () => {
        const old = await request(closed, 'Closed audit request');
        const live = await request(thisYear, 'Live request');
        await prisma.audit.update({ where: { id: closed }, data: { status: 'COMPLETED' } });
        try {
            await expect(reasonOf(linkRelatedRequest(ctx.auditor, old, live))).resolves.toBe('AUDIT_READ_ONLY');
            const linked = await linkRelatedRequest(ctx.auditor, live, old);
            expect(linked.related.map((r) => r.id)).toEqual([old]);
            expect(linked.editable).toBe(true);

            const fromOld = await listRelatedRequests(ctx.auditor, old);
            expect(fromOld.related.map((r) => r.id)).toEqual([live]);
            expect(fromOld.editable).toBe(false);
            await expect(reasonOf(unlinkRelatedRequest(ctx.auditor, old, live))).resolves.toBe('AUDIT_READ_ONLY');

            expect((await unlinkRelatedRequest(ctx.auditor, live, old)).related).toEqual([]);
        } finally {
            await prisma.audit.update({ where: { id: closed }, data: { status: 'IN_PROGRESS' } });
        }
    });

    it('copying forward never carries a link (decision 163)', async () => {
        const nextYear = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2027 audit', status: 'IN_PROGRESS' } })).id;
        const a = await request(thisYear, 'Forward a');
        const b = await request(thisYear, 'Forward b');
        await linkRelatedRequest(ctx.auditor, a, b);
        await copyEvidenceRequestsForward(ctx.auditor, { fromAuditId: thisYear, toAuditId: nextYear, requestIds: [a, b] });
        const copies = await prisma.auditEvidenceRequest.findMany({ where: { tenantId: A, auditId: nextYear }, select: { id: true } });
        expect(copies).toHaveLength(2);
        expect(
            await prisma.auditEvidenceRequestRelation.count({
                where: { tenantId: A, OR: copies.flatMap((c) => [{ firstRequestId: c.id }, { secondRequestId: c.id }]) },
            }),
        ).toBe(0);
    });
});

describe('workspaces and editions', () => {
    it('a request of another workspace can never be linked, and another workspace reaches neither side', async () => {
        const mine = await request(thisYear, 'Mine');
        const bAudit = (await prisma.audit.create({ data: { tenantId: B, title: 'B audit', status: 'IN_PROGRESS' } })).id;
        const theirs = await request(bAudit, 'Theirs', true, 'bAuditor', 'bClient');
        await expect(reasonOf(linkRelatedRequest(ctx.auditor, mine, theirs))).resolves.toBe(404);
        await expect(reasonOf(linkRelatedRequest(ctx.bAuditor, theirs, mine))).resolves.toBe(404);
        await expect(reasonOf(listRelatedRequests(ctx.bAuditor, mine))).resolves.toBe(404);
        expect(await prisma.auditEvidenceRequestRelation.count({ where: { tenantId: B } })).toBe(0);
    });

    it('is refused outside the audit edition', async () => {
        // The edition is asked before any request is read, so no request is needed here.
        await expect(reasonOf(listRelatedRequests(ctx.cAuditor, 'any'))).resolves.toBe('NOT_IN_EDITION');
        await expect(reasonOf(linkRelatedRequest(ctx.cAuditor, 'one', 'two'))).resolves.toBe('NOT_IN_EDITION');
    });
});
