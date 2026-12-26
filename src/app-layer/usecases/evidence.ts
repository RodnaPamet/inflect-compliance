import { RequestContext } from '../types';
import { EVIDENCE_CHANGED_SINCE_OPENED, evidenceReviewMarker } from '../domain/evidence-review-marker';
import { EvidenceRepository, EvidenceListFilters } from '../repositories/EvidenceRepository';
import { assertCanRead, assertCanWrite, assertCanAdmin } from '../policies/common';
import {
    assertCanDownloadEvidence,
    assertCanEditEvidence,
    assertCanReadEvidence,
    assertCanUploadEvidence,
} from '../policies/evidence.policies';
import { logEvent } from '../events/audit';
import { assertMayChangeEvidenceControlLinks } from './evidence-control-links';
import { replacedFileRetentionInTx } from './client-file-retention';
import { ConflictError, notFound, badRequest, forbidden, conflict } from '@/lib/errors/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { cachedListRead, bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import type { EvidenceType, ReviewCadence } from '@prisma/client';
import { z } from 'zod';
import { CreateEvidenceSchema, UpdateEvidenceSchema } from '@/lib/schemas';
import { evidenceContentRole, isEvidenceContentEditable } from '@/lib/evidence-content';
import { CONFINED_ROLES } from '@/lib/roles';
import { sanitizePlainText, sanitizeUrlText } from '@/lib/security/sanitize';
import { resolveTenantSlugForLinks, tenantPageLink } from '../notifications/tenant-link';
import { refuseModuleTaskWrite } from './task-module';

/**
 * Epic D.2 three-state preserving wrapper over `sanitizePlainText`.
 * `undefined` = caller did not supply the field (leave it alone),
 * `null` = caller explicitly cleared it. `sanitizePlainText` maps both
 * to `''`, which would silently turn "not supplied" into "cleared".
 */
function sanitizeOptional(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    return sanitizePlainText(v);
}

/**
 * Sanitise a caller-supplied evidence body by what `content` means for the
 * row's type: a TEXT note is prose (rendered as plain text, never as HTML), a
 * LINK target is a URL. Only ever called for the two caller-writable roles —
 * a FILE row's `content` is a storage pathKey this module derives itself.
 */
function sanitizeEvidenceBody(type: string | null | undefined, body: string): string {
    return evidenceContentRole(type) === 'url' ? sanitizeUrlText(body) : sanitizePlainText(body);
}

/**
 * #5018 — an evidence description is plain text: sanitised, trimmed, and blank
 * means "none". Three-state like `sanitizeFolder` (undefined = untouched).
 */
function sanitizeDescription(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    return sanitizePlainText(v).trim() || null;
}

/**
 * Folder is a trimmed label where blank means "no folder" (the UI groups on
 * null). Sanitising BEFORE the trim matters: `<b> </b>` is blank once the
 * markup is gone. Three-state like `sanitizeOptional`.
 */
function sanitizeFolder(v: string | null | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    return sanitizePlainText(v).trim() || null;
}

/**
 * The body an evidence edit writes: `undefined` (untouched — omitted, or sent
 * back exactly as stored), `null` (cleared — `null` or blank) or the sanitised
 * text. Clearing a LINK's URL is refused: a link with no target is no link.
 */
function editedEvidenceBody(
    existing: { type: string; content: string | null },
    supplied: string | null | undefined,
): string | null | undefined {
    if (supplied === undefined || supplied === existing.content) return undefined;
    if (supplied === null || !supplied.trim()) {
        if (evidenceContentRole(existing.type) === 'url') throw badRequest('A link needs a URL.');
        return null;
    }
    return sanitizeEvidenceBody(existing.type, supplied) || null;
}

/**
 * Every evidence record carries a title, and a title that is nothing but
 * markup is no title. The schema's `min(1)` cannot see that — `<b></b>`
 * passes it — so the check runs on the SANITISED value, as `reviewEvidence`
 * does for a rejection reason.
 */
function requireSanitisedTitle(raw: string): string {
    const title = sanitizePlainText(raw);
    if (!title.trim()) throw badRequest('Title is required');
    return title;
}

/**
 * EP-3 — collapse the many-to-many `controlIds` input + the legacy singular
 * `controlId` into a single deduped list. Empty/nullish entries are dropped.
 */
function normalizeControlIds(
    controlIds: string[] | undefined | null,
    controlId?: string | null,
): string[] {
    const set = new Set<string>();
    for (const id of controlIds ?? []) {
        if (id) set.add(id);
    }
    if (controlId) set.add(controlId);
    return [...set];
}

/** The routes the create, edit and upload usecases below serve, named on a link refusal's audit row. */
const CREATE_SURFACE = { method: 'POST', path: '/api/t/[tenantSlug]/evidence' } as const;
const UPDATE_SURFACE = { method: 'PUT', path: '/api/t/[tenantSlug]/evidence/[id]' } as const;
const UPLOAD_SURFACE = { method: 'POST', path: '/api/t/[tenantSlug]/evidence/uploads' } as const;

export async function listEvidence(
    ctx: RequestContext,
    filters?: EvidenceListFilters,
    options: { take?: number } = {},
) {
    assertCanRead(ctx);
    assertCanReadEvidence(ctx);
    return cachedListRead({
        ctx,
        entity: 'evidence',
        operation: 'list',
        // `take` participates in the cache key so a bounded SSR
        // result can't poison the unbounded API GET cache.
        params: options.take
            ? { ...(filters ?? {}), _take: options.take }
            : (filters ?? {}),
        loader: () =>
            runInTenantContext(ctx, (db) =>
                EvidenceRepository.list(db, ctx, filters, options),
            ),
    });
}

export async function listEvidencePaginated(ctx: RequestContext, params: {
    limit?: number; cursor?: string;
    filters?: { type?: string; controlId?: string; q?: string; archived?: boolean; expiring?: boolean };
}) {
    assertCanRead(ctx);
    assertCanReadEvidence(ctx);
    return cachedListRead({
        ctx,
        entity: 'evidence',
        operation: 'listPaginated',
        params,
        loader: () =>
            runInTenantContext(ctx, (db) =>
                EvidenceRepository.listPaginated(db, ctx, params),
            ),
    });
}

export async function getEvidence(ctx: RequestContext, id: string) {
    assertCanRead(ctx);
    assertCanReadEvidence(ctx);
    return runInTenantContext(ctx, async (db) => {
        const evidence = await EvidenceRepository.getById(db, ctx, id);
        if (!evidence) throw notFound('Evidence not found');
        // The record is everybody's who reads evidence; its file may not be.
        const fileWithheld = evidence.fileRecordId
            ? (await agentCampaignFilesWithheldFrom(db, ctx, [evidence.fileRecordId])).size > 0
            : false;
        const record = {
            ...evidence,
            reviewMarker: evidenceReviewMarker(evidence),
            ...(fileWithheld ? { fileWithheld: true as const } : {}),
        };
        // SP-3/audit — surface a SharePoint source link + last-sync time when
        // this evidence was imported from SharePoint (one mapping per evidence).
        const spMapping = await db.integrationSyncMapping.findFirst({
            where: {
                tenantId: ctx.tenantId,
                provider: 'sharepoint',
                localEntityType: 'Evidence',
                localEntityId: id,
            },
            select: { sourceUrl: true, lastSyncedAt: true, syncStatus: true },
        });
        // Only attach `sharePoint` when the evidence is SP-sourced — keeps the
        // shape unchanged for the common (non-SharePoint) case.
        if (!spMapping?.sourceUrl) return record;
        return {
            ...record,
            sharePoint: {
                sourceUrl: spMapping.sourceUrl,
                lastSyncedAt: spMapping.lastSyncedAt ? spMapping.lastSyncedAt.toISOString() : null,
                syncStatus: spMapping.syncStatus,
            },
        };
    });
}

