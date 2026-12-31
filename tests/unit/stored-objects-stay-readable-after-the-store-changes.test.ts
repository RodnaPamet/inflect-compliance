/**
 * Files stay where they were written. After STORAGE_PROVIDER moves from the
 * server's disk to a bucket, an object is read from the store its record names,
 * and one of which only the key was kept is looked for in both. Real local
 * store, real S3 client against a stand-in.
 */
import { mkdtempSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

// The local store fixes its root when it is imported.
const root = mkdtempSync(path.join(os.tmpdir(), 'inflect-changed-store-'));
process.env.FILE_STORAGE_ROOT = root;

const mockDb = { accessReview: { findFirst: jest.fn() }, fileRecord: { findFirst: jest.fn() } };
jest.mock('@/lib/db-context', () => ({ runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb) }));
jest.mock('@/app-layer/context', () => ({ getTenantCtx: jest.fn(), getExternalAuditCtx: jest.fn(async () => ({ tenantId: 't1', userId: 'u1' })) }));
jest.mock('@/app-layer/services/file-distribution', () => ({ recordFileDistribution: jest.fn() }));
const mockServed = jest.fn();
jest.mock('@/app-layer/usecases/evidence', () => ({ downloadEvidenceFile: () => mockServed() }));
jest.mock('@/app-layer/usecases/external-audit-reads', () => ({ downloadExternalAuditEvidenceFile: () => mockServed() }));

import { NextRequest } from 'next/server';

import { GET as downloadReviewEvidence } from '@/app/api/t/[tenantSlug]/access-reviews/[reviewId]/evidence/route';
import { GET as downloadEvidence } from '@/app/api/t/[tenantSlug]/evidence/files/[fileId]/download/route';
import { GET as downloadAsExternalAuditor } from '@/app/api/t/[tenantSlug]/external-audit/files/[fileId]/download/route';
import { getTenantCtx } from '@/app-layer/context';
import { chunkStoredFile } from '@/app-layer/services/knowledge-file-chunks';
import { assertTenantKey, deleteObjectByKey, findObjectByKey, getProviderByName } from '@/lib/storage';
import { afterTheStoreChanged } from '../helpers/changed-store';
import { makeRequestContext } from '../helpers/make-context';
import type { S3StandIn } from '../helpers/s3-stand-in';

const OWN = { tenantId: 't1' };
const KEY = 'tenants/t1/reports/2026/01/r.csv';
const local = () => getProviderByName('local');
const textOf = async (stream: AsyncIterable<unknown>) => {
    const parts: Buffer[] = [];
    for await (const part of stream) parts.push(Buffer.from(part as Buffer));
    return Buffer.concat(parts).toString();
};

/** The bucket is one server for the whole suite: the S3 client is made once and kept. */
let bucket: S3StandIn;
let restore: () => void;
let over: Promise<void>;
beforeAll(async () => {
    await new Promise<void>((ready) => {
        over = afterTheStoreChanged(async (b) => {
            bucket = b;
            await new Promise<void>((done) => { restore = done; ready(); });
        });
    });
});
beforeEach(async () => {
    bucket.objects.clear();
    bucket.seen.length = 0;
    await fs.rm(root, { recursive: true, force: true });
});
afterAll(async () => {
    restore();
    await over;
    await fs.rm(root, { recursive: true, force: true });
});

