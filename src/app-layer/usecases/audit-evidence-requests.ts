/**
 * EVIDENCE REQUESTS (auditor step 9, #6038; owner decisions 2026-12-01,
 * decision 10 in docs/auditor-workspace-design.md).
 *
 * The ONLY writer of `AuditEvidenceRequest`, its two participant tables, its
 * evidence links and its per-audit sequence
 * (`tests/guards/audit-evidence-request-single-write-seam.test.ts`).
 *
 *   • A request is numbered per audit, R-1, R-2…, and moves DRAFT → OPEN →
 *     SUBMITTED → ACCEPTED, with RETURNED and CANCELLED; an ACCEPTED request
 *     can be reopened. The rules are `src/lib/audit-evidence-requests/rules.ts`.
 *   • Every step is a compare-and-set on the status it read: two people acting
 *     at once cannot both win.
 *   • Requesters (one to five) are on the audit fieldwork floor; requestees
 *     (one to five once it is open) hold `evidence.upload`; nobody is on both
 *     sides. The database holds the counts and the sides again.
 *   • A draft is seen only by fieldwork holders and tells nobody.
 *   • Opening one or many requests can email the requestees: one email per
 *     person per act, listing every request the act opened for them. The
 *     description, response note and return reason are encrypted at rest and
 *     never appear in an email, a notification or an audit row.
 *   • Every step rings the bell after it commits (#6040,
 *     `notifications/evidence-request.ts`): opened, returned and reopened for
 *     the people asked, submitted for the requesters, accepted and cancelled
 *     for both, never the actor. A failed bell never undoes the step.
 *   • Linking evidence never writes the evidence row.
 *   • A completed or cancelled audit's requests are read-only.
 *   • The request list, page and form are both products'. My Day, notes,
 *     template files, tags, primary people, release dates, the per-request
 *     bell, the restrictions and the Excel export are the audit edition's only
 *     (owner decision 168): asking for one elsewhere is refused
 *     (`assertInEdition`), and an answer there leaves it out (`toView`). What
 *     is already stored stays, and a stored release date still runs.
 *   • In an audit firm's client workspace the firm restricts one request on
 *     the client (Infleqt Audit 4Ul): who sees it, who downloads its files,
 *     whether a client adds colleagues. Set on create, on edit and on the
 *     request page by whoever may edit it, before it is accepted; copied
 *     forward; every change audited (`EVIDENCE_REQUEST_RESTRICTIONS_CHANGED`).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { applyRequestBells, choicesOf, readRequestBellChoices } from '../notifications/evidence-request-bells';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { hashForLookup } from '@/lib/security/encryption';
import { logger } from '@/lib/observability/logger';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import { computePermissions } from '@/lib/tenant-context';
import { permissionsForMembership } from '@/lib/permissions';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { mayAnswerEvidenceRequest } from './evidence-requestee-eligibility';
import {
    EVIDENCE_REQUEST_TEXT_MAX,
    EVIDENCE_REQUEST_TITLE_MAX,
    EVIDENCE_REQUEST_STATUSES,
    evidenceRequestLabel,
    MAX_PEOPLE_PER_SIDE,
    NEVER_SENT_WHERE,
    maySeeEvidenceRequest,
    TRANSITION_RULES,
    offeredActions,
    peopleRefusal,
    restrictionRefusal,
    editRefusal,
    type EvidenceRequestFacts,
    type EvidenceRequestStatus,
    type EvidenceRequestTransition,
    type OfferedActions,
} from '@/lib/audit-evidence-requests/rules';
import {
    assertCanCreateEvidenceRequest,
    assertCanEditEvidenceRequest,
    assertCanLinkEvidence,
    assertCanReadEvidenceRequests,
    assertCanSetEvidenceRequestRestrictions,
    assertCanTagEvidenceRequests,
    assertCanTransitionEvidenceRequest,
} from '../policies/audit-evidence-request.policies';
import { assertCanDownloadEvidence } from '../policies/evidence.policies';
import { enqueueEmail } from '../notifications/enqueue';
import {
    buildEvidenceRequestStepDedupeKey,
    createEvidenceRequestNotifications,
    evidenceRequestRecipients,
    mayHearOfEvidenceRequest,
    type EvidenceRequestStepKind,
} from '../notifications/evidence-request';
import { logEvent } from '../events/audit';
import { enqueueKnowledgeIndexForFiles } from '../jobs/knowledge-index-enqueue';
import type { RequestContext } from '../types';
import {
    readFirmRequestFields,
    requestFirmFields,
    resolveFirmFieldInput,
    type FirmFieldDefinition,
    type FirmFieldInput,
    type FirmValueIds,
    type RequestFirmField,
} from '@/lib/audit-evidence-requests/firm-fields';
import {
    copyTemplatesInTx,
    REQUEST_TEMPLATE_CAP,
    TEMPLATE_SELECT,
    templateViewOf,
    type RequestTemplateView,
} from './evidence-request-templates';
import { CLIENT_ITEM_CAP, CLIENT_ITEM_FILE_SELECT, serveClientItemFile } from '../services/client-request-files';
import { acceptedFileRetentionInTx } from './client-file-retention';
import { fileSafetyOf, type FileSafety } from '../services/file-safety';
import { countRequestNotes } from './evidence-request-notes';
import { addTagsInTx, cleanTag, copyTagsInTx, TAG_SELECT, tagViewOf } from './evidence-request-tags';
import { REQUEST_TAG_CAP, tagKeyOf, type RequestTagView } from '@/lib/audit-evidence-requests/tags';
import {
    excerptOfReplace,
    FIND_MAX_LENGTH,
    planReplace,
    REPLACE_APPLY_MAX,
    REPLACEMENT_MAX_LENGTH,
    type ReplaceField,
    type ReplaceOptions,
    type ReplaceSkipReason,
} from '@/lib/audit-evidence-requests/find-replace';
import {
    dayAsDate,
    dayIn,
    releaseDayRefusal,
    type ReleaseFailure,
} from '@/lib/audit-evidence-requests/release';
import { env } from '@/env';
import {
    anyRestriction,
    changedRestrictions,
    NO_RESTRICTIONS,
    restrictionColumns,
    restrictionsOf,
    withRestrictions,
    type RequestRestriction,
    type RequestRestrictions,
} from '@/lib/audit-evidence-requests/restrictions';

/** At most this many requests are read in one list; one more says it was cut. */
export const EVIDENCE_REQUEST_READ_CAP = 500;
/**
 * What an act over up to 500 requests may take (4UH). Under the default five
 * seconds an import of 500 rows expired and wrote nothing.
 */
const REQUEST_BULK_TX = { timeout: 60_000, maxWait: 10_000 } as const;
/** At most this many evidence items are linked to one request. */
export const EVIDENCE_REQUEST_LINK_CAP = 100;
/** At most this many requests are opened in one act. */
export const EVIDENCE_REQUEST_OPEN_BATCH = 500;

const PERSON_SELECT = { id: true, userId: true, isPrimary: true, createdAt: true } as const;

const requestSelect = {
    id: true,
    auditId: true,
    number: true,
    title: true,
    description: true,
    controlId: true,
    auditChecklistItemId: true,
    dueDate: true,
    status: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    openedAt: true,
    openedByUserId: true,
    submittedAt: true,
    submittedByUserId: true,
    responseNote: true,
    decidedAt: true,
    decidedByUserId: true,
    returnReason: true,
    cancelledAt: true,
    firmFieldValue1Id: true,
    firmFieldValue2Id: true,
    firmFieldValue3Id: true,
    releaseOn: true,
    releaseNotifyByEmail: true,
    releaseScheduledByUserId: true,
    releaseScheduledAt: true,
    releaseFailedOn: true,
    releaseFailure: true,
    restrictClientVisibility: true,
    restrictClientDownloads: true,
    restrictClientColleagues: true,
    audit: { select: { title: true, status: true } },
    control: { select: { id: true, code: true, name: true } },
    auditChecklistItem: { select: { id: true, prompt: true } },
    // The primary first (4Ui), then in the order added.
    requesters: { select: PERSON_SELECT, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
    requestees: { select: PERSON_SELECT, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
    evidenceLinks: {
        select: { evidenceId: true, evidence: { select: { title: true } } },
        orderBy: { createdAt: 'asc' },
        take: EVIDENCE_REQUEST_LINK_CAP,
    },
    clientItems: {
        select: {
            id: true,
            kind: true,
            title: true,
            itemDescription: true,
            webAddress: true,
            addedByUserId: true,
            createdAt: true,
            promotedEvidenceId: true,
            fileRecord: { select: { originalName: true, sizeBytes: true, scanStatus: true } },
            deletedFileName: true,
            fileDeletedAt: true,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: CLIENT_ITEM_CAP,
    },
    templates: {
        select: TEMPLATE_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: REQUEST_TEMPLATE_CAP,
    },
    tags: {
        select: TAG_SELECT,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: REQUEST_TAG_CAP,
    },
} satisfies Prisma.AuditEvidenceRequestSelect;

type RequestRow = Prisma.AuditEvidenceRequestGetPayload<{ select: typeof requestSelect }>;

export interface EvidenceRequestPersonView {
    id: string;
    name: string | null;
    /** Whether they are their side's primary (4Ui); absent outside the audit edition. */
    primary?: boolean;
}

export interface EvidenceRequestView {
    id: string;
    auditId: string;
    auditTitle: string;
    number: number;
    label: string;
    title: string;
    description: string | null;
    control: { id: string; code: string | null; name: string } | null;
    checklistItem: { id: string; prompt: string } | null;
    dueDate: string | null;
    overdue: boolean;
    status: EvidenceRequestStatus;
    /**
     * In the audit edition the primary owner first, marked `primary` (4Ui),
     * then in the order added. Elsewhere in the order added, with no mark.
     */
    requesters: EvidenceRequestPersonView[];
    /** The people asked, ordered and marked as the requesters are. */
    requestees: EvidenceRequestPersonView[];
    evidence: Array<{ id: string; title: string }>;
    /**
     * What the company provided through the Client namespace (Infleqt Audit
     * 3b): uploads and web links held on the request until an acceptance puts
     * each into the register (`promotedEvidenceId`).
     */
    clientItems: Array<{
        id: string;
        kind: 'FILE' | 'LINK';
        title: string;
        /** What the client says it is (Infleqt Audit 4Um). */
        description: string | null;
        url: string | null;
        fileName: string | null;
        sizeBytes: number | null;
        /** FILE only: whether it may be opened (3H). */
        safety: FileSafety | null;
        addedBy: { id: string; name: string | null };
        createdAt: string;
        promotedEvidenceId: string | null;
        /** FILE only: when it was deleted under the period the firm keeps client files for. */
        fileDeletedAt: string | null;
    }>;
    /**
     * Files the firm attached for the client to download (Infleqt Audit 4Uf).
     * Changed by whoever may edit the request (`actions.edit`). Absent
     * outside the audit edition.
     */
    templates?: RequestTemplateView[];
    /**
     * The firm's named request fields and this request's value of each
     * (Infleqt Audit 4Ug). Empty outside an audit firm, or while the firm has
     * named none.
     */
    firmFields: RequestFirmField[];
    /**
     * The firm's tags on it (Infleqt Audit 4Uh), oldest first. Firm only: the
     * client's reads carry none. Absent outside the audit edition.
     */
    tags?: RequestTagView[];
    /** Whether the caller may put tags on and take them off (fieldwork, audit not closed). With `tags`. */
    tagsEditable?: boolean;
    /** Its audit is completed or cancelled, so nothing is imported from its files (6b). With `tags`. */
    auditClosed?: boolean;
    createdByUserId: string;
    createdAt: string;
    /** When it last changed: an edit form sends it back as `expectedUpdatedAt`. */
    updatedAt: string;
    openedAt: string | null;
    openedByUserId: string | null;
    submittedAt: string | null;
    submittedByUserId: string | null;
    responseNote: string | null;
    decidedAt: string | null;
    decidedByUserId: string | null;
    returnReason: string | null;
    cancelledAt: string | null;
    /**
     * Everybody the stamps above name, with their names, for the history: the
     * person who sent a request may since have left it. On a single read.
     */
    stampedBy?: Array<{ id: string; name: string | null }>;
    actions: OfferedActions;
    /**
     * How many notes the firm keeps on it (Infleqt Audit 4Ue): set on the list
     * for someone doing fieldwork, null for anybody else. Absent on a single
     * read and outside the audit edition.
     */
    noteCount?: number | null;
    /** Whether the caller may read and write the firm's notes on it (4Ue); never outside the audit edition. */
    notesVisible: boolean;
    /**
     * A draft's release date (Infleqt Audit 4Uj): the day it opens by itself,
     * as `scheduledBy`, with or without the opening email. Null when none;
     * absent outside the audit edition, where a stored one still runs.
     */
    release?: { on: string; notifyByEmail: boolean; scheduledBy: { id: string; name: string | null }; scheduledAt: string } | null;
    /** The last release that could not be done: its day and why (4Uj). Null when none; absent as `release` is. */
    releaseFailure?: { on: string; reason: ReleaseFailure } | null;
    /**
     * The firm's restrictions on the client (Infleqt Audit 4Ul) and whether
     * the caller may change them. On a single read in an audit firm's client
     * workspace; absent on a list and outside the audit edition, where a
     * request has no client to restrict.
     */
    clientRestrictions?: { set: RequestRestrictions; editable: boolean };
}

/** What the request rules read of a request row. */
type FactsRow = Pick<RequestRow, 'status' | 'submittedByUserId'> & {
    requesters: ReadonlyArray<{ userId: string }>;
    requestees: ReadonlyArray<{ userId: string }>;
    audit: Pick<RequestRow['audit'], 'status'>;
};

function factsOf(row: FactsRow): EvidenceRequestFacts {
    return {
        status: row.status as EvidenceRequestStatus,
        requesterIds: row.requesters.map((p) => p.userId),
        requesteeIds: row.requestees.map((p) => p.userId),
        submittedByUserId: row.submittedByUserId,
        auditReadOnly: isAuditReadOnly(row.audit.status),
    };
}

/** Open, returned or submitted past its due date, read as the UTC day. */
function isOverdue(row: Pick<RequestRow, 'dueDate' | 'status'>, now: Date): boolean {
    if (!row.dueDate) return false;
    if (row.status !== 'OPEN' && row.status !== 'RETURNED') return false;
    return row.dueDate.getTime() < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

type NameMap = ReadonlyMap<string, string | null>;

/** The people a request's stamps name: who created, sent, submitted and decided it. */
function stampedIds(row: Pick<RequestRow, 'createdByUserId' | 'openedByUserId' | 'submittedByUserId' | 'decidedByUserId'>): string[] {
    const ids = [row.createdByUserId, row.openedByUserId, row.submittedByUserId, row.decidedByUserId];
    return [...new Set(ids.filter((id): id is string => id !== null))];
}

/**
 * The names of the people on these requests, in one read. Every id comes from
 * this tenant's own participant rows, which were written only for its members.
 */
async function namesFor(db: PrismaTx, rows: readonly RequestRow[]): Promise<NameMap> {
    const ids = [
        ...new Set(
            rows.flatMap((r) => [
                ...[...r.requesters, ...r.requestees].map((p) => p.userId),
                ...stampedIds(r),
                ...r.clientItems.map((i) => i.addedByUserId),
                ...r.templates.map((t) => t.addedByUserId),
                ...(r.releaseScheduledByUserId ? [r.releaseScheduledByUserId] : []),
            ]),
        ),
    ];
    if (ids.length === 0) return new Map();
    const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true }, take: ids.length });
    return new Map(users.map((u) => [u.id, u.name]));
}

/** What every request of one answer is worded with, read once for the call. */
interface ViewContext {
    names: NameMap;
    now: Date;
    firmDefs: readonly FirmFieldDefinition[];
    /** Whether the workspace is an audit firm's: the only one shown what decision 168 keeps to it. */
    auditEdition: boolean;
}

function sideView(people: RequestRow['requesters'], v: ViewContext): EvidenceRequestPersonView[] {
    if (v.auditEdition) {
        return people.map((p) => ({ id: p.userId, name: v.names.get(p.userId) ?? null, primary: p.isPrimary }));
    }
    // The order the database counts them in (4Ui's triggers): added, then id.
    return [...people]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
        .map((p) => ({ id: p.userId, name: v.names.get(p.userId) ?? null }));
}

/** What a request's answer carries only in the audit edition (owner decision 168). */
function auditEditionView(
    ctx: RequestContext,
    row: RequestRow,
    names: NameMap,
): Pick<EvidenceRequestView, 'templates' | 'tags' | 'tagsEditable' | 'auditClosed' | 'release' | 'releaseFailure'> {
    return {
        templates: row.templates.map((t) => templateViewOf(t, names)),
        tags: row.tags.map(tagViewOf),
        tagsEditable: mayDoAuditFieldwork(ctx) && !isAuditReadOnly(row.audit.status),
        auditClosed: isAuditReadOnly(row.audit.status),
        release:
            row.releaseOn && row.releaseScheduledByUserId && row.releaseScheduledAt
                ? {
                      on: row.releaseOn.toISOString().slice(0, 10),
                      notifyByEmail: row.releaseNotifyByEmail === true,
                      scheduledBy: {
                          id: row.releaseScheduledByUserId,
                          name: names.get(row.releaseScheduledByUserId) ?? null,
                      },
                      scheduledAt: row.releaseScheduledAt.toISOString(),
                  }
                : null,
        releaseFailure:
            row.releaseFailedOn && row.releaseFailure
                ? { on: row.releaseFailedOn.toISOString().slice(0, 10), reason: row.releaseFailure as ReleaseFailure }
                : null,
    };
}

function toView(ctx: RequestContext, row: RequestRow, v: ViewContext): EvidenceRequestView {
    const iso = (d: Date | null) => (d ? d.toISOString() : null);
    const { names } = v;
    return {
        id: row.id,
        auditId: row.auditId,
        auditTitle: row.audit.title,
        number: row.number,
        label: evidenceRequestLabel(row.number),
        title: row.title,
        description: row.description,
        control: row.control ? { id: row.control.id, code: row.control.code, name: row.control.name } : null,
        checklistItem: row.auditChecklistItem
            ? { id: row.auditChecklistItem.id, prompt: row.auditChecklistItem.prompt }
            : null,
        dueDate: iso(row.dueDate),
        overdue: isOverdue(row, v.now),
        status: row.status as EvidenceRequestStatus,
        requesters: sideView(row.requesters, v),
        requestees: sideView(row.requestees, v),
        evidence: row.evidenceLinks.map((l) => ({ id: l.evidenceId, title: l.evidence.title })),
        clientItems: row.clientItems.map((i) => ({
            id: i.id,
            kind: i.kind,
            title: i.title,
            description: i.itemDescription,
            url: i.kind === 'LINK' ? i.webAddress : null,
            fileName: i.fileRecord?.originalName ?? i.deletedFileName,
            sizeBytes: i.fileRecord?.sizeBytes ?? null,
            safety: i.fileRecord ? fileSafetyOf(i.fileRecord.scanStatus) : null,
            addedBy: { id: i.addedByUserId, name: names.get(i.addedByUserId) ?? null },
            createdAt: i.createdAt.toISOString(),
            promotedEvidenceId: i.promotedEvidenceId,
            fileDeletedAt: iso(i.fileDeletedAt),
        })),
        firmFields: requestFirmFields(v.firmDefs, row),
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        openedAt: iso(row.openedAt),
        openedByUserId: row.openedByUserId,
        submittedAt: iso(row.submittedAt),
        submittedByUserId: row.submittedByUserId,
        responseNote: row.responseNote,
        decidedAt: iso(row.decidedAt),
        decidedByUserId: row.decidedByUserId,
        returnReason: row.returnReason,
        cancelledAt: iso(row.cancelledAt),
        actions: offeredActions(
            { userId: ctx.userId, permissions: ctx.permissions, appPermissions: ctx.appPermissions },
            factsOf(row),
        ),
        notesVisible: v.auditEdition && mayDoAuditFieldwork(ctx),
        ...(v.auditEdition ? auditEditionView(ctx, row, names) : {}),
    };
}

function viewer(ctx: RequestContext) {
    return { userId: ctx.userId, permissions: ctx.permissions, appPermissions: ctx.appPermissions };
}

async function isAuditEdition(ctx: RequestContext): Promise<boolean> {
    return (await readTenantEdition({ tenantId: ctx.tenantId })) === 'AUDIT';
}

/**
 * Refuse what is the audit edition's only: decision 168's release dates,
 * primary people and tags, and the restrictions on the client (4Ul), who
 * exists nowhere else. Asked in every one of these features' files after the
 * caller's own permission, so somebody without it reads the refusal they
 * always did, and before any request is read or input judged, so it says
 * nothing of either.
 */
async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

function cleanText(text: string | null | undefined): string | null {
    if (text === undefined || text === null) return null;
    const clean = sanitizePlainText(text).trim();
    return clean.length > 0 ? clean : null;
}

function cleanTitle(title: string): string {
    const clean = sanitizePlainText(title).trim();
    if (!clean) throw badRequest('An evidence request needs a title.', { reason: 'TITLE_REQUIRED' });
    return clean;
}

/**
 * Requests as their page shows them, the restrictions included. Every act
 * answers in this shape, because the page keeps the answer as the request: one
 * without the restrictions would show each switch as off.
 */
async function viewsOf(db: PrismaTx, ctx: RequestContext, rows: readonly RequestRow[]): Promise<EvidenceRequestView[]> {
    const v: ViewContext = {
        names: await namesFor(db, rows),
        now: new Date(),
        firmDefs: await readFirmRequestFields(ctx.tenantId),
        auditEdition: await isAuditEdition(ctx),
    };
    return rows.map((row) => ({
        ...toView(ctx, row, v),
        stampedBy: stampedIds(row).map((id) => ({ id, name: v.names.get(id) ?? null })),
        ...(v.auditEdition
            ? { clientRestrictions: { set: restrictionsOf(row), editable: restrictionRefusal(viewer(ctx), factsOf(row)) === null } }
            : {}),
    }));
}

async function viewOf(db: PrismaTx, ctx: RequestContext, row: RequestRow): Promise<EvidenceRequestView> {
    return (await viewsOf(db, ctx, [row]))[0];
}

async function loadRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestRow> {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { id: requestId, tenantId: ctx.tenantId, audit: { deletedAt: null } },
        select: requestSelect,
    });
    // A draft a viewer may not see reads as missing, not as forbidden.
    if (!row || !maySeeEvidenceRequest(viewer(ctx), row)) {
        throw notFound('Evidence request not found');
    }
    return row;
}

