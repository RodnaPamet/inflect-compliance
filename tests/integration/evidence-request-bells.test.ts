/**
 * Infleqt Audit 4Uk (#6454) against a real database: a person's own bell for
 * one evidence request (owner decisions 143-147).
 *
 *   - DEFAULT is no row and today's rules: in an audit edition workspace an
 *     auditor asking a request hears its status changes only with their
 *     general switch on, and hears its comments;
 *   - ON: every step and every comment of the request, whatever that switch
 *     says, also for somebody neither asking nor asked; never a due reminder,
 *     and never a comment on a draft;
 *   - OFF: nothing from the request, steps, comments and due reminders alike;
 *     a Client asked to answer holds no bell and is always told;
 *   - each person's own: an API key and a Client have none; a draft the caller
 *     may not see reads as missing; another tenant cannot reach it;
 *   - a choice counts only while its person is still an ACTIVE member;
 *   - setting the same state again writes nothing; DEFAULT removes the row.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    openEvidenceRequests,
} from '@/app-layer/usecases/audit-evidence-requests';
import {
    addClientRequestLink,
    recallClientEvidenceRequest,
    submitClientEvidenceRequest,
} from '@/app-layer/usecases/client-evidence-requests';
import { addComment } from '@/app-layer/usecases/comments';
import { getEvidenceRequestBell, setEvidenceRequestBell } from '@/app-layer/usecases/evidence-request-bells';
import { processEvidenceRequestDueNotifications } from '@/app-layer/jobs/evidence-request-due-notification';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const ORG = 'req-bells-firm';
const A = 'req-bells-a';
const B = 'req-bells-b';
const EMAIL = '@req-bells-it.test';
const KEYS = ['lead', 'colleague', 'reader', 'client', 'left', 'other'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.comment.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function member(key: string, tenantId: string, role: Role, clientLevel?: 'MANAGER' | 'CONTRIBUTOR') {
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

async function openRequest(title: string, dueDate?: Date): Promise<string> {
    const r = await createEvidenceRequest(ctx.lead, {
        auditId,
        title,
        requesteeIds: [people.client],
        ...(dueDate ? { dueDate: dueDate.toISOString() } : {}),
    });
    await openEvidenceRequests(ctx.lead, { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

/** The bells a person holds about a request, by its stock title. */
async function bellsFor(key: string, requestId: string): Promise<string[]> {
    const rows = await prisma.notification.findMany({
        where: { tenantId: A, userId: people[key], linkUrl: { contains: requestId } },
        select: { title: true },
        orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => r.title);
}

/** The comment bells a person holds in this workspace. */
async function commentBells(key: string): Promise<number> {
    return prisma.notification.count({ where: { tenantId: A, userId: people[key], type: 'COMMENT_ADDED' } });
}

async function submitAsClient(requestId: string) {
    await addClientRequestLink(ctx.client, requestId, { url: 'https://example.test/share', title: 'Share' });
    await submitClientEvidenceRequest(ctx.client, requestId, {});
}

beforeAll(async () => {
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await member('lead', A, Role.AUDITOR);
    await member('colleague', A, Role.AUDITOR);
    await member('reader', A, Role.READER);
    await member('client', A, Role.CLIENT, 'MANAGER');
    await member('left', A, Role.AUDITOR);
    await member('other', B, Role.AUDITOR);
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('reading and setting a bell', () => {
    it('starts at DEFAULT, says whether the caller is on the request, and keeps one row per choice', async () => {
        const id = await openRequest('Fixed asset register');
        expect(await getEvidenceRequestBell(ctx.lead, id)).toEqual({ state: 'DEFAULT', onRequest: true });
        expect(await getEvidenceRequestBell(ctx.colleague, id)).toEqual({ state: 'DEFAULT', onRequest: false });

        expect(await setEvidenceRequestBell(ctx.colleague, id, 'ON')).toEqual({ state: 'ON', onRequest: false });
        expect(await setEvidenceRequestBell(ctx.colleague, id, 'ON')).toEqual({ state: 'ON', onRequest: false });
        expect(await setEvidenceRequestBell(ctx.colleague, id, 'OFF')).toMatchObject({ state: 'OFF' });
        expect(await prisma.auditEvidenceRequestBell.count({ where: { tenantId: A, requestId: id } })).toBe(1);

        expect(await setEvidenceRequestBell(ctx.colleague, id, 'DEFAULT')).toMatchObject({ state: 'DEFAULT' });
        expect(await prisma.auditEvidenceRequestBell.count({ where: { tenantId: A, requestId: id } })).toBe(0);

        const changes = await prisma.auditLog.count({
            where: { tenantId: A, entityId: id, action: 'EVIDENCE_REQUEST_BELL_CHANGED' },
        });
        expect(changes).toBe(3); // ON, OFF, DEFAULT: the repeated ON wrote nothing
    });

    it('is each person’s own: an API key and a Client are refused', async () => {
        const id = await openRequest('Payroll');
        await expect(
            setEvidenceRequestBell({ ...ctx.colleague, apiKeyId: 'key-1' }, id, 'ON'),
        ).rejects.toMatchObject({ status: 403 });
        await expect(setEvidenceRequestBell(ctx.client, id, 'OFF')).rejects.toMatchObject({ status: 403 });
    });

    it('a draft the caller may not see reads as missing; another tenant cannot reach it', async () => {
        const draft = await createEvidenceRequest(ctx.lead, { auditId, title: 'Still drafting' });
        await expect(getEvidenceRequestBell(ctx.reader, draft.id)).rejects.toMatchObject({ status: 404 });
        await expect(setEvidenceRequestBell(ctx.reader, draft.id, 'ON')).rejects.toMatchObject({ status: 404 });
        await expect(setEvidenceRequestBell(ctx.other, draft.id, 'ON')).rejects.toMatchObject({ status: 404 });
        // A reader may hold a bell for a request they see.
        const open = await openRequest('Reader may watch');
        await expect(setEvidenceRequestBell(ctx.reader, open, 'ON')).resolves.toMatchObject({ state: 'ON' });
    });

    it('the database keeps a bell on its request and person', async () => {
        const id = await openRequest('Identity');
        await setEvidenceRequestBell(ctx.colleague, id, 'ON');
        await expect(
            prisma.auditEvidenceRequestBell.updateMany({
                where: { tenantId: A, requestId: id },
                data: { userId: people.reader },
            }),
        ).rejects.toThrow(/EVIDENCE_REQUEST_BELL_IDENTITY/);
    });
});

describe('steps', () => {
    it('DEFAULT is today’s rules; ON hears every step whatever the general switch; OFF hears none', async () => {
        const id = await openRequest('Bank confirmations');
        // The client is asked and told; nobody else hears the opening.
        expect(await bellsFor('client', id)).toHaveLength(1);
        expect(await bellsFor('colleague', id)).toEqual([]);

        await setEvidenceRequestBell(ctx.colleague, id, 'ON');
        await submitAsClient(id);
        // The lead asks it, but the general switch is off (decision 69): not told.
        expect(await bellsFor('lead', id)).toEqual([]);
        expect(await bellsFor('colleague', id)).toEqual(['Evidence submitted']);

        await setEvidenceRequestBell(ctx.lead, id, 'ON');
        await setEvidenceRequestBell(ctx.colleague, id, 'OFF');
        await recallClientEvidenceRequest(ctx.client, id);
        expect(await bellsFor('lead', id)).toHaveLength(1);
        expect(await bellsFor('colleague', id)).toEqual(['Evidence submitted']);
    });

    it('a choice counts only while its person is still an ACTIVE member', async () => {
        const id = await openRequest('Leaver list');
        await setEvidenceRequestBell(ctx.left, id, 'ON');
        await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: people.left }, data: { status: 'DEACTIVATED' } });
        try {
            await submitAsClient(id);
            expect(await bellsFor('left', id)).toEqual([]);
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: people.left }, data: { status: 'ACTIVE' } });
        }
    });
});

