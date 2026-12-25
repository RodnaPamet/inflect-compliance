/**
 * The `notes-index` job: how a workspace's vault is walked, over an in-memory
 * vault and a scripted indexer. What one note's indexing does is
 * tests/unit/knowledge-index-job.test.ts, and the real tables are
 * tests/integration/knowledge-index-note-source.test.ts.
 */
interface Note {
    id: string;
    contentDigest: string;
    indexedDigest: string | null;
}
let notes: Note[] = [];
const orphanSweeps = jest.fn();
jest.mock('@/app-layer/repositories/NotesVaultRepository', () => ({
    NotesVaultRepository: {
        deleteOrphanChunks: async () => (orphanSweeps(), 0),
        pageUnindexed: async (_db: unknown, _ctx: unknown, { afterId, take }: { afterId?: string; take: number }) =>
            notes
                .filter((n) => n.indexedDigest === null && (!afterId || n.id > afterId))
                .slice(0, take)
                .map(({ id, contentDigest }) => ({ id, contentDigest })),
        countUnindexed: async () => notes.filter((n) => n.indexedDigest === null).length,
        stampIndexed: async (_db: unknown, _ctx: unknown, id: string, digest: string) => {
            const n = notes.find((x) => x.id === id && x.contentDigest === digest);
            if (n) n.indexedDigest = digest;
            return n !== undefined;
        },
    },
}));
jest.mock('@/lib/db/rls-middleware', () => ({ runInTenantContext: async (_ctx: unknown, fn: (db: unknown) => unknown) => fn({}) }));

type Answer = { outcome: string; transient?: boolean };
let answer: (id: string) => Answer | Promise<Answer>;
const tried: string[] = [];
jest.mock('@/app-layer/services/knowledge-index', () => ({
    indexContext: (tenantId: string) => ({ tenantId }),
    indexKnowledgeSourceObserved: async (input: { sourceModel: string; sourceId: string }) => {
        expect(input.sourceModel).toBe('KnowledgeNote');
        tried.push(input.sourceId);
        return answer(input.sourceId);
    },
}));

const queued: Array<{ payload: NotesIndexPayload; options: unknown }> = [];
let queueIsDown = false;
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, payload: NotesIndexPayload, options: unknown) => {
        expect(name).toBe('notes-index');
        if (queueIsDown) throw new Error('redis is away');
        queued.push({ payload, options });
    },
}));

import { enqueueNotesIndex } from '@/app-layer/jobs/knowledge-index-enqueue';
import { isNotesIndexRetryable, isNotesIndexSuccess, NOTES_PER_RUN, runNotesIndexJob } from '@/app-layer/jobs/notes-index';
import type { NotesIndexPayload } from '@/app-layer/jobs/types';

const SWITCHES = {
    VECTOR_STORE_BACKEND: 'pgvector',
    AI_EMBED_LOCAL_BASE_URL: 'http://127.0.0.1:8089',
    AI_EMBED_LOCAL_MODEL: 'intfloat/multilingual-e5-small',
    AI_EMBED_LOCAL_DIMENSIONS: '384',
} as const;
const saved: Record<string, string | undefined> = {};

const INDEXED: Answer = { outcome: 'INDEXED' };
/** Refused because of its own text: another attempt gets the same answer. */
const REFUSED: Answer = { outcome: 'SOURCE_TOO_LARGE' };
const TIMED_OUT: Answer = { outcome: 'EMBED_FAILED', transient: true };

const id = (n: number) => `n${String(n).padStart(4, '0')}`;
const vault = (n: number) => {
    notes = Array.from({ length: n }, (_, i) => ({ id: id(i), contentDigest: `d-${i}`, indexedDigest: null }));
};
const uncovered = () => notes.filter((n) => n.indexedDigest === null).map((n) => n.id);

/** Run the job and every run it queues, as the worker would. */
async function drain(limit = 60) {
    const results = [await runNotesIndexJob({ tenantId: 't1', requestId: 'r1' })];
    while (queued.length > 0) {
        if (results.length > limit) throw new Error('the job keeps queueing itself');
        results.push(await runNotesIndexJob(queued.shift()!.payload));
    }
    return results;
}

beforeEach(() => {
    vault(0);
    queued.length = 0;
    tried.length = 0;
    queueIsDown = false;
    orphanSweeps.mockClear();
    answer = () => INDEXED;
    for (const [k, v] of Object.entries(SWITCHES)) {
        saved[k] = process.env[k];
        process.env[k] = v;
    }
});
afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
});

