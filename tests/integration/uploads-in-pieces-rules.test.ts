/**
 * Uploads in pieces: the routes over a local store, the room on its disk, and
 * what the database itself refuses.
 */
import { randomUUID } from 'node:crypto';

import { NextRequest } from 'next/server';

import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { prismaTestClient } from '../helpers/db';
import { freshBytes, MIB, openTestStore, openWorkspace, removeWorkspaces, sendParts, start, type TestStore, type Workspace } from '../helpers/pieces-fixture';
import { DELETE, GET } from '@/app/api/t/[tenantSlug]/uploads/[uploadId]/route';
import { POST as COMPLETE } from '@/app/api/t/[tenantSlug]/uploads/[uploadId]/complete/route';
import { PUT } from '@/app/api/t/[tenantSlug]/uploads/[uploadId]/parts/[partNumber]/route';
import { POST as PARTS } from '@/app/api/t/[tenantSlug]/uploads/[uploadId]/parts/route';
import { GET as LIST, POST as START } from '@/app/api/t/[tenantSlug]/uploads/route';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { cancelStoredUpload, completeStoredUpload, listStoredUploads } from '@/app-layer/usecases/stored-uploads';
import { diskReserveBytes, hasRoomForUpload } from '@/app-layer/services/upload-disk-room';
import { runInTenantContext } from '@/lib/db-context';
import { LocalStorageProvider } from '@/lib/storage/local-provider';

let caller: RequestContext;
jest.mock('@/app-layer/context', () => ({ getTenantCtx: async () => caller }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'job' })) }));
jest.setTimeout(60_000);

const GIB = 1024 * MIB;
const prisma: PrismaClient = prismaTestClient();
const TAG = `pieces-rules-${randomUUID().slice(0, 8)}`;
let store: TestStore;
let A: Workspace;
let people = 0;
const person = () => A.member(`p${(people += 1)}`);

const at = (path: string, method: string, body?: unknown) => new NextRequest(`http://app.test/api/t/${TAG}/uploads${path}`, {
    method, ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) }),
});
const params = <T extends object>(more: T) => ({ params: Promise.resolve({ tenantSlug: TAG, ...more }) });

beforeAll(async () => {
    store = await openTestStore('local', `/tmp/${TAG}`);
    A = await openWorkspace(prisma, TAG);
});
beforeEach(async () => { caller = await person(); });
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
    await removeWorkspaces(prisma, [TAG]);
    await store.close();
    await prisma.$disconnect();
});

describe('the routes', () => {
    const file = { purpose: 'EVIDENCE_FILE', fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 9 * MIB, fileModifiedAt: 1_700_000_000_000 };

    it('start, address, take, complete and show an upload', async () => {
        const bytes = freshBytes(9 * MIB);
        const started = await START(at('', 'POST', file), params({}));
        expect(started.status).toBe(201);
        const upload = await started.json();
        const { parts } = await (await PARTS(at(`/${upload.id}/parts`, 'POST', { partNumbers: [1, 2] }), params({ uploadId: upload.id }))).json();
        expect(parts).toEqual([
            { partNumber: 1, sizeBytes: 8 * MIB, method: 'PUT', url: `/api/t/${TAG}/uploads/${upload.id}/parts/1` },
            { partNumber: 2, sizeBytes: MIB, method: 'PUT', url: `/api/t/${TAG}/uploads/${upload.id}/parts/2` },
        ]);
        for (const { partNumber, sizeBytes } of parts) {
            const from = (partNumber - 1) * 8 * MIB;
            const res = await PUT(at(`/${upload.id}/parts/${partNumber}`, 'PUT', bytes.subarray(from, from + sizeBytes)), params({ uploadId: upload.id, partNumber: String(partNumber) }));
            expect(res.status).toBe(204);
        }
        const { uploads } = await (await LIST(at('', 'GET'), params({}))).json();
        expect(uploads).toEqual([expect.objectContaining({ id: upload.id, fileName: 'a.pdf', fileModifiedAt: file.fileModifiedAt })]);
        expect(await (await GET(at(`/${upload.id}`, 'GET'), params({ uploadId: upload.id }))).json()).toMatchObject({ sentParts: [1, 2] });
        expect(await (await COMPLETE(at(`/${upload.id}/complete`, 'POST'), params({ uploadId: upload.id }))).json()).toMatchObject({ status: 'RECEIVED' });
    });

    it.each([
        ['a field of its own', { ...file, tenantId: 'other' }],
        ['a target the purpose has no use for', { ...file, targetId: 'x' }],
        ['a purpose that is not offered', { ...file, purpose: 'CLIENT_REQUEST_FILE' }],
        ['no target where one is needed', { ...file, purpose: 'CONTROL_EVIDENCE' }],
        ['an empty file', { ...file, sizeBytes: 0 }],
        ['a detail nobody asked for', { ...file, details: { status: 'APPROVED' } }],
    ])('refuse a start with %s', async (_label, body) => {
        expect((await START(at('', 'POST', body), params({}))).status).toBe(400);
        expect(await prisma.storedUpload.count({ where: { uploadedByUserId: caller.userId } })).toBe(0);
    });

    it('stop an upload', async () => {
        const upload = await start(caller, freshBytes(10));
        expect(await (await DELETE(at(`/${upload.id}`, 'DELETE'), params({ uploadId: upload.id }))).json()).toMatchObject({ status: 'CANCELLED' });
    });

    it('give at most eight addresses at a time', async () => {
        const upload = await start(caller, freshBytes(10));
        const res = await PARTS(at(`/${upload.id}/parts`, 'POST', { partNumbers: [1, 2, 3, 4, 5, 6, 7, 8, 9] }), params({ uploadId: upload.id }));
        expect(res.status).toBe(400);
    });
});

