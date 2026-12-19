/**
 * The raw SQL that walks Prisma models by name (the key-rotation sweeps, the
 * encryption backfill) names each table with its Postgres schema: the PM
 * module's models live in `pm`, and an unqualified name resolves to `public`.
 */
import { modelTable } from '@/lib/db/model-table';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';

describe('modelTable', () => {
    it("names a model's table with its schema", () => {
        expect(modelTable('WorkItem')).toBe('"pm"."WorkItem"');
        expect(modelTable('PmComment')).toBe('"pm"."PmComment"');
        expect(modelTable('Risk')).toBe('"public"."Risk"');
    });

    it('resolves every model of the encryption manifest, and refuses an unknown one', () => {
        for (const model of Object.keys(ENCRYPTED_FIELDS)) expect(modelTable(model)).toMatch(/^"(public|pm)"\."\w+"$/);
        expect(() => modelTable('NoSuchModel')).toThrow('Unknown Prisma model');
    });
});
