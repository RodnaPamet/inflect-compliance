/**
 * The equipment library (Islestone module A34a; Islestone's
 * `src/lib/electrical/equipment.ts`, sub-phase 4.6b, same licensor; its owner
 * decision 413; its `docs/electrical.md`, "The equipment library"; its 4.6 map,
 * "Where properties live" and "Rules no decision names (4.6b, as built)").
 *
 * A workspace keeps its equipment's datasheet values once: an entry is a kind
 * (`EQUIPMENT_KINDS` in the spec), a manufacturer, a model and the kind's
 * values. Picking an entry in a symbol's inspector, or a PV module's in an
 * array layout's (#6913), COPIES its values onto the shape and keeps the
 * entry's id as `equipmentId`; the drawing then holds the values (versions, the
 * diff and 4.6c's checks read them from the shape), so editing or removing the
 * entry changes no drawing until a person chooses "Update from library" on that
 * shape.
 *
 * Everything an entry may hold comes from the spec (`src/lib/pm/electrical/spec.ts`):
 * an entry of a kind holds the kind's own symbol's fields less its manufacturer
 * and model (the entry's own columns) and its per-design fields (`perDesign`),
 * each validated by the spec's own field schema. Nothing here restates a
 * field list.
 *
 * An entry may also carry a remark (owner decision 567): optional plain text
 * about the product, encrypted and sanitised on the server, shown only in the
 * library, never copied onto a drawing, audited or logged. Islestone's ADR 0006 bans
 * "Note" in identifiers, so the column is `remark`, the ADR's word for such
 * text. Names are unique per kind without regard to case (decision 568):
 * `equipmentNameKey` is the one comparison.
 *
 * Also the CSV a person types or exports from a manufacturer's list
 * (`parseEquipmentCsv`): one kind a file, a header naming `manufacturer`,
 * `model`, an optional `remark` and the kind's fields by their names, a comma, semicolon or tab
 * between cells, numbers with a decimal point or comma. The browser reads it
 * for the preview and the server reads it again, the same way, before it
 * writes anything.
 *
 * Client-safe and pure.
 */
import { z } from 'zod';

import {
    ELECTRICAL_FIELDS,
    ELECTRICAL_TEXT_MAX,
    electricalFieldSchema,
    EQUIPMENT_KIND_IDS,
    equipmentKindsFor,
    isElectricalSymbolId,
    symbolFields,
    type ElectricalFieldName,
    type ElectricalFieldSpec,
    type EquipmentKind,
} from './spec';

/** At most this many entries in a workspace's library. */
export const EQUIPMENT_LIBRARY_MAX = 2_000;
/** At most this many rows in one CSV import. */
export const EQUIPMENT_IMPORT_MAX_ROWS = 500;
/** At most this many characters of CSV in one import (about 256 KB). */
export const EQUIPMENT_CSV_MAX_CHARS = 262_144;

/** The entry's own columns, in the CSV's first two places. */
export const EQUIPMENT_NAME_COLUMNS = ['manufacturer', 'model'] as const;
/** The remark's CSV column, after the kind's fields (optional). */
export const EQUIPMENT_REMARK_COLUMN = 'remark';
/** At most this many characters in an entry's remark (decision 567). */
export const EQUIPMENT_REMARK_MAX = 1_000;

/**
 * The key two entries' names are compared on: manufacturer and model, case
 * folded (decision 568). The database's unique index on `lower()` is the
 * authority; this is the same comparison for the names Postgres and
 * JavaScript fold alike, and a name they fold differently is refused by the
 * index and answered the same way.
 */
export function equipmentNameKey(manufacturer: string, model: string): string {
    return `${manufacturer.toLowerCase()}\u0000${model.toLowerCase()}`;
}

/** The values an entry holds, by field name (each optional). */
export type EquipmentValues = Partial<Record<ElectricalFieldName, number | string>>;

/** A library entry as the list reads it: no values. */
export interface EquipmentSummary {
    id: string;
    kind: EquipmentKind;
    manufacturer: string;
    model: string;
    version: number;
    updatedAt: string;
}
/** A library entry with its values and its remark (one entry's read). */
export interface EquipmentEntry extends EquipmentSummary {
    values: EquipmentValues;
    /** Plain text about the product, never copied onto a drawing (decision 567). */
    remark: string | null;
}

/** The fields an entry of `kind` holds: its symbol's, less the manufacturer, the model and the per-design ones. */
export function equipmentFields(kind: EquipmentKind): ElectricalFieldName[] {
    return symbolFields(kind)
        .map((f) => f.name)
        .filter((name) => name !== 'manufacturer' && name !== 'model' && (ELECTRICAL_FIELDS[name] as ElectricalFieldSpec).perDesign !== true);
}