describe('a walk over the vault', () => {
    it('indexes 25 notes a run, one after another, and queues itself until none is left', async () => {
        vault(60);
        let running = 0;
        answer = async () => {
            running += 1;
            expect(running).toBe(1);
            await Promise.resolve();
            running -= 1;
            return INDEXED;
        };
        const runs = await drain();
        expect(NOTES_PER_RUN).toBe(25);
        expect(runs.map((r) => [r.outcome, r.read, r.remaining])).toEqual([
            ['CONTINUES', 25, 35],
            ['CONTINUES', 25, 10],
            ['COVERED', 10, 0],
        ]);
        expect(tried).toEqual(notes.map((n) => n.id));
        expect(uncovered()).toEqual([]);
    });

    it('reads no note the index covers, and an unchanged vault costs nothing', async () => {
        vault(3);
        notes[1].indexedDigest = 'd-1';
        await drain();
        expect(tried).toEqual([id(0), id(2)]);
        expect((await drain()).map((r) => [r.outcome, r.read])).toEqual([['COVERED', 0]]);
    });

    it('clears the chunks of removed notes before it reads and after it wrote, also with nothing to index', async () => {
        await drain();
        expect(orphanSweeps).toHaveBeenCalledTimes(2);
    });

    it('a note that changed while it was indexed is not marked, and is read again', async () => {
        vault(2);
        let first = true;
        answer = (note) => {
            if (note === id(0) && first) {
                first = false;
                notes[0].contentDigest = 'd-new';
            }
            return INDEXED;
        };
        const runs = await drain();
        expect(runs.map((r) => [r.outcome, r.indexed, r.failed, r.remaining])).toEqual([
            ['CONTINUES', 1, 0, 1],
            ['COVERED', 1, 0, 0],
        ]);
        expect(notes[0].indexedDigest).toBe('d-new');
    });
});

describe('notes that cannot be indexed', () => {
    it('a full run of them never hides the notes after, and the walk ends saying how many are left', async () => {
        vault(60);
        answer = (note) => (note < id(30) ? REFUSED : INDEXED);
        const runs = await drain();
        expect(uncovered()).toEqual(notes.slice(0, 30).map((n) => n.id));
        const last = runs[runs.length - 1];
        expect(last).toMatchObject({ outcome: 'NOTES_NOT_INDEXED', remaining: 30 });
        expect(isNotesIndexSuccess(last.outcome)).toBe(false);
        expect(isNotesIndexRetryable(last.outcome)).toBe(false);
        // One walk that indexed something, and one that did not.
        expect(tried.filter((t) => t === id(0))).toHaveLength(2);
    });

    it('a vault where nothing can be indexed is walked once', async () => {
        vault(30);
        answer = () => REFUSED;
        const runs = await drain();
        expect(runs.map((r) => r.outcome)).toEqual(['CONTINUES', 'NOTES_NOT_INDEXED']);
        expect(tried).toHaveLength(30);
    });

    it('one note whose read throws is a failed note, not a failed run', async () => {
        vault(3);
        answer = (note) => {
            if (note === id(0)) throw new Error('unreadable');
            return INDEXED;
        };
        await drain();
        expect(uncovered()).toEqual([id(0)]);
    });

    it('a run that indexed nothing because a service is down stops, queues nothing and asks for a retry', async () => {
        vault(60);
        for (const down of [TIMED_OUT, { outcome: 'STORE_REFUSED' }]) {
            tried.length = 0;
            answer = () => down;
            const runs = await drain();
            expect(runs.map((r) => r.outcome)).toEqual(['NO_PROGRESS']);
            expect(tried).toHaveLength(NOTES_PER_RUN);
        }
        expect(isNotesIndexRetryable('NO_PROGRESS')).toBe(true);
    });

    it('a superseded note stored no vector for its text, so it is not marked', async () => {
        vault(1);
        answer = () => ({ outcome: 'SUPERSEDED' });
        expect((await drain()).map((r) => r.outcome)).toEqual(['NOTES_NOT_INDEXED']);
        expect(uncovered()).toEqual([id(0)]);
    });

    it.each(['VECTOR_STORE_DISABLED', 'EMBEDDING_NOT_CONFIGURED'] as const)('%s stops at the first note, by name, with no retry', async (outcome) => {
        vault(5);
        answer = () => ({ outcome });
        expect((await drain()).map((r) => r.outcome)).toEqual([outcome]);
        expect(tried).toEqual([id(0)]);
        expect(isNotesIndexRetryable(outcome)).toBe(false);
    });

    it('a next run that cannot be queued is a failure, never a quiet stop', async () => {
        vault(26);
        queueIsDown = true;
        expect((await drain()).map((r) => r.outcome)).toEqual(['QUEUE_ERROR']);
        expect(isNotesIndexRetryable('QUEUE_ERROR')).toBe(true);
    });
});

describe('enqueueNotesIndex', () => {
    it('queues one job per workspace, keeping a request that arrives while one runs', async () => {
        expect(await enqueueNotesIndex({ tenantId: 't1', requestId: 'r1' })).toEqual({ enqueued: true });
        expect(queued).toEqual([
            { payload: { tenantId: 't1', requestId: 'r1' }, options: { deduplication: { id: 'notes-index-t1', keepLastIfActive: true } } },
        ]);
    });

    it('queues nothing while the index is off, and never throws at the write that called it', async () => {
        delete process.env.VECTOR_STORE_BACKEND;
        expect(await enqueueNotesIndex({ tenantId: 't1' })).toEqual({ enqueued: false, reason: 'VECTOR_STORE_DISABLED' });
        process.env.VECTOR_STORE_BACKEND = 'pgvector';
        delete process.env.AI_EMBED_LOCAL_BASE_URL;
        expect(await enqueueNotesIndex({ tenantId: 't1' })).toEqual({ enqueued: false, reason: 'EMBEDDING_NOT_CONFIGURED' });
        process.env.AI_EMBED_LOCAL_BASE_URL = SWITCHES.AI_EMBED_LOCAL_BASE_URL;
        queueIsDown = true;
        expect(await enqueueNotesIndex({ tenantId: 't1' })).toEqual({ enqueued: false, reason: 'QUEUE_ERROR' });
        expect(queued).toEqual([]);
    });
});
