/**
 * CANONICAL LINES IN, A SEALED DATASET OUT (Infleqt Audit 6a). It knows nothing of
 * files: a file and, later, a connector give it the same lines, and their
 * datasets cannot be told apart.
 *
 * The source is read twice, by one loop that judges every line both times.
 * CHECKING adds up and hashes, and stores nothing; one bad line refuses the
 * whole. LOADING stores each batch with the cursor that says it is there. The
 * seal adds up what the table holds and compares.
 *
 * STARTING AGAIN IS A REPLAY. A run that finds lines stored reads from the start,
 * stores nothing up to the cursor, and must reach the same hash and the same line
 * number there. It never trusts a position.
 *
 * IT KEEPS A PACE, and it can be asked to stop between two batches: at the quiet
 * hours, or when the worker is replaced. What is stored stays, and the next run
 * goes on from it.
 *
 * NO CLIENT VALUE LEAVES IT. A database error quotes the row it refused, so an
 * error becomes its code before it is thrown again.
 */
import { createHash } from 'node:crypto';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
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
    isGivenRight,
    lineProblems,
    lineValue,
    toMillionths,
    type DatasetKind,
    type DatasetPeriod,
} from '@/lib/audit-datasets/kinds';
import {
    DATASET_BATCH_EVERY_MS,
    DATASET_BATCH_ROWS,
    DATASET_CELL_TEXT_MAX,
    DATASET_PROGRESS_MS,
    DATASET_REFUSALS_LISTED,
    DATASET_SEAL_TIMEOUT_MS,
} from '@/lib/audit-datasets/limits';
import { withPlace, type DatasetFailedCode, type DatasetRefusedCode, type DatasetWarning, type RowRefusalCode } from '@/lib/audit-datasets/refusals';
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
import { measureEnd, tellImporter } from './audit-dataset-end';
import { pausedUntil } from './audit-dataset-pause';
import { noRoomFor } from './audit-dataset-room';

/** A line the source could not read, with every reason it found. */
export interface RefusedLine {
    lineNo: number;
    refusals: ReadonlyArray<{ columnNo: number | null; fieldKey: string | null; code: RowRefusalCode; cellText: string | null }>;
}

/** A line the auditor left out. It is only counted as read: a long stretch of them would otherwise look like silence. */
export interface LeftOutLine {
    lineNo: number;
    leftOut: true;
}

export interface DatasetSource {
    /** The lines from the start, in the file's order. Asked once per pass. */
    lines(): AsyncIterable<CanonicalLine | RefusedLine | LeftOutLine>;
    /** What the last pass saw beside them; asked when it has ended. */
    seen(): { leftOutAbove: number; leftOutBelow: number; leftOutOfPeriod: number; roundedCells: Record<string, number>; warnings?: DatasetWarning[] };
    /** The column of the client's file a field comes from, for the list of refused lines. */
    columnNoOf?(field: string): number | null;
    /** Why this import may not be completed any more, asked once more in the transaction that seals it. */
    noLongerAllowed?(db: PrismaTx): Promise<DatasetFailedCode | null>;
    /** What the source remembers of an import that worked, in the transaction that seals it. */
    onSealed?(db: PrismaTx): Promise<void>;
}

/** Thrown by a source: what it reads is not acceptable as a whole. While loading it means the source changed. */
export class SourceRefused extends Error {
    override name = 'SourceRefused';
    constructor(
        readonly code: DatasetRefusedCode,
        /** As `withPlace` keeps it. */
        readonly place?: number,
    ) {
        super(code);
    }
}

/** Thrown by a source: it cannot be read any more, and that is not the file's fault. */
export class SourceFailed extends Error {
    override name = 'SourceFailed';
    constructor(readonly code: DatasetFailedCode) {
        super(code);
    }
}

/** `STOPPED`: another run holds it, or somebody cancelled it. Nothing more was written. */
export type LoadOutcome =
    | { status: 'COMPLETE' }
    | { status: 'REFUSED'; code: DatasetRefusedCode }
    | { status: 'FAILED'; code: DatasetFailedCode }
    | { status: 'STOPPED' }
    /** It stopped where it can go on from, and may do so then. */
    | { status: 'PAUSED'; until: Date };

