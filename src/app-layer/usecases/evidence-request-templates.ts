/**
 * Template files on an evidence request (Infleqt Audit 4Uf, #6449; owner
 * decisions 120-123): a blank workbook or a form the firm attaches for the
 * client to download and fill. The only writer of
 * `AuditEvidenceRequestTemplate`.
 *
 *   - Added and removed by anybody who may edit the request
 *     (`assertCanEditEvidenceRequest`: a requester doing fieldwork, while the
 *     request is Draft, Open or Returned and its audit is not closed). Once it
 *     is Submitted or Accepted its templates stay as they are.
 *   - Every upload is checked as every upload is (type, size)
 *     and stored as a record of its own (`storeUploadAlone`). A record
 *     is shared only with the templates a copy-forward made from it
 *     (`copyTemplatesInTx`), so removing the last holder deletes the bytes.
 *     A file too large for one request comes in pieces through a door of its
 *     own (`REQUEST_TEMPLATE_UPLOADS`), held at every step to the same rules.
 *   - A download is recorded nowhere but the file-egress ledger the route
 *     writes (decision 123): no audit row, and nobody is shown who downloaded.
 *   - The client reads templates through its own scope
 *     (`client-evidence-requests.ts`); this module is the firm's side.
 *   - Audit edition only (decision 168): refused `NOT_IN_EDITION` elsewhere,
 *     where a template already stored stays, hidden.
 */
import { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { isAllowedMime } from '@/lib/storage';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import {
    evidenceRequestLabel,
    maySeeEvidenceRequest,
    type EvidenceRequestFacts,
    type EvidenceRequestStatus,
} from '@/lib/audit-evidence-requests/rules';
import {
    assertCanEditEvidenceRequest,
    assertCanReadEvidenceRequests,
} from '../policies/audit-evidence-request.policies';
import { recordStoredFileAloneInTx, storeUploadAlone } from '../services/stored-upload';
import { targetOf, type UploadDoor } from '../services/stored-upload-rules';
import { claimUnheldFiles, releaseClaimedFiles } from '../services/stored-file-release';
import { runWithWrittenFile } from '../services/written-file';
import { fileSafetyOf, type FileSafety } from '../services/file-safety';
import { SERVABLE_FILE_SELECT, serveTemplateFile } from '../services/client-request-files';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** At most this many templates on one request. */
export const REQUEST_TEMPLATE_CAP = 10;

/** What a read of a request's templates selects, on either side. */
export const TEMPLATE_SELECT = {
    id: true,
    addedByUserId: true,
    createdAt: true,
    fileRecord: { select: { originalName: true, sizeBytes: true, scanStatus: true } },
    deletedFileName: true,
    fileDeletedAt: true,
} satisfies Prisma.AuditEvidenceRequestTemplateSelect;

export type TemplateRow = Prisma.AuditEvidenceRequestTemplateGetPayload<{ select: typeof TEMPLATE_SELECT }>;

/** A template as the firm sees it. */
export interface RequestTemplateView {
    id: string;
    fileName: string;
    /** Null once the file was deleted. */
    sizeBytes: number | null;
    /** Whether it may be opened; null once the file was deleted. */
    safety: FileSafety | null;
    addedBy: { id: string; name: string | null };
    createdAt: string;
    /** When it was deleted under the period the firm keeps client files for. */
    fileDeletedAt: string | null;
}

/** A template as a Client sees it: the file, and nothing of who added it. One deleted under the period is not shown. */
export interface ClientRequestTemplateView {
    id: string;
    fileName: string;
    sizeBytes: number;
    safety: FileSafety;
}

/** The file's name, which a deleted file leaves on its row. */
export const templateFileName = (row: Pick<TemplateRow, 'fileRecord' | 'deletedFileName'>): string =>
    row.fileRecord?.originalName ?? row.deletedFileName ?? '';

export function templateViewOf(row: TemplateRow, names: ReadonlyMap<string, string | null>): RequestTemplateView {
    return {
        id: row.id,
        fileName: templateFileName(row),
        sizeBytes: row.fileRecord?.sizeBytes ?? null,
        safety: row.fileRecord ? fileSafetyOf(row.fileRecord.scanStatus) : null,
        addedBy: { id: row.addedByUserId, name: names.get(row.addedByUserId) ?? null },
        createdAt: row.createdAt.toISOString(),
        fileDeletedAt: row.fileDeletedAt?.toISOString() ?? null,
    };
}

export function clientTemplateViewOf(row: TemplateRow): ClientRequestTemplateView {
    return {
        id: row.id,
        fileName: templateFileName(row),
        sizeBytes: row.fileRecord?.sizeBytes ?? 0,
        safety: fileSafetyOf(row.fileRecord?.scanStatus),
    };
}

// ─── The request ────────────────────────────────────────────────────

/** Audit edition only (owner decision 168): asked after the caller's own permission, before any request is read. */
async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

const requestFactsSelect = {
    id: true,
    number: true,
    auditId: true,
    status: true,
    openedAt: true,
    submittedByUserId: true,
    audit: { select: { status: true } },
    requesters: { select: { userId: true } },
    requestees: { select: { userId: true } },
} satisfies Prisma.AuditEvidenceRequestSelect;

type RequestFactsRow = Prisma.AuditEvidenceRequestGetPayload<{ select: typeof requestFactsSelect }>;

/** The request as the firm's side reads it: one never sent that the caller may not see reads as missing. */
async function readRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestFactsRow> {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { id: requestId, tenantId: ctx.tenantId, audit: { deletedAt: null } },
        select: requestFactsSelect,
    });
    if (!row || !maySeeEvidenceRequest(ctx, row)) {
        throw notFound('Evidence request not found');
    }
    return row;
}

