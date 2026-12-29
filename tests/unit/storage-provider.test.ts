/**
 * Storage Provider Tests
 *
 * Tests the provider factory, local provider contract,
 * and path generation utilities.
 */
import { mkdtempSync } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { Readable } from 'stream';

// ─── Mock env before importing storage ───
const TEST_STORAGE_ROOT = mkdtempSync(path.join(os.tmpdir(), 'inflect-storage-test-'));

jest.mock('@/env', () => ({
    env: {
        FILE_STORAGE_ROOT: TEST_STORAGE_ROOT,
        UPLOAD_DIR: TEST_STORAGE_ROOT,
        STORAGE_PROVIDER: 'local',
    },
}));

import { LocalStorageProvider } from '@/lib/storage/local-provider';
import { buildTenantObjectKey, generatePathKey, sanitizeFileName, isAllowedMime, isAllowedSize } from '@/lib/storage/index';
import type { StorageProvider } from '@/lib/storage/types';

// ─── Setup / Teardown ───

beforeAll(async () => {
    await fs.mkdir(TEST_STORAGE_ROOT, { recursive: true });
});

afterAll(async () => {
    await fs.rm(TEST_STORAGE_ROOT, { recursive: true, force: true });
});

// ─── Provider Factory ───

describe('Storage Provider Factory', () => {
    // Named for what it DRIVES, not for the default: the env mock above sets
    // STORAGE_PROVIDER explicitly, so this case says nothing about the unset
    // one. It was called "returns local provider by default", which is how the
    // docblock's wrong default survived (#5616). The real default is covered by
    // tests/unit/storage-provider-default.test.ts.
    it('getStorageProvider returns the provider named by an explicit STORAGE_PROVIDER', () => {
        // Reset to force re-creation
        const { getStorageProvider, resetStorageProvider } = require('@/lib/storage/index');
        resetStorageProvider();
        const provider = getStorageProvider();
        expect(provider.name).toBe('local');
    });

    it('getStorageProvider returns singleton', () => {
        const { getStorageProvider } = require('@/lib/storage/index');
        const p1 = getStorageProvider();
        const p2 = getStorageProvider();
        expect(p1).toBe(p2);
    });
});

// ─── Local Provider Contract ───

describe('LocalStorageProvider', () => {
    let provider: StorageProvider;

    beforeEach(() => {
        provider = new LocalStorageProvider();
    });

    it('has name "local"', () => {
        expect(provider.name).toBe('local');
    });

    describe('write + readStream', () => {
        it('writes a buffer and produces correct SHA-256 and size', async () => {
            const content = Buffer.from('hello, storage abstraction!');
            const key = `tenants/test-tenant/2026/03/test-write-${Date.now()}.txt`;

            const result = await provider.write(key, content);

            expect(result.sizeBytes).toBe(content.length);
            expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
        });

        it('writes a stream and reads it back', async () => {
            const content = 'streaming content for test';
            const key = `tenants/test-tenant/2026/03/test-stream-${Date.now()}.txt`;
            const stream = Readable.from([content]);

            const writeResult = await provider.write(key, stream);
            expect(writeResult.sizeBytes).toBe(content.length);

            // Read back
            const readStream = provider.readStream(key);
            const chunks: Buffer[] = [];
            for await (const chunk of readStream) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            const readContent = Buffer.concat(chunks).toString();
            expect(readContent).toBe(content);
        });
    });

    describe('head', () => {
        it('returns file metadata', async () => {
            const content = Buffer.from('metadata test');
            const key = `tenants/test-tenant/2026/03/test-head-${Date.now()}.txt`;
            await provider.write(key, content);

            const head = await provider.head(key);
            expect(head.sizeBytes).toBe(content.length);
            // Use duck-typing check because Jest module sandboxing can cause Date
            // constructor identity mismatches across contexts.
            expect(typeof head.lastModified!.getTime).toBe('function');
        });

        it('throws for non-existent file', async () => {
            await expect(
                provider.head('tenants/test-tenant/nonexistent.txt')
            ).rejects.toThrow();
        });
    });

    describe('delete', () => {
        it('deletes an existing file', async () => {
            const key = `tenants/test-tenant/2026/03/test-delete-${Date.now()}.txt`;
            await provider.write(key, Buffer.from('to be deleted'));
            await provider.delete(key);
            await expect(provider.head(key)).rejects.toThrow();
        });

        it('is a no-op for non-existent file', async () => {
            await expect(
                provider.delete('tenants/test-tenant/nonexistent.txt')
            ).resolves.not.toThrow();
        });
    });

    describe('copy', () => {
        it('copies a file to a new key', async () => {
            const srcKey = `tenants/test-tenant/2026/03/test-copy-src-${Date.now()}.txt`;
            const destKey = `tenants/test-tenant/2026/03/test-copy-dest-${Date.now()}.txt`;
            const content = Buffer.from('copy me');

            await provider.write(srcKey, content);
            await provider.copy(srcKey, destKey);

            const head = await provider.head(destKey);
            expect(head.sizeBytes).toBe(content.length);
        });
    });

    describe('size limit enforcement', () => {
        it('rejects buffer exceeding maxSizeBytes', async () => {
            const key = `tenants/test-tenant/2026/03/test-limit-${Date.now()}.txt`;
            const bigContent = Buffer.alloc(1024);
            await expect(
                provider.write(key, bigContent, { maxSizeBytes: 512 })
            ).rejects.toThrow(/exceeds maximum/);
        });

        it('rejects stream exceeding maxSizeBytes', async () => {
            const key = `tenants/test-tenant/2026/03/test-stream-limit-${Date.now()}.txt`;
            const stream = Readable.from([Buffer.alloc(1024)]);
            await expect(
                provider.write(key, stream, { maxSizeBytes: 512 })
            ).rejects.toThrow(/exceeds maximum/);
        });
    });

    describe('presigned URLs (S3 only)', () => {
        it('has no signed download URL', async () => {
            await expect(provider.createSignedDownloadUrl('tenants/t1/file.pdf')).rejects.toThrow(/no signed URL/);
        });

        it('has no signed upload URL', async () => {
            await expect(provider.createSignedUploadUrl('tenants/t1/file.pdf')).rejects.toThrow(/no signed URL/);
        });
    });
});