export async function createEvidence(
    ctx: RequestContext,
    data: z.infer<typeof CreateEvidenceSchema> & { file?: File },
) {
    assertCanEditEvidence(ctx);

    // EP-3 — normalise the control association to a set. `controlIds` is
    // the many-to-many input; a legacy singular `controlId` is wrapped in.
    const requestedControlIds = normalizeControlIds(data.controlIds, data.controlId);
    // A record created with controls adds links, which takes the control side's
    // rule as well (#4326). Asked before anything else is read or written.
    if (requestedControlIds.length > 0) {
        await assertMayChangeEvidenceControlLinks(ctx, CREATE_SURFACE);
    }

    // R5-P1 #1/#2 — FILE evidence's `content` is a storage pathKey that ONLY the
    // multipart upload path (`uploadEvidenceFile`) may derive server-side. This
    // JSON endpoint used to write caller-supplied `content` verbatim for FILE
    // rows, which let an attacker point it at another tenant's object; the old
    // content-based ownership check ([[isFileOwnedByTenant]], now removed) then
    // trusted it. Reject FILE creation here. The deprecated in-band `uploadFile`
    // helper + its `data.file` branch (flat, non-tenant-prefixed, never scanned)
    // are gone.
    if (data.type === 'FILE') {
        throw badRequest(
            'FILE_VIA_UPLOAD',
            'FILE evidence must be created through the multipart upload endpoint (/evidence/uploads), not this JSON endpoint.',
        );
    }

    // Free text is sanitised here, before any write, so the stored row is safe
    // for every renderer that reads it back (UI, PDF export, audit-pack share
    // link, API consumers) — not only the ones that escape.
    const title = requireSanitisedTitle(data.title);

    // TEXT (note body) / LINK (target URL) only — no file metadata, no key.
    const fileName = null;
    const fileSize = null;
    const content = data.content ? sanitizeEvidenceBody(data.type, data.content) || null : null;

    const created = await runInTenantContext(ctx, async (db) => {
        // Validate every control belongs to the same tenant (foreign /
        // unknown ids are rejected — the isolation contract).
        if (requestedControlIds.length > 0) {
            const existing = await EvidenceRepository.filterExistingControlIds(db, ctx, requestedControlIds);
            const missing = requestedControlIds.filter((id) => !existing.has(id));
            if (missing.length > 0) {
                throw badRequest('INVALID_CONTROL', 'Control not found or belongs to a different tenant');
            }
        }
        await assertOwnerIsActiveMember(db, ctx, data.ownerUserId);

        const evidence = await EvidenceRepository.create(db, ctx, {
            type: data.type as EvidenceType,
            title,
            content,
            fileName,
            fileSize,
            category: sanitizeOptional(data.category),
            description: sanitizeDescription(data.description) ?? null,
            // B8 follow-up — sanitise, trim + null-coerce so empty input
            // maps to "no folder" (the UI group-by keys on null).
            folder: sanitizeFolder(data.folder) ?? null,
            owner: sanitizeOptional(data.owner),
            ownerUserId: data.ownerUserId || null,

            reviewCycle: (data.reviewCycle || null) as ReviewCadence | null,
            nextReviewDate: data.nextReviewDate ? new Date(data.nextReviewDate) : null,
            status: 'DRAFT',
        });

        // EP-3 — ONE Evidence + N join rows (no per-control clone, no
        // ControlEvidenceLink bridge). The Evidence entity is the single
        // source of truth for evidence↔control associations.
        await EvidenceRepository.createControlLinks(db, ctx, evidence.id, requestedControlIds);

        await logEvent(db, ctx, {
            action: 'CREATE',
            entityType: 'Evidence',
            entityId: evidence.id,
            details: `Created evidence: ${evidence.title}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Evidence',
                operation: 'created',
                after: { title: evidence.title, type: data.type },
                summary: `Created evidence: ${evidence.title}`,
            },
        });

        return evidence;
    });
    // Linking back to a control also affects the control list view
    // (evidence count); bump both entities.
    await bumpEntityCacheVersion(ctx, 'evidence');
    if (requestedControlIds.length > 0) await bumpEntityCacheVersion(ctx, 'control');
    return created;
}

export async function updateEvidence(ctx: RequestContext, id: string, data: z.infer<typeof UpdateEvidenceSchema>) {
    assertCanEditEvidence(ctx);

    // Sanitised before any write; each keeps the three-state contract
    // (undefined = untouched, null = cleared, string = sanitised).
    const title = data.title === undefined ? undefined : requireSanitisedTitle(data.title);
    const category = sanitizeOptional(data.category);
    const description = sanitizeDescription(data.description);
    const owner = sanitizeOptional(data.owner);

    const updated = await runInTenantContext(ctx, async (db) => {
        // `content` is only user-authored for TEXT (note body) and LINK
        // (target URL). For FILE evidence it holds the object-storage
        // pathKey written by the upload / `replaceEvidenceFile`, so
        // accepting a caller-supplied value would detach the row from its
        // file. The edit form already hides the field for FILE rows; this
        // is the server-side half of that gate, because the API is public.
        const existing = await db.evidence.findFirst({
            where: { id, tenantId: ctx.tenantId },
            select: { type: true, status: true, content: true, ownerUserId: true },
        });
        if (!existing) throw notFound('Evidence not found');

        // EP-3 — `controlIds` reconciles the links to exactly that set; omitted
        // ⇒ links untouched. The diff is taken BEFORE any write because a
        // change to it (an addition OR a removal) takes the control side's rule
        // as well (#4326). The edit form sends the set back on every save, so a
        // set equal to the current one is no change and needs nothing more.
        let linkDiff: { toAdd: string[]; toRemove: string[] } | null = null;
        if (data.controlIds !== undefined) {
            const desired = normalizeControlIds(data.controlIds, null);
            const current = await EvidenceRepository.listControlLinks(db, ctx, id);
            const currentIds = new Set(current.map((l) => l.controlId));
            const desiredSet = new Set(desired);
            linkDiff = {
                toAdd: desired.filter((cid) => !currentIds.has(cid)),
                toRemove: [...currentIds].filter((cid) => !desiredSet.has(cid)),
            };
            if (linkDiff.toAdd.length > 0 || linkDiff.toRemove.length > 0) {
                await assertMayChangeEvidenceControlLinks(ctx, UPDATE_SURFACE);
            }
            if (desired.length > 0) {
                const existingControls = await EvidenceRepository.filterExistingControlIds(db, ctx, desired);
                const missing = desired.filter((cid) => !existingControls.has(cid));
                if (missing.length > 0) {
                    throw badRequest('INVALID_CONTROL', 'Control not found or belongs to a different tenant');
                }
            }
        }

        const suppliedContent = isEvidenceContentEditable(existing.type)
            ? data.content
            : undefined;
        // The edit form sends the body back on every save. A body returned
        // exactly as stored is not an edit, so it is left alone rather than
        // re-sanitised: a row written before sanitisation keeps its body until
        // somebody actually changes it, and an unrelated edit (a new folder)
        // can neither rewrite that body nor, through the check below, void the
        // row's approval. A body that DID change is sanitised by role.
        //
        // An empty body CLEARS it: the edit form sends `null` for an empty
        // box. A note may be cleared; a link may not lose its URL.
        const content = editedEvidenceBody(existing, suppliedContent);

        // R5-P2 #4 — editing the body (TEXT note / LINK url) of an APPROVED
        // item voids the prior approval the same way replacing a file does:
        // the reviewer signed off on DIFFERENT content. Reset to SUBMITTED so
        // it re-enters review, but only when the content actually changes.
        // The same change to an item already waiting leaves it waiting. Either
        // way the person making it is recorded below as a submitter of what
        // the reviewer will now read, so they do not decide it themselves.
        const contentSubmitted =
            content !== undefined &&
            content !== existing.content &&
            CHANGED_CONTENT_AWAITS_REVIEW.has(existing.status);

        // Only an owner the edit CHANGES is checked (#5164). The edit modal
        // sends the stored owner back on every save, so re-checking it made
        // every edit of evidence whose owner had left the workspace fail
        // until somebody reassigned it.
        if (data.ownerUserId !== existing.ownerUserId) {
            await assertOwnerIsActiveMember(db, ctx, data.ownerUserId);
        }

        const evidence = await EvidenceRepository.update(db, ctx, id, {
            title,
            content,
            ...(contentSubmitted ? { status: 'SUBMITTED' } : {}),
            category,
            description,
            // B8 follow-up — folder is editable post-create. The
            // three-state contract is preserved (undefined = no
            // change; null = clear; string = set).
            folder: sanitizeFolder(data.folder),
            owner,
            ownerUserId: data.ownerUserId,

            reviewCycle: data.reviewCycle as ReviewCadence | undefined,
            nextReviewDate: data.nextReviewDate ? new Date(data.nextReviewDate) : undefined,
        });

        if (!evidence) throw notFound('Evidence not found');
        if (contentSubmitted) await EvidenceRepository.addReview(db, ctx, id, 'SUBMITTED');

        // Tags reconcile to exactly the supplied set (three-state, like
        // controlIds): omitted ⇒ untouched, [] ⇒ cleared.
        if (data.tags !== undefined) {
            await EvidenceRepository.setTags(db, ctx, id, data.tags);
        }

        // EP-3 — apply the link diff taken above. Adds/removes join rows
        // (never moves the record).
        if (linkDiff) {
            await EvidenceRepository.createControlLinks(db, ctx, id, linkDiff.toAdd);
            for (const cid of linkDiff.toRemove) {
                await EvidenceRepository.unlinkControl(db, ctx, id, cid);
            }
        }

        await logEvent(db, ctx, {
            action: 'UPDATE',
            entityType: 'Evidence',
            entityId: id,
            details: `Evidence updated`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Evidence',
                operation: 'updated',
                changedFields: Object.keys(data).filter(k => data[k as keyof typeof data] !== undefined),
                // The stored values, not the caller's: an audit row streams to
                // the tenant's SIEM and renders in the audit log.
                after: { title, category },
                summary: 'Evidence updated',
            },
        });

        return evidence;
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    if (data.controlIds !== undefined) await bumpEntityCacheVersion(ctx, 'control');
    return updated;
}

/**
 * EP-3 Part 3 — link an existing evidence record to a control from the
 * library. Creates one EvidenceControlLink (idempotent). Returns
 * `{ linked: boolean }` — false when the pair already existed.
 */
export async function linkEvidenceToControl(ctx: RequestContext, evidenceId: string, controlId: string) {
    assertCanWrite(ctx);
    assertCanReadEvidence(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const evidence = await EvidenceRepository.getById(db, ctx, evidenceId);
        if (!evidence) throw notFound('Evidence not found');
        const existing = await EvidenceRepository.filterExistingControlIds(db, ctx, [controlId]);
        if (!existing.has(controlId)) {
            throw badRequest('INVALID_CONTROL', 'Control not found or belongs to a different tenant');
        }
        const linked = await EvidenceRepository.linkControl(db, ctx, evidenceId, controlId);
        if (linked) {
            await logEvent(db, ctx, {
                action: 'CONTROL_EVIDENCE_LINKED',
                entityType: 'Evidence',
                entityId: evidenceId,
                details: `Evidence linked to control ${controlId}`,
                detailsJson: {
                    category: 'relationship',
                    operation: 'linked',
                    sourceEntity: 'Evidence',
                    sourceId: evidenceId,
                    targetEntity: 'Control',
                    targetId: controlId,
                    relation: 'evidence_control',
                },
            });
        }
        return { linked };
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    await bumpEntityCacheVersion(ctx, 'control');
    return result;
}

/**
 * EP-3 Part 3 — remove the association between an evidence record and a
 * control (deletes the EvidenceControlLink). The Evidence row itself
 * survives — this is a detach, not a delete.
 */
export async function unlinkEvidenceFromControl(ctx: RequestContext, evidenceId: string, controlId: string) {
    assertCanWrite(ctx);
    assertCanReadEvidence(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const evidence = await EvidenceRepository.getById(db, ctx, evidenceId);
        if (!evidence) throw notFound('Evidence not found');
        const removed = await EvidenceRepository.unlinkControl(db, ctx, evidenceId, controlId);
        if (removed === 0) throw notFound('Evidence is not linked to that control');
        await logEvent(db, ctx, {
            action: 'CONTROL_EVIDENCE_UNLINKED',
            entityType: 'Evidence',
            entityId: evidenceId,
            details: `Evidence unlinked from control ${controlId}`,
            detailsJson: {
                category: 'relationship',
                operation: 'unlinked',
                sourceEntity: 'Evidence',
                sourceId: evidenceId,
                targetEntity: 'Control',
                targetId: controlId,
                relation: 'evidence_control',
            },
        });
        return { success: true };
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    await bumpEntityCacheVersion(ctx, 'control');
    return result;
}

/**
 * Audit Coherence S3 (2026-05-22) — explicit state-machine table.
 *
 * Pre-this-PR `reviewEvidence` accepted any `action` string against
 * any current status; a `DRAFT → APPROVED` jump bypassed SUBMITTED.
 *
 * Author / submitter flow (EDITOR):
 *   DRAFT        → SUBMITTED   (ready for review)
 *   REJECTED     → SUBMITTED   (author revised; re-submit)
 *   NEEDS_REVIEW → SUBMITTED   (owner re-submits stale evidence)
 *
 * Reviewer flow (ADMIN):
 *   SUBMITTED → APPROVED
 *   SUBMITTED → REJECTED
 *
 * Out-of-band:
 *   APPROVED → NEEDS_REVIEW    (evidence-expiry cron, NOT this endpoint)
 */
const EVIDENCE_TRANSITIONS: Record<string, ReadonlySet<string>> = {
    DRAFT: new Set(['SUBMITTED']),
    REJECTED: new Set(['SUBMITTED']),
    NEEDS_REVIEW: new Set(['SUBMITTED']),
    SUBMITTED: new Set(['APPROVED', 'REJECTED']),
};

/**
 * Segregation of duties — is `userId` one of the people who submitted what is
 * now under review, so that they may not decide it? The submitters are those of
 * `EvidenceRepository.getLatestSubmitters`; evidence nobody submitted answers
 * with its `ownerUserId`. Asked by the single and the bulk path alike, and
 * enforced UNCONDITIONALLY — there is no per-tenant "allow self-review"
 * setting today.
 */
function isOwnSubmission(
    submitters: ReadonlyMap<string, ReadonlySet<string>>,
    evidence: { id: string; ownerUserId: string | null },
    userId: string,
): boolean {
    return submitters.get(evidence.id)?.has(userId) ?? evidence.ownerUserId === userId;
}

/** The statuses under which changed content is (again) waiting for a reviewer. */
const CHANGED_CONTENT_AWAITS_REVIEW: ReadonlySet<string> = new Set(['APPROVED', 'SUBMITTED']);

/**
 * Fire the owner notification for an APPROVED / REJECTED decision.
 * Shared by the single-item and bulk review paths so both notify
 * identically. Notification routes via `ownerUserId` only — rows
 * missing an owner FK simply don't notify (graceful degrade).
 *
 * `knownOwnerIds` is the bulk-path optimisation: the caller pre-resolves
 * which owner ids exist in one batched `findMany`, so this helper skips
 * the per-row `findUnique` (avoids an N+1 in the approve loop). The
 * single path omits it and does the canonical FK lookup here.
 */
/**
 * R5-P2 #7 — a body-supplied `ownerUserId` is stamped with `ctx.tenantId`. If it
 * isn't an ACTIVE member of this tenant we both mis-assign the row AND, via
 * notifyEvidenceOwner's unscoped `db.user.findUnique`, mint a notification for a
 * foreign user — the cross-tenant email-disclosure shape. Validate it the same
 * way control-link targets are validated. `null`/`undefined` clears the owner
 * (always allowed).
 */
async function assertOwnerIsActiveMember(
    db: import('@/lib/db-context').PrismaTx,
    ctx: RequestContext,
    ownerUserId: string | null | undefined,
): Promise<void> {
    if (!ownerUserId) return;
    const membership = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId: ownerUserId, status: 'ACTIVE' },
        select: { id: true },
    });
    if (!membership) {
        // Sentence first, code in details (#5318): the client shows `message`.
        throw badRequest('The evidence owner must be an active member of this tenant.', { reason: 'INVALID_OWNER' });
    }
}

async function notifyEvidenceOwner(
    db: import('@/lib/db-context').PrismaTx,
    ctx: RequestContext,
    evidence: { ownerUserId: string | null; title: string },
    newStatus: 'APPROVED' | 'REJECTED',
    comment?: string | null,
    knownOwnerIds?: Set<string>,
): Promise<void> {
    if (!evidence.ownerUserId) return;
    if (knownOwnerIds) {
        if (!knownOwnerIds.has(evidence.ownerUserId)) return;
    } else {
        // R5-P2 #7 — resolve strictly via an ACTIVE membership in THIS tenant,
        // not an unscoped `db.user.findUnique` (which would notify a foreign
        // user whose id was stamped onto the row). Owners are validated at write
        // time now; this is the read-side backstop.
        const member = await db.tenantMembership.findFirst({
            where: {
                tenantId: ctx.tenantId,
                userId: evidence.ownerUserId,
                status: 'ACTIVE',
                role: { notIn: [...CONFINED_ROLES] },
            },
            select: { id: true },
        });
        if (!member) return;
    }
    const stockKind = newStatus === 'APPROVED' ? 'EVIDENCE_APPROVED' : 'EVIDENCE_REJECTED';
    await db.notification.create({
        data: {
            tenantId: ctx.tenantId,
            // Non-null here: we returned early when ownerUserId is null,
            // and both branches above confirm the owner exists.
            userId: evidence.ownerUserId,
            type: newStatus === 'APPROVED' ? 'EVIDENCE_APPROVED' : 'EVIDENCE_REJECTED',
            // Stock sentences the bell words in the reader's language (#5929);
            // a reviewer's comment is their own text, shown as written.
            title: stockNotificationTitle(stockKind, { title: evidence.title }),
            message: comment || stockNotificationText(stockKind, { title: evidence.title }),
            // `/t/<slug>`-prefixed — a bare `/evidence` 404'd from the bell (#4128).
            linkUrl: tenantPageLink(await resolveTenantSlugForLinks(db, ctx), '/evidence'),
        },
    });
}

/**
 * A decision names what was reviewed: `reviewMarker` is the one the list or
 * the record carried when the reviewer read it (`evidenceReviewMarker`), and
 * content that has changed since is refused, not decided unread. A caller that
 * sends none decides on the evidence as it stands.
 */
export async function reviewEvidence(
    ctx: RequestContext,
    id: string,
    data: { action: string; comment?: string | null; reviewMarker?: string },
) {
    const { action } = data;
    // Epic D.2 — `EvidenceReview.comment` is an encrypted free-text column, and
    // encryption is confidentiality at rest only. The decrypted value is read
    // back by the evidence UI, the owner notification, the audit trail, PDF
    // export and the audit-pack share link, so it is sanitised HERE rather than
    // at each renderer. Sanitising before the REJECTED reason check below is
    // deliberate: a "reason" consisting only of markup must not satisfy it.
    const comment = sanitizeOptional(data.comment);

    if (action === 'SUBMITTED') {
        assertCanEditEvidence(ctx); // EDITOR-tier evidence.edit grant
    } else if (action === 'APPROVED' || action === 'REJECTED') {
        assertCanAdmin(ctx); // ADMIN, who may also open what they review
        assertCanReadEvidence(ctx);
    } else {
        throw badRequest('Invalid review action');
    }

    const result = await runInTenantContext(ctx, async (db) => {
        await EvidenceRepository.lockForReview(db, ctx, [id]);
        const evidence = await EvidenceRepository.getById(db, ctx, id);
        if (!evidence) throw notFound('Evidence not found');

        // Audit S3 — enforce the state machine BEFORE any write.
        const allowed = EVIDENCE_TRANSITIONS[evidence.status as string];
        if (!allowed || !allowed.has(action)) {
            throw badRequest(
                `Illegal evidence transition ${evidence.status} → ${action}. ` +
                    `From ${evidence.status} the only legal next states are: ` +
                    `${[...(allowed ?? [])].join(', ') || 'none'}.`,
            );
        }

        const newStatus = action as 'SUBMITTED' | 'APPROVED' | 'REJECTED';

        // R5-P2 #5 — a rejection MUST carry a reason (checked AFTER the state
        // machine so an illegal transition still reports the transition error).
        // `comment` is optional in the schema and only the client RejectReasonModal
        // enforced it, so a direct API REJECTED slipped through blank.
        if (newStatus === 'REJECTED' && !comment?.trim()) {
            throw badRequest('A rejection reason is required.');
        }

        // Segregation of duties — a reviewer may not approve/reject
        // evidence they submitted or own. Enforced unconditionally.
        if (newStatus === 'APPROVED' || newStatus === 'REJECTED') {
            const submitters = await EvidenceRepository.getLatestSubmitters(db, ctx, [id]);
            if (isOwnSubmission(submitters, evidence, ctx.userId)) {
                throw forbidden(
                    'You cannot review evidence you submitted. Segregation of duties requires a different reviewer.',
                );
            }
            if (data.reviewMarker !== undefined && data.reviewMarker !== evidenceReviewMarker(evidence)) {
                throw new ConflictError(
                    'This evidence changed after you opened it. Read it again before you decide.',
                    { reason: EVIDENCE_CHANGED_SINCE_OPENED },
                );
            }
        }

        // Conditional on the status the state machine judged (#5317): of two
        // reviews racing on one SUBMITTED row, only one moves it, so the log
        // never holds both an APPROVED and a REJECTED and the owner is told once.
        const moved = await EvidenceRepository.transitionStatus(db, ctx, id, evidence.status, newStatus);
        if (!moved) {
            throw conflict('This evidence was reviewed by someone else in the meantime. Reload it and try again.');
        }
        await EvidenceRepository.addReview(db, ctx, id, newStatus, comment);

        if (newStatus === 'APPROVED' || newStatus === 'REJECTED') {
            await notifyEvidenceOwner(db, ctx, evidence, newStatus, comment);
        }

        await logEvent(db, ctx, {
            action: 'STATUS_CHANGE',
            entityType: 'Evidence',
            entityId: id,
            details: `Evidence ${action}: ${comment || ''}`,
            detailsJson: {
                category: 'status_change',
                entityName: 'Evidence',
                fromStatus: evidence.status,
                toStatus: action,
                reason: comment || undefined,
            },
        });

        return { success: true, status: newStatus };
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    return result;
}

// ─── Soft Delete / Restore / Purge ───

import { restoreEntity, purgeEntity } from './soft-delete-operations';
import { enqueueKnowledgeIndexForFiles } from '../jobs/knowledge-index-enqueue';
import { withDeleted } from '@/lib/soft-delete';

/** Bulk soft-delete evidence selected in the table action bar. */
export async function bulkDeleteEvidence(ctx: RequestContext, evidenceIds: string[]) {
    assertCanAdmin(ctx);
    assertCanEditEvidence(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const rows = await EvidenceRepository.listByIds(db, ctx, evidenceIds);
        if (rows.length === 0) return { deleted: 0 };
        await db.evidence.deleteMany({ where: { id: { in: rows.map((r) => r.id) }, tenantId: ctx.tenantId } });
        for (const r of rows) {
            await logEvent(db, ctx, {
                action: 'SOFT_DELETE',
                entityType: 'Evidence',
                entityId: r.id,
                details: 'Evidence soft-deleted (bulk)',
                detailsJson: { category: 'entity_lifecycle', entityName: 'Evidence', operation: 'deleted', summary: 'Evidence soft-deleted' },
            });
        }
        return { deleted: rows.length, fileRecordIds: rows.map((r) => r.fileRecordId) };
    });
    // R5-P3 #7 — invalidate the list cache so the deleted rows disappear
    // immediately instead of lingering for up to the 60s TTL.
    await bumpEntityCacheVersion(ctx, 'evidence');
    await enqueueKnowledgeIndexForFiles(ctx, result.fileRecordIds ?? [], 'now');
    return { deleted: result.deleted };
}

export async function deleteEvidence(ctx: RequestContext, id: string) {
    assertCanAdmin(ctx);
    assertCanEditEvidence(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const evidence = await EvidenceRepository.getById(db, ctx, id);
        if (!evidence) throw notFound('Evidence not found');

        await db.evidence.delete({ where: { id } });

        await logEvent(db, ctx, {
            action: 'SOFT_DELETE',
            entityType: 'Evidence',
            entityId: id,
            details: `Evidence soft-deleted: ${evidence.title}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Evidence',
                operation: 'deleted',
                before: { title: evidence.title },
                summary: `Evidence soft-deleted: ${evidence.title}`,
            },
        });
        return { success: true, fileRecordId: evidence.fileRecordId ?? null };
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    // Its file leaves the knowledge index unless another live record holds it.
    await enqueueKnowledgeIndexForFiles(ctx, [result.fileRecordId], 'now');
    return { success: result.success };
}

export async function restoreEvidence(ctx: RequestContext, id: string) {
    assertCanEditEvidence(ctx);
    const result = await restoreEntity(ctx, 'Evidence', id);
    await bumpEntityCacheVersion(ctx, 'evidence');
    // Its file comes back into the knowledge index, in the parser's window.
    const restored = await runInTenantContext(ctx, (db) =>
        db.evidence.findFirst({ where: { id, tenantId: ctx.tenantId }, select: { fileRecordId: true } }),
    );
    await enqueueKnowledgeIndexForFiles(ctx, [restored?.fileRecordId], 'parser-window');
    return result;
}

export async function purgeEvidence(ctx: RequestContext, id: string) {
    assertCanEditEvidence(ctx);
    const result = await purgeEntity(ctx, 'Evidence', id);
    await bumpEntityCacheVersion(ctx, 'evidence');
    return result;
}

export async function listEvidenceWithDeleted(ctx: RequestContext) {
    assertCanAdmin(ctx);
    assertCanReadEvidence(ctx);
    return runInTenantContext(ctx, (db) =>
        db.evidence.findMany(withDeleted({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'desc' as const } }))
    );
}