/** The run lost its dataset. Internal: it never leaves this file. */
class Stopped extends Error {}

/** It is time to stop for a while. Internal too. */
class Paused extends Error {
    constructor(readonly until: Date) {
        super();
    }
}

/** The source gave what no source may: our fault while checking, a changed source while loading. */
class SourceError extends Error {
    override name = 'SourceError';
}

interface Run {
    ctx: RequestContext;
    dataset: ImportedDataset;
    kind: DatasetKind;
    holder: string;
    source: DatasetSource;
}

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const sha256 = (...parts: (string | Buffer)[]) => parts.reduce((hash, part) => hash.update(part), createHash('sha256')).digest();

const periodOf = (dataset: ImportedDataset): DatasetPeriod => ({ start: isoDay(dataset.periodStart), end: isoDay(dataset.periodEnd)! });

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
 * Import a dataset this run holds (`AuditDatasetRepository.takeTurn`): from its
 * start, or on from where another run stopped.
 */
export async function loadDataset(ctx: RequestContext, datasetId: string, holder: string, source: DatasetSource): Promise<LoadOutcome> {
    try {
        const dataset = await runInTenantContext(ctx, (db) => AuditDatasetRepository.getForImport(db, ctx, datasetId));
        if (!dataset || dataset.leaseHolder !== holder) return { status: 'STOPPED' };
        const kind = dataset.datasetKind;
        if (!isDatasetKind(kind) || !columnsFitKind(kind, dataset.presentColumns)) throw internal('A dataset names columns its kind does not have.');
        return await readTwice({ ctx, dataset, kind, holder, source });
    } catch (err) {
        if (err instanceof Stopped) return { status: 'STOPPED' };
        if (err instanceof Paused) return { status: 'PAUSED', until: err.until };
        throw internal(`A dataset import stopped (${failureCode(err)}).`);
    }
}

async function readTwice(run: Run): Promise<LoadOutcome> {
    try {
        const { status } = run.dataset;
        if (status === 'QUEUED' || status === 'CHECKING') {
            const refused = await check(run);
            if (refused) return { status: 'REFUSED', code: refused };
        } else if (status !== 'LOADING') {
            return { status: 'STOPPED' };
        }
        // As it is stored now: the check has just written what it found.
        run.dataset = await reread(run);
        const { rowsTotal, rowsStored } = run.dataset;
        const noRoom = rowsTotal > rowsStored ? await runInTenantContext(run.ctx, (db) => noRoomFor(db, run.ctx, rowsTotal - rowsStored)) : null;
        // What this import stored itself is among the rows of its own file, which are named beside it.
        if (noRoom) return await fail(run, noRoom.code, noRoom.held === undefined ? undefined : noRoom.held - rowsStored);
        const failed = (await load(run)) ?? (await seal(run));
        if (failed) return await fail(run, failed);
        measureEnd(run.dataset, 'COMPLETE', run.dataset.rowsTotal);
        return { status: 'COMPLETE' };
    } catch (err) {
        if (err instanceof SourceFailed) return await fail(run, err.code);
        throw err;
    }
}

/** A write that names the holder and found nothing means the run is over. */
async function held(run: Run, write: Parameters<typeof runInTenantContext<boolean>>[1]): Promise<void> {
    if (!(await runInTenantContext(run.ctx, write))) throw new Stopped();
}

// ─── Reading ───

/**
 * One pass over the source: its good lines in batches, its bad ones to
 * `onRefused` in the order they come. Every line counts for the lease, for the
 * event loop's turn and for a stop, those left out too, so a pass that yields
 * nothing keeps them as well.
 */
