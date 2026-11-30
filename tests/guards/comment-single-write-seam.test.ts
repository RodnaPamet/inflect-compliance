/**
 * ONE FILE WRITES A COMMENT (#6037).
 *
 * `src/app-layer/usecases/comments.ts` is the only writer of the `Comment`
 * table: it sanitises the text, keeps a reply in its thread, keeps a removed
 * comment's row with its text gone, writes the audit rows without the text and
 * rings the bell. A second writer could skip any of those, so any other file
 * under `src` that calls a `comment` delegate's create / update / upsert /
 * delete fails here. (`taskComment` and `auditPackShareComment` are other
 * tables, and do not match.)
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const WRITES_COMMENTS =
    /\.comment\.(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\(|\bINSERT\s+INTO\s+"Comment"|\bUPDATE\s+"Comment"|\bDELETE\s+FROM\s+"Comment"/;

const WRITERS = ['src/app-layer/usecases/comments.ts'];

describe('who writes a comment', () => {
    it('is the comments usecase alone', () => {
        const writers = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
            .filter((abs) => WRITES_COMMENTS.test(codeOf(readFileSync(abs, 'utf8'))))
            .map(repoRelative)
            .sort();
        expect(writers).toEqual(WRITERS);
    });

    it('the pattern sees a delegate write and not another comment table', () => {
        expect(WRITES_COMMENTS.test('await db.comment.create({ data })')).toBe(true);
        expect(WRITES_COMMENTS.test('await db.comment.updateMany({ where })')).toBe(true);
        expect(WRITES_COMMENTS.test('await db.taskComment.create({ data })')).toBe(false);
        expect(WRITES_COMMENTS.test('await db.auditPackShareComment.update({})')).toBe(false);
        expect(WRITES_COMMENTS.test('await db.comment.findMany({})')).toBe(false);
    });
});
