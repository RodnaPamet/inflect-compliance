/**
 * What the evaluated workspace holds BESIDE the seed policies (Ragas roadmap
 * 0.5, `docs/ai-architecture/ragas.md`): the seed controls the corpus stage
 * installs, and the saved questionnaire answers it writes, for a set that asks
 * about them.
 *
 * They are named in one reviewed file per set, `evals/rag/corpus/<set>.json`,
 * because the set names only what it asks ABOUT, and a corpus of nothing but
 * the asked-for texts would make finding the right one no test at all. A
 * control is named by its code, and its text is the seed fixture's; a saved
 * answer carries its own text, which is fictional and written for this.
 *
 * A set that rests on policies alone needs no such file: `null`, and its corpus
 * is built exactly as before. A set that names a control or a saved answer and
 * has no file, or names one the file does not list, is refused.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import type { RagEvaluationSet, RagGroundTruthModel } from '@/lib/ai/evals/rag-record';

export const WORKSPACE_SOURCES_DIR = 'evals/rag/corpus';

const KEY = /^[a-z0-9][a-z0-9-]{0,127}$/;

const WorkspaceSourcesSchema = z
    .object({
        about: z.string().min(1),
        set: z.string().min(1).max(64),
        /** Codes of seed control templates (`prisma/fixtures/internal-controls.json`). */
        controls: z.array(z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,63}$/)).min(1).max(100),
        savedAnswers: z
            .array(z.object({ key: z.string().regex(KEY), question: z.string().min(1).max(2_000), answer: z.string().min(1).max(8_000) }).strict())
            .min(1)
            .max(100),
    })
    .strict()
    .superRefine((w, ctx) => {
        const once = (values: readonly string[], what: string, at: string) => {
            if (new Set(values).size !== values.length) ctx.addIssue({ code: 'custom', message: `${what} are unique`, path: [at] });
        };
        once(w.controls, 'control codes', 'controls');
        once(w.savedAnswers.map((a) => a.key), 'saved answer keys', 'savedAnswers');
        // The index keeps only the newest answer to a question, so a second one would replace the first.
        once(w.savedAnswers.map((a) => a.question), 'saved questions', 'savedAnswers');
    });

export type WorkspaceSources = Pick<z.infer<typeof WorkspaceSourcesSchema>, 'controls' | 'savedAnswers'>;

/** The key a set names a control by: its code in lower case. */
export const controlKey = (code: string): string => code.toLowerCase();

/** The source keys of one kind the set's ground truth names. */
export function groundTruthKeys(set: RagEvaluationSet, model: RagGroundTruthModel): string[] {
    return [...new Set(set.cases.flatMap((c) => c.groundTruth.refs.filter((r) => r.sourceModel === model).map((r) => r.sourceKey)))].sort();
}

/** Does the set's ground truth rest on anything but policies? */
export function namesWorkspaceSources(set: RagEvaluationSet): boolean {
    return set.cases.some((c) => c.groundTruth.refs.some((r) => r.sourceModel !== 'Policy'));
}

export function parseWorkspaceSources(raw: unknown, set: RagEvaluationSet): WorkspaceSources {
    const parsed = WorkspaceSourcesSchema.safeParse(raw);
    if (!parsed.success) {
        throw new Error(`rag-eval corpus file: malformed: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    const w = parsed.data;
    if (w.set !== set.set) throw new Error(`rag-eval corpus file: written for the set "${w.set}", not "${set.set}"`);
    const held = {
        Control: new Set(w.controls.map(controlKey)),
        QuestionnaireAnswerLibrary: new Set(w.savedAnswers.map((a) => a.key)),
    };
    for (const model of ['Control', 'QuestionnaireAnswerLibrary'] as const) {
        const missing = groundTruthKeys(set, model).filter((k) => !held[model].has(k));
        if (missing.length > 0) throw new Error(`rag-eval corpus file: the set asks about ${model} ${missing.join(', ')}, which it does not list`);
    }
    return { controls: w.controls, savedAnswers: w.savedAnswers };
}

/** The set's corpus file, or `null` for a set that rests on policies alone. */
export function workspaceSourcesFor(set: RagEvaluationSet, root: string): WorkspaceSources | null {
    if (!namesWorkspaceSources(set)) return null;
    return parseWorkspaceSources(JSON.parse(readFileSync(path.join(root, WORKSPACE_SOURCES_DIR, `${set.set}.json`), 'utf-8')), set);
}
