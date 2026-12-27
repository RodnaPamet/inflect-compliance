/**
 * A CLIENT'S EVIDENCE REQUESTS (Infleqt Audit 3b, #6237; owner decisions
 * 61-66 in docs/infleqt-audit-roadmap.md).
 *
 * Everything a person at the audited company does on a request, through the
 * Client namespace and `getClientCtx`. Every function asks the 2b scope
 * (`clientEvidenceRequestWhere` to find the request, `assertClientMay` for the
 * act) before it reads or writes anything else, so a request the Client does
 * not see reads as missing (404).
 *
 *   • The list is one table of every request the Client sees, filtered by
 *     status, audit and "asked of me" (decision 65), newest audit first and
 *     then by number, so a list past its cap loses the oldest audit and not
 *     this year's. Narrowed to some audits or statuses, the database applies
 *     them before the cap (4UH).
 *   • An item is an upload or a web link, held on the request alone
 *     (decisions 61, 62). An upload is stored as a file record of
 *     its own (`storeUploadAlone`), never one reused by SHA-256 dedup.
 *   • A file too large for one request comes in pieces through this
 *     namespace's own door (`CLIENT_UPLOADS`), held at every step to what the
 *     ordinary upload is held to. A request that takes no files when one
 *     arrives refuses it by name; one the person is still sending keeps the
 *     request from being submitted.
 *   • The person who added an item removes it while the request is Open or
 *     Returned and the item is not yet in the register (decision 64). A
 *     removed upload's file record is marked DELETED and its bytes dropped,
 *     unless something else came to hold the same record.
 *   • Submitting needs an item or a note. Recalling (decision 63) moves a
 *     submitted, undecided request back to Open and tells the auditors.
 *   • A manager adds colleagues to a request (3c, decisions 46, 47, 67): it
 *     only adds, and each person added is told.
 *   • The firm's own register is never shown: the page lists the items the
 *     company provided, not the evidence the auditors linked.
 *   • Every write decides under a lock on the request's row
 *     (`lockVisibleRequest`), so nothing is added to a request somebody
 *     submitted, accepted or restricted a moment before.
 *
 * With `audit-evidence-requests.ts` (which promotes items on acceptance) this
 * file is a writer of the request tables
 * (`tests/guards/audit-evidence-request-single-write-seam.test.ts`). No URL,
 * file name, note or reason goes into an audit row.
 */
