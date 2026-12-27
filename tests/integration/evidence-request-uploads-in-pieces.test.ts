/**
 * A file of any size on an evidence request (Infleqt Audit 5): a Client's, and
 * the audit firm's template. Each comes through a door of its own, and what
 * happens when the request moves while the file is on its way is decided here:
 *
 *   - submitted, or its audit closed: every step is refused, the upload waits,
 *     and it goes on once the request takes files again;
 *   - gone, or no longer the person's to see: the upload ends and frees its place;
 *   - closed after the last piece arrived: the file is refused by name;
 *   - a person cannot submit past their own unfinished file;
 *   - of a submission and a last piece at the same moment one waits for the
 *     other, so a file that has arrived is never lost to one.
 */
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { finishStoredUpload } from '@/app-layer/services/stored-upload-finish';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import type { UploadDoor } from '@/app-layer/services/stored-upload-rules';
import { transitionEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import {
    CLIENT_ITEM_CAP,
    CLIENT_UPLOADS,
    getClientEvidenceRequest,
    recallClientEvidenceRequest,
    submitClientEvidenceRequest,
} from '@/app-layer/usecases/client-evidence-requests';
import { addRequestTemplate, REQUEST_TEMPLATE_UPLOADS } from '@/app-layer/usecases/evidence-request-templates';
import {
    addressUploadParts,
    cancelStoredUpload,
    completeStoredUpload,
    getStoredUpload,
    listStoredUploads,
    startStoredUpload,
    type StoredUploadView,
} from '@/app-layer/usecases/stored-uploads';
import { takeFinishingTurn } from '@/app-layer/services/stored-upload-turn';
import { getProviderByName, getStorageProvider } from '@/lib/storage';
import { prismaTestClient } from '../helpers/db';
import { evidenceRequestWorld, textFile, type Scene } from '../helpers/evidence-request-world';
import { freshBytes, sendParts, sha256, start } from '../helpers/pieces-fixture';

jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: jest.fn(async () => ({ id: 'job' })) }));
jest.setTimeout(60_000);

const prisma: PrismaClient = prismaTestClient();
const world = evidenceRequestWorld(prisma);

beforeAll(() => world.open());
afterAll(async () => {
    await world.close();
    await prisma.$disconnect();
});

let s: Scene;
let manager: RequestContext;
let contributor: RequestContext;
let auditor: RequestContext;
beforeEach(async () => {
    s = await world.scene('home', 'OPEN');
    [manager, contributor, auditor] = [world.ctx('home', 'manager'), world.ctx('home', 'contributor'), world.ctx('home', 'auditor')];
    // The scene's own files on their way would count.
    await prisma.storedUpload.updateMany({ where: { tenantId: auditor.tenantId, status: 'OPEN' }, data: { status: 'CANCELLED', endedAt: new Date() } });
});

const PURPOSE = new Map<UploadDoor, 'CLIENT_REQUEST_FILE' | 'REQUEST_TEMPLATE_FILE'>([
    [CLIENT_UPLOADS, 'CLIENT_REQUEST_FILE'],
    [REQUEST_TEMPLATE_UPLOADS, 'REQUEST_TEMPLATE_FILE'],
]);
const begin = (ctx: RequestContext, door: UploadDoor, bytes = freshBytes(200), details?: object) =>
    start(ctx, bytes, { purpose: PURPOSE.get(door), targetId: s.request, details }, door);

/** Every piece sent, and the upload sealed. */
async function sealed(ctx: RequestContext, door: UploadDoor, bytes = freshBytes(200), details?: object): Promise<StoredUploadView> {
    const upload = await begin(ctx, door, bytes, details);
    await sendParts(ctx, upload, bytes, undefined, door);
    return completeStoredUpload(ctx, door, upload.id);
}
const finish = (upload: { id: string }) => finishStoredUpload({ tenantId: auditor.tenantId, uploadId: upload.id });
const refusal = (reason: string, status = 409) => ({ status, details: expect.objectContaining({ reason }) });
/** Submitted past the rule that would hold it back, as a request submitted at that very moment is. */
const submitted = () => prisma.auditEvidenceRequest.update({
    where: { id: s.request }, data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: manager.userId },
});
const closeAudit = () => prisma.audit.update({ where: { id: s.audit }, data: { status: 'COMPLETED' } });
const rowOf = (upload: { id: string }) => prisma.storedUpload.findUniqueOrThrow({ where: { id: upload.id } });

