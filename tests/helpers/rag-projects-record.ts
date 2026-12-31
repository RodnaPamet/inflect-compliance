/**
 * A made-up record of the PM module's evaluation (Islestone module 6.5d), over
 * the set that is committed, and a tree of `evals/` to put it in: what the gate
 * reads, for the tests of the gate. No figure in it was measured.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { moduleRetrieverRevision, type EmbeddingRouteFacts } from '@/app-layer/services/knowledge-search-revision';
import type { RetrieverRevision } from '@/lib/ai/embeddings';
import { ragSetHash, RagEvaluationSetSchema } from '@/lib/ai/evals/rag-record';
import { pmKnowledgeTool } from '@/lib/modules/pm/knowledge-tool';

import { REPO_ROOT } from './repo-files';

export const E5_ROUTE: EmbeddingRouteFacts = { model: 'intfloat/multilingual-e5-small', dimensions: 384 };
export const PROJECTS_SET_RAW: unknown = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'evals/rag/sets/projects.json'), 'utf8'));
export const PROJECTS_SET = RagEvaluationSetSchema.parse(PROJECTS_SET_RAW);
export const PROJECT_SOURCES = ['WorkItem', 'WorkItemComment', 'Page', 'PageComment'];

const PRICE_HASH = `sha256:${createHash('sha256').update(fs.readFileSync(path.join(REPO_ROOT, 'evals/cost-meter/prices.json'))).digest('hex')}`;
const chunk = (i: number) => ({ sourceModel: 'WorkItem' as const, sourceKey: 'wi-billed-twice', chunkIndex: i });
const TOP = Array.from({ length: 10 }, (_, i) => chunk(i));

export interface RecordOptions {
    readonly revision?: RetrieverRevision;
    readonly ranAt?: string;
    /** Of the ten nearest, how many the index missed, for every question. */
    readonly recallMiss?: number;
    readonly latencyMs?: number;
    readonly status?: 'COMPLETE' | 'BUDGET_EXHAUSTED';
    readonly corpusSources?: readonly string[];
}

/** A record in which everything passes, but for what `o` says. */
export function projectsRecord(o: RecordOptions = {}) {
    const missed = o.recallMiss ?? 0;
    return {
        setHash: ragSetHash(PROJECTS_SET),
        corpus: PROJECTS_SET.corpus,
        retrieverRevision: o.revision ?? moduleRetrieverRevision(E5_ROUTE, pmKnowledgeTool),
        judgeRevision: { provider: 'anthropic', model: 'claude-haiku-4-5', embeddingModel: 'judge-embed', ragasVersion: '0.4.3', priceTableHash: PRICE_HASH },
        answerRevision: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
        ranAt: o.ranAt ?? '2027-03-01T01:00:00.000Z',
        status: o.status ?? 'COMPLETE',
        spendUsd: 0.4,
        corpusSources: [...(o.corpusSources ?? PROJECT_SOURCES)],
        cases: PROJECTS_SET.cases.map((c) => ({
            caseId: c.id,
            answer: c.kind === 'missing-input' ? `The documents do not include ${c.missingDocument ?? ''}.` : 'an answer',
            retrieved: [],
            retrievalProbe: { ann: [...TOP.slice(0, 10 - missed), ...Array.from({ length: missed }, (_, i) => chunk(100 + i))], exact: TOP, latencyMs: o.latencyMs ?? 40 },
            metrics: { faithfulness: 1, answerRelevancy: 1, contextPrecision: 1, contextRecall: 1 } as Record<string, number | null>,
            abstained: c.kind === 'refusal' || c.kind === 'missing-input',
            judgeOutputs: [],
        })),
    };
}

/** A directory whose `evals/` holds the sets and the cost meter of this repository and these records, and nothing else. */
export function evalsTree(records: Readonly<Record<string, unknown>>): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'module-mount-'));
    for (const dir of ['evals/rag/sets', 'evals/cost-meter']) fs.cpSync(path.join(REPO_ROOT, dir), path.join(root, dir), { recursive: true });
    fs.mkdirSync(path.join(root, 'evals/rag/records'), { recursive: true });
    for (const [file, body] of Object.entries(records)) fs.writeFileSync(path.join(root, 'evals/rag/records', file), JSON.stringify(body));
    return root;
}
