/**
 * The ZIP evidence import's walk over a real archive, with storage, the
 * initiator context and `uploadEvidenceFile` mocked: which entries are
 * dropped silently, skipped with a reason, uploaded (and with which MIME
 * type), which archives are refused whole, and how staging is cleaned up
 * (claimed if nothing else holds it, then released).
 */
import JSZip from 'jszip';
import { Readable } from 'node:stream';

jest.mock('@/lib/observability/job-runner', () => ({
    runJob: (_name: string, fn: () => unknown) => fn(),
}));

jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockEvidenceUpdateMany = jest.fn();
jest.mock('@/lib/prisma', () => {
    const client = {
        evidence: { updateMany: (...a: unknown[]) => mockEvidenceUpdateMany(...a) },
    };
    return { __esModule: true, default: client, prisma: client };
});

const mockFindStaged = jest.fn();
const TENANT_DB = { fileRecord: { findFirst: (...a: unknown[]) => mockFindStaged(...a) } };
jest.mock('@/lib/db-context', () => ({
    withTenantDb: (_tenantId: string, fn: (db: unknown) => unknown) => fn(TENANT_DB),
}));

const STAGING_CLAIM = { claimed: ['staging-file-1'] };
const mockClaimUnheld = jest.fn();
const mockReleaseClaimed = jest.fn();
jest.mock('@/app-layer/services/stored-file-release', () => ({
    claimUnheldFiles: (...a: unknown[]) => mockClaimUnheld(...a),
    releaseClaimedFiles: (...a: unknown[]) => mockReleaseClaimed(...a),
}));

const mockReadStream = jest.fn();
jest.mock('@/lib/storage', () => ({
    FILE_MAX_SIZE_BYTES: 100 * 1024 * 1024,
    getProviderByName: (name: string) => ({
        readStream: (...a: unknown[]) => mockReadStream(name, ...a),
    }),
}));

const mockResolveInitiator = jest.fn();
jest.mock('@/app-layer/context-system', () => ({
    resolveInitiatorContext: (...a: unknown[]) => mockResolveInitiator(...a),
    resolveKeyInitiatorContext: jest.fn(),
}));

const mockUpload = jest.fn();
jest.mock('@/app-layer/usecases/evidence', () => ({
    uploadEvidenceFile: (...a: unknown[]) => mockUpload(...a),
}));

import { runEvidenceImport, MAX_ENTRIES } from '@/app-layer/jobs/evidence-import';
import {
    inflateEntryBounded,
    ArchiveSizeClaimError,
    type JSZipEntryStream,
} from '@/lib/archive/inflate-entry';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import type { EvidenceImportPayload } from '@/app-layer/jobs/types';
import { makeRequestContext } from '../helpers/make-context';
import { understateUncompressedSize } from '../helpers/zip-size-lie';

const PAYLOAD: EvidenceImportPayload = {
    tenantId: 'tenant-1',
    initiatedByUserId: 'user-maria',
    stagingPathKey: 'tenant-1/temp/import.zip',
    stagingFileRecordId: 'staging-file-1',
};

