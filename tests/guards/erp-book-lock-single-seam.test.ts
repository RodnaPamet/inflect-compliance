/**
 * The book's advisory lock is spelled in one TypeScript file.
 *
 * Every ERP write that posts to a book, or decides on what it holds, takes the
 * lock `erp-book:<id>` first, and the database triggers on a book's rows take
 * the same key. A second spelling in TypeScript is one edit away from a second
 * key (a renamed prefix, a different id), and two writers holding different
 * keys no longer wait for each other. So the key lives in
 * `src/app-layer/usecases/erp/book-lock.ts` and every other file calls
 * `lockErpBook` (or one of the two names that re-export it).
 */
import * as fs from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAM = 'src/app-layer/usecases/erp/book-lock.ts';
const KEY = /erp-book:/g;

function codeMentions(file: string): number {
    return (codeOf(fs.readFileSync(file, 'utf8')).match(KEY) ?? []).length;
}

describe('the ERP book lock has one spelling', () => {
    const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });

    it('reads a real population', () => {
        expect(files.length).toBeGreaterThan(1000);
        expect(files.map(repoRelative)).toContain(SEAM);
    });

    it('spells the key once, in the seam', () => {
        const seam = files.find((f) => repoRelative(f) === SEAM)!;
        expect(codeMentions(seam)).toBe(1);
    });

    it('spells it nowhere else in source code', () => {
        const offenders = files
            .filter((f) => repoRelative(f) !== SEAM)
            .filter((f) => codeMentions(f) > 0)
            .map(repoRelative);
        expect(offenders).toEqual([]);
    });
});
