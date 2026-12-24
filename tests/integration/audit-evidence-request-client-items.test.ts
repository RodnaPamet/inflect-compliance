/**
 * Infleqt Audit 3b (#6237) against a real database: what a person at the
 * audited company provides on an evidence request, and what happens to it
 * (owner decisions 61-66).
 *
 *   - a Client asked of a request uploads a file and adds a web link; both are
 *     held on the request alone (no Evidence row), the link's address is
 *     ciphertext at rest and in no audit row;
 *   - a colleague the request is not asked of does not see it, a manager reads
 *     it but adds nothing, nobody removes an item they did not add;
 *   - a removed upload's file record is DELETED;
 *   - submit, recall (back to Open, stamps cleared), submit again, and an
 *     auditor's acceptance puts each item into the register: an Evidence row,
 *     linked to the request, the item stamped; a promoted item stays;
 *   - an acceptance names the submission it reviewed: one the client replaced
 *     since is refused, and nothing reaches the register;
 *   - the request's discussion is shared with the auditors;
 *   - a write that meets a submission, an acceptance or a restriction nobody
 *     has seen yet waits for it and is then refused (4UH);
 *   - the database holds each item's shape and freezes what it holds;
 *   - two tenants: a Client of another workspace reads, adds and downloads
 *     nothing of this one, through the real usecases with its own tenant bound
 *     (`tests/guardrails/tenant-isolation-forward-lock.test.ts`).
 */
import * as fs from 'fs';
import * as path from 'path';
import { Prisma, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { env } from '@/env';
import { hashForLookup } from '@/lib/security/encryption';
import {
    createEvidenceRequest,
    getEvidenceRequest,
    openEvidenceRequests,
    transitionEvidenceRequest,
    downloadRequestClientFile,
    linkEvidenceToRequest,
    unlinkEvidenceFromRequest,
    updateEvidenceRequest,
} from '@/app-layer/usecases/audit-evidence-requests';
import {
    addClientRequestColleagues,
    addClientRequestLink,
    describeClientRequestItem,
    downloadClientRequestFile,
    getClientEvidenceRequest,
    listClientEvidenceRequests,
    recallClientEvidenceRequest,
    removeClientRequestItem,
    submitClientEvidenceRequest,
    uploadClientRequestFile,
} from '@/app-layer/usecases/client-evidence-requests';
import { addClientRequestComment, listComments, listClientRequestComments } from '@/app-layer/usecases/comments';
import type { ClientLevel } from '@/lib/client/scope-rules';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const A = 'client-items-it-a';
const B = 'client-items-it-b';
const EMAIL = '@client-items-it.test';
const SECRET_MARKER = 'leavers-q4-a7f3c9';
const SECRET_URL = `https://share.example.com/s/${SECRET_MARKER}?token=abc123`;

const PEOPLE = ['auditor', 'auditor2', 'editor', 'contributor', 'colleague', 'bystander', 'manager', 'outsider'];
const people: Record<string, string> = {};
const ctx: Record<string, RequestContext> = {};
let auditId = '';
let requestId = '';

async function clear() {
    for (const t of [A, B]) {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: t } });
        await prisma.notification.deleteMany({ where: { tenantId: t } });
        await prisma.comment.deleteMany({ where: { tenantId: t, parentId: { not: null } } });
        await prisma.comment.deleteMany({ where: { tenantId: t } });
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
    // The address is encrypted at rest, so a suffix match finds nothing: delete by the lookup hash.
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
    await member('auditor2', A, Role.AUDITOR);
    await member('editor', A, Role.EDITOR);
    await member('contributor', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('colleague', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('bystander', A, Role.CLIENT, 'CONTRIBUTOR');
    await member('manager', A, Role.CLIENT, 'MANAGER');
    await member('outsider', B, Role.CLIENT, 'MANAGER');
    auditId = (await prisma.audit.create({ data: { tenantId: A, title: 'FY2026 audit', status: 'IN_PROGRESS' } })).id;
    const r = await createEvidenceRequest(ctx.auditor, {
        auditId,
        title: 'Leaver list',
        requesteeIds: [people.contributor, people.colleague],
        requesterIds: [people.auditor2],
    });
    await openEvidenceRequests(ctx.auditor, { requestIds: [r.id], notifyByEmail: false });
    requestId = r.id;
}, 60_000);

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

