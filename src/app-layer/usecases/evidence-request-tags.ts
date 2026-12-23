/**
 * The firm's tags on an evidence request (Infleqt Audit 4Uh, #6451; owner
 * decisions 128-131). The only writer of `AuditEvidenceRequestTag`.
 *
 *   - A workspace's own (128): created by typing, offered again from the tags
 *     this workspace's requests already carry. There is no list of tags apart
 *     from those rows, and one client workspace never sees another's.
 *   - Firm only (129): read with the auditor-side request view; no client read
 *     selects one.
 *   - Put on and taken off by anybody doing audit fieldwork, whatever the
 *     request's status (130). A completed or cancelled audit's requests stay
 *     as they are, as they do for everything else.
 *   - Copied forward with the request (131), always.
 *   - Audit edition only (168): refused `NOT_IN_EDITION` elsewhere, where a
 *     tag already stored stays, hidden.
 *
 * A tag is one per request by key (the label in lower case). A new tag whose
 * key the workspace already uses takes the label it already has, so one tag
 * reads one way everywhere.
 */
import { Prisma } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { evidenceRequestLabel, maySeeEvidenceRequest, NEVER_SENT_WHERE } from '@/lib/audit-evidence-requests/rules';
import {
    REQUEST_TAG_CAP,
    REQUEST_TAG_MAX_CHARS,
    tagKeyOf,
    tagLabelOf,
    type RequestTagView,
    type WorkspaceTag,
} from '@/lib/audit-evidence-requests/tags';
import { assertCanReadEvidenceRequests, assertCanTagEvidenceRequests } from '../policies/audit-evidence-request.policies';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** At most this many distinct tags are offered from a workspace. */
export const WORKSPACE_TAG_READ_CAP = 300;

export const TAG_SELECT = { id: true, tagLabel: true, tagKey: true } as const;

export function tagViewOf(row: { id: string; tagLabel: string; tagKey: string }): RequestTagView {
    return { id: row.id, label: row.tagLabel, key: row.tagKey };
}

/** A typed tag, cleaned: refused when empty or too long. */
export function cleanTag(raw: string): { label: string; key: string } {
    const label = tagLabelOf(sanitizePlainText(raw));
    if (!label) throw badRequest('Type a tag.', { reason: 'TAG_EMPTY' });
    if (label.length > REQUEST_TAG_MAX_CHARS) {
        throw badRequest(`A tag is at most ${REQUEST_TAG_MAX_CHARS} characters.`, { reason: 'TAG_TOO_LONG' });
    }
    return { label, key: tagKeyOf(label) };
}

/** Audit edition only (owner decision 168): asked after the caller's own permission, before any request is read. */
async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** The request, in this tenant and in an audit that still exists. */
async function readRequest(db: PrismaTx, ctx: RequestContext, requestId: string) {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { id: requestId, tenantId: ctx.tenantId, audit: { deletedAt: null } },
        select: { id: true, number: true, auditId: true, audit: { select: { status: true } } },
    });
    if (!row) throw notFound('Evidence request not found');
    return row;
}

function assertWritable(auditStatus: string): void {
    if (isAuditReadOnly(auditStatus)) {
        throw new ConflictError('This audit is completed or cancelled, so its requests’ tags can no longer change.', {
            reason: 'AUDIT_READ_ONLY',
        });
    }
}

/**
 * The label the workspace already gives these keys, one read: the oldest tag
 * of each key wins, so a tag keeps the spelling it was first given.
 */
async function workspaceLabels(db: PrismaTx, ctx: RequestContext, keys: readonly string[]): Promise<Map<string, string>> {
    if (keys.length === 0) return new Map();
    const rows = await db.auditEvidenceRequestTag.findMany({
        where: { tenantId: ctx.tenantId, tagKey: { in: [...keys] } },
        select: { tagKey: true, tagLabel: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        distinct: ['tagKey'],
        take: keys.length,
    });
    return new Map(rows.map((r) => [r.tagKey, r.tagLabel]));
}

/**
 * Put these typed tags on a request in the caller's transaction, skipping one
 * it already carries. Refuses past the per-request cap. Returns how many were
 * new. The caller has asked who may tag.
 */
export async function addTagsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    requestId: string,
    typed: readonly string[],
): Promise<number> {
    const wanted = new Map<string, string>();
    for (const raw of typed) {
        const { label, key } = cleanTag(raw);
        if (!wanted.has(key)) wanted.set(key, label);
    }
    if (wanted.size === 0) return 0;
    // One tagging of a request at a time, so two at once cannot pass the cap together.
    await db.$queryRaw`
        SELECT "id" FROM "AuditEvidenceRequest"
        WHERE "id" = ${requestId} AND "tenantId" = ${ctx.tenantId}
        FOR UPDATE`;
    const held = await db.auditEvidenceRequestTag.findMany({
        where: { tenantId: ctx.tenantId, requestId },
        select: { tagKey: true },
        take: REQUEST_TAG_CAP + wanted.size,
    });
    const heldKeys = new Set(held.map((t) => t.tagKey));
    const fresh = [...wanted.keys()].filter((k) => !heldKeys.has(k));
    if (fresh.length === 0) return 0;
    if (heldKeys.size + fresh.length > REQUEST_TAG_CAP) {
        throw new ConflictError(`A request carries at most ${REQUEST_TAG_CAP} tags.`, { reason: 'TAG_CAP' });
    }
    const labels = await workspaceLabels(db, ctx, fresh);
    const result = await db.auditEvidenceRequestTag.createMany({
        data: fresh.map((key) => ({
            tenantId: ctx.tenantId,
            requestId,
            tagKey: key,
            tagLabel: labels.get(key) ?? (wanted.get(key) as string),
            addedByUserId: ctx.userId,
        })),
        // Somebody else putting the same tag on at the same moment is the same act.
        skipDuplicates: true,
    });
    return result.count;
}