/**
 * GET evidence metrics — ADMIN only.
 */
export async function getEvidenceMetrics(ctx: RequestContext) {
    assertCanAdmin(ctx);
    assertCanReadEvidence(ctx);
    const tenantId = ctx.tenantId;

    return runInTenantContext(ctx, async (db) => {
        const [totalEvidence, fileEvidence, linkedFileEvidence, fileRecordAgg, topControls] = await Promise.all([
            db.evidence.count({ where: { tenantId, deletedAt: null } }),
            db.evidence.count({ where: { tenantId, type: 'FILE', deletedAt: null } }),
            // EP-3 — FILE evidence linked to at least one control (via join).
            db.evidence.count({ where: { tenantId, type: 'FILE', deletedAt: null, evidenceControlLinks: { some: {} } } }),

            db.fileRecord.aggregate({
                where: { tenantId, status: 'STORED' },
                _sum: { sizeBytes: true },
                _count: { id: true },
            }),
            // EP-3 — top controls by evidence count, grouped over the join.
            db.evidenceControlLink.groupBy({
                by: ['controlId'],
                where: { tenantId, evidence: { deletedAt: null } },
                _count: { id: true },
                orderBy: { _count: { id: 'desc' } },
                take: 10,
            }),
        ]);

        const controlIds = topControls
            .map((g: { controlId: string | null }) => g.controlId)
            .filter(Boolean) as string[];
        const controlNames = controlIds.length > 0
            ? await db.control.findMany({
                where: { id: { in: controlIds } },
                select: { id: true, name: true, annexId: true, code: true },
            })
            : [];

        const controlLookup = new Map(controlNames.map(c => [c.id, c]));
        const totalBytesStored = fileRecordAgg._sum?.sizeBytes ?? 0;
        const storedFileCount = fileRecordAgg._count?.id ?? 0;
        const linkedRate = fileEvidence > 0 ? Math.round((linkedFileEvidence / fileEvidence) * 100) : 0;

        return {
            totalEvidence,
            fileEvidence,
            linkedFileEvidence,
            linkedRate,
            storedFileCount,
            totalBytesStored,
            totalBytesFormatted: totalBytesStored < 1048576
                ? `${(totalBytesStored / 1024).toFixed(1)} KB`
                : `${(totalBytesStored / 1048576).toFixed(1)} MB`,
            topControlsByEvidence: topControls.map((g: { controlId: string | null; _count: { id: number } }) => {
                const ctrl = g.controlId ? controlLookup.get(g.controlId) : null;
                return {
                    controlId: g.controlId,
                    controlName: ctrl ? `${ctrl.annexId || ctrl.code || ''} ${ctrl.name}`.trim() : '—',
                    evidenceCount: g._count.id,
                };
            }),
        };
    });
}

