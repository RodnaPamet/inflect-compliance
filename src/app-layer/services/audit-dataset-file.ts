/**
 * A STORED CLIENT FILE AS A DATASET SOURCE (Infleqt Audit 6b): its lines read as
 * the auditor said (`read-line.ts`), or why it is refused.
 *
 * Every pass reads the file once and holds its bytes to the hash recorded when
 * the client sent it, so what is imported is what was sent. A CSV file is read
 * from its store; a workbook is copied to disk once and read twice.
 *
 * What it throws names a code and a line, never what the file says.
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { assertTenantKey, getProviderByName, type StorageProviderType } from '@/lib/storage';
import { isDownloadAllowed } from '@/lib/storage/av-scan';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { openTabular, TABULAR_LIMITS, TabularRefusal, type TabularFile, type TabularRow, type TabularRows } from '@/lib/tabular';
import { csvRows } from '@/lib/tabular/csv';
import { DATASET_MAX_ROWS, DATASET_STORE_SILENT_MS, DATASET_XLSX_MAX_BYTES, DATASET_XLSX_SHARED_TEXT_MAX_BYTES } from '@/lib/audit-datasets/limits';
import { headersAgainst } from '@/lib/audit-datasets/header-suggestions';
import { columnNoOf, lineReader } from '@/lib/audit-datasets/read-line';
import { headerText, mappedOf, type DatasetDeclaration, type MappedColumn, type MappedField } from '@/lib/audit-datasets/reading';
import { placeOf, type DatasetWarning } from '@/lib/audit-datasets/refusals';
import { isDayAbove12, isSlashed } from '@/lib/audit-datasets/sample-reading';
import type { CanonicalLine } from '../repositories/AuditDatasetRepository';
import type { RequestContext } from '../types';
import { SourceFailed, SourceRefused, type DatasetSource, type LeftOutLine, type RefusedLine } from './audit-dataset-loader';

/** The record of the client's file: which store has it, and what it was when it came. */
export interface StoredClientFile {
    storageProvider: string | null;
    pathKey: string;
    sizeBytes: number;
    sha256: string;
}

export const DATASET_TABULAR_LIMITS = {
    ...TABULAR_LIMITS,
    maxRows: DATASET_MAX_ROWS,
    maxBytes: { ...TABULAR_LIMITS.maxBytes, xlsx: DATASET_XLSX_MAX_BYTES },
    maxSharedStringBytes: DATASET_XLSX_SHARED_TEXT_MAX_BYTES,
};

/** A bucket that stopped sending and kept the connection open: nothing else would ever end the wait. */
class StoreSilent extends Error {
    override name = 'StoreSilent';
}

/**
 * The bytes of a client's file. Only the wait for the store is timed, never what
 * the reader does with what it got.
 */
export async function* readClientFile(file: Pick<StoredClientFile, 'storageProvider' | 'pathKey'>, range?: { start: number; end: number }): AsyncGenerator<Uint8Array> {
    const stream = getProviderByName((file.storageProvider || 'local') as StorageProviderType).readStream(file.pathKey, range);
    // A read that is given up on may still fail, when nobody waits for it any more.
    stream.on('error', () => undefined);
    const chunks = stream[Symbol.asyncIterator]() as AsyncIterator<Uint8Array>;
    try {
        for (;;) {
            let timer: NodeJS.Timeout | undefined;
            const silent = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new StoreSilent()), DATASET_STORE_SILENT_MS)));
            const next = await Promise.race([chunks.next(), silent]).finally(() => clearTimeout(timer));
            if (next.done) return;
            yield next.value;
        }
    } finally {
        stream.destroy();
    }
}

/** The store says it has no such file. A store that does not answer is another matter: that is tried again. */
export function isFileGone(err: unknown): boolean {
    const { name, code } = err as { name?: unknown; code?: unknown };
    return name === 'NoSuchKey' || code === 'ENOENT';
}

export class DatasetFileSource implements DatasetSource {
    private workbook: TabularFile | null = null;
    private leftOut = { ABOVE: 0, BELOW: 0, PERIOD: 0 };
    private hidden = 0;
    private rounded: Record<string, number> = {};
    private days = new Map<MappedField, { own: number; texts: number; above12: boolean }>();
    readonly onSealed?: DatasetSource['onSealed'];
    readonly noLongerAllowed?: DatasetSource['noLongerAllowed'];
    /** The file's headers, once a pass has read them. */
    headers: string[] = [];