import type { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { isAllowedMime } from '@/lib/storage';
import { sanitizePlainText, sanitizeUrlText } from '@/lib/security/sanitize';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import {
    EVIDENCE_REQUEST_STATUSES,
    EVIDENCE_REQUEST_TEXT_MAX,
    MAX_PEOPLE_PER_SIDE,
    evidenceRequestLabel,
    type EvidenceRequestStatus,
} from '@/lib/audit-evidence-requests/rules';
import {
    CLIENT_RECALL,
    CLIENT_VISIBLE_STATUSES,
    clientItemDownloadRefusal,
    clientItemRemovalRefusal,
    clientOfferedActions,
    type ClientOfferedActions,
    type ClientRequestFacts,
} from '@/lib/client/scope-rules';
import {
    assertClientMay,
    assertClientMayAddColleagues,
    assertClientMayDownloadItem,
    assertClientMayRemoveItem,
    clientEvidenceRequestWhere,
    clientViewerOf,
} from '../policies/client-scope';
import { resolveClientContext } from '../context-system';
import { ClientRequestFileDetailsSchema } from '../schemas/stored-upload.schemas';
import { recordStoredFileAloneInTx, storeUploadAlone } from '../services/stored-upload';
import { detailsOf, targetOf, type UploadDoor } from '../services/stored-upload-rules';
import { claimUnheldFiles, releaseClaimedFiles } from '../services/stored-file-release';
import { runWithWrittenFile } from '../services/written-file';
import { fileSafetyOf, uploadLimits, type FileSafety, type UploadLimits } from '../services/file-safety';
import {
    CLIENT_ITEM_CAP,
    CLIENT_ITEM_FILE_SELECT,
    SERVABLE_FILE_SELECT,
    serveClientItemFile,
    serveTemplateFile,
} from '../services/client-request-files';
import {
    readFirmRequestFields,
    requestFirmFields,
    type FirmFieldDefinition,
    type RequestFirmField,
} from '@/lib/audit-evidence-requests/firm-fields';
import {
    clientTemplateViewOf,
    REQUEST_TEMPLATE_CAP,
    TEMPLATE_SELECT,
    templateFileName,
    type ClientRequestTemplateView,
} from './evidence-request-templates';

export { CLIENT_ITEM_CAP };
import { notifyEvidenceRequestStep } from './audit-evidence-requests';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { requestHistory, type RequestHistoryEntry } from '@/lib/audit-evidence-requests/history';
import type { ListNarrowing } from '@/lib/audit-evidence-requests/list-filter';
import { restrictionsOf, type RequestRestrictions } from '@/lib/audit-evidence-requests/restrictions';

/** At most this many requests in one list; one more says it was cut. */
export const CLIENT_REQUEST_READ_CAP = 500;
/** The audits a list past its cap offers in its filter, newest first. */
export const CLIENT_AUDIT_OPTION_CAP = 500;
export const CLIENT_ITEM_TITLE_MAX = 200;
/** What the client says an item is (4Um, decision 152). */
export const CLIENT_ITEM_DESCRIPTION_MAX = 500;
export const CLIENT_LINK_URL_MAX = 2048;

// ─── Shapes ─────────────────────────────────────────────────────────

const requestSelect = {
    id: true,
    auditId: true,
    number: true,
    title: true,
    description: true,
    dueDate: true,
    status: true,
    submittedAt: true,
    submittedByUserId: true,
    responseNote: true,
    returnReason: true,
    firmFieldValue1Id: true,
    firmFieldValue2Id: true,
    firmFieldValue3Id: true,
    restrictClientVisibility: true,
    restrictClientDownloads: true,
    restrictClientColleagues: true,
    audit: { select: { title: true, status: true } },
    // The primary requestee first (4Ui), then in the order added.
    requestees: { select: { userId: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
} satisfies Prisma.AuditEvidenceRequestSelect;

type RequestRow = Prisma.AuditEvidenceRequestGetPayload<{ select: typeof requestSelect }>;

const itemSelect = {
    id: true,
    kind: true,
    title: true,
    itemDescription: true,
    webAddress: true,
    addedByUserId: true,
    createdAt: true,
    promotedAt: true,
    fileRecord: { select: { originalName: true, sizeBytes: true, mimeType: true, scanStatus: true } },
    deletedFileName: true,
} satisfies Prisma.AuditEvidenceRequestClientItemSelect;

type ItemRow = Prisma.AuditEvidenceRequestClientItemGetPayload<{ select: typeof itemSelect }>;

export interface ClientRequestItemView {
    id: string;
    kind: 'FILE' | 'LINK';
    title: string;
    /** LINK only. */
    url: string | null;
    /** FILE only. */
    fileName: string | null;
    sizeBytes: number | null;
    /** FILE only: whether it may be opened (3H). */
    safety: FileSafety | null;
    addedBy: { id: string; name: string | null };
    addedByMe: boolean;
    createdAt: string;
    /** An auditor's acceptance put it into the register. */
    accepted: boolean;
    canRemove: boolean;
    /** What its adder says it is (4Um); shown with its name even when its file is not offered. */
    description: string | null;
    /** Its adder, while it could still be removed (decision 153). */
    canEditDescription: boolean;
    /**
     * FILE only: whether this person may download it. False for a colleague's
     * upload while the firm keeps the request's files to their uploaders
     * (4Ul, decision 149); the file then shows by name only.
     */
    canDownload: boolean;
    /** FILE only: deleted under the period the auditors keep client files for; its name stays. */
    fileDeleted: boolean;
}

export interface ClientRequestListRow {
    id: string;
    /** The request's number in its audit; the list orders a group by it (4Ua). */
    number: number;
    label: string;
    title: string;
    /** Shown under the title while "Show details" is on (4Ua, decision 102). */
    description: string | null;
    auditId: string;
    auditTitle: string;
    status: EvidenceRequestStatus;
    dueDate: string | null;
    overdue: boolean;
    askedOfMe: boolean;
    /** The audit firm's named request fields, read only (4Ug, decision 127). */
    firmFields: RequestFirmField[];
}

/** A step of the request's history, with the name of who took it (4Ub, decision 108). */
export interface ClientRequestHistoryEntry extends RequestHistoryEntry {
    byName: string | null;
}

export interface ClientRequestView extends ClientRequestListRow {
    /**
     * The auditors asking: their names are the client's to see (4Ub, decision
     * 108); the primary owner first and marked (4Ui, decision 135).
     */
    requesters: Array<{ id: string; name: string | null; primary: boolean }>;
    /** The primary requestee first and marked (4Ui). */
    requestees: Array<{ id: string; name: string | null; primary: boolean }>;
    /** Opened, submitted, accepted or returned: the auditors' own story of it, without the drafting. */
    history: ClientRequestHistoryEntry[];
    submittedAt: string | null;
    responseNote: string | null;
    returnReason: string | null;
    items: ClientRequestItemView[];
    /** Files the firm attached for the company to download and fill (4Uf). */
    templates: ClientRequestTemplateView[];
    actions: ClientOfferedActions;
    /** What an upload is held to, shown before a file is chosen (3H, decision 77). */
    uploadLimits: UploadLimits;
    /** The firm's restrictions on this request (4Ul): shown, never changed, by the client. */
    restrictions: RequestRestrictions;
}

type FactsRow = Pick<
    RequestRow,
    'status' | 'requestees' | 'audit' | 'restrictClientVisibility' | 'restrictClientDownloads' | 'restrictClientColleagues'
>;

function factsOf(row: FactsRow): ClientRequestFacts {
    return {
        status: row.status as EvidenceRequestStatus,
        requesteeIds: row.requestees.map((p) => p.userId),
        auditReadOnly: isAuditReadOnly(row.audit.status),
        restrictions: restrictionsOf(row),
    };
}

/**
 * Overdue as the client's request list shows it: an open or returned request
 * whose due day has passed. Also read by the Monday summary (3e part 2), so
 * the email and the page agree.
 */
export function isOverdue(row: { dueDate: Date | null; status: string }, now: Date): boolean {
    if (!row.dueDate) return false;
    if (row.status !== 'OPEN' && row.status !== 'RETURNED') return false;
    return row.dueDate.getTime() < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function listRowOf(
    ctx: RequestContext,
    row: RequestRow,
    now: Date,
    firmDefs: readonly FirmFieldDefinition[] = [],
): ClientRequestListRow {
    return {
        id: row.id,
        number: row.number,
        label: evidenceRequestLabel(row.number),
        title: row.title,
        description: row.description,
        auditId: row.auditId,
        auditTitle: row.audit.title,
        status: row.status as EvidenceRequestStatus,
        dueDate: row.dueDate ? row.dueDate.toISOString() : null,
        overdue: isOverdue(row, now),
        askedOfMe: row.requestees.some((p) => p.userId === ctx.userId),
        firmFields: requestFirmFields(firmDefs, row),
    };
}

/** The request, if this Client sees it; a request it does not see reads as missing. */
async function loadVisibleRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestRow> {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { AND: [clientEvidenceRequestWhere(ctx), { id: requestId }] },
        select: requestSelect,
    });
    if (!row) throw notFound('Evidence request not found');
    return row;
}

/**
 * The request for a write, its row locked until the transaction ends. The
 * status, the people and the restrictions the write is judged on are read
 * under the lock: a submission, an acceptance or a restriction that committed
 * first is seen, and one that comes later waits for this write.
 */
async function lockVisibleRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestRow> {
    await db.$queryRaw`
        SELECT "id" FROM "AuditEvidenceRequest"
        WHERE "id" = ${requestId} AND "tenantId" = ${ctx.tenantId}
        FOR UPDATE`;
    return loadVisibleRequest(db, ctx, requestId);
}

// ─── Reading ────────────────────────────────────────────────────────

export interface ClientRequestListFilters extends ListNarrowing {
    status?: EvidenceRequestStatus;
    auditId?: string;
    /** Only the requests asked of me. */
    mine?: boolean;
}

export interface ClientRequestListPage {
    requests: ClientRequestListRow[];
    /** More requests match than one read holds. */
    truncated: boolean;
    /**
     * Only when `truncated`: every audit with a request this Client sees,
     * newest first. The rows no longer name them all, so the audit filter,
     * which brings the missing rows back, takes its options from here.
     */
    audits?: Array<{ id: string; title: string }>;
}

/** Newest audit first, then by number: what a cut read loses is the oldest audit. */
const CLIENT_LIST_ORDER = [
    { audit: { createdAt: 'desc' } },
    { auditId: 'desc' },
    { number: 'asc' },
] satisfies Prisma.AuditEvidenceRequestOrderByWithRelationInput[];

/** The audits and statuses a list names, for the database. A status no Client sees matches nothing. */
function narrowingWhere(n: ListNarrowing): Prisma.AuditEvidenceRequestWhereInput[] {
    const { auditIds, statuses } = n;
    return [
        auditIds ? { auditId: { in: auditIds } } : {},
        statuses ? { status: { in: CLIENT_VISIBLE_STATUSES.filter((s) => statuses.includes(s)) } } : {},
    ];
}

/** Every request this Client sees, in one table, newest audit first and then by number. */
export async function listClientEvidenceRequests(
    ctx: RequestContext,
    filters: ClientRequestListFilters,
): Promise<ClientRequestListPage> {
    // No Client authority reads nothing; the where-builder would match nothing too.
    if (!ctx.client) throw notFound('Evidence requests not found');
    const scope = clientEvidenceRequestWhere(ctx);
    if (filters.status && !(CLIENT_VISIBLE_STATUSES as readonly string[]).includes(filters.status)) {
        return { requests: [], truncated: false };
    }
    const now = new Date();
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.auditEvidenceRequest.findMany({
            where: {
                AND: [
                    scope,
                    filters.status ? { status: filters.status } : {},
                    filters.auditId ? { auditId: filters.auditId } : {},
                    ...narrowingWhere(filters),
                    filters.mine ? { requestees: { some: { userId: ctx.userId } } } : {},
                ],
            },
            select: requestSelect,
            orderBy: CLIENT_LIST_ORDER,
            take: CLIENT_REQUEST_READ_CAP + 1,
        });
        const truncated = rows.length > CLIENT_REQUEST_READ_CAP;
        const firmDefs = await readFirmRequestFields(ctx.tenantId);
        const requests = rows.slice(0, CLIENT_REQUEST_READ_CAP).map((r) => listRowOf(ctx, r, now, firmDefs));
        if (!truncated) return { requests, truncated };
        const audits = await db.audit.findMany({
            where: { tenantId: ctx.tenantId, evidenceRequests: { some: scope } },
            select: { id: true, title: true },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: CLIENT_AUDIT_OPTION_CAP,
        });
        return { requests, truncated, audits };
    });
}

