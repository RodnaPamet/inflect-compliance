/**
 * A read that goes by what is posted names the book on the JOURNAL as well.
 *
 * A journal line carries its book, so `{ bookId, journal: { status: 'POSTED' } }`
 * answers right without the book on the journal. It leaves the database one way
 * to answer that is quadratic: walk through every journal of the WORKSPACE, and
 * search the workspace's lines once for each. A database that has not counted
 * the two tables since they grew takes that way: 850 ms for each sum beside
 * another book of 5,000 journals, where a close asks five of them and has five
 * seconds (it refused every month of a small book in CI on 1 January 2027).
 * With the book on the journal it starts from the few journals of that book.
 */
import * as fs from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

/** `journal: { … status: 'POSTED'`, up to the first closing brace; a `select` of the journal is no condition. */
const BY_POSTED = /\bjournal: \{(?! select:)[^}]*?\bstatus: 'POSTED'/g;

describe('a read of what is posted names the book on the journal', () => {
    const reads = repoFiles({ under: 'src/app-layer/usecases/erp', extensions: ['.ts'] })
        .flatMap((f) => (codeOf(fs.readFileSync(f, 'utf8')).match(BY_POSTED) ?? []).map((text) => ({ file: repoRelative(f), text })));

    it('finds the reads there are', () => {
        expect(reads.length).toBeGreaterThan(12);
        expect(reads.map((r) => r.file)).toContain('src/app-layer/usecases/erp/close/scope.ts');
    });

    it('with their book', () => {
        expect(reads.filter((r) => !/\bbookId\b/.test(r.text))).toEqual([]);
    });
});
