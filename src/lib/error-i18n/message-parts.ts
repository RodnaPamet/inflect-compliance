/**
 * Which part of an error message is a sentence to translate (#5996).
 *
 * Shared by the runtime translator and the extractor that builds the error
 * dictionary's population (`scripts/error-i18n/sources.ts`), so the two cannot
 * disagree about what a source is.
 *
 * A message written `CODE: sentence` carries a code that a screen, a test or
 * an integration may read, so only the sentence is translated and the code is
 * kept. A message that is only a code (`INVALID_SARIF`) is compared against as
 * it is, and is never translated.
 */
const CODE = '(?:[A-Z][A-Z0-9_]{2,}|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)';

/**
 * The leading codes of a message, `CODE: ` or `snake_case_code: ` repeated
 * (`harness_report_refused: REPLAY: scan 7 is already ingested`).
 */
export const CODE_PREFIX = new RegExp(`^(?:${CODE}: )+`);
const BARE_CODE = new RegExp(`^${CODE}$`);

/** The leading codes of `message`, as written, or the empty string. */
export function codePrefixOf(message: string): string {
    return CODE_PREFIX.exec(message)?.[0] ?? '';
}

/**
 * The part of a message the dictionary translates; null when there is none:
 * a message that is only a code, or one with no words outside its values
 * (`{0}: {1}`).
 */
export function translatablePart(message: string | null): string | null {
    if (message === null) return null;
    const sentence = message.slice(codePrefixOf(message).length);
    if (BARE_CODE.test(sentence)) return null;
    if (!/\p{L}/u.test(sentence.replace(/\{\d+\}/g, ''))) return null;
    return sentence;
}

/** The placeholders a source or a translation carries, as a sorted list. */
export function placeholdersOf(text: string): string[] {
    return [...text.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort();
}
