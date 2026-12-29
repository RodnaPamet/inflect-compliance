/**
 * The sentences the assistant's server composes itself, as codes (Islestone
 * module 6.4a).
 *
 * The model writes its answer in the person's language. The outcome of a
 * proposal and a refusal are composed in code instead, so that they are true,
 * and code has no language to compose them in. An event therefore carries both:
 * the English text, which is the record (sealed, logged, sent back as history),
 * and the code with its values, which the sheet words from its own catalogue.
 * A code the sheet does not know, from a newer server, leaves the text.
 *
 * Imports nothing: read by the server and by the browser.
 */
export const ASSISTANT_SENTENCE_CODES = [
    // The outcome of what a turn proposed.
    'PROPOSAL_QUEUED', // kind, module and action of a module's, title
    'PROPOSAL_WITHHELD', // the same
    'PROPOSALS_QUEUED', // count
    'PROPOSALS_WITHHELD', // count
    'PROPOSALS_MIXED', // queued, withheld
    'PROPOSAL_UNREADABLE',
    // An answer replaced because it named a screen nobody can vouch for.
    'SCREEN_NOT_VERIFIED',
    // The answer of a workspace with no model: what the compliance records count to (6.4d).
    'COUNT_HIGH_RISKS', // high, total
    'COUNT_RISKS', // high, total
    'COUNT_FINDINGS', // count
    'COUNT_TASKS', // count
    'COUNT_EVIDENCE', // total, pending, overdue
    'COUNT_ALL', // controls, risks, high, findings, tasks, evidence
    'COUNTS_ON_OFFER',
    // The same for a person whose assistant is about a module alone, and a model that said nothing.
    'NO_MODEL', // pages: how many follow as links
    'NOTHING_SAID', // the same
    // Refusals.
    'GUARD',
    'HISTORY',
    'INSTRUCTIONS',
    'MEMORY',
    'EXTERNAL_TRANSFER', // connections
    'NOT_COMPLETED',
    'DAILY_LIMIT', // limit, minutes
    'MINUTE_LIMIT',
    'ACCESS_CHANGED',
    'ACCESS_UNCONFIRMED',
    'SHUTDOWN',
    // No stream to have (429): the names `stream-capacity.ts` gives the two.
    'TENANT_AT_CAPACITY',
    'PROCESS_AT_CAPACITY',
] as const;

export type AssistantSentenceCode = (typeof ASSISTANT_SENTENCE_CODES)[number];

export interface AssistantSentence {
    readonly code: AssistantSentenceCode;
    /** Data alone: a proposed item's `title` is its own words, and empty when it has none. */
    readonly values?: Readonly<Record<string, string | number>>;
}

/** A sentence as it leaves the server: the words of record, and what the sheet words from. */
export interface SaidSentence {
    readonly text: string;
    readonly sentence: AssistantSentence;
}

/**
 * A sentence as it reaches the browser, or `null` for one this build cannot
 * word: what stands beside it as text is shown then.
 */
export function knownSentence(raw: unknown): AssistantSentence | null {
    const code = (raw as { code?: unknown } | null | undefined)?.code;
    return (ASSISTANT_SENTENCE_CODES as readonly unknown[]).includes(code) ? (raw as AssistantSentence) : null;
}
