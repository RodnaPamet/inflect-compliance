/**
 * IMPORTING A CLIENT'S FILE INTO AN AUDIT (Infleqt Audit 6b): which files there
 * are, what is in one, the start, and what was refused of it. The import is a
 * job (`services/audit-dataset-run.ts`); what it made is `usecases/audit-datasets.ts`'s.
 *
 *   - Only a file a client sent on a request the firm accepted is imported. The
 *     acceptance is what made it evidence.
 *   - One refused line stops the import. The list of them holds the client's own
 *     cells, so reading it asks for what downloading the file asks for.
 *   - Everything the start asks, the job asks again when it runs.
 *
 * Audit edition only (roadmap rule 3).
 */
import type { Prisma } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { TabularRefusal } from '@/lib/tabular';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { carryOver, fillIn, moneyHints, suggestMapping } from '@/lib/audit-datasets/header-suggestions';
import { DATASET_KINDS, isDatasetKind, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { DATASET_IMPORTS_AT_ONCE, DATASET_LINES_PAGE, DATASET_REFUSALS_LISTED, DATASET_SOURCES_SHOWN, DATASETS_PER_AUDIT, PREVIEW_LINES, REFUSED_TYPES_SHOWN } from '@/lib/audit-datasets/limits';
import { declarationProblem, hasMoney, presentColumnsOf, type DatasetDeclaration, type DatasetMapping } from '@/lib/audit-datasets/reading';
import { splitPlace, type RowRefusalCode } from '@/lib/audit-datasets/refusals';
import { columnFacts, proposeReading, type ColumnFacts, type ProposedReading } from '@/lib/audit-datasets/sample-reading';
import { assertCanImportDatasets } from '../policies/audit-dataset.policies';
import { AuditDatasetRepository, type SavedMapping, type StoredRefusal, type ViewedDataset } from '../repositories/AuditDatasetRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import { SavedReadingSchema, StoredMappingSchema, StoredReadingSchema, type AuditDatasetPreviewInput, type AuditDatasetStartInput } from '../schemas/audit-dataset.schemas';
import { importableFile, isFileGone, listClientFiles, readClientItem, type ClientItem, type StoredClientFile } from '../services/audit-dataset-file';
import { csvShapeOf, previewFile, type PreviewedFile } from '../services/audit-dataset-preview';
import { headerKeyOf } from '../services/audit-dataset-run';
import { askToImport } from '../services/audit-dataset-sweep';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

// ─── The files there are ───

export interface DatasetSourceView {
    itemId: string;
    name: string;
    bytes: number;
    promotedAt: string;
    request: { id: string; number: number; title: string };
    /** The complete datasets of this audit made from the same bytes. */
    imported: { id: string; datasetKind: string; label: string }[];
}

/** The files the client sent on the audit's accepted requests, newest first. `cut` says that there are more. */
export async function listImportSources(ctx: RequestContext, query: { auditId: string }): Promise<{ sources: DatasetSourceView[]; cut: boolean; closed: boolean }> {
    assertCanImportDatasets(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        // Its files cannot be imported, so none is offered.
        const audit = await db.audit.findFirst({ where: { id: query.auditId, tenantId: ctx.tenantId, deletedAt: null }, select: { status: true } });
        if (audit && isAuditReadOnly(audit.status)) return { sources: [], cut: false, closed: true };
        const found = await listClientFiles(db, ctx, query.auditId, DATASET_SOURCES_SHOWN + 1);
        const shown = found.slice(0, DATASET_SOURCES_SHOWN);
        const made = await AuditDatasetRepository.listCompleteOfFiles(db, ctx, query.auditId, shown.map(({ sha256 }) => sha256));
        return {
            sources: shown.map(({ sha256, promotedAt, ...source }) => ({
                ...source,
                promotedAt: promotedAt.toISOString(),
                imported: made.flatMap(({ sourceFileSha256, ...dataset }) => (sourceFileSha256 === sha256 ? [dataset] : [])),
            })),
            cut: found.length > shown.length,
            closed: false,
        };
    });
}

