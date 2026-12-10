/**
 * Reading one external-assessment file into passages (#6287): every way a
 * read can end is a named state. Text the AI guard holds back is WITHHELD and
 * stores nothing; a parse with no text is FAILED `EMPTY_DOCUMENT`, never a
 * READY file with zero passages; a file removed meanwhile gets nothing.
 */
jest.mock('@/app-layer/services/knowledge-file-chunks', () => ({ chunkStoredFile: jest.fn() }));
jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));
jest.mock('@/lib/observability/integration-metrics', () => ({ recordNis2ExternalExtract: jest.fn() }));
jest.mock('@/app-layer/services/nis2-external-passages', () => ({
    embedAssessmentPassages: jest.fn(async () => ({ ok: true, embedded: 1, calls: 1, model: 'm' })),
}));

import { extractNis2ExternalFile } from '@/app-layer/services/nis2-external-extract';
import { chunkStoredFile } from '@/app-layer/services/knowledge-file-chunks';
import { runInTenantContext } from '@/lib/db-context';
import { recordNis2ExternalExtract } from '@/lib/observability/integration-metrics';
import { embedAssessmentPassages } from '@/app-layer/services/nis2-external-passages';

const cut = chunkStoredFile as jest.MockedFunction<typeof chunkStoredFile>;
const run = runInTenantContext as jest.MockedFunction<typeof runInTenantContext>;
const embed = embedAssessmentPassages as jest.MockedFunction<typeof embedAssessmentPassages>;

function fakeDb(status = 'PENDING') {
    const row = { status, statusReason: null as string | null };
    const chunks: unknown[] = [];
    const db = {
        nis2ExternalAssessmentFile: {
            findFirst: jest.fn(async () => ({ status: row.status, fileRecord: { pathKey: 'k', mimeType: 'text/plain' } })),
            updateMany: jest.fn(async ({ data }: { data: { status: string; statusReason: string | null } }) => {
                if (row.status !== 'PENDING') return { count: 0 };
                Object.assign(row, data);
                return { count: 1 };
            }),
        },
        nis2ExternalAssessmentChunk: {
            createMany: jest.fn(async ({ data }: { data: unknown[] }) => {
                chunks.push(...data);
                return { count: data.length };
            }),
        },
    };
    run.mockImplementation(async (_ctx, fn) => fn(db as never));
    return { row, chunks };
}

const failed = (outcome: string, reason?: string) =>
    ({ ok: false, outcome, parse: { reason }, transient: false, removeChunks: false }) as never;
const located = (text: string, i = 0) => ({
    chunkIndex: i, text, contentHash: `h${i}`, kind: 'text' as const, page: 1, sectionPath: null,
});
const input = { tenantId: 't1', fileId: 'f1' };

beforeEach(() => jest.clearAllMocks());

describe('extractNis2ExternalFile', () => {
    it('stores the passages and marks the file READY with its counts', async () => {
        const { row, chunks } = fakeDb();
        cut.mockResolvedValueOnce({ ok: true, chunks: [located('Policy text', 0), located('  ', 1), located('More', 2)] } as never);
        const result = await extractNis2ExternalFile(input);
        expect(result).toEqual({ outcome: 'READY', chunks: 2, chars: 'Policy text'.length + 'More'.length });
        expect(row).toMatchObject({ status: 'READY', statusReason: null });
        expect(chunks).toHaveLength(2);
        expect(recordNis2ExternalExtract).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'READY' }));
    });

    it('a parse with no text is FAILED EMPTY_DOCUMENT, never READY with zero passages', async () => {
        const { row, chunks } = fakeDb();
        cut.mockResolvedValueOnce({ ok: true, chunks: [located('   ')] } as never);
        expect(await extractNis2ExternalFile(input)).toMatchObject({ outcome: 'FAILED', reason: 'EMPTY_DOCUMENT' });
        expect(row).toMatchObject({ status: 'FAILED', statusReason: 'EMPTY_DOCUMENT' });
        expect(chunks).toHaveLength(0);
    });

    it.each([
        ['PARSE_WITHHELD', undefined, 'WITHHELD', 'GUARD_WITHHELD'],
        ['SOURCE_UNREADABLE', 'SCAN_GATE', 'UNREADABLE', 'SCAN_GATE'],
        ['SOURCE_UNREADABLE', undefined, 'UNREADABLE', 'READ_FAILED'],
        ['PARSE_FAILED', 'TIMEOUT', 'FAILED', 'TIMEOUT'],
        ['PARSE_FAILED', undefined, 'FAILED', 'PARSE_FAILED'],
    ])('%s (%s) settles %s with reason %s and stores nothing', async (outcome, reason, status, statusReason) => {
        const { row, chunks } = fakeDb();
        cut.mockResolvedValueOnce(failed(outcome, reason));
        expect(await extractNis2ExternalFile(input)).toMatchObject({ outcome: status, reason: statusReason });
        expect(row).toMatchObject({ status, statusReason });
        expect(chunks).toHaveLength(0);
    });

    it('does nothing for a file that is no longer PENDING', async () => {
        fakeDb('READY');
        expect(await extractNis2ExternalFile(input)).toEqual({ outcome: 'NOT_PENDING', chunks: 0, chars: 0 });
        expect(cut).not.toHaveBeenCalled();
    });

    describe('embedding the passages of a READY file (#6288)', () => {
        it('embeds the file it just read, and only that file', async () => {
            fakeDb();
            cut.mockResolvedValueOnce({ ok: true, chunks: [located('Policy text')] } as never);
            await extractNis2ExternalFile(input);
            expect(embed).toHaveBeenCalledTimes(1);
            expect(embed.mock.calls[0][1]).toEqual({ fileId: 'f1' });
        });

        it('keeps the file READY when the embedding route is refused', async () => {
            const { row } = fakeDb();
            embed.mockResolvedValueOnce({ ok: false, reason: 'ROUTE_REFUSED', refusal: 'EMBED_ROUTE_NOT_CONFIGURED', embedded: 0, calls: 0 });
            cut.mockResolvedValueOnce({ ok: true, chunks: [located('Policy text')] } as never);
            const result = await extractNis2ExternalFile(input);
            expect(result.outcome).toBe('READY');
            expect(row.status).toBe('READY');
        });

        it('keeps the file READY when the embedding pass throws', async () => {
            const { row } = fakeDb();
            embed.mockRejectedValueOnce(new Error('db down'));
            cut.mockResolvedValueOnce({ ok: true, chunks: [located('Policy text')] } as never);
            await expect(extractNis2ExternalFile(input)).resolves.toMatchObject({ outcome: 'READY' });
            expect(row.status).toBe('READY');
        });

        it('embeds nothing for a file that did not become READY', async () => {
            fakeDb();
            cut.mockResolvedValueOnce(failed('PARSE_FAILED', 'UNSUPPORTED_MEDIA'));
            await extractNis2ExternalFile(input);
            expect(embed).not.toHaveBeenCalled();
        });
    });
});