/** Every step a page takes with an open upload. */
const steps = (ctx: RequestContext, door: UploadDoor, id: string) => ({
    start: () => begin(ctx, door),
    look: () => getStoredUpload(ctx, door, id),
    address: () => addressUploadParts(ctx, door, id, [1]),
    complete: () => completeStoredUpload(ctx, door, id),
});

describe('a Client’s file', () => {
    it('becomes an item of the request, as an ordinary upload does, and keeps a record of its own', async () => {
        const bytes = freshBytes(300);
        const first = await sealed(contributor, CLIENT_UPLOADS, bytes, { title: ' March <b>leavers</b> ', description: 'From HR' });
        expect(await finish(first)).toEqual({ outcome: 'DONE' });
        const second = await sealed(manager, CLIENT_UPLOADS, bytes);
        expect(await finish(second)).toEqual({ outcome: 'DONE' });

        const { items } = await getClientEvidenceRequest(manager, s.request);
        expect(items.find((i) => i.title === 'March leavers')).toMatchObject({ kind: 'FILE', description: 'From HR', canRemove: false });
        const [a, b] = await Promise.all([rowOf(first), rowOf(second)]);
        const rows = await prisma.auditEvidenceRequestClientItem.findMany({
            where: { id: { in: [a.resultRecordId!, b.resultRecordId!] } },
            select: { fileRecordId: true, title: true, addedByUserId: true, fileRecord: { select: { sha256: true, pathKey: true, status: true } } },
        });
        // The same bytes twice are two files: removing one never deletes the other's.
        expect(new Set(rows.map((r) => r.fileRecordId)).size).toBe(2);
        expect(rows.map((r) => r.fileRecord!.sha256)).toEqual([sha256(bytes), sha256(bytes)]);
        expect(rows.find((r) => r.addedByUserId === manager.userId)?.title).toBe('report.pdf');
        expect(await prisma.auditLog.count({
            where: { tenantId: auditor.tenantId, action: 'EVIDENCE_REQUEST_CLIENT_ITEM_ADDED', userId: contributor.userId, entityId: s.request },
        })).toBe(1);
    });

    it('waits while a colleague has submitted the request, and goes on when it is recalled or returned', async () => {
        const bytes = freshBytes(200);
        const upload = await begin(contributor, CLIENT_UPLOADS, bytes);
        await submitClientEvidenceRequest(manager, s.request, { responseNote: 'Done' });
        for (const step of Object.values(steps(contributor, CLIENT_UPLOADS, upload.id))) {
            await expect(step()).rejects.toMatchObject(refusal('CLIENT_REQUEST_WRONG_STATUS'));
        }
        expect(await rowOf(upload)).toMatchObject({ status: 'OPEN' });

        await recallClientEvidenceRequest(manager, s.request);
        await sendParts(contributor, upload, bytes, undefined, CLIENT_UPLOADS);
        await submitClientEvidenceRequest(manager, s.request, { responseNote: 'Done' });
        const { submittedAt } = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: s.request } });
        await transitionEvidenceRequest(auditor, s.request, { transition: 'RETURN', reason: 'Add March', expectedSubmittedAt: submittedAt!.toISOString() });
        expect(await finish(await completeStoredUpload(contributor, CLIENT_UPLOADS, upload.id))).toEqual({ outcome: 'DONE' });
    });

    it('waits while its audit is closed', async () => {
        const upload = await begin(contributor, CLIENT_UPLOADS);
        await closeAudit();
        for (const step of Object.values(steps(contributor, CLIENT_UPLOADS, upload.id))) {
            await expect(step()).rejects.toMatchObject(refusal('CLIENT_AUDIT_READ_ONLY'));
        }
        expect(await rowOf(upload)).toMatchObject({ status: 'OPEN' });
    });

    it.each([
        ['cancelled', () => transitionEvidenceRequest(auditor, s.request, { transition: 'CANCEL' })],
        ['deleted', () => prisma.auditEvidenceRequest.delete({ where: { id: s.request } })],
        ['no longer asked of them', () => prisma.auditEvidenceRequestRequestee.deleteMany({ where: { requestId: s.request, userId: contributor.userId } })],
    ])('ends when the request is %s, gives up its bytes and frees its place', async (_what, move) => {
        const bytes = freshBytes(200);
        const uploads = [await begin(contributor, CLIENT_UPLOADS, bytes), await begin(contributor, CLIENT_UPLOADS), await begin(contributor, CLIENT_UPLOADS)];
        await sendParts(contributor, uploads[0], bytes, undefined, CLIENT_UPLOADS);
        await move();

        expect(await getStoredUpload(contributor, CLIENT_UPLOADS, uploads[0].id)).toMatchObject({
            status: 'FAILED', failure: { code: 'TARGET_GONE', message: 'The record this file was sent for no longer takes files, so it was not saved.' },
        });
        expect(await completeStoredUpload(contributor, CLIENT_UPLOADS, uploads[1].id)).toMatchObject({ status: 'FAILED' });
        await expect(addressUploadParts(contributor, CLIENT_UPLOADS, uploads[2].id, [1])).rejects.toMatchObject(refusal('UPLOAD_NOT_OPEN'));
        for (const upload of uploads) expect(await rowOf(upload)).toMatchObject({ status: 'FAILED', failureCode: 'TARGET_GONE', storeClearedAt: expect.any(Date) });
    });

    it.each([
        ['submitted', submitted, 'REQUEST_CLOSED'],
        ['of a closed audit', closeAudit, 'REQUEST_CLOSED'],
        ['deleted', () => prisma.auditEvidenceRequest.delete({ where: { id: s.request } }), 'TARGET_GONE'],
        ['taken from them', () => prisma.auditEvidenceRequestRequestee.deleteMany({ where: { requestId: s.request, userId: contributor.userId } }), 'TARGET_GONE'],
        ['of a workspace they left', () => prisma.tenantMembership.updateMany({ where: { tenantId: contributor.tenantId, userId: contributor.userId }, data: { status: 'DEACTIVATED' } }), 'UPLOADER_LEFT'],
    ])('is refused by name when the request is %s before the file is saved', async (_what, move, failureCode) => {
        const upload = await sealed(contributor, CLIENT_UPLOADS);
        await move();
        expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode });
        await prisma.tenantMembership.updateMany({ where: { tenantId: contributor.tenantId, userId: contributor.userId }, data: { status: 'ACTIVE' } });

        expect(await prisma.auditEvidenceRequestClientItem.count({ where: { requestId: s.request, addedByUserId: contributor.userId } })).toBe(0);
        const { pathKey } = await rowOf(upload);
        expect(await prisma.fileRecord.count({ where: { pathKey } })).toBe(0);
        await expect(getStorageProvider().head(pathKey)).rejects.toThrow();
    });

    it('is not saved once the workspace is no longer an audit firm’s', async () => {
        const upload = await sealed(contributor, CLIENT_UPLOADS);
        const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: auditor.tenantId } });
        await prisma.organization.update({ where: { id: organizationId! }, data: { productEdition: 'COMPLIANCE' } });
        try {
            expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode: 'UPLOADER_LEFT' });
        } finally {
            await prisma.organization.update({ where: { id: organizationId! }, data: { productEdition: 'AUDIT' } });
        }
    });

    it('is refused by a request that is full, at the start and when it is saved', async () => {
        const upload = await sealed(contributor, CLIENT_UPLOADS);
        const held = await prisma.auditEvidenceRequestClientItem.count({ where: { requestId: s.request } });
        await prisma.auditEvidenceRequestClientItem.createMany({
            data: Array.from({ length: CLIENT_ITEM_CAP - held }, (_, i) => ({
                tenantId: auditor.tenantId, requestId: s.request, kind: 'LINK' as const, title: `Link ${i}`, webAddress: 'https://example.test', addedByUserId: manager.userId,
            })),
        });
        expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode: 'REQUEST_FULL' });
        await expect(begin(contributor, CLIENT_UPLOADS)).rejects.toMatchObject(refusal('CLIENT_ITEM_CAP_REACHED', 400));
    });

    it('refuses a kind of file the ordinary upload refuses, and text longer than it takes', async () => {
        const file = { purpose: 'CLIENT_REQUEST_FILE' as const, targetId: s.request, fileName: 'x', sizeBytes: 9 };
        await expect(startStoredUpload(contributor, CLIENT_UPLOADS, { ...file, mimeType: 'application/x-msdownload' })).rejects.toMatchObject({ status: 400, message: 'FILE_TYPE_NOT_ALLOWED' });
        await expect(startStoredUpload(contributor, CLIENT_UPLOADS, { ...file, mimeType: 'application/pdf', details: { description: 'x'.repeat(501) } })).rejects.toMatchObject({ status: 400 });
        expect(await listStoredUploads(contributor, CLIENT_UPLOADS)).toEqual([]);
    });
});

