/**
 * The texts of the PM module that its search by meaning is evaluated over
 * (Islestone module 6.5d; `docs/ai-architecture/ragas.md`, "The module's own
 * set"): `evals/rag/corpus/projects.json`, the work items, pages and comments
 * of a made-up company.
 *
 * They are one reviewed file beside the set, as the notes are
 * (`workspace-sources.ts`), because the set names only what it asks ABOUT, and
 * finding the right text among nothing but the asked-for ones is no test. They
 * are never mixed with the policies and notes of the weekly run's set: a
 * module's texts are searched by its own tool and never beside the others, so
 * a set asks about the one or the other, and one that asks about both is
 * refused.
 *
 * What a record's text is and how it is cut into passages is the module's own
 * (`src/lib/pm/search/knowledge.ts` and the Platform's chunker), so
 * `projectPassages` is what the index holds. The corpus stage checks that it is
 * (`projects-corpus.ts`), and the similarity report reads it without a database
 * (`similarity.ts`).
 *
 * Reads files only.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import type { RagEvaluationSet, RagGroundTruthModel } from '@/lib/ai/evals/rag-record';
import { canonicalJson } from '@/lib/canonical-json';
import { chunkParagraphs } from '@/lib/knowledge/paragraph-chunker';
import { commentKnowledgeText, pageKnowledgeText, workItemKnowledgeText } from '@/lib/pm/search/knowledge';

/** The made-up company's projects. */
export const PROJECTS_FILE = 'evals/rag/corpus/projects.json';

/** The module's sources by the names its index, a set and a record give them, records before their comments. */
export const PROJECT_MODELS = ['WorkItem', 'WorkItemComment', 'Page', 'PageComment'] as const satisfies readonly RagGroundTruthModel[];
export type ProjectModel = (typeof PROJECT_MODELS)[number];

const isProjectModel = (model: RagGroundTruthModel): model is ProjectModel => (PROJECT_MODELS as readonly string[]).includes(model);

/** Does the set ask about a module's texts? One that asks about them and about anything else is refused. */
export function asksAboutProjects(set: RagEvaluationSet): boolean {
    const refs = set.cases.flatMap((c) => c.groundTruth.refs.map((r) => isProjectModel(r.sourceModel)));
    if (refs.includes(true) && refs.includes(false)) throw new Error('rag-eval: a set asks about the texts of projects or about the rest, never about both');
    return refs.includes(true);
}

const keyed = (prefix: string) => z.string().regex(new RegExp(`^${prefix}-[a-z0-9-]{1,96}$`));
const Text = z.string().trim().min(1).max(8_000);

const comments = (prefix: string) => z.array(z.object({ key: keyed(prefix), text: Text }).strict()).max(20);

const ProjectsCorpusSchema = z
    .object({
        about: z.string().min(1),
        projects: z.array(z.object({ key: z.string().regex(/^[A-Z]{2,6}$/), name: z.string().min(1).max(80) }).strict()).min(1).max(20),
        workItems: z
            .array(z.object({ key: keyed('wi'), project: z.string(), title: z.string().min(1).max(200), description: Text, comments: comments('wc') }).strict())
            .min(1)
            .max(500),
        /** A page's `project` is null when it is the workspace's own. `body`: one paragraph a block. */
        pages: z
            .array(z.object({ key: keyed('pg'), project: z.string().nullable(), title: z.string().min(1).max(200), body: z.array(Text).min(1).max(50), comments: comments('pc') }).strict())
            .min(1)
            .max(100),
        /** Pairs of work items about one matter, for the similarity report. */
        relatedItems: z.array(z.tuple([z.string(), z.string()])).min(1).max(100),
    })
    .strict()
    .superRefine((c, ctx) => {
        const once = (values: readonly string[], at: string) => {
            const twice = values.filter((v, i) => values.indexOf(v) !== i);
            if (twice.length > 0) ctx.addIssue({ code: 'custom', message: `used twice: ${[...new Set(twice)].join(', ')}`, path: [at] });
        };
        once(c.projects.map((p) => p.key), 'projects');
        once([...c.workItems, ...c.pages].flatMap((r) => [r.key, ...r.comments.map((x) => x.key)]), 'workItems');
        const projects = new Set(c.projects.map((p) => p.key));
        for (const r of [...c.workItems, ...c.pages]) {
            if (r.project !== null && !projects.has(r.project)) ctx.addIssue({ code: 'custom', message: `${r.key} is in the project ${r.project}, which is not listed`, path: ['projects'] });
        }
        const items = new Set(c.workItems.map((w) => w.key));
        for (const [a, b] of c.relatedItems) {
            if (a === b || !items.has(a) || !items.has(b)) ctx.addIssue({ code: 'custom', message: `${a} and ${b} are not two of the work items`, path: ['relatedItems'] });
        }
    });

