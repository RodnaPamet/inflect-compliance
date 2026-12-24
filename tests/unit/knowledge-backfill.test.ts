/**
 * The knowledge backfill: which rows it offers the index, that a preview
 * writes nothing, and what the command prints. The index job's own decisions
 * (approved, CLEAN, not replaced) are tests/unit/knowledge-index-job.test.ts.
 */
const db = {
    policyApproval: { findMany: jest.fn() },
    evidence: { findMany: jest.fn() },
    control: { findMany: jest.fn() },
    questionnaireAnswerLibrary: { findMany: jest.fn() },
    knowledgeChunk: { findMany: jest.fn() },
    knowledgeNote: { count: jest.fn() },
    knowledgeVault: { findUnique: jest.fn(async () => null) },
};
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (d: typeof db) => unknown) => fn(db)),
}));
const enqueueKnowledgeIndex = jest.fn();
const enqueueKnowledgeIndexForFiles = jest.fn();
const enqueueKnowledgeIndexForControls = jest.fn();
const enqueueKnowledgeIndexForLibraryAnswers = jest.fn();
const enqueueNotesIndex = jest.fn();
jest.mock('@/app-layer/jobs/knowledge-index-enqueue', () => ({
    enqueueKnowledgeIndex: (...a: unknown[]) => enqueueKnowledgeIndex(...a),
    enqueueKnowledgeIndexForFiles: (...a: unknown[]) => enqueueKnowledgeIndexForFiles(...a),
    enqueueKnowledgeIndexForControls: (...a: unknown[]) => enqueueKnowledgeIndexForControls(...a),
    enqueueKnowledgeIndexForLibraryAnswers: (...a: unknown[]) => enqueueKnowledgeIndexForLibraryAnswers(...a),
    enqueueNotesIndex: (...a: unknown[]) => enqueueNotesIndex(...a),
}));
jest.mock('@/app-layer/services/knowledge-index', () => ({
    indexContext: (tenantId: string) => ({ tenantId, requestId: 'job:knowledge-index' }),
}));
jest.mock('@/lib/prisma', () => ({ prisma: { tenant: { findMany: jest.fn() }, $disconnect: jest.fn(async () => {}) } }));

import { BACKFILL_MAX_PER_SOURCE, BACKFILL_MAX_READ, backfillTenantKnowledge, planKnowledgeBackfill } from '@/app-layer/services/knowledge-backfill';
import { prisma } from '@/lib/prisma';
import { main, run, type BackfillDeps } from '../../scripts/knowledge-backfill';

function stored(
    versions: string[],
    files: Array<string | null>,
    chunked: Record<string, string[]> = {},
    rows: { controls?: string[]; answers?: string[]; notes?: { indexed: number; unindexed: number } } = {},
) {
    db.knowledgeNote.count.mockImplementation(async (q: { where: { indexedDigest: null | { not: null } } }) =>
        q.where.indexedDigest === null ? (rows.notes?.unindexed ?? 0) : (rows.notes?.indexed ?? 0),
    );
    db.control.findMany.mockResolvedValue((rows.controls ?? []).map((id) => ({ id })));
    db.questionnaireAnswerLibrary.findMany.mockResolvedValue((rows.answers ?? []).map((id) => ({ id })));
    db.policyApproval.findMany.mockResolvedValue(versions.map((policyVersionId) => ({ policyVersionId })));
    db.evidence.findMany.mockResolvedValue(files.map((fileRecordId) => ({ fileRecordId })));
    db.knowledgeChunk.findMany.mockImplementation(async (q: { where: { sourceModel: string; sourceId: { in: string[] } } }) =>
        (chunked[q.where.sourceModel] ?? []).filter((id) => q.where.sourceId.in.includes(id)).map((sourceId) => ({ sourceId })),
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    enqueueKnowledgeIndex.mockResolvedValue({ enqueued: true });
    enqueueNotesIndex.mockResolvedValue({ enqueued: true });
    for (const many of [enqueueKnowledgeIndexForFiles, enqueueKnowledgeIndexForControls, enqueueKnowledgeIndexForLibraryAnswers]) {
        many.mockImplementation(async (_ctx: unknown, ids: string[]) => ({ enqueued: ids.length }));
    }
});

