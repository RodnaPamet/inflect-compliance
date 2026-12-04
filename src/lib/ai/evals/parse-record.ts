/**
 * The PARSE-FIDELITY RECORD (document parsing Phase 3.2,
 * `docs/ai-architecture/ragflow.md`): one run of one parser revision over one
 * fixture set named by its hash, holding raw counts per case and never a rate.
 *
 * The same shape the RAG record keeps (`rag-record.ts`, `docs/ai-architecture/ragas.md`):
 *
 *   • THE SET is named by hash (`setSha256`, the sha256 of
 *     `tests/fixtures/parse/manifest.json`), never copied into the record.
 *   • THE REVISION is named: `backend`, `backendRevision` (the parser revision
 *     the knowledge index keys its chunker on, `deploymentParserRevision()`:
 *     backend, version and the table-stitch rule) and the `image` reference by
 *     digest.
 *   • RAW PER-CASE VALUES: each document's expected and found counts for
 *     headings, table cells and rows. A refused document is a case that found
 *     nothing, never a case left out.
 *   • NO STORED FIGURE. Every aggregate, every slice and every floor verdict is
 *     recomputed here from the counts, every time. The schemas are strict, so
 *     a `passRate`, `recall` or `aggregates` member anywhere is an unknown key
 *     and a refusal — named `STORED_FIGURE`, before the schema is asked.
 *   • ZERO IS NEVER COMPLETE. A record with no cases evidences nothing, and a
 *     figure with nothing expected has no rate and never meets a floor.
 *
 * The record holds counts and the fixture set's own text (a missed heading is
 * named by the FIXTURE's text, which this repository wrote): nothing a parser
 * returned, and no customer data, which the set cannot hold.
 *
 * Pure: no filesystem, no network, no app environment. The nightly
 * (`.github/workflows/parse-fidelity.yml`, through `scripts/parse-fidelity/`)
 * writes a record; a committed one under `evals/parse/records/` is re-read on
 * every pull request by `tests/unit/parse-fidelity-records.test.ts`.
 */
import { z } from 'zod';

/** `/1` (Phase 0) carried no revision and no time; no `/1` record is committed. */
export const PARSE_RECORD_FORMAT = 'inflect-parse-fidelity/2';

/** Where a committed record lives, relative to the repository root. */
export const PARSE_RECORDS_DIR = 'evals/parse/records';

/** The most cases a record may hold: the set is ten documents, and stays small. */
export const MAX_PARSE_CASES = 200;

const count = z.number().int().min(0);
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

const MissedCellShapesSchema = z
    .object({ ignoringSpaces: count, ignoringDashes: count, partial: count, none: count })
    .strict();

const DocumentCountsSchema = z
    .object({
        headingsExpected: count,
        headingsFound: count,
        cellsExpected: count,
        cellsFound: count,
        rowsExpected: count,
        rowsFound: count,
        tablesExpected: count,
        tablesReported: count,
        missedHeadings: z.array(z.string().max(500)).max(500),
        missedCellShapes: MissedCellShapesSchema.optional(),
    })
    .strict();

const TableShapeSchema = z
    .object({
        page: z.number().int().min(1).nullable(),
        pageEnd: z.number().int().min(1).nullable(),
        headerRows: count.nullable(),
        rows: count,
        cols: z.array(count).max(100),
    })
    .strict();

const CaseRecordSchema = z
    .object({
        id: z.string().min(1).max(100),
        kind: z.string().min(1).max(100),
        lang: z.enum(['en', 'bg']),
        ocr: z.boolean(),
        /** The seam's verdict: 'ok', or the refusal reason. */
        outcome: z.string().regex(/^(ok|[A-Z_]{2,64})$/),
        parseMs: count,
        counts: DocumentCountsSchema,
        tableShapes: z.array(TableShapeSchema).max(200).optional(),
    })
    .strict();

const ResourceSampleSchema = z.object({ memMiB: z.number().min(0), cpuPct: z.number().min(0) }).strict();

