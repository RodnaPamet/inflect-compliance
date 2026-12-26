/**
 * Infleqt Audit 4Uf (#6449) against a real database: template files the firm
 * attaches to an evidence request for the client to download (owner decisions
 * 120-123).
 *
 *   - whoever may edit the request adds and removes templates while it is
 *     Draft, Open or Returned; a requester's colleague who is not on the
 *     request, a reader and a Client are refused; a submitted request's
 *     templates stay as they are;
 *   - every upload is scanned and stored as a record of its own, at most ten
 *     a request; a removed template's record is DELETED once nothing holds it;
 *   - the firm and a Client who sees the request download it; a download
 *     writes no audit row (decision 123);
 *   - copying forward brings the templates, sharing the record, unless the
 *     copier turns it off; removing one copy keeps the file for the other;
 *   - the row is frozen by the database;
 *   - another tenant can neither list, add to, remove nor download them,
 *     through the real usecases with its own tenant bound
 *     (`tests/guardrails/tenant-isolation-forward-lock.test.ts`).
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
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import {
    REQUEST_TEMPLATE_CAP,
    addRequestTemplate,
    downloadRequestTemplate,
    listRequestTemplates,
    removeRequestTemplate,
} from '@/app-layer/usecases/evidence-request-templates';
import {
    downloadClientRequestTemplate,
    getClientEvidenceRequest,
    submitClientEvidenceRequest,
    uploadClientRequestFile,
} from '@/app-layer/usecases/client-evidence-requests';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'req-templates-it-a';
const B = 'req-templates-it-b';
const EMAIL = '@req-templates-it.test';
const ORG = 'req-templates-it-org';
const KEYS = ['lead', 'colleague', 'reader', 'client', 'other'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let nextAuditId = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestTemplate.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestClientItem.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: t } });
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

const file = (name: string, text: string) => new File([text], name, { type: 'text/plain' });

async function newRequest(title: string, open: boolean): Promise<string> {
    const r = await createEvidenceRequest(ctx.lead, { auditId, title, requesteeIds: [people.client] });
    if (open) await openEvidenceRequests(ctx.lead, { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

async function streamText(result: Awaited<ReturnType<typeof downloadRequestTemplate>>): Promise<string> {
    if (result.mode !== 'stream') throw new Error('expected a stream');
    const chunks: Buffer[] = [];
    for await (const c of result.stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
    return Buffer.concat(chunks).toString('utf8');
}

/** Strict scanning holds a fresh upload; the test scanner never answers, so clear it by hand. */
async function cleared<T extends { id: string }>(template: T): Promise<T> {
    const row = await prisma.auditEvidenceRequestTemplate.findUniqueOrThrow({ where: { id: template.id } });
    await prisma.fileRecord.update({ where: { id: row.fileRecordId! }, data: { scanStatus: 'CLEAN', scannedAt: new Date() } });
    return template;
}

async function auditActions(): Promise<string[]> {
    const rows = await prisma.auditLog.findMany({ where: { tenantId: A }, select: { action: true } });
    return rows.map((r) => r.action);
}

beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
    const { resetStorageProvider } = await import('@/lib/storage');
    resetStorageProvider();
    await clear();
    // An audit firm's client workspace: copying forward is the audit edition's.
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await member('lead', A, Role.AUDITOR);
    await member('colleague', A, Role.AUDITOR);
    await member('reader', A, Role.READER);
    await member('client', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('other', B, Role.AUDITOR);
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    nextAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2027 audit', status: 'PLANNED' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('who adds a template', () => {
    it('a requester adds one to a draft and to an open request; both sides read it', async () => {
        const draft = await newRequest('Draft with a template', false);
        const added = await addRequestTemplate(ctx.lead, draft, file('blank-leavers.csv', 'name,date\n'));
        expect(added).toMatchObject({ fileName: 'blank-leavers.csv', addedBy: { name: 'lead' } });

        const open = await newRequest('Open with a template', true);
        await cleared(await addRequestTemplate(ctx.lead, open, file('stock-count.csv', 'item,qty\n')));
        const view = await getEvidenceRequest(ctx.lead, open);
        expect(view.templates?.map((t) => t.fileName)).toEqual(['stock-count.csv']);
        expect((await listRequestTemplates(ctx.reader, open)).map((t) => t.fileName)).toEqual(['stock-count.csv']);

        const client = await getClientEvidenceRequest(ctx.client, open);
        expect(client.templates).toEqual([
            { id: view.templates?.[0].id, fileName: 'stock-count.csv', sizeBytes: 9, safety: 'AVAILABLE' },
        ]);
    });

    it('a draft’s templates stay the auditors’ own once the draft is cancelled', async () => {
        const draft = await newRequest('Dropped before sending', false);
        const t = await cleared(await addRequestTemplate(ctx.lead, draft, file('dropped.csv', 'a,b\n')));
        await transitionEvidenceRequest(ctx.lead, draft, { transition: 'CANCEL' });
        await expect(listRequestTemplates(ctx.reader, draft)).rejects.toMatchObject({ status: 404 });
        await expect(downloadRequestTemplate(ctx.reader, draft, t.id)).rejects.toMatchObject({ status: 404 });
        expect((await listRequestTemplates(ctx.colleague, draft)).map((x) => x.fileName)).toEqual(['dropped.csv']);
    });

    it('refuses anybody who may not edit the request', async () => {
        const id = await newRequest('Refusals', true);
        await expect(addRequestTemplate(ctx.colleague, id, file('a.csv', 'x'))).rejects.toMatchObject({ status: 403 });
        await expect(addRequestTemplate(ctx.reader, id, file('a.csv', 'x'))).rejects.toMatchObject({ status: 403 });
        await expect(addRequestTemplate(ctx.client, id, file('a.csv', 'x'))).rejects.toMatchObject({ status: 403 });
        expect(await prisma.auditEvidenceRequestTemplate.count({ where: { requestId: id } })).toBe(0);
    });

    it('keeps a submitted request’s templates as they are', async () => {
        const id = await newRequest('Submitted', true);
        const t = await addRequestTemplate(ctx.lead, id, file('fill-me.csv', 'a'));
        await uploadClientRequestFile(ctx.client, id, file('filled.csv', 'a,b'), {});
        await submitClientEvidenceRequest(ctx.client, id, {});
        await expect(addRequestTemplate(ctx.lead, id, file('late.csv', 'x'))).rejects.toMatchObject({ status: 409 });
        await expect(removeRequestTemplate(ctx.lead, id, t.id)).rejects.toMatchObject({ status: 409 });
        expect((await getEvidenceRequest(ctx.lead, id)).templates).toHaveLength(1);
    });

    it(`holds at most ${REQUEST_TEMPLATE_CAP} a request`, async () => {
        const id = await newRequest('Many templates', false);
        for (let i = 0; i < REQUEST_TEMPLATE_CAP; i++) await addRequestTemplate(ctx.lead, id, file(`t${i}.csv`, `${i}`));
        await expect(addRequestTemplate(ctx.lead, id, file('one-more.csv', 'x'))).rejects.toMatchObject({
            status: 400,
            details: { reason: 'TEMPLATE_CAP_REACHED' },
        });
    });

    it('refuses a file type the deployment does not accept, storing nothing', async () => {
        const id = await newRequest('Wrong type', false);
        const before = await prisma.fileRecord.count({ where: { tenantId: A } });
        await expect(
            addRequestTemplate(ctx.lead, id, new File(['MZ'], 'tool.exe', { type: 'application/x-msdownload' })),
        ).rejects.toMatchObject({ status: 400 });
        expect(await prisma.fileRecord.count({ where: { tenantId: A } })).toBe(before);
    });
});

describe('downloading', () => {
    it('serves the bytes to the firm and to the Client, and writes no audit row', async () => {
        const id = await newRequest('Download', true);
        const t = await cleared(await addRequestTemplate(ctx.lead, id, file('workbook.csv', 'sheet,1\n')));
        const before = (await auditActions()).length;
        expect(await streamText(await downloadRequestTemplate(ctx.reader, id, t.id))).toBe('sheet,1\n');
        expect(await streamText(await downloadClientRequestTemplate(ctx.client, id, t.id))).toBe('sheet,1\n');
        expect((await auditActions()).length).toBe(before);
    });

    it('a template of another request is not found through this one', async () => {
        const one = await newRequest('Holder', true);
        const two = await newRequest('Other', true);
        const t = await addRequestTemplate(ctx.lead, one, file('mine.csv', 'x'));
        await expect(downloadRequestTemplate(ctx.lead, two, t.id)).rejects.toMatchObject({ status: 404 });
        await expect(downloadClientRequestTemplate(ctx.client, two, t.id)).rejects.toMatchObject({ status: 404 });
    });
});

