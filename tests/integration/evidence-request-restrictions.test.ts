/**
 * Infleqt Audit 4Ul (#6455) against a real database: the firm's restrictions
 * on the client, per request (owner decisions 148-151).
 *
 *   - all three start off: a manager not asked sees the request, downloads a
 *     colleague's upload and adds colleagues, exactly as before;
 *   - `visibility`: a manager not asked loses the request in the list, the
 *     page, the discussion, the dashboard and My Day; one asked keeps it; the
 *     firm's side is unchanged;
 *   - `downloads`: a client user downloads only their own upload (a
 *     colleague's is a recorded 403 and offered by name only) and still the
 *     firm's template; the firm downloads everything;
 *   - `colleagues`: no client user adds colleagues (a recorded 403, not
 *     offered); the firm still changes who it is asked of;
 *   - who sets them: a requester, at any status before acceptance, in the
 *     audit edition only; each change audited with what it was before and
 *     after; nothing changed writes nothing; created with them and copied
 *     forward with them;
 *   - two tenants: a requester of another workspace changes nothing here,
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
    downloadRequestClientFile,
    getEvidenceRequest,
    openEvidenceRequests,
    setEvidenceRequestRestrictions,
    transitionEvidenceRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import {
    addClientRequestColleagues,
    downloadClientRequestFile,
    getClientEvidenceRequest,
    listClientEvidenceRequests,
    submitClientEvidenceRequest,
    uploadClientRequestFile,
} from '@/app-layer/usecases/client-evidence-requests';
import { getClientDashboard } from '@/app-layer/usecases/client-dashboard';
import { getClientMyDay } from '@/app-layer/usecases/evidence-request-my-day';
import { listClientRequestComments } from '@/app-layer/usecases/comments';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'restrictions-it-a';
const B = 'restrictions-it-b';
const C = 'restrictions-it-c';
const ORG = 'restrictions-it-org';
const EMAIL = '@restrictions-it.test';
const PEOPLE = ['auditor', 'auditor2', 'stranger', 'asked', 'colleague', 'manager', 'askedManager', 'bAuditor', 'cAuditor'];

const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let priorAuditId = '';

async function clear() {
    for (const t of [A, B, C]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.comment.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestClientItem.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestTemplate.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: t } });
        await prisma.auditEvidenceRequestSequence.deleteMany({ where: { tenantId: t } });
        await prisma.evidence.deleteMany({ where: { tenantId: t } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: t } });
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

/** A client's upload, its virus check passed, so only the restriction stands between it and a download. */
async function upload(who: string, requestId: string, name: string) {
    const item = await uploadClientRequestFile(ctx[who], requestId, file(name, who), {});
    const row = await prisma.auditEvidenceRequestClientItem.findFirstOrThrow({ where: { id: item.id }, select: { fileRecordId: true } });
    await prisma.fileRecord.update({ where: { id: row.fileRecordId! }, data: { scanStatus: 'CLEAN', scannedAt: new Date() } });
    return item;
}

/** An open request asked of `asked`, `colleague` and `askedManager`, with each client's upload on it. */
async function openRequest(title: string, restrictions?: { visibility?: boolean; downloads?: boolean; colleagues?: boolean }) {
    const r = await createEvidenceRequest(ctx.auditor, {
        auditId,
        title,
        requesteeIds: [people.asked, people.colleague, people.askedManager],
        requesterIds: [people.auditor2],
        ...(restrictions ? { restrictions } : {}),
    });
    await openEvidenceRequests(ctx.auditor, { requestIds: [r.id], notifyByEmail: false });
    return r.id;
}

async function restrictionRows(requestId: string) {
    return prisma.auditLog.findMany({
        where: { tenantId: A, entityId: requestId, action: 'EVIDENCE_REQUEST_RESTRICTIONS_CHANGED' },
        select: { userId: true, detailsJson: true },
        orderBy: { createdAt: 'asc' },
    });
}