function factsOf(row: RequestFactsRow): EvidenceRequestFacts {
    return {
        status: row.status as EvidenceRequestStatus,
        requesterIds: row.requesters.map((p) => p.userId),
        requesteeIds: row.requestees.map((p) => p.userId),
        submittedByUserId: row.submittedByUserId,
        auditReadOnly: isAuditReadOnly(row.audit.status),
    };
}

/** The request, if the caller may change its templates now. */
async function readEditableRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestFactsRow> {
    const row = await readRequest(db, ctx, requestId);
    await assertCanEditEvidenceRequest(ctx, requestId, factsOf(row));
    return row;
}

async function assertRoom(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<void> {
    const count = await db.auditEvidenceRequestTemplate.count({ where: { tenantId: ctx.tenantId, requestId } });
    if (count >= REQUEST_TEMPLATE_CAP) {
        throw badRequest(`A request can hold at most ${REQUEST_TEMPLATE_CAP} template files.`, {
            reason: 'TEMPLATE_CAP_REACHED',
        });
    }
}

async function logTemplate(
    db: PrismaTx,
    ctx: RequestContext,
    row: Pick<RequestFactsRow, 'id' | 'number' | 'auditId'>,
    action: 'EVIDENCE_REQUEST_TEMPLATE_ADDED' | 'EVIDENCE_REQUEST_TEMPLATE_REMOVED',
    templateId: string,
): Promise<void> {
    const added = action === 'EVIDENCE_REQUEST_TEMPLATE_ADDED';
    await logEvent(db, ctx, {
        action,
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `Template file ${added ? 'added to' : 'removed from'} ${evidenceRequestLabel(row.number)}`,
        detailsJson: {
            category: 'relationship',
            event: added ? 'evidence_request_template_added' : 'evidence_request_template_removed',
            sourceEntity: 'AuditEvidenceRequest',
            sourceId: row.id,
            targetEntity: 'AuditEvidenceRequestTemplate',
            targetId: templateId,
            relation: 'provides',
            auditId: row.auditId,
        },
    });
}

async function namesOf(db: PrismaTx, ids: readonly string[]): Promise<Map<string, string | null>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true }, take: unique.length });
    return new Map(users.map((u) => [u.id, u.name]));
}