/**
 * EP-4 — tenant-wide retention/KPI aggregate (READER-gated).
 *
 * Thin usecase over `EvidenceRepository.retentionMetrics`. Returns the
 * authoritative status + expiry bucket counts computed by DB aggregate over
 * the FULL dataset, so the Evidence list KPI strips + the "all current"
 * celebration reflect the whole tenant rather than the ≤100-row SSR page.
 * Distinct from `getEvidenceMetrics` (ADMIN-only storage/top-controls
 * metrics) and `getRetentionMetrics` (retention dashboard buckets + top
 * controls with expiring evidence).
 */
export async function getEvidenceRetentionMetrics(ctx: RequestContext) {
    assertCanRead(ctx);
    assertCanReadEvidence(ctx);
    return runInTenantContext(ctx, (db) =>
        EvidenceRepository.retentionMetrics(db, ctx),
    );
}

// ─── File Upload / Download ───

import { FileRepository } from '../repositories/FileRepository';
import {
    getStorageProvider,
    buildTenantObjectKey,
    assertTenantKey,
    isAllowedMime,
    isAllowedSize,
    FILE_MAX_SIZE_BYTES,
} from '@/lib/storage';
import type { StorageDomain } from '@/lib/storage';
import { normaliseUploadType } from '@/lib/upload/upload-type';
import { isDownloadAllowed, getBlockedReason } from '@/lib/storage/av-scan';
import { scanUploadOrRefuse } from '../services/file-scan';
import { runWithWrittenFile } from '../services/written-file';
import { agentCampaignFilesWithheldFrom, assertMayReadAgentCampaignFile } from '../services/agent-campaign-evidence-access';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';
import { Readable } from 'stream';
import { env } from '@/env';
import { stockNotificationText, stockNotificationTitle } from '@/lib/notifications/stock-notifications';

/**
 * A hash that was ever quarantined stays poisoned — on EVERY path that accepts
 * user-supplied bytes.
 *
 * The inline scan reports what the engine knows at this instant. The whole
 * reason the AV webhook exists is that a verdict can arrive later — and a
 * verdict that arrives later has to survive the NEXT arrival of the same
 * bytes. Quarantine moves the row to `status: 'FAILED'`, so the condemned hash
 * used to fall straight out of a `status: 'STORED'` dedup lookup and the
 * identical bytes re-entered as a fresh PENDING row that nothing had scanned.
 * `findBySha256` now returns the quarantined row (the fix is there, not in the
 * quarantine, which stays atomic); this is where the arrival is refused.
 *
 * ONE helper rather than a copy per path, for two reasons that are not tidiness:
 *   - the audit `action` and `disposition` are literal SIEM contract, and two
 *     copies drift — a rule written against the upload wording would then miss
 *     the same threat arriving through replace;
 *   - `replaceEvidenceFile` had no hash lookup AT ALL, so the "verdict arrives
 *     later" story #118 established for upload simply did not exist for the
 *     path that swaps bytes under an already-APPROVED evidence row.
 *
 * The gate runs OUTSIDE the caller's write transaction on purpose. The refusal
 * is a security event, and an audit row written inside a transaction that then
 * throws rolls back with it — the same reason `scanUploadOrRefuse` audits
 * before it throws.
 *
 * Returns normally when the hash is unknown or carries a non-INFECTED verdict;
 * throws `badRequest('FILE_INFECTED')` otherwise, after dropping the copy the
 * caller has already written to storage.
 */
