/**
 * CANONICAL LINES IN, A SEALED DATASET OUT (Infleqt Audit 6a). It knows nothing of
 * files: a file and, later, a connector give it the same lines, and their
 * datasets cannot be told apart.
 *
 * The source is read twice, by one loop. CHECKING reads every line, adds up and
 * hashes, and stores nothing; one bad line refuses the whole. LOADING reads
 * again and stores each batch with the cursor that says it is there. The seal
 * adds up what the table holds and compares.
 *
 * STARTING AGAIN IS A REPLAY. A run that finds lines stored reads from the start,
 * stores nothing up to the cursor, and must reach the same hash there. It never
 * trusts a position.
 *
 * NO CLIENT VALUE LEAVES IT. A database error quotes the row it refused, so an
 * error becomes its code before it is thrown again.
 */
import { createHash } from 'node:crypto';
import { runInTenantContext } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { internal } from '@/lib/errors/types';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { datasetHashHeader, hashedLine } from '@/lib/audit-datasets/hash-header';
import {
    DATASET_KIND_SPECS,
    columnTypeOf,
    columnsFitKind,
    dayColumnOf,
    fromMillionths,
    isDatasetKind,
    lineProblem,
    lineValue,
    toMillionths,
    type DatasetKind,
} from '@/lib/audit-datasets/kinds';
import {
    DATASET_BATCH_ROWS,
    DATASET_CELL_TEXT_MAX,
    DATASET_LEASE_RENEW_MS,
    DATASET_REFUSALS_LISTED,
    DATASET_SEAL_TIMEOUT_MS,
} from '@/lib/audit-datasets/limits';
import type { DatasetFailedCode, DatasetRefusedCode, DatasetWarning, RowRefusalCode } from '@/lib/audit-datasets/refusals';
import { logEvent } from '../events/audit';
import {
    AuditDatasetRepository,
    type CanonicalLine,
    type DatasetTotals,
    type ImportedDataset,
    type ListedRefusal,
} from '../repositories/AuditDatasetRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import type { RequestContext } from '../types';
import { clearDatasetLines } from './audit-dataset-cleanup';

/** A line the source could not read, with every reason it found. */
export interface RefusedLine {
    lineNo: number;
    refusals: ReadonlyArray<{ columnNo: number | null; fieldKey: string | null; code: RowRefusalCode; cellText: string | null }>;
}

export interface DatasetSource {
    /** The lines from the start, in the file's order. Asked once per pass. */
    lines(): AsyncIterable<CanonicalLine | RefusedLine>;
    /** What the last pass saw beside them; asked when it has ended. */
    seen(): { leftOutAbove: number; leftOutBelow: number; leftOutOfPeriod: number; roundedCells: Record<string, number> };
}

/** `STOPPED`: another run holds it, or somebody cancelled it. Nothing more was written. */
export type LoadOutcome =
    | { status: 'COMPLETE' }
    | { status: 'REFUSED'; code: DatasetRefusedCode }
    | { status: 'FAILED'; code: DatasetFailedCode }
    | { status: 'STOPPED' };

/** The run lost its dataset. Internal: it never leaves this file. */
class Stopped extends Error {}

interface Run {
    ctx: RequestContext;
    dataset: ImportedDataset;
    kind: DatasetKind;
    holder: string;
    source: DatasetSource;
}

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const sha256 = (...parts: (string | Buffer)[]) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();

function firstLink(dataset: ImportedDataset, kind: DatasetKind): Buffer {
    return sha256(
        datasetHashHeader({
            kind,
            columns: dataset.presentColumns,
            currency: dataset.currency,
            vatBasis: dataset.vatBasis,
            periodStart: isoDay(dataset.periodStart),
            periodEnd: isoDay(dataset.periodEnd)!,
        }),
    );
}

function nextLink(link: Buffer, lines: readonly CanonicalLine[]): Buffer {
    return sha256(link, sha256(lines.map((line) => hashedLine(line.values)).join('')));
}

/**
 * Import a dataset this run holds (`AuditDatasetRepository.takeLease`): from its
 * start, or on from where another run stopped.
 */
