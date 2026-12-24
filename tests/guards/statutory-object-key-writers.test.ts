/**
 * Who may store a file that outlives its workspace.
 *
 * The tenant purge deletes a departed workspace's files by its own prefix. A
 * key from `buildStatutoryObjectKey` is outside it, so the file stays. That is
 * an owner decision per kind of document (2026-12-22: the originals of supplier
 * bills in an ERP book), and the record that keeps the file must itself be
 * retained by the purge and carry the key. So a new caller is a reviewed change
 * to this list, not a convenience.
 */
import * as fs from 'fs';
import * as path from 'path';
import { repoRelativeFiles } from '../helpers/repo-files';
import { TENANT_PURGE_RETAINED } from '@/app-layer/usecases/tenant-purge';

const ROOT = path.resolve(__dirname, '../..');
/** The defining modules. */
const SEAM = ['src/lib/storage.ts', 'src/lib/storage/index.ts'];
/** Caller, and the retained table that carries the key. */
const WRITERS: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/erp/supplier-bills.ts': 'ErpSupplierBill',
};

describe('files kept after a workspace is purged', () => {
    it('are written only by the listed callers', () => {
        const users = repoRelativeFiles()
            .filter((f) => f.startsWith('src/') && /\.tsx?$/.test(f) && !SEAM.includes(f))
            .filter((f) => /\bbuildStatutoryObjectKey\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
        expect(users.sort()).toEqual(Object.keys(WRITERS).sort());
    });

    it('belong to a record the purge retains', () => {
        expect(Object.values(WRITERS).filter((t) => !TENANT_PURGE_RETAINED.has(t))).toEqual([]);
    });
});
