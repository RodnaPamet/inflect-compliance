/**
 * Infleqt Audit 4Ue (#6448) against a real database: the firm's notes on an
 * evidence request (owner decisions 116-119).
 *
 *   - firm only: someone doing audit fieldwork reads and writes them; a
 *     member without fieldwork and a Client are refused, and no client read
 *     carries a note;
 *   - a dated list: each note keeps its author and time; only the author
 *     edits (stamping the edit) or deletes it;
 *   - a completed or cancelled audit's notes no longer change;
 *   - the text is sanitised, bounded and encrypted at rest;
 *   - the list counts notes for fieldwork and for nobody else;
 *   - another tenant can neither list, add to, edit nor delete them.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole } from '@/lib/permissions';
import {
    REQUEST_NOTE_MAX_CHARS,
    addRequestNote,
    deleteRequestNote,
    editRequestNote,
    listRequestNotes,
} from '@/app-layer/usecases/evidence-request-notes';
import { listEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { getClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'req-notes-a';
const B = 'req-notes-b';
const ORG = 'req-notes-org';
const EMAIL = '@req-notes-it.test';
const KEYS = ['lead', 'senior', 'reader', 'client', 'other'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let requestId = '';
let closedRequestId = '';

function contextFor(key: string, tenantId: string, role: Role, extra: Record<string, unknown> = {}): RequestContext {
    return makeRequestContext(role, {
        tenantId,
        tenantSlug: tenantId,
        userId: people[key],
        appPermissions: getPermissionsForRole(role),
        ...extra,
    });
}

async function clear() {
    for (const t of [A, B]) {
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
}

async function user(key: string) {
    const email = `${key}${EMAIL}`;
    people[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
}

async function openRequest(tenantId: string, auditId: string, number: number, requesteeId: string) {
    const at = new Date('2026-12-01T00:00:00Z');
    const row = await prisma.auditEvidenceRequest.create({
        data: {
            tenantId,
            auditId,
            number,
            title: `Request ${number}`,
            status: 'OPEN',
            createdByUserId: people.lead,
            openedAt: at,
            openedByUserId: people.lead,
        },
    });
    await prisma.auditEvidenceRequestRequester.create({ data: { tenantId, requestId: row.id, userId: people.lead } });
    await prisma.auditEvidenceRequestRequestee.create({ data: { tenantId, requestId: row.id, userId: requesteeId } });
    return row.id;
}

beforeAll(async () => {
    await clear();
    for (const k of KEYS) await user(k);
    // Two client workspaces of one audit firm: notes are the audit edition's (decision 168).
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: A, userId: people.lead, role: Role.AUDITOR },
            { tenantId: A, userId: people.senior, role: Role.AUDITOR },
            { tenantId: A, userId: people.reader, role: Role.READER },
            { tenantId: A, userId: people.client, role: Role.CLIENT, clientLevel: 'MANAGER' },
            { tenantId: B, userId: people.other, role: Role.AUDITOR },
        ],
    });
    ctx.lead = contextFor('lead', A, Role.AUDITOR);
    ctx.senior = contextFor('senior', A, Role.AUDITOR);
    ctx.reader = contextFor('reader', A, Role.READER);
    ctx.client = contextFor('client', A, Role.CLIENT, { client: { level: 'MANAGER' } });
    ctx.other = contextFor('other', B, Role.AUDITOR);

    const live = await prisma.audit.create({ data: { tenantId: A, title: 'Live audit', status: 'IN_PROGRESS' } });
    const closed = await prisma.audit.create({ data: { tenantId: A, title: 'Closed audit', status: 'IN_PROGRESS' } });
    requestId = await openRequest(A, live.id, 1, people.client);
    closedRequestId = await openRequest(A, closed.id, 1, people.client);
    await addRequestNote(ctx.lead, closedRequestId, 'Written before the audit closed.');
    await prisma.audit.update({ where: { id: closed.id }, data: { status: 'COMPLETED' } });
});

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a firm member doing fieldwork', () => {
    it('adds notes, read back oldest first with their author', async () => {
        const first = await addRequestNote(ctx.lead, requestId, 'Client said the list comes from HR.');
        await addRequestNote(ctx.senior, requestId, 'Check the leaving dates against payroll.');
        const view = await listRequestNotes(ctx.lead, requestId);
        expect(view.writable).toBe(true);
        expect(view.notes.map((n) => [n.authorName, n.text, n.mine])).toEqual([
            ['lead', 'Client said the list comes from HR.', true],
            ['senior', 'Check the leaving dates against payroll.', false],
        ]);
        expect(first.editedAt).toBeNull();
    });

    it('keeps the text encrypted at rest and sanitised', async () => {
        const note = await addRequestNote(ctx.lead, requestId, '<b>Bold</b> <script>alert(1)</script>claim');
        // No markup of any kind survives: not a tag, not an opening bracket.
        expect(note.text).not.toContain('<');
        const raw = await prisma.$queryRaw<Array<{ noteText: string }>>`
            SELECT "noteText" FROM "AuditEvidenceRequestNote" WHERE id = ${note.id}`;
        expect(raw[0].noteText).toMatch(/^v[12]:/);
        await deleteRequestNote(ctx.lead, requestId, note.id);
    });

    it('refuses an empty note and one over the limit', async () => {
        await expect(addRequestNote(ctx.lead, requestId, '   ')).rejects.toMatchObject({ status: 400 });
        await expect(addRequestNote(ctx.lead, requestId, 'x'.repeat(REQUEST_NOTE_MAX_CHARS + 1))).rejects.toMatchObject({
            status: 400,
        });
    });

    it('lets only the author edit a note, stamping the edit', async () => {
        const note = await addRequestNote(ctx.lead, requestId, 'First wording.');
        await expect(editRequestNote(ctx.senior, requestId, note.id, 'Not mine to change.')).rejects.toMatchObject({ status: 403 });
        const edited = await editRequestNote(ctx.lead, requestId, note.id, 'Second wording.');
        expect(edited).toMatchObject({ text: 'Second wording.', authorName: 'lead' });
        expect(edited.editedAt).not.toBeNull();
        expect(new Date(edited.createdAt).getTime()).toBe(new Date(note.createdAt).getTime());
        await deleteRequestNote(ctx.lead, requestId, note.id);
    });

    it('lets only the author delete a note', async () => {
        const note = await addRequestNote(ctx.lead, requestId, 'Short-lived.');
        await expect(deleteRequestNote(ctx.senior, requestId, note.id)).rejects.toMatchObject({ status: 403 });
        await deleteRequestNote(ctx.lead, requestId, note.id);
        const view = await listRequestNotes(ctx.lead, requestId);
        expect(view.notes.map((n) => n.id)).not.toContain(note.id);
    });

    it('keeps a closed audit’s notes as they are', async () => {
        const view = await listRequestNotes(ctx.lead, closedRequestId);
        expect(view.writable).toBe(false);
        expect(view.notes).toHaveLength(1);
        await expect(addRequestNote(ctx.lead, closedRequestId, 'Too late.')).rejects.toMatchObject({ status: 409 });
        await expect(editRequestNote(ctx.lead, closedRequestId, view.notes[0].id, 'Changed.')).rejects.toMatchObject({
            status: 409,
        });
        await expect(deleteRequestNote(ctx.lead, closedRequestId, view.notes[0].id)).rejects.toMatchObject({ status: 409 });
    });

    it('sees a count of notes on the list', async () => {
        const { requests } = await listEvidenceRequests(ctx.lead, {});
        expect(requests.find((r) => r.id === requestId)?.noteCount).toBe(2);
    });
});

describe('the database', () => {
    it('never lets a note change author, request or time written', async () => {
        const note = await addRequestNote(ctx.lead, requestId, 'Frozen facts.');
        await expect(
            prisma.auditEvidenceRequestNote.update({ where: { id: note.id }, data: { authorUserId: people.senior } }),
        ).rejects.toThrow(/EVIDENCE_REQUEST_NOTE_IMMUTABLE/);
        await expect(
            prisma.auditEvidenceRequestNote.update({ where: { id: note.id }, data: { createdAt: new Date('2020-01-01') } }),
        ).rejects.toThrow(/EVIDENCE_REQUEST_NOTE_IMMUTABLE/);
        await deleteRequestNote(ctx.lead, requestId, note.id);
    });
});

describe('everybody else', () => {
    it('refuses a member without fieldwork, and counts nothing for them', async () => {
        await expect(listRequestNotes(ctx.reader, requestId)).rejects.toMatchObject({ status: 403 });
        await expect(addRequestNote(ctx.reader, requestId, 'Hello')).rejects.toMatchObject({ status: 403 });
        const { requests } = await listEvidenceRequests(ctx.reader, {});
        expect(requests.find((r) => r.id === requestId)?.noteCount).toBeNull();
    });

    it('refuses a Client, and never carries a note to their pages', async () => {
        await expect(listRequestNotes(ctx.client, requestId)).rejects.toMatchObject({ status: 403 });
        await expect(addRequestNote(ctx.client, requestId, 'Hello')).rejects.toMatchObject({ status: 403 });
        const view = await getClientEvidenceRequest(ctx.client, requestId);
        const text = JSON.stringify(view);
        expect(text).not.toMatch(/Client said the list comes from HR|leaving dates against payroll/);
        expect(Object.keys(view)).not.toEqual(expect.arrayContaining(['notes']));
    });

    it('gives another tenant nothing to list, add to, edit or delete', async () => {
        const [note] = (await listRequestNotes(ctx.lead, requestId)).notes;
        await expect(listRequestNotes(ctx.other, requestId)).rejects.toMatchObject({ status: 404 });
        await expect(addRequestNote(ctx.other, requestId, 'Cross-tenant')).rejects.toMatchObject({ status: 404 });
        await expect(editRequestNote(ctx.other, requestId, note.id, 'Cross-tenant')).rejects.toMatchObject({ status: 404 });
        await expect(deleteRequestNote(ctx.other, requestId, note.id)).rejects.toMatchObject({ status: 404 });
        expect((await listRequestNotes(ctx.lead, requestId)).notes).toHaveLength(2);
    });
});