/** One request, with what the company provided on it and what this Client may do. */
export async function getClientEvidenceRequest(ctx: RequestContext, requestId: string): Promise<ClientRequestView> {
    return runInTenantContext(ctx, async (db) => {
        const row = await loadVisibleRequest(db, ctx, requestId);
        const facts = factsOf(row);
        await assertClientMay(ctx, requestId, facts, 'READ');
        const items = await db.auditEvidenceRequestClientItem.findMany({
            where: { tenantId: ctx.tenantId, requestId },
            select: itemSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: CLIENT_ITEM_CAP,
        });
        const templates = await db.auditEvidenceRequestTemplate.findMany({
            where: { tenantId: ctx.tenantId, requestId, fileDeletedAt: null },
            select: TEMPLATE_SELECT,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: REQUEST_TEMPLATE_CAP,
        });
        // The request is visible (read above); its stamps and requesters, for
        // the page's facts and history.
        const stamps = await db.auditEvidenceRequest.findFirst({
            where: { id: requestId, tenantId: ctx.tenantId },
            select: {
                openedAt: true,
                openedByUserId: true,
                decidedAt: true,
                decidedByUserId: true,
                requesters: {
                    select: { userId: true, isPrimary: true },
                    orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { userId: 'asc' }],
                },
            },
        });
        const requesterIds = stamps?.requesters.map((p) => p.userId) ?? [];
        const primaryRequesterId = stamps?.requesters.find((p) => p.isPrimary)?.userId ?? null;
        const primaryRequesteeId = row.requestees.find((p) => p.isPrimary)?.userId ?? null;
        const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
        const history = requestHistory({
            status: row.status,
            openedAt: iso(stamps?.openedAt),
            openedByUserId: stamps?.openedByUserId ?? null,
            submittedAt: iso(row.submittedAt),
            submittedByUserId: row.submittedByUserId,
            decidedAt: iso(stamps?.decidedAt),
            decidedByUserId: stamps?.decidedByUserId ?? null,
            returnReason: row.returnReason,
        });
        const peopleIds = [
            ...new Set(
                [
                    ...facts.requesteeIds,
                    ...requesterIds,
                    ...items.map((i) => i.addedByUserId),
                    ...history.map((h) => h.byUserId),
                ].filter((id): id is string => !!id),
            ),
        ];
        const users = peopleIds.length
            ? await db.user.findMany({ where: { id: { in: peopleIds } }, select: { id: true, name: true }, take: peopleIds.length })
            : [];
        const names = new Map(users.map((u) => [u.id, u.name]));
        const viewer = clientViewerOf(ctx);
        const itemView = (i: ItemRow): ClientRequestItemView => ({
            id: i.id,
            kind: i.kind,
            title: i.title,
            url: i.kind === 'LINK' ? i.webAddress : null,
            fileName: i.fileRecord?.originalName ?? i.deletedFileName,
            sizeBytes: i.fileRecord?.sizeBytes ?? null,
            safety: i.fileRecord ? fileSafetyOf(i.fileRecord.scanStatus) : null,
            addedBy: { id: i.addedByUserId, name: names.get(i.addedByUserId) ?? null },
            addedByMe: i.addedByUserId === ctx.userId,
            createdAt: i.createdAt.toISOString(),
            accepted: i.promotedAt !== null,
            canRemove:
                viewer !== null &&
                clientItemRemovalRefusal(viewer, facts, { addedByUserId: i.addedByUserId, promoted: i.promotedAt !== null }) === null,
            description: i.itemDescription,
            // The same rule as removing it (decision 153).
            canEditDescription:
                viewer !== null &&
                clientItemRemovalRefusal(viewer, facts, { addedByUserId: i.addedByUserId, promoted: i.promotedAt !== null }) === null,
            canDownload:
                i.fileRecord !== null &&
                viewer !== null &&
                clientItemDownloadRefusal(viewer, facts, { addedByUserId: i.addedByUserId }) === null,
            fileDeleted: i.kind === 'FILE' && i.fileRecord === null,
        });
        return {
            ...listRowOf(ctx, row, new Date(), await readFirmRequestFields(ctx.tenantId)),
            requesters: requesterIds.map((id) => ({ id, name: names.get(id) ?? null, primary: id === primaryRequesterId })),
            requestees: facts.requesteeIds.map((id) => ({ id, name: names.get(id) ?? null, primary: id === primaryRequesteeId })),
            history: history.map((h) => ({ ...h, byName: h.byUserId ? (names.get(h.byUserId) ?? null) : null })),
            submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
            responseNote: row.responseNote,
            returnReason: row.returnReason,
            items: items.map(itemView),
            templates: templates.map(clientTemplateViewOf),
            actions: viewer
                ? clientOfferedActions(viewer, facts)
                : { LINK: false, SUBMIT: false, COMMENT: false, REASSIGN: false, RECALL: false },
            uploadLimits: uploadLimits(),
            restrictions: facts.restrictions,
        };
    });
}