async function* inBatches(run: Run, onRefused: (line: RefusedLine) => void): AsyncGenerator<CanonicalLine[]> {
    const { ctx, dataset, kind, holder, source } = run;
    const period = periodOf(dataset);
    let batch: CanonicalLine[] = [];
    let last = 0;
    let read = 0;
    let renewed = Date.now();
    for await (const line of source.lines()) {
        // The line number is the table's key and the order of the hash.
        if (!Number.isInteger(line.lineNo) || line.lineNo <= last) throw new SourceError('A dataset source gave its lines out of order.');
        last = line.lineNo;
        read += 1;
        if ('refusals' in line) {
            onRefused(line);
        } else if (!('leftOut' in line)) {
            if (!isGivenRight(kind, dataset.presentColumns, line.values)) throw new SourceError('A dataset source gave a line that is not as its kind asks.');
            const problems = lineProblems(kind, line.values, period);
            if (problems.length > 0) {
                const { columns } = DATASET_KIND_SPECS[kind];
                onRefused({
                    lineNo: line.lineNo,
                    refusals: problems.map(({ column, code }) => ({ columnNo: source.columnNoOf?.(column) ?? null, fieldKey: column, code, cellText: line.values[columns.indexOf(column)] ?? null })),
                });
            } else {
                batch.push(line);
            }
        }
        if (batch.length === DATASET_BATCH_ROWS) {
            yield batch;
            batch = [];
        }
        if (read % DATASET_BATCH_ROWS === 0) {
            const until = pausedUntil();
            if (until) throw new Paused(until);
            await new Promise((resolve) => setImmediate(resolve));
        }
        if (Date.now() - renewed >= DATASET_PROGRESS_MS) {
            const rowsRead = read;
            await held(run, (db) => AuditDatasetRepository.renewLease(db, ctx, dataset.id, holder, rowsRead));
            renewed = Date.now();
        }
    }
    if (batch.length > 0) yield batch;
}

// ─── The check ───

async function check(run: Run): Promise<DatasetRefusedCode | null> {
    const { ctx, dataset, kind, holder, source } = run;
    if (dataset.status === 'QUEUED') {
        await held(run, (db) => AuditDatasetRepository.startChecking(db, ctx, dataset.id, holder));
        dataset.startedAt = new Date();
    }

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
            // Postgres keeps no NUL, and one in the list would stop the import for good.
            // Copied: a piece of a cell keeps the piece of the file it came from in memory.
            const shown = cellText && Buffer.from(cellText.slice(0, DATASET_CELL_TEXT_MAX)).toString().replaceAll('\u0000', '\ufffd');
            listed.push({ lineNo: line.lineNo, columnNo, fieldKey, refusalCode: code, cellText: shown });
        }
    };

    const sums = new Sums(kind, dataset.presentColumns);
    let link = firstLink(dataset, kind);
    let ofTheFile: SourceRefused | null = null;
    try {
        for await (const batch of inBatches(run, onRefused)) {
            for (const line of batch) sums.add(line.values);
            link = nextLink(link, batch);
        }
    } catch (err) {
        if (!(err instanceof SourceRefused)) throw err;
        ofTheFile = err;
    }

    const { roundedCells, warnings: seenWarnings = [], ...leftOut } = source.seen();
    const checkedHash = link.toString('hex');
    const refuse = async (code: DatasetRefusedCode, place?: number | string) => {
        // A file that is refused as a whole was not read to its end, so its list would not be complete.
        const whole = ofTheFile === null;
        const stored = withPlace(code, place);
        const found = { rowsChecked: sums.rows + refusedRows, refusedRows: whole ? refusedRows : 0, ...leftOut };
        await held(run, async (db) => {
            if (!(await AuditDatasetRepository.refuse(db, ctx, dataset.id, holder, stored, found, whole ? listed : []))) return false;
            await record(run, db, 'AUDIT_DATASET_REFUSED', 'dataset_refused', { code, rowsChecked: found.rowsChecked, refusedRows: found.refusedRows });
            await tellImporter(db, ctx, dataset, 'REFUSED');
            return true;
        });
        measureEnd(dataset, 'REFUSED', 0, stored);
        return code;
    };
    if (ofTheFile) return refuse(ofTheFile.code, ofTheFile.place);
    if (refusedRows > 0) return refuse('HAS_REFUSED_ROWS');
    if (sums.rows === 0) return refuse('NO_ROWS');
    const same = await runInTenantContext(ctx, (db) => AuditDatasetRepository.findSameContent(db, ctx, dataset, checkedHash));
    if (same) return refuse('SAME_AS_EXISTING', same.id);

    const totals = sums.totals();
    const warnings = [...seenWarnings, ...sums.warnings(dataset.currency)];
    if (Object.values(roundedCells).some((cells) => cells > 0)) warnings.push('VALUES_ROUNDED');
    if (leftOut.leftOutAbove + leftOut.leftOutBelow + leftOut.leftOutOfPeriod > 0) warnings.push('ROWS_LEFT_OUT');
    await held(run, (db) =>
        AuditDatasetRepository.startLoading(db, ctx, dataset.id, holder, { totals, checkedHash, ...leftOut, blankCells: sums.blankCells, roundedCells, warnings }),
    );
    return null;
}