    constructor(
        private readonly file: StoredClientFile,
        private readonly declaration: DatasetDeclaration,
        private readonly sheetName: string | null,
        atTheSeal: Pick<DatasetSource, 'onSealed' | 'noLongerAllowed'> = {},
    ) {
        this.onSealed = atTheSeal.onSealed;
        this.noLongerAllowed = atTheSeal.noLongerAllowed;
    }

    async *lines(): AsyncGenerator<CanonicalLine | RefusedLine | LeftOutLine> {
        this.leftOut = { ABOVE: 0, BELOW: 0, PERIOD: 0 };
        this.hidden = 0;
        this.rounded = {};
        this.days = new Map(mappedOf(this.declaration.mapping, 'date').map((field) => [field, { own: 0, texts: 0, above12: false }]));
        const read = lineReader(this.declaration);
        let header = true;
        try {
            for await (const row of await this.rows()) {
                if (header) {
                    this.takeHeader(row.cells);
                    header = false;
                    continue;
                }
                const line = read(row);
                if ('leftOut' in line) {
                    this.leftOut[line.leftOut] += 1;
                    yield { lineNo: row.line, leftOut: true };
                    continue;
                }
                if (row.hidden) this.hidden += 1;
                if ('refusals' in line) {
                    yield { lineNo: row.line, refusals: line.refusals };
                    continue;
                }
                for (const column of line.rounded) this.rounded[column] = (this.rounded[column] ?? 0) + 1;
                this.countDays(row);
                yield { lineNo: row.line, values: line.values };
            }
            if (this.daysMayBeSwapped()) throw new SourceRefused('DAYS_MAY_BE_SWAPPED');
        } catch (err) {
            throw asOfTheSource(err);
        }
    }

    private countDays({ types, cells }: TabularRow): void {
        if (!types) return;
        for (const [field, days] of this.days) {
            const at = this.declaration.mapping[field]!.column - 1;
            if (types[at] === 'text') days.texts += 1;
            else if (types[at] === 'day') {
                days.own += 1;
                days.above12 ||= isDayAbove12(cells[at]!);
            }
        }
    }

    private daysMayBeSwapped(): boolean {
        const { dayFormat, daysConfirmed } = this.declaration.reading;
        return !daysConfirmed && isSlashed(dayFormat) && [...this.days.values()].some(({ own, texts, above12 }) => own > 0 && texts > 0 && !above12);
    }

    seen() {
        const { mapping, currency, vatBasis } = this.declaration;
        const against = headersAgainst(mapping, { currency, vatBasis });
        const warnings: DatasetWarning[] = [
            ...against.currency.map((field) => `HEADER_SAYS_OTHER_CURRENCY:${field}` as const),
            ...against.vatBasis.map((field) => `HEADER_SAYS_OTHER_VAT:${field}` as const),
            ...[...this.days].flatMap(([field, { own, texts }]) => (own > 0 && texts > 0 ? [`DAYS_OF_TWO_KINDS:${field}:${own}:${texts}` as const] : [])),
        ];
        if (this.hidden > 0) warnings.push(`HIDDEN_ROWS:${this.hidden}`);
        if (this.declaration.reading.csv?.encoding.startsWith('windows-')) warnings.push('ENCODING_GUESSED');
        return { leftOutAbove: this.leftOut.ABOVE, leftOutBelow: this.leftOut.BELOW, leftOutOfPeriod: this.leftOut.PERIOD, roundedCells: this.rounded, warnings };
    }

    columnNoOf(field: string): number | null {
        return columnNoOf(this.declaration, field);
    }

    async close(): Promise<void> {
        await this.workbook?.close();
        this.workbook = null;
    }

    private async rows(): Promise<TabularRows> {
        const { csv, headerLine } = this.declaration.reading;
        const bytes = this.file.sizeBytes;
        if (csv) {
            const shape = { ...csv, encodingCertain: true, delimiterCertain: true, bytes };
            return csvRows(async () => this.whole(), shape, { headerLine }, DATASET_TABULAR_LIMITS);
        }
        this.workbook ??= await openTabular(() => this.whole(), { bytes, limits: DATASET_TABULAR_LIMITS });
        // It was a workbook when its columns were mapped.
        if (this.workbook.kind !== 'xlsx') throw new SourceFailed('SOURCE_CHANGED');
        return this.workbook.rows({ headerLine, sheet: this.sheetName ?? undefined });
    }