/** Put a typed tag on a request. Putting on one it carries returns that one. */
export async function addRequestTag(ctx: RequestContext, requestId: string, raw: string): Promise<RequestTagView> {
    await assertCanTagEvidenceRequests(ctx, requestId);
    await assertInEdition(ctx);
    const { key } = cleanTag(raw);
    return runInTenantContext(ctx, async (db) => {
        const request = await readRequest(db, ctx, requestId);
        assertWritable(request.audit.status);
        const added = await addTagsInTx(db, ctx, requestId, [raw]);
        const row = await db.auditEvidenceRequestTag.findFirst({
            where: { tenantId: ctx.tenantId, requestId, tagKey: key },
            select: TAG_SELECT,
        });
        if (!row) throw notFound('Tag not found');
        if (added > 0) {
            await logEvent(db, ctx, {
                action: 'EVIDENCE_REQUEST_TAG_ADDED',
                entityType: 'AuditEvidenceRequest',
                entityId: requestId,
                details: `Tag added to evidence request ${evidenceRequestLabel(request.number)}`,
                detailsJson: { category: 'custom', event: 'evidence_request_tag_added', auditId: request.auditId, tagId: row.id },
            });
        }
        return tagViewOf(row);
    });
}

/** Take a tag off a request. */
export async function removeRequestTag(ctx: RequestContext, requestId: string, tagId: string): Promise<void> {
    await assertCanTagEvidenceRequests(ctx, requestId);
    await assertInEdition(ctx);
    await runInTenantContext(ctx, async (db) => {
        const request = await readRequest(db, ctx, requestId);
        assertWritable(request.audit.status);
        const removed = await db.auditEvidenceRequestTag.deleteMany({
            where: { id: tagId, requestId, tenantId: ctx.tenantId },
        });
        if (removed.count === 0) throw notFound('Tag not found');
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_TAG_REMOVED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Tag removed from evidence request ${evidenceRequestLabel(request.number)}`,
            detailsJson: { category: 'custom', event: 'evidence_request_tag_removed', auditId: request.auditId, tagId },
        });
    });
}

/**
 * The tags this workspace's requests carry, most used first, each with the
 * label it reads as and how many requests carry it: what the tag field offers
 * and the list filters by. The tags of a request never sent (a draft, or a
 * draft that was cancelled) count only for someone who sees drafts, so the
 * list never names a tag only a hidden request carries.
 */
export async function listWorkspaceRequestTags(ctx: RequestContext): Promise<{ tags: WorkspaceTag[] }> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    const seeDrafts = maySeeEvidenceRequest(
        { userId: ctx.userId, permissions: ctx.permissions, appPermissions: ctx.appPermissions },
        { status: 'DRAFT', openedAt: null },
    );
    return runInTenantContext(ctx, async (db) => {
        const groups = await db.auditEvidenceRequestTag.groupBy({
            by: ['tagKey'],
            where: {
                tenantId: ctx.tenantId,
                request: { audit: { deletedAt: null }, ...(!seeDrafts ? { NOT: NEVER_SENT_WHERE } : {}) },
            },
            _count: { _all: true },
            orderBy: [{ _count: { tagKey: 'desc' } }, { tagKey: 'asc' }],
            take: WORKSPACE_TAG_READ_CAP,
        });
        const labels = await workspaceLabels(db, ctx, groups.map((g) => g.tagKey));
        return {
            tags: groups.map((g) => ({ key: g.tagKey, label: labels.get(g.tagKey) ?? g.tagKey, count: g._count._all })),
        };
    });
}

/**
 * Copy-forward (decision 131): each copy carries its source's tags, in the
 * copy's transaction. Returns how many were copied.
 */
export async function copyTagsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    pairs: ReadonlyArray<{ fromRequestId: string; toRequestId: string }>,
): Promise<number> {
    if (pairs.length === 0) return 0;
    const sources = pairs.map((p) => p.fromRequestId);
    const tags = await db.auditEvidenceRequestTag.findMany({
        where: { tenantId: ctx.tenantId, requestId: { in: sources } },
        select: { requestId: true, tagLabel: true, tagKey: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: sources.length * REQUEST_TAG_CAP,
    });
    const targetOf = new Map(pairs.map((p) => [p.fromRequestId, p.toRequestId]));
    const data: Prisma.AuditEvidenceRequestTagCreateManyInput[] = tags
        .filter((t) => targetOf.has(t.requestId))
        .map((t) => ({
            tenantId: ctx.tenantId,
            requestId: targetOf.get(t.requestId) as string,
            tagLabel: t.tagLabel,
            tagKey: t.tagKey,
            addedByUserId: ctx.userId,
        }));
    if (data.length === 0) return 0;
    const result = await db.auditEvidenceRequestTag.createMany({ data, skipDuplicates: true });
    return result.count;
}
