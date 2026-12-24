/**
 * Find and replace across an audit's request titles and descriptions
 * (Infleqt Audit 4Up; owner decisions 164-167). Pure and client-safe: the
 * server decides what each request becomes with these functions, and the
 * preview shows exactly what they produce.
 *
 * The text found is plain text, never a pattern (decision 165): every
 * character means itself. Case is ignored unless `matchCase` is set.
 */
import { EVIDENCE_REQUEST_TEXT_MAX, EVIDENCE_REQUEST_TITLE_MAX } from './rules';

/** The fields a find and replace may change. */
export const REPLACE_FIELDS = ['title', 'description'] as const;
export type ReplaceField = (typeof REPLACE_FIELDS)[number];

/** The longest text a person may find, and replace it with. */
export const FIND_MAX_LENGTH = 200;
export const REPLACEMENT_MAX_LENGTH = 500;

/** The longest a request's title and description may become: the request's own limits. */
const TITLE_MAX_LENGTH = EVIDENCE_REQUEST_TITLE_MAX;
const DESCRIPTION_MAX_LENGTH = EVIDENCE_REQUEST_TEXT_MAX;

/** At most this many requests are changed in one act (as copying forward). */
export const REPLACE_APPLY_MAX = 500;

export interface ReplaceOptions {
    find: string;
    replacement: string;
    matchCase: boolean;
}

function escapeForPattern(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function patternOf(find: string, matchCase: boolean): RegExp {
    return new RegExp(escapeForPattern(find), matchCase ? 'gu' : 'giu');
}

/** How many times `find` occurs in `text`, never overlapping. Empty text or an empty find: none. */
export function countMatches(text: string | null | undefined, find: string, matchCase: boolean): number {
    if (!text || !find) return 0;
    return text.match(patternOf(find, matchCase))?.length ?? 0;
}

/**
 * `text` with every occurrence of `find` replaced by `replacement`, taken
 * literally: a `$` in the replacement is a dollar sign, not a reference.
 */
export function replaceAllMatches(text: string, options: ReplaceOptions): string {
    if (!options.find) return text;
    return text.replace(patternOf(options.find, options.matchCase), () => options.replacement);
}

/** Why a request that matched is left as it is. */
export type ReplaceSkipReason =
    /** The edit rule refuses it: not one of the caller's requests. */
    | 'NOT_A_REQUESTER'
    /** The edit rule refuses it: submitted, accepted or cancelled. */
    | 'WRONG_STATUS'
    /** Changed since the preview (or by somebody else at the same moment). */
    | 'CHANGED'
    /** The text no longer occurs in it. */
    | 'NO_MATCH'
    /** The title would be empty. */
    | 'TITLE_EMPTY'
    /** The title would be longer than a title may be. */
    | 'TITLE_TOO_LONG'
    /** The description would be longer than a description may be. */
    | 'DESCRIPTION_TOO_LONG';

export interface ReplacePlan {
    titleMatches: number;
    descriptionMatches: number;
    /** The title afterwards, when it changes. */
    titleAfter: string | null;
    /** The description afterwards, when it changes. */
    descriptionAfter: string | null;
    /** Why the result cannot be saved; null when it can. */
    refusal: Extract<ReplaceSkipReason, 'NO_MATCH' | 'TITLE_EMPTY' | 'TITLE_TOO_LONG' | 'DESCRIPTION_TOO_LONG'> | null;
}

/**
 * What a find and replace makes of one request, in the fields chosen. The
 * results are judged as a save would store them (`asSaved`, the save's own
 * cleaning): a title must stay and fit, a description must fit. A field the
 * replacement leaves reading exactly as it did has no match, so tidying the
 * spelling of a word counts only the requests it was misspelt in.
 */
export function planReplace(
    request: { title: string; description: string | null },
    options: ReplaceOptions,
    fields: readonly ReplaceField[],
    asSaved: (text: string) => string = (text) => text.trim(),
): ReplacePlan {
    const plan = (field: ReplaceField, text: string | null): { matches: number; after: string | null } => {
        const matches = fields.includes(field) ? countMatches(text, options.find, options.matchCase) : 0;
        if (matches === 0 || text === null) return { matches: 0, after: null };
        const after = asSaved(replaceAllMatches(text, options));
        return after === text ? { matches: 0, after: null } : { matches, after };
    };
    const title = plan('title', request.title);
    const description = plan('description', request.description);
    let refusal: ReplacePlan['refusal'] = null;
    if (title.matches + description.matches === 0) refusal = 'NO_MATCH';
    else if (title.after !== null && title.after.length === 0) refusal = 'TITLE_EMPTY';
    else if (title.after !== null && title.after.length > TITLE_MAX_LENGTH) refusal = 'TITLE_TOO_LONG';
    else if (description.after !== null && description.after.length > DESCRIPTION_MAX_LENGTH) refusal = 'DESCRIPTION_TOO_LONG';
    return {
        titleMatches: title.matches,
        descriptionMatches: description.matches,
        titleAfter: title.after,
        descriptionAfter: description.after,
        refusal,
    };
}

/** How much of the description around its first match a preview shows, each side. */
export const EXCERPT_CONTEXT = 60;

/**
 * The part of `text` around the first occurrence of `find`, before and after
 * the replacement, with an ellipsis where it was cut, so a long description
 * previews in a line or two. Null when `find` does not occur.
 */
export function excerptOfReplace(text: string, options: ReplaceOptions): { before: string; after: string } | null {
    if (!options.find) return null;
    const match = patternOf(options.find, options.matchCase).exec(text);
    if (!match) return null;
    const start = Math.max(0, match.index - EXCERPT_CONTEXT);
    const end = Math.min(text.length, match.index + match[0].length + EXCERPT_CONTEXT);
    const lead = start > 0 ? '…' : '';
    const tail = end < text.length ? '…' : '';
    const slice = text.slice(start, end);
    return { before: `${lead}${slice}${tail}`, after: `${lead}${replaceAllMatches(slice, options)}${tail}` };
}