describe('planKnowledgeBackfill', () => {
    it('offers the rows of every source that have no chunk, and leaves the indexed ones alone', async () => {
        stored(
            ['pv-1', 'pv-2'],
            ['f-1', 'f-2', 'f-3'],
            { PolicyVersion: ['pv-2'], FileRecord: ['f-1'], Control: ['c-1', 'c-3'], QuestionnaireAnswerLibrary: ['q-2'] },
            { controls: ['c-1', 'c-2', 'c-3'], answers: ['q-1', 'q-2'], notes: { indexed: 10, unindexed: 30 } },
        );
        const plan = await planKnowledgeBackfill('t-1');
        expect(plan.policyVersionIds).toEqual(['pv-1']);
        expect(plan.controlIds).toEqual(['c-2']);
        expect(plan.answerIds).toEqual(['q-1']);
        expect(plan.fileRecordIds).toEqual(['f-2', 'f-3']);
        expect(plan.unindexedNotes).toBe(30);
        expect(plan.alreadyIndexed).toEqual({ policyVersions: 1, controls: 2, questionnaireAnswers: 1, notes: 10, files: 1 });
        expect(plan.truncated).toEqual({ policyVersions: false, controls: false, questionnaireAnswers: false, notes: false, files: false });
    });

    it('reads approved versions of live policies and files of live, unarchived evidence, in its own tenant', async () => {
        stored([], []);
        await planKnowledgeBackfill('t-1');
        expect(db.policyApproval.findMany.mock.calls[0][0].where).toEqual({ tenantId: 't-1', status: 'APPROVED', policy: { deletedAt: null } });
        expect(db.evidence.findMany.mock.calls[0][0].where).toEqual({ tenantId: 't-1', deletedAt: null, isArchived: false, fileRecordId: { not: null } });
        expect(db.control.findMany.mock.calls[0][0].where).toEqual({ tenantId: 't-1', deletedAt: null, applicability: 'APPLICABLE' });
        // Every library row is the tenant's; the newest per question is offered.
        const answers = db.questionnaireAnswerLibrary.findMany.mock.calls[0][0];
        expect(answers.where).toEqual({ tenantId: 't-1' });
        expect(answers.distinct).toEqual(['questionText']);
        expect(answers.orderBy).toEqual([{ questionText: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }]);
        // Nothing to check for chunks, so the chunk table is not read.
        expect(db.knowledgeChunk.findMany).not.toHaveBeenCalled();
    });

    const ids = (n: number) => Array.from({ length: n }, (_, i) => `pv-${String(i).padStart(5, '0')}`);

    it('offers at most the cap, says the source was cut, and the next run offers what was left', async () => {
        const many = ids(BACKFILL_MAX_PER_SOURCE + 1);
        stored(many, ['f-1']);
        const first = await planKnowledgeBackfill('t-1');
        expect(first.policyVersionIds).toEqual(many.slice(0, BACKFILL_MAX_PER_SOURCE));
        expect(first.truncated).toEqual({ policyVersions: true, controls: false, questionnaireAnswers: false, notes: false, files: false });

        // The first run's rows have a chunk now: the cap counts the rows without one.
        stored(many, ['f-1'], { PolicyVersion: [...first.policyVersionIds] });
        const second = await planKnowledgeBackfill('t-1');
        expect(second.policyVersionIds).toEqual(many.slice(BACKFILL_MAX_PER_SOURCE));
        expect(second.truncated.policyVersions).toBe(false);
    });

    it('reads one past its read bound, so a register larger than that is said to be cut', async () => {
        const all = ids(BACKFILL_MAX_READ + 1);
        stored(all, [], { PolicyVersion: all });
        const plan = await planKnowledgeBackfill('t-1');
        expect(db.policyApproval.findMany.mock.calls[0][0].take).toBe(BACKFILL_MAX_READ + 1);
        expect(plan.policyVersionIds).toEqual([]);
        expect(plan.truncated.policyVersions).toBe(true);
    });
});