/**
 * The request for a step or a change to its evidence, its row locked until the
 * transaction ends, as the client's writes lock it (`lockVisibleRequest`): what
 * is on the request and its status are read together, so nothing lands on a
 * response somebody is submitting or deciding.
 */
async function lockRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestRow> {
    await db.$queryRaw`
        SELECT "id" FROM "AuditEvidenceRequest"
        WHERE "id" = ${requestId} AND "tenantId" = ${ctx.tenantId}
        FOR UPDATE`;
    return loadRequest(db, ctx, requestId);
}

/**
 * A request the caller may see, as its id and the people on each side (Infleqt
 * Audit 4Uk's bell). A draft the caller may not see reads as missing, as in
 * every other read; the caller asks `assertCanReadEvidenceRequests` first.
 */
export async function readVisibleEvidenceRequestPeople(
    db: PrismaTx,
    ctx: RequestContext,
    requestId: string,
): Promise<{ id: string; number: number; requesterIds: string[]; requesteeIds: string[] }> {
    const row = await loadRequest(db, ctx, requestId);
    return {
        id: row.id,
        number: row.number,
        requesterIds: row.requesters.map((p) => p.userId),
        requesteeIds: row.requestees.map((p) => p.userId),
    };
}

// ─── Reading ────────────────────────────────────────────────────────

export interface EvidenceRequestListFilters {
    auditId?: string;
    status?: EvidenceRequestStatus;
    /** Any of these audits, and any of these statuses: a list past the read cap narrows here (4UH). */
    auditIds?: readonly string[];
    statuses?: readonly string[];
    /** Requests the caller is a requester or a requestee on. */
    mine?: 'REQUESTER' | 'REQUESTEE';
    overdue?: boolean;
    /** Requests holding this value of the firm's field in that slot (4Ug). */
    firmField1?: string;
    firmField2?: string;
    firmField3?: string;
    /** Requests carrying this tag, by key (4Uh). Refused outside the audit edition, which has no tags. */
    tag?: string;
}

/** At most this many audits are offered as filters when a list was cut. */
const LIST_AUDITS_CAP = 500;

/**
 * The requests the caller may see, newest audit first and by number within
 * one, so a list cut at the read cap loses the oldest audits, never this
 * year's. A cut list also names every audit that has requests (`audits`), so
 * the screen can offer one the rows no longer show.
 */
export async function listEvidenceRequests(
    ctx: RequestContext,
    filters: EvidenceRequestListFilters,
): Promise<{ requests: EvidenceRequestView[]; truncated: boolean; audits?: Array<{ id: string; title: string }> }> {
    assertCanReadEvidenceRequests(ctx);
    const auditEdition = await isAuditEdition(ctx);
    // An empty list would read as "no request carries it".
    if (filters.tag && !auditEdition) throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    const seeDrafts = mayDoAuditFieldwork(ctx);
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const where: Prisma.AuditEvidenceRequestWhereInput = {
        tenantId: ctx.tenantId,
        audit: { deletedAt: null },
        ...(filters.auditId ? { auditId: filters.auditId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(!seeDrafts ? { NOT: NEVER_SENT_WHERE } : {}),
        AND: [
            filters.auditIds ? { auditId: { in: [...filters.auditIds] } } : {},
            filters.statuses ? { status: { in: EVIDENCE_REQUEST_STATUSES.filter((s) => filters.statuses!.includes(s)) } } : {},
        ],
        ...(filters.mine === 'REQUESTER' ? { requesters: { some: { userId: ctx.userId } } } : {}),
        ...(filters.mine === 'REQUESTEE' ? { requestees: { some: { userId: ctx.userId } } } : {}),
        ...(filters.overdue
            ? { dueDate: { lt: today }, status: { in: ['OPEN', 'RETURNED'] } }
            : {}),
        ...(filters.firmField1 ? { firmFieldValue1Id: filters.firmField1 } : {}),
        ...(filters.firmField2 ? { firmFieldValue2Id: filters.firmField2 } : {}),
        ...(filters.firmField3 ? { firmFieldValue3Id: filters.firmField3 } : {}),
        ...(filters.tag ? { tags: { some: { tagKey: tagKeyOf(filters.tag) } } } : {}),
    };
    if (filters.status === 'DRAFT' && !seeDrafts) return { requests: [], truncated: false };
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.auditEvidenceRequest.findMany({
            where,
            select: requestSelect,
            orderBy: [{ audit: { createdAt: 'desc' } }, { auditId: 'desc' }, { number: 'asc' }],
            take: EVIDENCE_REQUEST_READ_CAP + 1,
        });
        const truncated = rows.length > EVIDENCE_REQUEST_READ_CAP;
        const kept = rows.slice(0, EVIDENCE_REQUEST_READ_CAP);
        const v: ViewContext = {
            names: await namesFor(db, kept),
            now,
            firmDefs: await readFirmRequestFields(ctx.tenantId),
            auditEdition,
        };
        // The firm's notes are counted only for someone who may read them (4Ue).
        const noteCounts = auditEdition && seeDrafts ? await countRequestNotes(db, ctx, kept.map((r) => r.id)) : null;
        const requests = kept.map((r) => ({
            ...toView(ctx, r, v),
            ...(auditEdition ? { noteCount: noteCounts ? (noteCounts.get(r.id) ?? 0) : null } : {}),
        }));
        if (!truncated) return { requests, truncated };
        const audits = await db.audit.findMany({
            where: {
                tenantId: ctx.tenantId,
                deletedAt: null,
                evidenceRequests: { some: !seeDrafts ? { NOT: NEVER_SENT_WHERE } : {} },
            },
            select: { id: true, title: true },
            orderBy: { createdAt: 'desc' },
            take: LIST_AUDITS_CAP,
        });
        return { requests, truncated, audits };
    });
}

/**
 * The firm's named request fields with their lists (Infleqt Audit 4Ug), for
 * the request form and anybody who reads requests: empty outside an audit
 * firm. Retired values are included, marked, so a form can show one a request
 * still holds; it offers only live ones.
 */
export async function listFirmRequestFields(ctx: RequestContext): Promise<{ fields: FirmFieldDefinition[] }> {
    assertCanReadEvidenceRequests(ctx);
    return { fields: await readFirmRequestFields(ctx.tenantId) };
}

export async function getEvidenceRequest(ctx: RequestContext, requestId: string): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => viewOf(db, ctx, await loadRequest(db, ctx, requestId)));
}

// ─── People ─────────────────────────────────────────────────────────

interface Eligibility {
    requester: ReadonlySet<string>;
    requestee: ReadonlySet<string>;
}

/**
 * Who among `userIds` may stand on each side, from their own permissions: a
 * requester is an ACTIVE member on the audit fieldwork floor; a requestee is
 * `mayAnswerEvidenceRequest`'s (an ACTIVE member holding `evidence.upload`, or
 * an ACTIVE Client; in an audit firm's client workspace, an ACTIVE Client
 * only: Infleqt Audit 2b, 3d). A Client holds no permission key and answers
 * only the requests asked of it, through its own namespace
 * (`src/lib/client/scope-rules.ts`). One read for any number of people.
 */
async function readEligibility(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Eligibility> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return { requester: new Set(), requestee: new Set() };
    const memberships = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, userId: { in: ids }, status: 'ACTIVE' },
        select: { userId: true, role: true, customRole: { select: { baseRole: true, permissionsJson: true } } },
        take: ids.length,
    });
    const edition = await readTenantEdition({ tenantId: ctx.tenantId });
    const requester = new Set<string>();
    const requestee = new Set<string>();
    for (const m of memberships) {
        const appPermissions = permissionsForMembership(m);
        if (mayDoAuditFieldwork({ permissions: computePermissions(m.customRole?.baseRole ?? m.role), appPermissions })) {
            requester.add(m.userId);
        }
        if (mayAnswerEvidenceRequest(m, edition)) requestee.add(m.userId);
    }
    return { requester, requestee };
}

/** The people on a request, judged against `eligibility`. Throws on the first problem. */
function assertPeopleFit(
    eligibility: Eligibility,
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
    status: EvidenceRequestStatus,
): void {
    const refusal = peopleRefusal(requesterIds, requesteeIds, status);
    if (refusal === 'NO_REQUESTEE') {
        throw badRequest('Name at least one person to answer the request before opening it.', { reason: refusal });
    }
    if (refusal === 'TOO_MANY_REQUESTERS') {
        throw badRequest('An evidence request can have at most five requesters.', { reason: refusal });
    }
    if (refusal === 'TOO_MANY_REQUESTEES') {
        throw badRequest('An evidence request can be sent to at most five people.', { reason: refusal });
    }
    if (refusal === 'ON_BOTH_SIDES') {
        throw badRequest('Nobody can be both a requester and someone the request is sent to.', { reason: refusal });
    }
    if (requesterIds.some((id) => !eligibility.requester.has(id))) {
        throw badRequest('Every requester must be an active member who does audit fieldwork.', {
            reason: 'REQUESTER_NOT_ELIGIBLE',
        });
    }
    if (requesteeIds.some((id) => !eligibility.requestee.has(id))) {
        throw badRequest('Every person a request is sent to must be an active member who can upload evidence, or a client.', {
            reason: 'REQUESTEE_NOT_ELIGIBLE',
        });
    }
}

