/**
 * A ZIP uploaded into an external NIS2 assessment (#6294) is stored as it is,
 * recorded PENDING and queued for the unpack job — never unpacked in the
 * request. Whatever media type the browser named it under, it is stored as
 * application/zip; one whose bytes the assessment already holds is a
 * duplicate; and a queue that refuses leaves it FAILED, not PENDING for ever.
 */
jest.mock('@/app-layer/services/stored-upload', () => ({ storeUpload: jest.fn() }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn() }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));

import { readFileSync } from 'fs';
import { join } from 'path';
import { NIS2_ARCHIVE_REASONS } from '@/app-layer/services/nis2-external-unpack';
import { addNis2ExternalAssessmentFiles, isZipUpload } from '@/app-layer/usecases/nis2-external-assessment';
import { storeUpload } from '@/app-layer/services/stored-upload';
import { enqueue } from '@/app-layer/jobs/queue';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { makeRequestContext } from '../helpers/make-context';

const store = storeUpload as jest.MockedFunction<typeof storeUpload>;
const queue = enqueue as jest.MockedFunction<typeof enqueue>;
const run = runInTenantContext as jest.MockedFunction<typeof runInTenantContext>;

interface ArchiveRow { id: string; fileRecordId: string; status: string; statusReason: string | null }

function fakeDb(existing: ArchiveRow[] = []) {
    const archives: ArchiveRow[] = [...existing];
    let n = 0;
    const db = {
        // `holdForAttach`: every file asked for is still there.
        $queryRaw: jest.fn(async (_sql: unknown, _tenantId: string, ids: string[]) => ids.map((id) => ({ id }))),
        nis2ExternalAssessment: { findFirst: jest.fn(async () => ({ status: 'DRAFT' })) },
        nis2ExternalAssessmentFile: {
            findFirst: jest.fn(async () => null),
            count: jest.fn(async () => 0),
            create: jest.fn(async () => ({ id: `file-${++n}` })),
            updateMany: jest.fn(async () => ({ count: 1 })),
        },
        nis2ExternalAssessmentArchive: {
            count: jest.fn(async () => archives.filter((a) => a.status === 'PENDING').length),
            findFirst: jest.fn(async ({ where }: { where: { fileRecordId: string } }) =>
                archives.find((a) => a.fileRecordId === where.fileRecordId) ?? null,
            ),
            create: jest.fn(async ({ data }: { data: { fileRecordId: string } }) => {
                const row = { id: `arch-${++n}`, fileRecordId: data.fileRecordId, status: 'PENDING', statusReason: null };
                archives.push(row);
                return { id: row.id };
            }),
            updateMany: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<ArchiveRow> }) => {
                const row = archives.find((a) => a.id === where.id);
                if (!row) return { count: 0 };
                Object.assign(row, data);
                return { count: 1 };
            }),
        },
    };
    run.mockImplementation(async (_ctx, fn) => fn(db as never));
    return { db, archives };
}

const admin = () => makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
    queue.mockResolvedValue({ id: 'job' } as never);
});

describe('isZipUpload', () => {
    it('knows a ZIP by its media type or its name', () => {
        expect(isZipUpload(new File(['x'], 'a.zip', { type: 'application/zip' }))).toBe(true);
        expect(isZipUpload(new File(['x'], 'a', { type: 'application/x-zip-compressed' }))).toBe(true);
        expect(isZipUpload(new File(['x'], 'Evidence.ZIP', { type: '' }))).toBe(true);
        expect(isZipUpload(new File(['x'], 'a.pdf', { type: 'application/pdf' }))).toBe(false);
    });
});

describe('addNis2ExternalAssessmentFiles with an archive', () => {
    it('stores a ZIP as application/zip, records it PENDING and queues the unpack after the rows commit', async () => {
        const { archives } = fakeDb();
        store
            .mockResolvedValueOnce({ fileRecordId: 'fr-zip', deduplicated: false, sizeBytes: 100 })
            .mockResolvedValueOnce({ fileRecordId: 'fr-doc', deduplicated: false, sizeBytes: 4 });

        const result = await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [
            new File(['PK'], 'evidence.zip', { type: 'application/x-zip-compressed' }),
            new File(['text'], 'policy.txt', { type: 'text/plain' }),
        ]);

        expect(result.archives).toEqual([{ id: 'arch-1', originalName: 'evidence.zip' }]);
        expect(result.added.map((a) => a.originalName)).toEqual(['policy.txt']);
        const [, zipFile, accept] = store.mock.calls[0];
        expect(zipFile.type).toBe('application/zip');
        expect([...(accept ?? [])]).toEqual(['application/zip']);
        expect(archives[0]).toMatchObject({ status: 'PENDING', fileRecordId: 'fr-zip' });
        expect(queue.mock.calls.map((c) => c[0])).toEqual(['nis2-external-extract', 'nis2-external-unpack']);
        expect(queue.mock.calls[1][1]).toMatchObject({ archiveId: 'arch-1' });
        expect(logEvent).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({ action: 'NIS2_EXTERNAL_ASSESSMENT_ARCHIVE_ADDED' }),
        );
    });

    it('reports an archive the assessment already holds as a duplicate and queues nothing', async () => {
        fakeDb([{ id: 'arch-old', fileRecordId: 'fr-zip', status: 'UNPACKED', statusReason: null }]);
        store.mockResolvedValueOnce({ fileRecordId: 'fr-zip', deduplicated: true, sizeBytes: 100 });

        const result = await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [
            new File(['PK'], 'again.zip', { type: 'application/zip' }),
        ]);

        expect(result.duplicates).toEqual([{ originalName: 'again.zip' }]);
        expect(result.archives).toEqual([]);
        expect(queue).not.toHaveBeenCalled();
    });

    it('reports an infected archive by its code', async () => {
        fakeDb();
        store.mockRejectedValueOnce(badRequest('FILE_INFECTED'));
        const result = await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [
            new File(['PK'], 'bad.zip', { type: 'application/zip' }),
        ]);
        expect(result.refused).toEqual([{ originalName: 'bad.zip', code: 'FILE_INFECTED' }]);
    });

    it('marks an archive FAILED with ENQUEUE_FAILED when the queue refuses', async () => {
        const { archives } = fakeDb();
        store.mockResolvedValueOnce({ fileRecordId: 'fr-zip', deduplicated: false, sizeBytes: 100 });
        queue.mockRejectedValueOnce(new Error('redis down'));

        await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [new File(['PK'], 'e.zip', { type: 'application/zip' })]);

        expect(archives[0]).toMatchObject({ status: 'FAILED', statusReason: 'ENQUEUE_FAILED' });
    });
});

describe('what became of an archive is said in words, in both languages', () => {
    it.each(['en', 'bg'])('%s: every reason of an external NIS2 assessment', (locale) => {
        const messages = JSON.parse(readFileSync(join(__dirname, '../../messages', `${locale}.json`), 'utf8')) as { audits: { nis2External: { reason: Record<string, string> } } };
        expect(NIS2_ARCHIVE_REASONS.length).toBeGreaterThan(20);
        expect(NIS2_ARCHIVE_REASONS.filter((code) => !messages.audits.nis2External.reason[code])).toEqual([]);
    });
});
