/**
 * Infleqt Audit 3H (#6241) against a real database: what the client exchange
 * keeps to itself (owner decisions 55 and 77-80).
 *
 *   - a file a Client uploads to one request is read only through that
 *     request: not through another request's path, not by another Client of
 *     the company it is not asked of, not by a Client of another workspace,
 *     and not through the general evidence routes, by a Client at all or by
 *     an auditor until an acceptance has put it in the register (decision 55);
 *   - a draft request is invisible to the client side, and takes nothing;
 *   - what the client side reads of a request names no control, checklist
 *     item or register evidence;
 *   - a file its virus check has not cleared reads as waiting on both sides,
 *     and as flagged once the check finds it unsafe (decision 79); the limits
 *     an upload is held to come with the request (decision 77).
 *   - two tenants: the other workspace's Client is refused through the real
 *     usecases with its own tenant bound
 *     (`tests/guardrails/tenant-isolation-forward-lock.test.ts`).
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    downloadRequestClientFile,
    getEvidenceRequest,
    openEvidenceRequests,
    transitionEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import {
    downloadClientRequestFile,
    getClientEvidenceRequest,
    listClientEvidenceRequests,
    submitClientEvidenceRequest,
    uploadClientRequestFile,
} from '@/app-layer/usecases/client-evidence-requests';
import { downloadEvidenceFile } from '@/app-layer/usecases/evidence';
import { FILE_MAX_SIZE_BYTES } from '@/lib/storage';
import { MAX_UPLOAD_FILE_BYTES } from '@/lib/upload-size';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-harden-it-a';
const B = 'client-harden-it-b';
const EMAIL = '@client-harden-it.test';
const KEYS = ['auditor', 'auditor2', 'ana', 'boris', 'outsider'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let r1 = '';
let r2 = '';
let itemId = '';
let fileRecordId = '';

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
    // The email column is encrypted at rest, so the users are found by their lookup hash.
    await prisma.user.deleteMany({ where: { emailHash: { in: KEYS.map((k) => hashForLookup(`${k}${EMAIL}`)) } } });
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

async function request(title: string, requestees: string[], open = true): Promise<string> {
    const r = await createEvidenceRequest(ctx.auditor, {
        auditId,
        title,
        requesteeIds: requestees.map((k) => people[k]),
        requesterIds: [people.auditor2],
    });
    if (open) await openEvidenceRequests(ctx.auditor, { requestIds: [r.id], notifyByEmail: false });
    return r.id;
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
    await member('auditor2', A, Role.AUDITOR);
    await member('ana', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('boris', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('outsider', B, Role.CLIENT, 'MANAGER');
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    r1 = await request('Leaver list', ['ana']);
    r2 = await request('Bank letters', ['ana', 'boris']);
    const up = await uploadClientRequestFile(ctx.ana, r1, file('leavers.txt', 'alice, bob'), { title: 'Leavers Q4' });
    itemId = up.id;
    fileRecordId = (await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: itemId } })).fileRecordId!;
    // Scanned clean, so every refusal below is about WHO and WHERE, never the scan.
    await prisma.fileRecord.update({ where: { id: fileRecordId }, data: { scanStatus: 'CLEAN', scannedAt: new Date() } });
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('a client upload is read only through its own request (decision 55)', () => {
    it('reads through its request, for the Client asked and for the auditors', async () => {
        await expect(downloadClientRequestFile(ctx.ana, r1, itemId)).resolves.toMatchObject({ mode: 'stream' });
        await expect(downloadRequestClientFile(ctx.auditor, r1, itemId)).resolves.toMatchObject({ mode: 'stream' });
    });

    it("is not found through another request's path, on either side", async () => {
        await expect(downloadClientRequestFile(ctx.ana, r2, itemId)).rejects.toMatchObject({ status: 404 });
        await expect(downloadRequestClientFile(ctx.auditor, r2, itemId)).rejects.toMatchObject({ status: 404 });
    });

    it('is not found by a colleague the request is not asked of, even through a request asked of both', async () => {
        await expect(downloadClientRequestFile(ctx.boris, r1, itemId)).rejects.toMatchObject({ status: 404 });
        await expect(downloadClientRequestFile(ctx.boris, r2, itemId)).rejects.toMatchObject({ status: 404 });
    });

    it('is not found by a Client of another workspace', async () => {
        await expect(downloadClientRequestFile(ctx.outsider, r1, itemId)).rejects.toMatchObject({ status: 404 });
        await expect(getClientEvidenceRequest(ctx.outsider, r1)).rejects.toMatchObject({ status: 404 });
    });

    it('is refused by the general evidence routes: to a Client always, to an auditor until it is in the register', async () => {
        await expect(downloadEvidenceFile(ctx.ana, fileRecordId)).rejects.toMatchObject({ status: 403 });
        // No evidence record holds it yet, so the register's read has nothing to serve.
        await expect(downloadEvidenceFile(ctx.auditor, fileRecordId)).rejects.toMatchObject({ status: 404 });

        const { submittedAt } = await submitClientEvidenceRequest(ctx.ana, r1, { responseNote: 'Attached.' });
        await transitionEvidenceRequest(ctx.auditor, r1, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt! });
        // Accepted, it is register evidence: the register reads it, a Client still does not.
        await expect(downloadEvidenceFile(ctx.auditor, fileRecordId)).resolves.toMatchObject({ mode: 'stream' });
        await expect(downloadEvidenceFile(ctx.ana, fileRecordId)).rejects.toMatchObject({ status: 403 });
    });
});

describe('drafts and the firm side stay out of the client frame', () => {
    it('a draft request asked of a Client is in no list, reads as not found, and takes nothing', async () => {
        const draft = await request('Draft not yet sent', ['ana'], false);
        expect((await listClientEvidenceRequests(ctx.ana, {})).requests.map((r) => r.id)).not.toContain(draft);
        await expect(getClientEvidenceRequest(ctx.ana, draft)).rejects.toMatchObject({ status: 404 });
        await expect(uploadClientRequestFile(ctx.ana, draft, file('x.txt', 'x'), {})).rejects.toMatchObject({ status: 404 });
    });

    it('what the client side reads names no control, checklist item or register evidence', async () => {
        // The firm's own read carries them; the client's carries none of them.
        const firm = await getEvidenceRequest(ctx.auditor, r2);
        expect(Object.keys(firm)).toEqual(expect.arrayContaining(['control', 'checklistItem', 'evidence', 'requesters']));
        const view = await getClientEvidenceRequest(ctx.ana, r2);
        for (const key of ['control', 'controlId', 'checklistItem', 'auditChecklistItemId', 'evidence', 'createdByUserId', 'createdAt']) {
            expect({ key, present: key in view }).toEqual({ key, present: false });
        }
        // The auditors asking are named, as decision 22 allows (4Ub, decision 108),
        // and named only: an id and a name,
        expect(view.requesters.length).toBeGreaterThan(0);
        // and whether they are the primary owner, which the client sees (4Ui, decision 135).
        for (const p of view.requesters) expect(Object.keys(p).sort()).toEqual(['id', 'name', 'primary']);
        // Its history never shows the drafting.
        expect(view.history.map((h) => h.step)).not.toContain('CREATED');
    });
});

describe('what both sides see of an upload’s virus check (decisions 77 and 79)', () => {
    it('the request carries the limits an upload is held to', async () => {
        const view = await getClientEvidenceRequest(ctx.ana, r2);
        expect(view.uploadLimits.maxBytes).toBe(Math.min(FILE_MAX_SIZE_BYTES, MAX_UPLOAD_FILE_BYTES));
        expect(view.uploadLimits.acceptedTypes).toContain('application/pdf');
    });

    it('a file not yet checked is waiting on both sides, and flagged once found unsafe', async () => {
        const up = await uploadClientRequestFile(ctx.boris, r2, file('letters.txt', 'bank'), {});
        const record = (await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: up.id } })).fileRecordId!;
        await prisma.fileRecord.update({ where: { id: record }, data: { scanStatus: 'PENDING', scannedAt: null } });
        const safetyOn = async () => ({
            client: (await getClientEvidenceRequest(ctx.boris, r2)).items.find((i) => i.id === up.id)?.safety,
            firm: (await getEvidenceRequest(ctx.auditor, r2)).clientItems.find((i) => i.id === up.id)?.safety,
        });
        expect(await safetyOn()).toEqual({ client: 'WAITING_FOR_CHECK', firm: 'WAITING_FOR_CHECK' });

        await prisma.fileRecord.update({ where: { id: record }, data: { scanStatus: 'CLEAN', scannedAt: new Date() } });
        expect(await safetyOn()).toEqual({ client: 'AVAILABLE', firm: 'AVAILABLE' });

        await prisma.fileRecord.update({ where: { id: record }, data: { scanStatus: 'INFECTED' } });
        expect(await safetyOn()).toEqual({ client: 'FLAGGED', firm: 'FLAGGED' });
        await expect(downloadClientRequestFile(ctx.boris, r2, up.id)).rejects.toMatchObject({ status: 403 });

        // A link has no check to wait on.
        const links = (await getClientEvidenceRequest(ctx.boris, r2)).items.filter((i) => i.kind === 'LINK');
        expect(links.every((i) => i.safety === null)).toBe(true);
    });
});
