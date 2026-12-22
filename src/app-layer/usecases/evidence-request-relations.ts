/**
 * RELATED REQUESTS (Infleqt Audit 4Uo, #6458; owner decisions 160-163). The
 * only writer of `AuditEvidenceRequestRelation`.
 *
 *   - Any two requests of one workspace, whatever their audits (160): this
 *     year's bank statements beside last year's. Never across workspaces: both
 *     requests are read in the caller's tenant, and the table's keys carry it.
 *   - Firm only (161): read and written through the auditor-side routes, and
 *     no client read selects one. Linked and unlinked by anybody doing audit
 *     fieldwork, at any status of either request.
 *   - Only the audit of the request a person acts FROM must be live: this
 *     year's request is related to one of last year's completed audit (160),
 *     and unlinked from this year's side. From a completed or cancelled
 *     audit's request nothing is linked or unlinked.
 *   - Two-way, with no label (162): one row per pair in id order, shown on
 *     both requests. At most `REQUEST_RELATION_CAP` a request. Each link and
 *     unlink is audited on the request it was made from, naming the other.
 *   - Never copied forward (163): a link belongs to one year's fieldwork.
 *
 * Audit edition only (roadmap rule 3): a workspace without it is refused
 * `NOT_IN_EDITION`, and its request page offers no Related tab.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import {
    evidenceRequestLabel,
    maySeeEvidenceRequest,
    type EvidenceRequestStatus,
} from '@/lib/audit-evidence-requests/rules';
import {
    assertCanReadEvidenceRequests,
    assertCanRelateEvidenceRequests,
    mayRelateEvidenceRequests,
} from '../policies/audit-evidence-request.policies';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** At most this many related requests on one request. */
export const REQUEST_RELATION_CAP = 20;

export interface RelatedRequestView {
    id: string;
    label: string;
    title: string;
    status: EvidenceRequestStatus;
    dueDate: string | null;
    auditId: string;
    auditTitle: string;
    linkedAt: string;
    linkedBy: { id: string; name: string | null };
}

export interface RelatedRequestsView {
    related: RelatedRequestView[];
    /** Whether the caller may link and unlink on this request now. */
    editable: boolean;
    cap: number;
}

const REQUEST_SELECT = {
    id: true,
    number: true,
    title: true,
    status: true,
    openedAt: true,
    dueDate: true,
    auditId: true,
    audit: { select: { title: true, status: true } },
} as const;

/** The pair as the table holds it: in id order. */
export function orderedPair(a: string, b: string): { firstRequestId: string; secondRequestId: string } {
    return a < b ? { firstRequestId: a, secondRequestId: b } : { firstRequestId: b, secondRequestId: a };
}

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

function viewer(ctx: RequestContext) {
    return { userId: ctx.userId, permissions: ctx.permissions, appPermissions: ctx.appPermissions };
}

/** A request of this workspace the caller may see; one never sent that they may not see reads as missing. */
async function readVisibleRequest(db: PrismaTx, ctx: RequestContext, requestId: string) {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { id: requestId, tenantId: ctx.tenantId, audit: { deletedAt: null } },
        select: REQUEST_SELECT,
    });
    if (!row || !maySeeEvidenceRequest(viewer(ctx), row)) {
        throw notFound('Evidence request not found');
    }
    return row;
}

/** The audit of the request acted from; the other request's audit may be closed (160). */
function assertWritable(auditStatus: string): void {
    if (isAuditReadOnly(auditStatus)) {
        throw new ConflictError(
            'This request’s audit is completed or cancelled, so requests can no longer be linked or unlinked from it.',
            { reason: 'AUDIT_READ_ONLY' },
        );
    }
}