export async function loadDataset(ctx: RequestContext, datasetId: string, holder: string, source: DatasetSource): Promise<LoadOutcome> {
    try {
        const dataset = await runInTenantContext(ctx, (db) => AuditDatasetRepository.getForImport(db, ctx, datasetId));
        if (!dataset || dataset.leaseHolder !== holder) return { status: 'STOPPED' };
        const kind = dataset.datasetKind;
        if (!isDatasetKind(kind) || !columnsFitKind(kind, dataset.presentColumns)) throw internal('A dataset names columns its kind does not have.');
        const run: Run = { ctx, dataset, kind, holder, source };

        if (dataset.status === 'QUEUED' || dataset.status === 'CHECKING') {
            const refused = await check(run);
            if (refused) return { status: 'REFUSED', code: refused };
        } else if (dataset.status !== 'LOADING') {
            return { status: 'STOPPED' };
        }
        const failed = (await load(run)) ?? (await seal(run));
        if (!failed) return { status: 'COMPLETE' };
        await fail(run, failed);
        return { status: 'FAILED', code: failed };
    } catch (err) {
        if (err instanceof Stopped) return { status: 'STOPPED' };
        throw internal(`A dataset import stopped (${failureCode(err)}).`);
    }
}

/** A write that names the holder and found nothing means the run is over. */
async function held(run: Run, write: Parameters<typeof runInTenantContext<boolean>>[1]): Promise<void> {
    if (!(await runInTenantContext(run.ctx, write))) throw new Stopped();
}

// ─── Reading ───

/** The source's lines in batches, each followed by a turn of the event loop. */
async function* inBatches(source: DatasetSource, onRefused: (line: RefusedLine) => void): AsyncGenerator<CanonicalLine[]> {
    let batch: CanonicalLine[] = [];
    let last = 0;
    for await (const line of source.lines()) {
        // The line number is the table's key and the order of the hash.
        if (!Number.isInteger(line.lineNo) || line.lineNo <= last) throw internal('A dataset source gave its lines out of order.');
        last = line.lineNo;
        if ('refusals' in line) {
            onRefused(line);
            continue;
        }
        batch.push(line);
        if (batch.length === DATASET_BATCH_ROWS) {
            yield batch;
            batch = [];
            await new Promise((resolve) => setImmediate(resolve));
        }
    }
    if (batch.length > 0) yield batch;
}

// ─── The check ───

async function check(run: Run): Promise<DatasetRefusedCode | null> {
    const { ctx, dataset, kind, holder, source } = run;
    if (dataset.status === 'QUEUED') await held(run, (db) => AuditDatasetRepository.startChecking(db, ctx, dataset.id, holder));

    // The refused lines stay in memory until the end, so a check that is stopped
    // half-way has written none and its second run cannot mix two lists.
    const listed: ListedRefusal[] = [];
    let refusedRows = 0;
    let full = false;
    const onRefused = (line: RefusedLine) => {
        refusedRows += 1;
        // Whole lines only, and the first ones, so the list can say where it was cut.
        full ||= listed.length + line.refusals.length > DATASET_REFUSALS_LISTED;
        if (full) return;
        for (const { columnNo, fieldKey, code, cellText } of line.refusals) {
            listed.push({ lineNo: line.lineNo, columnNo, fieldKey, refusalCode: code, cellText: cellText && cellText.slice(0, DATASET_CELL_TEXT_MAX) });
        }
    };

    const sums = new Sums(kind, dataset.presentColumns);
    let link = firstLink(dataset, kind);
    let renewed = Date.now();
    for await (const batch of inBatches(source, onRefused)) {
        for (const line of batch) {
            const problem = lineProblem(kind, line.values);
            if (problem) {
                const cellText = line.values[DATASET_KIND_SPECS[kind].columns.indexOf(problem.column)] ?? null;
                onRefused({ lineNo: line.lineNo, refusals: [{ columnNo: null, fieldKey: problem.column, code: problem.code, cellText }] });
            } else {
                sums.add(line.values);
            }
        }
        link = nextLink(link, batch);
        if (Date.now() - renewed >= DATASET_LEASE_RENEW_MS) {
            await held(run, (db) => AuditDatasetRepository.renewChecking(db, ctx, dataset.id, holder, sums.rows + refusedRows));
            renewed = Date.now();
        }
    }

    const { roundedCells, ...leftOut } = source.seen();
    const checkedHash = link.toString('hex');
    const refuse = async (code: DatasetRefusedCode) => {
        listed.sort((a, b) => a.lineNo - b.lineNo);
        const found = { rowsChecked: sums.rows + refusedRows, refusedRows, ...leftOut };
        await held(run, async (db) => {
            if (!(await AuditDatasetRepository.refuse(db, ctx, dataset.id, holder, code, found, listed))) return false;
            await record(run, db, 'AUDIT_DATASET_REFUSED', 'dataset_refused', { code, rowsChecked: found.rowsChecked, refusedRows });
            return true;
        });
        return code;
    };
    if (refusedRows > 0) return refuse('HAS_REFUSED_ROWS');
    if (sums.rows === 0) return refuse('NO_ROWS');
    if (await runInTenantContext(ctx, (db) => AuditDatasetRepository.findSameContent(db, ctx, dataset, checkedHash))) return refuse('SAME_AS_EXISTING');

    const totals = sums.totals();
    const warnings = sums.warnings(dataset.currency);
    if (Object.values(roundedCells).some((cells) => cells > 0)) warnings.push('VALUES_ROUNDED');
    if (leftOut.leftOutAbove + leftOut.leftOutBelow + leftOut.leftOutOfPeriod > 0) warnings.push('ROWS_LEFT_OUT');
    await held(run, (db) =>
        AuditDatasetRepository.startLoading(db, ctx, dataset.id, holder, { totals, checkedHash, ...leftOut, blankCells: sums.blankCells, roundedCells, warnings }),
    );
    return null;
}

