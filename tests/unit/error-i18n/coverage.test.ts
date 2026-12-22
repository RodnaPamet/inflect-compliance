/**
 * The error dictionary covers the error sentences a person can be shown
 * (#5996, owner decisions 2026-11-29).
 *
 * The population is `collectErrorSources()`: the first argument of every
 * error factory and error class call outside the machine-only paths, the
 * second of a helper that names the field (`invalid`) or the reason first,
 * every sentence of a table looked up by its code, plus the messages
 * the error envelope writes itself. A message held in a variable is not in it,
 * and the runtime returns such a message as it is.
 *
 * Three rules:
 *   - every translation's source is still raised somewhere (no stale entries);
 *   - a translation carries exactly the placeholders its source does;
 *   - every sentence has a translation. The count of untranslated sentences
 *     is pinned at 0, so a new error sentence arrives with its Bulgarian.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { collectErrorSources } from '../../../scripts/error-i18n/sources';
import { placeholdersOf } from '@/lib/error-i18n/message-parts';

const DICTIONARY_FILE = path.join(__dirname, '../../../src/data/error-i18n/bg.json');

/** Sources with no Bulgarian translation. Every sentence is translated; keep it at 0. */
const UNTRANSLATED_BASELINE = 0;

const dictionary = JSON.parse(fs.readFileSync(DICTIONARY_FILE, 'utf8')) as Record<string, string>;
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

    it('is kept in sorted order, so two changes to it do not collide', () => {
        const keys = Object.keys(dictionary);
        expect(keys).toEqual([...keys].sort());
    });

    it('leaves exactly the pinned number of sentences untranslated', () => {
        const untranslated = sources.filter((s) => !(s.source in dictionary)).map((s) => s.source);
        if (untranslated.length > UNTRANSLATED_BASELINE) {
            throw new Error(
                `${untranslated.length - UNTRANSLATED_BASELINE} new error sentence(s) have no Bulgarian translation. ` +
                    'Add them to src/data/error-i18n/bg.json (`npx tsx scripts/error-i18n/sources.ts` lists them):\n' +
                    untranslated.slice(0, 20).join('\n'),
            );
        }
        expect(untranslated.length).toBe(UNTRANSLATED_BASELINE);
    });
});
