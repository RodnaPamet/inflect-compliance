/**
 * The ARES labelled set's files (`labels.ts` says what they are and why).
 *
 *   npx tsx scripts/rag-eval/label-set.ts --write
 *       build seed-triples.json and its hash. Refused once labels exist: the
 *       words somebody labelled are never moved under them.
 *   npx tsx scripts/rag-eval/label-set.ts --page <dir>
 *       the page the operator labels on, and the triples and rubric it reads
 *   npx tsx scripts/rag-eval/label-set.ts --import <answers.json>
 *       the page's saved answers, checked, as seed-labels.json. Nothing is written
 *       while the set is not complete.
 *   npx tsx scripts/rag-eval/label-set.ts --check
 *       the committed files against each other: every count and Cohen's kappa,
 *       recomputed. Exits 1 while the set is not one a judge may be trained on.
 *
 * Reads and writes files only: no database, no network, no model.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { checkRagEvaluationSet } from '@/lib/ai/evals/rag-record';

import { buildSeedTriples, checkSeedLabels, LABEL_QUESTIONS, LABEL_SOURCE_RECORDS, SECOND_ROUND_DAYS, SeedLabelsSchema, SeedTriplesSchema, triplesHash, type SeedLabelReport, type SeedTriples } from './labels';
import { seedCorpusHash } from './rerun';

const ROOT = path.resolve(__dirname, '../..');
const DIR = 'evals/rag/labels';
export const TRIPLES_FILE = `${DIR}/seed-triples.json`;
export const LABELS_FILE = `${DIR}/seed-labels.json`;
const SET_FILE = 'evals/rag/sets/seed-policies.json';
const TEMPLATES_FILE = 'prisma/fixtures/policy-templates-imported.json';
const PAGE_FILE = 'scripts/rag-eval/label-page/index.html';

const read = (root: string, rel: string) => readFileSync(path.join(root, rel), 'utf-8');
const readJson = (root: string, rel: string): unknown => JSON.parse(read(root, rel));
const pretty = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** The triples this tree's files give. */
export function triplesOfTree(root = ROOT): SeedTriples {
    return buildSeedTriples({
        set: readJson(root, SET_FILE),
        templates: readJson(root, TEMPLATES_FILE),
        records: Object.fromEntries(LABEL_SOURCE_RECORDS.map((id) => [id, readJson(root, `evals/rag/records/${id}.json`)])),
    });
}

/** The committed triples, held to the hash beside them. */
export function committedTriples(root = ROOT): SeedTriples {
    const triples = SeedTriplesSchema.parse(readJson(root, TRIPLES_FILE));
    const stated = read(root, `${TRIPLES_FILE}.sha256`).trim();
    if (stated !== triplesHash(triples)) throw new Error(`rag-eval labels: ${TRIPLES_FILE} does not hash to the ${stated} beside it`);
    return triples;
}

/**
 * Whether the committed triples are what this tree's files give. An evaluation
 * set that has grown since, or a seed policy reworded, does not make them wrong
 * (they carry the words they are about), only no longer rebuildable from the
 * tree: SET_MOVED, CORPUS_MOVED.
 */
export function rebuildState(root = ROOT): 'SAME' | 'SET_MOVED' | 'CORPUS_MOVED' | 'DIFFERS' {
    const committed = committedTriples(root);
    const set = checkRagEvaluationSet(readJson(root, SET_FILE));
    if (!set.ok || set.hash !== committed.setHash) return 'SET_MOVED';
    if (seedCorpusHash(readJson(root, TEMPLATES_FILE), set.set) !== committed.corpusHash) return 'CORPUS_MOVED';
    return triplesHash(triplesOfTree(root)) === triplesHash(committed) ? 'SAME' : 'DIFFERS';
}

/** What the labelling page reads. It is not told how a triple was drawn, or whether the set names its passage as the answer. */
export function pageData(triples: SeedTriples) {
    return {
        triplesHash: triplesHash(triples),
        secondRoundDays: SECOND_ROUND_DAYS,
        rubric: triples.rubric,
        triples: triples.triples.map(({ id, query, passage, answer, overlap }) => ({ id, query, title: passage.title, passage: passage.text, answer, overlap })),
    };
}

export function describeReport(r: SeedLabelReport): string {
    const lines = LABEL_QUESTIONS.flatMap((q) => {
        const f = r.figures?.[q];
        return f ? [`${q}: ${f.yes} yes, ${f.no} no, ${f.unsure} can't tell; read twice ${f.comparedTwice}, agreed ${f.agreed}, kappa ${f.kappa === null ? 'none' : f.kappa.toFixed(3)}`] : [];
    });
    return [...lines, `agreement: ${r.agreementBasis ?? 'none yet'}`, ...r.problems.map((p) => `${p.problem} ${p.detail}`), r.ok ? 'COMPLETE' : 'NOT COMPLETE'].join('\n');
}

export function main(argv: readonly string[], root = ROOT): number {
    const [mode, file] = argv;
    const out = (s: string) => process.stdout.write(`${s}\n`);
    if (mode === '--write') {
        if (existsSync(path.join(root, LABELS_FILE))) throw new Error(`rag-eval labels: ${LABELS_FILE} exists; its triples are not rebuilt under it`);
        const triples = triplesOfTree(root);
        writeFileSync(path.join(root, TRIPLES_FILE), pretty(triples));
        writeFileSync(path.join(root, `${TRIPLES_FILE}.sha256`), `${triplesHash(triples)}\n`);
        out(`${triples.triples.length} triples, ${triplesHash(triples)}`);
        return 0;
    }
    const triples = committedTriples(root);
    if (mode === '--page' && file) {
        writeFileSync(path.join(file, 'index.html'), read(root, PAGE_FILE));
        writeFileSync(path.join(file, 'triples.json'), JSON.stringify(pageData(triples)));
        out(`index.html and triples.json (${triples.triples.length} triples) in ${file}`);
        return 0;
    }
    if (mode === '--import' && file) {
        const labels = SeedLabelsSchema.parse(JSON.parse(readFileSync(file, 'utf-8')));
        const report = checkSeedLabels(triples, labels);
        out(describeReport(report));
        if (!report.ok) return 1;
        writeFileSync(path.join(root, LABELS_FILE), pretty(labels));
        return 0;
    }
    if (mode !== '--check') throw new Error('say --write, --page <dir>, --import <answers.json> or --check');
    out(`${triples.triples.length} triples, ${triplesHash(triples)}`);
    if (!existsSync(path.join(root, LABELS_FILE))) {
        out('no labels yet');
        return 1;
    }
    const report = checkSeedLabels(triples, readJson(root, LABELS_FILE));
    out(describeReport(report));
    return report.ok ? 0 : 1;
}

if (require.main === module) {
    try {
        process.exit(main(process.argv.slice(2)));
    } catch (err) {
        console.error('[rag-eval labels] FAILED', err instanceof Error ? err.message : err);
        process.exit(1);
    }
}