const LEV_ENDED_ON = '2026-01-01';

/** What the check adds up, in whole millionths, exactly. */
class Sums {
    rows = 0;
    readonly blankCells: Record<string, number> = {};
    private readonly at = new Map<string, number>();
    private readonly present: ReadonlyArray<{ column: string; at: number; numeric: boolean }>;
    private readonly absent: readonly number[];
    private readonly notZero = new Set<string>();
    private readonly sums = new Map<string, bigint>();
    private firstOn: string | null = null;
    private lastOn: string | null = null;
    private readonly counts = { valueDerivedRows: 0, valueMissingRows: 0, costDerivedRows: 0, costMissingRows: 0 };

    constructor(
        private readonly kind: DatasetKind,
        presentColumns: readonly string[],
    ) {
        const { columns } = DATASET_KIND_SPECS[kind];
        columns.forEach((column, i) => this.at.set(column, i));
        this.present = columns.flatMap((column, i) => (presentColumns.includes(column) ? [{ column, at: i, numeric: columnTypeOf(column) === 'numeric' }] : []));
        this.absent = columns.flatMap((column, i) => (presentColumns.includes(column) ? [] : [i]));
        for (const { column } of this.present) this.blankCells[column] = 0;
    }

    add(values: readonly (string | null)[]): void {
        // It would be stored where no page shows it, and a column that was not mapped is never stored.
        if (this.absent.some((at) => (values[at] ?? null) !== null)) throw internal('A dataset source gave a column that was not mapped.');
        this.rows += 1;
        for (const { column, at, numeric } of this.present) {
            const value = values[at]!;
            if (value === null) this.blankCells[column]! += 1;
            else if (numeric && value !== '0') this.notZero.add(column);
        }
        const cell = (column: string) => values[this.at.get(column) ?? -1] ?? null;
        const day = dayColumnOf(this.kind) && cell('onDate');
        if (day !== null) {
            if (this.firstOn === null || day < this.firstOn) this.firstOn = day;
            if (this.lastOn === null || day > this.lastOn) this.lastOn = day;
        }
        for (const column of ['quantity', 'amount', 'costAmount']) {
            const value = cell(column);
            if (value !== null) this.sum(column, toMillionths(value));
        }
        const { value, costValue } = DATASET_KIND_SPECS[this.kind];
        for (const [name, term] of [['value', value], ['cost', costValue]] as const) {
            if (term === null) continue;
            const worked = lineValue(cell(term.amount), cell('quantity'), cell(term.price));
            if (worked === null) this.counts[`${name}MissingRows`] += 1;
            else {
                this.sum(name, worked.millionths);
                if (worked.derived) this.counts[`${name}DerivedRows`] += 1;
            }
        }
    }