/** The fields a symbol takes from a library entry: its manufacturer, model and every field that is not per design (none for a symbol no kind is picked onto). */
export function libraryFieldsOf(symbol: string): ElectricalFieldName[] {
    if (!isElectricalSymbolId(symbol) || equipmentKindsFor(symbol).length === 0) return [];
    return symbolFields(symbol)
        .map((f) => f.name)
        .filter((name) => (ELECTRICAL_FIELDS[name] as ElectricalFieldSpec).perDesign !== true);
}

const nameSchema = z
    .string()
    .transform((v) => v.trim())
    .pipe(z.string().min(1).max(ELECTRICAL_TEXT_MAX));

const valueSchemas = new Map<EquipmentKind, z.ZodType<EquipmentValues>>();
/** The values an entry of `kind` may hold, each within its spec bounds; strict. */
export function equipmentValuesSchema(kind: EquipmentKind): z.ZodType<EquipmentValues> {
    let schema = valueSchemas.get(kind);
    if (!schema) {
        schema = z.object(Object.fromEntries(equipmentFields(kind).map((name) => [name, electricalFieldSchema(name).optional()]))).strict() as unknown as z.ZodType<EquipmentValues>;
        valueSchemas.set(kind, schema);
    }
    return schema;
}

/** A new entry, or an imported row: its kind, names, values and remark. */
export interface EquipmentInput {
    kind: EquipmentKind;
    manufacturer: string;
    model: string;
    values: EquipmentValues;
    remark?: string | null;
}

/** A remark as a request names it: text up to the cap, or nothing (`null`, or an empty string, clears it). */
const remarkSchema = z.string().max(EQUIPMENT_REMARK_MAX).nullish();

/** An entry's request body (create): discriminated on `kind`, each kind's values strict. */
export const EquipmentInputSchema: z.ZodType<EquipmentInput> = z.discriminatedUnion(
    'kind',
    EQUIPMENT_KIND_IDS.map((kind) => z.object({ kind: z.literal(kind), manufacturer: nameSchema, model: nameSchema, values: equipmentValuesSchema(kind), remark: remarkSchema }).strict()) as unknown as [
        z.ZodObject,
        ...z.ZodObject[],
    ],
) as unknown as z.ZodType<EquipmentInput>;

/** An entry's change (the kind is fixed): names, the whole set of values (checked against the entry's kind by the usecase) and the remark (absent: kept; `null` or empty: cleared). */
export const EquipmentUpdateSchema = z
    .object({ manufacturer: nameSchema, model: nameSchema, values: z.record(z.string(), z.union([z.number(), z.string()])), remark: remarkSchema })
    .strict();
export type EquipmentUpdateInput = z.infer<typeof EquipmentUpdateSchema>;

/** A CSV import's request body: one kind and the file's text. */
export const EquipmentImportSchema = z
    .object({ kind: z.enum(EQUIPMENT_KIND_IDS as [EquipmentKind, ...EquipmentKind[]]), csv: z.string().min(1).max(EQUIPMENT_CSV_MAX_CHARS) })
    .strict();
export type EquipmentImportInput = z.infer<typeof EquipmentImportSchema>;

/**
 * What picking an entry, or "Update from library", writes onto a shape that
 * takes `fields` from the library (a symbol's `libraryFieldsOf`, an array
 * layout's `ARRAY_LAYOUT_LIBRARY_FIELDS`): the entry's manufacturer and model,
 * each other field set to the entry's value or taken off when the entry has none
 * (two products' datasheets are never mixed), and `equipmentId`. The shape's
 * designation and per-design fields are left as the drawing has them, and the
 * entry's remark is never copied (decision 567).
 */
export function equipmentChange(fields: readonly ElectricalFieldName[], entry: Pick<EquipmentEntry, 'id' | 'manufacturer' | 'model' | 'values'>): Record<string, string | number | undefined> {
    const change: Record<string, string | number | undefined> = {};
    for (const name of fields) {
        if (name === 'manufacturer') change.manufacturer = entry.manufacturer;
        else if (name === 'model') change.model = entry.model;
        else change[name] = entry.values[name];
    }
    change.equipmentId = entry.id;
    return change;
}

/** Those of `fields` where a shape's values differ from an entry's (none when the drawing matches it). */
export function equipmentDifferences(fields: readonly ElectricalFieldName[], props: Readonly<Record<string, unknown>>, entry: Pick<EquipmentEntry, 'id' | 'manufacturer' | 'model' | 'values'>): ElectricalFieldName[] {
    const change = equipmentChange(fields, entry);
    return fields.filter((name) => props[name] !== change[name]);
}

// ─── Typed values ─────────────────────────────────────────────────────────