// ─── The Excel export (Infleqt Audit 4Un) ───────────────────────────

/** At most this many documents in one export, across its requests; one more refuses. */
export const CLIENT_EXPORT_DOCUMENT_CAP = 5000;

/** A request as a Client's export reads it: never a note, a tag or anything firm-only. */
export interface ClientExportRequest extends ClientRequestListRow {
    requesters: Array<{ id: string; name: string | null; primary: boolean }>;
    requestees: Array<{ id: string; name: string | null; primary: boolean }>;
    submittedAt: string | null;
    returnReason: string | null;
    restrictions: RequestRestrictions;
    items: Array<{
        kind: 'FILE' | 'LINK';
        title: string;
        url: string | null;
        fileName: string | null;
        sizeBytes: number | null;
        addedBy: string | null;
        createdAt: string;
        description: string | null;
        accepted: boolean;
    }>;
    templates: Array<{ fileName: string; sizeBytes: number; createdAt: string }>;
}

/**
 * Every request this Client sees, narrowed by `narrow` (the list's own
 * filters, 4Un decision 157), with the people, documents and templates the
 * request page shows them. The scope is `clientEvidenceRequestWhere`, as the
 * list's, so a request hidden from them (a contributor's colleague's, one the
 * firm keeps to the people asked) is never read. A list or a document set too
 * long for one read refuses rather than exporting part of it, and `within`,
 * the audits and statuses the same list names, narrows the read before that is
 * judged: twenty requests of one audit export from a workspace that holds
 * thousands (4UH). A colleague's file kept from them (decision 149) is still
 * named with its description, as the page names it (decision 155).
 */
export async function readClientRequestsForExport(
    ctx: RequestContext,
    within: ListNarrowing,
    narrow: (rows: ClientRequestListRow[]) => ClientRequestListRow[],
): Promise<ClientExportRequest[]> {
    if (!ctx.client) throw notFound('Evidence requests not found');
    const scope = clientEvidenceRequestWhere(ctx);
    const now = new Date();
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.auditEvidenceRequest.findMany({
            where: { AND: [scope, ...narrowingWhere(within)] },
            select: {
                ...requestSelect,
                requesters: {
                    select: { userId: true, isPrimary: true },
                    orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { userId: 'asc' }],
                },
            },
            orderBy: [{ auditId: 'asc' }, { number: 'asc' }],
            take: CLIENT_REQUEST_READ_CAP + 1,
        });
        if (rows.length > CLIENT_REQUEST_READ_CAP) {
            throw new ConflictError('There are more requests than one export holds.', { reason: 'EXPORT_TOO_LARGE' });
        }
        const firmDefs = await readFirmRequestFields(ctx.tenantId);
        const byId = new Map(rows.map((r) => [r.id, r]));
        const kept = narrow(rows.map((r) => listRowOf(ctx, r, now, firmDefs)));
        const ids = kept.map((r) => r.id);
        if (ids.length === 0) return [];
        const items = await db.auditEvidenceRequestClientItem.findMany({
            where: { tenantId: ctx.tenantId, requestId: { in: ids } },
            select: { ...itemSelect, requestId: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: CLIENT_EXPORT_DOCUMENT_CAP + 1,
        });
        const templates = await db.auditEvidenceRequestTemplate.findMany({
            where: { tenantId: ctx.tenantId, requestId: { in: ids }, fileDeletedAt: null },
            select: { ...TEMPLATE_SELECT, requestId: true },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: CLIENT_EXPORT_DOCUMENT_CAP + 1,
        });
        if (items.length + templates.length > CLIENT_EXPORT_DOCUMENT_CAP) {
            throw new ConflictError('These requests hold more documents than one export holds.', { reason: 'EXPORT_TOO_LARGE' });
        }
        const peopleIds = [
            ...new Set([
                ...ids.flatMap((id) => {
                    const r = byId.get(id)!;
                    return [...r.requesters, ...r.requestees].map((p) => p.userId);
                }),
                ...items.map((i) => i.addedByUserId),
            ]),
        ];
        const users = peopleIds.length
            ? await db.user.findMany({ where: { id: { in: peopleIds } }, select: { id: true, name: true }, take: peopleIds.length })
            : [];
        const names = new Map(users.map((u) => [u.id, u.name]));
        const itemsOf = groupBy(items, (i) => i.requestId);
        const templatesOf = groupBy(templates, (t) => t.requestId);
        const people = (side: ReadonlyArray<{ userId: string; isPrimary: boolean }>) =>
            side.map((p) => ({ id: p.userId, name: names.get(p.userId) ?? null, primary: p.isPrimary }));
        return kept.map((listRow) => {
            const r = byId.get(listRow.id)!;
            return {
                ...listRow,
                requesters: people(r.requesters),
                requestees: people(r.requestees),
                submittedAt: r.submittedAt ? r.submittedAt.toISOString() : null,
                returnReason: r.returnReason,
                restrictions: restrictionsOf(r),
                items: (itemsOf.get(r.id) ?? []).map((i) => ({
                        kind: i.kind,
                        title: i.title,
                        url: i.kind === 'LINK' ? i.webAddress : null,
                        fileName: i.fileRecord?.originalName ?? i.deletedFileName,
                        sizeBytes: i.fileRecord?.sizeBytes ?? null,
                        addedBy: names.get(i.addedByUserId) ?? null,
                        createdAt: i.createdAt.toISOString(),
                        description: i.itemDescription,
                        accepted: i.promotedAt !== null,
                    })),
                templates: (templatesOf.get(r.id) ?? []).map((t) => ({
                        fileName: templateFileName(t),
                        sizeBytes: t.fileRecord?.sizeBytes ?? 0,
                        createdAt: t.createdAt.toISOString(),
                    })),
            };
        });
    });
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
    const out = new Map<string, T[]>();
    for (const row of rows) {
        const key = keyOf(row);
        const list = out.get(key);
        if (list) list.push(row);
        else out.set(key, [row]);
    }
    return out;
}

// ─── Adding and removing items ──────────────────────────────────────