describe('what the company provides is held on the request', () => {
    let fileItemId = '';
    let linkItemId = '';

    it('the person asked uploads a file and adds a link; neither is in the register yet', async () => {
        const up = await uploadClientRequestFile(ctx.contributor, requestId, file('leavers.txt', 'alice, bob'), { title: 'Leavers Q4' });
        fileItemId = up.id;
        expect(up).toMatchObject({ kind: 'FILE', title: 'Leavers Q4', fileName: 'leavers.txt', addedByMe: true, accepted: false, canRemove: true });

        const link = await addClientRequestLink(ctx.colleague, requestId, { url: SECRET_URL, title: 'HR share' });
        linkItemId = link.id;
        expect(link).toMatchObject({ kind: 'LINK', url: SECRET_URL, addedByMe: true });

        expect(await prisma.evidence.count({ where: { tenantId: A } })).toBe(0);
        const stored = await prisma.$queryRaw<Array<{ url: string }>>`
            SELECT "webAddress" AS url FROM "AuditEvidenceRequestClientItem" WHERE "id" = ${linkItemId}`;
        expect(stored[0].url).not.toContain(SECRET_MARKER);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A } });
        expect(trail.some((row) => JSON.stringify(row).includes(SECRET_MARKER))).toBe(false);
        expect(trail.map((row) => row.action)).toEqual(expect.arrayContaining(['EVIDENCE_REQUEST_CLIENT_ITEM_ADDED']));
    });

    it('an address that is not http(s) is refused, and so is one sanitising would change', async () => {
        await expect(addClientRequestLink(ctx.contributor, requestId, { url: 'javascript:alert(1)' })).rejects.toMatchObject({ status: 400 });
        await expect(addClientRequestLink(ctx.contributor, requestId, { url: 'https://x.example/<b>' })).rejects.toMatchObject({ status: 400 });
    });

    it('somebody it is not asked of does not see it; a manager reads it and adds nothing', async () => {
        await expect(getClientEvidenceRequest(ctx.bystander, requestId)).rejects.toMatchObject({ status: 404 });
        expect((await listClientEvidenceRequests(ctx.bystander, {})).requests).toEqual([]);
        await expect(uploadClientRequestFile(ctx.bystander, requestId, file('x.txt', 'x'), {})).rejects.toMatchObject({ status: 404 });

        const view = await getClientEvidenceRequest(ctx.manager, requestId);
        expect(view.items.map((i) => i.id).sort()).toEqual([fileItemId, linkItemId].sort());
        expect(view.actions).toMatchObject({ LINK: false, SUBMIT: false, REASSIGN: true });
        await expect(addClientRequestLink(ctx.manager, requestId, { url: 'https://x.example/a' })).rejects.toMatchObject({
            status: 403,
        });
        // The manager's list holds it, and only the person asked sees "asked of me".
        expect((await listClientEvidenceRequests(ctx.manager, { mine: true })).requests).toEqual([]);
        expect((await listClientEvidenceRequests(ctx.contributor, { mine: true })).requests.map((r) => r.id)).toEqual([requestId]);
    });

    it('nobody removes an item they did not add', async () => {
        await expect(removeClientRequestItem(ctx.contributor, requestId, linkItemId)).rejects.toMatchObject({ status: 403 });
        const denial = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: requestId } });
        expect(denial).not.toBeNull();
    });

    it('a removed upload is deleted: the item goes and its file record is DELETED', async () => {
        const extra = await uploadClientRequestFile(ctx.contributor, requestId, file('wrong.txt', 'oops'), {});
        const row = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: extra.id } });
        await removeClientRequestItem(ctx.contributor, requestId, extra.id);
        expect(await prisma.auditEvidenceRequestClientItem.findUnique({ where: { id: extra.id } })).toBeNull();
        const record = await prisma.fileRecord.findUniqueOrThrow({ where: { id: row.fileRecordId! } });
        expect(record.status).toBe('DELETED');
    });

    it('both sides download an upload once it is scanned; the bytes are what was uploaded', async () => {
        const read = async (p: Promise<{ mode: string; stream?: NodeJS.ReadableStream }>) => {
            const served = await p;
            expect(served.mode).toBe('stream');
            const chunks: Buffer[] = [];
            for await (const c of served.stream as AsyncIterable<Buffer>) chunks.push(Buffer.from(c));
            return Buffer.concat(chunks).toString('utf8');
        };
        const item = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: fileItemId } });
        const record = await prisma.fileRecord.findUniqueOrThrow({ where: { id: item.fileRecordId! } });
        if (record.scanStatus === 'PENDING') {
            // Not yet scanned: refused, as every file read is under strict scanning.
            await expect(downloadClientRequestFile(ctx.manager, requestId, fileItemId)).rejects.toMatchObject({ status: 403 });
            await prisma.fileRecord.update({ where: { id: record.id }, data: { scanStatus: 'CLEAN', scannedAt: new Date() } });
        }
        expect(await read(downloadClientRequestFile(ctx.manager, requestId, fileItemId))).toBe('alice, bob');
        expect(await read(downloadRequestClientFile(ctx.auditor, requestId, fileItemId))).toBe('alice, bob');
        // A custom role that may not take evidence files takes this one no more than any other.
        for (const off of [{ view: false }, { download: false }]) {
            const restricted = makeRequestContext('AUDITOR', {
                ...ctx.auditor,
                appPermissions: {
                    ...ctx.auditor.appPermissions,
                    evidence: { ...ctx.auditor.appPermissions.evidence, ...off },
                },
            });
            await expect(downloadRequestClientFile(restricted, requestId, fileItemId)).rejects.toMatchObject({ status: 403 });
        }
    });

    it('submit, recall, submit: the request goes back to Open with its stamps cleared, and the auditors are told', async () => {
        const submitted = await submitClientEvidenceRequest(ctx.contributor, requestId, { responseNote: 'Attached.' });
        expect(submitted.status).toBe('SUBMITTED');
        expect(submitted.actions.RECALL).toBe(true);
        // Nothing is added to a submitted request.
        await expect(addClientRequestLink(ctx.contributor, requestId, { url: 'https://x.example/b' })).rejects.toMatchObject({
            status: 409,
        });

        const recalled = await recallClientEvidenceRequest(ctx.manager, requestId);
        expect(recalled.status).toBe('OPEN');
        const row = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId } });
        expect([row.submittedAt, row.submittedByUserId]).toEqual([null, null]);
        const bells = await prisma.notification.findMany({ where: { tenantId: A, title: 'Evidence request recalled' } });
        expect(bells.map((n) => n.userId).sort()).toEqual([people.auditor, people.auditor2].sort());
        await expect(recallClientEvidenceRequest(ctx.manager, requestId)).rejects.toMatchObject({ status: 409 });

        expect((await submitClientEvidenceRequest(ctx.colleague, requestId, {})).status).toBe('SUBMITTED');
    });

    it('accepting puts every item into the register, linked to the request; a promoted item stays', async () => {
        const read = await getEvidenceRequest(ctx.auditor, requestId);
        const accepted = await transitionEvidenceRequest(ctx.auditor, requestId, {
            transition: 'ACCEPT',
            expectedSubmittedAt: read.submittedAt!,
        });
        expect(accepted.status).toBe('ACCEPTED');
        const items = await prisma.auditEvidenceRequestClientItem.findMany({ where: { tenantId: A, requestId } });
        expect(items).toHaveLength(2);
        expect(items.every((i) => i.promotedEvidenceId && i.promotedAt)).toBe(true);
        const evidence = await prisma.evidence.findMany({ where: { tenantId: A }, orderBy: { createdAt: 'asc' } });
        expect(evidence.map((e) => e.type).sort()).toEqual(['FILE', 'LINK']);
        const fileItem = items.find((i) => i.kind === 'FILE')!;
        expect(evidence.find((e) => e.type === 'FILE')!.fileRecordId).toBe(fileItem.fileRecordId);
        const view = await getEvidenceRequest(ctx.auditor, requestId);
        expect(view.evidence.map((e) => e.id).sort()).toEqual(evidence.map((e) => e.id).sort());
        expect(view.clientItems.every((i) => i.promotedEvidenceId !== null)).toBe(true);

        // Reopened, the item is still in the register and its adder cannot take it away.
        await transitionEvidenceRequest(ctx.auditor, requestId, { transition: 'REOPEN', reason: 'One more file' });
        await expect(removeClientRequestItem(ctx.contributor, requestId, fileItemId)).rejects.toMatchObject({ status: 409 });
    });

    it('the discussion is the auditors’ thread: a Client posts and the auditors read it', async () => {
        await addClientRequestComment(ctx.contributor, requestId, { body: 'Uploaded the Q4 list.' });
        const auditorView = await listComments(ctx.auditor, { type: 'EVIDENCE_REQUEST', id: requestId });
        expect(auditorView.threads.map((th) => th.body)).toContain('Uploaded the Q4 list.');
        const clientView = await listClientRequestComments(ctx.manager, requestId);
        expect(clientView.canComment).toBe(false);
        await expect(addClientRequestComment(ctx.manager, requestId, { body: 'x' })).rejects.toMatchObject({ status: 403 });
    });
});