    /** The file's bytes, which must hash to what its record says. */
    private async *whole(): AsyncGenerator<Uint8Array> {
        const hash = createHash('sha256');
        for await (const chunk of readClientFile(this.file)) {
            hash.update(chunk);
            yield chunk;
        }
        if (hash.digest('hex') !== this.file.sha256) throw new SourceFailed('SOURCE_CHANGED');
    }

    private takeHeader(cells: readonly string[]): void {
        // Copied: a cell keeps the piece of the file it came from in memory.
        this.headers = cells.map((cell) => Buffer.from(headerText(cell)).toString());
        const mapped: MappedColumn[] = Object.values(this.declaration.mapping);
        if (mapped.some(({ column, header }) => this.headers[column - 1] !== header)) throw new SourceRefused('HEADER_CHANGED');
    }
}

/** What stops a pass, as the loader knows it. Anything else (a store that is away) is thrown on, and the import is tried again. */
function asOfTheSource(err: unknown): unknown {
    if (err instanceof TabularRefusal) {
        // Not the size it was recorded with.
        if (err.code === 'TABULAR_FILE_INCOMPLETE') return new SourceFailed('SOURCE_CHANGED');
        return err.code === 'TABULAR_NO_ROWS' ? new SourceRefused('NO_ROWS') : new SourceRefused(err.code, placeOf(err.code, err.detail));
    }
    return isFileGone(err) ? new SourceFailed('SOURCE_FILE_GONE') : err;
}

// ─── Which file ───

const CLIENT_ITEM_SELECT = {
    id: true,
    requestId: true,
    promotedAt: true,
    fileRecord: { select: { originalName: true, storageProvider: true, pathKey: true, sizeBytes: true, sha256: true, status: true, scanStatus: true } },
    request: { select: { status: true, auditId: true, number: true, title: true, audit: { select: { title: true, status: true, deletedAt: true } } } },
} as const satisfies Prisma.AuditEvidenceRequestClientItemSelect;
export type ClientItem = Prisma.AuditEvidenceRequestClientItemGetPayload<{ select: typeof CLIENT_ITEM_SELECT }>;

export async function readClientItem(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, itemId: string): Promise<ClientItem | null> {
    return db.auditEvidenceRequestClientItem.findFirst({ where: { id: itemId, tenantId: ctx.tenantId, kind: 'FILE' }, select: CLIENT_ITEM_SELECT });
}

/** The files of an audit's accepted requests, the newest first. */
export async function listClientFiles(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, auditId: string, take: number) {
    const items = await db.auditEvidenceRequestClientItem.findMany({
        where: { tenantId: ctx.tenantId, kind: 'FILE', promotedAt: { not: null }, fileRecord: { status: 'STORED' }, request: { auditId, status: 'ACCEPTED', audit: { deletedAt: null } } },
        orderBy: [{ promotedAt: 'desc' }, { id: 'desc' }],
        take,
        select: { id: true, promotedAt: true, fileRecord: { select: { originalName: true, sizeBytes: true, sha256: true } }, request: { select: { id: true, number: true, title: true } } },
    });
    return items.map(({ id, promotedAt, fileRecord, request }) => ({
        itemId: id, name: fileRecord!.originalName, bytes: fileRecord!.sizeBytes, sha256: fileRecord!.sha256, promotedAt: promotedAt!, request,
    }));
}

/** Why a client's file is not one to import now, or its record. Asked at the preview, at the start and again when the job runs. */
export function importableFile(ctx: Pick<RequestContext, 'tenantId'>, item: ClientItem | null): { file: StoredClientFile & { name: string } } | { code: 'AUDIT_CLOSED' | 'REQUEST_NOT_ACCEPTED' | 'SOURCE_FILE_GONE' } {
    if (!item) return { code: 'SOURCE_FILE_GONE' };
    const { audit, status } = item.request;
    if (audit.deletedAt !== null || isAuditReadOnly(audit.status)) return { code: 'AUDIT_CLOSED' };
    // The acceptance is what put the client's file into the audit's evidence.
    if (status !== 'ACCEPTED' || item.promotedAt === null) return { code: 'REQUEST_NOT_ACCEPTED' };
    const record = item.fileRecord;
    if (!record || record.status !== 'STORED' || !isDownloadAllowed(record.scanStatus)) return { code: 'SOURCE_FILE_GONE' };
    assertTenantKey(record.pathKey, ctx.tenantId);
    return { file: { name: record.originalName, storageProvider: record.storageProvider, pathKey: record.pathKey, sizeBytes: record.sizeBytes, sha256: record.sha256 } };
}