function cleanItemTitle(raw: string | null | undefined, fallback: string): string {
    const title = (sanitizePlainText(raw ?? '').trim() || sanitizePlainText(fallback).trim()).slice(0, CLIENT_ITEM_TITLE_MAX);
    if (!title) throw badRequest('Give the item a title.', { reason: 'CLIENT_ITEM_TITLE_REQUIRED' });
    return title;
}

/**
 * What a client says an item is (4Um): sanitised plain text, at most 500
 * characters, refused rather than cut. Blank is no description.
 */
export function cleanClientItemDescription(raw: string | null | undefined): string | null {
    const text = sanitizePlainText(raw ?? '').trim();
    if (!text) return null;
    if (text.length > CLIENT_ITEM_DESCRIPTION_MAX) {
        throw badRequest(`A description can be at most ${CLIENT_ITEM_DESCRIPTION_MAX} characters.`, {
            reason: 'CLIENT_ITEM_DESCRIPTION_TOO_LONG',
        });
    }
    return text;
}

/**
 * A web address a Client may give: http or https, at most 2,048 characters,
 * and unchanged by the URL sanitiser, so what is stored is what was typed.
 */
export function cleanClientLinkUrl(raw: string): string {
    const typed = (raw ?? '').trim();
    let parsed: URL;
    try {
        parsed = new URL(typed);
    } catch {
        throw badRequest('Enter a full web address, starting with https://', { reason: 'CLIENT_LINK_INVALID' });
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw badRequest('Only web addresses (https:// or http://) can be added.', { reason: 'CLIENT_LINK_INVALID' });
    }
    if (typed.length > CLIENT_LINK_URL_MAX || sanitizeUrlText(typed) !== typed) {
        throw badRequest('This web address cannot be added as it is.', { reason: 'CLIENT_LINK_INVALID' });
    }
    return typed;
}

function assertRoomForItem(count: number): void {
    if (count >= CLIENT_ITEM_CAP) {
        throw badRequest(`A request can hold at most ${CLIENT_ITEM_CAP} items from your company.`, {
            reason: 'CLIENT_ITEM_CAP_REACHED',
        });
    }
}

async function logItem(
    db: PrismaTx,
    ctx: RequestContext,
    row: Pick<RequestRow, 'id' | 'number'>,
    action: 'EVIDENCE_REQUEST_CLIENT_ITEM_ADDED' | 'EVIDENCE_REQUEST_CLIENT_ITEM_REMOVED',
    itemId: string,
    kind: 'FILE' | 'LINK',
): Promise<void> {
    const added = action === 'EVIDENCE_REQUEST_CLIENT_ITEM_ADDED';
    await logEvent(db, ctx, {
        action,
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `${kind === 'FILE' ? 'File' : 'Link'} ${added ? 'added to' : 'removed from'} ${evidenceRequestLabel(row.number)} by the client`,
        detailsJson: {
            category: 'relationship',
            event: added ? 'evidence_request_client_item_added' : 'evidence_request_client_item_removed',
            sourceEntity: 'AuditEvidenceRequest',
            sourceId: row.id,
            targetEntity: 'AuditEvidenceRequestClientItem',
            targetId: itemId,
            relation: 'answers',
            kind,
        },
    });
}

/** Throws unless this Client may add a file to the request now, and it has room for one. */
async function assertClientMayAddFile(db: PrismaTx, ctx: RequestContext, requestId: string, row: RequestRow): Promise<void> {
    await assertClientMay(ctx, requestId, factsOf(row), 'LINK');
    assertRoomForItem(await db.auditEvidenceRequestClientItem.count({ where: { tenantId: ctx.tenantId, requestId } }));
}