describe('submitting while a file is on its way', () => {
    const submit = (ctx: RequestContext) => submitClientEvidenceRequest(ctx, s.request, { responseNote: 'Done' });
    /** An upload to the request, for a moment no caller can bring about. */
    const rowFor = (ctx: RequestContext, n: number) => ({
        tenantId: ctx.tenantId, uploadedByUserId: ctx.userId, uploadPurpose: 'CLIENT_REQUEST_FILE', targetId: s.request, originalName: 'a.pdf', mimeType: 'application/pdf',
        sizeBytes: 9, partSizeBytes: 9, partCount: 1, pathKey: `tenants/${ctx.tenantId}/evidence/${s.mark}-${n}`, storageProvider: 'local', expiresAt: new Date(),
    });

    it('is refused for the person’s own unfinished file until they cancel it', async () => {
        const upload = await begin(contributor, CLIENT_UPLOADS);
        await expect(submit(contributor)).rejects.toMatchObject(refusal('FILE_ON_ITS_WAY'));
        await cancelStoredUpload(contributor, CLIENT_UPLOADS, upload.id);
        await expect(submit(contributor)).resolves.toMatchObject({ status: 'SUBMITTED' });
    });

    it('is refused to everybody while an arrived file is being saved, and not for ever', async () => {
        const upload = await sealed(contributor, CLIENT_UPLOADS);
        await expect(submit(manager)).rejects.toMatchObject(refusal('FILE_ON_ITS_WAY'));
        await finish(upload);
        await expect(submit(manager)).resolves.toMatchObject({ status: 'SUBMITTED' });
    });

    it('takes no file whose request was submitted as the last piece was counted, and keeps all of it', async () => {
        const bytes = freshBytes(200);
        const upload = await begin(contributor, CLIENT_UPLOADS, bytes);
        await sendParts(contributor, upload, bytes, undefined, CLIENT_UPLOADS);
        const store = getProviderByName('local');
        const listParts = store.listParts.bind(store);
        jest.spyOn(store, 'listParts').mockImplementationOnce(async (...args) => {
            const held = await listParts(...args);
            await submit(manager);
            return held;
        });
        await expect(completeStoredUpload(contributor, CLIENT_UPLOADS, upload.id)).rejects.toMatchObject(refusal('CLIENT_REQUEST_WRONG_STATUS'));
        expect(await rowOf(upload)).toMatchObject({ status: 'OPEN', receivedAt: null });

        await recallClientEvidenceRequest(manager, s.request);
        expect(await getStoredUpload(contributor, CLIENT_UPLOADS, upload.id)).toMatchObject({ sentParts: [1] });
        expect(await finish(await completeStoredUpload(contributor, CLIENT_UPLOADS, upload.id))).toEqual({ outcome: 'DONE' });
    });

    it('never both takes a colleague’s file and submits, however the two meet', async () => {
        const reasonOf = (err: { details?: { reason?: string } }) => err.details?.reason;
        for (let i = 0; i < 12; i++) {
            const bytes = freshBytes(50);
            const upload = await begin(contributor, CLIENT_UPLOADS, bytes);
            await sendParts(contributor, upload, bytes, undefined, CLIENT_UPLOADS);
            // Later by a little each time, so the two meet at every step of the way.
            const [taken, answered] = await Promise.all([
                completeStoredUpload(contributor, CLIENT_UPLOADS, upload.id).then((view) => view.status, reasonOf),
                new Promise((resolve) => setTimeout(resolve, i * 2)).then(() => submit(manager)).then((view) => view.status, reasonOf),
            ]);
            expect([['RECEIVED', 'FILE_ON_ITS_WAY'], ['CLIENT_REQUEST_WRONG_STATUS', 'SUBMITTED']]).toContainEqual([taken, answered]);
            if (answered === 'SUBMITTED') {
                await recallClientEvidenceRequest(manager, s.request);
                await cancelStoredUpload(contributor, CLIENT_UPLOADS, upload.id);
            } else {
                expect(await finish(upload)).toEqual({ outcome: 'DONE' });
            }
        }
    });

    describe('over an hour after a colleague’s file arrived', () => {
        const anHourAgo = () => new Date(Date.now() - 61 * 60_000);
        const arrived = (receivedAt = anHourAgo()) => prisma.storedUpload.create({ data: { ...rowFor(contributor, 1), status: 'RECEIVED', receivedAt, updatedAt: anHourAgo() } });

        it('is refused while the file is being saved', async () => {
            const turn = await takeFinishingTurn(await arrived());
            if (!turn || !('release' in turn)) throw new Error('No turn was free');
            try {
                await expect(submit(manager)).rejects.toMatchObject(refusal('FILE_ON_ITS_WAY'));
            } finally {
                await turn.release();
            }
        });

        it('is not refused for a file that could not be saved for an hour, however often its job is asked for again', async () => {
            const upload = await sealed(contributor, CLIENT_UPLOADS);
            const joins = jest.spyOn(getProviderByName('local'), 'joinParts').mockRejectedValue(Object.assign(new Error('read'), { code: 'EIO' }));
            try {
                await expect(finish(upload)).rejects.toThrow('read');
                const { failingSince } = await rowOf(upload);
                expect(failingSince).not.toBeNull();
                // It may be saved yet, and the sentence offers no cancelling: there is none for a file that has arrived.
                await expect(submit(manager)).rejects.toMatchObject({ ...refusal('FILE_ON_ITS_WAY'), message: expect.stringMatching(/has arrived.*Wait until it is saved, and then submit/) });
                await expect(cancelStoredUpload(contributor, CLIENT_UPLOADS, upload.id)).rejects.toMatchObject(refusal('UPLOAD_ALREADY_RECEIVED'));

                await prisma.storedUpload.update({ where: { id: upload.id }, data: { failingSince: anHourAgo() } });
                await expect(finish(upload)).rejects.toThrow('read');
                // Marked just now, and still failing since then.
                const row = await rowOf(upload);
                expect(Date.now() - row.updatedAt.getTime()).toBeLessThan(60_000);
                expect(Date.now() - row.failingSince!.getTime()).toBeGreaterThan(60 * 60_000);
                await expect(submit(manager)).resolves.toMatchObject({ status: 'SUBMITTED' });
            } finally {
                joins.mockRestore();
            }
            // The file was not lost for good: with the request open again it is saved.
            await recallClientEvidenceRequest(manager, s.request);
            expect(await finish(upload)).toEqual({ outcome: 'DONE' });
        });

        it('is not refused a day after the file arrived, whatever its job does', async () => {
            const turn = await takeFinishingTurn(await arrived(new Date(Date.now() - 25 * 60 * 60_000)));
            if (!turn || !('release' in turn)) throw new Error('No turn was free');
            try {
                await expect(submit(manager)).resolves.toMatchObject({ status: 'SUBMITTED' });
            } finally {
                await turn.release();
            }
        });

        it('is refused while the file waits for the turn other workspaces have, and not once its job is silent', async () => {
            const upload = await arrived();
            const away = world.ctx('sibling', 'auditor');
            // Two of theirs are being saved, and so many wait that asking in turn would take over an hour.
            const theirs = Array.from({ length: 400 }, (_, i) => ({
                ...rowFor(away, i + 2), status: 'RECEIVED', receivedAt: new Date(), finishingUntil: i < 2 ? new Date(Date.now() + 90_000) : null,
            }));
            try {
                await prisma.storedUpload.createMany({ data: theirs });
                const { outcome, waitMs } = await finish(upload);
                expect(outcome).toBe('WAITING');
                // It asks again well before the hour is over.
                expect(waitMs).toBeLessThanOrEqual(15 * 60_000);
                await expect(submit(manager)).rejects.toMatchObject(refusal('FILE_ON_ITS_WAY'));
                await prisma.storedUpload.update({ where: { id: upload.id }, data: { updatedAt: anHourAgo() } });
                await expect(submit(manager)).resolves.toMatchObject({ status: 'SUBMITTED' });
            } finally {
                // The turns are the whole deployment's.
                await prisma.storedUpload.deleteMany({ where: { pathKey: { in: theirs.map((each) => each.pathKey) } } });
            }
        });
    });

    it('is not held back by a file whose job has been silent for an hour, one that ran out, a colleague’s or another request’s', async () => {
        await prisma.storedUpload.createMany({
            data: [
                { uploadedByUserId: contributor.userId, status: 'RECEIVED', receivedAt: new Date(Date.now() - 61 * 60_000), updatedAt: new Date(Date.now() - 61 * 60_000), expiresAt: new Date() },
                { uploadedByUserId: manager.userId, status: 'OPEN', expiresAt: new Date(Date.now() - 1000) },
                { uploadedByUserId: contributor.userId, status: 'OPEN', expiresAt: new Date(Date.now() + 60_000) },
                { uploadedByUserId: manager.userId, status: 'OPEN', expiresAt: new Date(Date.now() + 60_000), targetId: s.related },
            ].map((row, i) => ({ ...rowFor(manager, i), ...row })),
        });
        await expect(submit(manager)).resolves.toMatchObject({ status: 'SUBMITTED' });
    });
});

