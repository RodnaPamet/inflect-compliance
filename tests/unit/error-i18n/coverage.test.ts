/**
 * The error dictionary covers the error sentences a person can be shown
 * (#5996, owner decisions 2026-11-29).
 *
 * The population is `collectErrorSources()`: the message argument of every
 * error factory and error class call outside the machine-only paths, plus the
 * messages the error envelope writes itself. A message held in a variable is
 * not in it, and the runtime returns such a message as it is.
 *
 * The dictionary is one file per area of the product, so that two pull requests
 * of two areas do not write in the same file (#6712).
 *
 * The rules:
 *   - every translation's source is still raised somewhere (no stale entries);
 *   - a translation carries exactly the placeholders its source does;
 *   - every sentence has a translation. The count of untranslated sentences
 *     is pinned at 0, so a new error sentence arrives with its Bulgarian;
 *   - every translation stands once, in a file of an area that raises it.
 */
import { allSentences, areaFile, areasOf, ERROR_AREAS, readAreas } from '../../../scripts/error-i18n/areas';
import { collectErrorSources } from '../../../scripts/error-i18n/sources';
import { BG_ERROR_SENTENCES } from '@/data/error-i18n/bg';
import { placeholdersOf } from '@/lib/error-i18n/message-parts';

/** Sources with no Bulgarian translation. Every sentence is translated; keep it at 0. */
const UNTRANSLATED_BASELINE = 0;

const areas = readAreas();
const dictionary = Object.fromEntries(allSentences(areas));
const sources = collectErrorSources();
const sourceSet = new Set(sources.map((s) => s.source));

describe('the error dictionary', () => {
    it('collects a real population', () => {
        // A walk that found nothing would pass every rule below.
        expect(sources.length).toBeGreaterThan(500);
        expect(sourceSet.has('Control not found')).toBe(true);
        // Raised through a local helper that takes the field first.
        expect(sourceSet.has('That is not a valid IBAN.')).toBe(true);
        // Raised through a file's own factory that takes the reason first.
        expect(sourceSet.has('Only an approved batch is released.')).toBe(true);
        // Looked up by its code in a table of the same file.
        expect(sourceSet.has('Name each kind of note and coin once.')).toBe(true);
    });

    it('holds no translation whose sentence is no longer raised', () => {
        const stale = Object.keys(dictionary).filter((source) => !sourceSet.has(source));
        expect(stale).toEqual([]);
    });

    it('keeps every placeholder of its source, and no other', () => {
        const mismatched = Object.entries(dictionary)
            .filter(([source, translation]) => placeholdersOf(source).join() !== placeholdersOf(translation).join())
            .map(([source]) => source);
        expect(mismatched).toEqual([]);
    });

    it('has no empty translation', () => {
        expect(Object.entries(dictionary).filter(([, t]) => t.trim() === '').map(([s]) => s)).toEqual([]);
    });

    it.each(ERROR_AREAS)('keeps %s.json in sorted order, so two changes to it seldom collide', (area) => {
        const keys = Object.keys(areas[area]);
        expect(keys.length).toBeGreaterThan(100);
        expect(keys).toEqual([...keys].sort());
    });

    it('holds each translation once, in a file of an area that raises it', () => {
        const homes = new Map(sources.map((s) => [s.source, areasOf(s)]));
        const misplaced = ERROR_AREAS.flatMap((area) =>
            Object.keys(areas[area])
                .filter((source) => homes.has(source) && !homes.get(source)?.includes(area))
                .map((source) => `${areaFile(area)}: ${source}`),
        );
        const twice = Object.keys(dictionary).filter((source) => ERROR_AREAS.filter((area) => source in areas[area]).length > 1);
        // `npx tsx scripts/error-i18n/sources.ts --place` puts each into its file.
        expect({ misplaced, twice }).toEqual({ misplaced: [], twice: [] });
    });

    it('reaches the server with every area in it', () => {
        expect(BG_ERROR_SENTENCES).toEqual(dictionary);
    });

    it('leaves exactly the pinned number of sentences untranslated', () => {
        const untranslated = sources.filter((s) => !(s.source in dictionary)).map((s) => `${areaFile(areasOf(s)[0])}: ${s.source}`);
        if (untranslated.length > UNTRANSLATED_BASELINE) {
            throw new Error(
                `${untranslated.length - UNTRANSLATED_BASELINE} new error sentence(s) have no Bulgarian translation. ` +
                    'Add each to the file named beside it (`npx tsx scripts/error-i18n/sources.ts` lists them all):\n' +
                    untranslated.slice(0, 20).join('\n'),
            );
        }
        expect(untranslated.length).toBe(UNTRANSLATED_BASELINE);
    });
});