/** The same, with the request's row locked until the transaction ends. */
async function lockRequestForFile(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestRow> {
    const row = await lockVisibleRequest(db, ctx, requestId);
    await assertClientMayAddFile(db, ctx, requestId, row);
    return row;
}

interface ClientFileInput {
    title?: string | null;
    description?: string | null;
}

/**
 * Record a stored file as an item of the request, in the caller's transaction:
 * everything about the act is asked again under the request's lock, so a
 * request that moved while the file was on its way refuses.
 */
async function recordClientFileInTx(
    db: PrismaTx,
    ctx: RequestContext,
    requestId: string,
    file: { name: string; createRecord: () => Promise<{ fileRecordId: string }> },
    input: ClientFileInput,
): Promise<string> {
    const title = cleanItemTitle(input.title, sanitizePlainText(file.name).trim() || 'File');
    const description = cleanClientItemDescription(input.description);
    const row = await lockRequestForFile(db, ctx, requestId);
    const { fileRecordId } = await file.createRecord();
    const item = await db.auditEvidenceRequestClientItem.create({
        data: {
            tenantId: ctx.tenantId,
            requestId,
            kind: 'FILE',
            fileRecordId,
            title,
            itemDescription: description,
            addedByUserId: ctx.userId,
        },
        select: { id: true },
    });
    await logItem(db, ctx, row, 'EVIDENCE_REQUEST_CLIENT_ITEM_ADDED', item.id, 'FILE');
    return item.id;
}

/** What is asked before a file is taken: what the person wrote, the act, and the room. */
async function assertClientFileWelcome(ctx: RequestContext, requestId: string, input: ClientFileInput): Promise<void> {
    cleanClientItemDescription(input.description);
    await runInTenantContext(ctx, async (db) => {
        await assertClientMayAddFile(db, ctx, requestId, await loadVisibleRequest(db, ctx, requestId));
    });
}

/**
 * Upload one file to a request. The act is asked before the bytes are
 * stored, and again under the request's lock in the transaction
 * that records the item, so a request that moved during the upload refuses and
 * the bytes are dropped. Nothing is locked while the file is stored.
 */
export async function uploadClientRequestFile(
    ctx: RequestContext,
    requestId: string,
    file: File,
    input: ClientFileInput,
): Promise<ClientRequestItemView> {
    await assertClientFileWelcome(ctx, requestId, input);
    const stored = await storeUploadAlone(ctx, file);
    const itemId = await runWithWrittenFile(ctx, stored.write, (db) =>
        recordClientFileInTx(db, ctx, requestId, { name: file.name, createRecord: () => stored.create(db) }, input),
    );
    return itemOf(ctx, requestId, itemId);
}

/** The Client's door for a file sent in pieces: the ordinary upload's rules, and no other purpose. */
export const CLIENT_UPLOADS = {
    purposes: {
        CLIENT_REQUEST_FILE: {
            accepts: (file) => isAllowedMime(file.type),
            authorize: (ctx, subject) => assertClientFileWelcome(ctx, targetOf(subject), detailsOf(ClientRequestFileDetailsSchema, subject)),
            // Submitting counts the files on their way under the same lock (`assertNoFileOnItsWay`).
            assertTakenInTx: async (db, ctx, subject) => void (await lockRequestForFile(db, ctx, targetOf(subject))),
            record: async (db, ctx, subject, stored) => {
                const recordId = await recordClientFileInTx(
                    db,
                    ctx,
                    targetOf(subject),
                    { name: stored.originalName, createRecord: () => recordStoredFileAloneInTx(db, ctx, stored) },
                    detailsOf(ClientRequestFileDetailsSchema, subject),
                );
                return { recordId, kind: 'CREATED', bytesRedundant: false };
            },
            after: async () => {},
            uploader: resolveClientContext,
        },
    },
    // The role holds no permission key: its authority on the context is the whole of it.
    assertMayEnter: (ctx) => {
        if (!ctx.client) throw notFound('Upload not found');
    },
    partPath: (ctx, uploadId, partNumber) => `/api/t/${ctx.tenantSlug}/client/uploads/${uploadId}/parts/${partNumber}`,
} satisfies UploadDoor;

/** How long a file that has all arrived holds its request back once its job is silent, or first failed. */
const SAVING_HOLDS_MS = 60 * 60_000;
/** And at most, counted from its arrival: a job that dies without a word leaves neither sign. */
const SAVING_HOLDS_AT_MOST_MS = 24 * 60 * 60_000;

/**
 * Refuse to submit while a file is on its way to the request: once submitted
 * the request takes no files, so hours of sending would be lost. It counts what
 * the person themselves is still sending, which they can cancel, and any file
 * that has arrived and is being saved. A colleague's unfinished one is not
 * counted, or an upload nobody finishes would hold the answer back for days.
 *
 * Saving a very large file, or waiting for a turn to be saved, can take longer
 * than an hour. Its job marks the row all that while (`stored-upload-turn`), so
 * the hour is counted from the last mark. A file that cannot be saved is asked
 * for again and again, and marked each time; an hour after it first went wrong
 * it no longer counts, because nobody can cancel it.
 */
async function assertNoFileOnItsWay(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<void> {
    const now = Date.now();
    const anHourAgo = new Date(now - SAVING_HOLDS_MS);
    const sentHere = { tenantId: ctx.tenantId, uploadPurpose: 'CLIENT_REQUEST_FILE', targetId: requestId };
    if (await db.storedUpload.count({ where: { ...sentHere, status: 'OPEN', expiresAt: { gt: new Date(now) }, uploadedByUserId: ctx.userId } })) {
        throw new ConflictError('A file is still on its way to this evidence request. Wait until it is saved, or cancel it, and then submit.', {
            reason: 'FILE_ON_ITS_WAY',
        });
    }
    if (await db.storedUpload.count({
        where: {
            ...sentHere,
            status: 'RECEIVED',
            updatedAt: { gt: anHourAgo },
            receivedAt: { gt: new Date(now - SAVING_HOLDS_AT_MOST_MS) },
            OR: [{ failingSince: null }, { failingSince: { gt: anHourAgo } }],
        },
    })) {
        throw new ConflictError('A file sent to this evidence request has arrived and is still being saved. Wait until it is saved, and then submit.', {
            reason: 'FILE_ON_ITS_WAY',
        });
    }
}

/** Add a web link to a request. */
export async function addClientRequestLink(
    ctx: RequestContext,
    requestId: string,
    input: { url: string; title?: string | null; description?: string | null },
): Promise<ClientRequestItemView> {
    const url = cleanClientLinkUrl(input.url);
    const description = cleanClientItemDescription(input.description);
    const title = cleanItemTitle(input.title, new URL(url).hostname);
    const itemId = await runInTenantContext(ctx, async (db) => {
        const row = await lockVisibleRequest(db, ctx, requestId);
        await assertClientMay(ctx, requestId, factsOf(row), 'LINK');
        assertRoomForItem(await db.auditEvidenceRequestClientItem.count({ where: { tenantId: ctx.tenantId, requestId } }));
        const item = await db.auditEvidenceRequestClientItem.create({
            data: {
                tenantId: ctx.tenantId,
                requestId,
                kind: 'LINK',
                webAddress: url,
                title,
                itemDescription: description,
                addedByUserId: ctx.userId,
            },
            select: { id: true },
        });
        await logItem(db, ctx, row, 'EVIDENCE_REQUEST_CLIENT_ITEM_ADDED', item.id, 'LINK');
        return item.id;
    });
    return itemOf(ctx, requestId, itemId);
}

async function itemOf(ctx: RequestContext, requestId: string, itemId: string): Promise<ClientRequestItemView> {
    const view = await getClientEvidenceRequest(ctx, requestId);
    const item = view.items.find((i) => i.id === itemId);
    if (!item) throw notFound('Item not found');
    return item;
}

/**
 * Change what an item's adder says it is (4Um, decision 153), while it could
 * still be removed: theirs, the request Open or Returned and asked of them,
 * the item not in the register. The write is conditional on that, so an
 * acceptance that lands first wins, and the trigger refuses it after one.
 */
export async function describeClientRequestItem(
    ctx: RequestContext,
    requestId: string,
    itemId: string,
    input: { description?: string | null },
): Promise<ClientRequestItemView> {
    const description = cleanClientItemDescription(input.description);
    await runInTenantContext(ctx, async (db) => {
        const row = await lockVisibleRequest(db, ctx, requestId);
        const facts = factsOf(row);
        await assertClientMay(ctx, requestId, facts, 'READ');
        const item = await db.auditEvidenceRequestClientItem.findFirst({
            where: { id: itemId, tenantId: ctx.tenantId, requestId },
            select: { id: true, kind: true, addedByUserId: true, promotedAt: true, itemDescription: true },
        });
        if (!item) throw notFound('Item not found');
        await assertClientMayRemoveItem(
            ctx,
            requestId,
            facts,
            { addedByUserId: item.addedByUserId, promoted: item.promotedAt !== null },
            'DESCRIBE',
        );
        if (item.itemDescription === description) return;
        const changed = await db.auditEvidenceRequestClientItem.updateMany({
            where: { id: item.id, tenantId: ctx.tenantId, promotedAt: null, addedByUserId: ctx.userId },
            data: { itemDescription: description },
        });
        if (changed.count !== 1) {
            throw new ConflictError('This item changed while you were editing it. Reload the request and try again.', {
                reason: 'CLIENT_ITEM_CHANGED',
            });
        }
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_CLIENT_ITEM_DESCRIBED',
            entityType: 'AuditEvidenceRequest',
            entityId: row.id,
            details: `Description of a client ${item.kind === 'FILE' ? 'file' : 'link'} on ${evidenceRequestLabel(row.number)} ${description ? 'changed' : 'cleared'}`,
            detailsJson: {
                category: 'relationship',
                event: 'evidence_request_client_item_described',
                sourceEntity: 'AuditEvidenceRequest',
                sourceId: row.id,
                targetEntity: 'AuditEvidenceRequestClientItem',
                targetId: item.id,
                relation: 'answers',
                kind: item.kind,
                described: description !== null,
            },
        });
    });
    return itemOf(ctx, requestId, itemId);
}

