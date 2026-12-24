/**
 * External NIS2 assessment intake (#6287): one request carrying several files
 * reports each file on its own — added, a duplicate, or refused with its code —
 * and a bad file never stops the rest. A queue that refuses leaves no PENDING
 * row nothing will read. The writes take the Admin tier.
 */
jest.mock('@/app-layer/services/scanned-upload', () => ({ storeScannedUpload: jest.fn() }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn() }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn(async () => undefined) }));
jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));

import {
    addNis2ExternalAssessmentFiles,
    createNis2ExternalAssessment,
    MAX_FILES_PER_UPLOAD,
    rereadNis2ExternalAssessmentFile,
} from '@/app-layer/usecases/nis2-external-assessment';
import { storeScannedUpload } from '@/app-layer/services/scanned-upload';
import { enqueue } from '@/app-layer/jobs/queue';
import { runInTenantContext } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { makeRequestContext } from '../helpers/make-context';

const store = storeScannedUpload as jest.MockedFunction<typeof storeScannedUpload>;
const queue = enqueue as jest.MockedFunction<typeof enqueue>;
const run = runInTenantContext as jest.MockedFunction<typeof runInTenantContext>;

interface FakeRow { id: string; fileRecordId: string; status: string; statusReason: string | null }

function fakeDb(opts: { assessmentStatus?: string | null; existing?: FakeRow[] } = {}) {
    const rows: FakeRow[] = [...(opts.existing ?? [])];
    let n = 0;
    const db = {
        // `holdForAttach`: every file asked for is still there.
        $queryRaw: jest.fn(async (_sql: unknown, _tenantId: string, ids: string[]) => ids.map((id) => ({ id }))),
        nis2ExternalAssessment: {
            findFirst: jest.fn(async () =>
                opts.assessmentStatus === null ? null : { status: opts.assessmentStatus ?? 'DRAFT' },
            ),
            create: jest.fn(async () => ({ id: 'assess-1' })),
        },
        nis2ExternalAssessmentFile: {
            findFirst: jest.fn(async ({ where }: { where: { fileRecordId: string } }) =>
                rows.find((r) => r.fileRecordId === where.fileRecordId) ?? null,
            ),
            count: jest.fn(async () => rows.length),
            create: jest.fn(async ({ data }: { data: { fileRecordId: string } }) => {
                const row = { id: `file-${++n}`, fileRecordId: data.fileRecordId, status: 'PENDING', statusReason: null };
                rows.push(row);
                return { id: row.id };
            }),
            updateMany: jest.fn(async ({ where, data }: { where: { id: string; status?: unknown }; data: Partial<FakeRow> }) => {
                const row = rows.find((r) => r.id === where.id);
                if (!row) return { count: 0 };
                Object.assign(row, data);
                return { count: 1 };
            }),
        },
    };
    run.mockImplementation(async (_ctx, fn) => fn(db as never));
    return { db, rows };
}

const file = (name: string, body = 'text') => new File([body], name, { type: 'text/plain' });
const admin = () => makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
    queue.mockResolvedValue({ id: 'job' } as never);
});