async function assertPeople(
    db: PrismaTx,
    ctx: RequestContext,
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
    status: EvidenceRequestStatus,
): Promise<void> {
    assertPeopleFit(await readEligibility(db, ctx, [...requesterIds, ...requesteeIds]), requesterIds, requesteeIds, status);
}

async function replacePeople(
    db: PrismaTx,
    ctx: RequestContext,
    requestId: string,
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
): Promise<void> {
    // Removals first, so a person moving sides never sits on both for the trigger.
    await db.auditEvidenceRequestRequester.deleteMany({
        where: { tenantId: ctx.tenantId, requestId, userId: { notIn: [...requesterIds] } },
    });
    await db.auditEvidenceRequestRequestee.deleteMany({
        where: { tenantId: ctx.tenantId, requestId, userId: { notIn: [...requesteeIds] } },
    });
    // A millisecond apart in the order given, so "the order added" is an order
    // (4Ui: the next person in it becomes primary when the primary leaves).
    const at = Date.now();
    if (requesterIds.length > 0) {
        await db.auditEvidenceRequestRequester.createMany({
            data: requesterIds.map((userId, i) => ({ tenantId: ctx.tenantId, requestId, userId, createdAt: new Date(at + i) })),
            skipDuplicates: true,
        });
    }
    if (requesteeIds.length > 0) {
        await db.auditEvidenceRequestRequestee.createMany({
            data: requesteeIds.map((userId, i) => ({ tenantId: ctx.tenantId, requestId, userId, createdAt: new Date(at + i) })),
            skipDuplicates: true,
        });
    }
}

/**
 * Move a side's primary to the person chosen (4Ui). The database keeps one
 * primary on every side with people (first added by default, the next in
 * order when the primary leaves), so a writer only ever moves it: unset the
 * current one, then set the chosen one; the deferred check holds the pair.
 */
async function movePrimaries(
    db: PrismaTx,
    ctx: RequestContext,
    requestId: string,
    chosen: { requester?: string | null; requestee?: string | null },
): Promise<void> {
    const where = { tenantId: ctx.tenantId, requestId };
    if (chosen.requester) {
        await db.auditEvidenceRequestRequester.updateMany({
            where: { ...where, isPrimary: true, userId: { not: chosen.requester } },
            data: { isPrimary: false },
        });
        await db.auditEvidenceRequestRequester.updateMany({
            where: { ...where, userId: chosen.requester, isPrimary: false },
            data: { isPrimary: true },
        });
    }
    if (chosen.requestee) {
        await db.auditEvidenceRequestRequestee.updateMany({
            where: { ...where, isPrimary: true, userId: { not: chosen.requestee } },
            data: { isPrimary: false },
        });
        await db.auditEvidenceRequestRequestee.updateMany({
            where: { ...where, userId: chosen.requestee, isPrimary: false },
            data: { isPrimary: true },
        });
    }
}

/** A chosen primary must be one of that side's people (4Ui). */
function assertPrimariesOnRequest(
    chosen: { requester?: string | null; requestee?: string | null },
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
): void {
    if (
        (chosen.requester && !requesterIds.includes(chosen.requester)) ||
        (chosen.requestee && !requesteeIds.includes(chosen.requestee))
    ) {
        throw badRequest('The primary person must be one of the people on that side of the request.', {
            reason: 'PRIMARY_NOT_ON_REQUEST',
        });
    }
}

// ─── Creating ───────────────────────────────────────────────────────

export interface CreateEvidenceRequestInput {
    auditId: string;
    title: string;
    description?: string | null;
    controlId?: string | null;
    auditChecklistItemId?: string | null;
    dueDate?: string | null;
    /** The creator is always a requester; these are the others. */
    requesterIds?: string[];
    requesteeIds?: string[];
    /** The primary owner and primary requestee (4Ui); the first of each side when absent. Audit edition only. */
    primaryRequesterId?: string | null;
    primaryRequesteeId?: string | null;
    /** Open it now rather than keep it as a draft. */
    open?: boolean;
    /** When opening: email the people it is sent to. */
    notifyByEmail?: boolean;
    /** Year-on-year (1d): the prior audit's request this draft was copied from, recorded on its audit row. */
    copiedFrom?: { auditId: string; requestId: string };
    /** The firm's request fields (4Ug): a value id per slot. Checked by the caller (`firmValuesFor`). */
    firmValues?: Partial<FirmValueIds>;
    /** As the API sends them; `createEvidenceRequest` resolves them into `firmValues`. */
    firmFields?: FirmFieldInput;
    /** Tags typed on the form (4Uh); put on by `createEvidenceRequest` for someone doing fieldwork. Audit edition only. */
    tags?: string[];
    /** A draft's release date (4Uj); refused with `open`. Audit edition only. */
    release?: ReleaseInput | null;
    /** The firm's restrictions on the client (4Ul); off unless named. Audit edition only. */
    restrictions?: Partial<Record<RequestRestriction, boolean>>;
}

async function assertAuditWritable(db: PrismaTx, ctx: RequestContext, auditId: string) {
    const audit = await db.audit.findFirst({
        where: { id: auditId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true, title: true, status: true },
    });
    if (!audit) throw notFound('Audit not found');
    if (isAuditReadOnly(audit.status)) {
        throw new ConflictError('This audit is completed or cancelled, so its evidence requests can no longer change.', {
            reason: 'AUDIT_READ_ONLY',
        });
    }
    return audit;
}

async function assertPointers(
    db: PrismaTx,
    ctx: RequestContext,
    auditId: string,
    controlId: string | null | undefined,
    checklistItemId: string | null | undefined,
): Promise<void> {
    if (controlId) {
        const control = await db.control.findFirst({
            where: { id: controlId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true },
        });
        if (!control) throw notFound('Control not found');
    }
    if (checklistItemId) {
        const item = await db.auditChecklistItem.findFirst({
            where: { id: checklistItemId, tenantId: ctx.tenantId, auditId },
            select: { id: true },
        });
        if (!item) throw notFound('Checklist item not found');
    }
}

function parseDue(dueDate: string | null | undefined): Date | null {
    if (!dueDate) return null;
    const d = new Date(dueDate);
    if (Number.isNaN(d.getTime())) throw badRequest('The due date is not a valid date.', { reason: 'DUE_DATE_INVALID' });
    return d;
}

/** Both sides' people as a new request holds them: the creator first, nobody twice. */
function peopleOf(ctx: RequestContext, input: CreateEvidenceRequestInput) {
    return {
        requesterIds: [...new Set([ctx.userId, ...(input.requesterIds ?? [])])],
        requesteeIds: [...new Set(input.requesteeIds ?? [])],
    };
}

/** The columns of a new request, one at a time or in a batch. */
function newRequestData(ctx: RequestContext, input: CreateEvidenceRequestInput, number: number, now: Date) {
    const status: EvidenceRequestStatus = input.open ? 'OPEN' : 'DRAFT';
    return {
        tenantId: ctx.tenantId,
        auditId: input.auditId,
        number,
        title: cleanTitle(input.title),
        description: cleanText(input.description),
        controlId: input.controlId ?? null,
        auditChecklistItemId: input.auditChecklistItemId ?? null,
        dueDate: parseDue(input.dueDate),
        status,
        createdByUserId: ctx.userId,
        ...(status === 'OPEN' ? { openedAt: now, openedByUserId: ctx.userId } : {}),
        ...(input.firmValues ?? {}),
        ...restrictionColumns(withRestrictions(NO_RESTRICTIONS, input.restrictions)),
    };
}

/** The audit row every new request gets, however it was made. */
async function logCreated(
    db: PrismaTx,
    ctx: RequestContext,
    input: CreateEvidenceRequestInput,
    row: { id: string; number: number },
): Promise<void> {
    const { requesterIds, requesteeIds } = peopleOf(ctx, input);
    const restrictions = withRestrictions(NO_RESTRICTIONS, input.restrictions);
    await logEvent(db, ctx, {
        action: 'EVIDENCE_REQUEST_CREATED',
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `Evidence request ${evidenceRequestLabel(row.number)} created`,
        detailsJson: {
            category: 'custom',
            event: 'evidence_request_created',
            auditId: input.auditId,
            number: row.number,
            status: input.open ? 'OPEN' : 'DRAFT',
            requesterCount: requesterIds.length,
            requesteeCount: requesteeIds.length,
            // The restrictions a request starts with are recorded with it (4Ul).
            ...(anyRestriction(restrictions) ? { restrictions: { ...restrictions } } : {}),
            ...(input.copiedFrom
                ? { copiedFromAuditId: input.copiedFrom.auditId, copiedFromRequestId: input.copiedFrom.requestId }
                : {}),
        },
    });
}

/** The next `count` request numbers of an audit, taken together; returns the last. */
async function takeNumbers(db: PrismaTx, ctx: RequestContext, auditId: string, count: number): Promise<number> {
    const seq = await db.auditEvidenceRequestSequence.upsert({
        where: { tenantId_auditId: { tenantId: ctx.tenantId, auditId } },
        create: { tenantId: ctx.tenantId, auditId, lastValue: count },
        update: { lastValue: { increment: count } },
    });
    return seq.lastValue;
}

/** Inside a transaction: create one request, its people and pointers checked here, and return its id. */
export async function createEvidenceRequestInTx(db: PrismaTx, ctx: RequestContext, input: CreateEvidenceRequestInput): Promise<string> {
    const { requesterIds, requesteeIds } = peopleOf(ctx, input);
    await assertPeople(db, ctx, requesterIds, requesteeIds, input.open ? 'OPEN' : 'DRAFT');
    const primaries = { requester: input.primaryRequesterId, requestee: input.primaryRequesteeId };
    assertPrimariesOnRequest(primaries, requesterIds, requesteeIds);
    await assertPointers(db, ctx, input.auditId, input.controlId, input.auditChecklistItemId);

    const number = await takeNumbers(db, ctx, input.auditId, 1);
    const row = await db.auditEvidenceRequest.create({
        data: newRequestData(ctx, input, number, new Date()),
        select: { id: true, number: true },
    });
    await replacePeople(db, ctx, row.id, requesterIds, requesteeIds);
    await movePrimaries(db, ctx, row.id, primaries);
    await logCreated(db, ctx, input, row);
    return row.id;
}

/** A request a batch made, with what its audit row is written from. */
interface MadeRequest {
    id: string;
    number: number;
    input: CreateEvidenceRequestInput;
}

/**
 * Inside a transaction: create up to 500 requests of one audit, returning
 * them in the order given (4UH). The caller has checked every person,
 * control and field value; an import and a copy forward do that for all their
 * rows at once. The rows and their people go in together: one request at a
 * time took ten statements each, and 500 of them outlived the transaction.
 * The caller writes their audit rows after the commit (`logCreatedTogether`):
 * the audit's request numbers stay locked until then, and nobody else can add
 * a request to it.
 */
async function createEvidenceRequestsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    auditId: string,
    inputs: readonly CreateEvidenceRequestInput[],
): Promise<MadeRequest[]> {
    if (inputs.length === 0) return [];
    const last = await takeNumbers(db, ctx, auditId, inputs.length);
    const now = new Date();
    const made = inputs.map((input, i) => ({ input: { ...input, auditId }, id: randomUUID(), number: last - inputs.length + 1 + i }));
    await db.auditEvidenceRequest.createMany({
        data: made.map(({ input, id, number }) => ({ id, ...newRequestData(ctx, input, number, now) })),
    });

    // The first person written on an empty side becomes its primary (4Ui), so
    // the chosen one is written first; `createdAt` keeps the order given.
    const sideOf = (requestId: string, ids: readonly string[], primary: string | null | undefined) => {
        const rows = ids.map((userId, i) => ({ tenantId: ctx.tenantId, requestId, userId, createdAt: new Date(now.getTime() + i) }));
        return primary ? [...rows.filter((r) => r.userId === primary), ...rows.filter((r) => r.userId !== primary)] : rows;
    };
    const requesters = made.flatMap(({ input, id }) => sideOf(id, peopleOf(ctx, input).requesterIds, input.primaryRequesterId));
    const requestees = made.flatMap(({ input, id }) => sideOf(id, peopleOf(ctx, input).requesteeIds, input.primaryRequesteeId));
    await db.auditEvidenceRequestRequester.createMany({ data: requesters });
    if (requestees.length > 0) await db.auditEvidenceRequestRequestee.createMany({ data: requestees });
    return made;
}

/**
 * The audit row of each request a batch made, after its transaction committed.
 * The requests stand by then, so a row that cannot be written is logged and
 * never undoes them or stops the act's own notices; the act's summary row and
 * the data layer's record of the insert still name the import or the copy.
 */