/** The client's file, or a refusal that says why it is not one to import. */
function fileToImport(ctx: RequestContext, item: Awaited<ReturnType<typeof readClientItem>>): StoredClientFile & { name: string } {
    if (!item) throw notFound('Client file not found');
    const found = importableFile(ctx, item);
    if ('file' in found) return found.file;
    switch (found.code) {
        case 'AUDIT_CLOSED':
            throw new ConflictError('This audit is completed or cancelled, so no client data can be imported into it.', { reason: 'AUDIT_CLOSED' });
        case 'REQUEST_NOT_ACCEPTED':
            throw new ConflictError('This file is on a request that is not accepted. Accept the request first.', { reason: 'REQUEST_NOT_ACCEPTED' });
        case 'SOURCE_FILE_GONE':
            throw fileGone();
    }
}

const fileGone = () => new ConflictError('This file is no longer stored, so it cannot be imported.', { reason: 'SOURCE_FILE_GONE' });

/** What the reader says of a file, as this request's refusal: `reason` is its code, which the page words. */
async function readable<T>(item: ClientItem, work: Promise<T>): Promise<T> {
    try {
        return await work;
    } catch (err) {
        if (isFileGone(err)) throw fileGone();
        if (!(err instanceof TabularRefusal)) throw err;
        const { code, detail } = err;
        // The request, because only its client can send another file.
        throw badRequest('This file cannot be read as a table.', { reason: code, line: detail.line ?? null, limit: detail.limit ?? null, request: { id: item.requestId, number: item.request.number } });
    }
}

// ─── What is in one ───

/** What is proposed for one kind of data. Every part of it is the auditor's to change. */
export interface DatasetSuggestion {
    datasetKind: DatasetKind;
    /** Where the columns come from: a file with these headers, the last one of this kind, or their names alone. */
    from: 'SAME_HEADERS' | 'LATEST' | 'HEADER_NAMES';
    mapping: DatasetMapping;
    reading: ProposedReading;
    currency: string | null;
    vatBasis: 'EXCLUDED' | 'INCLUDED' | null;
}

export interface DatasetPreview extends PreviewedFile {
    file: { name: string; bytes: number };
    audit: { id: string; title: string };
    request: { id: string; number: number; title: string };
    columns: ColumnFacts[];
    suggestions: DatasetSuggestion[];
    /** What was stated of the earlier try named in the request. */
    earlier: (Pick<DatasetDeclaration, 'mapping' | 'reading' | 'currency' | 'vatBasis' | 'period'> & { datasetKind: string; label: string; failureCode: string | null }) | null;
}

export async function previewImport(ctx: RequestContext, input: AuditDatasetPreviewInput): Promise<DatasetPreview> {
    assertCanImportDatasets(ctx);
    await assertInEdition(ctx);
    const { item, saved, choices } = await runInTenantContext(ctx, async (db) => ({
        item: await readClientItem(db, ctx, input.itemId),
        saved: await AuditDatasetRepository.listMappings(db, ctx),
        choices: input.fromDatasetId ? await AuditDatasetRepository.getChoices(db, ctx, input.fromDatasetId) : null,
    }));
    const file = fileToImport(ctx, item);
    if (input.fromDatasetId && choices?.sourceItemId !== input.itemId) throw notFound('Client data not found');
    const earlier = choices && {
        datasetKind: choices.datasetKind,
        label: choices.label,
        failureCode: choices.failureCode && splitPlace(choices.failureCode).code,
        currency: choices.currency,
        vatBasis: choices.vatBasis as DatasetDeclaration['vatBasis'],
        period: { start: isoDay(choices.periodStart), end: isoDay(choices.periodEnd)! },
        mapping: StoredMappingSchema.parse(choices.mappingJson),
        reading: StoredReadingSchema.parse(choices.readingJson),
    };

    const seen = await readable(
        item!,
        previewFile(file, {
            encoding: input.encoding ?? earlier?.reading.csv?.encoding,
            delimiter: input.delimiter ?? earlier?.reading.csv?.delimiter,
            sheet: input.sheet ?? choices?.sheetName ?? undefined,
            // Another sheet has a header line of its own.
            headerLine: input.headerLine ?? (input.sheet === undefined || input.sheet === choices?.sheetName ? earlier?.reading.headerLine : undefined),
        }),
    );
    const columns = seen.headers.map((header, i) => columnFacts(seen.rows, i + 1, header));
    return {
        ...seen,
        file: { name: file.name, bytes: file.sizeBytes },
        audit: { id: item!.request.auditId, title: item!.request.audit.title },
        request: { id: item!.requestId, number: item!.request.number, title: item!.request.title },
        rows: seen.rows.slice(0, PREVIEW_LINES),
        columns,
        suggestions: DATASET_KINDS.map((kind) => suggestionFor(kind, seen, columns, saved)),
        earlier,
    };
}