// ─── Reading ────────────────────────────────────────────────────────

/** A request's templates, oldest first, for anybody on the firm's side who sees the request. */
export async function listRequestTemplates(ctx: RequestContext, requestId: string): Promise<RequestTemplateView[]> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        await readRequest(db, ctx, requestId);
        const rows = await db.auditEvidenceRequestTemplate.findMany({
            where: { tenantId: ctx.tenantId, requestId },
            select: TEMPLATE_SELECT,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: REQUEST_TEMPLATE_CAP,
        });
        const names = await namesOf(db, rows.map((r) => r.addedByUserId));
        return rows.map((r) => templateViewOf(r, names));
    });
}

/** The bytes of a template, for anybody on the firm's side who sees the request. */
export async function downloadRequestTemplate(ctx: RequestContext, requestId: string, templateId: string) {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        await readRequest(db, ctx, requestId);
        const template = await db.auditEvidenceRequestTemplate.findFirst({
            where: { id: templateId, tenantId: ctx.tenantId, requestId },
            select: { fileRecord: { select: SERVABLE_FILE_SELECT } },
        });
        if (!template) throw notFound('Template not found');
        return serveTemplateFile(ctx, template.fileRecord);
    });
}

// ─── Adding ─────────────────────────────────────────────────────────

/** What is asked before a file is taken, and again when it is recorded: the edit right and the room. */
async function assertMayAttach(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestFactsRow> {
    const row = await readEditableRequest(db, ctx, requestId);
    await assertRoom(db, ctx, requestId);
    return row;
}

/**
 * Record a stored file as a template of the request, in the caller's
 * transaction and under the request's lock: a request submitted while the file
 * was on its way refuses, and two files at once cannot both take the last place.
 */
async function recordTemplateInTx(
    db: PrismaTx,
    ctx: RequestContext,
    requestId: string,
    createRecord: () => Promise<{ fileRecordId: string }>,
): Promise<TemplateRow> {
    await db.$queryRaw`
        SELECT "id" FROM "AuditEvidenceRequest"
        WHERE "id" = ${requestId} AND "tenantId" = ${ctx.tenantId}
        FOR UPDATE`;
    const row = await assertMayAttach(db, ctx, requestId);
    const { fileRecordId } = await createRecord();
    const template = await db.auditEvidenceRequestTemplate.create({
        data: { tenantId: ctx.tenantId, requestId, fileRecordId, addedByUserId: ctx.userId },
        select: TEMPLATE_SELECT,
    });
    await logTemplate(db, ctx, row, 'EVIDENCE_REQUEST_TEMPLATE_ADDED', template.id);
    return template;
}

/**
 * Attach one file. The edit right and the room are asked before the bytes are
 * stored, and again in the transaction that records the template,
 * so a request that moved during the upload refuses and the bytes are dropped.
 */
export async function addRequestTemplate(
    ctx: RequestContext,
    requestId: string,
    file: File,
): Promise<RequestTemplateView> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    await runInTenantContext(ctx, (db) => assertMayAttach(db, ctx, requestId));
    const stored = await storeUploadAlone(ctx, file);
    return runWithWrittenFile(ctx, stored.write, async (db) => {
        const template = await recordTemplateInTx(db, ctx, requestId, () => stored.create(db));
        return templateViewOf(template, await namesOf(db, [ctx.userId]));
    });
}

/** The template door's floor: somebody who sees requests, in an audit firm's workspace. */
async function assertMayEnterTemplateDoor(ctx: RequestContext): Promise<void> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
}

