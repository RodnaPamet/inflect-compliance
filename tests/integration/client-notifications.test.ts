/**
 * Infleqt Audit 3e (#6240) against a real database: a client user's bell and
 * the links its bells and emails carry (owner decisions 73-76).
 *
 *   - every bell to a Client about a request links to the client's own request
 *     page, the only part of the workspace it reaches; a firm member's links
 *     to the auditors' page, as before;
 *   - a comment on a request rings the Clients it is asked of (a Client holds
 *     no comment key) and nobody else in the company;
 *   - the "opened for you" email sends a Client to its own request list;
 *   - the client bell lists only the Client's own bells that lead into the
 *     client namespace, and marks only its own read;
 *   - Inflect Compliance is unchanged: its people get the firm's links;
 *   - two tenants: a Client of another workspace reads none of these, through
 *     the real usecases with its own tenant bound
 *     (`tests/guardrails/tenant-isolation-forward-lock.test.ts`).
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createEvidenceRequest, transitionEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { submitClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import { addComment, addClientRequestComment } from '@/app-layer/usecases/comments';
import { listClientNotifications, markClientNotificationRead } from '@/app-layer/usecases/client-notifications';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-bell-it-a';
const B = 'client-bell-it-b';
const C = 'client-bell-it-c';
const ORG = 'client-bell-it-org';
const EMAIL = '@client-bell-it.test';
const PEOPLE = ['auditor', 'client', 'bystander', 'outsider', 'cAuditor', 'cAnswer'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let requestId = '';
let compRequestId = '';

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
    // By hash: the address is encrypted, so no match on it finds anybody.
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

/** A person's bells in a tenant, oldest first. */
async function bellsOf(tenantId: string, key: string) {
    return prisma.notification.findMany({
        where: { tenantId, userId: people[key] },
        select: { id: true, title: true, linkUrl: true, read: true },
        orderBy: { createdAt: 'asc' },
    });
}

async function openOne(tenantId: string, auditor: string, requestees: string[]): Promise<string> {
    const auditId = (await prisma.audit.create({ data: { tenantId, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    const r = await createEvidenceRequest(ctx[auditor], {
        auditId,
        title: 'Leaver list',
        requesteeIds: requestees.map((k) => people[k]),
        open: true,
        notifyByEmail: true,
    });
    return r.id;
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C } });
    await member('auditor', A, Role.ADMIN);
    // An auditor hears status changes with their own switch on (3c).
    await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: people.auditor }, data: { evidenceRequestStatusBells: true } });
    await member('client', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('bystander', A, Role.CLIENT, 'MANAGER');
    await member('outsider', B, Role.CLIENT, 'MANAGER');
    await member('cAuditor', C, Role.ADMIN);
    await member('cAnswer', C, Role.EDITOR);
    requestId = await openOne(A, 'auditor', ['client']);
    compRequestId = await openOne(C, 'cAuditor', ['cAnswer']);
}, 120_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a client user is sent to its own pages (Infleqt Audit 3e)', () => {
    it("links a Client's request bell to the client page, and a firm member's to the auditors'", async () => {
        const opened = await bellsOf(A, 'client');
        expect(opened.map((b) => b.linkUrl)).toEqual([`/t/${A}/client/requests/${requestId}`]);

        await submitClientEvidenceRequest(ctx.client, requestId, { responseNote: 'Attached.' });
        await transitionEvidenceRequest(ctx.auditor, requestId, { transition: 'RETURN', reason: 'Need the March list too.' });
        const links = (await bellsOf(A, 'client')).map((b) => b.linkUrl);
        expect(links).toHaveLength(2);
        expect(links.every((l) => l === `/t/${A}/client/requests/${requestId}`)).toBe(true);

        const auditorLinks = (await bellsOf(A, 'auditor')).map((b) => b.linkUrl);
        expect(auditorLinks.length).toBeGreaterThan(0);
        expect(auditorLinks.every((l) => l === `/t/${A}/audits/requests/${requestId}`)).toBe(true);
    });

    it('rings the Clients a request is asked of on a comment, with their own link, and no other Client', async () => {
        const before = (await bellsOf(A, 'client')).length;
        await addComment(ctx.auditor, { targetType: 'EVIDENCE_REQUEST', targetId: requestId, body: 'Any news?' });
        const after = await bellsOf(A, 'client');
        expect(after).toHaveLength(before + 1);
        expect(after[after.length - 1].linkUrl).toBe(`/t/${A}/client/requests/${requestId}`);
        expect(await bellsOf(A, 'bystander')).toEqual([]);

        // A Client's own comment rings the auditors, on their page, and not itself.
        const auditorBefore = (await bellsOf(A, 'auditor')).length;
        await addClientRequestComment(ctx.client, requestId, { body: 'Uploading today.' });
        const auditorAfter = await bellsOf(A, 'auditor');
        expect(auditorAfter).toHaveLength(auditorBefore + 1);
        expect(auditorAfter[auditorAfter.length - 1].linkUrl).toBe(`/t/${A}/audits?selected=${(await auditOf(requestId))}`);
        expect(await bellsOf(A, 'client')).toHaveLength(before + 1);
    });

    it('sends a Client to its own request list from the "opened for you" email', async () => {
        const mail = await prisma.notificationOutbox.findFirst({
            where: { tenantId: A, type: 'EVIDENCE_REQUESTS_OPENED' },
            select: { bodyText: true, bodyHtml: true },
        });
        expect(mail?.bodyText).toContain(`/t/${A}/client`);
        expect(mail?.bodyText).not.toContain('/audits');
        expect(mail?.bodyHtml).toContain(`/t/${A}/client`);
    });
});