const LEV_ENDED_ON = '2026-01-01';
const ZERO = BigInt(0);
const TWO = BigInt(2);
/** Two amounts under 5 cents apart are as good as one. */
const NEAR = BigInt(50_000);

/** Whether an amount is not its quantity times its price, by far: a discount is seldom over a half, and a gift is 0. */
function isFar(amount: bigint, worked: bigint | undefined): boolean {
    if (worked === undefined) return false;
    const [a, b] = [amount, worked].map((value) => (value < ZERO ? -value : value)) as [bigint, bigint];
    const [small, large] = a < b ? [a, b] : [b, a];
    return small !== ZERO && large - small > NEAR && large > small * TWO;
}

/** What the check adds up, in whole millionths, exactly. */
class Sums {
    rows = 0;
    readonly blankCells: Record<string, number> = {};
    private readonly at = new Map<string, number>();
    private readonly present: ReadonlyArray<{ column: string; at: number; numeric: boolean }>;
    private readonly notZero = new Set<string>();
    private readonly sums = new Map<string, bigint>();
    private firstOn: string | null = null;
    private lastOn: string | null = null;
    /** The last day a line speaks of, a price's first one too. */
    private lastDay: string | null = null;
    private signsDiffer = 0;
    private farFromPrice = 0;
    /** The last line's quantity and amounts: a total stands under what it is the sum of. */
    private last = new Map<string, bigint>();
    private readonly went = { IN: { above: 0, below: 0 }, OUT: { above: 0, below: 0 } };
    private readonly counts = { valueDerivedRows: 0, valueMissingRows: 0, costDerivedRows: 0, costMissingRows: 0 };

    constructor(
        private readonly kind: DatasetKind,
        presentColumns: readonly string[],
    ) {
        const { columns } = DATASET_KIND_SPECS[kind];
        columns.forEach((column, i) => this.at.set(column, i));
        this.present = columns.flatMap((column, i) => (presentColumns.includes(column) ? [{ column, at: i, numeric: columnTypeOf(column) === 'numeric' }] : []));
        for (const { column } of this.present) this.blankCells[column] = 0;
    }

    add(values: readonly (string | null)[]): void {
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
        const speaksOf = day ?? cell('validFrom');
        if (speaksOf !== null && (this.lastDay === null || speaksOf > this.lastDay)) this.lastDay = speaksOf;
        this.last = new Map();
        for (const column of ['quantity', 'amount', 'costAmount']) {
            const value = cell(column);
            if (value === null) continue;
            const millionths = toMillionths(value);
            this.sum(column, millionths);
            this.last.set(column, millionths);
        }
        const flow = cell('flow');
        const quantity = this.last.get('quantity') ?? ZERO;
        if ((flow === 'IN' || flow === 'OUT') && quantity !== ZERO) this.went[flow][quantity > ZERO ? 'above' : 'below'] += 1;
        // A real correction can look like each of these, so it is said and not refused.
        const against = (column: string) => (this.last.get(column) ?? ZERO) * quantity < ZERO;
        if (against('amount') || against('costAmount')) this.signsDiffer += 1;
        const { value, costValue } = DATASET_KIND_SPECS[this.kind];
        let far = false;
        for (const [name, term] of [['value', value], ['cost', costValue]] as const) {
            if (term === null) continue;
            const amount = this.last.get(term.amount);
            if (amount !== undefined) far ||= isFar(amount, lineValue(null, cell('quantity'), cell(term.price))?.millionths);
            const worked = lineValue(cell(term.amount), cell('quantity'), cell(term.price));
            if (worked === null) this.counts[`${name}MissingRows`] += 1;
            else {
                this.sum(name, worked.millionths);
                if (worked.derived) this.counts[`${name}DerivedRows`] += 1;
            }
        }
        if (far) this.farFromPrice += 1;
    }