describe('an acceptance names the submission it reviewed', () => {
    let id = '';

    beforeEach(async () => {
        id = (
            await createEvidenceRequest(ctx.auditor, {
                auditId,
                title: 'Access review',
                requesteeIds: [people.contributor, people.colleague],
                open: true,
            })
        ).id;
    });

    const evidenceNamed = (title: string) => prisma.evidence.count({ where: { tenantId: A, title } });
    const reasonOf = (work: Promise<unknown>) =>
        work.then(
            () => 'DONE',
            (err: { status?: number; details?: { reason?: string } }) => `${err.status} ${err.details?.reason}`,
        );

    it('refuses one the client replaced since, and takes nothing into the register', async () => {
        const first = await addClientRequestLink(ctx.contributor, id, { url: 'https://x.example/first', title: 'First list' });
        await submitClientEvidenceRequest(ctx.contributor, id, {});
        const read = await getEvidenceRequest(ctx.auditor, id);
        expect(read.clientItems.map((i) => i.title)).toEqual(['First list']);

        await recallClientEvidenceRequest(ctx.manager, id);
        await removeClientRequestItem(ctx.contributor, id, first.id);
        await addClientRequestLink(ctx.contributor, id, { url: 'https://x.example/second', title: 'Second list' });
        await submitClientEvidenceRequest(ctx.contributor, id, {});

        expect(
            await reasonOf(transitionEvidenceRequest(ctx.auditor, id, { transition: 'ACCEPT', expectedSubmittedAt: read.submittedAt! })),
        ).toBe('409 EVIDENCE_REQUEST_CHANGED');
        expect(
            await reasonOf(
                transitionEvidenceRequest(ctx.auditor, id, {
                    transition: 'RETURN',
                    reason: 'The first list is the wrong quarter',
                    expectedSubmittedAt: read.submittedAt!,
                }),
            ),
        ).toBe('409 EVIDENCE_REQUEST_CHANGED');
        expect((await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id } })).status).toBe('SUBMITTED');
        expect([await evidenceNamed('First list'), await evidenceNamed('Second list')]).toEqual([0, 0]);

        // Read again, the submission now on the request is accepted.
        const again = await getEvidenceRequest(ctx.auditor, id);
        const accepted = await transitionEvidenceRequest(ctx.auditor, id, { transition: 'ACCEPT', expectedSubmittedAt: again.submittedAt! });
        expect(accepted.status).toBe('ACCEPTED');
        expect([await evidenceNamed('First list'), await evidenceNamed('Second list')]).toEqual([0, 1]);
    });

    it('is refused by name when it says nothing of the submission and the client gave something', async () => {
        await addClientRequestLink(ctx.contributor, id, { url: 'https://x.example/only', title: 'Only list' });
        await submitClientEvidenceRequest(ctx.contributor, id, {});
        expect(await reasonOf(transitionEvidenceRequest(ctx.auditor, id, { transition: 'ACCEPT' }))).toBe('400 SUBMISSION_NOT_NAMED');
        expect(await evidenceNamed('Only list')).toBe(0);
    });

    it('needs no submission named where the client gave only an answer in words', async () => {
        await submitClientEvidenceRequest(ctx.contributor, id, { responseNote: 'There were no leavers.' });
        expect((await transitionEvidenceRequest(ctx.auditor, id, { transition: 'ACCEPT' })).status).toBe('ACCEPTED');
    });
});