    private sum(name: string, millionths: bigint): void {
        this.sums.set(name, (this.sums.get(name) ?? BigInt(0)) + millionths);
    }

    totals(): DatasetTotals {
        const total = (name: string) => {
            const sum = this.sums.get(name);
            return sum === undefined ? null : fromMillionths(sum);
        };
        return {
            rows: this.rows,
            firstOn: this.firstOn,
            lastOn: this.lastOn,
            quantityTotal: total('quantity'),
            amountTotal: total('amount'),
            costAmountTotal: total('costAmount'),
            valueTotal: total('value'),
            costValueTotal: total('cost'),
            ...this.counts,
        };
    }

    warnings(currency: string | null): DatasetWarning[] {
        const { valueDerivedRows, valueMissingRows, costDerivedRows, costMissingRows } = this.counts;
        const found: DatasetWarning[] = [];
        if (valueDerivedRows + costDerivedRows > 0) found.push('AMOUNTS_WORKED_OUT');
        if (valueMissingRows + costMissingRows > 0) found.push('VALUES_MISSING');
        if (currency === 'BGN' && this.lastOn !== null && this.lastOn >= LEV_ENDED_ON) found.push('LEV_AFTER_CHANGEOVER');
        for (const { column, numeric } of this.present) {
            // Every value is 0, as when a workbook's formulas were never calculated.
            if (numeric && !this.notZero.has(column) && this.blankCells[column]! < this.rows) found.push(`ZERO_COLUMN:${column}`);
        }
        return found;
    }
}

// ─── The load ───

async function load(run: Run): Promise<DatasetFailedCode | null> {
    const { ctx, kind, holder, source } = run;
    const dataset = await reread(run);
    let link = firstLink(dataset, kind);
    let read = 0;
    let changed = false;
    for await (const batch of inBatches(source, () => (changed = true))) {
        link = nextLink(link, batch);
        read += batch.length;
        const chainHash = link.toString('hex');
        if (changed || read > dataset.rowsTotal) return 'SOURCE_CHANGED';
        if (read <= dataset.rowsStored) {
            if (read === dataset.rowsStored && chainHash !== dataset.chainHash) return 'SOURCE_CHANGED';
            continue;
        }
        // The batches of a source that did not change meet the cursor exactly.
        if (read - batch.length < dataset.rowsStored) return 'SOURCE_CHANGED';
        await held(run, (db) => AuditDatasetRepository.storeBatch(db, ctx, { id: dataset.id, kind }, holder, batch, { rowsStored: read, chainHash }));
    }
    return !changed && read === dataset.rowsTotal && link.toString('hex') === dataset.checkedHash ? null : 'SOURCE_CHANGED';
}

async function reread(run: Run): Promise<ImportedDataset> {
    const dataset = await runInTenantContext(run.ctx, (db) => AuditDatasetRepository.getForImport(db, run.ctx, run.dataset.id));
    if (!dataset || dataset.status !== 'LOADING' || dataset.leaseHolder !== run.holder) throw new Stopped();
    return dataset;
}

// ─── The seal ───

async function seal(run: Run): Promise<DatasetFailedCode | null> {
    const { ctx, kind, holder } = run;
    try {
        return await runInTenantContext(
            ctx,
            async (db) => {
                const dataset = await AuditDatasetRepository.getForImport(db, ctx, run.dataset.id);
                if (!dataset || dataset.status !== 'LOADING' || dataset.leaseHolder !== holder) throw new Stopped();
                const stored = await AuditDatasetRepository.totalsStored(db, ctx, { id: dataset.id, kind });
                // The audit cannot end while the dataset is being completed.
                const audit = await AuditRepository.lockStatus(db, ctx, dataset.auditId);
                if (!audit || isAuditReadOnly(audit.status)) return 'AUDIT_CLOSED';
                const { chainHash } = dataset;
                if (chainHash === null || chainHash !== dataset.checkedHash || !sameTotals(stored, checkedTotals(dataset))) return 'DOES_NOT_ADD_UP';
                if (await AuditDatasetRepository.findSameContent(db, ctx, dataset, chainHash)) return 'SAME_AS_EXISTING';
                const warnings: string[] = [...dataset.warnings];
                if (await AuditDatasetRepository.hasSameFile(db, ctx, dataset)) warnings.push('SAME_FILE_ALREADY_IMPORTED' satisfies DatasetWarning);
                if (!(await AuditDatasetRepository.seal(db, ctx, dataset.id, holder, chainHash, warnings))) throw new Stopped();
                await record(run, db, 'AUDIT_DATASET_SEALED', 'dataset_sealed', {
                    ...stored,
                    contentHash: chainHash,
                    sourceFileSha256: dataset.sourceFileSha256,
                    warnings,
                });
                return null;
            },
            { timeout: DATASET_SEAL_TIMEOUT_MS },
        );
    } catch (err) {
        // Two imports of the same data met: the partial unique index let one through.
        if (['P2002', '23505'].includes(failureCode(err))) return 'SAME_AS_EXISTING';
        throw err;
    }
}

