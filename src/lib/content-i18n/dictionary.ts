/**
 * Catalogue content in the reader's language (#5996, owner decisions
 * 2026-11-27).
 *
 * Framework requirements, control templates, their tasks and steps, risk
 * templates and the rows a workspace installed from them are stored in
 * English. They are shown in the VIEWER's language by looking the stored text
 * up in a dictionary keyed by the exact English source text. A text a person
 * edited no longer equals a catalogue string, finds nothing, and is shown as
 * written. So there is no schema change, no backfill, and no way for a
 * translation to overwrite somebody's edit.
 *
 * Server-only: the dictionaries are large. The client asks through
 * `POST /api/t/:slug/content-translations`.
 */
import { bgDictionaries } from '@/data/content-i18n/bg';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale-constants';
import { CONTENT_TRANSLATION_MAX_CHARS, contentKey } from './limits';

let bgIndex: Map<string, string> | null = null;

function bulgarian(): Map<string, string> {
    if (bgIndex) return bgIndex;
    const index = new Map<string, string>();
    for (const dictionary of Object.values(bgDictionaries())) {
        for (const [source, target] of Object.entries(dictionary)) {
            const key = contentKey(source);
            // An empty target is "not translated yet", never a translation.
            if (key && target.trim() && !index.has(key)) index.set(key, target);
        }
    }
    bgIndex = index;
    return index;
}

/** The text in `locale`, or `null` when the catalogue holds no translation of it. */
export function translateContentText(locale: Locale, text: string): string | null {
    if (locale === DEFAULT_LOCALE) return null;
    if (text.length > CONTENT_TRANSLATION_MAX_CHARS) return null;
    return bulgarian().get(contentKey(text)) ?? null;
}

/** `text` in `locale` where the catalogue translates it, otherwise `text` as stored. */
export function localizeContentText(locale: Locale, text: string): string;
export function localizeContentText(locale: Locale, text: string | null | undefined): string | null | undefined;
export function localizeContentText(locale: Locale, text: string | null | undefined): string | null | undefined {
    if (text === null || text === undefined) return text;
    return translateContentText(locale, text) ?? text;
}

/** The translations of `texts` that exist, keyed by the text as it was asked. */
export function translateContentTexts(locale: Locale, texts: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {};
    for (const text of texts) {
        const translated = translateContentText(locale, text);
        if (translated !== null) out[text] = translated;
    }
    return out;
}

/**
 * At most this many English sources go into one search's `IN` list. The
 * shortest translations come first, so a cut keeps names and titles over
 * long descriptions.
 */
export const CATALOGUE_SEARCH_MAX_SOURCES = 200;

/** Shorter than this, a query would match most of the catalogue. */
export const CATALOGUE_SEARCH_MIN_CHARS = 2;

/**
 * Only translations up to this long are searched: names, titles, categories,
 * objectives and steps, about nine in ten entries and 57% of the text. The
 * long guidance texts would double the index's memory in every process for
 * matches nobody scans a result list for, and each would go into the `IN`
 * list whole.
 */
export const CATALOGUE_SEARCH_MAX_TRANSLATION_CHARS = 500;

let searchIndex: Array<readonly [translationLower: string, source: string]> | null = null;

function translatedSearchIndex(): ReadonlyArray<readonly [string, string]> {
    if (searchIndex) return searchIndex;
    searchIndex = [...bulgarian().entries()]
        .filter(([, target]) => target.length <= CATALOGUE_SEARCH_MAX_TRANSLATION_CHARS)
        .map(([source, target]) => [target.toLocaleLowerCase('bg'), source] as const)
        .sort((a, b) => a[0].length - b[0].length);
    return searchIndex;
}

/**
 * The English catalogue texts whose translation contains `query`, ignoring
 * case: what a search must also match, because the rows hold the English a
 * workspace installed while the reader saw and typed the translation.
 *
 * Asked only for a query with a non-ASCII character. Every translation is in
 * a non-Latin script today, and an ASCII query is already matched against the
 * stored English; scanning the dictionary for it would only add sources that
 * contain the same word. A row a person edited no longer equals its source,
 * so it is found by what it says, as before.
 *
 * Keyed by English source; the value is its translation, for ranking a hit
 * against the text the reader actually matched.
 */
export function catalogueTranslationsMatching(query: string): Map<string, string> {
    const needle = query.trim().toLocaleLowerCase('bg');
    const out = new Map<string, string>();
    if (needle.length < CATALOGUE_SEARCH_MIN_CHARS || !/[^\x00-\x7F]/.test(needle)) return out;
    for (const [translation, source] of translatedSearchIndex()) {
        if (!translation.includes(needle)) continue;
        out.set(source, bulgarian().get(source) ?? translation);
        if (out.size === CATALOGUE_SEARCH_MAX_SOURCES) break;
    }
    return out;
}

/** The English sources of `catalogueTranslationsMatching`. */
export function catalogueSourcesMatching(query: string): string[] {
    return [...catalogueTranslationsMatching(query).keys()];
}

/**
 * Prisma conditions that match `fields` against the English sources of a
 * translated query, for a search's `OR`. Empty when nothing matches, so a
 * caller can always spread it.
 */
export function translatedSearchConditions<F extends string>(
    query: string | readonly string[],
    fields: readonly F[],
): Array<Record<F, { in: string[] }>> {
    const sources = typeof query === 'string' ? catalogueSourcesMatching(query) : [...query];
    if (sources.length === 0) return [];
    return fields.map((field) => ({ [field]: { in: sources } }) as Record<F, { in: string[] }>);
}