    private sum(name: string, millionths: bigint): void {
        this.sums.set(name, (this.sums.get(name) ?? ZERO) + millionths);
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
        // A file with no column for it at all has no value to miss: the page says that the column is absent.
        const { value, costValue } = DATASET_KIND_SPECS[this.kind];
        const has = (term: typeof value) => term !== null && this.present.some(({ column }) => column === term.amount || column === term.price);
        if ((has(value) && valueMissingRows > 0) || (has(costValue) && costMissingRows > 0)) found.push('VALUES_MISSING');
        if (this.signsDiffer > 0) found.push(`AMOUNT_SIGN_DIFFERS:${this.signsDiffer}`);
        if (this.farFromPrice > 0) found.push(`AMOUNT_FAR_FROM_PRICE:${this.farFromPrice}`);
        const { IN, OUT } = this.went;
        if (OUT.above > OUT.below) found.push(`OUT_ABOVE_ZERO:${OUT.above}`);
        if (IN.below > IN.above) found.push(`IN_BELOW_ZERO:${IN.below}`);
        // Of two lines with one figure nobody would say that one is the sum of the other.
        const summed = this.rows < 3 ? undefined : [...this.last].find(([column, last]) => last !== ZERO && this.sums.get(column) === last * TWO)?.[0];
        if (summed) found.push(`LAST_ROW_IS_THE_SUM:${summed}`);
        if (currency === 'BGN' && this.lastDay !== null && this.lastDay >= LEV_ENDED_ON) found.push('LEV_AFTER_CHANGEOVER');
        for (const { column, numeric } of this.present) {
            // Every value is 0, as when a workbook's formulas were never calculated.
            if (numeric && !this.notZero.has(column) && this.blankCells[column]! < this.rows) found.push(`ZERO_COLUMN:${column}`);
        }
        return found;
    }
}

// ─── The load ───