async function logCreatedTogether(ctx: RequestContext, made: readonly MadeRequest[]): Promise<void> {
    let written = 0;
    try {
        await runInTenantContext(ctx, async (db) => {
            for (const { input, id, number } of made) {
                await logCreated(db, ctx, input, { id, number });
                written += 1;
            }
        }, REQUEST_BULK_TX);
    } catch (err) {
        logger.error('evidence requests were created but not every audit row was written', {
            component: 'audit-evidence-requests',
            tenantId: ctx.tenantId,
            made: made.length,
            written,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * A form opened before decision 168's gates named the first person of each side
 * as its primary, chosen or not. That is what the database does by itself, so
 * outside the audit edition it is taken as nothing named; any other choice
 * stays, and is refused.
 */
async function withoutDefaultPrimaries<T extends { primaryRequesterId?: string | null; primaryRequesteeId?: string | null }>(
    ctx: RequestContext,
    input: T,
    first: { requester: string | undefined; requestee: string | undefined },
): Promise<T> {
    const names = (id: string | null | undefined, side: string | undefined) => typeof id === 'string' && id === side;
    const requester = names(input.primaryRequesterId, first.requester);
    const requestee = names(input.primaryRequesteeId, first.requestee);
    if ((!requester && !requestee) || (await isAuditEdition(ctx))) return input;
    return {
        ...input,
        ...(requester ? { primaryRequesterId: undefined } : {}),
        ...(requestee ? { primaryRequesteeId: undefined } : {}),
    };
}

export async function createEvidenceRequest(
    ctx: RequestContext,
    asked: CreateEvidenceRequestInput,
): Promise<EvidenceRequestView> {
    await assertCanCreateEvidenceRequest(ctx, asked.auditId);
    const input = await withoutDefaultPrimaries(ctx, asked, { requester: ctx.userId, requestee: asked.requesteeIds?.[0] });
    // Asked only when something of the audit edition's is; a plain request is both products'.
    if (
        input.release ||
        input.primaryRequesterId ||
        input.primaryRequesteeId ||
        (input.tags ?? []).length > 0 ||
        anyRestriction(withRestrictions(NO_RESTRICTIONS, input.restrictions))
    ) {
        await assertInEdition(ctx);
    }
    const firmValues = input.firmFields ? await firmValuesFor(ctx, input.firmFields) : undefined;
    const tags = input.tags ?? [];
    if (tags.length > 0) {
        await assertCanTagEvidenceRequests(ctx, input.auditId);
        tags.forEach(cleanTag);
    }
    if (input.open && input.release) {
        throw badRequest('A request opened now cannot also have a release date.', { reason: 'RELEASE_WITH_OPEN' });
    }
    const view = await runInTenantContext(ctx, async (db) => {
        await assertAuditWritable(db, ctx, input.auditId);
        const id = await createEvidenceRequestInTx(db, ctx, { ...input, firmValues });
        if (input.release) await scheduleReleaseInTx(db, ctx, [await loadRequest(db, ctx, id)], input.release, new Date());
        const tagged = await addTagsInTx(db, ctx, id, tags);
        if (tagged > 0) {
            await logEvent(db, ctx, {
                action: 'EVIDENCE_REQUEST_TAG_ADDED',
                entityType: 'AuditEvidenceRequest',
                entityId: id,
                details: `${tagged} tag(s) put on a new evidence request`,
                detailsJson: { category: 'custom', event: 'evidence_request_tag_added', auditId: input.auditId, tagCount: tagged },
            });
        }
        return viewOf(db, ctx, await loadRequest(db, ctx, id));
    });
    if (input.open && input.notifyByEmail) await emailOpenedRequests(ctx, [view.id]);
    if (input.open) await notifyEvidenceRequestStep(ctx, [view.id], 'EVIDENCE_REQUEST_OPENED');
    return view;
}

// ─── Editing ────────────────────────────────────────────────────────

export interface UpdateEvidenceRequestInput {
    title?: string;
    description?: string | null;
    controlId?: string | null;
    auditChecklistItemId?: string | null;
    dueDate?: string | null;
    requesterIds?: string[];
    requesteeIds?: string[];
    /** Move a side's primary (4Ui) to one of its people; absent keeps it. Audit edition only. */
    primaryRequesterId?: string;
    primaryRequesteeId?: string;
    /** The firm's request fields (4Ug): a value id per slot, null to clear, absent to keep. */
    firmFields?: FirmFieldInput;
    /** A draft's release date (4Uj): a day to schedule it, null to clear it, absent to keep. Audit edition only. */
    release?: ReleaseInput | null;
    /** The firm's restrictions on the client (4Ul): each switch named is set, the rest kept. */
    restrictions?: Partial<Record<RequestRestriction, boolean>>;
    /**
     * The `updatedAt` of the request the caller edited from. A request changed
     * since is refused (`EVIDENCE_REQUEST_CHANGED`) rather than overwritten.
     * Absent, the edit is judged against the request as it is now.
     */
    expectedUpdatedAt?: string;
}

/**
 * The column values a write's field input asks for, held to the firm's own
 * fields: a live value of the named field in each slot (`current` lets a
 * write keep a value retired since it was set). Refused with 400 otherwise.
 */
async function firmValuesFor(
    ctx: RequestContext,
    input: FirmFieldInput,
    current?: Partial<FirmValueIds>,
): Promise<Partial<FirmValueIds>> {
    const defs = await readFirmRequestFields(ctx.tenantId);
    const out = resolveFirmFieldInput(defs, input, current);
    if ('refusal' in out) {
        throw badRequest('That value is not on the firm’s list for this field.', {
            reason: out.refusal.reason,
            slot: out.refusal.slot,
        });
    }
    return out.data;
}

/** The prior request's primary on a side, when the copy keeps that person (4Ui). */
function keptPrimary(prior: ReadonlyArray<{ userId: string; isPrimary: boolean }>, kept: readonly string[]): string | null {
    const primary = prior.find((p) => p.isPrimary)?.userId;
    return primary && kept.includes(primary) ? primary : null;
}

/** A copied request's values that are still live values of a named field of the firm. */
function liveFirmValues(defs: readonly FirmFieldDefinition[], row: Partial<FirmValueIds>): Partial<FirmValueIds> {
    const kept: Partial<FirmValueIds> = {};
    for (const d of defs) {
        if (!d.name) continue;
        const column = `firmFieldValue${d.slot}Id` as keyof FirmValueIds;
        const id = row[column];
        if (id && d.values.some((v) => v.id === id && !v.retired)) kept[column] = id;
    }
    return kept;
}

export async function updateEvidenceRequest(
    ctx: RequestContext,
    requestId: string,
    asked: UpdateEvidenceRequestInput,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    // Only beside the side's own list: a primary sent alone is a choice.
    const input = await withoutDefaultPrimaries(ctx, asked, { requester: asked.requesterIds?.[0], requestee: asked.requesteeIds?.[0] });
    // Clearing a date is refused too: elsewhere nobody is shown one to clear.
    if (input.restrictions || input.release !== undefined || input.primaryRequesterId || input.primaryRequesteeId) {
        await assertInEdition(ctx);
    }
    const editedAt = new Date();
    const { view, added } = await runInTenantContext(ctx, async (db) => {
        const row = await loadRequest(db, ctx, requestId);
        await assertCanEditEvidenceRequest(ctx, requestId, factsOf(row));
        // A form filled before somebody else's change would put the old values
        // back, a lifted restriction and a removed colleague included.
        if (input.expectedUpdatedAt && new Date(input.expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) throwChanged();
        await assertPointers(db, ctx, row.auditId, input.controlId, input.auditChecklistItemId);

        const peopleChanged = input.requesterIds !== undefined || input.requesteeIds !== undefined;
        const primaries = { requester: input.primaryRequesterId, requestee: input.primaryRequesteeId };
        const requesterIds = input.requesterIds !== undefined
            ? [...new Set(input.requesterIds)]
            : row.requesters.map((p) => p.userId);
        const requesteeIds = input.requesteeIds !== undefined
            ? [...new Set(input.requesteeIds)]
            : row.requestees.map((p) => p.userId);
        if (peopleChanged) {
            if (requesterIds.length === 0) {
                throw badRequest('An evidence request needs at least one requester.', { reason: 'NO_REQUESTER' });
            }
            await assertPeople(db, ctx, requesterIds, requesteeIds, row.status as EvidenceRequestStatus);
        }
        assertPrimariesOnRequest(primaries, requesterIds, requesteeIds);
        const primaryChanged =
            (!!primaries.requester && row.requesters.find((p) => p.isPrimary)?.userId !== primaries.requester) ||
            (!!primaries.requestee && row.requestees.find((p) => p.isPrimary)?.userId !== primaries.requestee);

        const data: Prisma.AuditEvidenceRequestUpdateManyMutationInput & {
            controlId?: string | null;
            auditChecklistItemId?: string | null;
        } & Partial<FirmValueIds> = {};
        if (input.title !== undefined) data.title = cleanTitle(input.title);
        if (input.description !== undefined) data.description = cleanText(input.description);
        if (input.dueDate !== undefined) data.dueDate = parseDue(input.dueDate);
        if (input.controlId !== undefined) data.controlId = input.controlId;
        if (input.auditChecklistItemId !== undefined) data.auditChecklistItemId = input.auditChecklistItemId;
        if (input.firmFields) Object.assign(data, await firmValuesFor(ctx, input.firmFields, row));

        // Every edit moves `updatedAt`, one that changes only the people too, so
        // a form filled before it is refused.
        const changed = await db.auditEvidenceRequest.updateMany({
            where: { id: requestId, tenantId: ctx.tenantId, status: row.status, updatedAt: row.updatedAt },
            data: { ...data, updatedAt: editedAt },
        });
        if (changed.count !== 1) throwChanged();
        if (peopleChanged) await replacePeople(db, ctx, requestId, requesterIds, requesteeIds);
        if (primaryChanged || peopleChanged) await movePrimaries(db, ctx, requestId, primaries);
        // The release date last, so it is judged against the people just saved.
        if (input.release) await scheduleReleaseInTx(db, ctx, [await loadRequest(db, ctx, requestId)], input.release, editedAt);
        if (input.release === null) await clearReleaseInTx(db, ctx, [row]);
        // Restrictions are their own audited change (4Ul); the edit rule above already admitted the caller.
        if (input.restrictions) await applyRestrictionsInTx(db, ctx, row, input.restrictions);

        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_UPDATED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Evidence request ${evidenceRequestLabel(row.number)} updated`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_request_updated',
                auditId: row.auditId,
                changedFields: [
                    ...Object.keys(data),
                    ...(peopleChanged ? ['people'] : []),
                    ...(primaryChanged ? ['primary'] : []),
                ].sort(),
            },
        });
        // People newly asked on a request that is out with the client hear of it
        // as an opening; a draft tells nobody, and removing someone tells nobody.
        const before = new Set(row.requestees.map((p) => p.userId));
        const asked = row.status === 'OPEN' || row.status === 'RETURNED'
            ? requesteeIds.filter((id) => !before.has(id))
            : [];
        return { view: await viewOf(db, ctx, await loadRequest(db, ctx, requestId)), added: asked };
    });
    if (added.length > 0) {
        await notifyEvidenceRequestStep(ctx, [requestId], 'EVIDENCE_REQUEST_OPENED', { onlyUserIds: added, actAt: editedAt });
    }
    return view;
}

function throwChanged(): never {
    throw new ConflictError('This evidence request changed while you were working on it. Reload it and try again.', {
        reason: 'EVIDENCE_REQUEST_CHANGED',
    });
}

// ─── Restrictions on the client (Infleqt Audit 4Ul) ─────────────────

/**
 * Inside a transaction: set the switches `input` names on a request the caller
 * was admitted to, if any changes, and record the change with what it was
 * before and after. A compare-and-set on the status and the switches read, so
 * two people changing them at once cannot both win.
 */
async function applyRestrictionsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    row: RequestRow,
    input: Partial<Record<RequestRestriction, boolean>>,
): Promise<boolean> {
    const before = restrictionsOf(row);
    const after = withRestrictions(before, input);
    const changed = changedRestrictions(before, after);
    if (changed.length === 0) return false;
    const written = await db.auditEvidenceRequest.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: row.status, ...restrictionColumns(before) },
        data: restrictionColumns(after),
    });
    if (written.count !== 1) throwChanged();
    await logEvent(db, ctx, {
        action: 'EVIDENCE_REQUEST_RESTRICTIONS_CHANGED',
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `Evidence request ${evidenceRequestLabel(row.number)}: restrictions on the client changed`,
        detailsJson: {
            category: 'access',
            event: 'evidence_request_restrictions_changed',
            auditId: row.auditId,
            number: row.number,
            changed,
            before: { ...before },
            after: { ...after },
        },
    });
    return true;
}

/**
 * Set a request's restrictions on the client (Infleqt Audit 4Ul; decisions
 * 148-151) from its page: whoever may edit it, at any status before it is
 * accepted, audit edition only. A switch left out keeps its value; nothing
 * changed writes nothing. Nobody is told: a restriction takes away from the
 * client, and the page they open shows it.
 */
export async function setEvidenceRequestRestrictions(
    ctx: RequestContext,
    requestId: string,
    input: Partial<Record<RequestRestriction, boolean>>,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await loadRequest(db, ctx, requestId);
        await assertCanSetEvidenceRequestRestrictions(ctx, requestId, factsOf(row));
        await applyRestrictionsInTx(db, ctx, row, input);
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
}

// ─── Opening ────────────────────────────────────────────────────────

/**
 * Open one or many drafts. Each must be the caller's to open, name at least
 * one person to answer it, and still be a draft when written. All or none.
 */
export async function openEvidenceRequests(
    ctx: RequestContext,
    input: { requestIds: string[]; notifyByEmail: boolean },
    /**
     * The release job's opening (4Uj): each request must still be a draft this
     * caller scheduled for `dueOn` or earlier, or nothing is opened
     * (`RELEASE_CHANGED`). Only `jobs/evidence-request-release.ts` passes it.
     */
    release?: { dueOn: string },
): Promise<{ opened: EvidenceRequestView[] }> {
    assertCanReadEvidenceRequests(ctx);
    const ids = [...new Set(input.requestIds)];
    if (ids.length === 0) throw badRequest('Choose at least one evidence request to open.', { reason: 'NOTHING_TO_OPEN' });
    if (ids.length > EVIDENCE_REQUEST_OPEN_BATCH) {
        throw badRequest('At most 500 evidence requests can be opened at once.', { reason: 'TOO_MANY_TO_OPEN' });
    }
    const opened = await runInTenantContext(ctx, async (db) => {
        const rows = await db.auditEvidenceRequest.findMany({
            where: { id: { in: ids }, tenantId: ctx.tenantId, audit: { deletedAt: null } },
            select: requestSelect,
            take: ids.length,
        });
        const visible = rows.filter((r) => maySeeEvidenceRequest(viewer(ctx), r));
        if (visible.length !== ids.length) throw notFound('Evidence request not found');
        // One act opens requests of one audit, so each person gets one email for it.
        if (new Set(visible.map((r) => r.auditId)).size > 1) {
            throw badRequest('Open the requests of one audit at a time.', { reason: 'MIXED_AUDITS' });
        }
        const eligibility = await readEligibility(
            db,
            ctx,
            visible.flatMap((r) => [...r.requesters, ...r.requestees].map((p) => p.userId)),
        );
        if (release) {
            const due = dayAsDate(release.dueOn).getTime();
            const stillScheduled = visible.every(
                (r) =>
                    r.status === 'DRAFT' &&
                    r.releaseOn !== null &&
                    r.releaseOn.getTime() <= due &&
                    r.releaseScheduledByUserId === ctx.userId,
            );
            if (!stillScheduled) {
                throw new ConflictError('A request changed after it was scheduled; it was not released.', {
                    reason: 'RELEASE_CHANGED',
                });
            }
        }
        // Every check before any write: the act is all or nothing.
        for (const row of visible) {
            await assertCanTransitionEvidenceRequest(ctx, row.id, factsOf(row), 'OPEN');
            assertPeopleFit(
                eligibility,
                row.requesters.map((p) => p.userId),
                row.requestees.map((p) => p.userId),
                'OPEN',
            );
        }
        const now = new Date();
        for (const row of visible) {
            const changed = await db.auditEvidenceRequest.updateMany({
                where: { id: row.id, tenantId: ctx.tenantId, status: 'DRAFT' },
                data: { status: 'OPEN', openedAt: now, openedByUserId: ctx.userId },
            });
            if (changed.count !== 1) throwChanged();
            await logTransition(
                db,
                ctx,
                row,
                'OPEN',
                release && row.releaseOn ? { released: true, releaseOn: row.releaseOn.toISOString().slice(0, 10) } : {},
            );
        }
        const after = await db.auditEvidenceRequest.findMany({
            where: { id: { in: ids }, tenantId: ctx.tenantId },
            select: requestSelect,
            orderBy: { number: 'asc' },
            take: ids.length,
        });
        return viewsOf(db, ctx, after);
    }, REQUEST_BULK_TX);
    if (input.notifyByEmail) await emailOpenedRequests(ctx, opened.map((v) => v.id));
    // The bell rings whatever the email choice: Skip suppresses only the email.
    await notifyEvidenceRequestStep(ctx, opened.map((v) => v.id), 'EVIDENCE_REQUEST_OPENED');
    return { opened };
}

// ─── Release date (Infleqt Audit 4Uj) ───────────────────────────────

/** A day a draft is to open by itself, and whether that opening emails. */
export interface ReleaseInput {
    /** `YYYY-MM-DD`, tomorrow or later in the release job's zone. */
    on: string;
    notifyByEmail: boolean;
}

/** Today, as the release job counts days (`NOTIFICATIONS_TZ`). */
export function releaseToday(now = new Date()): string {
    return dayIn(now, env.NOTIFICATIONS_TZ);
}

function parseRelease(input: ReleaseInput, now: Date): Date {
    const refusal = releaseDayRefusal(input.on, releaseToday(now));
    if (refusal === 'RELEASE_DATE_INVALID') {
        throw badRequest('The release date is not a valid day.', { reason: refusal });
    }
    if (refusal === 'RELEASE_DATE_NOT_FUTURE') {
        throw badRequest('A release date must be tomorrow or later. To send a draft today, open it.', { reason: refusal });
    }
    if (refusal === 'RELEASE_DATE_TOO_FAR') {
        throw badRequest('A release date can be at most a year ahead.', { reason: refusal });
    }
    return dayAsDate(input.on);
}

/**
 * Inside a transaction: give drafts a release date (owner decision 140). Only
 * somebody who could open each draft now may schedule it, so the OPEN rule and
 * the people rule are asked here, for every row before any write, and asked
 * again on the day by the release job. A new date clears an earlier failure.
 */
async function scheduleReleaseInTx(
    db: PrismaTx,
    ctx: RequestContext,
    rows: readonly RequestRow[],
    input: ReleaseInput,
    at: Date,
): Promise<void> {
    const on = parseRelease(input, at);
    const eligibility = await readEligibility(
        db,
        ctx,
        rows.flatMap((r) => [...r.requesters, ...r.requestees].map((p) => p.userId)),
    );
    for (const row of rows) {
        await assertCanTransitionEvidenceRequest(ctx, row.id, factsOf(row), 'OPEN');
        assertPeopleFit(
            eligibility,
            row.requesters.map((p) => p.userId),
            row.requestees.map((p) => p.userId),
            'OPEN',
        );
    }
    for (const row of rows) {
        const changed = await db.auditEvidenceRequest.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, status: 'DRAFT' },
            data: {
                releaseOn: on,
                releaseNotifyByEmail: input.notifyByEmail,
                releaseScheduledByUserId: ctx.userId,
                releaseScheduledAt: at,
                releaseFailedOn: null,
                releaseFailure: null,
            },
        });
        if (changed.count !== 1) throwChanged();
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_RELEASE_SCHEDULED',
            entityType: 'AuditEvidenceRequest',
            entityId: row.id,
            details: `Evidence request ${evidenceRequestLabel(row.number)} scheduled for release on ${input.on}`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_request_release_scheduled',
                auditId: row.auditId,
                number: row.number,
                releaseOn: input.on,
            },
        });
    }
}

/**
 * Inside a transaction: take drafts' release dates off, and any record of a
 * release that failed. Whoever may edit the draft may do it (decision 140).
 */
async function clearReleaseInTx(db: PrismaTx, ctx: RequestContext, rows: readonly RequestRow[]): Promise<void> {
    for (const row of rows) await assertCanEditEvidenceRequest(ctx, row.id, factsOf(row));
    for (const row of rows) {
        if (!row.releaseOn && !row.releaseFailure) continue;
        const changed = await db.auditEvidenceRequest.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, status: 'DRAFT' },
            data: {
                releaseOn: null,
                releaseNotifyByEmail: null,
                releaseScheduledByUserId: null,
                releaseScheduledAt: null,
                releaseFailedOn: null,
                releaseFailure: null,
            },
        });
        if (changed.count !== 1) throwChanged();
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_RELEASE_CLEARED',
            entityType: 'AuditEvidenceRequest',
            entityId: row.id,
            details: `Evidence request ${evidenceRequestLabel(row.number)}: release date taken off`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_request_release_cleared',
                auditId: row.auditId,
                number: row.number,
                hadReleaseOn: row.releaseOn ? row.releaseOn.toISOString().slice(0, 10) : null,
            },
        });
    }
}

/**
 * Record a release the job could not do (decision 138): the date cleared, the
 * day and the reason kept, one audit row. Conditional on the draft still
 * carrying the same scheduled day and scheduler, so a person who re-dated it
 * meanwhile keeps their new date. Returns whether it was recorded. The release
 * job (`jobs/evidence-request-release.ts`) is the only caller, in the tenant's
 * system context; it sends the bells after the commit.
 */
export async function recordReleaseFailureInTx(
    db: PrismaTx,
    ctx: RequestContext,
    draft: {
        id: string;
        auditId: string;
        number: number;
        releaseOn: Date;
        scheduledByUserId: string;
        failure: ReleaseFailure;
    },
): Promise<boolean> {
    const changed = await db.auditEvidenceRequest.updateMany({
        where: {
            id: draft.id,
            tenantId: ctx.tenantId,
            status: 'DRAFT',
            releaseOn: draft.releaseOn,
            releaseScheduledByUserId: draft.scheduledByUserId,
        },
        data: {
            releaseOn: null,
            releaseNotifyByEmail: null,
            releaseScheduledByUserId: null,
            releaseScheduledAt: null,
            releaseFailedOn: draft.releaseOn,
            releaseFailure: draft.failure,
        },
    });
    if (changed.count !== 1) return false;
    await logEvent(db, ctx, {
        action: 'EVIDENCE_REQUEST_RELEASE_FAILED',
        entityType: 'AuditEvidenceRequest',
        entityId: draft.id,
        details: `Evidence request ${evidenceRequestLabel(draft.number)} was not released: ${draft.failure}`,
        detailsJson: {
            category: 'custom',
            event: 'evidence_request_release_failed',
            auditId: draft.auditId,
            number: draft.number,
            releaseOn: draft.releaseOn.toISOString().slice(0, 10),
            reason: draft.failure,
            targetUserId: draft.scheduledByUserId,
        },
    });
    return true;
}

/**
 * Schedule, or with `release: null` clear, the release of one or many drafts
 * of one audit (owner decisions 136-142), all or none. Scheduling takes the
 * caller's right to open each draft now; clearing, the right to edit it. Audit
 * edition only (168); the release job reads no edition, so a date already
 * stored elsewhere still runs.
 */
export async function setEvidenceRequestRelease(
    ctx: RequestContext,
    input: { requestIds: string[]; release: ReleaseInput | null },
): Promise<{ requests: EvidenceRequestView[] }> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    const ids = [...new Set(input.requestIds)];
    if (ids.length === 0) throw badRequest('Choose at least one evidence request.', { reason: 'NOTHING_TO_RELEASE' });
    if (ids.length > EVIDENCE_REQUEST_OPEN_BATCH) {
        throw badRequest('At most 500 evidence requests can be scheduled at once.', { reason: 'TOO_MANY_TO_RELEASE' });
    }
    const at = new Date();
    const requests = await runInTenantContext(ctx, async (db) => {
        const rows = await db.auditEvidenceRequest.findMany({
            where: { id: { in: ids }, tenantId: ctx.tenantId, audit: { deletedAt: null } },
            select: requestSelect,
            take: ids.length,
        });
        const visible = rows.filter((r) => maySeeEvidenceRequest(viewer(ctx), r));
        if (visible.length !== ids.length) throw notFound('Evidence request not found');
        if (new Set(visible.map((r) => r.auditId)).size > 1) {
            throw badRequest('Schedule the requests of one audit at a time.', { reason: 'MIXED_AUDITS' });
        }
        if (input.release) await scheduleReleaseInTx(db, ctx, visible, input.release, at);
        else await clearReleaseInTx(db, ctx, visible);
        const after = await db.auditEvidenceRequest.findMany({
            where: { id: { in: ids }, tenantId: ctx.tenantId },
            select: requestSelect,
            orderBy: { number: 'asc' },
            take: ids.length,
        });
        return viewsOf(db, ctx, after);
    }, REQUEST_BULK_TX);
    return { requests };
}

// ─── Moving ─────────────────────────────────────────────────────────

export interface TransitionInput {
    transition: Exclude<EvidenceRequestTransition, 'OPEN'>;
    /** RETURN and REOPEN: why. */
    reason?: string | null;
    /** SUBMIT: the client's note on what they provided. */
    responseNote?: string | null;
    /**
     * The `submittedAt` of the response the decision was made on. A client may
     * take a response back and submit another; its items change only while it
     * is back with them, so the time names exactly what was read. ACCEPT must
     * give it when the client provided anything.
     */
    expectedSubmittedAt?: string;
}

/** A decision on another response than the one now on the request is refused. */
function assertDecidesOnThisSubmission(row: RequestRow, input: TransitionInput): void {
    if (input.expectedSubmittedAt) {
        if (new Date(input.expectedSubmittedAt).getTime() !== row.submittedAt?.getTime()) throwChanged();
        return;
    }
    if (input.transition === 'ACCEPT' && row.clientItems.length > 0) {
        throw badRequest('Reload this evidence request and read what the client provided before you accept it.', {
            reason: 'SUBMISSION_NOT_NAMED',
        });
    }
}

export async function transitionEvidenceRequest(
    ctx: RequestContext,
    requestId: string,
    input: TransitionInput,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    let promoted: PromotedItem[] = [];
    const view = await runInTenantContext(ctx, async (db) => {
        const row = await lockRequest(db, ctx, requestId);
        const reason = cleanText(input.reason);
        await assertCanTransitionEvidenceRequest(ctx, requestId, factsOf(row), input.transition, reason);
        assertDecidesOnThisSubmission(row, input);
        const now = new Date();
        let data: Prisma.AuditEvidenceRequestUpdateManyMutationInput;
        switch (input.transition) {
            case 'SUBMIT': {
                const note = cleanText(input.responseNote);
                if (row.evidenceLinks.length === 0 && row.clientItems.length === 0 && !note) {
                    throw badRequest('Link evidence or add a note before submitting.', { reason: 'NOTHING_SUBMITTED' });
                }
                data = { status: 'SUBMITTED', submittedAt: now, submittedByUserId: ctx.userId, responseNote: note };
                break;
            }
            case 'ACCEPT':
                data = { status: 'ACCEPTED', decidedAt: now, decidedByUserId: ctx.userId };
                break;
            case 'RETURN':
            case 'REOPEN':
                data = { status: 'RETURNED', decidedAt: now, decidedByUserId: ctx.userId, returnReason: reason };
                break;
            case 'CANCEL':
                data = { status: 'CANCELLED', cancelledAt: now, cancelledByUserId: ctx.userId };
                break;
        }
        const changed = await db.auditEvidenceRequest.updateMany({
            where: {
                id: requestId,
                tenantId: ctx.tenantId,
                status: row.status,
                // ACCEPT re-asserts the submitter in the claim, so a re-submission
                // in between cannot turn an acceptance into accepting your own.
                ...(input.transition === 'ACCEPT' ? { submittedByUserId: { not: ctx.userId } } : {}),
                ...(input.expectedSubmittedAt ? { submittedAt: new Date(input.expectedSubmittedAt) } : {}),
            },
            data,
        });
        if (changed.count !== 1) throwChanged();
        promoted = input.transition === 'ACCEPT' ? await promoteClientItemsInTx(db, ctx, row) : [];
        await logTransition(db, ctx, row, input.transition, promoted.length ? { promotedClientItems: promoted.length } : {});
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
    // As every other new Evidence row: the cached register shows it at once, and
    // its file goes into the knowledge index in the parser's nightly window.
    if (promoted.length > 0) {
        await bumpEntityCacheVersion(ctx, 'evidence');
        await enqueueKnowledgeIndexForFiles(ctx, promoted.map((p) => p.fileRecordId), 'parser-window');
    }
    await notifyEvidenceRequestStep(ctx, [requestId], TRANSITION_BELL[input.transition]);
    if (input.transition === 'RETURN' || input.transition === 'REOPEN') await emailReturnedRequest(ctx, requestId);
    return view;
}

/** The bell each step rings once it has committed. */
const TRANSITION_BELL: Record<Exclude<EvidenceRequestTransition, 'OPEN'>, EvidenceRequestStepKind> = {
    SUBMIT: 'EVIDENCE_REQUEST_SUBMITTED',
    ACCEPT: 'EVIDENCE_REQUEST_ACCEPTED',
    RETURN: 'EVIDENCE_REQUEST_RETURNED',
    REOPEN: 'EVIDENCE_REQUEST_REOPENED',
    CANCEL: 'EVIDENCE_REQUEST_CANCELLED',
};

const TRANSITION_ACTION: Record<EvidenceRequestTransition, string> = {
    OPEN: 'EVIDENCE_REQUEST_OPENED',
    SUBMIT: 'EVIDENCE_REQUEST_SUBMITTED',
    ACCEPT: 'EVIDENCE_REQUEST_ACCEPTED',
    RETURN: 'EVIDENCE_REQUEST_RETURNED',
    REOPEN: 'EVIDENCE_REQUEST_REOPENED',
    CANCEL: 'EVIDENCE_REQUEST_CANCELLED',
};

async function logTransition(
    db: PrismaTx,
    ctx: RequestContext,
    row: RequestRow,
    transition: EvidenceRequestTransition,
    extra: Record<string, unknown>,
): Promise<void> {
    await logEvent(db, ctx, {
        action: TRANSITION_ACTION[transition],
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `Evidence request ${evidenceRequestLabel(row.number)}: ${transition.toLowerCase()}`,
        detailsJson: {
            category: 'status_change',
            event: `evidence_request_${transition.toLowerCase()}`,
            auditId: row.auditId,
            number: row.number,
            fromStatus: row.status,
            toStatus: TRANSITION_RULES[transition].to,
            ...extra,
        },
    });
}

// ─── What the company provided (Infleqt Audit 3b) ───────────────────

/**
 * An auditor's acceptance puts every item the company provided into the
 * Evidence register (owner decision 62): one Evidence row per item not yet in
 * it, linked to the request, the item stamped with it. An upload's Evidence
 * holds the item's own file record; a link's holds its address. Runs inside
 * the acceptance's transaction, after its compare-and-set, so a refused or
 * lost acceptance promotes nothing. Returns what it added.
 */
/**
 * The description an accepted client item's Evidence row carries (4Um,
 * decision 154): what the client said the item is, then the request it
 * answered, so the register keeps both.
 */
export function promotedEvidenceDescription(clientDescription: string | null, requestNumber: number): string {
    const provenance = `Provided by the client for evidence request ${evidenceRequestLabel(requestNumber)}.`;
    return clientDescription ? `${clientDescription}\n\n${provenance}` : provenance;
}

/** One item an acceptance put into the register; a web link has no file. */
interface PromotedItem {
    readonly evidenceId: string;
    readonly fileRecordId: string | null;
}

async function promoteClientItemsInTx(db: PrismaTx, ctx: RequestContext, row: RequestRow): Promise<PromotedItem[]> {
    const pending = await db.auditEvidenceRequestClientItem.findMany({
        where: { tenantId: ctx.tenantId, requestId: row.id, promotedAt: null },
        select: {
            id: true,
            kind: true,
            title: true,
            itemDescription: true,
            webAddress: true,
            addedByUserId: true,
            createdAt: true,
            fileRecord: { select: { id: true, pathKey: true, originalName: true, sizeBytes: true, status: true } },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: CLIENT_ITEM_CAP,
    });
    const at = new Date();
    // The firm's period for client files (owner decision 24), counted from the upload.
    const retentionOf = pending.some((i) => i.kind === 'FILE') ? await acceptedFileRetentionInTx(db, ctx.tenantId) : null;
    const created: PromotedItem[] = [];
    for (const item of pending) {
        const file = item.kind === 'FILE' ? item.fileRecord : null;
        // A file that is no longer stored (removed, failed) is not evidence of anything.
        if (item.kind === 'FILE' && (!file || file.status !== 'STORED')) continue;
        // guardrail-allow: n+1 — one Evidence row per item; a request holds at most CLIENT_ITEM_CAP
        const evidence = await db.evidence.create({
            data: {
                tenantId: ctx.tenantId,
                type: item.kind === 'FILE' ? 'FILE' : 'LINK',
                title: item.title,
                content: file ? file.pathKey : item.webAddress,
                fileName: file ? file.originalName : null,
                fileSize: file ? file.sizeBytes : null,
                fileRecordId: file ? file.id : null,
                // The client's own description, when it gave one (4Um, decision 154),
                // then where the item came from.
                description: promotedEvidenceDescription(item.itemDescription, row.number),
                status: 'SUBMITTED',
                ...(file ? retentionOf?.(item.createdAt) : {}),
            },
            select: { id: true },
        });
        await db.auditEvidenceRequestEvidence.createMany({
            data: [{ tenantId: ctx.tenantId, requestId: row.id, evidenceId: evidence.id, linkedByUserId: item.addedByUserId }],
            skipDuplicates: true,
        });
        const stamped = await db.auditEvidenceRequestClientItem.updateMany({
            where: { id: item.id, tenantId: ctx.tenantId, promotedAt: null },
            data: { promotedEvidenceId: evidence.id, promotedAt: at },
        });
        if (stamped.count !== 1) throwChanged();
        created.push({ evidenceId: evidence.id, fileRecordId: file ? file.id : null });
    }
    if (created.length > 0) {
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_CLIENT_ITEMS_ACCEPTED',
            entityType: 'AuditEvidenceRequest',
            entityId: row.id,
            details: `${created.length} item(s) provided by the client on ${evidenceRequestLabel(row.number)} added to the evidence register`,
            detailsJson: {
                category: 'relationship',
                event: 'evidence_request_client_items_accepted',
                sourceEntity: 'AuditEvidenceRequest',
                sourceId: row.id,
                targetEntity: 'Evidence',
                evidenceIds: created.map((item) => item.evidenceId),
                relation: 'answers',
            },
        });
    }
    return created;
}

/**
 * The bytes of a file the company uploaded, for anybody who reads the request
 * on the auditor side. The item is read beside that read
 * (`assertCanReadEvidenceRequests` and `loadRequest`, which keeps a draft from
 * anybody not doing fieldwork); the serving gates are the Client's own. The file
 * is evidence, so the member's own evidence grants decide its download too.
 */
export async function downloadRequestClientFile(ctx: RequestContext, requestId: string, itemId: string) {
    assertCanReadEvidenceRequests(ctx);
    assertCanDownloadEvidence(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await loadRequest(db, ctx, requestId);
        const item = await db.auditEvidenceRequestClientItem.findFirst({
            where: { id: itemId, tenantId: ctx.tenantId, requestId: row.id, kind: 'FILE' },
            select: CLIENT_ITEM_FILE_SELECT,
        });
        return serveClientItemFile(db, ctx, row, item);
    });
}

// ─── Evidence ───────────────────────────────────────────────────────

export async function linkEvidenceToRequest(
    ctx: RequestContext,
    requestId: string,
    evidenceId: string,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await lockRequest(db, ctx, requestId);
        await assertCanLinkEvidence(ctx, requestId, factsOf(row));
        const evidence = await db.evidence.findFirst({
            where: { id: evidenceId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true },
        });
        if (!evidence) throw notFound('Evidence not found');
        const count = await db.auditEvidenceRequestEvidence.count({ where: { tenantId: ctx.tenantId, requestId } });
        if (count >= EVIDENCE_REQUEST_LINK_CAP) {
            throw badRequest('An evidence request can have at most 100 evidence items linked.', { reason: 'TOO_MUCH_EVIDENCE' });
        }
        const created = await db.auditEvidenceRequestEvidence.createMany({
            data: [{ tenantId: ctx.tenantId, requestId, evidenceId, linkedByUserId: ctx.userId }],
            skipDuplicates: true,
        });
        if (created.count === 1) {
            await logEvent(db, ctx, {
                action: 'EVIDENCE_REQUEST_EVIDENCE_LINKED',
                entityType: 'AuditEvidenceRequest',
                entityId: requestId,
                details: `Evidence linked to ${evidenceRequestLabel(row.number)}`,
                detailsJson: {
                    category: 'relationship',
                    event: 'evidence_request_evidence_linked',
                    sourceEntity: 'AuditEvidenceRequest',
                    sourceId: requestId,
                    targetEntity: 'Evidence',
                    targetId: evidenceId,
                    relation: 'answers',
                },
            });
        }
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
}

export async function unlinkEvidenceFromRequest(
    ctx: RequestContext,
    requestId: string,
    evidenceId: string,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await lockRequest(db, ctx, requestId);
        await assertCanLinkEvidence(ctx, requestId, factsOf(row));
        const removed = await db.auditEvidenceRequestEvidence.deleteMany({
            where: { tenantId: ctx.tenantId, requestId, evidenceId },
        });
        if (removed.count === 0) throw notFound('Evidence is not linked to this request');
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_EVIDENCE_UNLINKED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Evidence unlinked from ${evidenceRequestLabel(row.number)}`,
            detailsJson: {
                category: 'relationship',
                event: 'evidence_request_evidence_unlinked',
                sourceEntity: 'AuditEvidenceRequest',
                sourceId: requestId,
                targetEntity: 'Evidence',
                targetId: evidenceId,
                relation: 'answers',
            },
        });
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
}

// ─── Email on opening ───────────────────────────────────────────────

/** The stamp a step wrote, which makes its bell's dedupe key. */
function stepStamp(
    kind: EvidenceRequestStepKind,
    r: { openedAt: Date | null; submittedAt: Date | null; decidedAt: Date | null; cancelledAt: Date | null },
): Date | null {
    switch (kind) {
        case 'EVIDENCE_REQUEST_OPENED':
            return r.openedAt;
        case 'EVIDENCE_REQUEST_SUBMITTED':
            return r.submittedAt;
        case 'EVIDENCE_REQUEST_ACCEPTED':
        case 'EVIDENCE_REQUEST_RETURNED':
        case 'EVIDENCE_REQUEST_REOPENED':
            return r.decidedAt;
        case 'EVIDENCE_REQUEST_CANCELLED':
            return r.cancelledAt;
        case 'EVIDENCE_REQUEST_RECALLED':
        case 'EVIDENCE_REQUEST_COLLEAGUES_ADDED':
        case 'EVIDENCE_REQUEST_RELEASE_FAILED':
            // A recall clears the submission stamp, adding people writes none,
            // and a failed release is the release job's bell, not a step's;
            // their callers name the act.
            return null;
    }
}

/**
 * Ring the bell for a step that has committed (#6040). Its own transaction,
 * after the step's, and it never throws: a bell that fails is logged and never
 * undoes the step. The audience is the kind's (`notifications/evidence-request.ts`),
 * without the actor, and only people still ACTIVE in this tenant whose role
 * hears of it (`mayHearOfEvidenceRequest`). A request never sent rings nobody:
 * a draft, or a draft being cancelled. `onlyUserIds` narrows it (people added
 * by an edit); `actAt` names the
 * act when the step wrote no stamp of its own.
 */
export async function notifyEvidenceRequestStep(
    ctx: RequestContext,
    requestIds: readonly string[],
    kind: EvidenceRequestStepKind,
    opts: { onlyUserIds?: readonly string[]; actAt?: Date } = {},
): Promise<void> {
    if (!ctx.tenantSlug || requestIds.length === 0) return;
    try {
        await runInTenantContext(ctx, async (db) => {
            const rows = await db.auditEvidenceRequest.findMany({
                where: { tenantId: ctx.tenantId, id: { in: [...requestIds] }, NOT: NEVER_SENT_WHERE },
                select: {
                    id: true,
                    number: true,
                    title: true,
                    openedAt: true,
                    submittedAt: true,
                    decidedAt: true,
                    cancelledAt: true,
                    requesters: { select: { userId: true } },
                    requestees: { select: { userId: true } },
                },
                take: requestIds.length,
            });
            const only = opts.onlyUserIds ? new Set(opts.onlyUserIds) : null;
            const wanted = rows.map((r) => ({
                row: r,
                people: evidenceRequestRecipients(
                    kind,
                    r.requesters.map((p) => p.userId),
                    r.requestees.map((p) => p.userId),
                    ctx.userId,
                ).filter((id) => !only || only.has(id)),
            }));
            // Infleqt Audit 4Uk: a person's own bell for a request. ON hears
            // every step whatever the general switch says; OFF hears nothing.
            const bells = await readRequestBellChoices(db, ctx.tenantId, rows.map((r) => r.id));
            const subscribed = rows.some((r) => choicesOf(bells, r.id).on.size > 0);
            const everyone = [...new Set(wanted.flatMap((w) => w.people))];
            if (everyone.length === 0 && !subscribed) return;
            const memberships = await db.tenantMembership.findMany({
                where: { tenantId: ctx.tenantId, userId: { in: everyone }, status: 'ACTIVE' },
                select: { userId: true, role: true, evidenceRequestStatusBells: true },
                take: everyone.length,
            });
            const roleOf = new Map(memberships.map((m) => [m.userId, m.role]));
            // Infleqt Audit 3c (owner decision 69): in an audit edition
            // workspace an auditor hears a status change only with their own
            // switch on. Somebody asked to answer is always told.
            const auditEdition = (await readTenantEdition({ tenantId: ctx.tenantId })) === 'AUDIT';
            const bellsOn = new Set(memberships.filter((m) => m.evidenceRequestStatusBells).map((m) => m.userId));
            for (const { row, people } of wanted) {
                const actAt = opts.actAt ?? stepStamp(kind, row) ?? new Date();
                const askedOf = new Set(row.requestees.map((p) => p.userId));
                const told = applyRequestBells(
                    people.filter(
                        (id) =>
                            mayHearOfEvidenceRequest(roleOf.get(id), askedOf.has(id)) &&
                            (!auditEdition || askedOf.has(id) || bellsOn.has(id)),
                    ),
                    choicesOf(bells, row.id),
                    { subscribersHear: true, actorUserId: ctx.userId },
                ).filter((id) => !only || only.has(id));
                // guardrail-allow: n+1 — one insert per request; an act touches one audit's requests
                await createEvidenceRequestNotifications(
                    db,
                    kind,
                    { tenantId: ctx.tenantId, tenantSlug: ctx.tenantSlug!, requestId: row.id, number: row.number, title: row.title },
                    told,
                    (userId) => buildEvidenceRequestStepDedupeKey(ctx.tenantId, kind, row.id, userId, actAt),
                );
            }
        }, REQUEST_BULK_TX);
    } catch (err) {
        logger.warn('failed to ring the bell for an evidence request', {
            component: 'audit-evidence-requests',
            kind,
            count: requestIds.length,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * One email per requestee per act, listing every request the act opened for
 * them (an act opens requests of one audit). Addresses are resolved through an ACTIVE membership
 * of this tenant, never an External auditor's. A failure is logged and never undoes the opening.
 */
export async function emailOpenedRequests(ctx: RequestContext, requestIds: readonly string[]): Promise<void> {
    if (!ctx.tenantSlug || requestIds.length === 0) return;
    try {
        await runInTenantContext(ctx, async (db) => {
            const rows = await db.auditEvidenceRequest.findMany({
                where: { tenantId: ctx.tenantId, id: { in: [...requestIds] }, status: 'OPEN' },
                select: {
                    id: true,
                    number: true,
                    title: true,
                    dueDate: true,
                    auditId: true,
                    audit: { select: { title: true } },
                    requestees: { select: { userId: true } },
                },
                orderBy: [{ auditId: 'asc' }, { number: 'asc' }],
                take: requestIds.length,
            });
            const people = [...new Set(rows.flatMap((r) => r.requestees.map((p) => p.userId)))];
            if (people.length === 0) return;
            const memberships = await db.tenantMembership.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    userId: { in: people },
                    status: 'ACTIVE',
                    role: { notIn: ['EXTERNAL_AUDITOR', 'PROJECT_GUEST'] },
                },
                select: { userId: true, role: true, user: { select: { email: true, name: true } } },
                take: people.length,
            });
            const sender = await db.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
            // One act, one id: the dedupe key keeps a retry from sending twice.
            const actId = createHash('sha256').update([...requestIds].sort().join(',')).digest('hex').slice(0, 24);
            const audit = rows[0];
            for (const m of memberships) {
                if (!m.user.email) continue;
                const theirs = rows.filter((r) => r.requestees.some((p) => p.userId === m.userId));
                if (theirs.length === 0) continue;
                // guardrail-allow: n+1 — one outbox row per person; at most five people per request
                await enqueueEmail(db, {
                    tenantId: ctx.tenantId,
                    type: 'EVIDENCE_REQUESTS_OPENED',
                    toEmail: m.user.email,
                    entityId: `${audit.auditId}:${actId}`,
                    requestId: ctx.requestId,
                    payload: {
                        recipientName: m.user.name || m.user.email,
                        requesterName: sender?.name || '',
                        auditTitle: audit.audit.title,
                        auditId: audit.auditId,
                        tenantSlug: ctx.tenantSlug!,
                        // A Client is sent to its own request list (Infleqt Audit 3e).
                        toClient: m.role === 'CLIENT',
                        requests: theirs.map((r) => ({
                            number: r.number,
                            title: r.title,
                            dueDate: r.dueDate ? r.dueDate.toISOString() : null,
                        })),
                    },
                });
            }
        }, REQUEST_BULK_TX);
    } catch (err) {
        logger.warn('failed to email opened evidence requests', {
            component: 'audit-evidence-requests',
            count: requestIds.length,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * Email the Clients asked of a request that was just sent back to them for
 * more (Infleqt Audit 3e part 2, #6240; owner decision 73): a RETURN, or a
 * REOPEN of an accepted request, both of which leave it RETURNED. Auditors are
 * not emailed; their bell is their notice. Written in the workspace's
 * language. The return's own time names the act, so a retry sends nothing
 * twice and a later return is a new email. Best-effort, after the step has
 * committed: a failure is logged and never undoes the step.
 */
export async function emailReturnedRequest(ctx: RequestContext, requestId: string): Promise<void> {
    if (!ctx.tenantSlug) return;
    try {
        await runInTenantContext(ctx, async (db) => {
            const row = await db.auditEvidenceRequest.findFirst({
                where: { tenantId: ctx.tenantId, id: requestId, status: 'RETURNED' },
                select: {
                    id: true,
                    number: true,
                    title: true,
                    dueDate: true,
                    decidedAt: true,
                    audit: { select: { title: true } },
                    requestees: { select: { userId: true } },
                },
            });
            if (!row || row.requestees.length === 0) return;
            const clients = await db.tenantMembership.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    userId: { in: row.requestees.map((p) => p.userId) },
                    status: 'ACTIVE',
                    role: { equals: 'CLIENT' },
                },
                select: { user: { select: { email: true, name: true } } },
                take: row.requestees.length,
            });
            const act = (row.decidedAt ?? new Date()).toISOString();
            for (const m of clients) {
                if (!m.user.email) continue;
                // guardrail-allow: n+1 — one outbox row per Client asked; at most five people per request
                await enqueueEmail(db, {
                    tenantId: ctx.tenantId,
                    type: 'EVIDENCE_REQUEST_RETURNED',
                    toEmail: m.user.email,
                    entityId: `${row.id}:${act}`,
                    requestId: ctx.requestId,
                    payload: {
                        recipientName: m.user.name || m.user.email,
                        auditTitle: row.audit.title,
                        tenantSlug: ctx.tenantSlug!,
                        requestId: row.id,
                        request: {
                            number: row.number,
                            title: row.title,
                            dueDate: row.dueDate ? row.dueDate.toISOString() : null,
                        },
                    },
                });
            }
        });
    } catch (err) {
        logger.warn('failed to email a returned evidence request', {
            component: 'audit-evidence-requests',
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

// ─── Import and export (Step 9c) ────────────────────────────────────

/** At most this many rows in one import (owner default, 2026-12-01). */
export const EVIDENCE_REQUEST_IMPORT_MAX_ROWS = 500;
/** An audit's existing titles are read up to this many to find duplicates; one more refuses. */
const IMPORT_EXISTING_TITLES_CAP = 5000;

export interface ImportEvidenceRequestRow {
    title: string;
    description?: string | null;
    dueDate?: string | null;
    controlCode?: string | null;
    /** The importer is always a requester; these are the others, by email. */
    requesterEmails?: string[];
    requesteeEmails?: string[];
}

export type ImportRowRefusal =
    | 'TITLE_REQUIRED'
    | 'TITLE_TOO_LONG'
    | 'DESCRIPTION_TOO_LONG'
    | 'DUE_DATE_INVALID'
    | 'CONTROL_NOT_FOUND'
    | 'CONTROL_AMBIGUOUS'
    | 'UNKNOWN_PERSON'
    | 'NO_REQUESTEE'
    | 'TOO_MANY_REQUESTERS'
    | 'TOO_MANY_REQUESTEES'
    | 'ON_BOTH_SIDES'
    | 'REQUESTER_NOT_ELIGIBLE'
    | 'REQUESTEE_NOT_ELIGIBLE';

export interface EvidenceRequestImportResult {
    created: number;
    createdIds: string[];
    /** Rows whose title is already in the audit (case-insensitive), or earlier in this file. */
    skipped: Array<{ row: number; title: string; reason: 'DUPLICATE_TITLE' }>;
    /** Rows refused, each with a code a page translates. A refused row never stops the others. */
    errors: Array<{ row: number; title: string; reason: ImportRowRefusal }>;
}

const DUE_DATE = /^\d{4}-\d{2}-\d{2}$/;

function emailKey(email: string): string {
    return email.trim().toLowerCase();
}

/**
 * Import evidence requests for one audit from rows a page parsed out of a
 * CSV. Each row becomes a draft, or an open request when `mode` is OPEN; with
 * `notifyByEmail` the requestees of the opened ones get one email each for the
 * whole import. People are named by email and must be ACTIVE members on their
 * side; a control by its code. A title already in the audit is skipped, so a
 * re-import is harmless. Every row is checked before anything is written; the
 * rows that pass are written in one transaction.
 */
export async function importEvidenceRequests(
    ctx: RequestContext,
    input: { auditId: string; mode: 'DRAFT' | 'OPEN'; notifyByEmail: boolean; rows: ImportEvidenceRequestRow[] },
): Promise<EvidenceRequestImportResult> {
    await assertCanCreateEvidenceRequest(ctx, input.auditId);
    if (input.rows.length === 0) throw badRequest('The file has no rows to import.', { reason: 'NOTHING_TO_IMPORT' });
    if (input.rows.length > EVIDENCE_REQUEST_IMPORT_MAX_ROWS) {
        throw badRequest('At most 500 evidence requests can be imported at once.', { reason: 'TOO_MANY_ROWS' });
    }
    const status: EvidenceRequestStatus = input.mode === 'OPEN' ? 'OPEN' : 'DRAFT';

    let made: MadeRequest[] = [];
    const result = await runInTenantContext(ctx, async (db) => {
        await assertAuditWritable(db, ctx, input.auditId);

        const existing = await db.auditEvidenceRequest.findMany({
            where: { tenantId: ctx.tenantId, auditId: input.auditId },
            select: { title: true },
            take: IMPORT_EXISTING_TITLES_CAP + 1,
        });
        if (existing.length > IMPORT_EXISTING_TITLES_CAP) {
            throw new ConflictError('This audit has too many evidence requests to check an import against.', {
                reason: 'AUDIT_TOO_LARGE_TO_IMPORT',
            });
        }
        const seen = new Set(existing.map((r) => r.title.trim().toLowerCase()));

        // Everyone named anywhere in the file, resolved once through an ACTIVE membership.
        const emails = [...new Set(input.rows.flatMap((r) => [...(r.requesterEmails ?? []), ...(r.requesteeEmails ?? [])]).map(emailKey))]
            .filter(Boolean);
        const hashes = emails.map((e) => hashForLookup(e));
        const members = hashes.length
            ? await db.tenantMembership.findMany({
                  where: { tenantId: ctx.tenantId, status: 'ACTIVE', user: { emailHash: { in: hashes } } },
                  select: { userId: true, user: { select: { emailHash: true } } },
                  take: hashes.length,
              })
            : [];
        const userByHash = new Map(members.map((m) => [m.user.emailHash, m.userId]));
        const userOf = (email: string) => userByHash.get(hashForLookup(emailKey(email)));
        const eligibility = await readEligibility(db, ctx, [ctx.userId, ...members.map((m) => m.userId)]);

        const codes = [...new Set(input.rows.map((r) => r.controlCode?.trim()).filter((c): c is string => Boolean(c)))];
        const controls = codes.length
            ? await db.control.findMany({
                  where: { tenantId: ctx.tenantId, deletedAt: null, code: { in: codes } },
                  select: { id: true, code: true },
                  take: codes.length * 2,
              })
            : [];
        const controlsByCode = new Map<string, string[]>();
        for (const c of controls) controlsByCode.set(c.code!, [...(controlsByCode.get(c.code!) ?? []), c.id]);

        const out: EvidenceRequestImportResult = { created: 0, createdIds: [], skipped: [], errors: [] };
        const ready: CreateEvidenceRequestInput[] = [];
        input.rows.forEach((row, index) => {
            const n = index + 1;
            const title = sanitizePlainText(row.title ?? '').trim();
            const refuse = (reason: ImportRowRefusal) => out.errors.push({ row: n, title, reason });
            if (!title) return refuse('TITLE_REQUIRED');
            if (title.length > EVIDENCE_REQUEST_TITLE_MAX) return refuse('TITLE_TOO_LONG');
            if ((row.description ?? '').length > EVIDENCE_REQUEST_TEXT_MAX) return refuse('DESCRIPTION_TOO_LONG');
            const key = title.toLowerCase();
            if (seen.has(key)) {
                out.skipped.push({ row: n, title, reason: 'DUPLICATE_TITLE' });
                return;
            }
            const due = row.dueDate?.trim() || null;
            if (due && (!DUE_DATE.test(due) || Number.isNaN(new Date(due).getTime()))) return refuse('DUE_DATE_INVALID');
            let controlId: string | null = null;
            const code = row.controlCode?.trim();
            if (code) {
                const found = controlsByCode.get(code) ?? [];
                if (found.length === 0) return refuse('CONTROL_NOT_FOUND');
                if (found.length > 1) return refuse('CONTROL_AMBIGUOUS');
                controlId = found[0];
            }
            const requesterIds: string[] = [ctx.userId];
            const requesteeIds: string[] = [];
            for (const e of row.requesterEmails ?? []) {
                const id = userOf(e);
                if (!id) return refuse('UNKNOWN_PERSON');
                requesterIds.push(id);
            }
            for (const e of row.requesteeEmails ?? []) {
                const id = userOf(e);
                if (!id) return refuse('UNKNOWN_PERSON');
                requesteeIds.push(id);
            }
            const reqs = [...new Set(requesterIds)];
            const recs = [...new Set(requesteeIds)];
            const people = peopleRefusal(reqs, recs, status);
            if (people) return refuse(people);
            if (reqs.some((id) => !eligibility.requester.has(id))) return refuse('REQUESTER_NOT_ELIGIBLE');
            if (recs.some((id) => !eligibility.requestee.has(id))) return refuse('REQUESTEE_NOT_ELIGIBLE');
            seen.add(key);
            ready.push({
                auditId: input.auditId,
                title,
                description: row.description ?? null,
                controlId,
                dueDate: due,
                requesterIds: reqs.filter((id) => id !== ctx.userId),
                requesteeIds: recs,
                open: status === 'OPEN',
            });
        });

        made = await createEvidenceRequestsInTx(db, ctx, input.auditId, ready);
        out.createdIds = made.map((m) => m.id);
        out.created = out.createdIds.length;
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUESTS_IMPORTED',
            entityType: 'Audit',
            entityId: input.auditId,
            details: `Evidence requests imported: ${out.created} created, ${out.skipped.length} skipped, ${out.errors.length} refused`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_requests_imported',
                mode: status,
                rows: input.rows.length,
                created: out.created,
                skipped: out.skipped.length,
                refused: out.errors.length,
            },
        });
        return out;
    }, REQUEST_BULK_TX);
    await logCreatedTogether(ctx, made);

    if (status === 'OPEN' && input.notifyByEmail && result.createdIds.length > 0) {
        await emailOpenedRequests(ctx, result.createdIds);
    }
    if (status === 'OPEN' && result.createdIds.length > 0) {
        await notifyEvidenceRequestStep(ctx, result.createdIds, 'EVIDENCE_REQUEST_OPENED');
    }
    return result;
}

// ─── Copy forward (Infleqt Audit 1d) ────────────────────────────────

/** At most this many requests are copied in one act (as an import). */
export const EVIDENCE_REQUEST_COPY_MAX = EVIDENCE_REQUEST_IMPORT_MAX_ROWS;

export interface EvidenceRequestCopyResult {
    created: number;
    createdIds: string[];
    /** Requests whose title is already in the audit (any case), or earlier in this copy. */
    skipped: Array<{ label: string; title: string; reason: 'DUPLICATE_TITLE' }>;
    /** Copies that left out a person who no longer qualifies, a control since deleted, or a retired field value. */
    adjusted: Array<{
        label: string;
        title: string;
        peopleDropped: Array<{ id: string; name: string | null }>;
        controlDropped: boolean;
        /** The firm's fields whose value the firm has since retired, by name (4Ug). */
        firmFieldsDropped: string[];
    }>;
    /** Template files the copies took from the requests they were copied from (4Uf). */
    templatesCopied: number;
    /** How many tags came with the copies (4Uh, decision 131: always). */
    tagsCopied: number;
}

/**
 * Year-on-year (Infleqt Audit 1d; owner decisions 37-40): copy chosen
 * requests of a prior audit into another audit of the same workspace, every
 * one as a DRAFT. Each draft keeps the title, the description, the control
 * while it is not deleted, and the people while they still qualify for their
 * side: the copier is always a requester, the prior requesters follow up to
 * five, and the prior requestees who can still upload evidence. Nothing of the
 * prior year's answer is copied — no due date, evidence, response, decision or
 * checklist item (a checklist item belongs to its own audit). The template
 * files come along unless `copyTemplates` is false (4Uf, decision 122). A title already
 * in the audit is skipped, so copying twice is harmless. Only in the audit
 * edition: Inflect Compliance behaves as before (roadmap rule 3). A draft
 * tells nobody, so this sends no email and rings no bell.
 */
export async function copyEvidenceRequestsForward(
    ctx: RequestContext,
    input: { fromAuditId: string; toAuditId: string; requestIds: string[]; copyTemplates?: boolean },
): Promise<EvidenceRequestCopyResult> {
    await assertCanCreateEvidenceRequest(ctx, input.toAuditId);
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
    const ids = [...new Set(input.requestIds)];
    if (ids.length === 0) throw badRequest('Choose at least one request to copy.', { reason: 'NOTHING_TO_COPY' });
    if (ids.length > EVIDENCE_REQUEST_COPY_MAX) {
        throw badRequest('At most 500 evidence requests can be copied at once.', { reason: 'TOO_MANY_REQUESTS' });
    }
    if (input.fromAuditId === input.toAuditId) {
        throw badRequest('Copy requests from a different audit.', { reason: 'SAME_AUDIT' });
    }

    let made: MadeRequest[] = [];
    const result = await runInTenantContext(ctx, async (db) => {
        await assertAuditWritable(db, ctx, input.toAuditId);
        const source = await db.audit.findFirst({
            where: { id: input.fromAuditId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true },
        });
        if (!source) throw notFound('Audit not found');

        const rows = await db.auditEvidenceRequest.findMany({
            where: { tenantId: ctx.tenantId, auditId: input.fromAuditId, id: { in: ids } },
            select: {
                id: true,
                number: true,
                title: true,
                description: true,
                controlId: true,
                control: { select: { deletedAt: true } },
                firmFieldValue1Id: true,
                firmFieldValue2Id: true,
                firmFieldValue3Id: true,
                restrictClientVisibility: true,
                restrictClientDownloads: true,
                restrictClientColleagues: true,
                // The primary first, so the cut below never drops them for somebody added earlier.
                requesters: { select: { userId: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
                requestees: { select: { userId: true, isPrimary: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
            },
            orderBy: { number: 'asc' },
            take: ids.length,
        });
        // Every id must be one of the prior audit's requests: one that is not
        // reads as missing, and nothing is copied.
        if (rows.length !== ids.length) throw notFound('Evidence request not found');

        const existing = await db.auditEvidenceRequest.findMany({
            where: { tenantId: ctx.tenantId, auditId: input.toAuditId },
            select: { title: true },
            take: IMPORT_EXISTING_TITLES_CAP + 1,
        });
        if (existing.length > IMPORT_EXISTING_TITLES_CAP) {
            throw new ConflictError('This audit has too many evidence requests to check a copy against.', {
                reason: 'AUDIT_TOO_LARGE_TO_COPY',
            });
        }
        const seen = new Set(existing.map((r) => r.title.trim().toLowerCase()));

        const people = rows.flatMap((r) => [...r.requesters, ...r.requestees].map((p) => p.userId));
        const eligibility = await readEligibility(db, ctx, [ctx.userId, ...people]);

        const out: EvidenceRequestCopyResult = { created: 0, createdIds: [], skipped: [], adjusted: [], templatesCopied: 0, tagsCopied: 0 };
        // The firm's field values come along while they are still live values of a named field (4Ug).
        const firmDefs = await readFirmRequestFields(ctx.tenantId);
        const copies: Array<{ fromRequestId: string; input: CreateEvidenceRequestInput }> = [];
        const dropsByRow: Array<{
            label: string;
            title: string;
            dropped: string[];
            controlDropped: boolean;
            firmFieldsDropped: string[];
        }> = [];
        for (const row of rows) {
            const label = evidenceRequestLabel(row.number);
            const key = row.title.trim().toLowerCase();
            if (seen.has(key)) {
                out.skipped.push({ label, title: row.title, reason: 'DUPLICATE_TITLE' });
                continue;
            }
            seen.add(key);

            const priorRequesters = row.requesters.map((p) => p.userId).filter((id) => id !== ctx.userId);
            const requesterIds = [ctx.userId, ...priorRequesters.filter((id) => eligibility.requester.has(id))].slice(
                0,
                MAX_PEOPLE_PER_SIDE,
            );
            const requesteeIds = row.requestees
                .map((p) => p.userId)
                .filter((id) => eligibility.requestee.has(id) && !requesterIds.includes(id))
                .slice(0, MAX_PEOPLE_PER_SIDE);
            const kept = new Set([...requesterIds, ...requesteeIds]);
            const dropped = [...new Set([...priorRequesters, ...row.requestees.map((p) => p.userId)])].filter(
                (id) => !kept.has(id) && id !== ctx.userId,
            );
            const controlDropped = row.controlId !== null && (row.control === null || row.control.deletedAt !== null);
            const firmValues = liveFirmValues(firmDefs, row);
            // A field the firm no longer names is out of use, so only a named one is reported.
            const firmFieldsDropped = firmDefs.flatMap((d) => {
                const column = `firmFieldValue${d.slot}Id` as keyof FirmValueIds;
                return d.name && row[column] && !firmValues[column] ? [d.name] : [];
            });

            copies.push({
                fromRequestId: row.id,
                input: {
                    auditId: input.toAuditId,
                    title: row.title,
                    description: row.description,
                    controlId: controlDropped ? null : row.controlId,
                    requesterIds: requesterIds.filter((u) => u !== ctx.userId),
                    requesteeIds,
                    // The prior primaries come along while they are still on the copy (4Ui).
                    primaryRequesterId: keptPrimary(row.requesters, requesterIds),
                    primaryRequesteeId: keptPrimary(row.requestees, requesteeIds),
                    open: false,
                    copiedFrom: { auditId: input.fromAuditId, requestId: row.id },
                    firmValues,
                    // The firm's restrictions on the client come along (4Ul, decision 151).
                    restrictions: restrictionsOf(row),
                },
            });
            if (dropped.length > 0 || controlDropped || firmFieldsDropped.length > 0) {
                dropsByRow.push({ label, title: row.title, dropped, controlDropped, firmFieldsDropped });
            }
        }
        made = await createEvidenceRequestsInTx(db, ctx, input.toAuditId, copies.map((c) => c.input));
        out.createdIds = made.map((m) => m.id);
        const copiedPairs = copies.map((c, i) => ({ fromRequestId: c.fromRequestId, toRequestId: out.createdIds[i] }));
        out.created = out.createdIds.length;
        // On unless the copier turned it off (decision 122).
        if (input.copyTemplates !== false) out.templatesCopied = await copyTemplatesInTx(db, ctx, copiedPairs);
        out.tagsCopied = await copyTagsInTx(db, ctx, copiedPairs);

        const droppedIds = [...new Set(dropsByRow.flatMap((d) => d.dropped))];
        const users = droppedIds.length
            ? await db.user.findMany({ where: { id: { in: droppedIds } }, select: { id: true, name: true }, take: droppedIds.length })
            : [];
        const nameOf = new Map(users.map((u) => [u.id, u.name]));
        out.adjusted = dropsByRow.map((d) => ({
            label: d.label,
            title: d.title,
            peopleDropped: d.dropped.map((id) => ({ id, name: nameOf.get(id) ?? null })),
            controlDropped: d.controlDropped,
            firmFieldsDropped: d.firmFieldsDropped,
        }));

        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUESTS_COPIED_FORWARD',
            entityType: 'Audit',
            entityId: input.toAuditId,
            details: `Evidence requests copied forward: ${out.created} created, ${out.skipped.length} skipped`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_requests_copied_forward',
                fromAuditId: input.fromAuditId,
                chosen: ids.length,
                created: out.created,
                skipped: out.skipped.length,
                adjusted: out.adjusted.length,
                templatesCopied: out.templatesCopied,
                tagsCopied: out.tagsCopied,
            },
        });
        return out;
    }, REQUEST_BULK_TX);
    await logCreatedTogether(ctx, made);
    return result;
}

// ─── Find and replace (Infleqt Audit 4Up) ───────────────────────────

/** An audit with more requests than this is refused rather than searched in part. */
export const REPLACE_READ_CAP = IMPORT_EXISTING_TITLES_CAP;
/** How many requests one transaction of a replace changes. */
const REPLACE_CHUNK = 50;

const REPLACE_SELECT = {
    id: true,
    number: true,
    title: true,
    description: true,
    status: true,
    updatedAt: true,
    submittedByUserId: true,
    audit: { select: { status: true } },
    requesters: { select: { userId: true, isPrimary: true } },
    requestees: { select: { userId: true, isPrimary: true } },
} satisfies Prisma.AuditEvidenceRequestSelect;

type ReplaceRow = Prisma.AuditEvidenceRequestGetPayload<{ select: typeof REPLACE_SELECT }>;

export interface EvidenceRequestReplaceInput {
    auditId: string;
    find: string;
    replacement: string;
    matchCase: boolean;
    fields: ReplaceField[];
}

export interface EvidenceRequestReplaceMatch {
    id: string;
    label: string;
    status: EvidenceRequestStatus;
    title: string;
    /** The title afterwards; null when the title does not change. */
    titleAfter: string | null;
    titleMatches: number;
    descriptionMatches: number;
    /** The description around its first match, before and after; null when it does not change. */
    descriptionExcerpt: { before: string; after: string } | null;
    /** Names this request's text as previewed; the apply refuses a request whose text has moved since. */
    fingerprint: string;
    /** Why it would be left as it is; null when it would change. */
    skip: ReplaceSkipReason | null;
}

export interface EvidenceRequestReplacePreview {
    matches: EvidenceRequestReplaceMatch[];
    /** Matching requests the caller may change (`skip` null). */
    changeable: number;
    /** How many occurrences, in the requests that would change. */
    occurrences: number;
}

export interface EvidenceRequestReplaceResult {
    changed: number;
    changedIds: string[];
    skipped: Array<{ id: string; label: string; title: string; reason: ReplaceSkipReason }>;
}

/** Names a request's title and description as they stand, so a preview binds the apply to what it showed. */
function replaceFingerprintOf(row: { title: string; description: string | null }): string {
    return createHash('sha256').update(`${row.title}\u0000${row.description ?? ''}`).digest('hex');
}

function replaceOptionsOf(input: EvidenceRequestReplaceInput): ReplaceOptions {
    if (input.find.length === 0 || input.find.length > FIND_MAX_LENGTH) {
        throw badRequest('Type the text to find, at most 200 characters.', { reason: 'FIND_INVALID' });
    }
    if (input.replacement.length > REPLACEMENT_MAX_LENGTH) {
        throw badRequest('The replacement is at most 500 characters.', { reason: 'REPLACEMENT_TOO_LONG' });
    }
    if (input.fields.length === 0) {
        throw badRequest('Choose titles, descriptions or both.', { reason: 'NO_FIELDS' });
    }
    // Cleaned before anything is planned, so the preview shows what is saved.
    // Not trimmed: a replacement may be, or end in, a space.
    return { find: input.find, replacement: sanitizePlainText(input.replacement), matchCase: input.matchCase };
}

/** A title or description as a save stores it: tags the replacement completed with the text around it included. */
const asSaved = (text: string): string => sanitizePlainText(text).trim();

/**
 * The gates a find and replace passes before anything is read: someone doing
 * fieldwork, in an audit firm's workspace (decision 167). The audit's being
 * live is asked in the transaction.
 */
async function assertReplaceOffered(ctx: RequestContext, auditId: string): Promise<void> {
    await assertCanCreateEvidenceRequest(ctx, auditId);
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** Why the edit rule leaves this request as it is, as a find and replace reports it. */
function editSkipOf(ctx: RequestContext, row: ReplaceRow): ReplaceSkipReason | null {
    const refusal = editRefusal(viewer(ctx), factsOf(row));
    if (refusal === null) return null;
    // The audit was checked live before anything was read.
    return refusal === 'NOT_A_REQUESTER' ? 'NOT_A_REQUESTER' : 'WRONG_STATUS';
}

/**
 * Preview a find and replace across one audit's request titles and
 * descriptions (Infleqt Audit 4Up; owner decisions 164-167): every request in
 * which the text occurs, what its title and description become, and why one
 * would be left as it is. Changes nothing. Someone doing fieldwork, in an
 * audit firm's workspace, on a live audit. The text is found literally,
 * ignoring case unless `matchCase` is set (decision 165). Requests the edit
 * rule refuses the caller are listed as skipped, with the reason (decision
 * 164). An audit past the read cap is refused rather than searched in part.
 */
export async function previewEvidenceRequestReplace(
    ctx: RequestContext,
    input: EvidenceRequestReplaceInput,
): Promise<EvidenceRequestReplacePreview> {
    await assertReplaceOffered(ctx, input.auditId);
    const options = replaceOptionsOf(input);
    return runInTenantContext(ctx, async (db) => {
        await assertAuditWritable(db, ctx, input.auditId);
        const rows = await db.auditEvidenceRequest.findMany({
            where: { tenantId: ctx.tenantId, auditId: input.auditId },
            select: REPLACE_SELECT,
            orderBy: { number: 'asc' },
            take: REPLACE_READ_CAP + 1,
        });
        if (rows.length > REPLACE_READ_CAP) {
            throw new ConflictError('This audit has too many evidence requests to search at once.', {
                reason: 'AUDIT_TOO_LARGE_TO_SEARCH',
            });
        }
        const matches: EvidenceRequestReplaceMatch[] = [];
        let occurrences = 0;
        for (const row of rows) {
            const plan = planReplace(row, options, input.fields, asSaved);
            if (plan.titleMatches + plan.descriptionMatches === 0) continue;
            const skip = editSkipOf(ctx, row) ?? plan.refusal;
            if (skip === null) occurrences += plan.titleMatches + plan.descriptionMatches;
            matches.push({
                id: row.id,
                label: evidenceRequestLabel(row.number),
                status: row.status as EvidenceRequestStatus,
                title: row.title,
                titleAfter: plan.titleAfter,
                titleMatches: plan.titleMatches,
                descriptionMatches: plan.descriptionMatches,
                descriptionExcerpt: plan.descriptionMatches > 0 ? excerptOfReplace(row.description ?? '', options) : null,
                fingerprint: replaceFingerprintOf(row),
                skip,
            });
        }
        return { matches, changeable: matches.filter((m) => m.skip === null).length, occurrences };
    }, REQUEST_BULK_TX);
}

/**
 * Apply a find and replace to the requests a preview showed (Infleqt Audit
 * 4Up): each named request whose title and description still read as they
 * did (its `fingerprint`), and that the edit rule still lets the caller
 * change, gets the replacement, judged and cleaned as an edit's text is. Any
 * other is reported skipped with its reason; nothing is half-applied to a
 * request. Each change is audited as that request's edit; one more row
 * records the act. Nobody is told, as an edit tells nobody (decision 166).
 */
export async function replaceInEvidenceRequests(
    ctx: RequestContext,
    input: EvidenceRequestReplaceInput & { requests: Array<{ id: string; fingerprint: string }> },
): Promise<EvidenceRequestReplaceResult> {
    await assertReplaceOffered(ctx, input.auditId);
    const options = replaceOptionsOf(input);
    const wanted = new Map(input.requests.map((r) => [r.id, r.fingerprint]));
    if (wanted.size === 0) throw badRequest('Choose at least one request to change.', { reason: 'NOTHING_TO_REPLACE' });
    if (wanted.size > REPLACE_APPLY_MAX) {
        throw badRequest('At most 500 evidence requests can be changed at once.', { reason: 'TOO_MANY_REQUESTS' });
    }
    // Every id must be one of this audit's requests: one that is not reads as
    // missing, and nothing is changed.
    const order = await runInTenantContext(ctx, async (db) => {
        await assertAuditWritable(db, ctx, input.auditId);
        const found = await db.auditEvidenceRequest.findMany({
            where: { tenantId: ctx.tenantId, auditId: input.auditId, id: { in: [...wanted.keys()] } },
            select: { id: true },
            orderBy: { number: 'asc' },
            take: wanted.size,
        });
        if (found.length !== wanted.size) throw notFound('Evidence request not found');
        return found.map((r) => r.id);
    });

    const out: EvidenceRequestReplaceResult = { changed: 0, changedIds: [], skipped: [] };
    const applyChunk = (ids: string[]) => runInTenantContext(ctx, async (db) => {
        await assertAuditWritable(db, ctx, input.auditId);
        const done: Pick<EvidenceRequestReplaceResult, 'changedIds' | 'skipped'> = { changedIds: [], skipped: [] };
        const rows = await db.auditEvidenceRequest.findMany({
            where: { tenantId: ctx.tenantId, auditId: input.auditId, id: { in: ids } },
            select: REPLACE_SELECT,
            orderBy: { number: 'asc' },
            take: ids.length,
        });
        for (const row of rows) {
            const label = evidenceRequestLabel(row.number);
            const skip = (reason: ReplaceSkipReason) => done.skipped.push({ id: row.id, label, title: row.title, reason });
            if (replaceFingerprintOf(row) !== wanted.get(row.id)) {
                skip('CHANGED');
                continue;
            }
            const plan = planReplace(row, options, input.fields, asSaved);
            const refusal = editSkipOf(ctx, row) ?? plan.refusal;
            if (refusal) {
                skip(refusal);
                continue;
            }
            const data: { title?: string; description?: string | null } = {};
            // Already as a save stores them: the plan judged the cleaned text.
            if (plan.titleAfter !== null) data.title = plan.titleAfter;
            if (plan.descriptionAfter !== null) data.description = plan.descriptionAfter || null;
            // A compare-and-set on what was read, so an edit at the same moment wins and this one skips.
            const written = await db.auditEvidenceRequest.updateMany({
                where: { id: row.id, tenantId: ctx.tenantId, status: row.status, updatedAt: row.updatedAt },
                data,
            });
            if (written.count !== 1) {
                skip('CHANGED');
                continue;
            }
            done.changedIds.push(row.id);
            await logEvent(db, ctx, {
                action: 'EVIDENCE_REQUEST_UPDATED',
                entityType: 'AuditEvidenceRequest',
                entityId: row.id,
                details: `Evidence request ${label} updated by find and replace`,
                detailsJson: {
                    category: 'custom',
                    event: 'evidence_request_updated',
                    auditId: input.auditId,
                    changedFields: Object.keys(data).sort(),
                    via: 'find_replace',
                },
            });
        }
        return done;
    }, REQUEST_BULK_TX);

    // A few at a time: a changed request stays locked until its transaction
    // ends, and somebody at the client may be answering it. Each is decided
    // and audited on its own, so nothing needs them to be one act.
    try {
        for (let i = 0; i < order.length; i += REPLACE_CHUNK) {
            const done = await applyChunk(order.slice(i, i + REPLACE_CHUNK));
            out.changedIds.push(...done.changedIds);
            out.skipped.push(...done.skipped);
        }
    } finally {
        out.changed = out.changedIds.length;
        // The act is recorded with what it did, one stopped part-way included.
        await runInTenantContext(ctx, (db) =>
            logEvent(db, ctx, {
                action: 'EVIDENCE_REQUESTS_REPLACED',
                entityType: 'Audit',
                entityId: input.auditId,
                details: `Find and replace across evidence requests: ${out.changed} changed, ${out.skipped.length} skipped`,
                detailsJson: {
                    category: 'custom',
                    event: 'evidence_requests_replaced',
                    chosen: wanted.size,
                    changed: out.changed,
                    skipped: out.skipped.length,
                    fields: [...input.fields].sort(),
                    matchCase: input.matchCase,
                },
            }),
        );
    }
    return out;
}

/** The columns of an export, in order. Fixed English keys, so a file reads the same in every language. */
export const EVIDENCE_REQUEST_EXPORT_COLUMNS = [
    'number',
    'title',
    'description',
    'status',
    'due_date',
    'control_code',
    'checklist_item',
    'requesters',
    'requestees',
    'evidence_count',
    'opened_at',
    'submitted_at',
    'decided_at',
] as const;

/**
 * An audit's evidence requests as CSV rows, under `audits.view`, drafts only
 * for fieldwork holders. People are named, not addressed: member email
 * addresses are an admin read. A list too long for one read refuses rather
 * than exporting part of it.
 */
export async function exportEvidenceRequests(
    ctx: RequestContext,
    auditId: string,
): Promise<{ auditTitle: string | null; rows: string[][] }> {
    const { requests, truncated } = await listEvidenceRequests(ctx, { auditId });
    if (truncated) {
        throw new ConflictError('This audit has more evidence requests than one export holds.', { reason: 'EXPORT_TOO_LARGE' });
    }
    const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
    const names = (people: Array<{ name: string | null }>) =>
        people.map((p) => p.name ?? '').filter(Boolean).join('; ');
    return {
        auditTitle: requests[0]?.auditTitle ?? null,
        rows: [
            [...EVIDENCE_REQUEST_EXPORT_COLUMNS],
            ...requests.map((r) => [
                r.label,
                r.title,
                r.description ?? '',
                r.status,
                day(r.dueDate),
                r.control?.code ?? '',
                r.checklistItem?.prompt ?? '',
                names(r.requesters),
                names(r.requestees),
                String(r.evidence.length),
                day(r.openedAt),
                day(r.submittedAt),
                day(r.decidedAt),
            ]),
        ],
    };
}
