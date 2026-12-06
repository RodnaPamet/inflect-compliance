/**
 * A MANIFEST FIELD NAME NEVER NAMES A LOOKUP COLUMN ON ANOTHER MODEL (#6123).
 *
 * The field-encryption extension encrypts a write by FIELD NAME, not only by
 * model: a write to a model outside `ENCRYPTED_FIELDS` (and every nested write,
 * whose model it cannot tell) encrypts each key that is in
 * `ALL_ENCRYPTED_FIELD_NAMES`. For a free-text column that is an over-
 * encryption the read path undoes. For a column a row is LOOKED UP BY it is an
 * outage: the ciphertext is randomised, so `findUnique({ where: { token } })`
 * never matches what was written.
 *
 * It happened once, caught only by the integration shards: the push PR
 * encrypted `A2aPushSubscription.token`, and every SSO hand-off
 * (`VerificationToken.token`) and every invitation (`TenantInvite.token`,
 * `OrgInvite.token`) was then stored encrypted and could not be redeemed. The
 * column is `notificationToken` now.
 *
 * So: a column carrying a manifest field name that its own model does not
 * encrypt must not be an id, unique or index column. No allowlist: a hit is
 * fixed by renaming the new encrypted field.
 */
import { parseSchemaModels, type SchemaModel } from '../helpers/prisma-schema-models';
import { ALL_ENCRYPTED_FIELD_NAMES, ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';

/** Every column a model is looked up or kept unique by. */
function lookupColumns(model: SchemaModel): Set<string> {
    return new Set([
        ...(model.fieldIdName ? [model.fieldIdName] : []),
        ...model.fieldUniqueNames,
        ...(model.blockId ?? []),
        ...model.blockUniques.flat(),
        ...model.blockIndexes.flat(),
    ]);
}

/** `Model.field` for each lookup column a name in `names` would encrypt by accident. */
function collisions(models: readonly SchemaModel[], names: ReadonlySet<string>): string[] {
    const out: string[] = [];
    for (const model of models) {
        const own = ENCRYPTED_FIELDS[model.name] ?? [];
        for (const column of lookupColumns(model)) {
            if (names.has(column) && !own.includes(column)) out.push(`${model.name}.${column}`);
        }
    }
    return out.sort();
}

describe('a manifest field name never names a lookup column on another model', () => {
    const models = parseSchemaModels();

    it('reads the schema and the manifest (the scan is not vacuous)', () => {
        expect(models.length).toBeGreaterThan(100);
        expect(ALL_ENCRYPTED_FIELD_NAMES.size).toBeGreaterThan(20);
        expect(models.find((m) => m.name === 'VerificationToken')?.fieldUniqueNames).toContain('token');
    });

    it('no id, unique or index column shares a name the manifest encrypts elsewhere', () => {
        expect(collisions(models, ALL_ENCRYPTED_FIELD_NAMES)).toEqual([]);
    });

    it('would have caught the push token: `token` names three lookup columns', () => {
        const withToken = new Set([...ALL_ENCRYPTED_FIELD_NAMES, 'token']);
        expect(collisions(models, withToken)).toEqual(
            expect.arrayContaining(['OrgInvite.token', 'TenantInvite.token', 'VerificationToken.token']),
        );
    });
});
