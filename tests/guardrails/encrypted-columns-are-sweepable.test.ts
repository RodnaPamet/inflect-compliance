/**
 * Every column the field-encryption layer writes can be reached by a key
 * rotation.
 *
 * Both sweeps page by `id`, filter by `tenantId` where the table has one, and
 * read and write raw SQL under the names `encryptedColumns()` gives. A table
 * that breaks one of those would be skipped or would fail the sweep, and a
 * value a sweep misses cannot be read once the old key is retired.
 */
import { encryptedColumns } from '@/lib/db/encrypted-columns';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { parseSchemaModels } from '../helpers/prisma-schema-models';

const byName = new Map(parseSchemaModels().map((m) => [m.name, m]));
const columns = encryptedColumns();
const models = [...new Set(columns.map((c) => c.model))];

const fieldOf = (model: string, field: string) => byName.get(model)?.fields.find((f) => f.name === field);

describe('a key rotation can reach every encrypted column', () => {
    it('lists the whole manifest, and the columns that only share a name with it', () => {
        const listed = columns.map((c) => `${c.model}.${c.field}`);
        const manifest = Object.entries(ENCRYPTED_FIELDS).flatMap(([m, fields]) => fields.map((f) => `${m}.${f}`));
        expect(listed).toEqual(expect.arrayContaining(manifest));
        expect(listed).toEqual(expect.arrayContaining(['Policy.description', 'Cve.summary']));
        expect(new Set(listed).size).toBe(listed.length);
    });

    it('names a real column: its field name is its database name', () => {
        const renamed = columns.filter(({ model, field }) => fieldOf(model, field)?.dbColumn !== field);
        expect(renamed).toEqual([]);
    });

    it('sits in a table with an id to page by', () => {
        const withoutId = models.filter((m) => fieldOf(m, 'id')?.dbColumn !== 'id');
        expect(withoutId).toEqual([]);
    });

    it('sits in a table every row of which names its tenant, or that has no tenant at all', () => {
        // A nullable tenantId would leave the rows without one to nobody: no
        // workspace's sweep selects them, and the global sweep skips the table.
        const unreachable = models.filter((m) => fieldOf(m, 'tenantId')?.isOptional);
        expect(unreachable).toEqual([]);
        const renamed = models.filter((m) => {
            const tenantId = fieldOf(m, 'tenantId');
            return tenantId !== undefined && tenantId.dbColumn !== 'tenantId';
        });
        expect(renamed).toEqual([]);
    });
});