beforeAll(async () => {
    process.env.STORAGE_PROVIDER = 'local';
    process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/inflect-test-uploads';
    const { resetStorageProvider } = await import('@/lib/storage');
    resetStorageProvider();
    await clear();
    await prisma.organization.create({ data: { id: ORG, name: 'Audit firm', slug: ORG, productEdition: 'AUDIT' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: ORG } });
    await prisma.tenant.create({ data: { id: C, name: C, slug: C } });
    await member('auditor', A, Role.ADMIN);
    await member('auditor2', A, Role.AUDITOR);
    await member('stranger', A, Role.AUDITOR);
    await member('asked', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('askedManager', A, Role.CLIENT, 'MANAGER');
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('bAuditor', B, Role.ADMIN);
    await member('cAuditor', C, Role.ADMIN);
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    priorAuditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2025 audit', status: 'IN_PROGRESS' } })).id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('all off: today’s behaviour', () => {
    it('a manager not asked reads the request, a colleague’s file downloads, and colleagues can be added', async () => {
        const id = await openRequest('Unrestricted');
        const view = await getEvidenceRequest(ctx.auditor, id);
        expect(view.clientRestrictions).toEqual({
            set: { visibility: false, downloads: false, colleagues: false },
            editable: true,
        });
        const theirs = await upload('colleague', id, 'a.txt');
        const seen = await getClientEvidenceRequest(ctx.manager, id);
        expect(seen.restrictions).toEqual({ visibility: false, downloads: false, colleagues: false });
        expect(seen.actions.REASSIGN).toBe(true);
        expect(seen.items.find((i) => i.id === theirs.id)?.canDownload).toBe(true);
        await expect(downloadClientRequestFile(ctx.asked, id, theirs.id)).resolves.toMatchObject({ originalName: 'a.txt' });
    });
});

describe('visibility (decision 148)', () => {
    let id = '';
    beforeAll(async () => {
        id = await openRequest('Kept to the people asked', { visibility: true });
    });

    it('a manager not asked loses it everywhere a client reads requests', async () => {
        const { requests } = await listClientEvidenceRequests(ctx.manager, {});
        expect(requests.map((r) => r.id)).not.toContain(id);
        await expect(getClientEvidenceRequest(ctx.manager, id)).rejects.toMatchObject({ status: 404 });
        await expect(listClientRequestComments(ctx.manager, id)).rejects.toMatchObject({ status: 404 });
        await expect(addClientRequestColleagues(ctx.manager, id, { userIds: [people.manager] })).rejects.toMatchObject({
            status: 404,
        });
        const dashboard = await getClientDashboard(ctx.manager, { view: 'COMPANY' });
        const myDay = await getClientMyDay(ctx.manager, {});
        expect(JSON.stringify(dashboard)).not.toContain(id);
        expect(JSON.stringify(myDay)).not.toContain(id);
    });

    it('a manager and a contributor it is asked of still read it; the firm reads it as before', async () => {
        await expect(getClientEvidenceRequest(ctx.askedManager, id)).resolves.toMatchObject({
            id,
            restrictions: { visibility: true, downloads: false, colleagues: false },
        });
        await expect(getClientEvidenceRequest(ctx.asked, id)).resolves.toMatchObject({ id });
        await expect(getEvidenceRequest(ctx.stranger, id)).resolves.toMatchObject({ id });
    });

    it('the manager sees it again once the firm turns the restriction off, and loses it when it is back on', async () => {
        await setEvidenceRequestRestrictions(ctx.auditor2, id, { visibility: false });
        await expect(getClientEvidenceRequest(ctx.manager, id)).resolves.toMatchObject({ id });
        await setEvidenceRequestRestrictions(ctx.auditor2, id, { visibility: true });
        await expect(getClientEvidenceRequest(ctx.manager, id)).rejects.toMatchObject({ status: 404 });
    });
});

describe('downloads (decision 149)', () => {
    it('a client user downloads only their own upload; the firm downloads everything', async () => {
        const id = await openRequest('Own files only', { downloads: true });
        const mine = await upload('asked', id, 'mine.txt');
        const theirs = await upload('colleague', id, 'theirs.txt');

        const view = await getClientEvidenceRequest(ctx.asked, id);
        expect(view.items.find((i) => i.id === mine.id)?.canDownload).toBe(true);
        // A colleague's upload is still listed, by name: only its bytes are kept back.
        const shown = view.items.find((i) => i.id === theirs.id);
        expect(shown).toMatchObject({ fileName: 'theirs.txt', canDownload: false });

        await expect(downloadClientRequestFile(ctx.asked, id, mine.id)).resolves.toMatchObject({ originalName: 'mine.txt' });
        await expect(downloadClientRequestFile(ctx.asked, id, theirs.id)).rejects.toMatchObject({
            status: 403,
            details: { reason: 'CLIENT_ITEM_DOWNLOAD_RESTRICTED' },
        });
        // A manager not asked reads the request (visibility is off) but downloads nobody's upload.
        await expect(downloadClientRequestFile(ctx.manager, id, mine.id)).rejects.toMatchObject({ status: 403 });
        const denied = await prisma.auditLog.findMany({
            where: { tenantId: A, entityId: id, action: 'AUTHZ_DENIED', userId: { in: [people.asked, people.manager] } },
            select: { detailsJson: true },
        });
        expect(denied.map((d) => (d.detailsJson as { reason?: string }).reason)).toEqual([
            'CLIENT_ITEM_DOWNLOAD_RESTRICTED',
            'CLIENT_ITEM_DOWNLOAD_RESTRICTED',
        ]);

        // The firm's side is untouched.
        await expect(downloadRequestClientFile(ctx.stranger, id, theirs.id)).resolves.toMatchObject({ originalName: 'theirs.txt' });
    });
});

describe('colleagues (decision 150)', () => {
    it('no client user adds colleagues; the firm still changes who it is asked of', async () => {
        const id = await openRequest('Firm decides who answers', { colleagues: true });
        const view = await getClientEvidenceRequest(ctx.askedManager, id);
        expect(view.actions.REASSIGN).toBe(false);
        await expect(addClientRequestColleagues(ctx.askedManager, id, { userIds: [people.manager] })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'CLIENT_REQUEST_COLLEAGUES_LOCKED' },
        });
        expect(
            await prisma.auditEvidenceRequestRequestee.count({ where: { tenantId: A, requestId: id, userId: people.manager } }),
        ).toBe(0);
        await updateEvidenceRequest(ctx.auditor, id, {
            requesteeIds: [people.asked, people.colleague, people.askedManager, people.manager],
        });
        expect(
            await prisma.auditEvidenceRequestRequestee.count({ where: { tenantId: A, requestId: id, userId: people.manager } }),
        ).toBe(1);
    });
});