/** An option value as a message key (`lead-acid` → `leadAcid`, `1+2` → `v1Plus2`): `electrical.options.<field>.<key>`. */
export function optionKey(value: string): string {
    const word = value.replace(/\+/g, ' plus ').replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : ''));
    return /^[0-9]/.test(word) ? `v${word}` : word;
}

/** Why a typed value is refused. */
export type ValueProblem = 'number' | 'whole' | 'range' | 'option' | 'tooLong';

/** Parse a typed number against its field: the number (or nothing, when empty), or why it is refused. A decimal point or comma. */
export function parseFieldNumber(text: string, spec: Extract<ElectricalFieldSpec, { kind: 'number' }>): { ok: true; value: number | undefined } | { ok: false; problem: 'number' | 'whole' | 'range' } {
    const trimmed = text.trim().replace(',', '.');
    if (trimmed === '') return { ok: true, value: undefined };
    if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(trimmed)) return { ok: false, problem: 'number' };
    const value = Number(trimmed);
    if (!Number.isFinite(value)) return { ok: false, problem: 'number' };
    if (spec.integer && !Number.isInteger(value)) return { ok: false, problem: 'whole' };
    if (value < spec.min || value > spec.max) return { ok: false, problem: 'range' };
    return { ok: true, value };
}

/** Parse a typed value of any field: a number, an option (matched without regard to case) or text. */
export function parseFieldValue(text: string, spec: ElectricalFieldSpec): { ok: true; value: number | string | undefined } | { ok: false; problem: ValueProblem } {
    const trimmed = text.trim();
    if (spec.kind === 'number') return parseFieldNumber(trimmed, spec);
    if (trimmed === '') return { ok: true, value: undefined };
    if (spec.kind === 'enum') {
        const option = spec.options.find((o) => o === trimmed) ?? spec.options.find((o) => o.toLowerCase() === trimmed.toLowerCase());
        return option === undefined ? { ok: false, problem: 'option' } : { ok: true, value: option };
    }
    return trimmed.length > spec.max ? { ok: false, problem: 'tooLong' } : { ok: true, value: trimmed };
}

// ─── CSV ──────────────────────────────────────────────────────────────────

/** Why a line of an import is refused. */
export type CsvProblemKind =
    | ValueProblem
    | 'empty'
    | 'unterminatedQuote'
    | 'missingColumn'
    | 'unknownColumn'
    | 'duplicateColumn'
    | 'extraCells'
    | 'required'
    | 'duplicateRow'
    | 'tooManyRows';

/** One refusal: the file's line (1 the header), and the column it is in when it is one cell's. */
export interface CsvProblem {
    line: number;
    column?: string;
    problem: CsvProblemKind;
}

/** A parsed row, with the line it came from. */
export interface CsvRow extends EquipmentInput {
    line: number;
}

/** The header a file of `kind` takes: the names, then the kind's fields, then the optional remark. */
export function equipmentCsvHeader(kind: EquipmentKind): string[] {
    return [...EQUIPMENT_NAME_COLUMNS, ...equipmentFields(kind), EQUIPMENT_REMARK_COLUMN];
}

/** Split CSV text into records of cells (RFC 4180's quoting), each with the line it starts on. */
function splitCsv(text: string, delimiter: string): { records: Array<{ line: number; cells: string[] }>; unterminatedAt: number | null } {
    const records: Array<{ line: number; cells: string[] }> = [];
    let cells: string[] = [];
    let cell = '';
    let quoted = false;
    let line = 1;
    let start = 1;
    let quoteLine = 0;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i]!;
        if (quoted) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    cell += '"';
                    i += 1;
                } else quoted = false;
            } else {
                if (ch === '\n') line += 1;
                cell += ch;
            }
            continue;
        }
        if (ch === '"' && cell.trim() === '') {
            quoted = true;
            quoteLine = line;
            cell = '';
        } else if (ch === delimiter) {
            cells.push(cell);
            cell = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') i += 1;
            cells.push(cell);
            records.push({ line: start, cells });
            cells = [];
            cell = '';
            line += 1;
            start = line;
        } else cell += ch;
    }
    if (quoted) return { records, unterminatedAt: quoteLine };
    if (cell !== '' || cells.length > 0) {
        cells.push(cell);
        records.push({ line: start, cells });
    }
    return { records, unterminatedAt: null };
}

/** The delimiter of a file: the one its header line holds most of, outside quotes (a comma when none). */
function delimiterOf(text: string): string {
    const end = text.search(/[\r\n]/);
    const header = (end === -1 ? text : text.slice(0, end)).replace(/"[^"]*"/g, '');
    const counts = [',', ';', '\t'].map((d) => ({ d, n: header.split(d).length - 1 }));
    counts.sort((a, b) => b.n - a.n);
    return counts[0]!.n > 0 ? counts[0]!.d : ',';
}