async function zipOf(files: Record<string, string | Buffer>): Promise<Buffer> {
    const zip = new JSZip();
    for (const [name, content] of Object.entries(files)) zip.file(name, content);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function stage(buf: Buffer): void {
    mockFindStaged.mockResolvedValue({ pathKey: PAYLOAD.stagingPathKey, storageProvider: 's3', sizeBytes: buf.length });
    mockReadStream.mockReturnValue(Readable.from([buf]));
}

let nextId = 0;
beforeEach(() => {
    jest.clearAllMocks();
    nextId = 0;
    mockResolveInitiator.mockResolvedValue(makeRequestContext('EDITOR', { tenantId: 'tenant-1' }));
    mockUpload.mockImplementation(async () => ({ id: `ev-${++nextId}` }));
    mockClaimUnheld.mockResolvedValue(STAGING_CLAIM);
    mockReleaseClaimed.mockResolvedValue(undefined);
    mockEvidenceUpdateMany.mockResolvedValue({ count: 0 });
});

describe('MIME type given to each uploaded entry', () => {
    it('infers the type from every accepted extension', async () => {
        const names = ['a.pdf', 'b.png', 'c.jpg', 'd.jpeg', 'e.gif', 'f.webp', 'g.csv', 'h.txt',
            'i.doc', 'j.docx', 'k.xls', 'l.XLSX', 'm.json'];
        stage(await zipOf(Object.fromEntries(names.map((n) => [n, `content of ${n}`]))));
        const res = await runEvidenceImport(PAYLOAD);
        expect(res.extracted).toBe(13);
        const types = Object.fromEntries(
            mockUpload.mock.calls.map((c) => [(c[1] as File).name, (c[1] as File).type]),
        );
        expect(types).toEqual({
            'a.pdf': 'application/pdf',
            'b.png': 'image/png',
            'c.jpg': 'image/jpeg',
            'd.jpeg': 'image/jpeg',
            'e.gif': 'image/gif',
            'f.webp': 'image/webp',
            'g.csv': 'text/csv',
            'h.txt': 'text/plain',
            'i.doc': 'application/msword',
            'j.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'k.xls': 'application/vnd.ms-excel',
            'l.XLSX': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'm.json': 'application/json',
        });
    });

    it('passes the payload category, folder and control to every upload', async () => {
        stage(await zipOf({ 'policy.pdf': 'x' }));
        await runEvidenceImport({ ...PAYLOAD, category: 'HR', folder: 'Q3', controlId: 'ctl-1' });
        expect(mockUpload.mock.calls[0][2]).toEqual({
            title: 'policy.pdf', controlId: 'ctl-1', category: 'HR', folder: 'Q3',
        });
    });
});

describe('entries the walk drops or skips', () => {
    it('drops macOS resource forks silently and skips an empty extension', async () => {
        stage(await zipOf({ 'docs/._report.pdf': 'fork', 'notes.': 'x', 'ok.txt': 'y' }));
        const res = await runEvidenceImport(PAYLOAD);
        expect(res.totalEntries).toBe(2);
        expect(res.skipReasons).toEqual([{ path: 'notes.', reason: 'extension-not-allowed' }]);
        expect(res.extracted).toBe(1);
    });

    it('skips an entry whose compression ratio looks like a bomb', async () => {
        stage(await zipOf({ 'zeros.pdf': Buffer.alloc(2 * 1024 * 1024) }));
        const res = await runEvidenceImport(PAYLOAD);
        expect(res.skipReasons).toEqual([{ path: 'zeros.pdf', reason: 'zip-bomb-ratio' }]);
    });

    it('keeps the first 50 skip reasons and counts the rest', async () => {
        const files: Record<string, string> = {};
        for (let i = 0; i < 51; i++) files[`bin-${String(i).padStart(2, '0')}.exe`] = 'x';
        stage(await zipOf(files));
        const res = await runEvidenceImport(PAYLOAD);
        expect(res.skipped).toBe(51);
        expect(res.skipReasons).toHaveLength(50);
    });

    it('uploads an empty file (declared size 0) like any other', async () => {
        stage(await zipOf({ 'empty.txt': '' }));
        const res = await runEvidenceImport(PAYLOAD);
        expect(res.extracted).toBe(1);
        expect((mockUpload.mock.calls[0][1] as File).size).toBe(0);
    });
});

describe('per-entry failures, progress and retention', () => {
    it('records a non-Error upload failure as the first error and keeps going', async () => {
        stage(await zipOf({ 'a.pdf': 'a', 'b.pdf': 'b' }));
        mockUpload.mockRejectedValueOnce('quota exceeded');
        const progress: Array<{ extracted: number; errored: number }> = [];
        const res = await runEvidenceImport(PAYLOAD, (p) => {
            progress.push({ extracted: p.extracted, errored: p.errored });
        });
        expect(res.errored).toBe(1);
        expect(res.extracted).toBe(1);
        expect(res.firstError).toBe('quota exceeded');
        expect(progress).toEqual([
            { extracted: 0, errored: 1 },
            { extracted: 1, errored: 1 },
        ]);
    });

    it('applies the retention date to every created evidence', async () => {
        stage(await zipOf({ 'a.pdf': 'a', 'b.pdf': 'b' }));
        await runEvidenceImport({ ...PAYLOAD, retentionUntilIso: '2030-01-01T00:00:00.000Z' });
        expect(mockEvidenceUpdateMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', id: { in: ['ev-1', 'ev-2'] } },
            data: { retentionUntil: new Date('2030-01-01T00:00:00.000Z'), retentionPolicy: 'FIXED_DATE' },
        });
    });

    it('writes no retention when nothing was created', async () => {
        stage(await zipOf({ 'x.exe': 'a' }));
        await runEvidenceImport({ ...PAYLOAD, retentionUntilIso: '2030-01-01T00:00:00.000Z' });
        expect(mockEvidenceUpdateMany).not.toHaveBeenCalled();
    });

    it('completes even when deleting the staged ZIP fails, with an Error or not', async () => {
        stage(await zipOf({ 'a.pdf': 'a' }));
        mockClaimUnheld.mockRejectedValueOnce(new Error('already deleted'));
        await expect(runEvidenceImport(PAYLOAD)).resolves.toMatchObject({ extracted: 1 });
        expect(mockReleaseClaimed).not.toHaveBeenCalled();

        stage(await zipOf({ 'a.pdf': 'a' }));
        mockReleaseClaimed.mockRejectedValueOnce('offline');
        await expect(runEvidenceImport(PAYLOAD)).resolves.toMatchObject({ extracted: 1 });
        expect(mockClaimUnheld).toHaveBeenCalledTimes(2);
        expect(mockReleaseClaimed).toHaveBeenCalledTimes(1);
    });
});

