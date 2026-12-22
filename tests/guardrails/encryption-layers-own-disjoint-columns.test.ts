/**
 * ONE LAYER SEALS A COLUMN, NEVER TWO.
 *
 * Three things seal text: the field-encryption extension (the manifest's
 * fields, and by NAME on any other model), the PII extension, and
 * `sealTenantSecret` (`TENANT_SEALED_COLUMNS`). The field extension encrypts
 * whatever it is given, a value another layer already sealed included, so a
 * column named by two of them is stored sealed twice and reads back as
 * ciphertext.
 *
 * No allowlist: a hit is fixed by renaming the new column.
 */
import { ALL_ENCRYPTED_FIELD_NAMES, TENANT_SEALED_COLUMNS } from '@/lib/security/encrypted-fields';
import { _getPiiFieldMap, PII_ENCRYPTED_COLUMNS } from '@/lib/security/pii-middleware';

const PII_COLUMNS = Object.keys(PII_ENCRYPTED_COLUMNS).flatMap((model) =>
    (_getPiiFieldMap(model) ?? []).flatMap((spec) => [`${model}.${spec.plain}`, `${model}.${spec.encrypted}`]),
);
const TENANT_COLUMNS = Object.entries(TENANT_SEALED_COLUMNS).flatMap(([model, columns]) =>
    columns.map((column) => `${model}.${column}`),
);

/** The columns among `columns` that the field-encryption layer would seal as well. */
function sealedTwice(columns: readonly string[], names: ReadonlySet<string>): string[] {
    return columns.filter((column) => names.has(column.split('.')[1]));
}

describe('the encryption layers seal different columns', () => {
    it('reads both lists (the check is not vacuous)', () => {
        expect(PII_COLUMNS).toContain('User.email');
        expect(TENANT_COLUMNS).toContain('IntegrationConnection.secretEncrypted');
        expect(ALL_ENCRYPTED_FIELD_NAMES.size).toBeGreaterThan(20);
    });

    it('no column of the PII layer or of sealTenantSecret carries a manifest field name', () => {
        expect(sealedTwice([...PII_COLUMNS, ...TENANT_COLUMNS], ALL_ENCRYPTED_FIELD_NAMES)).toEqual([]);
    });

    it('reports a manifest field named like one of them', () => {
        const names = new Set([...ALL_ENCRYPTED_FIELD_NAMES, 'email', 'secretEncrypted']);
        expect(sealedTwice([...PII_COLUMNS, ...TENANT_COLUMNS], names)).toEqual(
            expect.arrayContaining(['User.email', 'IntegrationConnection.secretEncrypted']),
        );
    });
});