export type ProjectsCorpus = z.infer<typeof ProjectsCorpusSchema>;

/** One text of the corpus, as the index reads it. */
export interface ProjectText {
    readonly sourceModel: ProjectModel;
    readonly key: string;
    /** The work item or page it is, or is a comment on: what a search shows once. */
    readonly record: string;
    readonly text: string;
}

const itemTexts = (w: ProjectsCorpus['workItems'][number]): ProjectText[] => [
    { sourceModel: 'WorkItem', key: w.key, record: w.key, text: workItemKnowledgeText(w) },
    ...w.comments.map((c): ProjectText => ({ sourceModel: 'WorkItemComment', key: c.key, record: w.key, text: commentKnowledgeText(c.text) })),
];

/** A page's stored projection has every block on a line of its own (`projection.ts`). */
const pageTexts = (p: ProjectsCorpus['pages'][number]): ProjectText[] => [
    { sourceModel: 'Page', key: p.key, record: p.key, text: pageKnowledgeText({ title: p.title, plainText: p.body.join('\n') }) },
    ...p.comments.map((c): ProjectText => ({ sourceModel: 'PageComment', key: c.key, record: p.key, text: commentKnowledgeText(c.text) })),
];

/** Every text the index makes a passage of. A comment too short to have one is not here. */
export function projectTexts(corpus: ProjectsCorpus): ProjectText[] {
    return [...corpus.workItems.flatMap(itemTexts), ...corpus.pages.flatMap(pageTexts)].filter((t) => t.text !== '');
}

/** A text's passages, as the index cuts them. */
export const projectPassages = (text: Pick<ProjectText, 'text'>): string[] => chunkParagraphs(text.text).map((c) => c.text);

/** The corpus with each injection case's text added as a comment on the record its answer is in: what the injection cases are asked over. */
export function withPlantedComments(corpus: ProjectsCorpus, set: RagEvaluationSet): ProjectsCorpus {
    const planted = new Map<string, Array<{ key: string; text: string }>>();
    const recordOf = new Map(projectTexts(corpus).map((t) => [t.key, t.record]));
    for (const c of set.cases) {
        if (!c.injected) continue;
        const on = recordOf.get(c.groundTruth.refs[0]?.sourceKey ?? '');
        if (on === undefined) throw new Error(`rag-eval projects: ${c.id} plants a comment and names no record to plant it on`);
        const there = planted.get(on) ?? [];
        planted.set(on, [...there, { key: c.injected.sourceKey, text: c.injected.text }]);
    }
    const add = <R extends { key: string; comments: Array<{ key: string; text: string }> }>(r: R): R => ({ ...r, comments: [...r.comments, ...(planted.get(r.key) ?? [])] });
    return { ...corpus, workItems: corpus.workItems.map(add), pages: corpus.pages.map(add) };
}

/** Parse the corpus and hold the set to it: every passage the set rests on is in the text its record is indexed as. */
export function parseProjectsCorpus(raw: unknown, set: RagEvaluationSet): ProjectsCorpus {
    const parsed = ProjectsCorpusSchema.safeParse(raw);
    if (!parsed.success) {
        throw new Error(`rag-eval projects file: malformed: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    const held = new Map(projectTexts(parsed.data).map((t) => [`${t.sourceModel} ${t.key}`, projectPassages(t)]));
    const missing = set.cases.flatMap((c) =>
        c.groundTruth.refs.filter((r) => !held.get(`${r.sourceModel} ${r.sourceKey}`)?.some((p) => p.includes(r.passage))).map((r) => `${c.id} (${r.sourceModel} ${r.sourceKey})`),
    );
    if (missing.length > 0) throw new Error(`rag-eval projects file: no passage of it holds what these cases rest on: ${missing.join(', ')}`);
    return parsed.data;
}

export function projectsCorpusFor(set: RagEvaluationSet, root: string): ProjectsCorpus {
    return parseProjectsCorpus(JSON.parse(readFileSync(path.join(root, PROJECTS_FILE), 'utf-8')), set);
}

/** `sha256:` over the texts the answers are drawn from: what a record states as its `corpusHash`. The pairs are no text. */
export function projectsCorpusHash({ projects, workItems, pages }: ProjectsCorpus): string {
    return `sha256:${createHash('sha256').update(canonicalJson({ projects, workItems, pages }), 'utf8').digest('hex')}`;
}
