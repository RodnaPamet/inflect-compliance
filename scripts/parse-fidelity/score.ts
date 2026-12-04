/**
 * PARSE-FIDELITY SCORING — pure, and the only place a figure is computed.
 *
 * Two figures, as `docs/ai-architecture/ragflow.md` Phase 0.4 names them, and
 * one more that says what the cell figure cannot:
 *
 *   - **heading recall**: of the headings the document has, how many the parser
 *     reported AS headings. Text alone: a PDF carries no reliable depth, and
 *     Docling reports most section headers at one level, so the level is
 *     recorded and never scored.
 *   - **table-cell recall**: of the cells the document's tables hold, how many
 *     appear in a table the parser reported. A multiset over the document's
 *     tables taken together, because a table across a page break legitimately
 *     comes back as two tables, and a repeated header row is the parser being
 *     faithful, not wrong.
 *   - **row recall**: of the expected rows, how many appear whole within one
 *     reported row. Cells found scattered over rows score on cell recall and
 *     fail here, which is the difference between a table and a word list.
 *
 * Comparison is on normalised text: Unicode NFKC, case folded, whitespace
 * collapsed, soft hyphens removed. Nothing fuzzier: an OCR error is a miss, and
 * counting it as a hit would hide exactly what the scans are there to measure.
 *
 * A record stores the raw counts per document and never a rate:
 * `summarizeRecord` (`src/lib/ai/evals/parse-record.ts`) recomputes every aggregate from the counts (G11), and a
 * document the parser refused counts as found nothing, never as left out.
 */
import {
    PARSE_FIDELITY_FLOORS,
    floorVerdicts,
    summarizeRecord,
    type DocumentCounts,
    type FloorVerdict,
    type ParseFidelityRecord,
    type Ratio,
    type TableShape,
} from '@/lib/ai/evals/parse-record';

import type { FixtureExpectation, FixtureTable } from './fixtures';

// The record, its recompute and the floors live in the app's evals module
// (Phase 3.2), beside the RAG record whose shape they share; re-exported so
// the scripts and their tests keep one import.
export {
    PARSE_FIDELITY_FLOORS,
    PARSE_RECORD_FORMAT,
    PARSE_RECORDS_DIR,
    checkParseFidelityRecord,
    floorVerdicts,
    parseRecordFileName,
    summarizeRecord,
    type CaseRecord,
    type DocumentCounts,
    type FloorVerdict,
    type MissedCellShapes,
    type ParseFidelityRecord,
    type Ratio,
    type ResourceSample,
    type Summary,
    type TableShape,
} from '@/lib/ai/evals/parse-record';