export const ParseFidelityRecordSchema = z
    .object({
        format: z.literal(PARSE_RECORD_FORMAT),
        backend: z.string().min(1).max(50),
        /** e.g. `docling-serve@1.38.2+stitch@1`: what the knowledge index's chunker revision names. */
        backendRevision: z.string().regex(/^[a-z0-9][a-z0-9.@+_-]{0,119}$/),
        /** The image the service ran from, by digest. */
        image: z.string().regex(/^[^\s@]+@sha256:[0-9a-f]{64}$/),
        setSha256: sha256Hex,
        /** When the set was parsed (ISO 8601, UTC). */
        measuredAt: z.string().datetime(),
        runner: z.object({ cpu: z.string().max(200), cores: count, memMiB: count }).strict(),
        footprint: z
            .object({
                containers: count,
                imageBytes: count,
                startupMs: count,
                idle: ResourceSampleSchema,
                /** The highest memory and CPU seen while the set was parsed. */
                peak: ResourceSampleSchema,
                samples: count,
            })
            .strict(),
        cases: z.array(CaseRecordSchema).max(MAX_PARSE_CASES),
    })
    .strict();

export type ParseFidelityRecord = z.infer<typeof ParseFidelityRecordSchema>;
export type CaseRecord = z.infer<typeof CaseRecordSchema>;
export type DocumentCounts = z.infer<typeof DocumentCountsSchema>;
export type MissedCellShapes = z.infer<typeof MissedCellShapesSchema>;
export type TableShape = z.infer<typeof TableShapeSchema>;
export type ResourceSample = z.infer<typeof ResourceSampleSchema>;

// ── Aggregates, recomputed ───────────────────────────────────────────────────

export interface Ratio {
    readonly found: number;
    readonly expected: number;
    /** found / expected, or null when nothing was expected. Never stored. */
    readonly rate: number | null;
}

function ratio(found: number, expected: number): Ratio {
    return { found, expected, rate: expected > 0 ? found / expected : null };
}

export interface Summary {
    readonly cases: number;
    readonly refused: number;
    readonly headings: Ratio;
    readonly cells: Ratio;
    readonly rows: Ratio;
    readonly bySlice: Record<'born-digital' | 'ocr' | 'bulgarian' | 'spreadsheet' | 'word', { headings: Ratio; cells: Ratio; rows: Ratio }>;
}

const SLICES: Record<keyof Summary['bySlice'], (c: CaseRecord) => boolean> = {
    'born-digital': (c) => !c.ocr && c.kind.includes('PDF'),
    ocr: (c) => c.ocr,
    bulgarian: (c) => c.lang === 'bg',
    spreadsheet: (c) => c.kind.includes('spreadsheet'),
    word: (c) => c.kind.includes('Word'),
};

type CountKey = 'headingsFound' | 'headingsExpected' | 'cellsFound' | 'cellsExpected' | 'rowsFound' | 'rowsExpected';

function totals(cases: readonly CaseRecord[]) {
    const sum = (k: CountKey) => cases.reduce((n, c) => n + c.counts[k], 0);
    return {
        headings: ratio(sum('headingsFound'), sum('headingsExpected')),
        cells: ratio(sum('cellsFound'), sum('cellsExpected')),
        rows: ratio(sum('rowsFound'), sum('rowsExpected')),
    };
}

/** A key that would state a figure the record must leave to the recompute. */
const STORED_FIGURE_KEY = /"(rate|recall|passRate|score|aggregates|summary|verdict|met)"\s*:/;

/**
 * Every aggregate, recomputed from the counts. Throws on a record that carries
 * a stored figure anywhere, holds no case, or whose counts contradict
 * themselves, rather than summarising it: a figure nobody can re-derive is not
 * evidence. (The full schema is `checkParseFidelityRecord`; this is the part
 * the summary itself depends on.)
 */
export function summarizeRecord(record: Pick<ParseFidelityRecord, 'format' | 'cases'>): Summary {
    if (record.format !== PARSE_RECORD_FORMAT) throw new Error(`unknown record format: ${String(record.format)}`);
    if (STORED_FIGURE_KEY.test(JSON.stringify(record))) {
        throw new Error('a record stores counts, never a rate: refusing a record that carries one');
    }
    if (record.cases.length === 0) throw new Error('a record with no cases evidences nothing');
    for (const c of record.cases) {
        const k = c.counts;
        if (k.headingsFound > k.headingsExpected || k.cellsFound > k.cellsExpected || k.rowsFound > k.rowsExpected) {
            throw new Error(`case ${c.id}: found exceeds expected`);
        }
    }
    const bySlice = Object.fromEntries(
        Object.entries(SLICES).map(([name, pick]) => [name, totals(record.cases.filter(pick))]),
    ) as Summary['bySlice'];
    return {
        cases: record.cases.length,
        refused: record.cases.filter((c) => c.outcome !== 'ok').length,
        ...totals(record.cases),
        bySlice,
    };
}