function expectStagingReleased(): void {
    expect(mockClaimUnheld).toHaveBeenCalledWith(TENANT_DB, {
        tenantId: 'tenant-1',
        fileRecordIds: ['staging-file-1'],
    });
    expect(mockReleaseClaimed).toHaveBeenCalledWith(STAGING_CLAIM);
}

describe('the staged archive', () => {
    it('is read from the store its record names', async () => {
        stage(await zipOf({ 'a.pdf': 'a' }));
        await runEvidenceImport(PAYLOAD);
        expect(mockFindStaged).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'staging-file-1', tenantId: 'tenant-1' } }));
        expect(mockReadStream.mock.calls).toEqual([['s3', PAYLOAD.stagingPathKey]]);
    });

    it('stops the import when it is no longer on record', async () => {
        mockFindStaged.mockResolvedValue(null);
        await expect(runEvidenceImport(PAYLOAD)).rejects.toThrow('no longer on record');
        expect(mockReadStream).not.toHaveBeenCalled();
    });
});

describe('archives refused whole (staging cleaned up)', () => {
    it('refuses one too large to open in memory, by its recorded size and before reading it', async () => {
        stage(Buffer.alloc(0));
        mockFindStaged.mockResolvedValue({ pathKey: 'k', storageProvider: 'local', sizeBytes: MAX_IN_MEMORY_BYTES + 1 });
        await expect(runEvidenceImport(PAYLOAD)).rejects.toThrow('Split it into several archives');
        expect(mockReadStream).not.toHaveBeenCalled();
        expectStagingReleased();
    });

    it('refuses an archive with more than the entry cap', async () => {
        const files: Record<string, string> = {};
        for (let i = 0; i <= MAX_ENTRIES; i++) files[`f${i}.txt`] = '';
        stage(await zipOf(files));
        await expect(runEvidenceImport(PAYLOAD)).rejects.toThrow(`max is ${MAX_ENTRIES}`);
        expectStagingReleased();
        expect(mockUpload).not.toHaveBeenCalled();
    });

    it('refuses an archive that declares more than the uncompressed budget', async () => {
        const honest = await zipOf({ 'big.pdf': 'tiny' });
        stage(understateUncompressedSize(honest, 'big.pdf', 600 * 1024 * 1024));
        await expect(runEvidenceImport(PAYLOAD)).rejects.toThrow('Possible ZIP-bomb');
        expectStagingReleased();
    });

    it('refuses an unreadable archive delivered as string chunks', async () => {
        stage(Buffer.alloc(0));
        mockReadStream.mockReturnValue(Readable.from(['not', ' a zip']));
        await expect(runEvidenceImport(PAYLOAD)).rejects.toThrow();
        expectStagingReleased();
    });
});

describe('inflateEntryBounded stream events after it has settled', () => {
    type Handlers = { data?: (c: Buffer) => void; error?: (e: Error) => void; end?: () => void };
    function fakeEntry(): { obj: JSZip.JSZipObject; h: Handlers; paused: () => boolean } {
        const h: Handlers = {};
        let paused = false;
        const stream: JSZipEntryStream = {
            on(event: string, fn: (arg?: never) => void) {
                (h as Record<string, unknown>)[event] = fn;
                return stream;
            },
            pause() { paused = true; return stream; },
            resume() { return stream; },
        } as JSZipEntryStream;
        const obj = { internalStream: () => stream } as unknown as JSZip.JSZipObject;
        return { obj, h, paused: () => paused };
    }

    it('ignores data and errors that arrive after the limit refused the entry', async () => {
        const { obj, h, paused } = fakeEntry();
        const p = inflateEntryBounded(obj, 4, 'x.pdf');
        h.data!(Buffer.from('12345'));
        h.data!(Buffer.from('more'));
        h.error!(new Error('late'));
        h.end!();
        await expect(p).rejects.toBeInstanceOf(ArchiveSizeClaimError);
        expect(paused()).toBe(true);
    });

    it('rejects with the stream error, ignoring a later end', async () => {
        const { obj, h } = fakeEntry();
        const p = inflateEntryBounded(obj, 100, 'x.pdf');
        h.data!(Buffer.from('ab'));
        const boom = new Error('inflate failed');
        h.error!(boom);
        h.end!();
        await expect(p).rejects.toBe(boom);
    });
});