const NONE = { policyVersions: 0, controls: 0, questionnaireAnswers: 0, notes: 0, files: 0 };

describe('backfillTenantKnowledge', () => {
    it('without confirm it plans and enqueues nothing', async () => {
        stored(['pv-1'], ['f-1'], {}, { notes: { indexed: 0, unindexed: 1 } });
        const r = await backfillTenantKnowledge({ tenantId: 't-1', confirm: false });
        expect(r.outcome).toBe('PLANNED');
        for (const enqueue of [enqueueKnowledgeIndex, enqueueKnowledgeIndexForControls, enqueueKnowledgeIndexForLibraryAnswers, enqueueNotesIndex, enqueueKnowledgeIndexForFiles]) {
            expect(enqueue).not.toHaveBeenCalled();
        }
    });

    it('with confirm it enqueues versions, controls and answers at once and the files for the parser window', async () => {
        stored(['pv-1', 'pv-2'], ['f-1'], { PolicyVersion: ['pv-2'] }, { controls: ['c-1', 'c-2'], answers: ['q-1'] });
        const r = await backfillTenantKnowledge({ tenantId: 't-1', confirm: true });
        expect(r).toMatchObject({ outcome: 'ENQUEUED', enqueued: { policyVersions: 1, controls: 2, questionnaireAnswers: 1, files: 1 } });
        expect(enqueueKnowledgeIndex.mock.calls).toEqual([[{ tenantId: 't-1', sourceModel: 'PolicyVersion', sourceId: 'pv-1' }]]);
        expect(enqueueKnowledgeIndexForControls.mock.calls).toEqual([[{ tenantId: 't-1' }, ['c-1', 'c-2']]]);
        expect(enqueueKnowledgeIndexForLibraryAnswers.mock.calls).toEqual([[{ tenantId: 't-1' }, ['q-1']]]);
        const [ctx, ids, timing] = enqueueKnowledgeIndexForFiles.mock.calls[0];
        expect(ctx).toEqual({ tenantId: 't-1' });
        expect(ids).toEqual(['f-1']);
        expect(timing).toBe('parser-window');
    });

    it('a workspace’s notes are one job, however many there are, and none when the index covers them all', async () => {
        stored([], [], {}, { notes: { indexed: 10, unindexed: 30 } });
        const r = await backfillTenantKnowledge({ tenantId: 't-1', confirm: true });
        expect(r).toMatchObject({ outcome: 'ENQUEUED', enqueued: { ...NONE, notes: 30 } });
        expect(enqueueNotesIndex.mock.calls).toEqual([[{ tenantId: 't-1' }]]);

        stored([], [], {}, { notes: { indexed: 40, unindexed: 0 } });
        expect(await backfillTenantKnowledge({ tenantId: 't-1', confirm: true })).toMatchObject({ outcome: 'ENQUEUED', enqueued: NONE });
        expect(enqueueNotesIndex).toHaveBeenCalledTimes(1);

        stored([], [], {}, { notes: { indexed: 0, unindexed: 1 } });
        enqueueNotesIndex.mockResolvedValue({ enqueued: false, reason: 'VECTOR_STORE_DISABLED' });
        expect(await backfillTenantKnowledge({ tenantId: 't-1', confirm: true })).toMatchObject({ outcome: 'REFUSED', reason: 'VECTOR_STORE_DISABLED', enqueued: NONE });
    });

    it('an index that is off is a refusal naming the switch, never "0 enqueued"', async () => {
        stored(['pv-1', 'pv-2'], ['f-1']);
        enqueueKnowledgeIndex.mockResolvedValue({ enqueued: false, reason: 'VECTOR_STORE_DISABLED' });
        const r = await backfillTenantKnowledge({ tenantId: 't-1', confirm: true });
        expect(r).toMatchObject({ outcome: 'REFUSED', reason: 'VECTOR_STORE_DISABLED', enqueued: NONE });
        // The switch is the deployment's: the first refusal stops the run.
        expect(enqueueKnowledgeIndex).toHaveBeenCalledTimes(1);
        expect(enqueueKnowledgeIndexForFiles).not.toHaveBeenCalled();
    });

    it('a tenant with only controls to offer hears the switch too', async () => {
        stored([], [], {}, { controls: ['c-1'] });
        enqueueKnowledgeIndexForControls.mockResolvedValue({ enqueued: 0, skipped: { enqueued: false, reason: 'VECTOR_STORE_DISABLED' } });
        const r = await backfillTenantKnowledge({ tenantId: 't-1', confirm: true });
        expect(r).toMatchObject({ outcome: 'REFUSED', reason: 'VECTOR_STORE_DISABLED', enqueued: NONE });
    });

    it('with no parser everything but the files is enqueued and the refusal says what was', async () => {
        stored(['pv-1'], ['f-1'], {}, { controls: ['c-1'], answers: ['q-1'] });
        enqueueKnowledgeIndexForFiles.mockResolvedValue({ enqueued: 0, skipped: { enqueued: false, reason: 'PARSER_NOT_CONFIGURED' } });
        const r = await backfillTenantKnowledge({ tenantId: 't-1', confirm: true });
        expect(r).toMatchObject({ outcome: 'REFUSED', reason: 'PARSER_NOT_CONFIGURED', enqueued: { policyVersions: 1, controls: 1, questionnaireAnswers: 1, files: 0 } });
    });
});

