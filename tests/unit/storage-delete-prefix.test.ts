/**
 * Deleting every object of one tenant: which keys a prefix delete may touch,
 * on both providers. The local provider writes real files; S3 answers through a
 * fake client that keeps the requests it was sent.
 */
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const ROOT = path.join(os.tmpdir(), `inflect-delete-prefix-${process.pid}`);

jest.mock('@/env', () => ({
    env: { FILE_STORAGE_ROOT: ROOT, UPLOAD_DIR: ROOT, STORAGE_PROVIDER: 's3', S3_BUCKET: 'bucket', S3_REGION: 'eu' },
}));

interface Sent { kind: string; input: Record<string, unknown> }
const sent: Sent[] = [];
const send = jest.fn();
jest.mock('@aws-sdk/client-s3', () => {
    const command = (kind: string) => class { kind = kind; constructor(public input: Record<string, unknown>) {} };
    return {
        S3Client: class { send = (c: Sent) => { sent.push(c); return send(c); }; },
        PutObjectCommand: command('put'), GetObjectCommand: command('get'), HeadObjectCommand: command('head'),
        DeleteObjectCommand: command('delete'), CopyObjectCommand: command('copy'), ListObjectsV2Command: command('list'),
    };
});

import { LocalStorageProvider } from '@/lib/storage/local-provider';
import { S3StorageProvider } from '@/lib/storage/s3-provider';
import { storageProvidersInReach, tenantObjectPrefix } from '@/lib/storage/index';

const local = new LocalStorageProvider();
const s3 = new S3StorageProvider();
const deletedKeys = () => sent.filter((c) => c.kind === 'delete').map((c) => c.input.Key);

beforeEach(() => { sent.length = 0; send.mockReset(); });
afterAll(() => fs.rm(ROOT, { recursive: true, force: true }));

describe('the prefix of one tenant', () => {
    it('ends in the separator, so an id that begins another never matches it', () => {
        expect(tenantObjectPrefix('t1')).toBe('tenants/t1/');
        expect('tenants/t10/evidence/a'.startsWith(tenantObjectPrefix('t1'))).toBe(false);
    });

    it.each(['', '.', '..', 'a/b', '../other', 'a\\b', 'a\0b'])('refuses the id %j', (id) => {
        expect(() => tenantObjectPrefix(id)).toThrow();
    });

    it.each(['', '/', 'tenants', 'tenants/', 'tenants/t1', 'tenants//', 'tenants/../', 'tenants/t1/evidence/', 'avatars/u1/'])(
        'no provider deletes under %j',
        async (prefix) => {
            await expect(local.deletePrefix(prefix)).rejects.toThrow();
            await expect(s3.deletePrefix(prefix)).rejects.toThrow();
            expect(sent).toEqual([]);
        },
    );
});

describe('the local provider', () => {
    it('deletes every file under the prefix, whatever its depth, and no neighbour', async () => {
        for (const key of ['tenants/t1/evidence/2026/12/a.txt', 'tenants/t1/reports/b.pdf', 'tenants/t10/evidence/c.txt', 'avatars/u.webp']) {
            await local.write(key, Buffer.from('x'));
        }
        expect(await local.deletePrefix('tenants/t1/')).toEqual({ deleted: 2, failed: 0 });
        expect(await fs.readdir(path.join(ROOT, 'tenants'))).toEqual(['t10']);
        await expect(local.head('avatars/u.webp')).resolves.toBeDefined();
        expect(await local.deletePrefix('tenants/t1/')).toEqual({ deleted: 0, failed: 0 });
    });
});

describe('the S3 provider', () => {
    it('follows every page, and deletes only keys that carry the prefix', async () => {
        send.mockImplementation(async (c: Sent) => {
            if (c.kind !== 'list') return {};
            return c.input.ContinuationToken
                ? { Contents: [{ Key: 'tenants/t1/c' }], IsTruncated: false }
                : { Contents: [{ Key: 'tenants/t1/a' }, { Key: 'tenants/t10/b' }, {}], IsTruncated: true, NextContinuationToken: 'p2' };
        });
        expect(await s3.deletePrefix('tenants/t1/')).toEqual({ deleted: 2, failed: 0 });
        expect(deletedKeys()).toEqual(['tenants/t1/a', 'tenants/t1/c']);
        expect(sent.filter((c) => c.kind === 'list').map((c) => c.input)).toEqual([
            { Bucket: 'bucket', Prefix: 'tenants/t1/', ContinuationToken: undefined },
            { Bucket: 'bucket', Prefix: 'tenants/t1/', ContinuationToken: 'p2' },
        ]);
    });

    it('counts a refused key and deletes the rest', async () => {
        send.mockImplementation(async (c: Sent) => {
            if (c.kind === 'list') return { Contents: [{ Key: 'tenants/t1/a' }, { Key: 'tenants/t1/b' }] };
            if (c.input.Key === 'tenants/t1/a') throw new Error('AccessDenied');
            return {};
        });
        expect(await s3.deletePrefix('tenants/t1/')).toEqual({ deleted: 1, failed: 1 });
    });

    it('throws when the objects cannot be listed, rather than reporting none', async () => {
        send.mockRejectedValue(new Error('AccessDenied'));
        await expect(s3.deletePrefix('tenants/t1/')).rejects.toThrow('AccessDenied');
    });
});

it('reaches every provider the deployment can, not only the configured one', () => {
    expect([...storageProvidersInReach()].sort()).toEqual(['local', 's3']);
});