// ─── Path Generation ───

describe('generatePathKey', () => {
    it('produces tenant-scoped path', () => {
        const key = generatePathKey('tenant-abc', 'report.pdf');
        // generatePathKey uses buildTenantObjectKey with domain='general'
        expect(key).toMatch(/^tenants\/tenant-abc\/general\/\d{4}\/\d{2}\/[a-f0-9-]+_report\.pdf$/);
    });

    it('sanitizes dangerous filenames', () => {
        const key = generatePathKey('tenant-abc', '../../../etc/passwd');
        expect(key).not.toContain('../..');
        expect(key).toMatch(/^tenants\/tenant-abc\//);
    });

    it('handles very long filenames', () => {
        const longName = 'a'.repeat(500) + '.pdf';
        const key = generatePathKey('t1', longName);
        // uuid(36) + _(1) + up to 200 chars of sanitized name
        const filename = key.split('/').pop()!;
        expect(filename.length).toBeLessThanOrEqual(250);
    });
});

// ─── sanitizeFileName ───

describe('sanitizeFileName', () => {
    it('strips path traversal', () => {
        expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    });

    it('replaces special characters', () => {
        // Use input without backslash/slash to avoid platform-specific path.basename behavior
        expect(sanitizeFileName('file<>:"|?*.txt')).toBe('file_______.txt');
    });

    it('limits length to 200', () => {
        const long = 'x'.repeat(300) + '.pdf';
        expect(sanitizeFileName(long).length).toBeLessThanOrEqual(200);
    });
});

// ─── The name part of a key, counted in bytes ───

describe('a long file name in an object key', () => {
    const namePart = (original: string) => buildTenantObjectKey('t-long', 'evidence', original).split('/').pop()!.slice(37);

    it.each([
        ['ninety Cyrillic letters', `${'Д'.repeat(90)}.pdf`, '.pdf'],
        ['four-byte characters', `a${'😀'.repeat(80)}.docx`, '.docx'],
        ['a long English name', `${'x'.repeat(300)}.pdf`, '.pdf'],
        ['no extension', 'Д'.repeat(200), 'Д'],
        ['a last part too long to be an extension', `a.${'b'.repeat(250)}`, 'b'],
    ])('%s: fits one file on disk, cut between characters, its ending kept', async (_what, original, ending) => {
        const key = buildTenantObjectKey('t-long', 'evidence', original);
        const name = namePart(original);
        expect(Buffer.byteLength(name)).toBeLessThanOrEqual(150);
        expect(Buffer.byteLength(name)).toBeGreaterThan(140);
        expect(name.isWellFormed()).toBe(true);
        expect(original.startsWith(name.slice(0, -ending.length))).toBe(true);
        expect(name.endsWith(ending)).toBe(true);

        const provider = new LocalStorageProvider();
        await expect(provider.write(key, Buffer.from('x'))).resolves.toMatchObject({ sizeBytes: 1 });
        await expect(provider.head(key)).resolves.toMatchObject({ sizeBytes: 1 });
    });

    it('leaves a name that fits as it is', () => {
        expect(namePart('Договор за наем.pdf')).toBe('Договор за наем.pdf');
    });
});

// ─── Validation ───

describe('Validation helpers', () => {
    it('isAllowedMime accepts PDF', () => {
        expect(isAllowedMime('application/pdf')).toBe(true);
    });

    it('isAllowedMime rejects executable', () => {
        expect(isAllowedMime('application/x-executable')).toBe(false);
    });

    it('isAllowedSize accepts valid size', () => {
        expect(isAllowedSize(1024)).toBe(true);
    });

    it('isAllowedSize rejects zero', () => {
        expect(isAllowedSize(0)).toBe(false);
    });
});