/**
 * Read a CSV file of one kind's entries: the rows, or every refusal by line
 * and column (nothing is imported from a file with any). An empty cell is no
 * value; a row with nothing in it is skipped; a manufacturer and a model are
 * required and appear once in a file, without regard to case (decision 568);
 * a `remark` column is optional (decision 567).
 */
export function parseEquipmentCsv(kind: EquipmentKind, text: string): { rows: CsvRow[]; problems: CsvProblem[] } {
    const body = text.replace(/^﻿/, '');
    const { records, unterminatedAt } = splitCsv(body, delimiterOf(body));
    const problems: CsvProblem[] = [];
    if (unterminatedAt !== null) return { rows: [], problems: [{ line: unterminatedAt, problem: 'unterminatedQuote' }] };
    const nonEmpty = records.filter((r) => r.cells.some((c) => c.trim() !== ''));
    const header = nonEmpty[0];
    if (!header) return { rows: [], problems: [{ line: 1, problem: 'empty' }] };

    const allowed = new Map(equipmentCsvHeader(kind).map((name) => [name.toLowerCase(), name]));
    const columns: Array<string | null> = [];
    const seen = new Set<string>();
    for (const raw of header.cells) {
        const name = raw.trim();
        const known = allowed.get(name.toLowerCase());
        if (name === '') columns.push(null);
        else if (!known) {
            problems.push({ line: header.line, column: name, problem: 'unknownColumn' });
            columns.push(null);
        } else if (seen.has(known)) {
            problems.push({ line: header.line, column: known, problem: 'duplicateColumn' });
            columns.push(null);
        } else {
            seen.add(known);
            columns.push(known);
        }
    }
    for (const name of EQUIPMENT_NAME_COLUMNS) if (!seen.has(name)) problems.push({ line: header.line, column: name, problem: 'missingColumn' });
    if (problems.length > 0) return { rows: [], problems };

    const data = nonEmpty.slice(1);
    if (data.length === 0) return { rows: [], problems: [{ line: header.line, problem: 'empty' }] };
    if (data.length > EQUIPMENT_IMPORT_MAX_ROWS) return { rows: [], problems: [{ line: data[EQUIPMENT_IMPORT_MAX_ROWS]!.line, problem: 'tooManyRows' }] };

    const rows: CsvRow[] = [];
    const names = new Set<string>();
    for (const record of data) {
        const values: EquipmentValues = {};
        let manufacturer = '';
        let model = '';
        // A file with a remark column writes each row's (an empty cell clears it); without one, remarks are kept.
        let remark: string | null | undefined = seen.has(EQUIPMENT_REMARK_COLUMN) ? null : undefined;
        let refused = false;
        record.cells.forEach((cell, i) => {
            const column = i < columns.length ? columns[i] : undefined;
            if (column === undefined) {
                if (cell.trim() !== '' && !refused) {
                    problems.push({ line: record.line, problem: 'extraCells' });
                    refused = true;
                }
                return;
            }
            if (column === null) return;
            if (column === EQUIPMENT_REMARK_COLUMN) {
                const v = cell.trim();
                if (v.length > EQUIPMENT_REMARK_MAX) {
                    problems.push({ line: record.line, column, problem: 'tooLong' });
                    refused = true;
                } else remark = v === '' ? null : v;
                return;
            }
            if (column === 'manufacturer' || column === 'model') {
                const v = cell.trim();
                if (v.length > ELECTRICAL_TEXT_MAX) {
                    problems.push({ line: record.line, column, problem: 'tooLong' });
                    refused = true;
                } else if (column === 'manufacturer') manufacturer = v;
                else model = v;
                return;
            }
            const parsed = parseFieldValue(cell, ELECTRICAL_FIELDS[column as ElectricalFieldName] as ElectricalFieldSpec);
            if (!parsed.ok) {
                problems.push({ line: record.line, column, problem: parsed.problem });
                refused = true;
            } else if (parsed.value !== undefined) values[column as ElectricalFieldName] = parsed.value;
        });
        for (const [column, v] of [['manufacturer', manufacturer], ['model', model]] as const) {
            if (v === '') {
                problems.push({ line: record.line, column, problem: 'required' });
                refused = true;
            }
        }
        if (refused) continue;
        const key = equipmentNameKey(manufacturer, model);
        if (names.has(key)) {
            problems.push({ line: record.line, problem: 'duplicateRow' });
            continue;
        }
        names.add(key);
        rows.push({ line: record.line, kind, manufacturer, model, values, ...(remark === undefined ? {} : { remark }) });
    }
    return problems.length > 0 ? { rows: [], problems } : { rows, problems };
}