describe('the firm’s template file', () => {
    it('is attached to the request once it is saved', async () => {
        const upload = await sealed(auditor, REQUEST_TEMPLATE_UPLOADS);
        expect(await finish(upload)).toEqual({ outcome: 'DONE' });
        const { resultRecordId } = await rowOf(upload);
        const { templates } = await getClientEvidenceRequest(manager, s.request);
        expect(templates).toContainEqual(expect.objectContaining({ id: resultRecordId, fileName: 'report.pdf', sizeBytes: 200 }));
        expect(await prisma.auditLog.count({ where: { tenantId: auditor.tenantId, action: 'EVIDENCE_REQUEST_TEMPLATE_ADDED', entityId: s.request } })).toBeGreaterThan(0);
    });

    it('waits while the client has submitted the request, and goes on when it is recalled', async () => {
        const bytes = freshBytes(200);
        const upload = await begin(auditor, REQUEST_TEMPLATE_UPLOADS, bytes);
        await submitClientEvidenceRequest(manager, s.request, { responseNote: 'Done' });
        for (const step of Object.values(steps(auditor, REQUEST_TEMPLATE_UPLOADS, upload.id))) {
            await expect(step()).rejects.toMatchObject({ status: 409 });
        }
        await recallClientEvidenceRequest(manager, s.request);
        await sendParts(auditor, upload, bytes, undefined, REQUEST_TEMPLATE_UPLOADS);
        expect(await finish(await completeStoredUpload(auditor, REQUEST_TEMPLATE_UPLOADS, upload.id))).toEqual({ outcome: 'DONE' });
    });

    it.each([
        ['submitted', submitted, 'REQUEST_CLOSED'],
        ['of a closed audit', closeAudit, 'REQUEST_CLOSED'],
        ['no longer theirs to edit', () => prisma.auditEvidenceRequestRequester.deleteMany({ where: { requestId: s.request, userId: auditor.userId } }), 'NOT_PERMITTED'],
        ['deleted', () => prisma.auditEvidenceRequest.delete({ where: { id: s.request } }), 'TARGET_GONE'],
    ])('is refused by name when the request is %s before the file is saved', async (_what, move, failureCode) => {
        const upload = await sealed(auditor, REQUEST_TEMPLATE_UPLOADS);
        await move();
        expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode });
    });

    it('never makes an eleventh, also beside an ordinary upload at the same moment', async () => {
        const upload = await sealed(auditor, REQUEST_TEMPLATE_UPLOADS);
        const { fileRecordId } = await prisma.auditEvidenceRequestTemplate.findUniqueOrThrow({ where: { id: s.template } });
        let copied = 0;
        const copies = await Promise.all(Array.from({ length: 8 }, async () => {
            const { id: _id, ...file } = await prisma.fileRecord.findUniqueOrThrow({ where: { id: fileRecordId! } });
            return (await prisma.fileRecord.create({ data: { ...file, pathKey: `${file.pathKey}-${++copied}` } })).id;
        }));
        await prisma.auditEvidenceRequestTemplate.createMany({
            data: copies.map((id) => ({ tenantId: auditor.tenantId, requestId: s.request, fileRecordId: id, addedByUserId: auditor.userId })),
        });
        const attach = () => addRequestTemplate(auditor, s.request, textFile('sheet')).then(() => 'attached', (err) => err.details.reason);
        const ends = await Promise.all([attach(), attach(), finish(upload).then((end) => ('failureCode' in end ? end.failureCode : end.outcome))]);
        expect(ends.filter((end) => end === 'attached' || end === 'DONE')).toHaveLength(1);
        expect(ends.filter((end) => end === 'TEMPLATE_CAP_REACHED' || end === 'REQUEST_FULL')).toHaveLength(2);
        expect(await prisma.auditEvidenceRequestTemplate.count({ where: { requestId: s.request } })).toBe(10);
    });
});