/**
 * Remove an item the caller added, while the request is Open or Returned and
 * the item is not in the register. A removed upload's file record is marked
 * DELETED and its bytes dropped after the commit, unless something else holds
 * it (an identical upload elsewhere reuses a STORED record).
 */
export async function removeClientRequestItem(ctx: RequestContext, requestId: string, itemId: string): Promise<void> {
    const dropped = await runInTenantContext(ctx, async (db) => {
        const row = await lockVisibleRequest(db, ctx, requestId);
        const facts = factsOf(row);
        await assertClientMay(ctx, requestId, facts, 'READ');
        const item = await db.auditEvidenceRequestClientItem.findFirst({
            where: { id: itemId, tenantId: ctx.tenantId, requestId },
            select: { id: true, kind: true, addedByUserId: true, promotedAt: true, fileRecordId: true },
        });
        if (!item) throw notFound('Item not found');
        await assertClientMayRemoveItem(ctx, requestId, facts, {
            addedByUserId: item.addedByUserId,
            promoted: item.promotedAt !== null,
        });
        const removed = await db.auditEvidenceRequestClientItem.deleteMany({
            where: { id: item.id, tenantId: ctx.tenantId, promotedAt: null, addedByUserId: ctx.userId },
        });
        if (removed.count !== 1) {
            throw new ConflictError('This item changed while you were removing it. Reload the request and try again.', {
                reason: 'CLIENT_ITEM_CHANGED',
            });
        }
        await logItem(db, ctx, row, 'EVIDENCE_REQUEST_CLIENT_ITEM_REMOVED', item.id, item.kind);
        return claimUnheldFiles(db, {
            tenantId: ctx.tenantId,
            fileRecordIds: [item.fileRecordId],
            removing: { AuditEvidenceRequestClientItem: [item.id] },
            storedOnly: true,
            uploadedByUserId: ctx.userId,
            deletedByUserId: ctx.userId,
        });
    });
    await releaseClaimedFiles(dropped);
}

// ─── Submitting and recalling ───────────────────────────────────────

/** Submit the company's answer: at least one item, or a note. */
export async function submitClientEvidenceRequest(
    ctx: RequestContext,
    requestId: string,
    input: { responseNote?: string | null },
): Promise<ClientRequestView> {
    const note = sanitizePlainText(input.responseNote ?? '').trim().slice(0, EVIDENCE_REQUEST_TEXT_MAX) || null;
    await runInTenantContext(ctx, async (db) => {
        const row = await lockVisibleRequest(db, ctx, requestId);
        await assertClientMay(ctx, requestId, factsOf(row), 'SUBMIT');
        await assertNoFileOnItsWay(db, ctx, requestId);
        const items = await db.auditEvidenceRequestClientItem.count({ where: { tenantId: ctx.tenantId, requestId } });
        if (items === 0 && !note) {
            throw badRequest('Add a file or a link, or write a note, before submitting.', { reason: 'NOTHING_SUBMITTED' });
        }
        const changed = await db.auditEvidenceRequest.updateMany({
            where: { id: requestId, tenantId: ctx.tenantId, status: row.status },
            data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: ctx.userId, responseNote: note },
        });
        if (changed.count !== 1) throwChanged();
        await logStep(db, ctx, row, 'EVIDENCE_REQUEST_SUBMITTED', 'SUBMITTED');
    });
    await notifyEvidenceRequestStep(ctx, [requestId], 'EVIDENCE_REQUEST_SUBMITTED');
    return getClientEvidenceRequest(ctx, requestId);
}

/**
 * Take a submitted, undecided request back (decision 63): it returns to Open,
 * its submission stamps are cleared, and the auditors are told.
 */
export async function recallClientEvidenceRequest(ctx: RequestContext, requestId: string): Promise<ClientRequestView> {
    const at = new Date();
    await runInTenantContext(ctx, async (db) => {
        const row = await lockVisibleRequest(db, ctx, requestId);
        await assertClientMay(ctx, requestId, factsOf(row), 'RECALL');
        const changed = await db.auditEvidenceRequest.updateMany({
            where: { id: requestId, tenantId: ctx.tenantId, status: { in: [...CLIENT_RECALL.from] } },
            data: { status: CLIENT_RECALL.to, submittedAt: null, submittedByUserId: null },
        });
        if (changed.count !== 1) throwChanged();
        await logStep(db, ctx, row, 'EVIDENCE_REQUEST_RECALLED', CLIENT_RECALL.to);
    });
    await notifyEvidenceRequestStep(ctx, [requestId], 'EVIDENCE_REQUEST_RECALLED', { actAt: at });
    return getClientEvidenceRequest(ctx, requestId);
}

// ─── Adding colleagues ──────────────────────────────────────────────

/** An active person of the company a manager may add to a request. */
export interface ClientColleague {
    id: string;
    name: string | null;
}

/** Enough for any company's people; one more says it was cut. */
export const CLIENT_COLLEAGUE_READ_CAP = 500;

async function readActiveClients(db: PrismaTx, ctx: RequestContext, take: number) {
    return db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, role: { equals: 'CLIENT' }, status: 'ACTIVE' },
        select: { userId: true, user: { select: { name: true } } },
        orderBy: { createdAt: 'asc' },
        take,
    });
}

/**
 * The company's active people, for a Client manager's "Add colleagues" picker
 * (3c). Only a manager adds colleagues, so only a manager reads the list; a
 * contributor is told it is not found.
 */
export async function listClientColleagues(
    ctx: RequestContext,
): Promise<{ colleagues: ClientColleague[]; truncated: boolean }> {
    if (ctx.client?.level !== 'MANAGER') throw notFound('Colleagues not found');
    return runInTenantContext(ctx, async (db) => {
        const rows = await readActiveClients(db, ctx, CLIENT_COLLEAGUE_READ_CAP + 1);
        const truncated = rows.length > CLIENT_COLLEAGUE_READ_CAP;
        return {
            colleagues: rows.slice(0, CLIENT_COLLEAGUE_READ_CAP).map((m) => ({ id: m.userId, name: m.user.name })),
            truncated,
        };
    });
}