function suggestionFor(kind: DatasetKind, { headers, rows }: PreviewedFile, columns: readonly ColumnFacts[], saved: readonly SavedMapping[]): DatasetSuggestion {
    // One an earlier release wrote in another form is as good as none.
    const ofKind = saved.flatMap(({ datasetKind, mappingJson, readingJson, ...rest }) => {
        const [mapping, reading] = [StoredMappingSchema.safeParse(mappingJson), SavedReadingSchema.safeParse(readingJson)];
        return datasetKind === kind && mapping.success && reading.success ? [{ ...rest, mapping: mapping.data, reading: reading.data }] : [];
    });
    const key = headerKeyOf(headers);
    const same = ofKind.find(({ headerKey }) => headerKey === key);
    const last = same ?? ofKind[0];
    const carried = last ? carryOver(last.mapping, headers) : {};
    const known = Object.keys(carried).length > 0;
    // The same headers were mapped by a person, and worked: nothing is added to that.
    const mapping = same && known ? carried : fillIn(carried, withoutOtherFlow(carried, suggestMapping(kind, headers)));
    const hints = moneyHints(mapping);
    const money = hasMoney(presentColumnsOf(kind, mapping));
    return {
        datasetKind: kind,
        from: !known ? 'HEADER_NAMES' : same ? 'SAME_HEADERS' : 'LATEST',
        mapping,
        reading: proposeReading(kind, mapping, rows, columns, last?.reading ?? null),
        currency: money ? (hints.currency ?? last?.currency ?? null) : null,
        vatBasis: kind === 'SALES_LINES' || kind === 'PRICE_LIST' ? (hints.vatBasis ?? (last?.vatBasis as DatasetSuggestion['vatBasis'] | undefined) ?? null) : null,
    };
}

/** A quantity that carries a sign and a pair of columns for in and out exclude each other. */
function withoutOtherFlow(chosen: DatasetMapping, proposed: DatasetMapping): DatasetMapping {
    const { quantity, quantityIn, quantityOut, ...rest } = proposed;
    const pair = quantityIn && quantityOut ? { quantityIn, quantityOut } : null;
    if (chosen.quantityIn || chosen.quantityOut) return { ...rest, ...pair };
    if (chosen.quantity || !pair) return { ...rest, ...(quantity ? { quantity } : {}) };
    return { ...rest, ...pair };
}

