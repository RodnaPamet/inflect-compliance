/**
 * What the PM module's search by meaning is built from (Islestone module
 * 6.5b1): the text of each source, as the Platform's chunker cuts it, and the
 * numbers that decide when a source is indexed.
 *
 * Every text first passes `searchableText`, as it does for full text: no
 * mention token (a person's id is nobody's meaning) and at most
 * `MAX_VECTORISED_LENGTH` characters. The chunker cuts at blank lines and packs
 * neighbouring paragraphs together, so a title stands as the first paragraph
 * and travels with the text under it.
 *
 * Pure: no database access here.
 */
import { PARAGRAPH_CHUNKER_REVISION } from '@/lib/knowledge/paragraph-chunker';

import { searchableText } from './configuration';
import { searchWords } from './words';

/**
 * A comment of fewer words than this has no passage: "Done, thanks" is close in
 * meaning to every other short comment and to no question. Full text still
 * finds it by its words.
 */
export const MIN_COMMENT_WORDS = 4;

/** How long after a change a source is due, so a page being typed is not indexed at every save. */
export const KNOWLEDGE_DUE_AFTER_MS = 2 * 60_000;

/** The first wait after a source could not be indexed; each further failure doubles it, up to {@link KNOWLEDGE_RETRY_MAX_MS}. */
export const KNOWLEDGE_RETRY_AFTER_MS = 15 * 60_000;
export const KNOWLEDGE_RETRY_MAX_MS = 24 * 60 * 60_000;

/** When a source is tried again after one more failure; `failures`: how many there were in a row before it. */
export function nextIndexTry(failures: number, now: Date): Date {
    return new Date(now.getTime() + Math.min(KNOWLEDGE_RETRY_AFTER_MS * 2 ** failures, KNOWLEDGE_RETRY_MAX_MS));
}

/**
 * Whether the index may run on without a pause: from 22:00 to 06:00 on the
 * deployment's clock (`NOTIFICATIONS_TZ`). By day one budget a quarter of an
 * hour, since a person's search waits behind the same embedding service.
 */
export function isIndexingNight(at: Date, timeZone: string): boolean {
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: '2-digit' }).format(at));
    return hour >= 22 || hour < 6;
}

/** Bump it when a function of this file builds another text from the same record. */
const KNOWLEDGE_TEXT_REVISION = 1;

/**
 * How a stored passage was built and cut (`KnowledgeSource.revision`): the
 * chunker's revision and this file's. A source stored under another one is
 * indexed again; the passages that come out the same are not embedded again.
 */
export const KNOWLEDGE_REVISION = `${PARAGRAPH_CHUNKER_REVISION}+${KNOWLEDGE_TEXT_REVISION}`;

const paragraphs = (...parts: readonly string[]) => parts.filter((p) => p !== '').join('\n\n');

/** A work item: its title, then its description, whose blocks blank lines already separate. */
export function workItemKnowledgeText(item: { readonly title: string; readonly description: string | null }): string {
    return paragraphs(searchableText(item.title), searchableText(item.description));
}

/**
 * A page: its title, then its body. The stored projection puts every block on a
 * line of its own, with no blank line between them, and the chunker would read
 * the whole body as one paragraph; so a line is a paragraph here.
 */
export function pageKnowledgeText(page: { readonly title: string; readonly plainText: string | null }): string {
    return paragraphs(searchableText(page.title), searchableText(page.plainText).replace(/\s*\n\s*/g, '\n\n'));
}

/** A comment, or `''` for one too short to have a meaning of its own ({@link MIN_COMMENT_WORDS}). */
export function commentKnowledgeText(body: string): string {
    const text = searchableText(body);
    return searchWords(text).length < MIN_COMMENT_WORDS ? '' : text;
}
