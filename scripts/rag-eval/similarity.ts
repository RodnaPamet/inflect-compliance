/**
 * Where the similarity floor of the PM module's search by meaning lies
 * (Islestone module 6.5d; `docs/ai-architecture/ragas.md`, "The module's own
 * set"). It needs the embedding service and nothing else: no database and no
 * paid model.
 *
 *   npx tsx scripts/rag-eval/similarity.ts --set evals/rag/sets/projects.json \
 *       --out rag-out/similarity.json --md rag-out/similarity.md [--embedder stub]
 *
 * A search by meaning always has a nearest text, however far, and only a number
 * says where it stops being an answer: `MIN_SIMILARITY` in
 * `src/lib/pm/search/related.ts`. The number belongs to one embedding model, so
 * it is measured with the deployment's, on the evaluated texts
 * (`evals/rag/corpus/projects.json`) cut and embedded as the index does it, and
 * the set's questions embedded as the search does it.
 *
 * What should be near:
 *   - the passage a question's answer rests on, to the question;
 *   - each of two work items about one matter (`relatedItems`), to the other,
 *     whose text is then the query, as on a work item's page.
 * What should not be:
 *   - every other record, to that question or item, by its nearest passage;
 *   - whatever is nearest to a question the texts do not answer.
 *
 * THE RULE for reading the floor (`readFloor`): the highest one, in steps of
 * 0.01, that keeps at least 95 in 100 of what should be near, questions and
 * pairs together. A lower one lets more through without need; a higher one loses
 * answers, which the evaluation's own floor for recall (0.95) would not forgive
 * either. The table says what the number costs: how many other records still
 * pass. Where many do, the model tells little apart on these texts, and the
 * order alone does the work.
 *
 * It writes a report, never the constant. A person puts the number there in a
 * reviewed change, and the judged run comes after it: the floor is a term of
 * the revision a record is about.
 *
 * The injection cases are left out: they are asked over other texts.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { moduleQueryText } from '@/app-layer/usecases/module-knowledge-search';
import { PASSAGES_DEFAULT, PASSAGES_MAX } from '@/app-layer/usecases/pm/related-passages';
import { getEmbeddingProvider, StubEmbeddingProvider, type EmbeddingProvider, type EmbeddingInputType } from '@/lib/ai/embeddings';
import { checkRagEvaluationSet, ragSetHash, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { MIN_SIMILARITY } from '@/lib/pm/search/related';

import { projectPassages, projectsCorpusFor, projectsCorpusHash, projectTexts, type ProjectsCorpus } from './project-sources';
import { parseArgs } from './shared';

const EMBED_BATCH = 32;
/** The floors the table reads, 0.70 to 0.95. */
export const FLOORS: readonly number[] = Array.from({ length: 26 }, (_, i) => (70 + i) / 100);
/** What a floor must keep of what should be near. */
export const KEPT_SHARE = 0.95;

/** One question, or one work item asked about, and how near everything is to it. Ids and numbers, never a text. */
export interface NearnessReading {
    readonly id: string;
    readonly kind: 'question' | 'unanswered' | 'pair';
    /** What should be near, each with its similarity. Empty for a question nothing answers. */
    readonly near: ReadonlyArray<{ readonly key: string; readonly similarity: number; /** Where the passage stands among all of them, from 1. */ readonly rank: number }>;
    /** Every other record's nearest passage, the nearest first. */
    readonly others: readonly number[];
}

export interface SimilarityFigures {
    readonly kind: 'rag-similarity@1';
    readonly setHash: string;
    readonly corpusHash: string;
    readonly embeddingModel: string;
    readonly dimensions: number;
    readonly readings: readonly NearnessReading[];
}

async function embedAll(provider: EmbeddingProvider, texts: readonly string[], inputType: EmbeddingInputType): Promise<{ vectors: number[][]; model: string; dimensions: number }> {
    const vectors: number[][] = [];
    let model = provider.model;
    let dimensions = provider.dimensions;
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
        const r = await provider.embed(texts.slice(i, i + EMBED_BATCH), { inputType });
        if (!r.ok) throw new Error(`rag-eval similarity: the embedding service did not answer (${r.reason})`);
        vectors.push(...r.vectors.map((v) => [...v]));
        ({ model, dimensions } = r);
    }
    return { vectors, model, dimensions };
}

/** Cosine similarity, as the store computes it. */
export function cosine(a: readonly number[], b: readonly number[]): number {
    let dot = 0;
    let aa = 0;
    let bb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i]! * b[i]!;
        aa += a[i]! ** 2;
        bb += b[i]! ** 2;
    }
    return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
}

const rounded = (x: number) => Math.round(x * 10_000) / 10_000;

