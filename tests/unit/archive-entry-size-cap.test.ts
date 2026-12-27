/**
 * One entry of a ZIP is taken into memory whole and becomes one stored file, so
 * it may be no larger than either allows (`MAX_IN_MEMORY_BYTES`,
 * `FILE_MAX_SIZE_BYTES`). Both ZIP intakes, the evidence bulk import and the
 * NIS2 assessment's, ask that of the size the entry DECLARES, before any of it
 * is inflated, and name the entry they left out; every other document in the
 * archive is still taken. An entry that declares less than it holds is stopped
 * while inflating.
 *
 * Observed on JSZip itself rather than in megabytes of memory: which entries
 * were asked to inflate, and how many bytes came out of each. Neither depends
 * on the machine the test runs on.
 */
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

const CAP = 64 * 1024;

const mockStorage = { readStream: jest.fn(), delete: jest.fn(async () => undefined) };
jest.mock('@/lib/storage', () => ({ getProviderByName: () => mockStorage, FILE_MAX_SIZE_BYTES: 128 * 1024 }));
jest.mock('@/lib/storage/in-memory-limit', () => ({ MAX_IN_MEMORY_BYTES: 64 * 1024 }));
jest.mock('@/lib/storage/index', () => ({ getProviderByName: jest.fn() }));
jest.mock('@/lib/storage/av-scan', () => ({ isDownloadAllowed: () => true }));
jest.mock('@/lib/prisma', () => {
    const prisma = { fileRecord: { delete: jest.fn(async () => ({})) }, evidence: { updateMany: jest.fn() } };
    return { __esModule: true, default: prisma, prisma };
});
jest.mock('@/lib/observability/job-runner', () => ({ runJob: (_name: string, fn: () => unknown) => fn() }));
jest.mock('@/lib/observability/integration-metrics', () => ({ recordNis2ExternalUnpack: jest.fn() }));
jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: jest.fn(({ tenantId }: { tenantId: string }) => ({ tenantId, userId: 'system', requestId: 'job' })),
    resolveInitiatorContext: jest.fn(),
    resolveKeyInitiatorContext: jest.fn(),
}));
jest.mock('@/app-layer/usecases/evidence', () => ({ uploadEvidenceFile: jest.fn() }));
jest.mock('@/app-layer/usecases/nis2-external-assessment', () => ({
    takeNis2ExternalAssessmentFile: jest.fn(),
    enqueueNis2ExternalExtraction: jest.fn(async () => undefined),
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn(async () => undefined) }));
// The archive's own size is not what this suite is about: the record says it fits.
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(),
    withTenantDb: (_tenantId: string, fn: (db: unknown) => unknown) =>
        fn({ fileRecord: { findFirst: async () => ({ pathKey: 'tenant-1/temp/pack.zip', storageProvider: 'local', sizeBytes: 1 }) } }),
}));

import JSZip from 'jszip';

