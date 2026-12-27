/**
 * THE EVIDENCE-REQUEST LIST AS A SPREADSHEET (Infleqt Audit 4Un, #6457;
 * owner decisions 156-159).
 *
 *   - An Excel file beside the auditors' CSV, which stays as it was (156): a
 *     Requests sheet, one row per request with its details, and a Documents
 *     sheet, one row per document on those requests.
 *   - It holds exactly the requests the list shows (157): the caller sends the
 *     list's state, and the server narrows the same read with the list's own
 *     functions (`@/lib/audit-evidence-requests/list-filter`), in the order the
 *     grouped list reads. A list too long for one read, or a narrowed list
 *     with nothing in it, refuses rather than exporting part of it or an
 *     empty file.
 *   - A client user exports their own view (158), read through the Client
 *     scope; the firm's notes and tags are never in it, and drafts never
 *     reach it.
 *   - The firm's notes go in as a count, never their text (159).
 *   - Audit edition only (168): the auditors' is refused `NOT_IN_EDITION`
 *     elsewhere, where the CSV of one audit stays; a client user exists only
 *     in the audit edition.
 *
 * Worded in the exporter's language; a person's own text is written as
 * written. Every text cell is an inline string, so nothing in it runs as a
 * formula (`writeXlsx`). Each export writes one audit row with its counts,
 * never a title, a name or the search text.
 */
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import {
    CLIENT_FINISHED_STATUSES,
    CLIENT_REQUEST_FILTER_KEYS,
    FINISHED_STATUSES,
    REQUEST_FILTER_KEYS,
    filterClientRequests,
    filterRequests,
    inListOrder,
    listNarrowing,
    primaryOf,
    type ListExportState,
} from '@/lib/audit-evidence-requests/list-filter';
import { requestExportWording, type RequestExportWording } from '@/lib/audit-evidence-requests/export-wording';
import { restrictionsOf, type RequestRestrictions } from '@/lib/audit-evidence-requests/restrictions';
import type { Locale } from '@/lib/locale-constants';
import { writeXlsx, type XlsxCell, type XlsxColumn, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { assertCanReadEvidenceRequests } from '../policies/audit-evidence-request.policies';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { listEvidenceRequests, type EvidenceRequestView } from './audit-evidence-requests';
import { readClientRequestsForExport, type ClientExportRequest } from './client-evidence-requests';

export type RequestExportQuery = ListExportState<(typeof REQUEST_FILTER_KEYS)[number]>;
export type ClientRequestExportQuery = ListExportState<(typeof CLIENT_REQUEST_FILTER_KEYS)[number]>;

export interface RequestExportFile {
    filename: string;
    bytes: Uint8Array;
    requestCount: number;
    documentCount: number;
}

/** Room for the 16 digits a stored size may have: a number that does not fit shows as ####. */
const SIZE_WIDTH = 18;

const day = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : '');
const names = (people: ReadonlyArray<{ name: string | null }>): string =>
    people
        .map((p) => p.name ?? '')
        .filter(Boolean)
        .join('; ');
const yesNo = (w: RequestExportWording, on: boolean): string => (on ? w.yes : w.no);

interface Column<R> {
    column: XlsxColumn;
    cell: (row: R) => XlsxCell;
}

function sheetOf<R>(name: string, columns: ReadonlyArray<Column<R>>, rows: readonly R[]): XlsxSheet {
    return { name, columns: columns.map((c) => c.column), rows: rows.map((r) => columns.map((c) => c.cell(r))) };
}

function nothingToExport(): ConflictError {
    return new ConflictError('No request matches the list as it is filtered.', { reason: 'NOTHING_TO_EXPORT' });
}

function tooLarge(): ConflictError {
    return new ConflictError('There are more requests than one export holds.', { reason: 'EXPORT_TOO_LARGE' });
}

function stamp(now: Date): string {
    return now.toISOString().slice(0, 10);
}

// ─── The firm's export ──────────────────────────────────────────────

