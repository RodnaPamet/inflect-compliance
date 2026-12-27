/**
 * The lines an answer quotes from its sources (Islestone module 7.8a). Pure.
 *
 * An agent copies a line out of a passage it was given. The text it stands in is
 * the record's own, so the two may differ in how a line is broken and in what
 * the queue's sanitiser takes out of the copy, and in nothing else: what a
 * source is quoted as saying, it says.
 */
import type { AnswerSource } from '@/lib/pm/answer/types';
import { searchableText } from '@/lib/pm/search/configuration';
import { sanitizePlainText } from '@/lib/security/sanitize';

/** A text on one line. Composed, because an agent writes "й" as one letter where a file from a Mac holds two. */
const oneLine = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();

/**
 * A quoted line as it is stored and compared. A person called in it is taken out,
 * as they are of the text it is compared with (`sourceTexts`): a reading tool gives
 * an agent their token, which is an id and nobody's word.
 */
export const quotedLine = (line: string): string => oneLine(sanitizePlainText(searchableText(line)));

/** Whether `text`, a record's text as it is now, says `line` (from {@link quotedLine}). */
export function saysLine(text: string, line: string): boolean {
    // Sanitising a long page is dear, and only a text with markup in it needs it.
    return oneLine(text).includes(line) || oneLine(sanitizePlainText(text)).includes(line);
}

/** A source by its kind and id. */
export const sourceKey = (s: Pick<AnswerSource, 'sourceModel' | 'sourceId'>): string => `${s.sourceModel}:${s.sourceId}`;

/** Each line of a record once, in the order sent. Two lines of one record are two sources. */
export function distinctSources(sources: readonly AnswerSource[]): AnswerSource[] {
    return [...new Map(sources.map((s) => [`${sourceKey(s)}:${s.line}`, s])).values()];
}