export async function refuseIfHashKnownInfected(
    ctx: RequestContext,
    storage: ReturnType<typeof getStorageProvider>,
    written: { sha256: string; sizeBytes: number },
    arrival: {
        pathKey: string;
        originalName: string;
        /** How these bytes turned up, for the audit detail line only. */
        via: 're-upload' | 'replacement';
    },
): Promise<void> {
    const known = await runWithWrittenFile(ctx, { storage, pathKey: arrival.pathKey }, async (db) => {
        const row = await FileRepository.findBySha256(db, ctx.tenantId, written.sha256);
        if (row?.scanStatus !== 'INFECTED') return null;

        const detail = `Refused ${arrival.via} of quarantined content: ${arrival.originalName}`;
        await logEvent(db, ctx, {
            // Same action string the webhook and the inline refusal use, so
            // one SIEM rule catches every disposition of the same threat.
            action: 'FILE_QUARANTINED',
            entityType: 'FileRecord',
            entityId: row.id,
            details: detail,
            detailsJson: {
                category: 'access',
                operation: 'login',
                detail,
                sha256: written.sha256,
                sizeBytes: written.sizeBytes,
                disposition: 'refused_known_infected_hash',
            },
        });
        return row;
    });
    if (!known) return;

    // The bytes are in the bucket already — drop that copy rather than leave
    // known malware behind. Best-effort, as on the dedup path: a failed delete
    // leaks one orphan for the GC sweep and must not change the refusal the
    // caller sees.
    try { await storage.delete(arrival.pathKey); } catch { /* best-effort orphan cleanup — see reason above */ }
    throw badRequest('FILE_INFECTED', 'This file was rejected by the malware scanner.');
}

/**
 * Upload a file and create an Evidence record of type FILE in one flow.
 * Streams to disk + computes SHA-256 + creates FileRecord + Evidence.
 * Supports SHA-256 dedup: reuses existing FileRecord if same hash+tenant.
 */