export async function measureSimilarity({ set, corpus, provider }: { readonly set: RagEvaluationSet; readonly corpus: ProjectsCorpus; readonly provider: EmbeddingProvider }): Promise<SimilarityFigures> {
    const texts = projectTexts(corpus);
    const passages = texts.flatMap((t) => projectPassages(t).map((text) => ({ key: t.key, record: t.record, text })));
    const index = await embedAll(provider, passages.map((p) => p.text), 'passage');

    const asked = set.cases.filter((c) => c.kind !== 'injection');
    const itemText = new Map(texts.map((t) => [t.key, t.text]));
    const pairs = corpus.relatedItems.flatMap(([a, b]) => [[a, b], [b, a]] as const);
    const queries = [
        ...asked.map((c) => ({
            id: c.id,
            kind: c.kind === 'task' ? ('question' as const) : ('unanswered' as const),
            text: c.question,
            self: null,
            wanted: c.groundTruth.refs.map((r) => ({ key: r.sourceKey, holds: r.passage as string | null })),
        })),
        ...pairs.map(([from, to]) => ({ id: `${from} > ${to}`, kind: 'pair' as const, text: itemText.get(from)!, self: from, wanted: [{ key: to, holds: null }] })),
    ];
    const askedAs = await embedAll(provider, queries.map((q) => moduleQueryText(q.text)), 'query');
    if (askedAs.model !== index.model) throw new Error(`rag-eval similarity: the texts were embedded with ${index.model}, the questions with ${askedAs.model}`);

    const recordOf = new Map(texts.map((t) => [t.key, t.record]));
    const readings = queries.map((q, i): NearnessReading => {
        const scored = passages.map((p, j) => ({ ...p, similarity: cosine(askedAs.vectors[i]!, index.vectors[j]!) }));
        // The nearest first; the item asked about is no answer to itself.
        const order = scored.filter((p) => p.record !== q.self).sort((a, b) => b.similarity - a.similarity);
        const near = q.wanted.map(({ key, holds }) => {
            const at = order.findIndex((p) => (holds === null ? p.record === recordOf.get(key) : p.key === key && p.text.includes(holds)));
            return { key, similarity: rounded(order[at]!.similarity), rank: at + 1 };
        });
        const nearest = new Map<string, number>();
        for (const p of order) if (!nearest.has(p.record)) nearest.set(p.record, rounded(p.similarity));
        const wanted = new Set(q.wanted.map((w) => recordOf.get(w.key)));
        return { id: q.id, kind: q.kind, near, others: [...nearest].filter(([record]) => !wanted.has(record)).map(([, similarity]) => similarity) };
    });
    return { kind: 'rag-similarity@1', setHash: ragSetHash(set), corpusHash: projectsCorpusHash(corpus), embeddingModel: index.model, dimensions: index.dimensions, readings };
}

/** What one floor keeps and what it lets through. */
export interface FloorRow {
    readonly floor: number;
    readonly answers: { readonly kept: number; readonly of: number };
    readonly pairs: { readonly kept: number; readonly of: number };
    /** Other records at or above it, for one question that has an answer, on average. */
    readonly othersPerQuestion: number;
    /** Questions nothing answers for which some record still is at or above it. */
    readonly unanswered: { readonly something: number; readonly of: number };
}

export function floorRow({ readings }: Pick<SimilarityFigures, 'readings'>, floor: number): FloorRow {
    const of = (kind: NearnessReading['kind']) => readings.filter((r) => r.kind === kind);
    const kept = (kind: NearnessReading['kind']) => {
        const near = of(kind).flatMap((r) => r.near);
        return { kept: near.filter((n) => n.similarity >= floor).length, of: near.length };
    };
    const above = (r: NearnessReading) => r.others.filter((s) => s >= floor).length;
    const questions = of('question');
    return {
        floor,
        answers: kept('question'),
        pairs: kept('pair'),
        othersPerQuestion: questions.length === 0 ? 0 : questions.reduce((sum, r) => sum + above(r), 0) / questions.length,
        unanswered: { something: of('unanswered').filter((r) => above(r) > 0).length, of: of('unanswered').length },
    };
}

/** The rule (the header), or null where even the lowest floor of the table loses too much. */
export function readFloor(figures: Pick<SimilarityFigures, 'readings'>): FloorRow | null {
    const rows = FLOORS.map((floor) => floorRow(figures, floor)).filter(({ answers, pairs }) => {
        const all = answers.of + pairs.of;
        return all > 0 && (answers.kept + pairs.kept) / all >= KEPT_SHARE;
    });
    return rows.at(-1) ?? null;
}