describe('who sets them, and when (decision 151)', () => {
    it('a requester sets them, audited with what they were before and after; nothing changed writes nothing', async () => {
        const id = await openRequest('Audited switches');
        const after = await setEvidenceRequestRestrictions(ctx.auditor2, id, { downloads: true, colleagues: true });
        expect(after.clientRestrictions?.set).toEqual({ visibility: false, downloads: true, colleagues: true });
        await setEvidenceRequestRestrictions(ctx.auditor2, id, { downloads: true });
        const rows = await restrictionRows(id);
        expect(rows).toHaveLength(1);
        expect(rows[0].userId).toBe(people.auditor2);
        expect(rows[0].detailsJson).toMatchObject({
            changed: ['downloads', 'colleagues'],
            before: { visibility: false, downloads: false, colleagues: false },
            after: { visibility: false, downloads: true, colleagues: true },
        });
    });

    it('at any status before acceptance, a submitted request included; never once accepted', async () => {
        const id = await openRequest('Through the statuses');
        await uploadClientRequestFile(ctx.asked, id, file('x.txt', 'x'), {});
        const { submittedAt } = await submitClientEvidenceRequest(ctx.asked, id, {});
        await expect(setEvidenceRequestRestrictions(ctx.auditor2, id, { visibility: true })).resolves.toBeTruthy();
        await transitionEvidenceRequest(ctx.auditor2, id, { transition: 'ACCEPT', expectedSubmittedAt: submittedAt! });
        await expect(setEvidenceRequestRestrictions(ctx.auditor2, id, { visibility: false })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'WRONG_STATUS' },
        });
        const accepted = await getEvidenceRequest(ctx.auditor2, id);
        expect(accepted.clientRestrictions).toEqual({
            set: { visibility: true, downloads: false, colleagues: false },
            editable: false,
        });
    });

    it('somebody who is not a requester is refused, and recorded', async () => {
        const id = await openRequest('Not yours');
        await expect(setEvidenceRequestRestrictions(ctx.stranger, id, { visibility: true })).rejects.toMatchObject({
            status: 403,
            details: { reason: 'NOT_A_REQUESTER' },
        });
        expect((await getEvidenceRequest(ctx.stranger, id)).clientRestrictions?.editable).toBe(false);
        expect(
            await prisma.auditLog.count({ where: { tenantId: A, entityId: id, action: 'AUTHZ_DENIED', userId: people.stranger } }),
        ).toBe(1);
    });

    it('a request created with them records them; copying it forward keeps them', async () => {
        const prior = await createEvidenceRequest(ctx.auditor, {
            auditId: priorAuditId,
            title: 'Carried over',
            requesteeIds: [people.asked],
            restrictions: { visibility: true, colleagues: true },
        });
        const created = await prisma.auditLog.findFirst({
            where: { tenantId: A, entityId: prior.id, action: 'EVIDENCE_REQUEST_CREATED' },
            select: { detailsJson: true },
        });
        expect(created?.detailsJson).toMatchObject({ restrictions: { visibility: true, downloads: false, colleagues: true } });
        const copied = await copyEvidenceRequestsForward(ctx.auditor, {
            fromAuditId: priorAuditId,
            toAuditId: auditId,
            requestIds: [prior.id],
        });
        const row = await prisma.auditEvidenceRequest.findFirstOrThrow({
            where: { id: copied.createdIds[0] },
            select: { restrictClientVisibility: true, restrictClientDownloads: true, restrictClientColleagues: true },
        });
        expect(row).toEqual({ restrictClientVisibility: true, restrictClientDownloads: false, restrictClientColleagues: true });
    });

    it('the edit form sets them through the edit rule, as its own audited change', async () => {
        const id = await openRequest('Edited');
        await updateEvidenceRequest(ctx.auditor, id, { title: 'Edited again', restrictions: { visibility: true } });
        const rows = await restrictionRows(id);
        expect(rows).toHaveLength(1);
        expect(rows[0].detailsJson).toMatchObject({ changed: ['visibility'] });
    });
});