describe('comments', () => {
    it('ON hears every comment; OFF silences the people on the request; a Client asked is always told', async () => {
        const id = await openRequest('Inventory count');
        const comment = (by: RequestContext, body: string) =>
            addComment(by, { targetType: 'EVIDENCE_REQUEST', targetId: id, body });
        const before = {
            colleague: await commentBells('colleague'),
            reader: await commentBells('reader'),
            client: await commentBells('client'),
            lead: await commentBells('lead'),
        };

        await setEvidenceRequestBell(ctx.colleague, id, 'ON');
        await comment(ctx.lead, 'Please include the warehouse.');
        expect(await commentBells('colleague')).toBe(before.colleague + 1);
        expect(await commentBells('client')).toBe(before.client + 1);

        await setEvidenceRequestBell(ctx.colleague, id, 'OFF');
        await setEvidenceRequestBell(ctx.reader, id, 'ON');
        await comment(ctx.lead, 'And the shop.');
        expect(await commentBells('colleague')).toBe(before.colleague + 1);
        expect(await commentBells('reader')).toBe(before.reader + 1);
        expect(await commentBells('client')).toBe(before.client + 2);

        // The lead asks it and hears a comment by default; OFF silences that too.
        await comment(ctx.colleague, 'Noted.');
        expect(await commentBells('lead')).toBe(before.lead + 1);
        await setEvidenceRequestBell(ctx.lead, id, 'OFF');
        await comment(ctx.colleague, 'Once more.');
        expect(await commentBells('lead')).toBe(before.lead + 1);
        expect(await commentBells('client')).toBe(before.client + 4);
    });

    it('an ON does not reach a comment on a draft', async () => {
        const draft = await createEvidenceRequest(ctx.lead, { auditId, title: 'Draft discussion' });
        await setEvidenceRequestBell(ctx.colleague, draft.id, 'ON');
        const before = await commentBells('colleague');
        await addComment(ctx.lead, { targetType: 'EVIDENCE_REQUEST', targetId: draft.id, body: 'Wording?' });
        expect(await commentBells('colleague')).toBe(before);
    });
});

describe('due reminders', () => {
    it('OFF silences them; ON adds nobody', async () => {
        const today = new Date();
        const id = await openRequest('Due today', today);
        await setEvidenceRequestBell(ctx.colleague, id, 'ON');
        await setEvidenceRequestBell(ctx.lead, id, 'OFF');
        await processEvidenceRequestDueNotifications(prisma, { tenantId: A, now: today });
        expect(await bellsFor('lead', id)).toEqual([]);
        expect(await bellsFor('colleague', id)).toEqual([]);
        expect((await bellsFor('client', id)).length).toBeGreaterThan(1);
    });
});
