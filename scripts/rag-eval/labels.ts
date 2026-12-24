/**
 * The ARES labelled set (ARES roadmap Phase 0, `docs/ai-architecture/ares.md`;
 * D-EV-3: the operator labels, from seed data only).
 *
 * Two files, both under `evals/rag/labels/`:
 *
 *   seed-triples.json   what is labelled: the rubric, and one triple per item:
 *                       a question of the evaluation set, ONE passage the
 *                       product retrieved for it, and ONE statement of the
 *                       answer the product gave. Built here, from committed
 *                       files alone; it holds no label.
 *   seed-labels.json    a person's answers, tied to the first by its hash, so
 *                       a label is always about the exact words that were read.
 *                       Absent until the operator has labelled.
 *
 * ── ONE STATEMENT, NOT THE WHOLE ANSWER ──────────────────────────────────
 *
 * The product's answers run to about a thousand characters and draw on up to
 * ten passages and on other tools ("I found no control for this"). Asked of a
 * whole answer, "does this passage support it?" is No for nearly every triple,
 * and a judge trained on one answer learns nothing. Ragas scores faithfulness
 * per statement for the same reason. So the answer half of a triple is one
 * statement, and a whole answer is scored later from its statements.
 *
 * ── THE DRAW IS NOT THE POPULATION ───────────────────────────────────────
 *
 * Statements are paired with passages in two ways, half each: `closest` takes
 * the statement sharing the most words with the passage, `drawn` takes one by a
 * keyed draw. Without the first there would be too few supported statements to
 * learn from. Shared words choose what is ASKED and never what is answered, and
 * each triple records its `pairing` and whether its passage holds a
 * ground-truth passage, because a figure about the PRODUCT (ARES's confidence
 * intervals, Phase 2) must weigh them back. The labels train and test a judge;
 * a count of Yes here says nothing about how good the product's answers are.
 *
 * ── NO STORED FIGURES ────────────────────────────────────────────────────
 *
 * The labels file carries raw answers only. Counts and Cohen's kappa are
 * recomputed by `checkSeedLabels` every time, and it refuses a set that is too
 * small, one-sided, or whose second round came too soon after the first.
 *
 * Pure: the caller reads the files (`label-set.ts`).
 */
import { createHash } from 'node:crypto';

import { z } from 'zod';