/** The requests related to this one that the caller may see, newest link first. */
export async function listRelatedRequests(ctx: RequestContext, requestId: string): Promise<RelatedRequestsView> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const request = await readVisibleRequest(db, ctx, requestId);
        const rows = await db.auditEvidenceRequestRelation.findMany({
            where: { tenantId: ctx.tenantId, OR: [{ firstRequestId: requestId }, { secondRequestId: requestId }] },
            select: { firstRequestId: true, secondRequestId: true, linkedByUserId: true, createdAt: true },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            take: REQUEST_RELATION_CAP,
        });
        const otherIds = rows.map((r) => (r.firstRequestId === requestId ? r.secondRequestId : r.firstRequestId));
        const others = otherIds.length
            ? await db.auditEvidenceRequest.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: otherIds }, audit: { deletedAt: null } },
                  select: REQUEST_SELECT,
                  take: otherIds.length,
              })
            : [];
        const byId = new Map(others.map((o) => [o.id, o]));
        const linkerIds = [...new Set(rows.map((r) => r.linkedByUserId))];
        const users = linkerIds.length
            ? await db.user.findMany({ where: { id: { in: linkerIds } }, select: { id: true, name: true }, take: linkerIds.length })
            : [];
        const names = new Map(users.map((u) => [u.id, u.name]));
        const related: RelatedRequestView[] = [];
        rows.forEach((r, i) => {
            const other = byId.get(otherIds[i]);
            // One never sent that the caller may not see, or one in a deleted audit, is left out.
            if (!other || !maySeeEvidenceRequest(viewer(ctx), other)) return;
            related.push({
                id: other.id,
                label: evidenceRequestLabel(other.number),
                title: other.title,
                status: other.status as EvidenceRequestStatus,
                dueDate: other.dueDate ? other.dueDate.toISOString() : null,
                auditId: other.auditId,
                auditTitle: other.audit.title,
                linkedAt: r.createdAt.toISOString(),
                linkedBy: { id: r.linkedByUserId, name: names.get(r.linkedByUserId) ?? null },
            });
        });
        return {
            related,
            editable: mayRelateEvidenceRequests(ctx) && !isAuditReadOnly(request.audit.status),
            cap: REQUEST_RELATION_CAP,
        };
    });
}

/** Lock both requests in id order, so two links at once cannot pass the cap together. */
async function lockPair(db: PrismaTx, ctx: RequestContext, a: string, b: string): Promise<void> {
    const { firstRequestId, secondRequestId } = orderedPair(a, b);
    await db.$queryRaw`
        SELECT "id" FROM "AuditEvidenceRequest"
        WHERE "tenantId" = ${ctx.tenantId} AND "id" IN (${firstRequestId}, ${secondRequestId})
        ORDER BY "id"
        FOR UPDATE`;
}

async function relationCount(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<number> {
    return db.auditEvidenceRequestRelation.count({
        where: { tenantId: ctx.tenantId, OR: [{ firstRequestId: requestId }, { secondRequestId: requestId }] },
    });
}

/**
 * Link two requests of this workspace. Linking a pair already linked changes
 * nothing and writes nothing.
 */
export async function linkRelatedRequest(
    ctx: RequestContext,
    requestId: string,
    otherRequestId: string,
): Promise<RelatedRequestsView> {
    await assertCanRelateEvidenceRequests(ctx, requestId);
    await assertInEdition(ctx);
    if (requestId === otherRequestId) {
        throw badRequest('A request cannot be related to itself.', { reason: 'RELATION_TO_ITSELF' });
    }
    await runInTenantContext(ctx, async (db) => {
        const request = await readVisibleRequest(db, ctx, requestId);
        const other = await readVisibleRequest(db, ctx, otherRequestId);
        assertWritable(request.audit.status);
        await lockPair(db, ctx, requestId, otherRequestId);
        const pair = orderedPair(requestId, otherRequestId);
        const existing = await db.auditEvidenceRequestRelation.findFirst({
            where: { tenantId: ctx.tenantId, ...pair },
            select: { id: true },
        });
        if (existing) return;
        const held = Math.max(await relationCount(db, ctx, requestId), await relationCount(db, ctx, otherRequestId));
        if (held >= REQUEST_RELATION_CAP) {
            throw new ConflictError(`A request has at most ${REQUEST_RELATION_CAP} related requests.`, {
                reason: 'RELATION_CAP',
            });
        }
        await db.auditEvidenceRequestRelation.create({
            data: { tenantId: ctx.tenantId, ...pair, linkedByUserId: ctx.userId },
        });
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_RELATED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Evidence request ${evidenceRequestLabel(request.number)} related to ${evidenceRequestLabel(other.number)}`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_request_related',
                auditId: request.auditId,
                relatedRequestId: otherRequestId,
                relatedAuditId: other.auditId,
            },
        });
    });
    return listRelatedRequests(ctx, requestId);
}

/** Unlink two related requests, from either side. */
export async function unlinkRelatedRequest(
    ctx: RequestContext,
    requestId: string,
    otherRequestId: string,
): Promise<RelatedRequestsView> {
    await assertCanRelateEvidenceRequests(ctx, requestId);
    await assertInEdition(ctx);
    await runInTenantContext(ctx, async (db) => {
        const request = await readVisibleRequest(db, ctx, requestId);
        assertWritable(request.audit.status);
        const removed = await db.auditEvidenceRequestRelation.deleteMany({
            where: { tenantId: ctx.tenantId, ...orderedPair(requestId, otherRequestId) },
        });
        if (removed.count === 0) throw notFound('Related request not found');
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_UNRELATED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Evidence request ${evidenceRequestLabel(request.number)} no longer related to another request`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_request_unrelated',
                auditId: request.auditId,
                relatedRequestId: otherRequestId,
            },
        });
    });
    return listRelatedRequests(ctx, requestId);
}