describe('the knowledge-backfill command', () => {
    const plan = {
        policyVersionIds: ['pv-secret-id'],
        controlIds: ['c-secret-id', 'c-2', 'c-3'],
        answerIds: ['q-secret-id'],
        unindexedNotes: 7,
        fileRecordIds: ['f-secret-id', 'f-2'],
        alreadyIndexed: { ...NONE, controls: 4, files: 3 },
        truncated: { policyVersions: false, controls: true, questionnaireAnswers: false, notes: false, files: false },
    };
    function deps(over: Partial<BackfillDeps> = {}) {
        const out: string[] = [];
        const err: string[] = [];
        const d: BackfillDeps = {
            tenants: jest.fn(async () => [{ id: 't-1', slug: 'acme' }]),
            records: jest.fn(async () => new Map()),
            unindexed: jest.fn(async () => [{ kind: 'pdf' as const, lastRun: 'PARSE_FAILED (UNREACHABLE)', day: '2026-12-19', files: 2 }]),
            backfill: jest.fn(async () => ({ outcome: 'PLANNED' as const, plan })),
            out: (l) => out.push(l),
            err: (l) => err.push(l),
            ...over,
        };
        return { d, out, err };
    }

    it('needs exactly one of --tenant and --all', async () => {
        const { d, err } = deps();
        expect(await run([], d)).toBe(2);
        expect(await run(['--all', '--tenant=acme'], d)).toBe(2);
        expect(d.backfill).not.toHaveBeenCalled();
        expect(err[0]).toContain('usage');
    });

    it('previews by default and passes --confirm through', async () => {
        const { d } = deps();
        expect(await run(['--tenant=acme'], d)).toBe(0);
        expect(d.backfill).toHaveBeenLastCalledWith({ tenantId: 't-1', confirm: false });
        expect(await run(['--all', '--confirm'], d)).toBe(0);
        expect(d.tenants).toHaveBeenLastCalledWith(null);
        expect(d.backfill).toHaveBeenLastCalledWith({ tenantId: 't-1', confirm: true });
    });

    it('prints the tenant’s slug and counts, never a row id', async () => {
        const { d, out } = deps();
        await run(['--all'], d);
        expect(JSON.parse(out[0])).toEqual({
            tenant: 'acme',
            outcome: 'PLANNED',
            candidates: { policyVersions: 1, controls: 3, questionnaireAnswers: 1, notes: 7, files: 2 },
            unindexedFiles: [{ kind: 'pdf', lastRun: 'PARSE_FAILED (UNREACHABLE)', day: '2026-12-19', files: 2 }],
            alreadyIndexed: { ...NONE, controls: 4, files: 3 },
            truncated: plan.truncated,
        });
        expect(out.join('\n')).not.toContain('secret-id');
    });

    it('a refusal exits 1 and names its reason; no tenant exits 1', async () => {
        const refused = deps({ backfill: jest.fn(async () => ({ outcome: 'REFUSED' as const, reason: 'VECTOR_STORE_DISABLED' as const, plan, enqueued: NONE })) });
        expect(await run(['--all', '--confirm'], refused.d)).toBe(1);
        expect(JSON.parse(refused.out[0])).toMatchObject({ outcome: 'REFUSED', reason: 'VECTOR_STORE_DISABLED' });
        const none = deps({ tenants: jest.fn(async () => []) });
        expect(await run(['--tenant=nobody'], none.d)).toBe(1);
        expect(none.err[0]).toContain('TENANT_NOT_FOUND');
    });

    describe('--totals, for a public log', () => {
        const two = jest.fn(async () => [{ id: 't-1', slug: 'acme' }, { id: 't-2', slug: 'globex' }]);

        it('prints one line for the whole run, adding the counts up, with no tenant in it', async () => {
            const { d, out } = deps({ tenants: two });
            expect(await run(['--all', '--totals'], d)).toBe(0);
            expect(out).toHaveLength(1);
            expect(out[0].startsWith('[knowledge-backfill] totals {')).toBe(true);
            expect(JSON.parse(out[0].slice('[knowledge-backfill] totals '.length))).toEqual({
                outcome: 'PLANNED',
                candidates: { policyVersions: 2, controls: 6, questionnaireAnswers: 2, notes: 14, files: 4 },
                unindexedFiles: [{ kind: 'pdf', lastRun: 'PARSE_FAILED (UNREACHABLE)', day: '2026-12-19', files: 4 }],
                alreadyIndexed: { ...NONE, controls: 8, files: 6 },
                truncated: plan.truncated,
            });
            expect(out[0]).not.toMatch(/acme|globex|t-1|t-2|secret/);
        });

        it('one refused tenant makes the run a refusal, naming the reason once', async () => {
            const refused = { outcome: 'REFUSED' as const, reason: 'PARSER_NOT_CONFIGURED' as const, plan, enqueued: { ...NONE, policyVersions: 1, controls: 3 } };
            const { d, out } = deps({ tenants: two, backfill: jest.fn(async () => refused) });
            expect(await run(['--all', '--totals', '--confirm'], d)).toBe(1);
            expect(JSON.parse(out[0].slice('[knowledge-backfill] totals '.length))).toMatchObject({
                outcome: 'REFUSED',
                reasons: ['PARSER_NOT_CONFIGURED'],
                enqueued: { ...NONE, policyVersions: 2, controls: 6 },
            });
        });

        it('reads what the queue remembers once, before anything is enqueued', async () => {
            const order: string[] = [];
            const { d } = deps({
                tenants: two,
                records: jest.fn(async () => (order.push('records'), new Map())),
                backfill: jest.fn(async () => (order.push('backfill'), { outcome: 'ENQUEUED' as const, plan, enqueued: { ...NONE, policyVersions: 1, files: 2 } })),
            });
            expect(await run(['--all', '--totals', '--confirm'], d)).toBe(0);
            expect(order).toEqual(['records', 'backfill', 'backfill']);
        });

        it('withholds an error\'s message, which can carry a connection string; without the flag it is printed', async () => {
            const err = jest.spyOn(console, 'error').mockImplementation(() => {});
            jest.mocked(prisma.tenant.findMany).mockRejectedValue(new TypeError('connect postgres://u:sekret@db/x'));
            expect(await main(['--all', '--totals'])).toBe(1);
            expect(err.mock.calls[0].join(' ')).toBe('[knowledge-backfill] FAILED TypeError (message withheld by --totals)');
            expect(await main(['--all'])).toBe(1);
            expect(err.mock.calls[1].join(' ')).toContain('postgres://');
            err.mockRestore();
        });
    });
});