describe('an object of which only the key was kept', () => {
    it('is found on the disk it was written to once a bucket is configured', async () => {
        await local().write(KEY, Buffer.from('on the disk'));
        const found = await findObjectByKey(KEY, OWN);
        expect(found?.sizeBytes).toBe(11);
        expect(await textOf(found!.open())).toBe('on the disk');
        expect(await textOf(found!.open({ start: 7 }))).toBe('disk');
        // The configured store was asked first.
        expect(bucket.seen.map((r) => [r.method, r.key])).toEqual([['HEAD', KEY]]);
    });

    it('is read from the configured store when both hold one', async () => {
        await local().write(KEY, Buffer.from('older'));
        await getProviderByName('s3').write(KEY, Buffer.from('the newer copy'));
        expect((await findObjectByKey(KEY, OWN))?.sizeBytes).toBe(14);
    });

    it('is null only when every store says it holds none', async () => {
        await expect(findObjectByKey(KEY, OWN)).resolves.toBeNull();
        bucket.failNext = { method: 'HEAD', status: 403 };
        await expect(findObjectByKey(KEY, OWN)).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
    });

    it('is deleted from both, or the next read would find the older copy', async () => {
        const photo = 'avatars/u1.webp';
        await local().write(photo, Buffer.from('older'));
        await getProviderByName('s3').write(photo, Buffer.from('newer'));
        await deleteObjectByKey(photo, { avatarOf: 'u1' });
        await expect(findObjectByKey(photo, { avatarOf: 'u1' })).resolves.toBeNull();
    });

    it.each([
        ['another workspace’s', 'tenants/t2/reports/r.csv', OWN],
        ['one that leaves the workspace’s folder', 'tenants/t1/../t2/reports/r.csv', OWN],
        ['a photo, asked for as a workspace’s', 'avatars/u1.webp', OWN],
        ['another person’s photo', 'avatars/u2.webp', { avatarOf: 'u1' }],
        ['a workspace’s object, asked for as a photo', KEY, { avatarOf: 'u1' }],
        ['a photo id that is a path', 'avatars/../tenants/t1/x.webp', { avatarOf: '../tenants/t1/x' }],
    ])('refuses %s, and asks no store', async (_what, key, owner) => {
        await local().write('tenants/t2/reports/r.csv', Buffer.from('theirs'));
        await expect(findObjectByKey(key, owner)).rejects.toThrow('Tenant isolation violation');
        await expect(deleteObjectByKey(key, owner)).rejects.toThrow('Tenant isolation violation');
        expect(bucket.seen).toEqual([]);
        await expect(local().head('tenants/t2/reports/r.csv')).resolves.toMatchObject({ sizeBytes: 6 });
    });
});

it('a workspace’s key may not climb out of its folder', () => {
    expect(() => assertTenantKey('tenants/t1/../t2/x', 't1')).toThrow('Tenant isolation violation');
    expect(() => assertTenantKey('statutory/t1/../../tenants/t2/x', 't1')).toThrow('Tenant isolation violation');
    // Two dots inside a name are a name.
    expect(() => assertTenantKey('tenants/t1/evidence/a..b.pdf', 't1')).not.toThrow();
});

it('an access review’s closing report is read from the store its record names', async () => {
    (getTenantCtx as jest.Mock).mockResolvedValue(makeRequestContext('ADMIN', { tenantId: 't1' }));
    await local().write('tenants/t1/reports/close.pdf', Buffer.from('%PDF closing'));
    mockDb.accessReview.findFirst.mockResolvedValue({ evidenceFileRecordId: 'f1', scope: 'ALL_USERS', reviewerUserId: 'u1' });
    mockDb.fileRecord.findFirst.mockResolvedValue({
        id: 'f1', pathKey: 'tenants/t1/reports/close.pdf', originalName: 'close.pdf', mimeType: 'application/pdf',
        sizeBytes: 12, scanStatus: 'CLEAN', storageProvider: 'local',
    });
    const res = await downloadReviewEvidence(new NextRequest('http://localhost/x'), { params: Promise.resolve({ tenantSlug: 'a', reviewId: 'r' }) });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('%PDF closing');
});

it('a file too large for the knowledge index is refused by its recorded size, before it is read', async () => {
    const read = jest.spyOn(local(), 'readStream');
    const file = {
        pathKey: 'tenants/t1/evidence/big.pdf', storageProvider: 'local', mimeType: 'application/pdf',
        scanStatus: 'CLEAN', sizeBytes: 5 * 1024 ** 3, sha256: '',
    };
    const chunks = await chunkStoredFile(makeRequestContext('ADMIN', { tenantId: 't1' }), file, 'r');
    expect(chunks).toMatchObject({ ok: false, parse: { reason: 'TOO_LARGE' }, transient: false });
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
});

it.each([
    ['a member', downloadEvidence],
    ['an external auditor', downloadAsExternalAuditor],
])('evidence served to %s is read no faster than it is taken, and no longer than it is wanted', async (_who, route) => {
    (getTenantCtx as jest.Mock).mockResolvedValue(makeRequestContext('ADMIN', { tenantId: 't1' }));
    let made = 0;
    const stream = Readable.from((function* () { for (; made < 2000; made++) yield Buffer.alloc(64 * 1024); })(), { objectMode: false });
    mockServed.mockResolvedValue({ mode: 'stream', stream, originalName: 'big.pdf', mimeType: 'application/pdf', sizeBytes: 2000 * 64 * 1024, sha256: 'x' });
    const res = await route(new NextRequest('http://localhost/x'), { params: Promise.resolve({ tenantSlug: 'a', fileId: 'f1' }) });
    const reader = res.body!.getReader();
    await reader.read();
    await new Promise((done) => setTimeout(done, 200));
    expect(made).toBeLessThan(50);
    await reader.cancel();
    expect(stream.destroyed).toBe(true);
});