/** Audit edition only (owner decision 168): asked after the caller's own permission, before any request is read. */
async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

interface FirmDocumentRow {
    request: EvidenceRequestView;
    kind: string;
    name: string;
    url: string | null;
    sizeBytes: number | null;
    addedBy: string | null;
    addedAt: string | null;
    description: string | null;
    accepted: boolean | null;
    /** When the file was deleted under the period the firm keeps client files for. */
    fileDeletedAt: string | null;
}

/**
 * The auditor's request list as the caller sees it, as an Excel file: under
 * `audits.view` (the list's own gate), drafts and the note count only for
 * someone doing fieldwork (the list read decides both).
 */
export async function exportEvidenceRequestsWorkbook(
    ctx: RequestContext,
    query: RequestExportQuery,
    locale: Locale,
): Promise<RequestExportFile> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    // Narrowed by the audits and statuses chosen before the read's cap is
    // judged, so a short list exports however many requests the workspace has.
    const { requests: all, truncated } = await listEvidenceRequests(
        ctx,
        listNarrowing(query.state, query.showFinished, FINISHED_STATUSES),
    );
    if (truncated) throw tooLarge();
    const requests = inListOrder(
        filterRequests(all, query.state, query.search, ctx.userId, { view: query.view, showFinished: query.showFinished }),
    );
    if (requests.length === 0) throw nothingToExport();

    // The list counts notes only for someone who may read them (4Ue); null for anybody else.
    const fieldwork = requests.some((r) => r.noteCount !== null && r.noteCount !== undefined);
    const restrictions = await readRestrictions(ctx, requests.map((r) => r.id));
    const w = requestExportWording(locale);
    const c = w.columns;

    // The firm's named fields (4Ug), by slot, as the rows carry their names.
    const fieldSlots = [...new Map(requests.flatMap((r) => r.firmFields).map((f) => [f.slot, f.name])).entries()].sort(
        (a, b) => a[0] - b[0],
    );

    const columns: Array<Column<EvidenceRequestView>> = [
        { column: { header: c.audit, width: 28, wrap: true }, cell: (r) => r.auditTitle },
        { column: { header: c.number, width: 10 }, cell: (r) => r.label },
        { column: { header: c.title, width: 40, wrap: true }, cell: (r) => r.title },
        { column: { header: c.description, width: 60, wrap: true }, cell: (r) => r.description ?? '' },
        { column: { header: c.status, width: 14 }, cell: (r) => w.status[r.status] },
        { column: { header: c.dueDate, width: 12 }, cell: (r) => day(r.dueDate) },
        { column: { header: c.overdue, width: 10 }, cell: (r) => yesNo(w, r.overdue) },
        { column: { header: c.primaryOwner, width: 22 }, cell: (r) => primaryOf(r.requesters)?.name ?? '' },
        { column: { header: c.requesters, width: 30, wrap: true }, cell: (r) => names(r.requesters) },
        { column: { header: c.primaryRequestee, width: 22 }, cell: (r) => primaryOf(r.requestees)?.name ?? '' },
        { column: { header: c.requestees, width: 30, wrap: true }, cell: (r) => names(r.requestees) },
        ...fieldSlots.map(
            ([slot, name]): Column<EvidenceRequestView> => ({
                column: { header: name, width: 18 },
                cell: (r) => r.firmFields.find((f) => f.slot === slot)?.value?.label ?? '',
            }),
        ),
        { column: { header: c.tags, width: 24, wrap: true }, cell: (r) => (r.tags ?? []).map((t) => t.label).join('; ') },
        // A count, never the text (decision 159); only for someone who may read them.
        ...(fieldwork ? [{ column: { header: c.notes, width: 8 }, cell: (r: EvidenceRequestView) => r.noteCount ?? 0 }] : []),
        { column: { header: c.control, width: 14 }, cell: (r) => r.control?.code ?? r.control?.name ?? '' },
        { column: { header: c.checklistItem, width: 30, wrap: true }, cell: (r) => r.checklistItem?.prompt ?? '' },
        { column: { header: c.linkedEvidence, width: 10 }, cell: (r) => r.evidence.length },
        { column: { header: c.clientDocuments, width: 10 }, cell: (r) => r.clientItems.length },
        { column: { header: c.templateFiles, width: 10 }, cell: (r) => (r.templates ?? []).length },
        { column: { header: c.releaseDate, width: 12 }, cell: (r) => day(r.release?.on) },
        { column: { header: c.restrictVisibility, width: 14 }, cell: (r) => yesNo(w, restrictions.get(r.id)?.visibility === true) },
        { column: { header: c.restrictDownloads, width: 14 }, cell: (r) => yesNo(w, restrictions.get(r.id)?.downloads === true) },
        { column: { header: c.restrictColleagues, width: 14 }, cell: (r) => yesNo(w, restrictions.get(r.id)?.colleagues === true) },
        { column: { header: c.openedAt, width: 12 }, cell: (r) => day(r.openedAt) },
        { column: { header: c.submittedAt, width: 12 }, cell: (r) => day(r.submittedAt) },
        { column: { header: c.decidedAt, width: 12 }, cell: (r) => day(r.decidedAt) },
        { column: { header: c.returnReason, width: 30, wrap: true }, cell: (r) => r.returnReason ?? '' },
    ];

    const documents: FirmDocumentRow[] = requests.flatMap((r) => [
        ...r.evidence.map(
            (e): FirmDocumentRow => ({
                request: r,
                kind: w.kinds.evidence,
                name: e.title,
                url: null,
                sizeBytes: null,
                addedBy: null,
                addedAt: null,
                description: null,
                accepted: null,
                fileDeletedAt: null,
            }),
        ),
        ...r.clientItems.map(
            (i): FirmDocumentRow => ({
                request: r,
                kind: i.kind === 'LINK' ? w.kinds.clientLink : w.kinds.clientFile,
                name: i.fileName ?? i.title,
                url: i.url,
                sizeBytes: i.sizeBytes,
                addedBy: i.addedBy.name,
                addedAt: i.createdAt,
                description: i.description,
                accepted: i.promotedEvidenceId !== null,
                fileDeletedAt: i.fileDeletedAt,
            }),
        ),
        ...(r.templates ?? []).map(
            (t): FirmDocumentRow => ({
                request: r,
                kind: w.kinds.template,
                name: t.fileName,
                url: null,
                sizeBytes: t.sizeBytes,
                addedBy: t.addedBy.name,
                addedAt: t.createdAt,
                description: null,
                accepted: null,
                fileDeletedAt: t.fileDeletedAt,
            }),
        ),
    ]);
    const documentColumns: Array<Column<FirmDocumentRow>> = [
        { column: { header: c.audit, width: 28, wrap: true }, cell: (d) => d.request.auditTitle },
        { column: { header: c.requestNumber, width: 10 }, cell: (d) => d.request.label },
        { column: { header: c.requestTitle, width: 36, wrap: true }, cell: (d) => d.request.title },
        { column: { header: c.kind, width: 18 }, cell: (d) => d.kind },
        { column: { header: c.name, width: 36, wrap: true }, cell: (d) => d.name },
        { column: { header: c.webAddress, width: 36, wrap: true }, cell: (d) => d.url ?? '' },
        { column: { header: c.sizeBytes, width: SIZE_WIDTH }, cell: (d) => d.sizeBytes },
        { column: { header: c.addedBy, width: 22 }, cell: (d) => d.addedBy ?? '' },
        { column: { header: c.addedAt, width: 12 }, cell: (d) => day(d.addedAt) },
        { column: { header: c.itemDescription, width: 48, wrap: true }, cell: (d) => d.description ?? '' },
        { column: { header: c.accepted, width: 14 }, cell: (d) => (d.accepted === null ? '' : yesNo(w, d.accepted)) },
        { column: { header: c.fileDeletedAt, width: 14 }, cell: (d) => day(d.fileDeletedAt) },
    ];

    const bytes = await writeXlsx([
        sheetOf(w.sheets.requests, columns, requests),
        sheetOf(w.sheets.documents, documentColumns, documents),
    ]);
    await recordExport(ctx, 'firm', requests.length, documents.length);
    return { filename: `evidence-requests-${stamp(new Date())}.xlsx`, bytes, requestCount: requests.length, documentCount: documents.length };
}