export function normalise(s: string): string {
    return s
        .normalize('NFKC')
        .replace(/­/g, '')
        .replace(/[‘’]/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

/** What a parser reported, reduced to what scoring reads. */
export interface ParsedForScoring {
    readonly headings: readonly string[];
    readonly tables: readonly { readonly rows: readonly (readonly string[])[] }[];
}

function multiset(values: readonly string[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
    return m;
}

/** Take one occurrence of `v` from the multiset; true if there was one. */
function take(m: Map<string, number>, v: string): boolean {
    const n = m.get(v) ?? 0;
    if (n === 0) return false;
    m.set(v, n - 1);
    return true;
}

function cellsOf(tables: readonly FixtureTable[] | ParsedForScoring['tables']): string[] {
    return tables.flatMap((t) => t.rows.flatMap((r) => r.map(normalise))).filter((c) => c !== '');
}

export function scoreDocument(expected: FixtureExpectation, parsed: ParsedForScoring | null): DocumentCounts {
    const expHeadings = expected.headings.map((h) => normalise(h.text));
    const expCells = cellsOf(expected.tables);
    const expRows = expected.tables.flatMap((t) => t.rows.map((r) => r.map(normalise).filter((c) => c !== '')));

    if (parsed === null) {
        return {
            headingsExpected: expHeadings.length,
            headingsFound: 0,
            cellsExpected: expCells.length,
            cellsFound: 0,
            rowsExpected: expRows.length,
            rowsFound: 0,
            tablesExpected: expected.tables.length,
            tablesReported: 0,
            missedHeadings: expHeadings,
        };
    }

    const reportedHeadings = multiset(parsed.headings.map(normalise));
    const missedHeadings: string[] = [];
    let headingsFound = 0;
    for (const h of expHeadings) {
        if (take(reportedHeadings, h)) headingsFound += 1;
        else missedHeadings.push(h);
    }

    const reportedCells = multiset(cellsOf(parsed.tables));
    let cellsFound = 0;
    const missedCells: string[] = [];
    for (const c of expCells) {
        if (take(reportedCells, c)) cellsFound += 1;
        else missedCells.push(c);
    }
    const leftover = [...reportedCells].flatMap(([v, n]) => Array.from({ length: n }, () => v));
    const noSpace = (v: string) => v.replace(/\s+/g, '');
    const noDash = (v: string) => noSpace(v).replace(/[-‐‑‒–—]/g, '');
    const shapes = { ignoringSpaces: 0, ignoringDashes: 0, partial: 0, none: 0 };
    for (const c of missedCells) {
        if (leftover.some((r) => noSpace(r) === noSpace(c))) shapes.ignoringSpaces += 1;
        else if (leftover.some((r) => noDash(r) === noDash(c))) shapes.ignoringDashes += 1;
        else if (leftover.some((r) => noSpace(r) !== '' && (noSpace(r).includes(noSpace(c)) || noSpace(c).includes(noSpace(r))))) {
            shapes.partial += 1;
        } else shapes.none += 1;
    }

    // A row is found when one reported row holds all of its cells. Each
    // reported row matches at most one expected row, so a header repeated on
    // every page cannot be counted for more than the one header expected.
    const reportedRows = parsed.tables.flatMap((t) => t.rows.map((r) => multiset(r.map(normalise))));
    const used = new Set<number>();
    let rowsFound = 0;
    for (const row of expRows) {
        const idx = reportedRows.findIndex((cand, i) => {
            if (used.has(i)) return false;
            const copy = new Map(cand);
            return row.every((c) => take(copy, c));
        });
        if (idx >= 0) {
            used.add(idx);
            rowsFound += 1;
        }
    }

    return {
        headingsExpected: expHeadings.length,
        headingsFound,
        cellsExpected: expCells.length,
        cellsFound,
        rowsExpected: expRows.length,
        rowsFound,
        tablesExpected: expected.tables.length,
        tablesReported: parsed.tables.length,
        missedHeadings,
        missedCellShapes: shapes,
    };
}

/** A reported table's shape, numbers only. */
export function tableShape(t: {
    readonly page: number | null;
    readonly pageEnd?: number | null;
    readonly headerRows?: number;
    readonly rows: readonly (readonly string[])[];
}): TableShape {
    return {
        page: t.page,
        pageEnd: t.pageEnd ?? null,
        headerRows: t.headerRows ?? null,
        rows: t.rows.length,
        cols: [...new Set(t.rows.map((r) => r.length))].sort((a, b) => a - b),
    };
}

// ── The dated deferral (Phase 3.1, 3.4) ──────────────────────────────────────

/**
 * The nightly's deferral marker, in the workflow file's header. A REAL date is
 * required: the placeholder `PARSE-EVAL-NON-BLOCKING-UNTIL: <YYYY-MM-DD>` in
 * prose documents the mechanism and does not match.
 */
export const PARSE_EVAL_DEFERRAL_RE = /PARSE-EVAL-NON-BLOCKING-UNTIL:\s*(\d{4}-\d{2}-\d{2})/g;

/** The one marker's date, or null when the file declares none. More than one is refused. */
export function parseEvalDeferral(workflowText: string): string | null {
    const dates = [...workflowText.matchAll(PARSE_EVAL_DEFERRAL_RE)].map((m) => m[1]);
    if (dates.length > 1) throw new Error('more than one PARSE-EVAL-NON-BLOCKING-UNTIL marker');
    return dates[0] ?? null;
}

/**
 * Whether a deferral dated `until` has lapsed at `now`. The day itself is still
 * deferred (end of day, UTC); an unreadable date has lapsed, because a date
 * nobody can read defers nothing.
 */
export function deferralLapsed(until: string, now: Date): boolean {
    const deadline = Date.parse(`${until}T23:59:59Z`);
    return Number.isNaN(deadline) || now.getTime() > deadline;
}

export interface FloorGate {
    readonly missed: readonly FloorVerdict[];
    /** True when a miss fails the job: no marker, or its date has passed. */
    readonly enforced: boolean;
    readonly fails: boolean;
}

/**
 * The nightly's verdict on the D-L4-12 floors. Before the marker's date a miss
 * is reported and the job stays green; from the day after, and with no marker
 * at all, a miss fails it.
 */
export function floorGate(verdicts: readonly FloorVerdict[], until: string | null, now: Date): FloorGate {
    const missed = verdicts.filter((v) => !v.met);
    const enforced = until === null || deferralLapsed(until, now);
    return { missed, enforced, fails: enforced && missed.length > 0 };
}

/** `docker stats`' memory column, `1.234GiB / 15.6GiB` → MiB. */
export function parseMemUsage(s: string): number {
    const m = /^\s*([\d.]+)\s*([KMG]i?B|B)/i.exec(s);
    if (!m) throw new Error(`unreadable memory figure: ${s}`);
    const n = Number(m[1]);
    const unit = m[2].toUpperCase();
    if (unit.startsWith('G')) return n * 1024;
    if (unit.startsWith('M')) return n;
    if (unit.startsWith('K')) return n / 1024;
    return n / 1024 / 1024;
}

/**
 * Refusals that say the MEASUREMENT broke, not the document: the service
 * refused the request, answered in a shape the client does not read, was out
 * of reach or out of the deployment, or the client routed the format nowhere.
 * A record carrying one measured the plumbing, not the parser, so the workflow
 * fails on it rather than reporting a zero as a finding. A document the service
 * tried and could not convert (`PARSE_FAILED`, `PARTIAL_PARSE`, `EMPTY_DOCUMENT`,
 * `TIMEOUT`) is a fidelity result, and scores as found nothing.
 */
export const MEASUREMENT_FAULTS: ReadonlySet<string> = new Set([
    'UPSTREAM_REFUSED',
    'AUTH_FAILED',
    'CONTRACT_VIOLATION',
    'EGRESS_REFUSED',
    'UNREACHABLE',
    'UNSUPPORTED_MEDIA',
]);

/** Why this record cannot stand as a measurement; empty when it can. */
export function measurementFaults(record: ParseFidelityRecord): string[] {
    const faults = record.cases
        .filter((c) => MEASUREMENT_FAULTS.has(c.outcome))
        .map((c) => `${c.id}: ${c.outcome}`);
    if (record.cases.length > 0 && record.cases.every((c) => c.outcome !== 'ok')) {
        faults.push(`every document was refused (${record.cases.length} of ${record.cases.length})`);
    }
    return faults;
}

const FLOOR_LABEL: Record<keyof typeof PARSE_FIDELITY_FLOORS, string> = {
    headings: 'Heading recall',
    cells: 'Table-cell recall',
    rows: 'Row recall',
};

function pct(r: Ratio): string {
    return r.rate === null ? 'n/a' : `${(r.rate * 100).toFixed(1)}% (${r.found}/${r.expected})`;
}

/** The summary as Markdown, for the step summary, the job log and the note. */
export function renderSummary(record: ParseFidelityRecord): string {
    const s = summarizeRecord(record);
    const f = record.footprint;
    const lines = [
        `## Parse fidelity: ${record.backend}`,
        '',
        `Image \`${record.image}\`, fixture set sha256 \`${record.setSha256.slice(0, 12)}\`.`,
        `Runner: ${record.runner.cpu}, ${record.runner.cores} cores, ${record.runner.memMiB} MiB.`,
        '',
        '| Footprint | Value |',
        '| --- | --- |',
        `| Containers | ${f.containers} |`,
        `| Image size | ${(f.imageBytes / 1024 ** 3).toFixed(2)} GiB |`,
        `| Start to healthy | ${(f.startupMs / 1000).toFixed(1)} s |`,
        `| Idle memory | ${f.idle.memMiB.toFixed(0)} MiB |`,
        `| Peak memory while parsing | ${f.peak.memMiB.toFixed(0)} MiB |`,
        `| Idle CPU | ${f.idle.cpuPct.toFixed(1)}% |`,
        `| Peak CPU while parsing | ${f.peak.cpuPct.toFixed(1)}% (of one core) |`,
        `| Samples | ${f.samples} |`,
        '',
        '| D-L4-12 floor | Measured | Floor | Verdict |',
        '| --- | --- | --- | --- |',
        ...floorVerdicts(s).map(
            (v) =>
                `| ${FLOOR_LABEL[v.figure]} | ${v.rate === null ? 'n/a' : `${(v.rate * 100).toFixed(1)}%`} | ${(v.floor * 100).toFixed(0)}% | ${v.met ? 'met' : 'missed'} |`,
        ),
        '',
        'A missed floor fails the nightly once its `PARSE-EVAL-NON-BLOCKING-UNTIL:` date has passed (ragflow.md 3.4).',
        '',
        '| Slice | Heading recall | Table-cell recall | Row recall |',
        '| --- | --- | --- | --- |',
        `| All ${s.cases} documents | ${pct(s.headings)} | ${pct(s.cells)} | ${pct(s.rows)} |`,
        ...Object.entries(s.bySlice).map(([name, t]) => `| ${name} | ${pct(t.headings)} | ${pct(t.cells)} | ${pct(t.rows)} |`),
        '',
        '| Document | Outcome | Parse time | Headings | Cells | Rows | Tables (expected / reported) |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        ...record.cases.map((c) => {
            const k = c.counts;
            return `| ${c.id} | ${c.outcome} | ${(c.parseMs / 1000).toFixed(1)} s | ${k.headingsFound}/${k.headingsExpected} | ${k.cellsFound}/${k.cellsExpected} | ${k.rowsFound}/${k.rowsExpected} | ${k.tablesExpected} / ${k.tablesReported} |`;
        }),
    ];
    const missed = record.cases.filter((c) => c.counts.missedHeadings.length > 0);
    if (missed.length > 0) {
        lines.push('', 'Headings not reported as headings (the fixture\'s own text):', '');
        for (const c of missed) lines.push(`- ${c.id}: ${c.counts.missedHeadings.map((h) => `"${h}"`).join(', ')}`);
    }
    const nearMisses = record.cases.filter((c) => c.counts.missedCellShapes && c.counts.cellsFound < c.counts.cellsExpected);
    if (nearMisses.length > 0) {
        lines.push(
            '',
            'Cells not found, by how close a reported cell came (counts only):',
            '',
            '| Document | Ignoring spaces | Ignoring dashes | Partial | None |',
            '| --- | --- | --- | --- | --- |',
        );
        for (const c of nearMisses) {
            const m = c.counts.missedCellShapes!;
            lines.push(`| ${c.id} | ${m.ignoringSpaces} | ${m.ignoringDashes} | ${m.partial} | ${m.none} |`);
        }
    }
    const shaped = record.cases.filter((c) => (c.tableShapes ?? []).length > 0);
    if (shaped.length > 0) {
        lines.push(
            '',
            'Table shapes as reported, after stitching (numbers only):',
            '',
            '| Document | Pages | Header rows | Rows | Columns |',
            '| --- | --- | --- | --- | --- |',
        );
        for (const c of shaped) {
            for (const t of c.tableShapes ?? []) {
                const pages = t.pageEnd !== null && t.pageEnd !== t.page ? `${t.page}–${t.pageEnd}` : String(t.page ?? 'n/a');
                lines.push(`| ${c.id} | ${pages} | ${t.headerRows ?? 'not said'} | ${t.rows} | ${t.cols.join(', ')} |`);
            }
        }
    }
    lines.push('', `Refused: ${s.refused} of ${s.cases}. A refused document counts as found nothing.`);
    return lines.join('\n');
}
