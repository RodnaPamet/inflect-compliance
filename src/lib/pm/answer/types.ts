/**
 * An answer an agent drafts to a question, with what it rests on (Islestone
 * module 7.8a): its limits, the form an agent sends, the one that is stored, and
 * the one a reader is shown.
 *
 * A source is stored as the record's id and the one line quoted from it. Its key
 * and title are not: they are read again for whoever looks, so nobody learns
 * from an answer what they could not open themselves, and a record renamed since
 * goes by its present name.
 *
 * Client-safe: the review draws the shown form.
 */
import { z } from 'zod';

/** THE OWNER'S QUESTION "how many sources may one answer have?" (phase 7), here and nowhere else: as many as a person opens before they approve. */
export const ANSWER_LIMITS = {
    sources: 8,
    /** The answer itself: a proposed comment's length. */
    text: 10_000,
    /** What is quoted from one source: a line, never the page. */
    line: 300,
} as const;

/** What a source may be: the kinds of text `pm_find_related` answers from, by the names it gives them. */
export const ANSWER_SOURCE_MODELS = ['WorkItem', 'WorkItemComment', 'Page', 'PageComment'] as const;
export type AnswerSourceModel = (typeof ANSWER_SOURCE_MODELS)[number];

const id = z.string().min(1).max(64);
const sourceModel = z.enum(ANSWER_SOURCE_MODELS);

/** Far above the limits, which are checked with an answer's other faults and named together, so an agent corrects them in one go. */
const LOOSE = { sources: 100, text: 50_000 };

export const AnswerRequest = z
    .object({
        workItem: id,
        answer: z.string().max(LOOSE.text),
        sources: z.array(z.object({ sourceModel, sourceId: id, line: z.string().max(LOOSE.text) }).strict()).max(LOOSE.sources),
    })
    .strict();
export type AnswerRequestItem = z.infer<typeof AnswerRequest>;

const question = z.object({ id, key: z.string().min(1).max(64), title: z.string().min(1).max(500) }).strict();
/** The agent's text. Not `answer`: the content guard reads a payload's names too, and to it `"answer": "None…"` steers a model. */
const draft = z.string().min(1).max(ANSWER_LIMITS.text);
const line = z.string().min(1).max(ANSWER_LIMITS.line);

const storedSource = z.object({ sourceModel, sourceId: id, line }).strict();
export type AnswerSource = z.infer<typeof storedSource>;

export const AnswerStored = z
    .object({ workItem: question, draft, sources: z.array(storedSource).min(1).max(ANSWER_LIMITS.sources) })
    .strict();
export type AnswerProposal = z.infer<typeof AnswerStored>;

/** The record a source is in, or for a comment is on, as one reader may open it now. */
const record = z.object({ type: z.enum(['WorkItem', 'Page']), id, key: z.string().nullable(), title: z.string() }).strict();
export type AnswerRecord = z.infer<typeof record>;

/** How the question stands for the reader. UNSEEN: deleted, or not theirs to see. */
export const QUESTION_STANDINGS = ['OPEN', 'CLOSED', 'ANSWERED', 'UNSEEN'] as const;

/** One proposed answer as one reader is shown it. */
export const AnswerShown = z
    .object({
        workItem: question,
        draft,
        /** The keys, dates and figures of the draft that stand in no text the reader can open, as it writes them. */
        nowhere: z.array(z.string()),
        question: z.enum(QUESTION_STANDINGS),
        sources: z.array(
            z
                .object({
                    /** Null for one the reader cannot see, or that is gone: nothing of it is sent. */
                    seen: z.object({ record, comment: z.boolean(), line }).strict().nullable(),
                    /** Whether it still says its line; where one does not, the answer can no longer be approved. */
                    stands: z.boolean(),
                })
                .strict(),
        ),
    })
    .strict();
export type AnswerShownTo = z.infer<typeof AnswerShown>;

/** What a posted comment that began as such a draft says of itself, for one reader. */
export interface DraftedAnswer {
    /** The agent that drafted it; null for the assistant, and for an agent since removed. */
    readonly agent: string | null;
    /** What it rests on, each record once, as far as the reader may see it. */
    readonly records: readonly AnswerRecord[];
    /** The records they cannot see, or that are gone: how many, and nothing else. */
    readonly unseen: number;
}
