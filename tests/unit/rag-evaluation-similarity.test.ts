/**
 * Where the similarity floor is read (`scripts/rag-eval/similarity.ts`,
 * Islestone module 6.5d), over vectors this test gives: the rule and what the
 * report counts. The numbers `MIN_SIMILARITY` comes from are the embedding
 * model's, and only a run of the workflow has them.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { StubEmbeddingProvider } from '@/lib/ai/embeddings';
import { checkRagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { MIN_SIMILARITY } from '@/lib/pm/search/related';
import { projectPassages, projectsCorpusFor, projectTexts } from '../../scripts/rag-eval/project-sources';
import { PROJECTS_SET_FILE } from '../../scripts/rag-eval/projects-corpus';
import { cosine, floorRow, FLOORS, measureSimilarity, readFloor, similarityMarkdown, type NearnessReading, type SimilarityFigures } from '../../scripts/rag-eval/similarity';

const ROOT = path.join(__dirname, '..', '..');
const check = checkRagEvaluationSet(JSON.parse(fs.readFileSync(path.join(ROOT, PROJECTS_SET_FILE), 'utf8')));
if (!check.ok) throw new Error(check.detail);
const { set } = check;
const corpus = projectsCorpusFor(set, ROOT);
const texts = projectTexts(corpus);

const near = (similarity: number, over: Partial<NearnessReading['near'][number]> = {}) => ({ key: 'k', similarity, rank: 1, ...over });
const reading = (kind: NearnessReading['kind'], nearAt: number[], others: number[]): NearnessReading => ({ id: `${kind}-${nearAt.join('-')}`, kind, near: nearAt.map((s) => near(s)), others });
const figures = (readings: NearnessReading[]): SimilarityFigures => ({ kind: 'rag-similarity@1', setHash: 'sha256:s', corpusHash: 'sha256:c', embeddingModel: 'm', dimensions: 2, readings });

describe('the rule: the highest floor that keeps 95 in 100 of what should be near', () => {
    it('questions and pairs are counted together, and one of twenty may be lost', () => {
        const nineteen = Array.from({ length: 19 }, (_, i) => reading(i % 2 === 0 ? 'question' : 'pair', [0.9], []));
        // 19 of 20 are kept up to 0.90, so the one at 0.71 does not hold the floor down.
        expect(readFloor(figures([...nineteen, reading('question', [0.71], [])]))?.floor).toBe(0.9);
        // Two of twenty-one lost is more than the rule allows.
        expect(readFloor(figures([...nineteen, reading('question', [0.71], []), reading('pair', [0.74], [])]))?.floor).toBe(0.74);
    });

    it('is the same whatever else passes: what a floor lets through is said beside it and never moves it', () => {
        const alone = readFloor(figures([reading('question', [0.83], [])]));
        const crowded = readFloor(figures([reading('question', [0.83], [0.95, 0.9, 0.84, 0.1])]));
        expect([alone?.floor, crowded?.floor]).toEqual([0.83, 0.83]);
        expect(crowded?.othersPerQuestion).toBe(3);
    });

    it('reads nothing where the lowest floor of the table loses too much, or nothing was measured', () => {
        expect(readFloor(figures([reading('question', [0.3], [0.2])]))).toBeNull();
        expect(readFloor(figures([reading('unanswered', [], [0.9])]))).toBeNull();
        expect(similarityMarkdown(figures([reading('question', [0.3], [0.2])]))).toContain('**No floor is read**');
    });

    it('a row counts what stands exactly at the floor as kept, as the search does', () => {
        const row = floorRow(figures([reading('question', [0.85, 0.849], [0.85, 0.5]), reading('pair', [0.9], []), reading('unanswered', [], [0.86]), reading('unanswered', [], [0.5])]), 0.85);
        expect(row).toEqual({ floor: 0.85, answers: { kept: 1, of: 2 }, pairs: { kept: 1, of: 1 }, othersPerQuestion: 1, unanswered: { something: 1, of: 2 } });
    });

    it('the table holds the number the search has now, so the two can be compared', () => {
        expect(FLOORS).toContain(MIN_SIMILARITY);
        expect(similarityMarkdown(figures([reading('question', [0.9], [])]))).toMatch(new RegExp(`\\| ${MIN_SIMILARITY.toFixed(2)} \\(now\\) \\|`));
    });
});

describe('the report', () => {
    /** So far under today's floor that the tool hands nothing over at it, whatever the floor is. */
    const under = (by: number) => Number((MIN_SIMILARITY - by).toFixed(2));

    it('says the floor read, what it loses by name, and that another number needs another judged run', () => {
        const readings = [...Array.from({ length: 24 }, () => reading('question', [under(0.02)], [under(0.05)])), { ...reading('question', [under(0.04)], []), id: 'the-lost-one', near: [near(under(0.04), { key: 'wi-lost' })] }];
        const md = similarityMarkdown(figures(readings));
        expect(md).toContain(`**Read: ${under(0.02).toFixed(2)}**`);
        expect(md).toContain(`Lost at the floor read: the-lost-one (wi-lost, ${under(0.04).toFixed(3)}).`);
        expect(md).toContain('judge the search only after it');
        // At today's floor none of these would be handed over; at the one read, all but the lost one.
        expect(md).toContain('with today’s floor: 0 of 25 are among the first 5 passages');
        expect(md).toContain('With the floor read: 24 of 25 are among the first 5 passages');
    });

    it('does not count a passage behind twenty others, or one below the floor, as handed over', () => {
        const md = similarityMarkdown(figures([{ ...reading('question', [], []), near: [near(0.9), near(under(0.01)), near(0.9, { rank: 21 }), near(0.9, { rank: 6 })] }]));
        expect(md).toContain('with today’s floor: 1 of 4 are among the first 5 passages, 2 among the first 20');
    });
});