// ─── The start ───

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** Queue the import of a client's file, read as the auditor said. */
export async function startImport(ctx: RequestContext, input: AuditDatasetStartInput): Promise<{ id: string }> {
    assertCanImportDatasets(ctx);
    await assertInEdition(ctx);
    const sent = await runInTenantContext(ctx, (db) => readClientItem(db, ctx, input.itemId));
    const file = fileToImport(ctx, sent);
    const { encoding, delimiter, ...reading } = input.reading;
    const shape = await readable(sent!, csvShapeOf(file, { encoding, delimiter }));
    const declaration: DatasetDeclaration = {
        kind: input.datasetKind,
        mapping: input.mapping,
        reading: { ...reading, csv: shape && { encoding: shape.encoding, delimiter: shape.delimiter, bomLength: shape.bomLength, separatorLine: shape.separatorLine } },
        currency: input.currency,
        vatBasis: input.vatBasis,
        period: { start: input.periodStart, end: input.periodEnd },
    };
    const problem = declarationProblem(declaration);
    if (problem) throw badRequest('What is stated about this file is not complete.', { reason: problem.code, field: 'field' in problem ? problem.field : null });
    const label = sanitizePlainText(input.label).trim();
    if (label === '') throw badRequest('Give this client data a name.', { reason: 'LABEL_NEEDED' });

    const dataset = await runInTenantContext(ctx, async (db) => {
        const item = await readClientItem(db, ctx, input.itemId);
        // The audit cannot be completed while this decides.
        const audit = item && (await AuditRepository.lockStatus(db, ctx, item.request.auditId));
        const { sha256 } = fileToImport(ctx, item);
        if (!item || !audit || isAuditReadOnly(audit.status)) {
            throw new ConflictError('This audit is completed or cancelled, so no client data can be imported into it.', { reason: 'AUDIT_CLOSED' });
        }
        await assertRoomForOne(db, ctx, item.request.auditId);
        const presentColumns = presentColumnsOf(declaration.kind, declaration.mapping);
        const created = await AuditDatasetRepository.create(db, ctx, {
            auditId: item.request.auditId,
            requestId: item.requestId,
            sourceItemId: item.id,
            datasetKind: declaration.kind,
            label,
            sourceFileName: file.name,
            sourceFileBytes: file.sizeBytes,
            sourceFileSha256: sha256,
            sourceFileKind: shape ? 'csv' : 'xlsx',
            sheetName: shape ? null : (input.sheet ?? null),
            readingJson: { ...declaration.reading } as unknown as Prisma.InputJsonObject,
            mappingJson: declaration.mapping as Prisma.InputJsonObject,
            presentColumns,
            currency: declaration.currency,
            vatBasis: declaration.vatBasis,
            periodStart: declaration.period.start && asDate(declaration.period.start),
            periodEnd: asDate(declaration.period.end),
        });
        await logEvent(db, ctx, {
            action: 'AUDIT_DATASET_IMPORT_STARTED',
            entityType: 'AuditDataset',
            entityId: created.id,
            detailsJson: {
                category: 'custom',
                event: 'dataset_import_started',
                auditId: item.request.auditId,
                requestId: item.requestId,
                itemId: item.id,
                datasetKind: declaration.kind,
                presentColumns,
                currency: declaration.currency,
                periodStart: declaration.period.start,
                periodEnd: declaration.period.end,
            },
        });
        return created;
    });
    await askToImport(dataset);
    return { id: dataset.id };
}

async function assertRoomForOne(db: PrismaTx, ctx: RequestContext, auditId: string): Promise<void> {
    await AuditDatasetRepository.lockStart(db, ctx);
    const { inAudit, running } = await AuditDatasetRepository.countForStart(db, ctx, auditId);
    if (inAudit >= DATASETS_PER_AUDIT) {
        throw new ConflictError('This audit already has 50 imports. Remove the ones that are not needed first.', { reason: 'TOO_MANY_DATASETS' });
    }
    if (running >= DATASET_IMPORTS_AT_ONCE) {
        throw new ConflictError('Three imports are already waiting or running. Try again when one of them has finished.', { reason: 'TOO_MANY_IMPORTS' });
    }
}

// ─── What was refused of it ───

export interface DatasetRefusalView {
    lineNo: number;
    /** 1 for the first column of the file; null for the line as a whole. */
    columnNo: number | null;
    /** The file's own header, where the column was mapped. */
    header: string | null;
    field: string | null;
    code: string;
    cellText: string | null;
}

export interface DatasetRefusalsView {
    /** Why the import was refused, and the line of the file where the reason has one. */
    code: string | null;
    line: number | null;
    /** Exact, also when the list is cut. */
    refusedRows: number;
    listedRows: number;
    cut: boolean;
    /** The listed reasons by what is wrong and where, the most common first. */
    groups: { code: string; columnNo: number | null; header: string | null; field: string | null; count: number }[];
    /** Movement types nobody has said the way of, and currencies that are not the stated one, the most common first. */
    texts: { code: 'MOVEMENT_TYPE_UNKNOWN' | 'CURRENCY_DIFFERS'; values: { text: string; count: number }[] }[];
    refusals: DatasetRefusalView[];
    /** Where the next page starts: the last place of this one. */
    nextAfter: number | null;
}

const WORTH_LISTING = ['MOVEMENT_TYPE_UNKNOWN', 'CURRENCY_DIFFERS'] as const satisfies readonly RowRefusalCode[];

