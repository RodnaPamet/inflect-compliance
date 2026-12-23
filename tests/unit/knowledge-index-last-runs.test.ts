/**
 * How the last index run of a file the knowledge index does not hold ended:
 * read from the queue, repeated as codes only, and grouped so that no file is
 * named. The message a failed run leaves and the reader of it are one module,
 * so both ends are tested together here.
 */
const db = { fileRecord: { findMany: jest.fn() } };
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (d: typeof db) => unknown) => fn(db)),
}));
const getJobs = jest.fn();
jest.mock('@/app-layer/jobs/queue', () => ({ getQueue: () => ({ getJobs }) }));
jest.mock('@/app-layer/services/knowledge-index', () => ({ indexContext: (tenantId: string) => ({ tenantId }) }));

import {
    describeUnindexedFiles,
    mergeUnindexedFiles,
    readKnowledgeIndexRunRecords,
    runKey,
} from '@/app-layer/services/knowledge-index-last-runs';
import { knowledgeIndexFailureLabel, knowledgeIndexFailureMessage } from '@/lib/knowledge/index-outcome';

const at = (day: string) => Date.parse(`${day}T00:40:00Z`);
const run = (sourceId: string, over: Record<string, unknown> = {}) => ({
    name: 'knowledge-index',
    data: { tenantId: 't-1', sourceModel: 'FileRecord', sourceId },
    failedReason: 'knowledge-index: PARSE_WITHHELD (inj.tool_poisoning.call_tool)',
    finishedOn: at('2026-12-19'),
    ...over,
});
function queue(failed: unknown[], pending: unknown[] = []) {
    getJobs.mockImplementation(async (states: string[]) => (states.includes('failed') ? failed : pending));
}

beforeEach(() => {
    jest.clearAllMocks();
    db.fileRecord.findMany.mockResolvedValue([]);
});

describe('the message a failed run leaves', () => {
    it.each([
        [{ outcome: 'PARSE_FAILED', parse: { reason: 'TIMEOUT' } }, 'PARSE_FAILED (TIMEOUT)'],
        [{ outcome: 'PARSE_WITHHELD', parse: { guardRules: ['inj.tool_poisoning.call_tool', 'inj.x'] } }, 'PARSE_WITHHELD (inj.tool_poisoning.call_tool,inj.x)'],
        [{ outcome: 'EMBED_FAILED', embedFailure: 'timeout' }, 'EMBED_FAILED (timeout)'],
        [{ outcome: 'SOURCE_TOO_LARGE' }, 'SOURCE_TOO_LARGE'],
    ] as const)('%j is read back whole', (failure, label) => {
        const message = knowledgeIndexFailureMessage(failure);
        expect(message).toBe(`knowledge-index: ${label}`);
        expect(knowledgeIndexFailureLabel(message)).toBe(label);
    });

    it('repeats no message it did not write', () => {
        expect(knowledgeIndexFailureLabel('connect postgres://u:sekret@db/x')).toBe('UNNAMED');
        expect(knowledgeIndexFailureLabel('knowledge-index: PARSE_FAILED (a report about Acme Ltd)')).toBe('UNNAMED');
        expect(knowledgeIndexFailureLabel('knowledge-index: PARSE_FAILED (TIMEOUT)\nsekret')).toBe('UNNAMED');
        expect(knowledgeIndexFailureLabel('knowledge-index: SOME_WORD')).toBe('UNNAMED');
        expect(knowledgeIndexFailureLabel(undefined)).toBe('UNNAMED');
        expect(knowledgeIndexFailureLabel('job stalled more than allowable limit')).toBe('STALLED');
    });
});

describe('readKnowledgeIndexRunRecords', () => {
    it('keeps each file\'s newest failed run, and only runs of files', async () => {
        queue([
            run('f-1', { failedReason: 'knowledge-index: PARSE_FAILED (TIMEOUT)', finishedOn: at('2026-12-18') }),
            run('f-1'),
            run('f-1', { failedReason: 'knowledge-index: PARSE_FAILED (UNREACHABLE)', finishedOn: at('2026-12-17') }),
            run('pv-1', { data: { tenantId: 't-1', sourceModel: 'PolicyVersion', sourceId: 'pv-1' } }),
            run('f-2', { name: 'evidence-import' }),
            run('f-3', { data: undefined }),
            undefined,
        ]);
        expect([...(await readKnowledgeIndexRunRecords())].map(([k, r]) => [k, r.lastRun, r.day])).toEqual([
            [runKey('t-1', 'f-1'), 'PARSE_WITHHELD (inj.tool_poisoning.call_tool)', '2026-12-19'],
        ]);
    });

    it('a file queued again reads QUEUED, whatever its last failure was', async () => {
        queue([run('f-1')], [run('f-1', { failedReason: undefined, finishedOn: undefined })]);
        const records = await readKnowledgeIndexRunRecords();
        expect(records.get(runKey('t-1', 'f-1'))).toMatchObject({ lastRun: 'QUEUED', day: null });
        expect(getJobs.mock.calls[1][0]).toEqual(expect.arrayContaining(['delayed', 'waiting', 'active']));
    });
});

describe('describeUnindexedFiles', () => {
    it('groups by kind and last run, PDFs first, and names no file', async () => {
        queue([run('f-1'), run('f-2'), run('f-4', { failedReason: 'knowledge-index: PARSE_FAILED (UNSUPPORTED_MEDIA)' })]);
        db.fileRecord.findMany.mockResolvedValue([{ id: 'f-1' }, { id: 'f-2' }, { id: 'f-3' }]);
        const rows = await describeUnindexedFiles('t-1', ['f-1', 'f-2', 'f-3', 'f-4'], await readKnowledgeIndexRunRecords());
        expect(rows).toEqual([
            { kind: 'pdf', lastRun: 'NONE_ON_RECORD', day: null, files: 1 },
            { kind: 'pdf', lastRun: 'PARSE_WITHHELD (inj.tool_poisoning.call_tool)', day: '2026-12-19', files: 2 },
            { kind: 'other', lastRun: 'PARSE_FAILED (UNSUPPORTED_MEDIA)', day: '2026-12-19', files: 1 },
        ]);
        expect(db.fileRecord.findMany.mock.calls[0][0].where).toEqual({ tenantId: 't-1', id: { in: ['f-1', 'f-2', 'f-3', 'f-4'] }, mimeType: 'application/pdf' });
    });

    it('another tenant\'s run of the same id is not this tenant\'s', async () => {
        queue([run('f-1', { data: { tenantId: 't-2', sourceModel: 'FileRecord', sourceId: 'f-1' } })]);
        const rows = await describeUnindexedFiles('t-1', ['f-1'], await readKnowledgeIndexRunRecords());
        expect(rows).toEqual([{ kind: 'other', lastRun: 'NONE_ON_RECORD', day: null, files: 1 }]);
    });

    it('with nothing missing it reads nothing', async () => {
        expect(await describeUnindexedFiles('t-1', [], new Map())).toEqual([]);
        expect(db.fileRecord.findMany).not.toHaveBeenCalled();
    });

    it('merging adds the counts of rows that agree', () => {
        const row = { kind: 'pdf' as const, lastRun: 'QUEUED', day: null, files: 2 };
        expect(mergeUnindexedFiles([row, { ...row, files: 3 }, { ...row, kind: 'other' }])).toEqual([
            { ...row, files: 5 },
            { ...row, kind: 'other' },
        ]);
    });
});