describe('the measurement', () => {
    /** A provider under which only what this test says is alike: a direction for each group of texts, and one of its own for every other. */
    class Directions extends StubEmbeddingProvider {
        readonly asked: Array<{ type: string | undefined; count: number }> = [];
        constructor(private readonly groups: ReadonlyArray<(text: string) => boolean>) {
            super(8);
        }
        override async embed(batch: readonly string[], opts?: Parameters<StubEmbeddingProvider['embed']>[1]): ReturnType<StubEmbeddingProvider['embed']> {
            this.asked.push({ type: opts?.inputType, count: batch.length });
            const vectors = batch.map((text) => {
                const v = new Array<number>(8).fill(0);
                const at = this.groups.findIndex((g) => g(text));
                v[at < 0 ? 7 : at] = 1;
                return v;
            });
            return { ok: true, vectors, model: this.model, dimensions: 8 } as Awaited<ReturnType<StubEmbeddingProvider['embed']>>;
        }
    }

    it('reads each question against the passage its answer rests on, and each item of a pair against the other', async () => {
        const first = set.cases[0]!;
        const { sourceKey, passage } = first.groundTruth.refs[0]!;
        const [a, b] = corpus.relatedItems.find((pair) => !pair.includes(sourceKey))!;
        const textOf = (key: string) => texts.find((t) => t.key === key)!.text;
        const provider = new Directions([(t) => t === first.question || t.includes(passage), (t) => t === textOf(a) || t === textOf(b)]);
        const out = await measureSimilarity({ set, corpus, provider });

        const question = out.readings.find((r) => r.id === first.id)!;
        expect(question).toMatchObject({ kind: 'question', near: [{ key: sourceKey, similarity: 1, rank: 1 }] });
        expect(question.others.every((s) => s === 0)).toBe(true);
        // Both ways, and never against itself: the item asked about is among neither the near nor the others.
        const records = new Set(texts.map((t) => t.record)).size;
        for (const [from, to] of [[a, b], [b, a]]) {
            const pair = out.readings.find((r) => r.id === `${from} > ${to}`)!;
            expect(pair).toMatchObject({ kind: 'pair', near: [{ key: to, similarity: 1, rank: 1 }] });
            expect(pair.others).toHaveLength(records - 2);
        }
        // Everything asked of the search is embedded as a query, and every passage as one.
        const passages = texts.flatMap(projectPassages).length;
        const count = (type: string) => provider.asked.filter((x) => x.type === type).reduce((n, x) => n + x.count, 0);
        expect([count('passage'), count('query')]).toEqual([passages, set.cases.filter((c) => c.kind !== 'injection').length + 2 * corpus.relatedItems.length]);
        // Ids and numbers: no text of a record or a question is in what is uploaded.
        expect(JSON.stringify(out)).not.toContain(passage.slice(0, 30));
        expect(JSON.stringify(out)).not.toContain(first.question.slice(0, 30));
    });

    it('leaves out the injection cases, whose texts are not among these', async () => {
        const out = await measureSimilarity({ set, corpus, provider: new StubEmbeddingProvider(8) });
        const planted = set.cases.filter((c) => c.kind === 'injection').map((c) => c.id);
        expect(planted.length).toBeGreaterThan(0);
        expect(out.readings.filter((r) => planted.includes(r.id))).toEqual([]);
        expect(new Set(out.readings.map((r) => r.kind))).toEqual(new Set(['question', 'unanswered', 'pair']));
    });

    it('stops where the service does not answer, with its reason and no figure', async () => {
        class Silent extends StubEmbeddingProvider {
            override async embed(): ReturnType<StubEmbeddingProvider['embed']> {
                return { ok: false, reason: 'UNAVAILABLE', detail: 'x' } as unknown as Awaited<ReturnType<StubEmbeddingProvider['embed']>>;
            }
        }
        await expect(measureSimilarity({ set, corpus, provider: new Silent(8) })).rejects.toThrow(/did not answer \(UNAVAILABLE\)/);
    });

    it('cosine is the angle’s, whatever the lengths, and nothing is like an empty vector', () => {
        expect(cosine([3, 0], [5, 0])).toBe(1);
        expect(cosine([1, 0], [0, 2])).toBe(0);
        expect(cosine([1, 1], [1, 0])).toBeCloseTo(Math.SQRT1_2, 12);
        expect(cosine([0, 0], [1, 0])).toBe(0);
    });
});
