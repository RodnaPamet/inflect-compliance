/**
 * The text-search configuration the PM module's full-text search uses, and
 * what it must stem to (Islestone module A11a; Islestone's
 * `src/lib/search/configuration.ts`, sub-phase 2.7f, same licensor; owner
 * decision 841).
 *
 * `pm.pm_bg_en` is created by migration
 * `20270116100000_pm_search_configuration`: Latin words through PostgreSQL's
 * `english_stem`, other-letter words (Cyrillic, accented Latin) through the
 * bgOffice Bulgarian Hunspell dictionary the repository's Postgres image
 * carries (`deploy/postgres/Dockerfile`), then `simple`. No code names another
 * configuration and nothing falls back to `simple` or `english`: without the
 * dictionary the migration refuses, and while a workspace holds the module the
 * startup check and `/api/readyz` do too
 * (`src/lib/security/startup-pm-search-check.ts`).
 *
 * Part of the module's CONTRACT, because those two are Platform's and may not
 * read the module's internals: pure data, no database access.
 */

/** The one configuration. A different value is a revision and a rebuild, never a fallback. */
export const SEARCH_CONFIGURATION = 'pm.pm_bg_en' as const;

/**
 * Words and the lexeme each must stem to. The migration asserts the same list
 * (`tests/unit/pm/search-configuration.test.ts` holds the two equal). A
 * Bulgarian inflection that stems to its lemma proves the pinned dictionary is
 * loaded; an English word proves `english_stem`; an unknown Cyrillic word
 * proves the `simple` fallthrough of the mapping.
 */
export const SEARCH_CONFIGURATION_FIXTURES: ReadonlyArray<readonly [input: string, lexeme: string]> = [
    ['книгите', 'книга'],
    ['задачата', 'задача'],
    ['задачи', 'задача'],
    ['проектите', 'проект'],
    ['коментарите', 'коментар'],
    ['потребителите', 'потребител'],
    ['сроковете', 'срок'],
    ['срокът', 'срок'],
    ['въпросите', 'въпрос'],
    ['отговорът', 'отговор'],
    ['работихме', 'работя'],
    ['държавата', 'държава'],
    ['Задачата', 'задача'],
    ['running', 'run'],
    ['tests', 'test'],
    ['fixing', 'fix'],
    ['щъркелоподобни', 'щъркелоподобни'],
];

/** One fixture as the database answered it. */
export interface FixtureReading {
    input: string;
    /** The lexemes, space-joined, or `null` when the database gave none. */
    got: string | null;
}

export type SearchConfigurationResult =
    | { ok: true }
    | { ok: false; reason: 'missing' | 'fixture_mismatch'; detail: string };

/**
 * Judge the database's answers against the fixtures: every fixture must be
 * read back, and each must stem to its lexeme.
 */
export function judgeFixtureReadings(readings: readonly FixtureReading[]): SearchConfigurationResult {
    const byInput = new Map(readings.map((r) => [r.input, r.got]));
    for (const [input, lexeme] of SEARCH_CONFIGURATION_FIXTURES) {
        const got = byInput.get(input);
        if (got !== lexeme) {
            return {
                ok: false,
                reason: 'fixture_mismatch',
                detail: `"${input}" stems to ${got === undefined || got === null ? 'nothing' : `"${got}"`}, expected "${lexeme}"`,
            };
        }
    }
    return { ok: true };
}