describe('a write that meets somebody else’s change to the request (4UH)', () => {
    let id = '';
    let mineId = '';

    beforeEach(async () => {
        const r = await createEvidenceRequest(ctx.auditor, {
            auditId,
            title: 'Bank letters',
            requesteeIds: [people.contributor, people.colleague],
            open: true,
        });
        id = r.id;
        mineId = (await addClientRequestLink(ctx.contributor, id, { url: 'https://x.example/mine' })).id;
    });

    /**
     * Run `act` while `change` is written and not yet committed, then commit
     * it. The act either waits for that change (the backend waits on ours) or
     * has finished without seeing it. Returns `DONE`, or why it was refused.
     */
    async function meeting(change: (tx: Prisma.TransactionClient) => Promise<unknown>, act: () => Promise<unknown>): Promise<string> {
        let outcome: Promise<string> = Promise.resolve('NOT_RUN');
        let finished = false;
        await prisma.$transaction(
            async (tx) => {
                await change(tx);
                outcome = act()
                    .then(
                        () => 'DONE',
                        (err: { details?: { reason?: string }; message?: string }) => err.details?.reason ?? String(err.message),
                    )
                    .finally(() => {
                        finished = true;
                    });
                for (let i = 0; i < 200 && !finished; i += 1) {
                    const [row] = await tx.$queryRaw<Array<{ waiting: number }>>`
                        SELECT count(*)::int AS waiting FROM pg_stat_activity
                        WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
                    if (row.waiting > 0) break;
                    await new Promise((resolve) => setTimeout(resolve, 25));
                }
            },
            { timeout: 20_000 },
        );
        return outcome;
    }

    /** A colleague's submission, written and not yet committed. */
    const submission = (tx: Prisma.TransactionClient) =>
        tx.auditEvidenceRequest.updateMany({
            where: { id, tenantId: A },
            data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: people.colleague },
        });
    const itemIds = async () =>
        (await prisma.auditEvidenceRequestClientItem.findMany({ where: { tenantId: A, requestId: id }, select: { id: true } })).map((i) => i.id);

    it('a link is not added to a request submitted in the meantime', async () => {
        expect(await meeting(submission, () => addClientRequestLink(ctx.contributor, id, { url: 'https://x.example/late' }))).toBe(
            'CLIENT_REQUEST_WRONG_STATUS',
        );
        expect(await itemIds()).toEqual([mineId]);
    });

    it('an upload is refused at its last step, and its bytes are dropped', async () => {
        // The names carry this run's stamp: the upload folder outlives the test.
        const [inTime, tooLate] = [`in-time-${Date.now()}.txt`, `too-late-${Date.now()}.txt`];
        // The root the local provider writes under: FILE_STORAGE_ROOT first, as CI sets it.
        const root = path.resolve(env.FILE_STORAGE_ROOT || env.UPLOAD_DIR);
        const storedAs = (name: string) =>
            fs.readdirSync(path.join(root, 'tenants', A), { recursive: true }).filter((f) => String(f).endsWith(name)).length;
        await uploadClientRequestFile(ctx.contributor, id, file(inTime, 'in time'), {});
        const before = (await itemIds()).length;
        expect(await meeting(submission, () => uploadClientRequestFile(ctx.contributor, id, file(tooLate, 'too late'), {}))).toBe(
            'CLIENT_REQUEST_WRONG_STATUS',
        );
        expect(await itemIds()).toHaveLength(before);
        expect(await prisma.fileRecord.count({ where: { tenantId: A, originalName: tooLate } })).toBe(0);
        expect([storedAs(inTime), storedAs(tooLate)]).toEqual([1, 0]);
    });

    it('an item is neither removed nor described once the request was submitted', async () => {
        expect(await meeting(submission, () => removeClientRequestItem(ctx.contributor, id, mineId))).toBe('CLIENT_REQUEST_WRONG_STATUS');
        expect(await itemIds()).toEqual([mineId]);
        await recallClientEvidenceRequest(ctx.manager, id);
        expect(
            await meeting(submission, () => describeClientRequestItem(ctx.contributor, id, mineId, { description: 'The March letter' })),
        ).toBe('CLIENT_REQUEST_WRONG_STATUS');
        const item = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: mineId } });
        expect(item.itemDescription).toBeNull();
    });

    it('a request whose last item is being removed is not submitted empty', async () => {
        const removal = async (tx: Prisma.TransactionClient) => {
            await tx.$queryRaw`SELECT "id" FROM "AuditEvidenceRequest" WHERE "id" = ${id} FOR UPDATE`;
            await tx.auditEvidenceRequestClientItem.deleteMany({ where: { id: mineId } });
        };
        expect(await meeting(removal, () => submitClientEvidenceRequest(ctx.colleague, id, {}))).toBe('NOTHING_SUBMITTED');
        expect((await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id } })).status).toBe('OPEN');
    });

    it('evidence is neither linked nor taken off once the request was submitted', async () => {
        const evidence = async (title: string) =>
            (await prisma.evidence.create({ data: { tenantId: A, title, type: 'TEXT', content: 'x' } })).id;
        const [linked, late] = [await evidence('Linked in time'), await evidence('Linked too late')];
        await updateEvidenceRequest(ctx.auditor, id, { requesteeIds: [people.editor, people.contributor, people.colleague] });
        await linkEvidenceToRequest(ctx.editor, id, linked);
        expect(await meeting(submission, () => linkEvidenceToRequest(ctx.editor, id, late))).toBe('WRONG_STATUS');
        await recallClientEvidenceRequest(ctx.manager, id);
        expect(await meeting(submission, () => unlinkEvidenceFromRequest(ctx.editor, id, linked))).toBe('WRONG_STATUS');
        const links = await prisma.auditEvidenceRequestEvidence.findMany({ where: { tenantId: A, requestId: id } });
        expect(links.map((l) => l.evidenceId)).toEqual([linked]);
    });

    it('a recall is refused once the auditors decided', async () => {
        await submitClientEvidenceRequest(ctx.contributor, id, {});
        const acceptance = (tx: Prisma.TransactionClient) =>
            tx.auditEvidenceRequest.updateMany({
                where: { id, tenantId: A },
                data: { status: 'ACCEPTED', decidedAt: new Date(), decidedByUserId: people.auditor },
            });
        expect(await meeting(acceptance, () => recallClientEvidenceRequest(ctx.manager, id))).toBe('CLIENT_REQUEST_WRONG_STATUS');
    });

    it('no colleague is added once the firm keeps the people to itself', async () => {
        const restriction = (tx: Prisma.TransactionClient) =>
            tx.auditEvidenceRequest.updateMany({ where: { id, tenantId: A }, data: { restrictClientColleagues: true } });
        expect(await meeting(restriction, () => addClientRequestColleagues(ctx.manager, id, { userIds: [people.bystander] }))).toBe(
            'CLIENT_REQUEST_COLLEAGUES_LOCKED',
        );
        const asked = await prisma.auditEvidenceRequestRequestee.findMany({ where: { tenantId: A, requestId: id } });
        expect(asked.map((p) => p.userId)).not.toContain(people.bystander);
    });
});

describe('the database holds an item’s shape and what it holds', () => {
    it('a link with a file record, or a file without one, is refused', async () => {
        const record = await prisma.fileRecord.findFirstOrThrow({ where: { tenantId: A, status: 'STORED' } });
        await expect(
            prisma.$executeRaw`INSERT INTO "AuditEvidenceRequestClientItem" ("id","tenantId","requestId","kind","fileRecordId","webAddress","title","addedByUserId")
                VALUES ('bad-1', ${A}, ${requestId}, 'LINK', ${record.id}, 'x', 't', ${people.contributor})`,
        ).rejects.toThrow(/AuditEvidenceRequestClientItem_kind_shape/);
        await expect(
            prisma.$executeRaw`INSERT INTO "AuditEvidenceRequestClientItem" ("id","tenantId","requestId","kind","title","addedByUserId")
                VALUES ('bad-2', ${A}, ${requestId}, 'FILE', 't', ${people.contributor})`,
        ).rejects.toThrow(/AuditEvidenceRequestClientItem_kind_shape/);
    });

    it('what an item holds and who added it never change', async () => {
        const item = await prisma.auditEvidenceRequestClientItem.findFirstOrThrow({ where: { tenantId: A } });
        await expect(
            prisma.$executeRaw`UPDATE "AuditEvidenceRequestClientItem" SET "title" = 'changed' WHERE "id" = ${item.id}`,
        ).rejects.toThrow(/EVIDENCE_REQUEST_CLIENT_ITEM_IMMUTABLE/);
        await expect(
            prisma.$executeRaw`UPDATE "AuditEvidenceRequestClientItem" SET "addedByUserId" = ${people.manager} WHERE "id" = ${item.id}`,
        ).rejects.toThrow(/EVIDENCE_REQUEST_CLIENT_ITEM_IMMUTABLE/);
    });
});

describe('two tenants', () => {
    it('a Client of another workspace reads, adds and downloads nothing here', async () => {
        expect((await listClientEvidenceRequests(ctx.outsider, {})).requests).toEqual([]);
        await expect(getClientEvidenceRequest(ctx.outsider, requestId)).rejects.toMatchObject({ status: 404 });
        await expect(addClientRequestLink(ctx.outsider, requestId, { url: 'https://x.example/c' })).rejects.toMatchObject({
            status: 404,
        });
        const item = await prisma.auditEvidenceRequestClientItem.findFirstOrThrow({ where: { tenantId: A, kind: 'FILE' } });
        await expect(downloadClientRequestFile(ctx.outsider, requestId, item.id)).rejects.toMatchObject({ status: 404 });
        await expect(removeClientRequestItem(ctx.outsider, requestId, item.id)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.auditEvidenceRequestClientItem.count({ where: { tenantId: B } })).toBe(0);
    });

    it('a context with no Client authority reads nothing, whatever its role', async () => {
        const noClient = makeRequestContext(Role.CLIENT, { tenantId: A, tenantSlug: A, userId: people.contributor });
        await expect(listClientEvidenceRequests(noClient, {})).rejects.toMatchObject({ status: 404 });
        await expect(getClientEvidenceRequest(noClient, requestId)).rejects.toMatchObject({ status: 404 });
    });
});
