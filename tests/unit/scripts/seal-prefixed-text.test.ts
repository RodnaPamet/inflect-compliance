/**
 * The arguments of `scripts/seal-prefixed-text.ts`, and the columns it covers.
 * What it does to rows is `tests/integration/seal-prefixed-text.test.ts`.
 */
import { encryptedColumns } from '@/lib/db/encrypted-columns';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { parseSealArgs } from '../../../scripts/seal-prefixed-text';

describe('the arguments', () => {
    it('writes nothing unless told to', () => {
        expect(parseSealArgs([])).toEqual({ confirm: false, includeUnreadable: false, batchSize: 500 });
    });

    it('takes each flag', () => {
        expect(parseSealArgs(['--confirm', '--include-unreadable', '--batch-size', '50'])).toEqual({
            confirm: true,
            includeUnreadable: true,
            batchSize: 50,
        });
    });

    it.each([['--confrim'], ['--batch-size=0'], ['--batch-size=ten'], ['--batch-size=1.5'], ['--batch-size']])(
        'refuses %s rather than run on a guess',
        (arg) => {
            expect(() => parseSealArgs([arg])).toThrow();
        },
    );
});

describe('the columns', () => {
    const columns = encryptedColumns();
    const names = columns.map((c) => `${c.model}.${c.field}`);

    it('holds every manifest field, once', () => {
        const manifest = Object.entries(ENCRYPTED_FIELDS).flatMap(([m, fields]) => fields.map((f) => `${m}.${f}`));
        expect(names).toEqual(expect.arrayContaining(manifest));
        expect(new Set(names).size).toBe(names.length);
    });

    it('holds the columns encrypted by name, and knows which rows have a tenant', () => {
        expect(columns).toContainEqual({ model: 'Policy', field: 'description', hasTenant: true });
        expect(columns).toContainEqual({ model: 'Cve', field: 'summary', hasTenant: false });
    });

    it('leaves out a clear column of a manifest model', () => {
        expect(names).not.toContain('Finding.title');
    });
});