/** The firm's restrictions on the client (4Ul) for these requests, in one read. */
async function readRestrictions(ctx: RequestContext, ids: readonly string[]): Promise<Map<string, RequestRestrictions>> {
    const rows = await runInTenantContext(ctx, (db) =>
        db.auditEvidenceRequest.findMany({
            where: { tenantId: ctx.tenantId, id: { in: [...ids] } },
            select: { id: true, restrictClientVisibility: true, restrictClientDownloads: true, restrictClientColleagues: true },
            take: ids.length,
        }),
    );
    return new Map(rows.map((r) => [r.id, restrictionsOf(r)]));
}

// ─── A client user's export ─────────────────────────────────────────

interface ClientDocumentRow {
    request: ClientExportRequest;
    kind: string;
    name: string;
    url: string | null;
    sizeBytes: number | null;
    addedBy: string | null;
    addedAt: string;
    description: string | null;
    accepted: boolean | null;
}

/**
 * A client user's own request list, as an Excel file (decision 158): the
 * requests they may see, narrowed as their list narrows them. Never a note, a
 * tag, a control or a release date: those are the firm's.
 */
export async function exportClientEvidenceRequestsWorkbook(
    ctx: RequestContext,
    query: ClientRequestExportQuery,
    locale: Locale,
): Promise<RequestExportFile> {
    const requests = inListOrder(
        await readClientRequestsForExport(
            ctx,
            listNarrowing(query.state, query.showFinished, CLIENT_FINISHED_STATUSES),
            (rows) => filterClientRequests(rows, query.state, query.search, { view: query.view, showFinished: query.showFinished }),
        ),
    );
    if (requests.length === 0) throw nothingToExport();
    const w = requestExportWording(locale);
    const c = w.columns;
    const fieldSlots = [...new Map(requests.flatMap((r) => r.firmFields).map((f) => [f.slot, f.name])).entries()].sort(
        (a, b) => a[0] - b[0],
    );
    const columns: Array<Column<ClientExportRequest>> = [
        { column: { header: c.audit, width: 28, wrap: true }, cell: (r) => r.auditTitle },
        { column: { header: c.number, width: 10 }, cell: (r) => r.label },
        { column: { header: c.title, width: 40, wrap: true }, cell: (r) => r.title },
        { column: { header: c.description, width: 60, wrap: true }, cell: (r) => r.description ?? '' },
        { column: { header: c.status, width: 14 }, cell: (r) => w.status[r.status] },
        { column: { header: c.dueDate, width: 12 }, cell: (r) => day(r.dueDate) },
        { column: { header: c.overdue, width: 10 }, cell: (r) => yesNo(w, r.overdue) },
        { column: { header: c.askedOfMe, width: 10 }, cell: (r) => yesNo(w, r.askedOfMe) },
        { column: { header: c.primaryOwner, width: 22 }, cell: (r) => primaryOf(r.requesters)?.name ?? '' },
        { column: { header: c.requesters, width: 30, wrap: true }, cell: (r) => names(r.requesters) },
        { column: { header: c.primaryRequestee, width: 22 }, cell: (r) => primaryOf(r.requestees)?.name ?? '' },
        { column: { header: c.requestees, width: 30, wrap: true }, cell: (r) => names(r.requestees) },
        ...fieldSlots.map(
            ([slot, name]): Column<ClientExportRequest> => ({
                column: { header: name, width: 18 },
                cell: (r) => r.firmFields.find((f) => f.slot === slot)?.value?.label ?? '',
            }),
        ),
        { column: { header: c.clientDocuments, width: 10 }, cell: (r) => r.items.length },
        { column: { header: c.templateFiles, width: 10 }, cell: (r) => r.templates.length },
        { column: { header: c.restrictVisibility, width: 14 }, cell: (r) => yesNo(w, r.restrictions.visibility) },
        { column: { header: c.restrictDownloads, width: 14 }, cell: (r) => yesNo(w, r.restrictions.downloads) },
        { column: { header: c.restrictColleagues, width: 14 }, cell: (r) => yesNo(w, r.restrictions.colleagues) },
        { column: { header: c.submittedAt, width: 12 }, cell: (r) => day(r.submittedAt) },
        { column: { header: c.returnReason, width: 30, wrap: true }, cell: (r) => r.returnReason ?? '' },
    ];
    const documents: ClientDocumentRow[] = requests.flatMap((r) => [
        ...r.items.map(
            (i): ClientDocumentRow => ({
                request: r,
                kind: i.kind === 'LINK' ? w.kinds.clientLink : w.kinds.clientFile,
                name: i.fileName ?? i.title,
                url: i.url,
                sizeBytes: i.sizeBytes,
                addedBy: i.addedBy,
                addedAt: i.createdAt,
                description: i.description,
                accepted: i.accepted,
            }),
        ),
        ...r.templates.map(
            (t): ClientDocumentRow => ({
                request: r,
                kind: w.kinds.template,
                name: t.fileName,
                url: null,
                sizeBytes: t.sizeBytes,
                addedBy: null,
                addedAt: t.createdAt,
                description: null,
                accepted: null,
            }),
        ),
    ]);
    const documentColumns: Array<Column<ClientDocumentRow>> = [
        { column: { header: c.audit, width: 28, wrap: true }, cell: (d) => d.request.auditTitle },
        { column: { header: c.requestNumber, width: 10 }, cell: (d) => d.request.label },
        { column: { header: c.requestTitle, width: 36, wrap: true }, cell: (d) => d.request.title },
        { column: { header: c.kind, width: 18 }, cell: (d) => d.kind },
        { column: { header: c.name, width: 36, wrap: true }, cell: (d) => d.name },
        { column: { header: c.webAddress, width: 36, wrap: true }, cell: (d) => d.url ?? '' },
        { column: { header: c.sizeBytes, width: SIZE_WIDTH }, cell: (d) => d.sizeBytes },
        { column: { header: c.addedBy, width: 22 }, cell: (d) => d.addedBy ?? '' },
        { column: { header: c.addedAt, width: 12 }, cell: (d) => day(d.addedAt) },
        { column: { header: c.itemDescription, width: 48, wrap: true }, cell: (d) => d.description ?? '' },
        { column: { header: c.accepted, width: 14 }, cell: (d) => (d.accepted === null ? '' : yesNo(w, d.accepted)) },
    ];
    const bytes = await writeXlsx([
        sheetOf(w.sheets.requests, columns, requests),
        sheetOf(w.sheets.documents, documentColumns, documents),
    ]);
    await recordExport(ctx, 'client', requests.length, documents.length);
    return { filename: `requests-${stamp(new Date())}.xlsx`, bytes, requestCount: requests.length, documentCount: documents.length };
}

// ─── The audit row ──────────────────────────────────────────────────

async function recordExport(ctx: RequestContext, side: 'firm' | 'client', requests: number, documents: number): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'EVIDENCE_REQUESTS_EXPORTED',
            entityType: 'AuditEvidenceRequest',
            entityId: ctx.tenantId,
            details: `Exported ${requests} evidence requests as a spreadsheet`,
            detailsJson: {
                category: 'data_lifecycle',
                operation: 'exported',
                model: 'AuditEvidenceRequest',
                recordCount: requests,
            },
            metadata: { side, format: 'xlsx', documentCount: documents },
        }),
    );
}