// ── The D-L4-12 floors ───────────────────────────────────────────────────────

/**
 * D-L4-12 (owner, 2026-11-27): the floors a parser is held to, each over the
 * whole set. The nightly reports them on every run and FAILS on a miss once its
 * dated `PARSE-EVAL-NON-BLOCKING-UNTIL:` marker has passed (ragflow.md 3.4).
 */
export const PARSE_FIDELITY_FLOORS = { headings: 0.95, cells: 0.9, rows: 0.8 } as const;

export interface FloorVerdict {
    readonly figure: keyof typeof PARSE_FIDELITY_FLOORS;
    readonly floor: number;
    readonly rate: number | null;
    /** A figure with nothing expected has no rate, and never meets a floor. */
    readonly met: boolean;
}

export function floorVerdicts(summary: Pick<Summary, 'headings' | 'cells' | 'rows'>): FloorVerdict[] {
    return (Object.keys(PARSE_FIDELITY_FLOORS) as (keyof typeof PARSE_FIDELITY_FLOORS)[]).map((figure) => {
        const rate = summary[figure].rate;
        const floor = PARSE_FIDELITY_FLOORS[figure];
        return { figure, floor, rate, met: rate !== null && rate >= floor };
    });
}

// ── The check ────────────────────────────────────────────────────────────────

export type ParseRecordRefusal = 'STORED_FIGURE' | 'SCHEMA' | 'EMPTY' | 'CONTRADICTORY';

export type ParseRecordCheck =
    | { ok: true; record: ParseFidelityRecord; summary: Summary; floors: FloorVerdict[] }
    | { ok: false; reason: ParseRecordRefusal; detail: string };

/**
 * Validate a record and recompute everything it supports. The order matters:
 * a stored figure is named as such before the strict schema would call it an
 * unknown key, so the refusal says what was wrong rather than where.
 */
export function checkParseFidelityRecord(raw: unknown): ParseRecordCheck {
    if (STORED_FIGURE_KEY.test(JSON.stringify(raw ?? null))) {
        return { ok: false, reason: 'STORED_FIGURE', detail: 'a record stores counts, never a rate, a score or a verdict' };
    }
    const parsed = ParseFidelityRecordSchema.safeParse(raw);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return { ok: false, reason: 'SCHEMA', detail: `${issue.path.join('.') || '(record)'}: ${issue.message}` };
    }
    const record = parsed.data;
    if (record.cases.length === 0) return { ok: false, reason: 'EMPTY', detail: 'a record with no cases evidences nothing' };
    const ids = new Set<string>();
    for (const c of record.cases) {
        if (ids.has(c.id)) return { ok: false, reason: 'CONTRADICTORY', detail: `case ${c.id} appears twice` };
        ids.add(c.id);
        const k = c.counts;
        if (k.headingsFound > k.headingsExpected || k.cellsFound > k.cellsExpected || k.rowsFound > k.rowsExpected) {
            return { ok: false, reason: 'CONTRADICTORY', detail: `case ${c.id}: found exceeds expected` };
        }
        if (k.missedHeadings.length !== k.headingsExpected - k.headingsFound) {
            return { ok: false, reason: 'CONTRADICTORY', detail: `case ${c.id}: missed headings do not match the counts` };
        }
    }
    const summary = summarizeRecord(record);
    return { ok: true, record, summary, floors: floorVerdicts(summary) };
}

/**
 * The name a committed record goes by: the day it was measured and the parser
 * revision, so two nights of one revision are two files and a record names its
 * own content. `2026-12-05-docling-serve-1.38.2-stitch-1.json`.
 */
export function parseRecordFileName(record: Pick<ParseFidelityRecord, 'measuredAt' | 'backendRevision'>): string {
    return `${record.measuredAt.slice(0, 10)}-${record.backendRevision.replace(/[@+_]/g, '-')}.json`;
}