async function load(run: Run): Promise<DatasetFailedCode | null> {
    try {
        return await storeLines(run);
    } catch (err) {
        // The check read this source to its end, so it is not what it was.
        if (err instanceof SourceError || err instanceof SourceRefused) return 'SOURCE_CHANGED';
        throw err;
    }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function storeLines(run: Run): Promise<DatasetFailedCode | null> {
    const { ctx, dataset, kind, holder } = run;
    const lastStored = dataset.rowsStored > 0 ? await runInTenantContext(ctx, (db) => AuditDatasetRepository.lastLineStored(db, ctx, { id: dataset.id, kind })) : null;
    let link = firstLink(dataset, kind);
    let read = 0;
    let changed = false;
    let startedAt = -Infinity;
    for await (const batch of inBatches(run, () => (changed = true))) {
        link = nextLink(link, batch);
        read += batch.length;
        const chainHash = link.toString('hex');
        if (changed || read > dataset.rowsTotal) return 'SOURCE_CHANGED';
        if (read <= dataset.rowsStored) {
            // The line number is not in the hash. Another one here would put later lines among the stored ones.
            if (read === dataset.rowsStored && (chainHash !== dataset.chainHash || batch[batch.length - 1]!.lineNo !== lastStored)) return 'SOURCE_CHANGED';
            continue;
        }
        // The batches of a source that did not change meet the cursor exactly.
        if (read - batch.length < dataset.rowsStored) return 'SOURCE_CHANGED';
        // From the start of the last batch, and nothing is caught up.
        for (let early; (early = startedAt + DATASET_BATCH_EVERY_MS - performance.now()) > 0; ) await wait(Math.ceil(early));
        await held(run, (db) => {
            startedAt = performance.now();
            return AuditDatasetRepository.storeBatch(db, ctx, { id: dataset.id, kind }, holder, batch, { rowsStored: read, chainHash });
        });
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
                // First, so that no line is added after they are added up.
                if (!(await AuditDatasetRepository.lockForSeal(db, ctx, run.dataset.id, holder))) throw new Stopped();
                const dataset = await AuditDatasetRepository.getForImport(db, ctx, run.dataset.id);
                if (!dataset) throw new Stopped();
                const stored = await AuditDatasetRepository.totalsStored(db, ctx, { id: dataset.id, kind });
                // The audit cannot end while the dataset is being completed.
                const audit = await AuditRepository.lockStatus(db, ctx, dataset.auditId);
                if (!audit || isAuditReadOnly(audit.status)) return 'AUDIT_CLOSED';
                // The rest it began on may have changed while the lines were stored.
                const refused = await run.source.noLongerAllowed?.(db);
                if (refused) return refused;
                const { chainHash } = dataset;
                if (chainHash === null || chainHash !== dataset.checkedHash || !sameTotals(stored, checkedTotals(dataset))) return 'DOES_NOT_ADD_UP';
                if (await AuditDatasetRepository.findSameContent(db, ctx, dataset, chainHash)) return 'SAME_AS_EXISTING';
                const warnings: string[] = [...dataset.warnings];
                if (await AuditDatasetRepository.hasSameFile(db, ctx, dataset)) warnings.push('SAME_FILE_ALREADY_IMPORTED' satisfies DatasetWarning);
                if (!(await AuditDatasetRepository.seal(db, ctx, dataset.id, holder, chainHash, warnings))) throw new Stopped();
                await run.source.onSealed?.(db);
                await record(run, db, 'AUDIT_DATASET_SEALED', 'dataset_sealed', {
                    ...stored,
                    contentHash: chainHash,
                    sourceFileSha256: dataset.sourceFileSha256,
                    warnings,
                });
                await tellImporter(db, ctx, dataset, 'COMPLETE');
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

async function fail({ ctx, dataset, holder, kind }: Run, code: DatasetFailedCode, held?: number): Promise<LoadOutcome> {
    if (!(await failDataset(ctx, { ...dataset, datasetKind: kind }, holder, code, held))) throw new Stopped();
    return { status: 'FAILED', code };
}

/** End an import this run holds, for a reason that is not the file's, and clear what it stored. False when the run lost it. */
export async function failDataset(ctx: RequestContext, dataset: ImportedDataset & { datasetKind: DatasetKind }, holder: string, code: DatasetFailedCode, held?: number): Promise<boolean> {
    const { id, auditId, datasetKind: kind } = dataset;
    const ended = await runInTenantContext(ctx, async (db) => {
        // One that never began ends as one whose check failed.
        await AuditDatasetRepository.startChecking(db, ctx, id, holder);
        if (!(await AuditDatasetRepository.fail(db, ctx, id, holder, withPlace(code, held)))) return false;
        await recordEvent(ctx, db, { id, auditId, kind }, 'AUDIT_DATASET_FAILED', 'dataset_failed', { code });
        await tellImporter(db, ctx, dataset, 'FAILED');
        return true;
    });
    if (!ended) return false;
    measureEnd(dataset, 'FAILED', 0, code);
    await clearDatasetLines(ctx.tenantId, { id, kind });
    return true;
}

/** Ids, codes, counts and sums; never a name, a header or a cell. */
async function recordEvent(
    ctx: RequestContext,
    db: PrismaTx,
    dataset: { id: string; auditId: string; kind: DatasetKind },
    action: string,
    event: string,
    facts: Record<string, unknown>,
): Promise<void> {
    await logEvent(db, ctx, {
        action,
        entityType: 'AuditDataset',
        entityId: dataset.id,
        detailsJson: { category: 'custom', event, auditId: dataset.auditId, datasetKind: dataset.kind, ...facts },
    });
}

const record = ({ ctx, dataset, kind }: Run, db: PrismaTx, action: string, event: string, facts: Record<string, unknown>) =>
    recordEvent(ctx, db, { id: dataset.id, auditId: dataset.auditId, kind }, action, event, facts);

// ─── Reading it back ───

/**
 * Whether a complete dataset still hashes to what was sealed, from its lines as
 * they are now. It reads every one of them.
 */
export async function verifyDataset(ctx: RequestContext, datasetId: string): Promise<{ matches: boolean; rows: number }> {
    const dataset = await runInTenantContext(ctx, (db) => AuditDatasetRepository.getForImport(db, ctx, datasetId));
    if (!dataset || dataset.status !== 'COMPLETE' || dataset.linesRemovedAt !== null || !isDatasetKind(dataset.datasetKind)) throw internal('Only a complete dataset with its lines can be verified.');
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
