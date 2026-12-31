/**
 * Error messages in the reader's language (#5996, owner decisions 2026-11-29).
 *
 * The server raises errors with English sentences, at about two thousand
 * places. Rather than change each one, the error dictionary
 * (`src/data/error-i18n/<locale>/`) maps every sentence to its
 * translation, and `withApiErrorHandling` translates the message as it builds
 * the response, by the reader's language cookie. A caller with no cookie (an
 * API-key integration, an agent, a job) gets English, as before: what a
 * machine parses does not move.
 *
 * A sentence with values is a pattern: `Control {0} not found` matches any
 * message of that shape and the values are put back into the translation by
 * number. A message the dictionary does not know is returned as it is.
 *
 * Server-only by use, though it imports nothing server-only.
 */
import { BG_ERROR_SENTENCES } from '@/data/error-i18n/bg';
import type { Locale } from '@/lib/locale-constants';

import { codePrefixOf, translatablePart } from './message-parts';

type Dictionary = Readonly<Record<string, string>>;

/** One dictionary per language that is not English; `null` where no translation is needed. */
const DICTIONARIES: Record<Locale, Dictionary | null> = {
    en: null,
    bg: BG_ERROR_SENTENCES,
};

interface Pattern {
    readonly match: RegExp;
    /** The placeholder number each captured value fills, in the order they appear in the source. */
    readonly order: readonly number[];
    readonly translation: string;
    /** The source's fixed text, longest first, so a specific pattern wins over a general one. */
    readonly fixedLength: number;
}

interface Compiled {
    readonly exact: ReadonlyMap<string, string>;
    readonly patterns: readonly Pattern[];
}

const compiled = new Map<Locale, Compiled>();

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compile(dictionary: Dictionary): Compiled {
    const exact = new Map<string, string>();
    const patterns: Pattern[] = [];
    // In the order of the alphabet, whichever area's file holds a sentence: of two patterns that are equally
    // specific, the first is the one that answers.
    const sentences = Object.entries(dictionary).sort(([a], [b]) => (a < b ? -1 : 1));
    for (const [source, translation] of sentences) {
        if (!/\{\d+\}/.test(source)) {
            exact.set(source, translation);
            continue;
        }
        const parts = source.split(/\{(\d+)\}/);
        // split with a capture group: text, index, text, index, …, text
        let pattern = '^';
        const order: number[] = [];
        parts.forEach((part, i) => {
            if (i % 2 === 0) pattern += escape(part);
            else {
                order.push(Number(part));
                pattern += '([\\s\\S]+?)';
            }
        });
        pattern += '$';
        patterns.push({
            match: new RegExp(pattern),
            order,
            translation,
            fixedLength: parts.filter((_, i) => i % 2 === 0).join('').length,
        });
    }
    patterns.sort((a, b) => b.fixedLength - a.fixedLength);
    return { exact, patterns };
}

function compiledFor(locale: Locale): Compiled | null {
    const dictionary = DICTIONARIES[locale];
    if (!dictionary) return null;
    let entry = compiled.get(locale);
    if (!entry) {
        entry = compile(dictionary);
        compiled.set(locale, entry);
    }
    return entry;
}

function translateSentence(dictionary: Compiled, sentence: string): string {
    const exact = dictionary.exact.get(sentence);
    if (exact !== undefined) return exact;
    for (const pattern of dictionary.patterns) {
        const found = pattern.match.exec(sentence);
        if (!found) continue;
        const values = new Map<number, string>();
        pattern.order.forEach((index, i) => values.set(index, found[i + 1]));
        return pattern.translation.replace(/\{(\d+)\}/g, (whole, n: string) => values.get(Number(n)) ?? whole);
    }
    return sentence;
}

/** `message` in `locale`; unchanged in English, or when the dictionary does not know it. */
export function translateErrorMessage(locale: Locale, message: string): string {
    const dictionary = compiledFor(locale);
    if (!dictionary || translatablePart(message) === null) return message;
    const code = codePrefixOf(message);
    return code + translateSentence(dictionary, message.slice(code.length));
}
