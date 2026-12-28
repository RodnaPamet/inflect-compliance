/**
 * Unpacking a ZIP uploaded into an external NIS2 assessment (#6294). Each
 * entry goes through the upload's own intake and is reported by its path with
 * its outcome; an archive from which nothing was taken is FAILED, never an
 * empty success; a false size claim stops the archive; and an uploader who
 * left or lost the admin tier unpacks nothing.
 */
jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: jest.fn(({ tenantId }: { tenantId: string }) => ({ tenantId, userId: 'system', requestId: 'job' })),
    resolveInitiatorContext: jest.fn(),
}));
jest.mock('@/app-layer/usecases/nis2-external-assessment', () => ({
    takeNis2ExternalAssessmentFile: jest.fn(),
    enqueueNis2ExternalExtraction: jest.fn(async () => undefined),
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));
jest.mock('@/lib/observability/integration-metrics', () => ({ recordNis2ExternalUnpack: jest.fn() }));
jest.mock('@/lib/storage/av-scan', () => ({ isDownloadAllowed: (s: string) => s !== 'INFECTED' }));

import JSZip from 'jszip';
import { unpackNis2ExternalArchive } from '@/app-layer/services/nis2-external-unpack';
import { resolveInitiatorContext } from '@/app-layer/context-system';
import {
    enqueueNis2ExternalExtraction,
    takeNis2ExternalAssessmentFile,
} from '@/app-layer/usecases/nis2-external-assessment';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import { makeRequestContext } from '../helpers/make-context';
import { understateUncompressedSize } from '../helpers/zip-size-lie';

const resolve = resolveInitiatorContext as jest.MockedFunction<typeof resolveInitiatorContext>;
const take = takeNis2ExternalAssessmentFile as jest.MockedFunction<typeof takeNis2ExternalAssessmentFile>;
const extract = enqueueNis2ExternalExtraction as jest.MockedFunction<typeof enqueueNis2ExternalExtraction>;
const run = runInTenantContext as jest.MockedFunction<typeof runInTenantContext>;

interface ArchiveRow {
    status: string;
    statusReason?: string | null;
    entriesJson?: string;
    addedCount?: number;
    duplicateCount?: number;
    refusedCount?: number;
    entryCount?: number;
}

function fakeDb(row: ArchiveRow | null, opts: { scanStatus?: string; sizeBytes?: number } = {}) {
    const db = {
        nis2ExternalAssessmentArchive: {
            findFirst: jest.fn(async () =>
                row
                    ? {
                          status: row.status,
                          assessmentId: 'assess-1',
                          uploadedById: 'user-1',
                          assessment: { status: 'DRAFT' },
                          fileRecord: { pathKey: 'k', storageProvider: 'local', scanStatus: opts.scanStatus ?? 'CLEAN', sizeBytes: opts.sizeBytes ?? 1 },
                      }
                    : null,
            ),
            updateMany: jest.fn(async ({ data }: { data: Partial<ArchiveRow> }) => {
                if (!row || row.status !== 'PENDING') return { count: 0 };
                Object.assign(row, data);
                return { count: 1 };
            }),
        },
    };
    run.mockImplementation(async (_ctx, fn) => fn(db as never));
    return db;
}

async function zipOf(files: Record<string, string | Buffer>): Promise<Buffer> {
    const zip = new JSZip();
    for (const [name, body] of Object.entries(files)) zip.file(name, body);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const job = { tenantId: 'tenant-1', archiveId: 'arch-1', requestId: 'req-1' };
const reading = (bytes: Buffer) => ({ readArchive: async () => bytes });

beforeEach(() => {
    jest.clearAllMocks();
    resolve.mockResolvedValue(makeRequestContext('ADMIN', { userId: 'user-1', tenantId: 'tenant-1' }));
});

describe('unpackNis2ExternalArchive', () => {
    it('takes each document through the upload intake and names every entry by its path', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        take.mockImplementation(async (_ctx, _a, file) =>
            file.name === 'old.txt' ? { kind: 'duplicate', id: 'file-old' } : { kind: 'added', id: `file-${file.name}` },
        );
        const bytes = await zipOf({
            'policies/security-policy.pdf': '%PDF-1.5 policy',
            'registers/assets.docx': 'docx bytes',
            'old.txt': 'seen before',
            'photo.png': 'png',
            'inner/more.zip': 'zip',
            '__MACOSX/._security-policy.pdf': 'litter',
        });

        const result = await unpackNis2ExternalArchive(job, reading(bytes));

        expect(result).toEqual({ outcome: 'UNPACKED', entries: 5, added: 2, duplicates: 1, refused: 2 });
        expect(row.status).toBe('UNPACKED');
        const entries = JSON.parse(row.entriesJson ?? '[]') as Array<{ name: string; outcome: string; code?: string }>;
        expect(entries).toEqual(
            expect.arrayContaining([
                { name: 'policies/security-policy.pdf', outcome: 'ADDED' },
                { name: 'registers/assets.docx', outcome: 'ADDED' },
                { name: 'old.txt', outcome: 'DUPLICATE' },
                { name: 'photo.png', outcome: 'REFUSED', code: 'FILE_TYPE_NOT_ALLOWED' },
                { name: 'inner/more.zip', outcome: 'REFUSED', code: 'NESTED_ARCHIVE' },
            ]),
        );
        expect(entries.map((e) => e.name)).not.toContain('__MACOSX/._security-policy.pdf');

        // The intake ran as the uploader, with the entry's own type and its
        // path in the archive as the name it is shown under.
        const pdfCall = take.mock.calls.find((c) => c[2].name === 'security-policy.pdf');
        expect(pdfCall?.[0].userId).toBe('user-1');
        expect(pdfCall?.[2].type).toBe('application/pdf');
        expect(pdfCall?.[3]).toBe('policies/security-policy.pdf');
        expect(pdfCall?.[4]).toEqual({ archiveId: 'arch-1' });
        expect(extract.mock.calls.map((c) => c[1]).sort()).toEqual(['file-assets.docx', 'file-security-policy.pdf']);
        expect(logEvent).toHaveBeenCalledTimes(1);
    });

    it('is FAILED NO_USABLE_ENTRY when nothing could be taken, never an empty success', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        const result = await unpackNis2ExternalArchive(job, reading(await zipOf({ 'a.png': 'x', 'b.xlsx': 'y' })));

        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'NO_USABLE_ENTRY', entries: 2, refused: 2 });
        expect(row).toMatchObject({ status: 'FAILED', statusReason: 'NO_USABLE_ENTRY', addedCount: 0 });
        expect(take).not.toHaveBeenCalled();
    });

    it('is FAILED NO_USABLE_ENTRY for an archive with no files at all', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        const result = await unpackNis2ExternalArchive(job, reading(await zipOf({})));
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'NO_USABLE_ENTRY', entries: 0 });
    });

    it('reports a refusal from the intake by its own code', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        take.mockResolvedValueOnce({ kind: 'added', id: 'f1' }).mockResolvedValueOnce({ kind: 'refused', code: 'ASSESSMENT_FULL' });
        const result = await unpackNis2ExternalArchive(job, reading(await zipOf({ 'a.pdf': 'a', 'b.pdf': 'b' })));

        expect(result).toMatchObject({ outcome: 'UNPACKED', added: 1, refused: 1 });
        expect(JSON.parse(row.entriesJson ?? '[]')).toContainEqual({ name: 'b.pdf', outcome: 'REFUSED', code: 'ASSESSMENT_FULL' });
    });

    it('refuses an entry whose path could escape its folder', async () => {
        // JSZip resolves a `..` segment itself when it reads an archive, so the
        // shape that reaches the job is a backslash path.
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        take.mockResolvedValue({ kind: 'added', id: 'f1' });
        const result = await unpackNis2ExternalArchive(
            job,
            reading(await zipOf({ 'dir\\escape.pdf': 'x', 'ok.pdf': 'y' })),
        );
        const entries = JSON.parse(row.entriesJson ?? '[]') as Array<{ name: string; code?: string }>;
        expect(result.outcome).toBe('UNPACKED');
        expect(entries.find((e) => e.name.includes('escape'))?.code).toBe('UNSAFE_PATH');
        expect(take).toHaveBeenCalledTimes(1);
    });

    it('stops at a false size claim and keeps what was taken before it', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        take.mockResolvedValue({ kind: 'added', id: 'f-first' });
        const honest = await zipOf({ 'first.pdf': 'fine', 'big.pdf': Buffer.alloc(4 * 1024 * 1024) });
        const lying = understateUncompressedSize(honest, 'big.pdf', 1000);

        const result = await unpackNis2ExternalArchive(job, reading(lying));

        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'SIZE_CLAIM_FALSE', added: 1 });
        expect(JSON.parse(row.entriesJson ?? '[]')).toContainEqual({ name: 'big.pdf', outcome: 'REFUSED', code: 'ENTRY_UNREADABLE' });
        expect(extract).toHaveBeenCalledWith(expect.anything(), 'f-first');
    });

    it('refuses bytes that are not a ZIP', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        const result = await unpackNis2ExternalArchive(job, reading(Buffer.from('not a zip at all')));
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'ARCHIVE_UNREADABLE' });
        expect(row.statusReason).toBe('ARCHIVE_UNREADABLE');
    });

    it('refuses an archive with more entries than the cap, before inflating any', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        const many: Record<string, string> = {};
        for (let i = 0; i < 1001; i++) many[`f${i}.txt`] = 'x';
        const result = await unpackNis2ExternalArchive(job, reading(await zipOf(many)));
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'TOO_MANY_ENTRIES' });
        expect(take).not.toHaveBeenCalled();
    });

    it('unpacks nothing when the uploader is no longer an active member', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        resolve.mockResolvedValueOnce(null);
        const readArchive = jest.fn();
        const result = await unpackNis2ExternalArchive(job, { readArchive });
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'UPLOADER_NOT_ACTIVE' });
        expect(readArchive).not.toHaveBeenCalled();
    });

    it('unpacks nothing when the uploader has lost the admin tier', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row);
        resolve.mockResolvedValueOnce(makeRequestContext('EDITOR', { userId: 'user-1' }));
        const readArchive = jest.fn();
        const result = await unpackNis2ExternalArchive(job, { readArchive });
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'UPLOADER_NOT_AUTHORISED' });
        expect(readArchive).not.toHaveBeenCalled();
    });

    it('does not read an archive too large to open in memory, and says so', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row, { sizeBytes: MAX_IN_MEMORY_BYTES + 1 });
        const readArchive = jest.fn();
        const result = await unpackNis2ExternalArchive(job, { readArchive });
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'ARCHIVE_OVER_LIMIT' });
        expect(readArchive).not.toHaveBeenCalled();
    });

    it('does not read an archive the virus scan holds back', async () => {
        const row: ArchiveRow = { status: 'PENDING' };
        fakeDb(row, { scanStatus: 'INFECTED' });
        const readArchive = jest.fn();
        const result = await unpackNis2ExternalArchive(job, { readArchive });
        expect(result).toMatchObject({ outcome: 'FAILED', reason: 'ARCHIVE_UNAVAILABLE' });
        expect(readArchive).not.toHaveBeenCalled();
    });

    it('does nothing for an archive that is no longer PENDING', async () => {
        fakeDb({ status: 'UNPACKED' });
        const readArchive = jest.fn();
        const result = await unpackNis2ExternalArchive(job, { readArchive });
        expect(result.outcome).toBe('NOT_PENDING');
        expect(resolve).not.toHaveBeenCalled();
        expect(logEvent).not.toHaveBeenCalled();
    });
});