describe('outside the audit edition and across tenants', () => {
    it('Inflect Compliance offers none and takes none', async () => {
        const cAudit = (await prisma.audit.create({ data: { tenantId: C, title: 'C audit', status: 'IN_PROGRESS' } })).id;
        const r = await createEvidenceRequest(ctx.cAuditor, { auditId: cAudit, title: 'Plain request' });
        expect((await getEvidenceRequest(ctx.cAuditor, r.id)).clientRestrictions).toBeUndefined();
        await expect(setEvidenceRequestRestrictions(ctx.cAuditor, r.id, { visibility: true })).rejects.toMatchObject({
            status: 403,
        });
        await expect(
            createEvidenceRequest(ctx.cAuditor, { auditId: cAudit, title: 'Restricted', restrictions: { downloads: true } }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(updateEvidenceRequest(ctx.cAuditor, r.id, { restrictions: { colleagues: true } })).rejects.toMatchObject({
            status: 403,
        });
    });

    it('a requester of another workspace finds nothing to restrict here', async () => {
        const id = await openRequest('Not theirs');
        await expect(setEvidenceRequestRestrictions(ctx.bAuditor, id, { visibility: true })).rejects.toMatchObject({
            status: 404,
        });
        const row = await prisma.auditEvidenceRequest.findFirstOrThrow({ where: { id }, select: { restrictClientVisibility: true } });
        expect(row.restrictClientVisibility).toBe(false);
    });
});