export async function uploadEvidenceFile(
    ctx: RequestContext,
    file: File,
    metadata: {
        title?: string;
        controlId?: string | null;
        /** EP-3 — many-to-many control association (one Evidence + N links). */
        controlIds?: string[] | null;
        /** Source task — set when uploaded from a task's Evidence tab. */
        taskId?: string | null;
        /** Source risk / asset — set when uploaded from that entity's Evidence tab. */
        riskId?: string | null;
        assetId?: string | null;
        category?: string | null;
        /** #5018 — what the evidence shows. Sanitised and null-coerced before `create`. */
        description?: string | null;
        /** B8 follow-up — folder applied to the newly-created
         *  evidence row. Sanitised, trimmed + null-coerced before `create`. */
        folder?: string | null;
        owner?: string | null;         // Legacy free-text
        ownerUserId?: string | null;   // Real user FK (preferred)
        reviewCycle?: string | null;
        nextReviewDate?: string | null;
        domain?: StorageDomain;
    },
) {
    assertCanUploadEvidence(ctx);

    // EP-3 — normalise the control association (many-to-many + legacy single).
    const requestedControlIds = normalizeControlIds(metadata.controlIds, metadata.controlId);
    // An upload with a control adds a link, which takes the control side's rule
    // as well (#4326). Asked before the bytes are scanned or stored.
    if (requestedControlIds.length > 0) {
        await assertMayChangeEvidenceControlLinks(ctx, UPLOAD_SURFACE);
    }

    // Validate before writing
    const mimeType = normaliseUploadType(file.type) || 'application/octet-stream';
    if (!isAllowedMime(mimeType)) {
        throw badRequest('FILE_TYPE_NOT_ALLOWED', `MIME type "${mimeType}" is not allowed`);
    }
    if (!isAllowedSize(file.size)) {
        throw badRequest('FILE_TOO_LARGE', `File exceeds maximum size of ${FILE_MAX_SIZE_BYTES} bytes`);
    }

    const storage = getStorageProvider();
    const originalName = file.name || 'unnamed';
    const domain = metadata.domain || 'evidence';

    // An upload's title is optional: the file name stands in for an absent
    // one, and so for one that was nothing but markup. The file name is the
    // caller's text too (and a ZIP entry's or SharePoint item's on the import
    // paths, which arrive here), so it is sanitised on its way into the title.
    const nonBlank = (s: string) => (s.trim() ? s : null);
    const title =
        nonBlank(sanitizePlainText(metadata.title))
        ?? nonBlank(sanitizePlainText(originalName))
        ?? 'unnamed';

    const pathKey = buildTenantObjectKey(ctx.tenantId, domain, originalName);

    // Write through the storage abstraction (local or S3)
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Scan BEFORE the bytes reach storage. An infected upload is refused here,
    // so it never enters the bucket and never enters the SHA-256 dedup index
    // (where a later identical upload would reuse its FileRecord).
    const scan = await scanUploadOrRefuse(ctx, buffer, {
        originalName,
        mimeType,
        sizeBytes: buffer.length,
    });

    const readable = Readable.from(buffer);
    const writeResult = await storage.write(pathKey, readable, { mimeType });

    // A hash that was ever quarantined stays poisoned. Sits before the dedup
    // arm below, so condemned bytes are refused rather than re-admitted as a
    // fresh row. See `refuseIfHashKnownInfected` for why it is one shared
    // helper and why it runs outside the transaction.
    await refuseIfHashKnownInfected(
        ctx,
        storage,
        { sha256: writeResult.sha256, sizeBytes: writeResult.sizeBytes },
        { pathKey, originalName, via: 're-upload' },
    );

    // Create FileRecord + Evidence in a transaction
    const result = await runWithWrittenFile(ctx, { storage, pathKey }, async (db) => {
        const taskId = metadata.taskId || null;
        const riskId = metadata.riskId || null;
        const assetId = metadata.assetId || null;

        // Validate every control belongs to the same tenant
        if (requestedControlIds.length > 0) {
            const existing = await EvidenceRepository.filterExistingControlIds(db, ctx, requestedControlIds);
            const missing = requestedControlIds.filter((id) => !existing.has(id));
            if (missing.length > 0) {
                throw badRequest('INVALID_CONTROL', 'Control not found or belongs to a different tenant');
            }
        }

        // Validate task belongs to the same tenant
        if (taskId) {
            const task = await db.task.findFirst({
                where: { id: taskId, tenantId: ctx.tenantId },
                select: { id: true, sourceModule: true },
            });
            if (!task) throw badRequest('INVALID_TASK', 'Task not found or belongs to a different tenant');
            refuseModuleTaskWrite([task]);
        }

        // Validate risk belongs to the same tenant
        if (riskId) {
            const risk = await db.risk.findFirst({
                where: { id: riskId, tenantId: ctx.tenantId },
                select: { id: true },
            });
            if (!risk) throw badRequest('INVALID_RISK', 'Risk not found or belongs to a different tenant');
        }

        // Validate asset belongs to the same tenant
        if (assetId) {
            const asset = await db.asset.findFirst({
                where: { id: assetId, tenantId: ctx.tenantId },
                select: { id: true },
            });
            if (!asset) throw badRequest('INVALID_ASSET', 'Asset not found or belongs to a different tenant');
        }

        // ─── SHA-256 Dedup ───
        const existingFile = await FileRepository.findBySha256(db, ctx.tenantId, writeResult.sha256);
        let fileRecordId: string;
        let deduplicated = false;

        if (existingFile && existingFile.status === 'STORED') {
            // Reuse existing FileRecord — delete the new file
            fileRecordId = existingFile.id;
            deduplicated = true;
            // Best-effort cleanup: on a SHA-256 dedup hit the just-written
            // temp object is redundant (the canonical FileRecord already
            // holds identical bytes). A failed delete only leaks one orphan
            // object — it must NOT fail the dedup path, and there is no
            // user-visible failure to surface. The retention/GC sweep
            // reclaims orphans, so swallowing here is intentional.
            try { await storage.delete(pathKey); } catch { /* best-effort orphan cleanup — see reason above */ }

            // #117 — the dedup arm used to discard the verdict along with the
            // bytes. It should not: we just scanned these exact bytes, and the
            // canonical row holds the same SHA-256, so a fresh CLEAN is a
            // fresh CLEAN for it too. A row left PENDING (clamd was down at
            // its original upload, or it predates inline scanning) otherwise
            // stays PENDING forever and the download gate keeps blocking it.
            //
            // The write is CONDITIONAL — `updateMany` with `scanStatus:
            // 'PENDING'` in the predicate — so a terminal verdict is never
            // overwritten. An INFECTED row matches zero rows and is untouched
            // (nothing here could clear a quarantine), and an already-CLEAN
            // row keeps its original scan provenance rather than being
            // restamped. No verdict (scanner down / disabled / oversize) means
            // no write at all: PENDING is the honest record of "not scanned".
            if (scan) {
                await db.fileRecord.updateMany({
                    where: { id: fileRecordId, tenantId: ctx.tenantId, scanStatus: 'PENDING' },
                    data: {
                        scanStatus: scan.scanStatus,
                        scanDetails: scan.scanDetails ?? null,
                        scannedAt: scan.scannedAt ?? new Date(),
                    },
                });
            }
        } else {
            // Create new FileRecord with cloud storage metadata
            const fileRecord = await FileRepository.createPending(db, ctx, {
                pathKey,
                originalName,
                mimeType,
                sizeBytes: writeResult.sizeBytes,
                sha256: writeResult.sha256,
                storageProvider: storage.name,
                bucket: env.S3_BUCKET || null,
                domain,
            });
            await FileRepository.markStored(db, ctx, fileRecord.id, scan);
            fileRecordId = fileRecord.id;
        }

        await assertOwnerIsActiveMember(db, ctx, metadata.ownerUserId);

        // Create Evidence linked to FileRecord
        const evidence = await EvidenceRepository.create(db, ctx, {
            type: 'FILE' as EvidenceType,
            title,
            // The storage pathKey derived above — never caller text, so it is
            // not sanitised (rewriting it would detach the row from its file).
            content: pathKey,
            fileName: originalName,
            fileSize: writeResult.sizeBytes,
            fileRecordId,
            taskId,
            riskId,
            assetId,
            category: sanitizePlainText(metadata.category) || undefined,
            description: sanitizeDescription(metadata.description) ?? null,
            // B8 follow-up — same sanitise + null-coercion as the TEXT path.
            folder: sanitizeFolder(metadata.folder) ?? null,
            owner: sanitizePlainText(metadata.owner) || undefined,
            ownerUserId: metadata.ownerUserId || null,
            reviewCycle: (metadata.reviewCycle || null) as ReviewCadence | null,
            nextReviewDate: metadata.nextReviewDate ? new Date(metadata.nextReviewDate) : null,
            status: 'DRAFT',
        });

        // EP-3 — ONE Evidence + N join rows (no per-control clone, no
        // ControlEvidenceLink bridge for Evidence entities).
        await EvidenceRepository.createControlLinks(db, ctx, evidence.id, requestedControlIds);

        // An upload started from a risk / asset creates the join row too —
        // the singular FK above is provenance ("uploaded from"), the join
        // is the association the tab reads. Without this an uploaded file
        // would not appear on the very risk it was uploaded from.
        if (riskId) {
            await db.evidenceRiskLink.create({
                data: { tenantId: ctx.tenantId, evidenceId: evidence.id, riskId, createdByUserId: ctx.userId },
            });
        }
        if (assetId) {
            await db.evidenceAssetLink.create({
                data: { tenantId: ctx.tenantId, evidenceId: evidence.id, assetId, createdByUserId: ctx.userId },
            });
        }

        const eventAction = deduplicated ? 'FILE_DEDUP_REUSED' : 'EVIDENCE_FILE_UPLOADED';
        await logEvent(db, ctx, {
            action: eventAction,
            entityType: 'Evidence',
            entityId: evidence.id,
            details: `File uploaded: ${originalName}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Evidence',
                operation: 'created',
                after: {
                    fileRecordId,
                    originalName,
                    mimeType,
                    sizeBytes: writeResult.sizeBytes,
                    sha256: writeResult.sha256,
                    deduplicated,
                    storageProvider: storage.name,
                },
                summary: `File uploaded: ${originalName}`,
            },
        });

        return {
            ...evidence,
            controlIds: requestedControlIds,
            fileRecord: {
                id: fileRecordId,
                originalName,
                mimeType,
                sizeBytes: writeResult.sizeBytes,
                sha256: writeResult.sha256,
                status: 'STORED',
                deduplicated,
                storageProvider: storage.name,
            },
        };
    });
    // List-cache invalidation — same pair as createEvidence(): a new
    // Evidence row should appear in the evidence list immediately,
    // and if linked to a control the control's evidence-count is now
    // stale too. Without these bumps the list cache returns the
    // pre-upload view for up to 60s (TTL), and the e2e
    // upload-then-verify flow times out waiting for the new row.
    await bumpEntityCacheVersion(ctx, 'evidence');
    if (requestedControlIds.length > 0) await bumpEntityCacheVersion(ctx, 'control');
    // Into the knowledge index, in the parser's nightly window (document
    // parsing Phase 2.1). The job itself checks the scan verdict: a file the
    // scanner has not passed is not indexable, and the verdict's own write
    // path enqueues it again when it is.
    await enqueueKnowledgeIndexForFiles(ctx, [result.fileRecord.id], 'parser-window');
    return result;
}

/**
 * EP-3 Part 4 — replace the file backing a FILE-type evidence record.
 *
 * Uploads a new file → creates a fresh FileRecord (chained to the prior one
 * via `previousFileRecordId`) → repoints `Evidence.fileRecordId` and bumps
 * `fileVersion`, PRESERVING the Evidence row's status / reviews / retention /
 * control links. The point: updating a doc keeps lineage instead of spawning
 * an unrelated Evidence row.
 */
/**
 * Safety bound on the version walk. Each `replaceEvidenceFile` adds one
 * link, so real chains are short; this stops a cycle (which the schema
 * does not forbid) from looping forever.
 */
const MAX_FILE_VERSION_CHAIN = 50;

/** The FileRecord columns the version walk reads. */
interface FileVersionRecord {
    id: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    createdAt: Date;
    previousFileRecordId: string | null;
}

/**
 * Walk an evidence row's file-version lineage, newest first.
 *
 * `replaceEvidenceFile` has always written the chain — each new
 * FileRecord points at the one it superseded via `previousFileRecordId`,
 * and `Evidence.fileVersion` counts up — but nothing ever read it back.
 * A user who replaced a file could see neither that v2 existed nor how to
 * retrieve v1.
 *
 * FileRecord carries no `evidenceId` (only the CURRENT head is linked,
 * from `Evidence.fileRecordId`), so the lineage can only be reached by
 * walking the linked list. Version numbers are assigned by counting down
 * from `Evidence.fileVersion`, which is the head's ordinal.
 *
 * Prior versions download through the existing
 * `/evidence/files/[fileId]/download` route — it resolves any
 * tenant-scoped FileRecord and re-checks the tenant path guard and the AV
 * scan status, so historical versions get the same protections as the head.
 */
export async function getEvidenceFileVersions(ctx: RequestContext, evidenceId: string) {
    assertCanRead(ctx);
    assertCanReadEvidence(ctx);

    return runInTenantContext(ctx, async (db) => {
        const evidence = await db.evidence.findFirst({
            where: { id: evidenceId, tenantId: ctx.tenantId },
            select: { fileRecordId: true, fileVersion: true },
        });
        if (!evidence) throw notFound('Evidence not found');

        const versions: Array<{
            id: string;
            version: number;
            originalName: string;
            mimeType: string;
            sizeBytes: number;
            sha256: string;
            createdAt: Date;
            isCurrent: boolean;
        }> = [];

        let cursor = evidence.fileRecordId;
        let version = evidence.fileVersion;
        // A linked list can only be walked one hop at a time (FileRecord
        // has no evidenceId to batch on), and the walk is bounded by
        // MAX_FILE_VERSION_CHAIN. Chains are single-digit in practice:
        // one hop per file replacement.
        while (cursor && versions.length < MAX_FILE_VERSION_CHAIN) { // guardrail-allow: n+1
            const record: FileVersionRecord | null = await db.fileRecord.findFirst({
                where: { id: cursor, tenantId: ctx.tenantId, deletedAt: null },
                select: {
                    id: true,
                    originalName: true,
                    mimeType: true,
                    sizeBytes: true,
                    sha256: true,
                    createdAt: true,
                    previousFileRecordId: true,
                },
            });
            if (!record) break;

            versions.push({
                id: record.id,
                version,
                originalName: record.originalName,
                mimeType: record.mimeType,
                sizeBytes: record.sizeBytes,
                sha256: record.sha256,
                createdAt: record.createdAt,
                isCurrent: versions.length === 0,
            });

            cursor = record.previousFileRecordId;
            version -= 1;
        }

        return { fileVersion: evidence.fileVersion, versions };
    });
}

export async function replaceEvidenceFile(ctx: RequestContext, evidenceId: string, file: File) {
    assertCanUploadEvidence(ctx);

    const mimeType = normaliseUploadType(file.type) || 'application/octet-stream';
    if (!isAllowedMime(mimeType)) {
        throw badRequest('FILE_TYPE_NOT_ALLOWED', `MIME type "${mimeType}" is not allowed`);
    }
    if (!isAllowedSize(file.size)) {
        throw badRequest('FILE_TOO_LARGE', `File exceeds maximum size of ${FILE_MAX_SIZE_BYTES} bytes`);
    }

    // Validate the evidence exists + is FILE-type BEFORE touching storage.
    const target = await runInTenantContext(ctx, async (db) => {
        const ev = await db.evidence.findFirst({
            where: { id: evidenceId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true, type: true, fileRecordId: true, fileVersion: true, title: true },
        });
        if (!ev) throw notFound('Evidence not found');
        if (ev.type !== 'FILE') throw badRequest('NOT_FILE_EVIDENCE', 'Only FILE-type evidence can have its file replaced');
        return ev;
    });

    const storage = getStorageProvider();
    const originalName = file.name || 'unnamed';
    const domain: StorageDomain = 'evidence';
    const pathKey = buildTenantObjectKey(ctx.tenantId, domain, originalName);

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Scan BEFORE the bytes reach storage, exactly as `uploadEvidenceFile`
    // does. This path accepted user-supplied bytes and called `markStored`
    // with NO verdict, so the replacement FileRecord sat at the schema's
    // PENDING forever — nothing ever scanned it, because the only scan in
    // this file is on the create path.
    //
    // The consequence differed by mode rather than being uniformly fatal,
    // which is why it stayed hidden: under `strict` the PENDING row is
    // refused at download (a replaced file silently becomes undownloadable),
    // and under `permissive` it is served — unscanned bytes behind an
    // existing, already-approved evidence row.
    const scan = await scanUploadOrRefuse(ctx, buffer, {
        originalName,
        mimeType,
        sizeBytes: buffer.length,
    });

    const readable = Readable.from(buffer);
    const writeResult = await storage.write(pathKey, readable, { mimeType });

    // Same gate the upload path runs — a verdict that arrived after the last
    // upload of these bytes has to hold here too. This path had NO hash lookup
    // at all, so bytes the scanner had already condemned took the create
    // branch unchallenged and landed under an existing evidence row, one that
    // may already carry an APPROVED badge. A hash refused at one of two doors
    // is not refused; #118 locked the upload door, this locks the other.
    await refuseIfHashKnownInfected(
        ctx,
        storage,
        { sha256: writeResult.sha256, sizeBytes: writeResult.sizeBytes },
        { pathKey, originalName, via: 'replacement' },
    );

    const result = await runWithWrittenFile(ctx, { storage, pathKey }, async (db) => {
        // R5-P2 #4 — swapping the bytes under an APPROVED artifact must void the
        // prior approval: the reviewer signed off on DIFFERENT content. Reset to
        // SUBMITTED so it re-enters the review queue instead of silently carrying
        // an APPROVED badge over unreviewed bytes. As for an edited body, the
        // person replacing the file becomes a submitter of what is under review.
        // Read here, not with `target`: an approval can land during the scan and
        // the write to storage.
        const current = await db.evidence.findFirst({
            where: { id: evidenceId, tenantId: ctx.tenantId, deletedAt: null },
            select: { status: true },
        });
        if (!current) throw notFound('Evidence not found');
        const fileSubmitted = CHANGED_CONTENT_AWAITS_REVIEW.has(current.status);

        // New FileRecord, chained to the one it supersedes.
        const fileRecord = await FileRepository.createPending(db, ctx, {
            pathKey,
            originalName,
            mimeType,
            sizeBytes: writeResult.sizeBytes,
            sha256: writeResult.sha256,
            storageProvider: storage.name,
            bucket: env.S3_BUCKET || null,
            domain,
        });
        await FileRepository.markStored(db, ctx, fileRecord.id, scan);
        if (target.fileRecordId) {
            await db.fileRecord.update({
                where: { id: fileRecord.id },
                data: { previousFileRecordId: target.fileRecordId },
            });
        }

        const retention = await replacedFileRetentionInTx(db, ctx.tenantId, evidenceId, fileRecord.createdAt);
        // Repoint the Evidence at the new file + bump the version. Control links
        // are untouched, and so is retention, except a date an audit firm's
        // period for client files set: it counts from this upload.
        const updated = await db.evidence.update({
            where: { id: evidenceId },
            data: {
                fileRecordId: fileRecord.id,
                fileName: originalName,
                fileSize: writeResult.sizeBytes,
                content: pathKey,
                fileVersion: target.fileVersion + 1,
                ...retention,
                ...(fileSubmitted ? { status: 'SUBMITTED' } : {}),
            },
        });
        if (fileSubmitted) await EvidenceRepository.addReview(db, ctx, evidenceId, 'SUBMITTED');

        await logEvent(db, ctx, {
            action: 'EVIDENCE_FILE_REPLACED',
            entityType: 'Evidence',
            entityId: evidenceId,
            details: `File replaced: ${originalName} (v${target.fileVersion + 1})`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'Evidence',
                operation: 'updated',
                changedFields: ['fileRecordId', 'fileName', 'fileSize', 'fileVersion'],
                after: {
                    fileRecordId: fileRecord.id,
                    previousFileRecordId: target.fileRecordId,
                    originalName,
                    sizeBytes: writeResult.sizeBytes,
                    sha256: writeResult.sha256,
                    fileVersion: target.fileVersion + 1,
                },
                summary: `File replaced: ${originalName}`,
            },
        });

        return {
            ...updated,
            fileRecord: {
                id: fileRecord.id,
                originalName,
                mimeType,
                sizeBytes: writeResult.sizeBytes,
                sha256: writeResult.sha256,
                status: 'STORED',
                previousFileRecordId: target.fileRecordId,
            },
        };
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    // Re-index on replacement (document parsing Phase 2.4): the replaced file
    // leaves the index now (`REPLACED`), and the new one enters it in the
    // parser's window.
    await enqueueKnowledgeIndexForFiles(ctx, [result.fileRecord.previousFileRecordId], 'now');
    await enqueueKnowledgeIndexForFiles(ctx, [result.fileRecord.id], 'parser-window');
    return result;
}

/**
 * Get file metadata for secure download (tenant check).
 */
export async function getEvidenceFileRecord(ctx: RequestContext, fileId: string) {
    assertCanRead(ctx);
    assertCanReadEvidence(ctx);

    return runInTenantContext(ctx, async (db) => {
        const fileRecord = await FileRepository.getById(db, ctx, fileId);
        if (!fileRecord) throw notFound('File not found');
        if (fileRecord.status === 'DELETED') throw notFound('File has been deleted');
        return fileRecord;
    });
}

/**
 * How many records holding one file the download reads. One file is held by
 * one record, or a handful when the upload's SHA-256 dedup reused it.
 */
const OWNING_EVIDENCE_READ_CAP = 100;

/**
 * Why the bytes are being read. A `preview` is the details panel's inline
 * image/PDF and the gallery's thumbnail — loaded with no click, so recording
 * it as a download made scrolling the gallery log a download per image
 * (#4277). It runs every gate a download does and is recorded too, under its
 * own audit action and ledger channel: the bytes still reached the browser.
 */
export type EvidenceFilePurpose = 'download' | 'preview';

/** The audit action for each purpose. `EVIDENCE_DOWNLOADED` keeps its meaning: a download. */
export const EVIDENCE_FILE_AUDIT_ACTION: Record<EvidenceFilePurpose, string> = {
    download: 'EVIDENCE_DOWNLOADED',
    preview: 'EVIDENCE_PREVIEWED',
};

/**
 * STRICT DOWNLOAD POLICY (Option A):
 * - ADMIN/EDITOR: can download any tenant file evidence.
 * - READER/AUDITOR: can download ONLY if evidence is linked to a control (controlId not null).
 * - Soft-deleted evidence blocks download for all roles.
 * - When several records hold the file, the gates are asked of a live one.
 * - A preview is gated identically; only what is recorded differs.
 */
/**
 * Is a holder linked to something that makes its file readable to the read
 * tier: a control, or an audit's evidence request (#6038)? A count that is not
 * there reads as zero, so a missing figure refuses rather than admits.
 */
function linkedHolder(count: { evidenceControlLinks?: number; evidenceRequestLinks?: number }): boolean {
    return (count.evidenceControlLinks ?? 0) > 0 || (count.evidenceRequestLinks ?? 0) > 0;
}

/** A record holding the file, as the download gates read it. */
export interface EvidenceFileHolder {
    id: string;
    deletedAt: Date | null;
    isArchived: boolean;
    _count: { evidenceControlLinks: number; evidenceRequestLinks: number };
}

/**
 * The caller's own rule for whether it may read a file, asked after every
 * shared gate passed: `chosen` is the live holder the gates were asked of, and
 * `live` every live holder of the file. It throws to refuse.
 */
export type EvidenceFileHolderRule = (
    db: PrismaTx,
    chosen: EvidenceFileHolder,
    live: readonly EvidenceFileHolder[],
) => Promise<void> | void;

export async function downloadEvidenceFile(
    ctx: RequestContext,
    fileId: string,
    options: { purpose?: EvidenceFilePurpose } = {},
) {
    assertCanRead(ctx);
    assertCanDownloadEvidence(ctx);
    return runInTenantContext(ctx, (db) =>
        serveEvidenceFileInTx(db, ctx, fileId, options.purpose ?? 'download', memberHolderRule(ctx)),
    );
}

/**
 * Every gate a file read passes, the record of it, and the read itself
 * (#6043: shared with the External auditor's download, which brings its own
 * `holderRule`). The gates, in order: a STORED file in the tenant, the tenant
 * key, the AV scan, the version chain walked to its head, an owning record
 * that is neither orphaned, deleted nor archived — then the caller's rule,
 * then the rule of a file an agent recertification filed.
 * Only then is `EVIDENCE_DOWNLOADED` / `EVIDENCE_PREVIEWED` written and the
 * file read.
 */
export async function serveEvidenceFileInTx(
    db: PrismaTx,
    ctx: RequestContext,
    fileId: string,
    purpose: EvidenceFilePurpose,
    holderRule: EvidenceFileHolderRule,
) {
    const verb = purpose === 'preview' ? 'previewed' : 'downloaded';
    {
        const fileRecord = await FileRepository.getById(db, ctx, fileId);
        if (!fileRecord) throw notFound('File not found');
        if (fileRecord.status !== 'STORED') throw notFound('File is not available for download');

        // Tenant isolation guard
        assertTenantKey(fileRecord.pathKey, ctx.tenantId);

        // ─── AV Scan Guard (single shared predicate — R5-P1 #3) ───
        // Was an inline reimplementation of isDownloadAllowed with a
        // `|| 'permissive'` fallback; two copies of one security check drift.
        if (!isDownloadAllowed(fileRecord.scanStatus)) {
            throw forbidden(getBlockedReason(fileRecord.scanStatus));
        }

        // ─── Owning-evidence gates (deleted / archived), version-aware ───
        // R5-P1 #4 — `fileRecordId: fileId` matches only the CURRENT head, so a
        // superseded version (previousFileRecordId chain) resolved to null here
        // and slipped past the deleted gate: write-tier roles could still pull
        // v1..vN of soft-deleted evidence, and isArchived was never checked at
        // all. Walk the chain FORWARD to the head, then resolve the owning
        // evidence and apply both gates to every version.
        let headFileId = fileId;
        // Bounded forward walk of the file-version chain (previousFileRecordId);
        // typically 1-5 hops, hard-capped at 100 iterations.
        for (let hops = 0; hops < 100; hops++) { // guardrail-allow: n+1
            const superseder = await db.fileRecord.findFirst({
                where: { tenantId: ctx.tenantId, previousFileRecordId: headFileId },
                select: { id: true },
            });
            if (!superseder) break;
            headFileId = superseder.id;
        }

        // EP-3 — "linked to a control" now means the Evidence has at least
        // one EvidenceControlLink (the singular controlId is gone).
        // `withDeleted` is LOAD-BEARING, not a convenience. Evidence is in
        // SOFT_DELETE_MODELS, so without it the extension injects
        // `deletedAt: null` here — a soft-deleted row then returns NULL and
        // `evidence?.deletedAt` is `undefined`, which is falsy. The gate below
        // was therefore SKIPPED by deletion rather than triggered by it, and
        // selecting `deletedAt` in a query that can only ever return null for
        // it is the tell. Fetching the deleted row is the only way the gate
        // can see what it exists to refuse.
        //
        // Several records can hold ONE file — `Evidence.fileRecordId` carries
        // no unique key, and the upload's SHA-256 dedup points a new record at
        // an existing FileRecord. This read used to be an unordered
        // `findFirst`, so a deleted or archived sibling could answer for the
        // file and refuse a download through the live record that holds the
        // same bytes. Every holder is read, and the gate is asked of the one
        // that can serve it: a live holder linked to a control, then any live
        // holder, then an archived one (refused as archived), then a deleted
        // one (refused as deleted).
        const holders = await db.evidence.findMany(
            withDeleted({
                where: { tenantId: ctx.tenantId, fileRecordId: headFileId },
                select: {
                    id: true,
                    deletedAt: true,
                    isArchived: true,
                    _count: { select: { evidenceControlLinks: true, evidenceRequestLinks: true } },
                },
                orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
                take: OWNING_EVIDENCE_READ_CAP,
            }),
        );
        const live = holders.filter((h) => !h.deletedAt && !h.isArchived);
        const evidence =
            live.find((h) => linkedHolder(h._count))
            ?? live[0]
            ?? holders.find((h) => !h.deletedAt)
            ?? holders[0]
            ?? null;

        // No owning evidence at all — the file is an orphan. Today that means
        // the evidence was hard-purged (`purgeEntity` deletes the Evidence row
        // and leaves the FileRecord and its blob behind), so the bytes outlive
        // every gate that was supposed to protect them.
        //
        // Refuse for EVERYONE. The read-tier branch below has always refused
        // this case; write-tier fell through it and downloaded the file. A
        // file with no evidence to authorise against cannot be authorised.
        if (!evidence) {
            throw notFound('File not found');
        }
        if (evidence.deletedAt) {
            throw notFound('Evidence has been deleted');
        }
        if (evidence.isArchived) {
            throw notFound('Evidence has been archived and is no longer available for download');
        }

        await holderRule(db, evidence, live);
        await assertMayReadAgentCampaignFile(db, ctx, fileId);

        await logEvent(db, ctx, {
            action: EVIDENCE_FILE_AUDIT_ACTION[purpose],
            entityType: 'FileRecord',
            entityId: fileId,
            details: `Evidence file ${verb}: ${fileRecord.originalName}`,
            detailsJson: {
                category: 'access',
                operation: 'login',
                detail: `Evidence ${verb}: ${fileRecord.originalName}`,
                targetUserId: ctx.userId,
            },
        });

        // ─── Dual-read: dispatch by record's storage provider ───
        // During migration, old files may be on 'local' while app is configured for 's3'.
        // Always read from the backend that stored the file.
        const recordProvider = (fileRecord.storageProvider || 'local') as import('@/lib/storage/types').StorageProviderType;
        const { getProviderByName } = await import('@/lib/storage/index');
        const readProvider = getProviderByName(recordProvider);

        if (readProvider.name === 's3') {
            // S3: return presigned download URL (client-side redirect)
            const downloadUrl = await readProvider.createSignedDownloadUrl(fileRecord.pathKey, {
                // 5 minutes. Shared with the route's distribution ledger, which
                // records the window this URL opens — an inline literal here
                // would let the two drift and make the ledger state an expiry
                // the URL does not honour.
                expiresIn: SIGNED_DOWNLOAD_URL_TTL_SECONDS,
                downloadFilename: fileRecord.originalName,
                downloadFilenameLetters: true,
            });
            return {
                mode: 'redirect' as const,
                downloadUrl,
                originalName: fileRecord.originalName,
                mimeType: fileRecord.mimeType,
                sizeBytes: fileRecord.sizeBytes,
                sha256: fileRecord.sha256,
            };
        }

        // Local: stream file through the server
        return {
            mode: 'stream' as const,
            stream: readProvider.readStream(fileRecord.pathKey),
            originalName: fileRecord.originalName,
            mimeType: fileRecord.mimeType,
            sizeBytes: fileRecord.sizeBytes,
            sha256: fileRecord.sha256,
        };
    }
}

/** The member rule: the write tier reads any file; the read tier a linked one. */
function memberHolderRule(ctx: RequestContext): EvidenceFileHolderRule {
    return (_db, evidence) => {
        if (!ctx.permissions.canWrite) {
            // The `!evidence` half of this condition used to live here and was
            // the ONLY thing refusing an orphaned file — which is why the hole
            // was read-tier-shaped. It is now unreachable (the shared gates
            // throw first, for every role), so this is purely the
            // control-link rule it was always meant to be.
            // Evidence given in answer to an audit's evidence request (#6038)
            // is downloadable on the same terms: it is what the auditor asked for.
            if (!linkedHolder(evidence._count)) {
                throw forbidden('You can only download evidence that is linked to a control or an evidence request. Contact an admin to link this evidence.');
            }
        }
    };
}

// ─── Bulk actions (canonical BulkActionBar rollout — wave B) ───
// Assign-owner + a reviewer-gated bulk-approve (see bulkApproveEvidence
// below). The bulk-approve path enforces the SAME reviewer tier, SUBMITTED
// precondition, and segregation-of-duties rule as the single-item
// `reviewEvidence` — it is not a status bypass.

export async function bulkAssignEvidence(
    ctx: RequestContext,
    evidenceIds: string[],
    ownerUserId: string | null,
) {
    assertCanEditEvidence(ctx);
    const updated = await runInTenantContext(ctx, async (db) => {
        await assertOwnerIsActiveMember(db, ctx, ownerUserId);
        const rows = await EvidenceRepository.listByIds(db, ctx, evidenceIds);
        if (rows.length === 0) return 0;
        await EvidenceRepository.bulkUpdate(db, ctx, evidenceIds, {
            ownerUserId: ownerUserId || null,
        });
        for (const r of rows) {
            await logEvent(db, ctx, {
                action: 'UPDATE',
                entityType: 'Evidence',
                entityId: r.id,
                details: ownerUserId ? `Evidence owner reassigned` : `Evidence owner cleared`,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'Evidence',
                    operation: 'updated',
                    changedFields: ['ownerUserId'],
                    after: { ownerUserId: ownerUserId || null },
                    summary: ownerUserId ? `owner reassigned (bulk)` : `owner cleared (bulk)`,
                },
            });
        }
        return rows.length;
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    return { updated };
}

/**
 * Bulk-approve evidence — the reviewer-gated path.
 *
 * This mirrors the single-item `reviewEvidence` approval semantics
 * rather than bypassing them:
 *   - reviewer tier required (`assertCanAdmin`), and `evidence.view`;
 *   - only rows currently in `SUBMITTED` are eligible — DRAFT /
 *     REJECTED / NEEDS_REVIEW / already-APPROVED are skipped, so the
 *     SUBMITTED intermediate is never bypassed;
 *   - segregation of duties: a row the acting reviewer submitted or
 *     owns is skipped (enforced unconditionally, same as the single
 *     path);
 *   - with `reviewMarkers` (evidence id → the marker the list showed), a
 *     row whose content is no longer what the list showed is skipped, and
 *     so is one the caller names no marker for.
 * Each approved row records an `EvidenceReview`, a STATUS_CHANGE audit
 * entry, and an owner notification, identical to the single path.
 * `nextReviewDate` is left as-is so an approved item with a
 * future/absent review date immediately counts as "current".
 *
 * Returns `{ approved, skipped, skippedNotSubmitted, skippedSelfReview,
 * skippedChanged }` so the UI can explain what it did and didn't touch.
 */
export async function bulkApproveEvidence(
    ctx: RequestContext,
    evidenceIds: string[],
    reviewMarkers?: Readonly<Record<string, string>>,
) {
    assertCanAdmin(ctx);
    assertCanReadEvidence(ctx);
    const counts = await runInTenantContext(ctx, async (db) => {
        await EvidenceRepository.lockForReview(db, ctx, evidenceIds);
        const rows = await EvidenceRepository.listByIds(db, ctx, evidenceIds);
        const submitted = rows.filter((r) => r.status === 'SUBMITTED');
        const skippedNotSubmitted = rows.length - submitted.length;

        // SoD — resolve every submitter in one batched query, then
        // partition SUBMITTED rows into self-review (skip) vs approvable.
        const submitters = await EvidenceRepository.getLatestSubmitters(
            db,
            ctx,
            submitted.map((r) => r.id),
        );
        const toApprove: typeof submitted = [];
        let skippedSelfReview = 0;
        let skippedChanged = 0;
        for (const r of submitted) {
            if (isOwnSubmission(submitters, r, ctx.userId)) {
                skippedSelfReview += 1;
            } else if (reviewMarkers && reviewMarkers[r.id] !== evidenceReviewMarker(r)) {
                skippedChanged += 1;
            } else {
                toApprove.push(r);
            }
        }

        if (toApprove.length > 0) {
            await EvidenceRepository.bulkUpdate(db, ctx, toApprove.map((r) => r.id), { status: 'APPROVED' });
            // Batch-resolve which owners are ACTIVE members of THIS tenant (one
            // findMany, no per-row N+1) — the same rule the single approve's
            // notifyEvidenceOwner applies (#5317). An unscoped user lookup
            // notified an owner who had left, or a foreign id on a legacy row.
            const ownerIds = [
                ...new Set(toApprove.map((r) => r.ownerUserId).filter((v): v is string => !!v)),
            ];
            const owners = ownerIds.length > 0
                ? await db.tenantMembership.findMany({
                    where: {
                        tenantId: ctx.tenantId,
                        userId: { in: ownerIds },
                        status: 'ACTIVE',
                        role: { notIn: [...CONFINED_ROLES] },
                    },
                    select: { userId: true },
                    take: ownerIds.length,
                })
                : [];
            const knownOwnerIds = new Set(owners.map((o) => o.userId));
            for (const r of toApprove) {
                await EvidenceRepository.addReview(db, ctx, r.id, 'APPROVED', 'Bulk approved');
                await notifyEvidenceOwner(db, ctx, r, 'APPROVED', 'Bulk approved', knownOwnerIds);
                await logEvent(db, ctx, {
                    action: 'STATUS_CHANGE',
                    entityType: 'Evidence',
                    entityId: r.id,
                    details: 'Evidence approved (bulk)',
                    detailsJson: {
                        category: 'status_change',
                        entityName: 'Evidence',
                        fromStatus: r.status,
                        toStatus: 'APPROVED',
                        summary: 'approved (bulk)',
                    },
                });
            }
        }

        return {
            approved: toApprove.length,
            skipped: skippedNotSubmitted + skippedSelfReview + skippedChanged,
            skippedNotSubmitted,
            skippedSelfReview,
            skippedChanged,
        };
    });
    await bumpEntityCacheVersion(ctx, 'evidence');
    return counts;
}
