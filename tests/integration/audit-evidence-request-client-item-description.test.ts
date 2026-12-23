/**
 * Infleqt Audit 4Um (#6456) against a real database: a description on each
 * item a client adds to an evidence request (owner decisions 152-155).
 *
 *   - an upload and a web link each take a description when added; it is
 *     ciphertext at rest and in no audit row, and both sides read it;
 *   - over 500 characters is refused, never cut, and blank is no description;
 *   - only the item's adder changes it, while the item could still be removed:
 *     a colleague is refused and recorded, a submitted request refuses it, and
 *     after a recall it can be changed again;
 *   - a colleague's upload the firm keeps to its uploader still shows its
 *     description (decision 155);
 *   - accepting copies it into the Evidence row's description, and from then
 *     on it is frozen: the usecase refuses it and so does the database, which
 *     admits only a key-rotation re-wrap;
 *   - a Client of another workspace changes nothing here.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    getEvidenceRequest,
    openEvidenceRequests,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import {
    addClientRequestLink,
    describeClientRequestItem,
    getClientEvidenceRequest,
    recallClientEvidenceRequest,
    submitClientEvidenceRequest,
    uploadClientRequestFile,
} from '@/app-layer/usecases/client-evidence-requests';
import type { ClientLevel } from '@/lib/client/scope-rules';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-item-desc-it-a';
const B = 'client-item-desc-it-b';
const EMAIL = '@client-item-desc-it.test';
const MARKER = 'payroll-run-b81e2d';

const PEOPLE = ['auditor', 'contributor', 'colleague', 'manager', 'outsider'];
const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let requestId = '';
let fileItemId = '';
let linkItemId = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestClientItem.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.evidence.deleteMany({ where: { tenantId: t } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: t } });
        await prisma.audit.deleteMany({ where: { tenantId: t } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: t } });
    }
    await deleteAuditRowsForTenants(prisma, [A, B]);
    await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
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

const file = (name: string, text: string) => new File([text], name, { type: 'text/plain' });

beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
    const { resetStorageProvider } = await import('@/lib/storage');
    resetStorageProvider();
    await clear();
    for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t } });
    await member('auditor', A, Role.AUDITOR);
    await member('contributor', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('outsider', B, Role.CLIENT, 'MANAGER');
    const auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    const r = await createEvidenceRequest(ctx.auditor, {
        auditId,
        title: 'Payroll',
        requesteeIds: [people.contributor, people.colleague],
    });
    await openEvidenceRequests(ctx.auditor, { requestIds: [r.id], notifyByEmail: false });
    requestId = r.id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a description is given with an item', () => {
    it('an upload and a link each take one; it is ciphertext at rest, in no audit row, and both sides read it', async () => {
        const up = await uploadClientRequestFile(ctx.contributor, requestId, file('payroll.txt', 'x'), {
            title: 'Payroll December',
            description: `Exported from the ${MARKER} system`,
        });
        fileItemId = up.id;
        expect(up).toMatchObject({ description: `Exported from the ${MARKER} system`, canEditDescription: true });

        const link = await addClientRequestLink(ctx.colleague, requestId, {
            url: 'https://share.example.com/s/payroll',
            description: '  Folder with the signed payslips  ',
        });
        linkItemId = link.id;
        expect(link.description).toBe('Folder with the signed payslips');

        const stored = await prisma.$queryRaw<Array<{ d: string }>>`
            SELECT "itemDescription" AS d FROM "AuditEvidenceRequestClientItem" WHERE "id" = ${fileItemId}`;
        expect(stored[0].d).toMatch(/^v[12]:/);
        expect(stored[0].d).not.toContain(MARKER);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A } });
        expect(trail.some((row) => JSON.stringify(row).includes(MARKER))).toBe(false);

        const firm = await getEvidenceRequest(ctx.auditor, requestId);
        expect(firm.clientItems.find((i) => i.id === fileItemId)?.description).toBe(`Exported from the ${MARKER} system`);
    });

    it('over 500 characters is refused, never cut; blank is no description', async () => {
        await expect(
            addClientRequestLink(ctx.contributor, requestId, { url: 'https://x.example/a', description: 'y'.repeat(501) }),
        ).rejects.toMatchObject({ status: 400, details: { reason: 'CLIENT_ITEM_DESCRIPTION_TOO_LONG' } });
        const blank = await addClientRequestLink(ctx.contributor, requestId, { url: 'https://x.example/b', description: '   ' });
        expect(blank.description).toBeNull();
        expect((await addClientRequestLink(ctx.contributor, requestId, { url: 'https://x.example/c', description: 'z'.repeat(500) })).description).toHaveLength(500);
    });
});

describe('only its adder changes it, while it could still be removed', () => {
    it('the adder changes and clears it; the change is audited without the text', async () => {
        const changed = await describeClientRequestItem(ctx.contributor, requestId, fileItemId, { description: 'December run, final' });
        expect(changed.description).toBe('December run, final');
        const row = await prisma.auditLog.findFirst({
            where: { tenantId: A, action: 'EVIDENCE_REQUEST_CLIENT_ITEM_DESCRIBED', entityId: requestId },
        });
        expect(row).not.toBeNull();
        expect(JSON.stringify(row)).not.toContain('December run');
        expect((await describeClientRequestItem(ctx.contributor, requestId, fileItemId, { description: null })).description).toBeNull();
        await describeClientRequestItem(ctx.contributor, requestId, fileItemId, { description: 'December run, final' });
    });

    it('a colleague or a manager is refused, and a colleague’s refusal is recorded', async () => {
        const before = await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: requestId } });
        await expect(describeClientRequestItem(ctx.colleague, requestId, fileItemId, { description: 'mine now' })).rejects.toMatchObject({
            status: 403,
        });
        await expect(describeClientRequestItem(ctx.manager, requestId, fileItemId, { description: 'x' })).rejects.toMatchObject({
            status: 403,
        });
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: requestId } })).toBeGreaterThan(before);
        const view = await getClientEvidenceRequest(ctx.colleague, requestId);
        expect(view.items.find((i) => i.id === fileItemId)?.canEditDescription).toBe(false);
        expect(view.items.find((i) => i.id === linkItemId)?.canEditDescription).toBe(true);
    });

    it('a colleague’s upload kept to its uploader still shows its description', async () => {
        await prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { restrictClientDownloads: true } });
        const item = (await getClientEvidenceRequest(ctx.colleague, requestId)).items.find((i) => i.id === fileItemId)!;
        expect(item).toMatchObject({ canDownload: false, description: 'December run, final' });
        await prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { restrictClientDownloads: false } });
    });

    it('a submitted request refuses a change; after a recall it is allowed again', async () => {
        await submitClientEvidenceRequest(ctx.contributor, requestId, {});
        expect((await getClientEvidenceRequest(ctx.contributor, requestId)).items.every((i) => !i.canEditDescription)).toBe(true);
        await expect(describeClientRequestItem(ctx.contributor, requestId, fileItemId, { description: 'late' })).rejects.toMatchObject({
            status: 409,
        });
        await recallClientEvidenceRequest(ctx.manager, requestId);
        expect((await describeClientRequestItem(ctx.contributor, requestId, fileItemId, { description: 'December run' })).description).toBe(
            'December run',
        );
    });
});

describe('accepting copies it into the register and freezes it', () => {
    it('the Evidence row carries the description, then where it came from', async () => {
        const { submittedAt } = await submitClientEvidenceRequest(ctx.contributor, requestId, {});
        await transitionEvidenceRequest(ctx.auditor, requestId, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt! });
        const item = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: fileItemId } });
        // Evidence.description is ciphertext at rest: read it through the app's client.
        const descriptionOf = (id: string) =>
            runInTenantContext(ctx.auditor, (db) => db.evidence.findUniqueOrThrow({ where: { id }, select: { description: true } }));
        const evidence = await descriptionOf(item.promotedEvidenceId!);
        expect(evidence.description).toMatch(/^December run\n\nProvided by the client for evidence request /);
        const blankItem = await prisma.auditEvidenceRequestClientItem.findFirstOrThrow({
            where: { tenantId: A, kind: 'LINK', itemDescription: null },
        });
        const plain = await descriptionOf(blankItem.promotedEvidenceId!);
        expect(plain.description).toMatch(/^Provided by the client for evidence request /);
    });

    it('the usecase refuses a change after acceptance, even once reopened', async () => {
        await transitionEvidenceRequest(ctx.auditor, requestId, { transition: 'REOPEN', reason: 'One more file' });
        await expect(describeClientRequestItem(ctx.contributor, requestId, fileItemId, { description: 'later' })).rejects.toMatchObject({
            status: 409,
        });
    });

    it('the database refuses a promoted item’s new description, and admits only a re-wrap', async () => {
        await expect(
            prisma.$executeRaw`UPDATE "AuditEvidenceRequestClientItem" SET "itemDescription" = 'plain' WHERE "id" = ${fileItemId}`,
        ).rejects.toThrow(/EVIDENCE_REQUEST_CLIENT_ITEM_DESCRIPTION_FROZEN/);
        await expect(
            prisma.$executeRaw`UPDATE "AuditEvidenceRequestClientItem" SET "itemDescription" = NULL WHERE "id" = ${fileItemId}`,
        ).rejects.toThrow(/EVIDENCE_REQUEST_CLIENT_ITEM_DESCRIPTION_FROZEN/);
        // A sweep's re-wrap: ciphertext to v2 ciphertext.
        await expect(
            prisma.$executeRaw`UPDATE "AuditEvidenceRequestClientItem" SET "itemDescription" = 'v2:rewrapped' WHERE "id" = ${fileItemId}`,
        ).resolves.toBe(1);
    });
});

describe('two tenants', () => {
    it('a Client of another workspace changes nothing here', async () => {
        await expect(describeClientRequestItem(ctx.outsider, requestId, linkItemId, { description: 'x' })).rejects.toMatchObject({
            status: 404,
        });
    });
});
