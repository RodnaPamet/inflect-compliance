/** What the client-data routes take (Infleqt Audit 6a, 6b), and how a stored import reads its own choices back. */
import { z } from 'zod';
import { DATASET_KINDS, DATASET_KIND_SPECS, MOVEMENT_FLOWS, type DatasetColumn } from '@/lib/audit-datasets/kinds';
import { HEADER_TEXT_MAX, MOVEMENT_TYPES_MAX, fieldTypeOf, type MappedField } from '@/lib/audit-datasets/reading';
import { CSV_DELIMITERS, CSV_ENCODINGS } from '@/lib/tabular/csv-text';
import { TABULAR_LIMITS } from '@/lib/tabular/types';
import { DAY_FORMATS, parseDay } from '@/lib/tabular/values';

const id = z.string().min(1).max(64);
/** Postgres keeps no NUL, in text or in JSON. */
const plainText = (max: number) => z.string().max(max).refine((text) => !text.includes('\u0000'));

export const AuditDatasetListQuerySchema = z.object({ auditId: id, cursor: id.optional() }).strict();

/** After which line of the client's file; the first page has none. */
export const AuditDatasetRowsQuerySchema = z.object({ after: z.coerce.number().int().min(0).max(2_147_483_647).default(0) }).strict();

export const AuditDatasetSourcesQuerySchema = z.object({ auditId: id }).strict();

const line = z.number().int().min(1).max(2_147_483_647);
const day = z.string().refine((text) => {
    const read = parseDay(text, 'yyyy-mm-dd');
    return read.ok && read.value === text;
}, 'A day is written 2025-12-31');

const columns = new Set<DatasetColumn>(DATASET_KINDS.flatMap((kind) => DATASET_KIND_SPECS[kind].columns));
/** `flow` is worked out, never read from one column. */
const fields: MappedField[] = [...columns].flatMap((column) => (column === 'flow' ? [] : [column]));
const MappingSchema = z.partialRecord(
    z.enum([...fields, 'quantityIn', 'quantityOut', 'currency']),
    z.object({ column: z.number().int().min(1).max(TABULAR_LIMITS.maxColumns), header: plainText(HEADER_TEXT_MAX) }).strict(),
);

const signed = z.enum(['SIGNED', 'POSITIVE']);
const FlowSchema = z.discriminatedUnion('by', [
    z.object({ by: z.literal('SIGN'), amounts: signed }).strict(),
    z.object({ by: z.literal('COLUMNS') }).strict(),
    z
        .object({
            by: z.literal('TYPE'),
            types: z.array(z.object({ type: plainText(100).refine((text) => text.trim() !== ''), flow: z.enum(MOVEMENT_FLOWS) }).strict()).max(MOVEMENT_TYPES_MAX),
            outWritten: z.enum(['POSITIVE', 'NEGATIVE']),
        })
        .strict(),
]);

const readingFields = {
    headerLine: line,
    firstDataLine: line.nullable().default(null),
    lastDataLine: line.nullable().default(null),
    decimalStyles: z.partialRecord(z.enum([...fields.filter((field) => fieldTypeOf(field) === 'numeric'), 'quantityIn', 'quantityOut']), z.enum(['comma', 'point'])).default({}),
    dayFormat: z.enum(DAY_FORMATS).nullable().default(null),
    daysConfirmed: z.boolean().default(false),
    flow: FlowSchema.nullable().default(null),
    returnAmounts: signed.default('SIGNED'),
    totalsAreItems: z.boolean().default(false),
    leaveOutOtherPeriods: z.boolean().default(false),
};

export const AuditDatasetPreviewSchema = z
    .object({
        itemId: id,
        sheet: plainText(255).optional(),
        headerLine: line.optional(),
        encoding: z.enum(CSV_ENCODINGS).optional(),
        delimiter: z.enum(CSV_DELIMITERS).optional(),
        /** An earlier try whose choices to start from. */
        fromDatasetId: id.optional(),
    })
    .strict();
export type AuditDatasetPreviewInput = z.infer<typeof AuditDatasetPreviewSchema>;

export const AuditDatasetStartSchema = z
    .object({
        itemId: id,
        datasetKind: z.enum(DATASET_KINDS),
        label: plainText(120).refine((text) => text.trim() !== ''),
        /** A workbook's sheet; absent, the first one that is not hidden. */
        sheet: plainText(255).optional(),
        periodStart: day.nullable().default(null),
        periodEnd: day,
        currency: z.string().regex(/^[A-Z]{3}$/).nullable().default(null),
        vatBasis: z.enum(['EXCLUDED', 'INCLUDED']).nullable().default(null),
        mapping: MappingSchema,
        reading: z.object({ ...readingFields, encoding: z.enum(CSV_ENCODINGS).optional(), delimiter: z.enum(CSV_DELIMITERS).optional() }).strict(),
    })
    .strict();
export type AuditDatasetStartInput = z.infer<typeof AuditDatasetStartSchema>;

/** `after` is a place in the list, 0 for its start. */
export const AuditDatasetRefusalsQuerySchema = z.object({ after: z.coerce.number().int().min(0).max(2_147_483_647).default(0) }).strict();

/** `readingJson` and `mappingJson` as this release wrote them. */
export const StoredReadingSchema = z
    .object({
        ...readingFields,
        csv: z.object({ encoding: z.enum(CSV_ENCODINGS), delimiter: z.enum(CSV_DELIMITERS), bomLength: z.number().int().min(0).max(3), separatorLine: z.boolean() }).strict().nullable(),
    })
    .strict();
export const StoredMappingSchema = MappingSchema;

/** What a saved mapping remembers of the reading: what is true of the next file with these headers too. */
export const SavedReadingSchema = z.object({ decimalStyles: readingFields.decimalStyles, dayFormat: readingFields.dayFormat, flow: readingFields.flow, returnAmounts: readingFields.returnAmounts }).strict();
export type SavedReading = z.infer<typeof SavedReadingSchema>;
