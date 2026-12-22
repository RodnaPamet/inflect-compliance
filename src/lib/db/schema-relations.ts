/**
 * What each field of each model IS, read from Prisma's own data model: a
 * relation (and to which model), or a column.
 *
 * Prisma runs a client extension's `$allOperations` once, for the outermost
 * model of an operation. Everything nested below it (an `include` on the way
 * out, a nested write on the way in) arrives as a plain object, and the model
 * each part belongs to has to be worked out from the parent model and the
 * field name. This is the one place that answers it, for both encryption
 * extensions (`encryption-middleware.ts`, `security/pii-middleware.ts`).
 *
 * Derived rather than hand-kept, so a relation added to the schema is known the
 * day it exists. Keyed by the PARENT model as well as the field, so only real
 * relations are followed: a Json column whose payload happens to carry a `user`
 * or an `update` key is data.
 */
import { Prisma } from '@prisma/client';

interface FieldShape {
    /** The model a relation points at, or `null` for a column. */
    readonly target: string | null;
    readonly isJson: boolean;
}

const MODEL_FIELDS: ReadonlyMap<string, ReadonlyMap<string, FieldShape>> = new Map(
    Prisma.dmmf.datamodel.models.map((m) => [
        m.name,
        new Map(
            m.fields.map((f) => [
                f.name,
                { target: f.kind === 'object' ? f.type : null, isJson: f.type === 'Json' },
            ]),
        ),
    ]),
);

/** The model `field` points at, when it is a relation of `model`. */
export function relationTargetOf(model: string, field: string): string | undefined {
    return MODEL_FIELDS.get(model)?.get(field)?.target ?? undefined;
}

/** Whether `field` is a column of `model` (scalar, enum or Json), not a relation. */
export function isColumnOf(model: string, field: string): boolean {
    return MODEL_FIELDS.get(model)?.get(field)?.target === null;
}

/** Whether `field` is a Json column of `model`: any object in it is data. */
export function isJsonColumnOf(model: string, field: string): boolean {
    return MODEL_FIELDS.get(model)?.get(field)?.isJson === true;
}