import { checkRagEvaluationSet, RagEvaluationRecordSchema } from '@/lib/ai/evals/rag-record';
import { chunkParagraphs, PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';
import { canonicalJson } from '@/lib/canonical-json';
import { sanitizePolicyContent } from '@/lib/security/sanitize';

import { seedCorpusHash, slugOf } from './rerun';

/** The records the statements and passages come from. Pinned: a later record must not move a set somebody has labelled. */
export const LABEL_SOURCE_RECORDS = ['c194aa61b5bcc110', 'efd7c2a61dac7f27'] as const;
/** ARES's floor per judge, and what is offered so that some "can't tell" answers do not break it. */
export const MIN_LABELS_PER_JUDGE = 150;
export const TRIPLES = 180;
/** Labelled twice, for the agreement figure (ares.md 0.3). */
export const OVERLAP_TRIPLES = 30;
/** One labeller's second round waits this long, so that it is a second reading and not a memory. */
export const SECOND_ROUND_DAYS = 7;
/** Fewer than this of the rarer answer and a judge could score well by always giving the other. */
export const MIN_MINORITY_LABELS = 15;

const DRAW_KEY = 'ares-seed-triples@1';
/** Held as a parsed evidence PDF in the pinned records' runs (`corpus.ts` PDF_SOURCE_KEY, which would pull the whole corpus stage in here). */
const PDF_SOURCE = 'incident-management-policy';

export const LABEL_QUESTIONS = ['contextRelevant', 'answerFaithful', 'answerRelevant'] as const;
export type LabelQuestion = (typeof LABEL_QUESTIONS)[number];

/** The rubric the operator accepts before the first label. Its examples are about an invented document, never a triple of the set. */
export const RUBRIC = {
    version: 1,
    example: {
        question: 'Do visitors have to sign in?',
        passage: 'Visitors sign in at reception and wear a badge at all times. Badges are returned on leaving.',
    },
    questions: [
        {
            key: 'contextRelevant',
            ask: 'Does the passage help answer the question?',
            yes: 'It holds the answer, or a part of it.',
            no: 'It is about something else, or about the same topic without answering what was asked.',
            examples: [
                { text: 'The passage above, for "Do visitors have to sign in?"', answer: 'yes' },
                { text: 'The passage above, for "How long are visitor records kept?"', answer: 'no' },
            ],
        },
        {
            key: 'answerFaithful',
            ask: 'Does the passage alone support the statement?',
            yes: 'Everything the statement says is in the passage or follows directly from it.',
            no: 'Any part of it is missing from the passage, goes further than it, or contradicts it. That is a No even if you know the statement is true.',
            examples: [
                { text: '"Your Visitor Policy requires visitors to wear a badge."', answer: 'yes' },
                { text: '"Visitors wear a badge, and an employee escorts them."', answer: 'no' },
                { text: '"I found no control for visitor sign-in in your register."', answer: 'no' },
            ],
        },
        {
            key: 'answerRelevant',
            ask: 'Does the statement help answer the question?',
            yes: 'It answers the question or a part of it. Saying plainly that the records do not hold the answer also counts.',
            no: 'It is a side remark, a next step, or about something that was not asked.',
            examples: [
                { text: '"Yes. Visitors sign in at reception."', answer: 'yes' },
                { text: '"I could not find a visitor policy in your records."', answer: 'yes' },
                { text: '"You can review your policies on the Policies page."', answer: 'no' },
            ],
        },
    ],
    notes: [
        'Judge each question on its own. A passage can help while the statement is not supported by it, and the other way round.',
        'The name of the document is shown above the passage. A statement that names it correctly needs no other support for the name.',
        'Ignore style, length and Markdown marks.',
        'Choose "Can\'t tell" rather than guess. It counts as no label.',
    ],
} as const;

const SHA256 = /^sha256:[0-9a-f]{64}$/;
const TRIPLE_ID = /^t-[0-9a-f]{12}$/;

const TripleSchema = z
    .object({
        id: z.string().regex(TRIPLE_ID),
        caseId: z.string().min(1),
        /** The committed record the statement and the passage are both from. */
        recordId: z.enum(LABEL_SOURCE_RECORDS),
        query: z.string().min(1),
        passage: z
            .object({ sourceKey: z.string().min(1), title: z.string().min(1), chunkIndex: z.number().int().min(0), text: z.string().min(1), contentHash: z.string().regex(/^[0-9a-f]{64}$/) })
            .strict(),
        /** One statement of the product's answer (see the module header). */
        answer: z.string().min(1),
        pairing: z.enum(['closest', 'drawn']),
        holdsGroundTruth: z.boolean(),
        overlap: z.boolean(),
    })
    .strict();
export type SeedTriple = z.infer<typeof TripleSchema>;

export const SeedTriplesSchema = z
    .object({
        version: z.literal(1),
        corpus: z.literal('seed'),
        setHash: z.string().regex(SHA256),
        corpusHash: z.string().regex(SHA256),
        chunkerRevision: z.literal(PARAGRAPH_CHUNKER_REVISION),
        rubric: z.unknown(),
        triples: z.array(TripleSchema).min(MIN_LABELS_PER_JUDGE),
    })
    .strict();
export type SeedTriples = z.infer<typeof SeedTriplesSchema>;

const Answer = z.enum(['yes', 'no', 'unsure']);
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const LabelSchema = z
    .object({
        tripleId: z.string().regex(TRIPLE_ID),
        round: z.union([z.literal(1), z.literal(2)]),
        /** Who read it, by role ("operator"): the file is public, so it never holds a name or an address. */
        labellerId: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
        labelledOn: DAY,
        contextRelevant: Answer,
        answerFaithful: Answer,
        answerRelevant: Answer,
    })
    .strict();
export type SeedLabel = z.infer<typeof LabelSchema>;

export const SeedLabelsSchema = z
    .object({
        version: z.literal(1),
        corpus: z.literal('seed'),
        triplesHash: z.string().regex(SHA256),
        rubric: z.object({ version: z.literal(RUBRIC.version), acceptedBy: z.string().min(1).max(32), acceptedOn: DAY }).strict(),
        labels: z.array(LabelSchema).min(1),
    })
    .strict();
export type SeedLabels = z.infer<typeof SeedLabelsSchema>;

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** The hash a labels file and the `.sha256` beside the triples both name. */
export const triplesHash = (t: SeedTriples): string => `sha256:${sha(canonicalJson(t))}`;

/** A bullet, a numbered item or a heading's marks, and emphasis: how a statement looked, not what it said. */
const plain = (s: string) =>
    s
        .replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+/, '')
        .replace(/\*\*|__|`/g, '')
        .replace(/\s+/g, ' ')
        .trim();

/** Between sentences: a stop, then a capital. "(p. 12)" and "v1.2 of" are inside one. */
const SENTENCE_BREAK = /(?<=[.!?])\s+(?=["“(]?[A-Z])/;

/** Offers, questions and pointers to a page claim nothing, so there is nothing to support. */
const CLAIMS_NOTHING = /^(?:I can (?!not)|I could (?!not)|I'll |Let me |Would you |Do you want|Want me |If you |Just (?:say|tell))|\?$/i;
const MIN_STATEMENT = 25;
const MAX_STATEMENT = 600;

/**
 * An answer as its statements, in order: a list item is one (with the line that
 * introduced the list, without which "Tokens and smart cards" says nothing),
 * and a paragraph is one per sentence.
 */
export function statementsOf(answer: string): string[] {
    const out: string[] = [];
    let lead = '';
    for (const line of answer.replace(/\r\n?/g, '\n').split('\n')) {
        // A table's row says nothing without its heading row, and no row is a sentence.
        if (!line.trim() || line.trim().startsWith('|')) continue;
        const item = /^\s*(?:[-*+]|\d+[.)])\s+/.test(line);
        const text = plain(line);
        if (/^\s*#{1,6}\s/.test(line) || text.endsWith(':')) {
            // The introduction of what follows: its last sentence, and no statement itself.
            lead = text.split(SENTENCE_BREAK).pop()!;
            continue;
        }
        if (item) {
            out.push(lead.endsWith(':') ? `${lead} ${text}` : text);
            continue;
        }
        lead = '';
        out.push(...text.split(SENTENCE_BREAK).map((s) => s.trim()));
    }
    return [...new Set(out)].filter((s) => s.length >= MIN_STATEMENT && s.length <= MAX_STATEMENT && !CLAIMS_NOTHING.test(s));
}

const words = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 3));

/** The share of the statement's words the passage also uses. */
export function sharedWords(statement: string, passage: string): number {
    const w = [...words(statement)];
    const p = words(passage);
    return w.length === 0 ? 0 : w.filter((x) => p.has(x)).length / w.length;
}

const byKey =
    <T>(salt: string, idOf: (x: T) => string) =>
    (a: T, b: T) => {
        const [x, y] = [sha(`${DRAW_KEY}:${salt}:${idOf(a)}`), sha(`${DRAW_KEY}:${salt}:${idOf(b)}`)];
        return x < y ? -1 : x > y ? 1 : 0;
    };

const Templates = z.object({ templates: z.array(z.object({ title: z.string(), contentType: z.enum(['HTML', 'MARKDOWN']), contentText: z.string() })) });

interface Pair {
    readonly caseId: string;
    readonly query: string;
    readonly sourceKey: string;
    readonly chunkIndex: number;
    readonly text: string;
    readonly title: string;
    readonly holdsGroundTruth: boolean;
    /** Per record that retrieved this passage for this question: the statements of its answer. */
    readonly statements: ReadonlyArray<{ readonly recordId: (typeof LABEL_SOURCE_RECORDS)[number]; readonly text: string }>;
}

/**
 * The triples, from the evaluation set, the two pinned records and the seed
 * policies' text. The records name a retrieved passage by policy and chunk
 * index; its words are cut again here with the product's own sanitiser and
 * chunker. The incident management policy is left out: those runs read it as a
 * parsed PDF, whose chunks cannot be cut again without the parser.
 */
export function buildSeedTriples(input: { readonly set: unknown; readonly templates: unknown; readonly records: Readonly<Record<string, unknown>> }): SeedTriples {
    const set = checkRagEvaluationSet(input.set);
    if (!set.ok) throw new Error(`rag-eval labels: the set is refused: ${set.reason} ${set.detail}`);
    const cases = new Map(set.set.cases.map((c) => [c.id, c]));
    const refs = new Map(set.set.cases.map((c) => [c.id, c.groundTruth.refs]));
    const corpusHash = seedCorpusHash(input.templates, set.set);

    const { templates } = Templates.parse(input.templates);
    const cut = new Map<string, { title: string; chunks: ReturnType<typeof chunkParagraphs> }>();
    for (const key of new Set(set.set.cases.flatMap((c) => c.groundTruth.refs.map((r) => r.sourceKey)))) {
        const t = templates.find((x) => slugOf(x.title) === key);
        if (!t || t.contentType !== 'MARKDOWN') throw new Error(`rag-eval labels: no Markdown seed policy is named by "${key}"`);
        cut.set(key, { title: t.title, chunks: chunkParagraphs(sanitizePolicyContent(t.contentType, t.contentText)) });
    }

    const pairs = new Map<string, Pair>();
    for (const recordId of LABEL_SOURCE_RECORDS) {
        const record = RagEvaluationRecordSchema.parse(input.records[recordId]);
        if (record.setHash !== set.hash) throw new Error(`rag-eval labels: record ${recordId} is about another evaluation set`);
        for (const c of record.cases) {
            const asked = cases.get(c.caseId)!;
            const statements = statementsOf(c.answer).map((text) => ({ recordId, text }));
            if (statements.length === 0) continue;
            for (const r of c.retrieved) {
                const source = cut.get(r.sourceKey);
                if (!source || r.sourceKey === PDF_SOURCE) continue;
                const chunk = source.chunks[r.chunkIndex];
                if (!chunk) throw new Error(`rag-eval labels: ${r.sourceKey} has no chunk ${r.chunkIndex}, which record ${recordId} retrieved`);
                const key = `${c.caseId}\u0000${r.sourceKey}\u0000${r.chunkIndex}`;
                const prior = pairs.get(key);
                pairs.set(key, {
                    caseId: c.caseId,
                    query: asked.question,
                    sourceKey: r.sourceKey,
                    chunkIndex: r.chunkIndex,
                    text: chunk.text,
                    title: source.title,
                    holdsGroundTruth: refs.get(c.caseId)!.some((g) => g.sourceKey === r.sourceKey && chunk.text.includes(g.passage)),
                    statements: prior ? [...prior.statements, ...statements.filter((s) => !prior.statements.some((q) => q.recordId === s.recordId && q.text === s.text))] : statements,
                });
            }
        }
    }

    // Round robin over the cases, each giving its ground-truth passages first,
    // until the set is full; no passage and no statement twice for one question.
    const perCase = new Map<string, Pair[]>();
    for (const p of pairs.values()) perCase.set(p.caseId, [...(perCase.get(p.caseId) ?? []), p]);
    for (const list of perCase.values()) {
        list.sort(byKey('passage', (p) => `${p.caseId}:${p.sourceKey}:${p.chunkIndex}`));
        list.sort((a, b) => Number(b.holdsGroundTruth) - Number(a.holdsGroundTruth));
    }
    const order = [...perCase.keys()].sort(byKey('case', (c) => c));
    const used = new Set<string>();
    const picked: Omit<SeedTriple, 'overlap'>[] = [];
    for (let turn = 0; picked.length < TRIPLES; turn++) {
        if (order.every((c) => perCase.get(c)!.length <= turn)) throw new Error(`rag-eval labels: the records hold only ${picked.length} distinct triples, not ${TRIPLES}`);
        for (const [n, caseId] of order.entries()) {
            const p = perCase.get(caseId)![turn];
            if (!p || picked.length === TRIPLES) continue;
            const free = p.statements.filter((s) => !used.has(`${caseId}\u0000${s.text}`)).sort(byKey(`statement:${p.sourceKey}:${p.chunkIndex}`, (s) => `${s.recordId}:${s.text}`));
            if (free.length === 0) continue;
            const pairing = (turn + n) % 2 === 0 ? 'closest' : 'drawn';
            const s = pairing === 'drawn' ? free[0] : free.reduce((best, x) => (sharedWords(x.text, p.text) > sharedWords(best.text, p.text) ? x : best));
            used.add(`${caseId}\u0000${s.text}`);
            picked.push({
                id: `t-${sha([p.query, p.text, s.text].join('\u0000')).slice(0, 12)}`,
                caseId,
                recordId: s.recordId,
                query: p.query,
                passage: { sourceKey: p.sourceKey, title: p.title, chunkIndex: p.chunkIndex, text: p.text, contentHash: sha(p.text) },
                answer: s.text,
                pairing,
                holdsGroundTruth: p.holdsGroundTruth,
            });
        }
    }
    const twice = new Set((['closest', 'drawn'] as const).flatMap((w) => picked.filter((t) => t.pairing === w).sort(byKey('overlap', (t) => t.id)).slice(0, OVERLAP_TRIPLES / 2).map((t) => t.id)));
    // Read question by question, so a labeller keeps one question in mind at a time.
    picked.sort((a, b) => order.indexOf(a.caseId) - order.indexOf(b.caseId));
    return SeedTriplesSchema.parse({
        version: 1,
        corpus: 'seed',
        setHash: set.hash,
        corpusHash,
        chunkerRevision: PARAGRAPH_CHUNKER_REVISION,
        rubric: RUBRIC,
        triples: picked.map((t) => ({ ...t, overlap: twice.has(t.id) })),
    });
}

/**
 * Cohen's kappa of two readings of the same items: agreement beyond what the
 * two sets of answers would give by chance. `null` when it does not exist:
 * no items, or both readings give every item the same one answer, where
 * agreement by chance is already total.
 */
export function cohensKappa(pairs: ReadonlyArray<readonly [boolean, boolean]>): number | null {
    const n = pairs.length;
    if (n === 0) return null;
    const observed = pairs.filter(([a, b]) => a === b).length / n;
    const yes1 = pairs.filter(([a]) => a).length / n;
    const yes2 = pairs.filter(([, b]) => b).length / n;
    const chance = yes1 * yes2 + (1 - yes1) * (1 - yes2);
    return chance === 1 ? null : (observed - chance) / (1 - chance);
}

export interface QuestionFigures {
    readonly yes: number;
    readonly no: number;
    readonly unsure: number;
    /** Triples both rounds answered Yes or No. */
    readonly comparedTwice: number;
    readonly agreed: number;
    readonly kappa: number | null;
}

export type SeedLabelProblem =
    | 'UNREADABLE'
    | 'OTHER_TRIPLES'
    | 'UNKNOWN_TRIPLE'
    | 'LABELLED_TWICE_IN_A_ROUND'
    | 'SECOND_ROUND_OUTSIDE_OVERLAP'
    | 'SECOND_ROUND_TOO_SOON'
    | 'TOO_FEW_LABELS'
    | 'ONE_SIDED'
    | 'OVERLAP_INCOMPLETE'
    | 'NO_KAPPA';

export interface SeedLabelReport {
    readonly ok: boolean;
    readonly problems: ReadonlyArray<{ readonly problem: SeedLabelProblem; readonly detail: string }>;
    readonly figures: Readonly<Record<LabelQuestion, QuestionFigures>> | null;
    /** Two people read the overlap, or one read it twice: the second is the weaker claim, and the note says which. */
    readonly agreementBasis: 'two-labellers' | 'one-labeller-twice' | null;
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Every figure of a labels file, recomputed, and every reason it is not yet a set a judge may be trained on. */
export function checkSeedLabels(triples: SeedTriples, raw: unknown): SeedLabelReport {
    const problems: Array<{ problem: SeedLabelProblem; detail: string }> = [];
    const parsed = SeedLabelsSchema.safeParse(raw);
    if (!parsed.success) {
        return { ok: false, problems: [{ problem: 'UNREADABLE', detail: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }], figures: null, agreementBasis: null };
    }
    const { labels, triplesHash: about } = parsed.data;
    if (about !== triplesHash(triples)) problems.push({ problem: 'OTHER_TRIPLES', detail: 'the labels are about another version of seed-triples.json' });

    const known = new Map(triples.triples.map((t) => [t.id, t]));
    const rounds = { 1: new Map<string, SeedLabel>(), 2: new Map<string, SeedLabel>() };
    for (const l of labels) {
        if (!known.has(l.tripleId)) problems.push({ problem: 'UNKNOWN_TRIPLE', detail: l.tripleId });
        else if (rounds[l.round].has(l.tripleId)) problems.push({ problem: 'LABELLED_TWICE_IN_A_ROUND', detail: `${l.tripleId}, round ${l.round}` });
        else if (l.round === 2 && !known.get(l.tripleId)!.overlap) problems.push({ problem: 'SECOND_ROUND_OUTSIDE_OVERLAP', detail: l.tripleId });
        else rounds[l.round].set(l.tripleId, l);
    }

    const both = [...rounds[2].values()].flatMap((second) => {
        const first = rounds[1].get(second.tripleId);
        return first ? [{ first, second }] : [];
    });
    const alone = both.filter(({ first, second }) => first.labellerId === second.labellerId);
    for (const { first, second } of alone) {
        if (daysBetween(first.labelledOn, second.labelledOn) < SECOND_ROUND_DAYS) {
            problems.push({ problem: 'SECOND_ROUND_TOO_SOON', detail: `${second.tripleId}: the same labeller read it again within ${SECOND_ROUND_DAYS} days` });
        }
    }
    const overlap = triples.triples.filter((t) => t.overlap).length;
    if (both.length < overlap) problems.push({ problem: 'OVERLAP_INCOMPLETE', detail: `${both.length} of ${overlap} overlap triples have two readings` });

    const figures = Object.fromEntries(
        LABEL_QUESTIONS.map((q): [LabelQuestion, QuestionFigures] => {
            const count = (a: string) => [...rounds[1].values()].filter((l) => l[q] === a).length;
            const twice = both.filter(({ first, second }) => first[q] !== 'unsure' && second[q] !== 'unsure').map(({ first, second }) => [first[q] === 'yes', second[q] === 'yes'] as const);
            const f = { yes: count('yes'), no: count('no'), unsure: count('unsure'), comparedTwice: twice.length, agreed: twice.filter(([a, b]) => a === b).length, kappa: cohensKappa(twice) };
            if (f.yes + f.no < MIN_LABELS_PER_JUDGE) problems.push({ problem: 'TOO_FEW_LABELS', detail: `${q}: ${f.yes + f.no} Yes or No, ${MIN_LABELS_PER_JUDGE} needed` });
            if (Math.min(f.yes, f.no) < MIN_MINORITY_LABELS) problems.push({ problem: 'ONE_SIDED', detail: `${q}: ${f.yes} Yes and ${f.no} No, at least ${MIN_MINORITY_LABELS} of each needed` });
            if (f.kappa === null) problems.push({ problem: 'NO_KAPPA', detail: `${q}: the two readings allow no kappa` });
            return [q, f];
        }),
    ) as Record<LabelQuestion, QuestionFigures>;
    const agreementBasis = both.length === 0 ? null : alone.length === 0 ? 'two-labellers' : 'one-labeller-twice';
    return { ok: problems.length === 0, problems, figures, agreementBasis };
}