const canonical = (value: { toFixed(): string } | null) => (value === null ? null : fromMillionths(toMillionths(value.toFixed())));

function checkedTotals(dataset: ImportedDataset): DatasetTotals {
    return {
        rows: dataset.rowsTotal,
        firstOn: isoDay(dataset.firstOn),
        lastOn: isoDay(dataset.lastOn),
        quantityTotal: canonical(dataset.quantityTotal),
        amountTotal: canonical(dataset.amountTotal),
        costAmountTotal: canonical(dataset.costAmountTotal),
        valueTotal: canonical(dataset.valueTotal),
        costValueTotal: canonical(dataset.costValueTotal),
        valueDerivedRows: dataset.valueDerivedRows,
        valueMissingRows: dataset.valueMissingRows,
        costDerivedRows: dataset.costDerivedRows,
        costMissingRows: dataset.costMissingRows,
    };
}

function sameTotals(a: DatasetTotals, b: DatasetTotals): boolean {
    return (Object.keys(b) as (keyof DatasetTotals)[]).every((key) => a[key] === b[key]);
}

async function fail(run: Run, code: DatasetFailedCode): Promise<void> {
    const { ctx, dataset, holder, kind } = run;
    await held(run, async (db) => {
        if (!(await AuditDatasetRepository.fail(db, ctx, dataset.id, holder, code))) return false;
        await record(run, db, 'AUDIT_DATASET_FAILED', 'dataset_failed', { code });
        return true;
    });
    await clearDatasetLines(ctx.tenantId, { id: dataset.id, kind });
}

/** Ids, codes, counts and sums; never a name, a header or a cell. */
async function record(run: Run, db: Parameters<typeof logEvent>[0], action: string, event: string, facts: Record<string, unknown>): Promise<void> {
    await logEvent(db, run.ctx, {
        action,
        entityType: 'AuditDataset',
        entityId: run.dataset.id,
        detailsJson: { category: 'custom', event, auditId: run.dataset.auditId, datasetKind: run.kind, ...facts },
    });
}

// ─── Reading it back ───

/**
 * Whether a complete dataset still hashes to what was sealed, from its lines as
 * they are now. It reads every one of them.
 */
export async function verifyDataset(ctx: RequestContext, datasetId: string): Promise<{ matches: boolean; rows: number }> {
    const dataset = await runInTenantContext(ctx, (db) => AuditDatasetRepository.getForImport(db, ctx, datasetId));
    if (!dataset || dataset.status !== 'COMPLETE' || !isDatasetKind(dataset.datasetKind)) throw internal('Only a complete dataset can be verified.');
    const kind = dataset.datasetKind;
    let link = firstLink(dataset, kind);
    let rows = 0;
    let after = 0;
    for (;;) {
        // guardrail-allow: n+1 — one page of the lines a turn, because they do not fit in memory.
        const lines = await runInTenantContext(ctx, (db) => AuditDatasetRepository.linesAfter(db, ctx, { id: datasetId, kind }, after, DATASET_BATCH_ROWS));
        if (lines.length === 0) break;
        link = nextLink(link, lines);
        rows += lines.length;
        after = lines[lines.length - 1]!.lineNo;
    }
    return { matches: rows === dataset.rowsTotal && link.toString('hex') === dataset.contentHash, rows };
}