describe("a client user's bell", () => {
    it('lists its own bells that lead into the client namespace, and nothing else', async () => {
        // A bell somebody pointed at a firm page is a link the Client is refused.
        await prisma.notification.create({
            data: { tenantId: A, userId: people.client, type: 'EVIDENCE_REQUEST_UPDATE', title: 'Old', message: 'old', linkUrl: `/t/${A}/audits/requests/${requestId}` },
        });
        const mine = await listClientNotifications(ctx.client);
        expect(mine.length).toBeGreaterThan(0);
        expect(mine.every((n) => n.linkUrl?.startsWith(`/t/${A}/client/`))).toBe(true);
        expect(mine.some((n) => n.title === 'Old')).toBe(false);
    });

    it("marks its own read, and leaves somebody else's alone", async () => {
        const [first] = await listClientNotifications(ctx.client);
        await markClientNotificationRead(ctx.client, first.id);
        expect((await listClientNotifications(ctx.client)).find((n) => n.id === first.id)?.read).toBe(true);

        const auditorBell = (await bellsOf(A, 'auditor')).find((b) => !b.read)!;
        await markClientNotificationRead(ctx.client, auditorBell.id);
        expect((await prisma.notification.findUniqueOrThrow({ where: { id: auditorBell.id } })).read).toBe(false);
    });

    it('reads nothing without a Client authority, and nothing of another workspace', async () => {
        await expect(listClientNotifications(ctx.auditor)).rejects.toMatchObject({ status: 404 });
        expect(await listClientNotifications(ctx.outsider)).toEqual([]);
        const bell = (await bellsOf(A, 'client'))[0];
        await markClientNotificationRead(ctx.outsider, bell.id);
        expect((await prisma.notification.findUniqueOrThrow({ where: { id: bell.id } })).read).toBe(bell.read);
    });
});

describe('Inflect Compliance is unchanged', () => {
    it("links its people's bells and opened email to the auditors' pages", async () => {
        const links = (await bellsOf(C, 'cAnswer')).map((b) => b.linkUrl);
        expect(links).toEqual([`/t/${C}/audits/requests/${compRequestId}`]);
        const mail = await prisma.notificationOutbox.findFirst({
            where: { tenantId: C, type: 'EVIDENCE_REQUESTS_OPENED' },
            select: { bodyText: true },
        });
        expect(mail?.bodyText).toContain(`/t/${C}/audits?selected=`);
        expect(mail?.bodyText).not.toContain(`/t/${C}/client`);
    });
});

async function auditOf(id: string): Promise<string> {
    return (await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id }, select: { auditId: true } })).auditId;
}