describe('removing', () => {
    it('removes the template and deletes its file record', async () => {
        const id = await newRequest('Remove', true);
        const t = await addRequestTemplate(ctx.lead, id, file('gone.csv', 'x'));
        const { fileRecordId } = await prisma.auditEvidenceRequestTemplate.findUniqueOrThrow({ where: { id: t.id } });
        await removeRequestTemplate(ctx.lead, id, t.id);
        expect(await prisma.auditEvidenceRequestTemplate.count({ where: { id: t.id } })).toBe(0);
        expect((await prisma.fileRecord.findUniqueOrThrow({ where: { id: fileRecordId! } })).status).toBe('DELETED');
        expect(await auditActions()).toEqual(
            expect.arrayContaining(['EVIDENCE_REQUEST_TEMPLATE_ADDED', 'EVIDENCE_REQUEST_TEMPLATE_REMOVED']),
        );
    });
});

describe('copying forward', () => {
    it('brings the templates, sharing the file, and removing one copy keeps the other', async () => {
        const source = await newRequest('Year-on-year workbook', false);
        const t = await cleared(await addRequestTemplate(ctx.lead, source, file('yearly.csv', 'y')));
        const copy = await copyEvidenceRequestsForward(ctx.lead, {
            fromAuditId: auditId,
            toAuditId: nextAuditId,
            requestIds: [source],
        });
        expect(copy.templatesCopied).toBe(1);
        const copied = await getEvidenceRequest(ctx.lead, copy.createdIds[0]);
        expect(copied.templates?.map((x) => x.fileName)).toEqual(['yearly.csv']);

        await removeRequestTemplate(ctx.lead, source, t.id);
        const rows = await prisma.auditEvidenceRequestTemplate.findMany({ where: { requestId: copy.createdIds[0] } });
        expect((await prisma.fileRecord.findUniqueOrThrow({ where: { id: rows[0].fileRecordId! } })).status).toBe('STORED');
        expect(await streamText(await downloadRequestTemplate(ctx.lead, copy.createdIds[0], rows[0].id))).toBe('y');
    });

    it('brings none when the copier turns it off', async () => {
        const source = await newRequest('Copied bare', false);
        await addRequestTemplate(ctx.lead, source, file('bare.csv', 'b'));
        const copy = await copyEvidenceRequestsForward(ctx.lead, {
            fromAuditId: auditId,
            toAuditId: nextAuditId,
            requestIds: [source],
            copyTemplates: false,
        });
        expect(copy.templatesCopied).toBe(0);
        expect(await prisma.auditEvidenceRequestTemplate.count({ where: { requestId: copy.createdIds[0] } })).toBe(0);
    });
});

describe('the database', () => {
    it('refuses changing a template row', async () => {
        const id = await newRequest('Frozen', false);
        const t = await addRequestTemplate(ctx.lead, id, file('frozen.csv', 'f'));
        await expect(
            prisma.auditEvidenceRequestTemplate.update({ where: { id: t.id }, data: { addedByUserId: people.colleague } }),
        ).rejects.toThrow(/EVIDENCE_REQUEST_TEMPLATE_IMMUTABLE/);
    });
});

describe('another tenant', () => {
    it('lists, adds, removes and downloads nothing of this one', async () => {
        const id = await newRequest('Isolated', true);
        const t = await addRequestTemplate(ctx.lead, id, file('isolated.csv', 'i'));
        await expect(listRequestTemplates(ctx.other, id)).rejects.toMatchObject({ status: 404 });
        await expect(addRequestTemplate(ctx.other, id, file('x.csv', 'x'))).rejects.toMatchObject({ status: 404 });
        await expect(removeRequestTemplate(ctx.other, id, t.id)).rejects.toMatchObject({ status: 404 });
        await expect(downloadRequestTemplate(ctx.other, id, t.id)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.auditEvidenceRequestTemplate.count({ where: { id: t.id } })).toBe(1);
    });
});
