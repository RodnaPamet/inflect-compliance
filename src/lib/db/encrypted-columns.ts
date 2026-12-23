/**
 * Every column the field-encryption layer writes, decided as that layer
 * decides it (`encryption-middleware.ts`): the manifest's fields on a manifest
 * model, and on any other model each text column that shares a name with a
 * manifest field.
 *
 * Anything that walks stored ciphertext walks this list, never
 * `ENCRYPTED_FIELDS` alone. Both rotation sweeps walked the manifest, so a
 * rotation left `Policy.description` and some fifty other columns under the
 * key it then retired, and reported that it had finished.
 *
 * Read from Prisma's own model metadata, so a new model, or a new manifest
 * field whose name an existing model already uses, needs nothing here.
 */
import { Prisma } from '@prisma/client';
import {
    ALL_ENCRYPTED_FIELD_NAMES,
    ENCRYPTED_FIELDS,
    isEncryptedModel,
} from '@/lib/security/encrypted-fields';

export interface EncryptedColumn {
    model: string;
    field: string;
    /** False for a table shared by every tenant, or owned by none. */
    hasTenant: boolean;
}

export function encryptedColumns(): EncryptedColumn[] {
    return Prisma.dmmf.datamodel.models.flatMap((m) => {
        const fields = isEncryptedModel(m.name)
            ? ENCRYPTED_FIELDS[m.name]
            : m.fields.filter((f) => f.type === 'String' && ALL_ENCRYPTED_FIELD_NAMES.has(f.name)).map((f) => f.name);
        const hasTenant = m.fields.some((f) => f.name === 'tenantId');
        return fields.map((field) => ({ model: m.name, field, hasTenant }));
    });
}

const NAMES_BY_MODEL = new Map<string, Set<string>>();
for (const { model, field } of encryptedColumns()) {
    NAMES_BY_MODEL.set(model, (NAMES_BY_MODEL.get(model) ?? new Set<string>()).add(field));
}
const NONE: ReadonlySet<string> = new Set();

/** The columns of one model the layer writes. */
export function encryptedColumnsOf(model: string | undefined): ReadonlySet<string> {
    return (model && NAMES_BY_MODEL.get(model)) || NONE;
}

/**
 * Columns the layer wrote once and no longer does. A value nobody could turn
 * back into text (`dsr-legacy-decrypt.ts`) is still under a workspace's key and
 * is kept for repair, so a rotation of that key carries it over.
 */
export const FORMERLY_SEALED_COLUMNS: readonly EncryptedColumn[] = [
    { model: 'DataSubjectRequest', field: 'fulfilmentNotes', hasTenant: false },
];

/**
 * A model's `id` as SQL text, for a sweep that pages by it. One encrypted
 * table numbers its rows (`AgentAssessmentDomain`); the others are cast
 * nowhere, so their primary-key index still serves the page.
 */
export function idAsText(model: string): string {
    const id = Prisma.dmmf.datamodel.models.find((m) => m.name === model)?.fields.find((f) => f.name === 'id');
    return id && id.type !== 'String' ? '"id"::text' : '"id"';
}