/** The firm's door for a template file sent in pieces: the ordinary upload's rules, and no other purpose. */
export const REQUEST_TEMPLATE_UPLOADS = {
    purposes: {
        REQUEST_TEMPLATE_FILE: {
            accepts: (file) => isAllowedMime(file.type),
            authorize: async (ctx, subject) => {
                // The finishing job comes through no door, so it is asked here too.
                await assertMayEnterTemplateDoor(ctx);
                await runInTenantContext(ctx, (db) => assertMayAttach(db, ctx, targetOf(subject)));
            },
            record: async (db, ctx, subject, stored) => {
                const { id } = await recordTemplateInTx(db, ctx, targetOf(subject), () => recordStoredFileAloneInTx(db, ctx, stored));
                return { recordId: id, kind: 'CREATED', bytesRedundant: false };
            },
            after: async () => {},
        },
    },
    assertMayEnter: assertMayEnterTemplateDoor,
    partPath: (ctx, uploadId, partNumber) =>
        `/api/t/${ctx.tenantSlug}/audits/evidence-requests/template-uploads/${uploadId}/parts/${partNumber}`,
} satisfies UploadDoor;

// ─── Removing ───────────────────────────────────────────────────────

/** Remove a template; its file goes too when nothing else holds it. */
export async function removeRequestTemplate(ctx: RequestContext, requestId: string, templateId: string): Promise<void> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    const files = await runInTenantContext(ctx, async (db) => {
        const row = await readEditableRequest(db, ctx, requestId);
        const template = await db.auditEvidenceRequestTemplate.findFirst({
            where: { id: templateId, tenantId: ctx.tenantId, requestId },
            select: { id: true, fileRecordId: true },
        });
        if (!template) throw notFound('Template not found');
        const removed = await db.auditEvidenceRequestTemplate.deleteMany({
            where: { id: template.id, tenantId: ctx.tenantId, requestId },
        });
        if (removed.count !== 1) {
            throw new ConflictError('This template changed while you were removing it. Reload the request and try again.', {
                reason: 'TEMPLATE_CHANGED',
            });
        }
        await logTemplate(db, ctx, row, 'EVIDENCE_REQUEST_TEMPLATE_REMOVED', template.id);
        return claimUnheldFiles(db, {
            tenantId: ctx.tenantId,
            fileRecordIds: [template.fileRecordId],
            removing: { AuditEvidenceRequestTemplate: [template.id] },
            storedOnly: true,
            deletedByUserId: ctx.userId,
        });
    });
    await releaseClaimedFiles(files);
}

// ─── Copying forward ────────────────────────────────────────────────

/**
 * Give each copied request the templates of the request it was copied from
 * (decision 122, the copy dialog's switch), inside the copy's transaction.
 * The copies share the source's file records: each is taken `FOR SHARE` and
 * must still be STORED, so a removal of the last holder running at the same
 * time either waits for this copy or has already deleted the record, which is
 * then left out. Returns how many templates were copied.
 */
export async function copyTemplatesInTx(
    db: PrismaTx,
    ctx: RequestContext,
    pairs: ReadonlyArray<{ fromRequestId: string; toRequestId: string }>,
): Promise<number> {
    if (pairs.length === 0) return 0;
    const sources = pairs.map((p) => p.fromRequestId);
    const templates = await db.auditEvidenceRequestTemplate.findMany({
        where: { tenantId: ctx.tenantId, requestId: { in: sources }, fileRecordId: { not: null } },
        select: { requestId: true, fileRecordId: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: sources.length * REQUEST_TEMPLATE_CAP,
    });
    if (templates.length === 0) return 0;
    const fileIds = [...new Set(templates.map((t) => t.fileRecordId as string))];
    const live = await db.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "FileRecord"
        WHERE "id" IN (${Prisma.join(fileIds)}) AND "tenantId" = ${ctx.tenantId} AND "status" = 'STORED'
        FOR SHARE`;
    const stored = new Set(live.map((r) => r.id));
    const targetOf = new Map(pairs.map((p) => [p.fromRequestId, p.toRequestId]));
    const data = templates
        .filter((t) => stored.has(t.fileRecordId as string) && targetOf.has(t.requestId))
        .map((t) => ({
            tenantId: ctx.tenantId,
            requestId: targetOf.get(t.requestId) as string,
            fileRecordId: t.fileRecordId,
            addedByUserId: ctx.userId,
        }));
    if (data.length === 0) return 0;
    await db.auditEvidenceRequestTemplate.createMany({ data });
    return data.length;
}
