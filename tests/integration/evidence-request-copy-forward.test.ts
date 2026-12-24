/**
 * Infleqt Audit 1d — year-on-year: a prior audit's evidence requests copied
 * into this year's audit as drafts, against a real database (owner decisions
 * 37-40).
 *
 * One workspace under an AUDIT organization holds last year's audit, with
 * requests answered, cancelled and drafted, and this year's empty audit. A
 * second workspace, under a COMPLIANCE organization, shows Inflect Compliance
 * is unchanged: it is refused there.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    copyEvidenceRequestsForward,
    createEvidenceRequest,
    listEvidenceRequests,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import { submitClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'evreq-copy-a';
const C = 'evreq-copy-c';
const ORG_A = 'evreq-copy-org-a';
const ORG_C = 'evreq-copy-org-c';
const EMAIL = '@evreq-copy.test';
const PEOPLE = ['auditor', 'auditor2', 'leaver', 'client', 'client2', 'compAuditor'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let lastYear = '';
let thisYear = '';
let compAudit = '';
let compPrior = '';
const prior: Record<string, string> = {};

async function clear() {
    for (const t of [A, C]) {
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.control.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, C]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, C] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_A, ORG_C] } } });
    // The address is encrypted at rest, so a suffix match finds nothing: delete by the lookup hash.
    await prisma.user.deleteMany({ where: { emailHash: { in: PEOPLE.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function person(key: string, tenantId: string, role: Role) {
    const email = `${key}${EMAIL}`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
    // In an audit firm's client workspace only a Client is asked to answer a
    // request (3d), and a Client carries a level.
    await prisma.tenantMembership.create({
        data: { tenantId, userId: user.id, role, ...(role === Role.CLIENT ? { clientLevel: 'CONTRIBUTOR' as const } : {}) },
    });
    people[key] = user.id;
    ctx[key] = makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: user.id,
        ...(role === Role.CLIENT ? { client: { level: 'CONTRIBUTOR' as const } } : {}),
    });
}

const requestsIn = (auditId: string) =>
    prisma.auditEvidenceRequest.findMany({
        where: { auditId },
        orderBy: { number: 'asc' },
        select: {
            number: true,
            title: true,
            status: true,
            dueDate: true,
            controlId: true,
            responseNote: true,
            requesters: { select: { userId: true } },
            requestees: { select: { userId: true } },
        },
    });

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG_A, name: 'Audit firm', slug: ORG_A, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: ORG_C, name: 'Compliance org', slug: ORG_C, productEdition: 'COMPLIANCE' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG_A } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C, organizationId: ORG_C } });
    await person('auditor', A, Role.AUDITOR);
    await person('auditor2', A, Role.AUDITOR);
    await person('leaver', A, Role.AUDITOR);
    await person('client', A, Role.CLIENT);
    await person('client2', A, Role.CLIENT);
    await person('compAuditor', C, Role.AUDITOR);

    const kept = await prisma.control.create({ data: { tenantId: A, name: 'Stock count', code: 'INV-1' } });
    const gone = await prisma.control.create({ data: { tenantId: A, name: 'Bank', code: 'BNK-1' } });

    lastYear = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2025', status: 'IN_PROGRESS' } })).id;
    thisYear = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026', status: 'IN_PROGRESS' } })).id;

    prior.stock = (
        await createEvidenceRequest(ctx.auditor2, {
            auditId: lastYear,
            title: 'Stock count sheets',
            description: 'The signed count sheets for every location.',
            controlId: kept.id,
            dueDate: '2026-01-15',
            requesterIds: [people.leaver],
            requesteeIds: [people.client, people.client2],
            open: true,
        })
    ).id;
    prior.bank = (
        await createEvidenceRequest(ctx.auditor2, {
            auditId: lastYear,
            title: 'Bank confirmations',
            controlId: gone.id,
            requesteeIds: [people.client],
            open: true,
        })
    ).id;
    prior.assets = (
        await createEvidenceRequest(ctx.auditor, { auditId: lastYear, title: 'Fixed asset register' })
    ).id;

    // Last year ran its course: one answered and accepted, one cancelled, the
    // audit completed. Since then a requester and a client user have left, and
    // the bank control was deleted.
    await submitClientEvidenceRequest(ctx.client, prior.stock, { responseNote: 'Attached.' });
    await transitionEvidenceRequest(ctx.auditor2, prior.stock, { transition: 'ACCEPT' });
    await transitionEvidenceRequest(ctx.auditor2, prior.bank, { transition: 'CANCEL' });
    await prisma.audit.update({ where: { id: lastYear }, data: { status: 'COMPLETED' } });
    await prisma.tenantMembership.updateMany({
        where: { tenantId: A, userId: { in: [people.leaver, people.client2] } },
        data: { status: 'DEACTIVATED' },
    });
    await prisma.control.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

    compPrior = (await prisma.audit.create({ data: { tenantId: C, title: 'Last year', status: 'IN_PROGRESS' } })).id;
    compAudit = (await prisma.audit.create({ data: { tenantId: C, title: 'This year', status: 'IN_PROGRESS' } })).id;
    await createEvidenceRequest(ctx.compAuditor, { auditId: compPrior, title: 'Access list' });
}, 120_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('copying evidence requests forward (Infleqt Audit 1d)', () => {
    it('copies the chosen requests as drafts with their text, control and the people who still qualify', async () => {
        const result = await copyEvidenceRequestsForward(ctx.auditor, {
            fromAuditId: lastYear,
            toAuditId: thisYear,
            requestIds: [prior.stock, prior.bank],
        });
        expect(result.created).toBe(2);
        expect(result.skipped).toEqual([]);
        expect(result.adjusted).toEqual([
            {
                label: 'R-1',
                title: 'Stock count sheets',
                peopleDropped: [
                    { id: people.leaver, name: 'leaver' },
                    { id: people.client2, name: 'client2' },
                ],
                controlDropped: false,
                firmFieldsDropped: [],
            },
            { label: 'R-2', title: 'Bank confirmations', peopleDropped: [], controlDropped: true, firmFieldsDropped: [] },
        ]);

        const copies = await requestsIn(thisYear);
        expect(copies.map((r) => [r.number, r.title, r.status])).toEqual([
            [1, 'Stock count sheets', 'DRAFT'],
            [2, 'Bank confirmations', 'DRAFT'],
        ]);
        // Nothing of last year's answer: no due date, no response.
        expect(copies.every((r) => r.dueDate === null && r.responseNote === null)).toBe(true);
        expect(copies[1].controlId).toBeNull();
        // The copier is always a requester; the prior requester who still does fieldwork follows.
        expect(copies[0].requesters.map((p) => p.userId).sort()).toEqual([people.auditor, people.auditor2].sort());
        expect(copies[0].requestees.map((p) => p.userId)).toEqual([people.client]);

        // The view decrypts the copied description and names the kept control.
        const { requests } = await listEvidenceRequests(ctx.auditor, { auditId: thisYear });
        expect(requests[0].description).toBe('The signed count sheets for every location.');
        expect(requests[0].control?.code).toBe('INV-1');

        // Last year's audit is untouched.
        expect((await requestsIn(lastYear)).map((r) => [r.title, r.status])).toEqual([
            ['Stock count sheets', 'ACCEPTED'],
            ['Bank confirmations', 'CANCELLED'],
            ['Fixed asset register', 'DRAFT'],
        ]);

        // A draft tells nobody.
        expect(await prisma.notificationOutbox.count({ where: { tenantId: A, type: 'EVIDENCE_REQUESTS_OPENED' } })).toBe(0);

        // Each draft's audit row names the request it came from, and the act has its own row.
        const created = await prisma.auditLog.findMany({
            where: { tenantId: A, action: 'EVIDENCE_REQUEST_CREATED', entityId: { in: result.createdIds } },
            select: { detailsJson: true },
        });
        expect(created.map((r) => (r.detailsJson as { copiedFromRequestId?: string }).copiedFromRequestId).sort()).toEqual(
            [prior.stock, prior.bank].sort(),
        );
        expect(
            await prisma.auditLog.count({ where: { tenantId: A, action: 'EVIDENCE_REQUESTS_COPIED_FORWARD', entityId: thisYear } }),
        ).toBe(1);
    }, 60_000);

    it('skips a title already in the audit, so copying twice is harmless', async () => {
        const again = await copyEvidenceRequestsForward(ctx.auditor, {
            fromAuditId: lastYear,
            toAuditId: thisYear,
            requestIds: [prior.stock, prior.assets],
        });
        expect(again.created).toBe(1);
        expect(again.skipped).toEqual([{ label: 'R-1', title: 'Stock count sheets', reason: 'DUPLICATE_TITLE' }]);
        expect((await requestsIn(thisYear)).map((r) => r.title)).toEqual([
            'Stock count sheets',
            'Bank confirmations',
            'Fixed asset register',
        ]);
    }, 60_000);

    it('refuses what it cannot copy and writes nothing', async () => {
        const before = await prisma.auditEvidenceRequest.count({ where: { tenantId: A } });
        // A request that is not the prior audit's.
        const mine = (await requestsIn(thisYear)).length;
        const ownId = (await prisma.auditEvidenceRequest.findFirstOrThrow({ where: { auditId: thisYear } })).id;
        await expect(
            copyEvidenceRequestsForward(ctx.auditor, { fromAuditId: lastYear, toAuditId: thisYear, requestIds: [prior.assets, ownId] }),
        ).rejects.toMatchObject({ status: 404 });
        // Into the audit it comes from.
        await expect(
            copyEvidenceRequestsForward(ctx.auditor, { fromAuditId: lastYear, toAuditId: lastYear, requestIds: [prior.assets] }),
        ).rejects.toMatchObject({ status: 400, details: { reason: 'SAME_AUDIT' } });
        // Into a completed audit.
        await expect(
            copyEvidenceRequestsForward(ctx.auditor, { fromAuditId: thisYear, toAuditId: lastYear, requestIds: [ownId] }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'AUDIT_READ_ONLY' } });
        expect(await prisma.auditEvidenceRequest.count({ where: { tenantId: A } })).toBe(before);
        expect((await requestsIn(thisYear)).length).toBe(mine);
    }, 60_000);

    it('is refused in Inflect Compliance, which behaves as before', async () => {
        const [source] = await requestsIn(compPrior);
        const id = (await prisma.auditEvidenceRequest.findFirstOrThrow({ where: { auditId: compPrior } })).id;
        expect(source.title).toBe('Access list');
        await expect(
            copyEvidenceRequestsForward(ctx.compAuditor, { fromAuditId: compPrior, toAuditId: compAudit, requestIds: [id] }),
        ).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_IN_EDITION' } });
        expect(await requestsIn(compAudit)).toEqual([]);
    }, 60_000);
});
