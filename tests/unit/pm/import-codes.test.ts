/**
 * Every code an import answers with has a sentence in both languages
 * (Islestone modules A39b, A39d and A40a): the ones the sources' readers, their
 * plans and their runs write, read from their own sources, and no sentence for a code nobody writes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { IMPORT_CODES, isImportCode } from '@/lib/pm/import/codes';

import bg from '../../../messages/bg.json';
import en from '../../../messages/en.json';

const PM = 'src/app-layer/usecases/pm';
const SOURCES = [
    'src/lib/pm/import/csv-file.ts',
    'src/lib/pm/import/csv-mapping.ts',
    ...['import-csv-source', 'import-csv-plan', 'import-chain', 'import-run', 'work-import', 'import-issue-plan', 'import-issue-run', 'import-jira-plan', 'import-jira-run', 'import-linear-plan', 'import-linear-run', 'import-source'].map((f) => `${PM}/${f}.ts`),
    // The writers an import calls, whose refusals its own check may not foresee.
    ...['file-upload', 'cycle', 'work-item-relations', 'project-access'].map((f) => `${PM}/${f}.ts`),
];
const source = SOURCES.map((f) => readFileSync(join(__dirname, '../../..', f), 'utf8')).join('\n');

describe("an import's codes", () => {
    it.each([
        ['English', en],
        ['Bulgarian', bg],
    ])('are each worded in %s', (_language, catalogue) => {
        const worded: Record<string, string> = catalogue.modules.pm.import.code;
        expect(Object.keys(worded).sort()).toEqual([...IMPORT_CODES].sort());
        expect(Object.values(worded).every((s) => s.trim().length > 0)).toBe(true);
    });

    it('are each written by the import', () => {
        expect(IMPORT_CODES.filter((code) => !source.includes(`'${code}'`))).toEqual([]);
    });

    it('are told from a code the page has no sentence for', () => {
        expect(isImportCode('TITLE_MISSING')).toBe(true);
        expect(isImportCode('SOMETHING_NEW')).toBe(false);
    });
});
