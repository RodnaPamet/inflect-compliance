/**
 * The distractor documents (Ragas roadmap Phase 3, `docs/ai-architecture/ragas.md`).
 *
 * A distractor is a document that sounds like the answer to one of the
 * evaluation set's task questions and is about something else: the visitor
 * Wi-Fi's voucher lock beside a question about brute-force logins. The set's
 * own corpus holds only the seed policies, so it cannot say whether an answer
 * is drawn towards a passage that merely looks right. These documents are
 * indexed in a tenant of their own, beside the same seed policies, and only the
 * task cases they are near misses for are asked there again.
 *
 * They are NOT part of the evaluation set: the set's hash, every record over
 * it and every floor are about a corpus without them. A record names these
 * documents by their own hash (`distractorPass.distractorsHash`).
 *
 * The same rule as a set holds: seed and fixture text only, because every
 * answer and passage goes to the judge's vendor.
 *
 * Pure: no filesystem, no network.
 */
import { createHash } from 'crypto';
import { z } from 'zod';

import { canonicalJson } from '@/lib/canonical-json';

import { DISTRACTOR_KEY_PREFIX, type RagEvaluationSet } from './rag-record';

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const DistractorDocument = z
    .object({
        /** Starts `distractor-`, so a retrieved passage can be recognised as one. */
        sourceKey: z.string().regex(ID).startsWith(DISTRACTOR_KEY_PREFIX),
        title: z.string().min(1).max(128),
        text: z.string().min(100).max(8_192),
        /** The task cases whose question this document sounds like an answer to. */
        nearMissFor: z.array(z.string().regex(ID)).min(1).max(10),
    })
    .strict();

export const RagDistractorsSchema = z
    .object({
        distractors: z.string().regex(ID),
        version: z.string().min(1).max(32),
        /** The evaluation set whose cases the documents name. */
        set: z.string().regex(ID),
        corpus: z.literal('seed'),
        documents: z.array(DistractorDocument).min(1).max(50),
    })
    .strict()
    .superRefine((d, ctx) => {
        const seen = new Set<string>();
        d.documents.forEach((doc, i) => {
            if (seen.has(doc.sourceKey)) ctx.addIssue({ code: 'custom', message: 'source keys are unique', path: ['documents', i, 'sourceKey'] });
            seen.add(doc.sourceKey);
        });
    });
export type RagDistractors = z.infer<typeof RagDistractorsSchema>;

/** `sha256:` over the canonical JSON of the parsed documents: formatting does not move it, content does. */
export function ragDistractorsHash(distractors: RagDistractors): string {
    return `sha256:${createHash('sha256').update(canonicalJson(distractors), 'utf8').digest('hex')}`;
}

/**
 * The parsed documents, their hash, and the cases to ask: the task cases they
 * name, each once, in the set's own order. A name that is not a task case of
 * the set is refused rather than skipped: a skipped one would shrink the pass
 * without saying so.
 */
export function parseRagDistractors(raw: unknown, set: RagEvaluationSet): { distractors: RagDistractors; hash: string; caseIds: string[] } {
    const parsed = RagDistractorsSchema.safeParse(raw);
    if (!parsed.success) {
        throw new Error(`rag-eval distractors: malformed: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    const distractors = parsed.data;
    if (distractors.set !== set.set) throw new Error(`rag-eval distractors: written for the set "${distractors.set}", not "${set.set}"`);
    const named = new Set(distractors.documents.flatMap((d) => d.nearMissFor));
    const tasks = set.cases.filter((c) => c.kind === 'task').map((c) => c.id);
    const unknown = [...named].filter((id) => !tasks.includes(id));
    if (unknown.length > 0) throw new Error(`rag-eval distractors: not a task case of the set: ${unknown.join(', ')}`);
    return { distractors, hash: ragDistractorsHash(distractors), caseIds: tasks.filter((id) => named.has(id)) };
}