const quantile = (sorted: readonly number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

export function similarityMarkdown(figures: SimilarityFigures): string {
    const { readings } = figures;
    const read = readFloor(figures);
    const spread = (what: string, values: readonly number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return `| ${what} | ${sorted.length} | ${[0, 0.05, 0.5, 0.95, 1].map((q) => (sorted.length === 0 ? '' : quantile(sorted, q)!.toFixed(3))).join(' | ')} |`;
    };
    const nearOf = (kind: NearnessReading['kind']) => readings.filter((r) => r.kind === kind).flatMap((r) => r.near);
    const othersOf = (kind: NearnessReading['kind']) => readings.filter((r) => r.kind === kind).flatMap((r) => r.others);
    const answers = nearOf('question');
    const answeredAt = (floor: number, first: number) => answers.filter((n) => n.rank <= first && n.similarity >= floor).length;
    const says = (floor: number) => `${answeredAt(floor, PASSAGES_DEFAULT)} of ${answers.length} are among the first ${PASSAGES_DEFAULT} passages, ${answeredAt(floor, PASSAGES_MAX)} among the first ${PASSAGES_MAX}`;
    const row = (r: FloorRow) =>
        `| ${r.floor.toFixed(2)}${r.floor === read?.floor ? ' (read)' : ''}${r.floor === MIN_SIMILARITY ? ' (now)' : ''} | ${r.answers.kept} of ${r.answers.of} | ${r.pairs.kept} of ${r.pairs.of} | ${r.othersPerQuestion.toFixed(1)} | ${r.unanswered.something} of ${r.unanswered.of} |`;
    const lost = read ? [...readings].flatMap((r) => r.near.filter((n) => n.similarity < read.floor).map((n) => `${r.id} (${n.key}, ${n.similarity.toFixed(3)})`)) : [];
    return [
        '### Similarity of the projects’ texts: where the floor lies',
        '',
        `Model ${figures.embeddingModel}, ${figures.dimensions} dimensions. \`MIN_SIMILARITY\` (\`src/lib/pm/search/related.ts\`) is ${MIN_SIMILARITY.toFixed(2)} now.`,
        '',
        read
            ? `**Read: ${read.floor.toFixed(2)}**, the highest floor that keeps at least ${KEPT_SHARE * 100}% of the answering passages and related items. At it, ${read.othersPerQuestion.toFixed(1)} other records still pass for a question, on average.`
            : `**No floor is read**: even ${FLOORS[0]!.toFixed(2)} loses more than ${Math.round((1 - KEPT_SHARE) * 100)}% of the answering passages and related items, so the constant cannot be read from this model.`,
        ...(read && read.floor !== MIN_SIMILARITY ? ['', 'A change of the constant makes a new revision: judge the search only after it.'] : []),
        '',
        `Answering passages the tool would hand over, with today’s floor: ${says(MIN_SIMILARITY)}.${read ? ` With the floor read: ${says(read.floor)}.` : ''}`,
        ...(lost.length > 0 ? ['', `Lost at the floor read: ${lost.join(', ')}.`] : []),
        '',
        '| Similarity of | Count | Lowest | 5% | Middle | 95% | Highest |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        spread('an answering passage to its question', answers.map((n) => n.similarity)),
        spread('a work item to the other of its pair', nearOf('pair').map((n) => n.similarity)),
        spread('any other record to a question', othersOf('question')),
        spread('any other record to a work item', othersOf('pair')),
        spread('the nearest record to a question nothing answers', readings.filter((r) => r.kind === 'unanswered').flatMap((r) => r.others.slice(0, 1))),
        '',
        '| Floor | Answering passages kept | Related items kept | Other records that pass, a question | Questions nothing answers that get something |',
        '| --- | --- | --- | --- | --- |',
        ...FLOORS.map((floor) => row(floorRow(figures, floor))),
    ].join('\n');
}

export async function main(argv: readonly string[]): Promise<number> {
    const args = parseArgs(argv, ['set', 'out', 'md', 'embedder']);
    if (!args.set || !args.out || !args.md) throw new Error('rag-eval similarity: --set, --out and --md are required');
    const check = checkRagEvaluationSet(JSON.parse(readFileSync(args.set, 'utf-8')));
    if (!check.ok) throw new Error(`rag-eval similarity: the set is refused: ${check.reason} ${check.detail}`);
    if (args.embedder !== undefined && args.embedder !== 'stub') throw new Error('rag-eval similarity: --embedder is "stub" or absent');
    const choice = args.embedder === 'stub' ? { ok: true as const, provider: new StubEmbeddingProvider(384) } : getEmbeddingProvider();
    if (!choice.ok) throw new Error(`rag-eval similarity: no embedding route is configured (${choice.reason})`);
    const corpus = projectsCorpusFor(check.set, path.resolve(__dirname, '../..'));
    const figures = await measureSimilarity({ set: check.set, corpus, provider: choice.provider });
    writeFileSync(args.out, `${JSON.stringify(figures, null, 2)}\n`);
    writeFileSync(args.md, `${similarityMarkdown(figures)}\n`);
    const read = readFloor(figures);
    console.info(`[rag-eval similarity] ${figures.embeddingModel}: ${read ? `the floor read is ${read.floor.toFixed(2)}` : 'no floor can be read'}; MIN_SIMILARITY is ${MIN_SIMILARITY.toFixed(2)}`);
    return 0;
}

if (require.main === module) {
    main(process.argv.slice(2))
        .then((code) => process.exit(code))
        .catch((err: unknown) => {
            console.error('[rag-eval similarity] FAILED', err instanceof Error ? err.message : err);
            process.exit(1);
        });
}