describe('addNis2ExternalAssessmentFiles', () => {
    it('reports each file on its own and does not stop at a refused one', async () => {
        const { rows } = fakeDb();
        store
            .mockResolvedValueOnce({ fileRecordId: 'fr-1', deduplicated: false, sizeBytes: 4 })
            .mockRejectedValueOnce(badRequest('FILE_INFECTED'))
            .mockRejectedValueOnce(badRequest('FILE_TYPE_NOT_ALLOWED'))
            .mockResolvedValueOnce({ fileRecordId: 'fr-1', deduplicated: true, sizeBytes: 4 })
            .mockRejectedValueOnce(new Error('disk on fire'))
            .mockResolvedValueOnce({ fileRecordId: 'fr-2', deduplicated: false, sizeBytes: 4 });

        const result = await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [
            file('policy.txt'),
            file('virus.txt'),
            file('photo.png'),
            file('policy-copy.txt'),
            file('broken.txt'),
            file('register.txt'),
            file('empty.txt', ''),
        ]);

        expect(result.added.map((a) => a.originalName)).toEqual(['policy.txt', 'register.txt']);
        expect(result.duplicates).toEqual([{ originalName: 'policy-copy.txt' }]);
        expect(result.refused).toEqual([
            { originalName: 'virus.txt', code: 'FILE_INFECTED' },
            { originalName: 'photo.png', code: 'FILE_TYPE_NOT_ALLOWED' },
            // A storage fault is named as one, never folded into "not allowed".
            { originalName: 'broken.txt', code: 'STORE_FAILED' },
            { originalName: 'empty.txt', code: 'EMPTY_FILE' },
        ]);
        // The empty file never reached storage.
        expect(store).toHaveBeenCalledTimes(6);
        expect(rows).toHaveLength(2);
        expect(queue.mock.calls.map((c) => (c[1] as { fileId: string }).fileId)).toEqual(['file-1', 'file-2']);
    });

    it('refuses a file whose stored record was deleted since it was matched, recording nothing', async () => {
        const { db, rows } = fakeDb();
        db.$queryRaw.mockResolvedValue([]);
        store.mockResolvedValueOnce({ fileRecordId: 'fr-1', deduplicated: true, sizeBytes: 4 });
        const result = await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [file('a.txt')]);
        expect(result.refused).toEqual([{ originalName: 'a.txt', code: 'STORE_FAILED' }]);
        expect(rows).toEqual([]);
        expect(queue).not.toHaveBeenCalled();
    });

    it('marks a file FAILED with ENQUEUE_FAILED when the queue refuses', async () => {
        const { rows } = fakeDb();
        store.mockResolvedValueOnce({ fileRecordId: 'fr-1', deduplicated: false, sizeBytes: 4 });
        queue.mockRejectedValueOnce(new Error('redis down'));

        const result = await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [file('policy.txt')]);
        expect(result.added).toHaveLength(1);
        expect(rows[0]).toMatchObject({ status: 'FAILED', statusReason: 'ENQUEUE_FAILED' });
    });

    it('refuses a file past the assessment cap by name', async () => {
        const existing = Array.from({ length: 500 }, (_, i) => ({
            id: `old-${i}`, fileRecordId: `old-fr-${i}`, status: 'READY', statusReason: null,
        }));
        fakeDb({ existing });
        store.mockResolvedValueOnce({ fileRecordId: 'fr-new', deduplicated: false, sizeBytes: 4 });
        const result = await addNis2ExternalAssessmentFiles(admin(), 'assess-1', [file('one-more.txt')]);
        expect(result.refused).toEqual([{ originalName: 'one-more.txt', code: 'ASSESSMENT_FULL' }]);
        expect(queue).not.toHaveBeenCalled();
    });

    it('refuses an assessment that is no longer collecting, before storing anything', async () => {
        fakeDb({ assessmentStatus: 'EVALUATING' });
        await expect(addNis2ExternalAssessmentFiles(admin(), 'assess-1', [file('a.txt')])).rejects.toThrow(
            /before the assessment is evaluated/,
        );
        expect(store).not.toHaveBeenCalled();
    });

    it('refuses an empty request and one over the per-request cap', async () => {
        fakeDb();
        await expect(addNis2ExternalAssessmentFiles(admin(), 'assess-1', [])).rejects.toThrow(/No file/);
        const many = Array.from({ length: MAX_FILES_PER_UPLOAD + 1 }, (_, i) => file(`f${i}.txt`));
        await expect(addNis2ExternalAssessmentFiles(admin(), 'assess-1', many)).rejects.toThrow(/at most/);
        expect(store).not.toHaveBeenCalled();
    });

    it.each(['EDITOR', 'READER', 'AUDITOR'] as const)('refuses %s: the writes take the Admin tier', async (role) => {
        fakeDb();
        await expect(
            addNis2ExternalAssessmentFiles(makeRequestContext(role), 'assess-1', [file('a.txt')]),
        ).rejects.toThrow();
        await expect(createNis2ExternalAssessment(makeRequestContext(role), { title: 'x' })).rejects.toThrow();
        expect(store).not.toHaveBeenCalled();
    });
});

describe('rereadNis2ExternalAssessmentFile', () => {
    it('re-queues a FAILED file and refuses a READY one', async () => {
        const { rows } = fakeDb({
            existing: [
                { id: 'f-failed', fileRecordId: 'a', status: 'FAILED', statusReason: 'TIMEOUT' },
                { id: 'f-ready', fileRecordId: 'b', status: 'READY', statusReason: null },
            ],
        });
        // This case needs the status filter honoured, so its db is its own.
        run.mockImplementation(async (_ctx, fn) =>
            fn({
                nis2ExternalAssessment: { findFirst: async () => ({ status: 'DRAFT' }) },
                nis2ExternalAssessmentFile: {
                    updateMany: async ({ where, data }: { where: { id: string; status: { in: string[] } }; data: Partial<FakeRow> }) => {
                        const row = rows.find((r) => r.id === where.id && where.status.in.includes(r.status));
                        if (!row) return { count: 0 };
                        Object.assign(row, data);
                        return { count: 1 };
                    },
                },
            } as never),
        );

        await expect(rereadNis2ExternalAssessmentFile(admin(), 'assess-1', 'f-failed')).resolves.toEqual({ queued: true });
        expect(rows[0]).toMatchObject({ status: 'PENDING', statusReason: null });
        expect(queue).toHaveBeenCalledTimes(1);

        await expect(rereadNis2ExternalAssessmentFile(admin(), 'assess-1', 'f-ready')).rejects.toThrow(/read failed/);
        expect(queue).toHaveBeenCalledTimes(1);
    });
});