async function readRefused(db: PrismaTx, ctx: RequestContext, datasetId: string) {
    const dataset = await AuditDatasetRepository.get(db, ctx, datasetId);
    if (!dataset || !isDatasetKind(dataset.datasetKind)) throw notFound('Client data not found');
    if (dataset.status !== 'REFUSED') throw new ConflictError('This client data was not refused, so there is no list of refused rows.', { reason: 'DATASET_NOT_REFUSED' });
    const choices = await AuditDatasetRepository.getChoices(db, ctx, datasetId);
    const headers = new Map(Object.values(StoredMappingSchema.parse(choices!.mappingJson)).map(({ column, header }) => [column, header]));
    const toView = ({ lineNo, columnNo, fieldKey, refusalCode, cellText }: StoredRefusal): DatasetRefusalView => ({
        lineNo, columnNo, header: headerOf(columnNo), field: fieldKey, code: refusalCode, cellText,
    });
    const headerOf = (columnNo: number | null) => (columnNo === null ? null : (headers.get(columnNo) ?? null));
    const listed = await AuditDatasetRepository.countListed(db, ctx, datasetId);
    return { dataset, headerOf, toView, listed };
}

const isCut = (dataset: ViewedDataset, listedRows: number) => dataset.refusedRows > listedRows;

/** What was refused of an import: by kind of mistake first, then line by line. */
export async function listDatasetRefusals(ctx: RequestContext, datasetId: string, query: { after: number }): Promise<DatasetRefusalsView> {
    assertCanImportDatasets(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const { dataset, headerOf, toView, listed } = await readRefused(db, ctx, datasetId);
        const groups = await AuditDatasetRepository.groupRefusals(db, ctx, datasetId);
        const texts: DatasetRefusalsView['texts'] = [];
        for (const code of WORTH_LISTING) {
            if (groups.some(({ refusalCode }) => refusalCode === code)) texts.push({ code, values: await AuditDatasetRepository.refusedTexts(db, ctx, datasetId, code, REFUSED_TYPES_SHOWN) });
        }
        const found = await AuditDatasetRepository.refusalsAfter(db, ctx, datasetId, query.after, DATASET_LINES_PAGE + 1);
        const page = found.slice(0, DATASET_LINES_PAGE);
        const { code, line } = splitPlace(dataset.failureCode!);
        return {
            code,
            line,
            refusedRows: dataset.refusedRows,
            listedRows: listed.lines,
            cut: isCut(dataset, listed.lines),
            groups: groups.map(({ refusalCode, columnNo, fieldKey, _count }) => ({ code: refusalCode, columnNo, header: headerOf(columnNo), field: fieldKey, count: _count._all })),
            texts,
            refusals: page.map(toView),
            nextAfter: found.length > page.length ? page[page.length - 1]!.ordinal : null,
        };
    });
}

/** The same list as the lines of a file, in the words of the person who asked for it. */
export async function exportDatasetRefusals(ctx: RequestContext, datasetId: string, locale: Locale): Promise<{ rows: string[][] }> {
    assertCanImportDatasets(ctx);
    await assertInEdition(ctx);
    const t = await workspaceTranslator(locale, 'auditDatasets.refusals');
    return runInTenantContext(ctx, async (db) => {
        const { dataset, toView, listed } = await readRefused(db, ctx, datasetId);
        const refusals = await AuditDatasetRepository.refusalsAfter(db, ctx, datasetId, 0, DATASET_REFUSALS_LISTED);
        const rows = [[t('line'), t('column'), t('problem'), t('value')]];
        for (const refusal of refusals) {
            const { lineNo, columnNo, header, code, cellText } = toView(refusal);
            rows.push([String(lineNo), header || (columnNo === null ? '' : String(columnNo)), t(`codes.${code}`), cellText ?? '']);
        }
        if (isCut(dataset, listed.lines)) rows.push(['', '', t('cut', { listed: listed.lines, refused: dataset.refusedRows }), '']);
        await logEvent(db, ctx, {
            action: 'AUDIT_DATASET_REFUSALS_EXPORTED',
            entityType: 'AuditDataset',
            entityId: datasetId,
            detailsJson: { category: 'custom', event: 'dataset_refusals_exported', auditId: dataset.auditId, rowsListed: listed.lines },
        });
        return { rows };
    });
}