describe('the room on a local disk', () => {
    const disk = (freeBytes: number, totalBytes = 50 * GIB) => jest.spyOn(LocalStorageProvider.prototype, 'diskSpace').mockResolvedValue({ freeBytes, totalBytes });
    const bytes = { length: 6 * GIB } as Buffer;

    it('keeps 10 GiB free, or a fifth of a smaller disk', () => {
        expect([diskReserveBytes(50 * GIB), diskReserveBytes(500 * GIB), diskReserveBytes(20 * GIB)]).toEqual([10 * GIB, 10 * GIB, 4 * GIB]);
    });

    it('takes a file the disk has room for and refuses the next by name, before a byte is sent', async () => {
        await prisma.storedUpload.updateMany({ where: { status: 'OPEN' }, data: { status: 'CANCELLED', endedAt: new Date() } });
        disk(20 * GIB);
        const first = await start(caller, bytes);
        // 20 free, 6 announced and not yet sent: another 6 would leave 8.
        await expect(start(caller, bytes)).rejects.toMatchObject({ status: 409, details: { reason: 'UPLOAD_NO_SPACE' } });
        expect(await prisma.storedUpload.count({ where: { uploadedByUserId: caller.userId } })).toBe(1);

        // What has arrived is on the disk already, so it is not counted twice.
        await sendParts(caller, first, Buffer.alloc(8 * MIB), [1]);
        disk(16 * GIB + 6 * GIB - 8 * MIB);
        expect(await hasRoomForUpload(new LocalStorageProvider(), caller.userId, 6 * GIB)).toBe(true);
        expect(await hasRoomForUpload(new LocalStorageProvider(), caller.userId, 6 * GIB + 1)).toBe(false);
    });

    it('is not held back by what another person has announced and not sent', async () => {
        await prisma.storedUpload.updateMany({ where: { status: 'OPEN' }, data: { status: 'CANCELLED', endedAt: new Date() } });
        disk(30 * GIB);
        const announced = await start(caller, { length: 19 * GIB } as Buffer);
        const other = await person();
        await start(other, { length: 19 * GIB } as Buffer);
        await cancelStoredUpload(other, STAFF_UPLOADS, (await listStoredUploads(other, STAFF_UPLOADS))[0].id);

        // What has really arrived says that as much again is coming.
        const held = [{ partNumber: 1, sizeBytes: 5 * GIB }];
        jest.spyOn(LocalStorageProvider.prototype, 'listParts').mockResolvedValue(held);
        expect(await hasRoomForUpload(new LocalStorageProvider(), other.userId, 15 * GIB)).toBe(true);
        expect(await hasRoomForUpload(new LocalStorageProvider(), other.userId, 15 * GIB + 1)).toBe(false);
        // And never more than is left of it.
        held[0].sizeBytes = 18 * GIB;
        expect(await hasRoomForUpload(new LocalStorageProvider(), other.userId, 19 * GIB)).toBe(true);
        expect(await hasRoomForUpload(new LocalStorageProvider(), other.userId, 19 * GIB + 1)).toBe(false);
        await prisma.storedUpload.update({ where: { id: announced.id }, data: { status: 'CANCELLED', endedAt: new Date() } });
    });

    it('refuses a part once the disk filled up from elsewhere', async () => {
        disk(40 * GIB);
        const upload = await start(caller, freshBytes(9 * MIB));
        disk(10 * GIB + 8 * MIB - 1);
        await expect(sendParts(caller, upload, freshBytes(9 * MIB), [1])).rejects.toMatchObject({ details: { reason: 'UPLOAD_NO_SPACE' } });
    });
});