describe('each door is its own', () => {
    it('runs no other door’s purpose, and shows no other door’s upload', async () => {
        const file = { fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 9, targetId: s.request };
        const begun: Array<[UploadDoor, RequestContext, StoredUploadView]> = [
            [CLIENT_UPLOADS, contributor, await begin(contributor, CLIENT_UPLOADS)],
            [REQUEST_TEMPLATE_UPLOADS, auditor, await begin(auditor, REQUEST_TEMPLATE_UPLOADS)],
        ];
        for (const door of [STAFF_UPLOADS, CLIENT_UPLOADS, REQUEST_TEMPLATE_UPLOADS]) {
            for (const [own, ctx, upload] of begun) {
                if (own === door) continue;
                await expect(getStoredUpload(ctx, door, upload.id)).rejects.toMatchObject({ status: expect.any(Number) });
                await expect(cancelStoredUpload(ctx, door, upload.id)).rejects.toMatchObject({ status: expect.any(Number) });
                await expect(startStoredUpload(ctx, door, { purpose: PURPOSE.get(own)!, ...file })).rejects.toMatchObject({ status: expect.any(Number) });
            }
        }
        expect(await prisma.storedUpload.count({ where: { tenantId: auditor.tenantId, status: 'OPEN' } })).toBe(2);
    });

    it('is closed to a Client at the staff’s, to the firm at the Client’s, and to a key at every one', async () => {
        const status = (code: number) => ({ status: code });
        await expect(listStoredUploads(contributor, STAFF_UPLOADS)).rejects.toMatchObject(status(403));
        await expect(listStoredUploads(contributor, REQUEST_TEMPLATE_UPLOADS)).rejects.toMatchObject(status(403));
        await expect(listStoredUploads(auditor, CLIENT_UPLOADS)).rejects.toMatchObject(status(404));
        for (const [door, ctx] of [[STAFF_UPLOADS, auditor], [REQUEST_TEMPLATE_UPLOADS, auditor], [CLIENT_UPLOADS, contributor]] as const) {
            await expect(listStoredUploads({ ...ctx, apiKeyId: 'key' }, door)).rejects.toMatchObject(refusal('NOT_A_PERSON', 403));
        }
    });

    it('counts a person’s unfinished files across every door', async () => {
        const partner = world.ctx('home', 'partner');
        await begin(partner, REQUEST_TEMPLATE_UPLOADS);
        await begin(partner, REQUEST_TEMPLATE_UPLOADS);
        await start(partner, freshBytes(9));
        await expect(begin(partner, REQUEST_TEMPLATE_UPLOADS)).rejects.toMatchObject(refusal('TOO_MANY_OPEN_UPLOADS'));
        await expect(start(partner, freshBytes(9))).rejects.toMatchObject(refusal('TOO_MANY_OPEN_UPLOADS'));
    });
});
