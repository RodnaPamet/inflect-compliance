/**
 * What the evaluated workspace holds beside the seed policies, read from the
 * set's corpus file (`scripts/rag-eval/workspace-sources.ts`, Ragas 0.5): a set
 * that asks about a control or a saved answer is never measured over a corpus
 * that lacks it, and a set over policies alone needs no file.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { checkRagEvaluationSet, type RagEvaluationSet } from '@/lib/ai/evals/rag-record';
import { passagesBySourceKey } from '../../scripts/rag-eval/corpus';
import { groundTruthModelOf } from '../../scripts/rag-eval/probe';
import { controlKey, groundTruthKeys, namesWorkspaceSources, parseWorkspaceSources, WORKSPACE_SOURCES_DIR, workspaceSourcesFor } from '../../scripts/rag-eval/workspace-sources';

const ROOT = path.resolve(__dirname, '../..');
const json = (rel: string): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

function loadSet(rel: string): RagEvaluationSet {
    const c = checkRagEvaluationSet(json(rel));
    if (!c.ok) throw new Error(`${c.reason}: ${c.detail}`);
    return c.set;
}

const SET = loadSet('evals/rag/sets/seed-corpus.json');
const POLICIES_ONLY = loadSet('evals/rag/sets/seed-policies.json');
interface CorpusFile { about: string; set: string; controls: string[]; savedAnswers: Array<{ key: string; question: string; answer: string }> }
const FILE = json(`${WORKSPACE_SOURCES_DIR}/seed-corpus.json`) as CorpusFile;

describe('the workspace sources a set is measured over', () => {
    it('are read from the file named for the set', () => {
        expect(namesWorkspaceSources(SET)).toBe(true);
        expect(workspaceSourcesFor(SET, ROOT)).toEqual({ controls: FILE.controls, savedAnswers: FILE.savedAnswers });
    });

    it('are none for a set over policies alone, whose corpus file is not even looked for', () => {
        expect(namesWorkspaceSources(POLICIES_ONLY)).toBe(false);
        expect(workspaceSourcesFor(POLICIES_ONLY, path.join(os.tmpdir(), 'no-such-tree'))).toBeNull();
    });

    it('are required of a set that asks about one', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-corpus-'));
        try {
            expect(() => workspaceSourcesFor(SET, root)).toThrow(/ENOENT/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    const askedControl = groundTruthKeys(SET, 'Control')[0];
    const askedAnswer = groundTruthKeys(SET, 'QuestionnaireAnswerLibrary')[0];
    const [first] = FILE.savedAnswers;
    it.each<[string, unknown, RegExp]>([
        ['written for another set', { ...FILE, set: 'another' }, /written for the set "another"/],
        ['without a control the set asks about', { ...FILE, controls: FILE.controls.filter((c) => controlKey(c) !== askedControl) }, new RegExp(`Control ${askedControl}`)],
        ['without a saved answer the set asks about', { ...FILE, savedAnswers: FILE.savedAnswers.filter((a) => a.key !== askedAnswer) }, new RegExp(`QuestionnaireAnswerLibrary ${askedAnswer}`)],
        ['listing a control twice', { ...FILE, controls: [...FILE.controls, FILE.controls[0]] }, /control codes are unique/],
        ['using a saved answer key twice', { ...FILE, savedAnswers: [...FILE.savedAnswers, { ...first, question: 'Another question?' }] }, /saved answer keys are unique/],
        ['saving two answers to one question, of which the index keeps the newest', { ...FILE, savedAnswers: [...FILE.savedAnswers, { ...first, key: 'another-key' }] }, /saved questions are unique/],
        ['with a member the schema does not know', { ...FILE, policies: [] }, /malformed/],
    ])('refuses a file %s', (_what, raw, message) => {
        expect(() => parseWorkspaceSources(raw, SET)).toThrow(message);
    });
});

describe('what each stage calls a source', () => {
    it('a passage is looked for only in the kind of source the set names for it', () => {
        const policies = new Set(passagesBySourceKey(SET).keys());
        const controls = new Set(passagesBySourceKey(SET, 'Control').keys());
        expect([...controls].sort()).toEqual(groundTruthKeys(SET, 'Control'));
        expect([...controls].filter((k) => policies.has(k))).toEqual([]);
        // The policies-only set is unchanged: the same passages of the same policies.
        expect(passagesBySourceKey(POLICIES_ONLY)).toEqual(passagesBySourceKey(SET));
    });

    it('a retrieved chunk is labelled as the set labels it, in the probe and in the judge’s record alike', () => {
        const labels = Object.fromEntries(['PolicyVersion', 'FileRecord', 'Control', 'QuestionnaireAnswerLibrary'].map((m) => [m, groundTruthModelOf(m)]));
        expect(labels).toEqual({
            PolicyVersion: 'Policy',
            FileRecord: 'Policy',
            Control: 'Control',
            QuestionnaireAnswerLibrary: 'QuestionnaireAnswerLibrary',
        });
    });
});