import { runEvidenceImport, type EvidenceImportResult } from '@/app-layer/jobs/evidence-import';
import { unpackNis2ExternalArchive, type Nis2ExternalUnpackResult } from '@/app-layer/services/nis2-external-unpack';
import { resolveInitiatorContext } from '@/app-layer/context-system';
import { uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { takeNis2ExternalAssessmentFile } from '@/app-layer/usecases/nis2-external-assessment';
import type { JSZipEntryStream } from '@/lib/archive/inflate-entry';
import { runInTenantContext } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';
import { understateUncompressedSize } from '../helpers/zip-size-lie';

const upload = uploadEvidenceFile as jest.MockedFunction<typeof uploadEvidenceFile>;
const take = takeNis2ExternalAssessmentFile as jest.MockedFunction<typeof takeNis2ExternalAssessmentFile>;

type Streamable = { name: string; internalStream(type: string): JSZipEntryStream };
const zipObjectPrototype = Object.getPrototypeOf(new JSZip().file('probe', 'x').file('probe')) as Streamable;

/** Entry name -> bytes its inflation emitted. An entry never inflated has no key. */
const inflated = new Map<string, number>();
let internalStream: jest.SpyInstance;

beforeEach(() => {
    jest.clearAllMocks();
    inflated.clear();
    const real = zipObjectPrototype.internalStream;
    internalStream = jest.spyOn(zipObjectPrototype, 'internalStream').mockImplementation(function (this: Streamable, type) {
        const { name } = this;
        const stream = real.call(this, type);
        inflated.set(name, inflated.get(name) ?? 0);
        stream.on('data', (chunk) => inflated.set(name, (inflated.get(name) ?? 0) + chunk.length));
        return stream;
    });
    (resolveInitiatorContext as jest.Mock).mockResolvedValue(
        makeRequestContext('ADMIN', { userId: 'user-1', tenantId: 'tenant-1' }),
    );
});
afterEach(() => internalStream.mockRestore());

async function zipOf(files: Record<string, Buffer>): Promise<Buffer> {
    const zip = new JSZip();
    for (const [name, body] of Object.entries(files)) zip.file(name, body);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function importEvidence(archive: Buffer): Promise<EvidenceImportResult> {
    mockStorage.readStream.mockReturnValue(Readable.from([archive]));
    return runEvidenceImport({
        tenantId: 'tenant-1',
        initiatedByUserId: 'user-1',
        stagingPathKey: 'tenant-1/temp/pack.zip',
        stagingFileRecordId: 'staging-1',
        controlId: null,
        retentionUntilIso: null,
        category: null,
        folder: null,
        requestId: 'req-1',
    });
}

async function unpackNis2(archive: Buffer): Promise<{ result: Nis2ExternalUnpackResult; entries: unknown[] }> {
    let entriesJson = '[]';
    (runInTenantContext as jest.Mock).mockImplementation(async (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({
            nis2ExternalAssessmentArchive: {
                findFirst: async () => ({
                    status: 'PENDING',
                    assessmentId: 'assess-1',
                    uploadedById: 'user-1',
                    assessment: { status: 'DRAFT' },
                    fileRecord: { pathKey: 'k', storageProvider: 'local', scanStatus: 'CLEAN', sizeBytes: 1 },
                }),
                updateMany: async ({ data }: { data: { entriesJson: string } }) => {
                    ({ entriesJson } = data);
                    return { count: 1 };
                },
            },
        }),
    );
    const result = await unpackNis2ExternalArchive(
        { tenantId: 'tenant-1', archiveId: 'arch-1' },
        { readArchive: async () => archive },
    );
    return { result, entries: JSON.parse(entriesJson) as unknown[] };
}

/** Random bytes do not compress, so what comes out tracks what was read in. */
const bytes = (n: number) => crypto.randomBytes(n);

describe('an entry larger than may be taken into memory', () => {
    const pack = () =>
        zipOf({ 'a-first.pdf': bytes(500), 'big/scan.pdf': bytes(CAP + 1), 'edge.pdf': bytes(CAP), 'z-last.pdf': bytes(500) });

    it('is left out of an evidence import by name, never inflated, and the rest is imported', async () => {
        const received: Record<string, number> = {};
        upload.mockImplementation(async (_ctx, file) => {
            received[file.name] = (await file.arrayBuffer()).byteLength;
            return { id: `ev-${file.name}` } as Awaited<ReturnType<typeof uploadEvidenceFile>>;
        });

        const result = await importEvidence(await pack());

        expect(result).toMatchObject({ totalEntries: 4, extracted: 3, skipped: 1, errored: 0 });
        expect(result.skipReasons).toEqual([{ path: 'big/scan.pdf', reason: 'file-too-large' }]);
        expect([...inflated.keys()].sort()).toEqual(['a-first.pdf', 'edge.pdf', 'z-last.pdf']);
        // The files that were taken arrived whole.
        expect(received).toEqual({ 'a-first.pdf': 500, 'edge.pdf': CAP, 'z-last.pdf': 500 });
    });

    it('is refused by name in a NIS2 archive, never inflated, and the rest is taken', async () => {
        const received: Record<string, number> = {};
        take.mockImplementation(async (_ctx, _assessment, file) => {
            received[file.name] = (await file.arrayBuffer()).byteLength;
            return { kind: 'added', id: `f-${file.name}` };
        });

        const { result, entries } = await unpackNis2(await pack());

        expect(result).toEqual({ outcome: 'UNPACKED', entries: 4, added: 3, duplicates: 0, refused: 1 });
        expect(entries).toContainEqual({ name: 'big/scan.pdf', outcome: 'REFUSED', code: 'FILE_TOO_LARGE' });
        expect([...inflated.keys()].sort()).toEqual(['a-first.pdf', 'edge.pdf', 'z-last.pdf']);
        expect(received).toEqual({ 'a-first.pdf': 500, 'edge.pdf': CAP, 'z-last.pdf': 500 });
    });
});

describe('an entry that declares no more than the cap and holds more', () => {
    // JSZip reads 16 KiB of compressed input at a time, so inflation can pass
    // the limit by what one read holds and no more.
    const ONE_READ = 32 * 1024;
    const lying = async () =>
        understateUncompressedSize(await zipOf({ 'scan.pdf': bytes(20 * CAP) }), 'scan.pdf', CAP);

    it('stops an evidence import at the cap', async () => {
        await expect(importEvidence(await lying())).rejects.toThrow(/inflated past/);
        expect(inflated.get('scan.pdf')).toBeLessThanOrEqual(CAP + ONE_READ);
        expect(upload).not.toHaveBeenCalled();
    });

    it('stops a NIS2 archive at the cap', async () => {
        const { result } = await unpackNis2(await lying());
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'SIZE_CLAIM_FALSE' });
        expect(inflated.get('scan.pdf')).toBeLessThanOrEqual(CAP + ONE_READ);
        expect(take).not.toHaveBeenCalled();
    });
});

describe('which limit decides', () => {
    it.each([
        ['the upload limit, where a deployment sets it lower', 10, 25, 10],
        ['what may be taken into memory, where the upload limit is higher', 100, 25, 25],
    ])('%s', (_label, uploadLimit, inMemory, cap) => {
        jest.resetModules();
        jest.doMock('@/lib/storage', () => ({ FILE_MAX_SIZE_BYTES: uploadLimit }));
        jest.doMock('@/lib/storage/in-memory-limit', () => ({ MAX_IN_MEMORY_BYTES: inMemory }));
        const { isOversizeEntry, entryInflateLimit } = require('@/app-layer/jobs/evidence-import') as typeof import('@/app-layer/jobs/evidence-import');
        expect(isOversizeEntry({ uncompressedSize: cap })).toBe(false);
        expect(isOversizeEntry({ uncompressedSize: cap + 1 })).toBe(true);
        expect(entryInflateLimit({ uncompressedSize: 1000 }, 0)).toBe(cap);
    });
});