describe('what the database refuses', () => {
    async function openRow() {
        const upload = await start(caller, freshBytes(100));
        return upload.id;
    }
    const change = (id: string, data: object) => prisma.storedUpload.update({ where: { id }, data });
    const now = () => new Date();

    it('a change of what was declared, and a step back', async () => {
        const id = await openRow();
        for (const data of [{ sizeBytes: 99 }, { targetId: 'x' }, { uploadPurpose: 'CONTROL_EVIDENCE', targetId: 'x' }, { pathKey: `tenants/${TAG}/other` }, { originalName: 'b.pdf' }, { uploadedByUserId: null }, { uploadedByUserId: (await person()).userId }, { storeUploadRef: randomUUID() }]) {
            await expect(change(id, data)).rejects.toThrow('STORED_UPLOAD_IMMUTABLE');
        }
        await expect(change(id, { status: 'DONE', endedAt: now(), receivedAt: now(), resultRecordId: 'r', resultKind: 'CREATED' })).rejects.toThrow('STORED_UPLOAD_ONE_WAY');
        await change(id, { status: 'RECEIVED', receivedAt: now() });
        await expect(change(id, { status: 'OPEN' })).rejects.toThrow('STORED_UPLOAD_ONE_WAY');
        await expect(change(id, { status: 'CANCELLED', endedAt: now() })).rejects.toThrow('STORED_UPLOAD_ONE_WAY');
        await expect(change(id, { status: 'DONE', endedAt: now() })).rejects.toThrow('StoredUpload_status_shape');
        await change(id, { finishingUntil: now() });
        await expect(change(id, { status: 'FAILED', endedAt: now(), failureCode: 'x' })).rejects.toThrow('StoredUpload_status_shape');
        await change(id, { finishingUntil: null });
        await change(id, { status: 'DONE', endedAt: now(), resultRecordId: 'r', resultKind: 'CREATED' });
        await expect(change(id, { resultRecordId: 'other' })).rejects.toThrow('STORED_UPLOAD_IMMUTABLE');
    });

    it('an object of another workspace, and a deletion by the application', async () => {
        const id = await openRow();
        const { id: _id, uploadDetails: _none, ...row } = await prisma.storedUpload.findUniqueOrThrow({ where: { id } });
        await expect(prisma.storedUpload.create({ data: { ...row, pathKey: 'tenants/other/evidence/x' } })).rejects.toThrow('StoredUpload_key_in_tenant');
        await expect(runInTenantContext(caller, (db) => db.storedUpload.deleteMany({ where: { id } }))).rejects.toThrow('permission denied');
        await expect(runInTenantContext(caller, (db) => db.storedUpload.create({ data: { ...row, tenantId: 'other', pathKey: 'tenants/other/x' } }))).rejects.toThrow();
    });

    it('keeps what the person wrote encrypted, and leaves no audit row of the sending itself', async () => {
        const bytes = freshBytes(100);
        const upload = await start(caller, bytes, { details: { title: 'Secret title' } });
        await sendParts(caller, upload, bytes);
        await completeStoredUpload(caller, STAFF_UPLOADS, upload.id);
        const [raw] = await prisma.$queryRaw<Array<{ uploadDetails: string }>>`SELECT "uploadDetails" FROM "StoredUpload" WHERE "id" = ${upload.id}`;
        expect(raw.uploadDetails).toMatch(/^v[12]:/);
        expect(await prisma.auditLog.count({ where: { tenantId: TAG, entity: 'StoredUpload' } })).toBe(0);
    });
});