/**
 * A Client manager adds colleagues to a request (3c; decisions 46, 47, 67).
 * It only adds: nobody on the request is taken off, the people added are the
 * workspace's ACTIVE Clients, and at most five answer the request. Each person
 * added is told as an auditor's addition tells them; the auditors are told
 * only if they turned their request-status bell on (decision 69).
 */
export async function addClientRequestColleagues(
    ctx: RequestContext,
    requestId: string,
    input: { userIds: readonly string[] },
): Promise<ClientRequestView> {
    const at = new Date();
    const added = await runInTenantContext(ctx, async (db) => {
        const row = await lockVisibleRequest(db, ctx, requestId);
        const wanted = [...new Set(input.userIds)];
        const members = wanted.length
            ? await db.tenantMembership.findMany({
                  where: { tenantId: ctx.tenantId, role: { equals: 'CLIENT' }, status: 'ACTIVE', userId: { in: wanted } },
                  select: { userId: true },
                  take: wanted.length,
              })
            : [];
        const activeClientIds = new Set(members.map((m) => m.userId));
        const toAdd = await assertClientMayAddColleagues(ctx, requestId, factsOf(row), wanted, activeClientIds);
        const inserted = await db.auditEvidenceRequestRequestee.createMany({
            // In the order given, a millisecond apart: the order added is the order
            // the next primary is taken from (4Ui).
            data: toAdd.map((userId, i) => ({ tenantId: ctx.tenantId, requestId, userId, createdAt: new Date(at.getTime() + i) })),
            skipDuplicates: true,
        });
        // A colleague somebody else added in the meantime is on it already; the
        // five-person cap was read before, so a race past it is refused here.
        const now = await db.auditEvidenceRequestRequestee.count({ where: { tenantId: ctx.tenantId, requestId } });
        if (now > MAX_PEOPLE_PER_SIDE) throwChanged();
        if (inserted.count !== toAdd.length) throwChanged();
        // The people are rows of their own, so say on the request itself that it
        // changed: an auditor's edit form still open refuses to save over them.
        await db.auditEvidenceRequest.updateMany({
            where: { id: requestId, tenantId: ctx.tenantId },
            data: { updatedAt: new Date() },
        });
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_CLIENT_COLLEAGUES_ADDED',
            entityType: 'AuditEvidenceRequest',
            entityId: row.id,
            details: `Evidence request ${evidenceRequestLabel(row.number)}: colleagues added by the client`,
            detailsJson: {
                category: 'access',
                event: 'evidence_request_client_colleagues_added',
                auditId: row.auditId,
                number: row.number,
                addedUserIds: toAdd,
                by: 'client',
            },
        });
        return toAdd;
    });
    await notifyEvidenceRequestStep(ctx, [requestId], 'EVIDENCE_REQUEST_OPENED', { onlyUserIds: added, actAt: at });
    await notifyEvidenceRequestStep(ctx, [requestId], 'EVIDENCE_REQUEST_COLLEAGUES_ADDED', { actAt: at });
    return getClientEvidenceRequest(ctx, requestId);
}

function throwChanged(): never {
    throw new ConflictError('This evidence request changed while you were working on it. Reload it and try again.', {
        reason: 'EVIDENCE_REQUEST_CHANGED',
    });
}

async function logStep(
    db: PrismaTx,
    ctx: RequestContext,
    row: RequestRow,
    action: 'EVIDENCE_REQUEST_SUBMITTED' | 'EVIDENCE_REQUEST_RECALLED',
    toStatus: EvidenceRequestStatus,
): Promise<void> {
    const step = action === 'EVIDENCE_REQUEST_SUBMITTED' ? 'submit' : 'recall';
    await logEvent(db, ctx, {
        action,
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `Evidence request ${evidenceRequestLabel(row.number)}: ${step}`,
        detailsJson: {
            category: 'status_change',
            event: `evidence_request_${step}`,
            auditId: row.auditId,
            number: row.number,
            fromStatus: row.status,
            toStatus,
            by: 'client',
        },
    });
}

// ─── Downloading ────────────────────────────────────────────────────

/**
 * The bytes of a file the company uploaded to a request, for a Client who sees
 * the request. The item is read beside the request scope, and a colleague's
 * upload is refused while the firm keeps the request's files to their
 * uploaders (4Ul, decision 149); `serveClientItemFile` then passes every gate
 * a file read passes.
 */
export async function downloadClientRequestFile(ctx: RequestContext, requestId: string, itemId: string) {
    return runInTenantContext(ctx, async (db) => {
        const row = await loadVisibleRequest(db, ctx, requestId);
        const facts = factsOf(row);
        await assertClientMay(ctx, requestId, facts, 'READ');
        const item = await db.auditEvidenceRequestClientItem.findFirst({
            where: { id: itemId, tenantId: ctx.tenantId, requestId: row.id, kind: 'FILE' },
            select: { ...CLIENT_ITEM_FILE_SELECT, addedByUserId: true },
        });
        if (item) await assertClientMayDownloadItem(ctx, requestId, facts, { addedByUserId: item.addedByUserId });
        return serveClientItemFile(db, ctx, row, item);
    });
}

/**
 * The bytes of a template the firm attached (Infleqt Audit 4Uf), for a Client
 * who sees the request. Read beside the request scope; no audit row (owner
 * decision 123). The firm's own files: the downloads restriction (4Ul) never
 * stops one.
 */
export async function downloadClientRequestTemplate(ctx: RequestContext, requestId: string, templateId: string) {
    return runInTenantContext(ctx, async (db) => {
        const row = await loadVisibleRequest(db, ctx, requestId);
        await assertClientMay(ctx, requestId, factsOf(row), 'READ');
        const template = await db.auditEvidenceRequestTemplate.findFirst({
            where: { id: templateId, tenantId: ctx.tenantId, requestId: row.id },
            select: { fileRecord: { select: SERVABLE_FILE_SELECT } },
        });
        if (!template) throw notFound('Template not found');
        return serveTemplateFile(ctx, template.fileRecord);
    });
}

/** The statuses a Client's list filter offers, in the machine's order. */
export const CLIENT_LIST_STATUSES: readonly EvidenceRequestStatus[] = EVIDENCE_REQUEST_STATUSES.filter((s) =>
    (CLIENT_VISIBLE_STATUSES as readonly string[]).includes(s),
);
