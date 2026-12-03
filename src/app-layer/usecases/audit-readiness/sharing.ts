/**
 * Audit Readiness — Share Links, Tokens, Auditor Access
 */
import { RequestContext } from '../../types';
import {
    assertCanSharePack, assertCanManageAuditors, assertCanViewPack,
} from '../../policies/audit-readiness.policies';
import { logEvent } from '../../events/audit';
import { createFinding } from '../finding';
import { createTask } from '../task';
import { runInTenantContext, runInGlobalContext, withTenantDb, type PrismaTx } from '@/lib/db-context';
import { notFound, badRequest, forbidden } from '@/lib/errors/types';
import type { AuditPackRefusal } from '@/lib/audit-pack-refusals';
import type { AuditorRefusal } from '@/lib/auditor-refusals';
import { hashForLookup } from '@/lib/security/encryption';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { appendAuditEntry } from '@/lib/audit';
import { recordAuditPackShared } from '@/lib/observability/business-metrics';
import { logger } from '@/lib/observability/logger';
import crypto from 'crypto';
import { readWorkspaceLocale } from '@/lib/i18n/workspace-text';
import { translateContentTexts } from '@/lib/content-i18n/dictionary';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale-constants';
import {
    resolveShareExpiry, SHARE_EXPIRY_MAX_DAYS, SHARE_OPEN_LOG_INTERVAL_MINUTES, type ShareExpiryRefusal,
} from '@/lib/audit-share-expiry';

/** Discriminator for a return-channel row (mirrors the Prisma enum). */
export type AuditShareCommentKind = 'COMMENT' | 'EVIDENCE_REQUEST' | 'FINDING' | 'QUESTION';

// РІвЂќР‚РІвЂќР‚РІвЂќР‚ Token Hashing РІвЂќР‚РІвЂќР‚РІвЂќР‚

export function hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateShareToken(): string {
    return crypto.randomBytes(32).toString('hex');
}

// РІвЂќР‚РІвЂќР‚РІвЂќР‚ Share Pack РІвЂќР‚РІвЂќР‚РІвЂќР‚

export async function generateShareLink(ctx: RequestContext, packId: string, expiresAt?: string) {
    assertCanSharePack(ctx);
    // #6032 — every link expires: 30 days by default, at most 365, and a date
    // the rule refuses is refused by name rather than clamped.
    const expiry = resolveShareExpiry(expiresAt, new Date());
    if (!expiry.ok) throw shareExpiryRefused(expiry.refusal);
    const expiresAtIso = expiry.expiresAt.toISOString();
    const token = generateShareToken();
    const hash = hashToken(token);

    await runInTenantContext(ctx, async (tdb) => {
        const pack = await tdb.auditPack.findFirst({ where: { id: packId, tenantId: ctx.tenantId, deletedAt: null } });
        if (!pack) throw notFound('Audit pack not found');
        if (pack.status === 'DRAFT') throw badRequest('Cannot share a draft pack. Freeze it first.', { reason: 'PACK_DRAFT_NOT_SHAREABLE' satisfies AuditPackRefusal });

        await tdb.auditPackShare.create({
            data: {
                tenantId: ctx.tenantId,
                auditPackId: packId,
                tokenHash: hash,
                expiresAt: expiry.expiresAt,
                createdByUserId: ctx.userId,
            },
        });

        await logEvent(tdb, ctx, { action: 'AUDIT_PACK_SHARED', entityType: 'AuditPack', entityId: packId, details: JSON.stringify({ expiresAt: expiresAtIso }), detailsJson: { category: 'access', operation: 'permission_changed', detail: `Pack shared until ${expiresAtIso}` } });
    });

    recordAuditPackShared();
    return { token, expiresAt: expiresAtIso };
}

/**
 * Each expiry refusal, by name. The sentences are literal at their call sites
 * so the error dictionary translates them; the pack page shows its own.
 */
function shareExpiryRefused(refusal: ShareExpiryRefusal) {
    switch (refusal) {
        case 'SHARE_EXPIRY_INVALID':
            return badRequest('The expiry date is not a valid date', { reason: refusal satisfies AuditPackRefusal });
        case 'SHARE_EXPIRY_IN_PAST':
            return badRequest('The expiry date must be in the future', { reason: refusal satisfies AuditPackRefusal });
        case 'SHARE_EXPIRY_TOO_LONG':
            return badRequest(`A share link expires at most ${SHARE_EXPIRY_MAX_DAYS} days after it is made`, { reason: refusal satisfies AuditPackRefusal });
    }
}

export async function revokeShare(ctx: RequestContext, packId: string, shareId: string) {
    assertCanSharePack(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const share = await tdb.auditPackShare.findFirst({
            where: { id: shareId, tenantId: ctx.tenantId },
            select: { id: true, auditPackId: true, revokedAt: true },
        });
        // The share must belong to BOTH the tenant AND the pack named in the
        // URL. Without the pack cross-check the URL pack is decorative: one
        // pack's route could revoke another pack's share (same tenant) and
        // the AUDIT_PACK_REVOKED event would be attributed to the wrong pack.
        if (!share || share.auditPackId !== packId) throw notFound('Share not found', { reason: 'SHARE_NOT_FOUND' satisfies AuditPackRefusal });
        if (share.revokedAt) throw badRequest('Share already revoked', { reason: 'SHARE_ALREADY_REVOKED' satisfies AuditPackRefusal });
        await tdb.auditPackShare.update({ where: { id: shareId }, data: { revokedAt: new Date() } });
        await logEvent(tdb, ctx, { action: 'AUDIT_PACK_REVOKED', entityType: 'AuditPackShare', entityId: shareId, details: 'Share revoked', detailsJson: { category: 'access', operation: 'permission_changed', detail: 'Share link revoked' } });
        return { revoked: true };
    });
}

export async function getPackByShareToken(token: string) {
    const hash = hashToken(token);
    const share = await runInGlobalContext((db) =>
        db.auditPackShare.findFirst({
            where: { tokenHash: hash, revokedAt: null },
            select: { id: true, auditPackId: true, expiresAt: true, tenantId: true },
        }),
    );
    if (!share) throw notFound('Invalid or expired share link');
    if (share.expiresAt && share.expiresAt < new Date()) {
        throw forbidden('Share link has expired');
    }

    // THE PACK IS READ AS ITS TENANT'S, not in the global context. Each item's
    // `snapshotJson` is encrypted under the tenant's DEK (Epic B manifest), and
    // the encryption extension decrypts only with an ambient tenant: in the
    // global context it answers `null` by design. So every shared link served
    // the auditor items with no snapshot — a control listed by its raw id and
    // the Statement of Applicability with no content at all — while the pack
    // page inside the product read fine. The share token is the authority; the
    // share row names the tenant, and RLS scopes the reads to it.
    const result = await withTenantDb(share.tenantId, async (db) => {
        const body = await buildSharedPackView(db, share.tenantId, share.auditPackId);
        // Never serve a DRAFT (sharing requires a frozen pack) or a
        // missing/soft-deleted pack; both read as an invalid link.
        if (!body) throw notFound('Invalid or expired share link');
        const opening = await recordShareOpen(db, share.id);
        return { opening, body };
    });

    if (result.opening === 'LOG') {
        await logShareOpened(share.tenantId, share.id, share.auditPackId);
    }
    return result.body;
}

/** What a pack's view shows: the share page's, and the External auditor's. */
export interface SharedPackView {
    pack: { id: string; name: string; status: string; frozenAt: Date | null };
    cycle: { name: string; frameworkKey: string; frameworkVersion: string };
    items: Array<{ id: string; entityType: string; entityId: string; snapshotJson: string | null }>;
    locale: Locale;
    translations: Record<string, string>;
}

/**
 * The view of one frozen pack (#6043): the share link's and the External
 * auditor's, built the same way. It is read as the pack's tenant's (`db` must
 * carry that tenant: each item's `snapshotJson` is encrypted under its DEK) and
 * refuses — `null` — a missing, soft-deleted or DRAFT pack. It knows nothing
 * of tokens, opens or grants; its callers decide who may ask.
 *
 * `omitPeople` drops every person reference from the snapshots (a control's
 * `owner` and the like) — the External auditor's view names nobody (owner
 * decision 2026-12-02). The share link's view is unchanged.
 */
export async function buildSharedPackView(
    db: PrismaTx,
    tenantId: string,
    packId: string,
    options: { omitPeople?: boolean } = {},
): Promise<SharedPackView | null> {
    // PUBLIC projection — the token holder is UNAUTHENTICATED, so expose
    // ONLY the fields the external share page renders. Internal columns
    // (tenantId, notes, frozenByUserId, spExport*, deletedAt, …) must
    // never cross the boundary. A soft-deleted pack is a dead link.
    const pack = await db.auditPack.findFirst({
        where: { id: packId, tenantId, deletedAt: null },
        select: {
            id: true,
            name: true,
            status: true,
            frozenAt: true,
            cycle: { select: { name: true, frameworkKey: true, frameworkVersion: true } },
        },
    });
    if (!pack || pack.status === 'DRAFT') return null;

    const read = await db.auditPackItem.findMany({
        where: { auditPackId: packId, tenantId },
        orderBy: { sortOrder: 'asc' },
        select: { id: true, entityType: true, entityId: true, snapshotJson: true },
        take: 2000,
    });
    const items = options.omitPeople
        ? read.map((item) => ({ ...item, snapshotJson: snapshotWithoutPeople(item.snapshotJson) }))
        : read;

    // #5996 — a shared link is read by somebody outside the workspace, who
    // has no language the product knows of: it is shown in the workspace's
    // default language (owner decision, 2026-11-28). The frozen snapshots
    // are served as frozen; catalogue text in them is translated beside
    // them, source → translation, and the page shows the translation.
    const locale = await shareLocaleOf(db, tenantId);
    return {
        pack: { id: pack.id, name: pack.name, status: pack.status, frozenAt: pack.frozenAt },
        cycle: pack.cycle,
        items,
        locale,
        translations: locale === DEFAULT_LOCALE ? {} : translateContentTexts(locale, catalogueCandidates(items)),
    };
}

/** A snapshot key that names a person (an owner, a user, an address). */
const PERSON_SNAPSHOT_KEY = /owner|assignee|user|email|^(created|frozen|prepared|reviewed|raised|verified|executed|decided)By/i;

function stripPeople(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stripPeople);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
            .filter(([key]) => !PERSON_SNAPSHOT_KEY.test(key))
            .map(([key, v]) => [key, stripPeople(v)]),
    );
}

/** A snapshot with every person key removed; one that does not parse is dropped. */
export function snapshotWithoutPeople(snapshotJson: string | null): string | null {
    if (snapshotJson == null) return null;
    try {
        return JSON.stringify(stripPeople(JSON.parse(snapshotJson)));
    } catch {
        return null;
    }
}

/**
 * #6032 — a valid open is recorded on the share: `openCount` up by one and
 * `lastOpenedAt` now, every time. It asks for an `AUDIT_PACK_SHARE_OPENED` row
 * (`'LOG'`) only when the previous open is more than
 * `SHARE_OPEN_LOG_INTERVAL_MINUTES` ago, or there was none: the first, guarded
 * update matches only such a row, and under READ COMMITTED a concurrent open
 * re-reads the row after the first commits and falls through to the plain one,
 * so two opens at once log once. A failure is logged and never refuses the
 * link: the record is about the link, not a condition of it.
 */
async function recordShareOpen(db: PrismaTx, shareId: string): Promise<'LOG' | 'COUNTED' | 'UNRECORDED'> {
    try {
        const now = new Date();
        const quietSince = new Date(now.getTime() - SHARE_OPEN_LOG_INTERVAL_MINUTES * 60_000);
        const fresh = await db.auditPackShare.updateMany({
            where: { id: shareId, OR: [{ lastOpenedAt: null }, { lastOpenedAt: { lt: quietSince } }] },
            data: { lastOpenedAt: now, openCount: { increment: 1 } },
        });
        if (fresh.count === 1) return 'LOG';
        await db.auditPackShare.updateMany({
            where: { id: shareId },
            data: { lastOpenedAt: now, openCount: { increment: 1 } },
        });
        return 'COUNTED';
    } catch (err) {
        logger.warn('audit_share.open_unrecorded', {
            component: 'audit-share',
            error: err instanceof Error ? err.message : String(err),
        });
        return 'UNRECORDED';
    }
}

/** The audit row for an open: an external actor, no person, no address. */
async function logShareOpened(tenantId: string, shareId: string, packId: string): Promise<void> {
    try {
        await appendAuditEntry({
            tenantId,
            userId: null,
            actorType: 'AUDITOR',
            entity: 'AuditPackShare',
            entityId: shareId,
            action: 'AUDIT_PACK_SHARE_OPENED',
            details: `Share link opened for pack ${packId}`,
            detailsJson: {
                category: 'custom',
                detail: 'Share link opened',
                auditPackId: packId,
            },
        });
    } catch (err) {
        logger.warn('audit_share.open_audit_failed', {
            component: 'audit-share',
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * A share's language. One that cannot be read is no reason to refuse a valid
 * link: the page is shown in English and the failure is logged.
 */
async function shareLocaleOf(db: PrismaTx, tenantId: string): Promise<Locale> {
    try {
        return await readWorkspaceLocale(db, tenantId);
    } catch (err) {
        logger.warn('audit_share.locale_unreadable', {
            component: 'audit-share',
            error: err instanceof Error ? err.message : String(err),
        });
        return DEFAULT_LOCALE;
    }
}

/** The texts in a pack's snapshots that the content dictionary may hold. */
function catalogueCandidates(items: ReadonlyArray<{ snapshotJson: string | null }>): string[] {
    const texts = new Set<string>();
    for (const item of items) {
        let snap: unknown;
        try {
            snap = JSON.parse(item.snapshotJson || '{}');
        } catch {
            continue;
        }
        if (!snap || typeof snap !== 'object') continue;
        for (const key of ['title', 'name', 'description', 'objective'] as const) {
            const value = (snap as Record<string, unknown>)[key];
            if (typeof value === 'string' && value) texts.add(value);
        }
        // #6031 — a Statement of Applicability's row titles are catalogue
        // requirement titles, shown on the page now.
        const entries = (snap as { entries?: unknown }).entries;
        if (Array.isArray(entries)) {
            for (const entry of entries) {
                const title = entry && typeof entry === 'object' ? (entry as { title?: unknown }).title : undefined;
                if (typeof title === 'string' && title) texts.add(title);
            }
        }
    }
    return [...texts];
}

/**
 * The language a shared link is shown in: its workspace's default. A token
 * that names no live share reads as the default, so the page can say the link
 * is invalid in some language; the API refuses it on its own.
 */
export async function getShareLinkLocale(token: string): Promise<Locale> {
    try {
        const share = await runInGlobalContext((db) =>
            db.auditPackShare.findFirst({
                where: { tokenHash: hashToken(token), revokedAt: null },
                select: { tenantId: true },
            }),
        );
        if (!share) return DEFAULT_LOCALE;
        return await withTenantDb(share.tenantId, (db) => shareLocaleOf(db, share.tenantId));
    } catch (err) {
        logger.warn('audit_share.locale_unreadable', {
            component: 'audit-share',
            error: err instanceof Error ? err.message : String(err),
        });
        return DEFAULT_LOCALE;
    }
}

// ─── Return channel: auditor → tenant (feat/auditor-return-channel) ───

const ACTIONABLE_KINDS: ReadonlySet<AuditShareCommentKind> = new Set([
    'EVIDENCE_REQUEST', 'FINDING', 'QUESTION',
]);

export interface AddShareCommentInput {
    kind: AuditShareCommentKind;
    body: string;
    /** External auditor's self-supplied display name/email; NOT a User FK. */
    authorLabel?: string;
    /** Optional pack item the comment is attached to. */
    auditPackItemId?: string;
}

/**
 * PUBLIC write path — a token-bearing external auditor sends a message
 * back to the tenant. Resolves the share cross-tenant in the GLOBAL
 * context (the caller is unauthenticated — the token IS the auth),
 * validates it (not revoked, not expired), then writes the row INSIDE
 * the resolved tenant's RLS context so the encryption middleware picks
 * the tenant DEK and the row lands isolated. `body` + `authorLabel` are
 * sanitised before persist.
 */
export async function addShareComment(token: string, input: AddShareCommentInput) {
    const body = sanitizePlainText(input.body).trim();
    if (!body) throw badRequest('Message body is required');
    if (body.length > 10000) throw badRequest('Message is too long');
    const authorLabel = (sanitizePlainText(input.authorLabel).trim() || 'External auditor').slice(0, 200);

    const hash = hashToken(token);

    // Resolve share cross-tenant (unauthenticated) — mirrors getPackByShareToken.
    const share = await runInGlobalContext(async (db) => {
        const row = await db.auditPackShare.findFirst({
            where: { tokenHash: hash, revokedAt: null },
            select: { id: true, tenantId: true, auditPackId: true, expiresAt: true },
        });
        if (!row) throw notFound('Invalid or expired share link');
        if (row.expiresAt && row.expiresAt < new Date()) throw forbidden('Share link has expired');
        return row;
    });

    const kind: AuditShareCommentKind = ACTIONABLE_KINDS.has(input.kind) || input.kind === 'COMMENT'
        ? input.kind
        : 'COMMENT';

    const created = await withTenantDb(share.tenantId, async (tdb) => {
        // The same pack check the GET makes (#5317): a link to a soft-deleted
        // or DRAFT pack is invalid, so it accepts no write either — a message
        // stored against a deleted pack is one nobody would ever see.
        const pack = await tdb.auditPack.findFirst({
            where: { id: share.auditPackId, deletedAt: null },
            select: { status: true },
        });
        if (!pack || pack.status === 'DRAFT') throw notFound('Invalid or expired share link');

        // Defensive: if an item is referenced, it must belong to this pack.
        if (input.auditPackItemId) {
            const item = await tdb.auditPackItem.findFirst({
                where: { id: input.auditPackItemId, auditPackId: share.auditPackId },
                select: { id: true },
            });
            if (!item) throw badRequest('Referenced pack item does not belong to this pack');
        }

        return tdb.auditPackShareComment.create({
            data: {
                tenantId: share.tenantId,
                auditPackId: share.auditPackId,
                auditPackShareId: share.id,
                auditPackItemId: input.auditPackItemId ?? null,
                kind,
                body,
                authorLabel,
                // COMMENT is informational; the actionable kinds start OPEN.
                status: 'OPEN',
            },
            select: { id: true, kind: true, status: true, createdAt: true },
        });
    });

    // Audit trail — external actor, no platform userId.
    await appendAuditEntry({
        tenantId: share.tenantId,
        userId: null,
        actorType: 'AUDITOR',
        entity: 'AuditPackShareComment',
        entityId: created.id,
        action: 'AUDIT_SHARE_COMMENT_ADDED',
        details: `Auditor ${authorLabel} submitted ${kind} on pack ${share.auditPackId}`,
        detailsJson: {
            category: 'custom',
            detail: `Auditor return-channel ${kind} received`,
        },
    });

    return { id: created.id, kind: created.kind, status: created.status, createdAt: created.createdAt };
}

export interface ShareCommentRow {
    id: string;
    kind: AuditShareCommentKind;
    body: string;
    authorLabel: string;
    status: 'OPEN' | 'RESOLVED';
    auditPackItemId: string | null;
    createdAt: Date;
    resolvedAt: Date | null;
    resolvedByUserId: string | null;
}

/**
 * Tenant read — surfaces the auditor return channel for a pack on the
 * internal pack detail page. Newest first. `body` decrypts transparently
 * via the middleware.
 */
export async function listShareComments(ctx: RequestContext, packId: string) {
    assertCanViewPack(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const pack = await tdb.auditPack.findFirst({ where: { id: packId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
        if (!pack) throw notFound('Audit pack not found');
        const rows = await tdb.auditPackShareComment.findMany({
            where: { tenantId: ctx.tenantId, auditPackId: packId },
            orderBy: { createdAt: 'desc' },
            take: 500,
        });
        const openCount = rows.filter((r) => r.status === 'OPEN' && r.kind !== 'COMMENT').length;
        return { comments: rows as unknown as ShareCommentRow[], openCount };
    });
}

/**
 * Tenant action — mark an actionable return-channel row RESOLVED. A plain
 * COMMENT is informational and cannot be "resolved".
 */
export async function resolveShareComment(ctx: RequestContext, packId: string, commentId: string) {
    assertCanSharePack(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const row = await tdb.auditPackShareComment.findFirst({
            where: { id: commentId, tenantId: ctx.tenantId, auditPackId: packId },
            select: { id: true, kind: true, status: true },
        });
        if (!row) throw notFound('Return-channel entry not found', { reason: 'ENTRY_NOT_FOUND' satisfies AuditPackRefusal });
        if (row.kind === 'COMMENT') throw badRequest('A comment cannot be resolved', { reason: 'ENTRY_NOT_RESOLVABLE' satisfies AuditPackRefusal });
        if (row.status === 'RESOLVED') throw badRequest('Entry already resolved', { reason: 'ENTRY_ALREADY_RESOLVED' satisfies AuditPackRefusal });

        const updated = await tdb.auditPackShareComment.update({
            where: { id: commentId },
            data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedByUserId: ctx.userId },
            select: { id: true, status: true, resolvedAt: true },
        });
        await logEvent(tdb, ctx, {
            action: 'AUDIT_SHARE_COMMENT_RESOLVED',
            entityType: 'AuditPackShareComment',
            entityId: commentId,
            details: `Resolved auditor ${row.kind}`,
            detailsJson: { category: 'status_change', operation: 'status_changed', detail: `Auditor ${row.kind} resolved` },
        });
        return updated;
    });
}

// Provenance key for auditor-raised findings — the idempotency guard so
// materialising the same return-channel comment twice is a no-op.
const AUDITOR_SHARE_COMMENT_SOURCE = 'AUDITOR_SHARE_COMMENT';

/**
 * feat/audit-cycle-unify — turn an external auditor's return-channel entry
 * into a real Finding (+ remediation Task), tied to the pack's cycle
 * fieldwork audit, then mark the comment RESOLVED with a link to the
 * created finding. Mirrors the internal checklist-FAIL cascade
 * (`cascadeChecklistFailure`): an auditor-raised FINDING must get the same
 * remediation lifecycle as an internal one, not just a status flip.
 *
 *   - FINDING          → Finding(NONCONFORMITY) + remediation Task.
 *   - EVIDENCE_REQUEST → Finding(OBSERVATION) + follow-up Task (the
 *                        auditor is asking for something; it needs an owner).
 *   - COMMENT/QUESTION → not materialisable (use resolveShareComment).
 *
 * Idempotent on (sourceKind, sourceRef=commentId): a second call returns
 * the already-created finding instead of duplicating it.
 */
export async function materializeShareCommentFinding(ctx: RequestContext, packId: string, commentId: string) {
    assertCanSharePack(ctx);

    // One read pass: the comment, an existing materialisation, the pack's
    // cycle → a fieldwork audit (so readiness's audit.auditCycleId join sees
    // it), and the linked control if the comment targets a control item.
    const loaded = await runInTenantContext(ctx, async (tdb) => {
        const comment = await tdb.auditPackShareComment.findFirst({
            where: { id: commentId, tenantId: ctx.tenantId, auditPackId: packId },
            select: { id: true, kind: true, body: true, status: true, auditPackItemId: true },
        });
        if (!comment) throw notFound('Return-channel entry not found', { reason: 'ENTRY_NOT_FOUND' satisfies AuditPackRefusal });
        if (comment.kind !== 'FINDING' && comment.kind !== 'EVIDENCE_REQUEST') {
            throw badRequest('Only a FINDING or EVIDENCE_REQUEST can be turned into a finding', { reason: 'ENTRY_NOT_MATERIALISABLE' satisfies AuditPackRefusal });
        }
        const existing = await tdb.finding.findFirst({
            where: { tenantId: ctx.tenantId, sourceKind: AUDITOR_SHARE_COMMENT_SOURCE, sourceRef: commentId, deletedAt: null },
            select: { id: true, auditId: true },
        });
        // The RESOLVED check runs AFTER the finding lookup, and only fires when
        // there is no finding to point at.
        //
        // It used to run first, which made the resolved state unconditionally
        // terminal — including in the one case that needs a retry: the comment
        // was claimed, the create then failed, and nothing exists. Checking the
        // finding first means a resolved comment that DID materialise returns
        // its finding idempotently (below), and only the genuinely stuck
        // combination is refused, by a message that says which one it is.
        if (comment.status === 'RESOLVED' && !existing) {
            throw badRequest(
                'Entry is already resolved but no finding was materialised from it. The entry was claimed and ' +
                    'the process stopped before the finding was created. Raise the finding by hand from the entry.',
                { reason: 'ENTRY_RESOLVED_WITHOUT_FINDING' satisfies AuditPackRefusal },
            );
        }
        const pack = await tdb.auditPack.findFirst({ where: { id: packId, tenantId: ctx.tenantId, deletedAt: null }, select: { auditCycleId: true } });
        // Deterministic attachment point: the materialised finding needs an
        // audit so readiness's `audit.auditCycleId` join folds it into the
        // cycle — any fieldwork audit in the cycle satisfies that join equally.
        // We pick the OLDEST (createdAt asc) as the stable canonical choice:
        // it is the cycle's first/primary fieldwork audit and never changes as
        // later audits are added, so repeated materialisations and idempotent
        // re-runs always resolve to the same audit. A per-audit reviewer picker
        // is intentionally out of scope — the cycle linkage, not the specific
        // audit, is what readiness scoring consumes.
        const audit = pack
            ? await tdb.audit.findFirst({ where: { tenantId: ctx.tenantId, auditCycleId: pack.auditCycleId, deletedAt: null }, select: { id: true }, orderBy: { createdAt: 'asc' } })
            : null;
        let controlId: string | null = null;
        if (comment.auditPackItemId) {
            const item = await tdb.auditPackItem.findFirst({ where: { id: comment.auditPackItemId, tenantId: ctx.tenantId }, select: { entityType: true, entityId: true } });
            if (item?.entityType === 'CONTROL') controlId = item.entityId;
        }
        return {
            comment,
            existingFindingId: existing?.id ?? null,
            existingFindingAuditId: existing?.auditId ?? null,
            auditId: audit?.id ?? null,
            controlId,
        };
    });

    /**
     * Record the materialisation event. Split from `markResolved` because the
     * new path's status transition happens in the CLAIM, before anything is
     * created — only the event is left to write once a findingId exists.
     */
    const recordMaterialised = (findingId: string) =>
        runInTenantContext(ctx, async (tdb) => {
            await logEvent(tdb, ctx, {
                action: 'AUDIT_SHARE_COMMENT_MATERIALIZED',
                entityType: 'AuditPackShareComment',
                entityId: commentId,
                details: `Auditor ${loaded.comment.kind} → Finding ${findingId}`,
                detailsJson: { category: 'entity_lifecycle', operation: 'created', entityName: 'Finding', after: { findingId }, summary: `Auditor ${loaded.comment.kind} materialised into finding ${findingId}` },
            });
        });

    /**
     * The idempotent path: a finding already exists, so make sure the comment
     * reflects that. Predicated on OPEN so an already-resolved comment is left
     * exactly as it is rather than having its resolvedAt / resolvedByUserId
     * rewritten by every repeat call.
     */
    const markResolved = async (findingId: string) => {
        const moved = await runInTenantContext(ctx, (tdb) =>
            tdb.auditPackShareComment.updateMany({
                where: { id: commentId, tenantId: ctx.tenantId, auditPackId: packId, status: 'OPEN' },
                data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedByUserId: ctx.userId },
            }),
        );
        // Only an actual transition is an event. Logging on every repeat call
        // would teach a reviewer that the event means nothing.
        if (moved.count > 0) await recordMaterialised(findingId);
    };

    // Already materialised — ensure the comment is resolved, return the link.
    if (loaded.existingFindingId) {
        await markResolved(loaded.existingFindingId);
        return { findingId: loaded.existingFindingId, alreadyExisted: true, attachedToAudit: loaded.existingFindingAuditId !== null };
    }

    const body = loaded.comment.body ?? '';
    const short = body.length > 120 ? `${body.slice(0, 117)}…` : (body || `Auditor ${loaded.comment.kind}`);
    const findingType = loaded.comment.kind === 'FINDING' ? 'NONCONFORMITY' : 'OBSERVATION';

    // ═══ CLAIM THE COMMENT BEFORE CREATING ANYTHING ═══
    //
    // The completing write used to be `markResolved` at the very END — an
    // `update({ where: { id } })` with no state predicate — so it RECORDED the
    // materialisation without ever preventing a second one. Two concurrent
    // callers both read status OPEN with no existing finding, both ran
    // createFinding and createTask, and both returned alreadyExisted:false.
    //
    // Two OPEN findings for one auditor comment, each with its own remediation
    // Task burning a TaskKeySequence number and firing TASK_CREATED, so every
    // automation rule bound to that event ran twice. And it could not
    // self-heal: the guard's findFirst matches one duplicate arbitrarily and
    // reports alreadyExisted:true forever after, so the orphan was only
    // clearable by hand-deleting a finding raised by an EXTERNAL AUDITOR.
    //
    // It also fed audit-readiness scoring, which folds open findings into the
    // cycle score — a phantom nonconformity depressed it, and closing one of
    // the pair left the other open.
    const claim = await runInTenantContext(ctx, (tdb) =>
        tdb.auditPackShareComment.updateMany({
            where: { id: commentId, tenantId: ctx.tenantId, auditPackId: packId, status: 'OPEN' },
            data: { status: 'RESOLVED', resolvedAt: new Date(), resolvedByUserId: ctx.userId },
        }),
    );
    if (claim.count === 0) {
        // Lost the race. The winner is creating, or has created; either way
        // nothing has been created HERE, which is the point.
        throw badRequest('Entry is already being materialised by another reviewer', { reason: 'ENTRY_BEING_MATERIALISED' satisfies AuditPackRefusal });
    }

    // A create that fails RELEASES the claim (#5118). Nothing in the product
    // re-opens a resolved entry, so a claim left standing over a failed create
    // refused every retry with ENTRY_RESOLVED_WITHOUT_FINDING for ever. The
    // release is predicated on this caller's own claim, and the finding is the
    // only thing created before it, so nothing exists to point the entry at.
    let finding: { id: string };
    try {
        finding = await createFinding(ctx, {
            auditId: loaded.auditId,
            controlId: loaded.controlId,
            severity: 'MEDIUM',
            type: findingType,
            title: short,
            description: body || undefined,
            sourceKind: AUDITOR_SHARE_COMMENT_SOURCE,
            sourceRef: commentId,
        });
    } catch (err) {
        await runInTenantContext(ctx, (tdb) =>
            tdb.auditPackShareComment.updateMany({
                where: { id: commentId, tenantId: ctx.tenantId, auditPackId: packId, status: 'RESOLVED', resolvedByUserId: ctx.userId },
                data: { status: 'OPEN', resolvedAt: null, resolvedByUserId: null },
            }),
        ).catch((releaseErr: unknown) => {
            // The create's own error is the one the caller needs; a failed
            // release only leaves the residue the RESOLVED refusal names.
            logger.warn('audit_pack.share_comment_claim_release_failed', {
                component: 'audit-pack-sharing',
                commentId,
                error: releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
            });
        });
        throw err;
    }

    await createTask(ctx, {
        title: `Remediate auditor ${loaded.comment.kind === 'FINDING' ? 'finding' : 'request'}: ${short}`,
        type: 'AUDIT_FINDING',
        description: body || undefined,
        severity: 'MEDIUM',
        source: 'AUDIT',
        findingId: finding.id,
        ...(loaded.controlId ? { controlId: loaded.controlId } : {}),
        metadataJson: { findingId: finding.id, auditId: loaded.auditId, shareCommentId: commentId },
    });

    // The status transition already happened in the claim above; this records
    // the event now that there is a findingId to name in it.
    await recordMaterialised(finding.id);
    // `attachedToAudit` — whether the finding reached the cycle at all. It
    // links to the cycle only through a fieldwork audit, so a cycle with none
    // gets a finding that readiness never sees (#4129); the page says which.
    return { findingId: finding.id, alreadyExisted: false, attachedToAudit: loaded.auditId !== null };
}

// РІвЂќР‚РІвЂќР‚РІвЂќР‚ Auditor Accounts РІвЂќР‚РІвЂќР‚РІвЂќР‚

/**
 * Add an auditor to the workspace's list (#4730).
 *
 * The list is a record: adding sends nothing and gives no access, so there is
 * no "invited" step for anybody to complete. An auditor is either on the list
 * or revoked. Adding an email already on the list therefore changes NOTHING
 * and says so (`alreadyListed`): it used to flip the row to ACTIVE, which the
 * page showed as "Active" although nobody had heard from the auditor. Adding a
 * revoked auditor puts them back on the list (`reactivated`).
 *
 * The stored status of a listed auditor stays INVITED for a new row; ACTIVE is
 * kept by rows written before this change and reads the same ("Listed").
 */
export async function inviteAuditor(ctx: RequestContext, email: string, name?: string) {
    assertCanManageAuditors(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const emailHash = hashForLookup(email);
        const where = { tenantId_emailHash: { tenantId: ctx.tenantId, emailHash } };
        const prior = await tdb.auditorAccount.findUnique({ where });
        if (prior && prior.status !== 'REVOKED') {
            return { ...prior, reactivated: false, alreadyListed: true };
        }
        const reactivated = prior != null;
        // `update: {}` — a concurrent first add that won the insert is left
        // as it is, never re-stated.
        const auditor = reactivated
            ? await tdb.auditorAccount.update({ where, data: { name, status: 'INVITED' } })
            : await tdb.auditorAccount.upsert({
                where,
                create: { tenantId: ctx.tenantId, email, emailHash, name, status: 'INVITED' },
                update: {},
            });
        await logEvent(tdb, ctx, {
            action: reactivated ? 'AUDITOR_REACTIVATED' : 'AUDITOR_INVITED',
            // The auditor by account id only (#5950, owner decision
            // 2026-11-25): no e-mail address or name in the row. `entityId` and
            // `targetUserId` are the AuditorAccount, which a reader resolves
            // while it exists.
            entityType: 'AuditorAccount', entityId: auditor.id, details: JSON.stringify({ reactivated }),
            detailsJson: { category: 'access', operation: 'permission_changed', targetUserId: auditor.id, detail: reactivated ? 'Auditor added back to the list' : 'Auditor added to the list' },
        });
        return { ...auditor, reactivated, alreadyListed: false };
    });
}

/**
 * PR-O — account-level revoke. Moves an AuditorAccount to REVOKED (the badge
 * the management UI could render but nothing could set) AND drops all of the
 * auditor's pack access in one action. Distinct from `revokeAuditorAccess`
 * (per-pack). A revoked auditor goes back on the list only when added again
 * (which surfaces the reactivation).
 */
export async function revokeAuditorAccount(ctx: RequestContext, auditorId: string) {
    assertCanManageAuditors(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const auditor = await tdb.auditorAccount.findFirst({ where: { id: auditorId, tenantId: ctx.tenantId }, select: { id: true, status: true } });
        if (!auditor) throw notFound('Auditor not found', { reason: 'AUDITOR_NOT_FOUND' satisfies AuditorRefusal });
        if (auditor.status === 'REVOKED') throw badRequest('Auditor is already revoked', { reason: 'AUDITOR_ALREADY_REVOKED' satisfies AuditorRefusal });
        await tdb.auditorAccount.update({ where: { id: auditorId }, data: { status: 'REVOKED' } });
        await tdb.auditorPackAccess.deleteMany({ where: { auditorId, tenantId: ctx.tenantId } });
        await logEvent(tdb, ctx, { action: 'AUDITOR_ACCOUNT_REVOKED', entityType: 'AuditorAccount', entityId: auditorId, details: 'Auditor account revoked', detailsJson: { category: 'access', operation: 'permission_changed', targetUserId: auditorId, detail: 'Auditor account revoked' } });
        return { revoked: true };
    });
}

export async function grantAuditorAccess(ctx: RequestContext, auditorId: string, packId: string) {
    assertCanManageAuditors(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const auditor = await tdb.auditorAccount.findFirst({ where: { id: auditorId, tenantId: ctx.tenantId } });
        if (!auditor) throw notFound('Auditor not found', { reason: 'AUDITOR_NOT_FOUND' satisfies AuditorRefusal });
        // #4730 — the page hid the picker for a revoked auditor, and nothing
        // behind it refused: a revoked auditor got packs recorded.
        if (auditor.status === 'REVOKED') {
            throw badRequest('Auditor is revoked. Add them again to record packs against them.', { reason: 'AUDITOR_REVOKED' satisfies AuditorRefusal });
        }
        const pack = await tdb.auditPack.findFirst({ where: { id: packId, tenantId: ctx.tenantId, deletedAt: null } });
        if (!pack) throw notFound('Pack not found', { reason: 'AUDITOR_PACK_NOT_FOUND' satisfies AuditorRefusal });
        // A draft cannot be shared (`generateShareLink`), so recording one
        // records something the auditor cannot be given.
        if (pack.status === 'DRAFT') {
            throw badRequest('A draft pack cannot be shared, so it is not recorded. Freeze it first.', { reason: 'AUDITOR_PACK_DRAFT' satisfies AuditorRefusal });
        }

        try {
            await tdb.auditorPackAccess.create({ data: { tenantId: ctx.tenantId, auditorId, auditPackId: packId } });
        } catch (err) {
            // Only the known duplicate grant — a P2002 unique-constraint
            // violation on [auditorId, auditPackId] — means "already has
            // access". Every other failure (FK violation, RLS denial, lost
            // connection) must propagate: masking them all as an idempotent
            // success is a silent fail-open that hides real infra faults.
            if (err && typeof err === 'object' && 'code' in err && err.code === 'P2002') {
                throw badRequest('This pack is already recorded against this auditor', { reason: 'AUDITOR_PACK_ALREADY_RECORDED' satisfies AuditorRefusal });
            }
            throw err;
        }

        await logEvent(tdb, ctx, { action: 'AUDITOR_GRANTED', entityType: 'AuditorPackAccess', entityId: `${auditorId}_${packId}`, details: `Auditor granted access to pack ${packId}`, detailsJson: { category: 'access', operation: 'permission_changed', targetUserId: auditorId, detail: `Auditor granted access to pack ${packId}` } });
        return { granted: true };
    });
}

export async function revokeAuditorAccess(ctx: RequestContext, auditorId: string, packId: string) {
    assertCanManageAuditors(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        await tdb.auditorPackAccess.deleteMany({ where: { auditorId, auditPackId: packId, tenantId: ctx.tenantId } });
        await logEvent(tdb, ctx, { action: 'AUDITOR_REVOKED', entityType: 'AuditorPackAccess', entityId: `${auditorId}_${packId}`, details: 'Auditor access revoked', detailsJson: { category: 'access', operation: 'permission_changed', targetUserId: auditorId, detail: `Auditor access revoked from pack ${packId}` } });
        return { revoked: true };
    });
}

// ─── Auditor / Share Readers (management UI) ───

export interface AuditorPackAccessRef {
    auditPackId: string;
    grantedAt: Date;
}

export interface AuditorSummary {
    id: string;
    email: string;
    name: string | null;
    status: 'INVITED' | 'ACTIVE' | 'REVOKED';
    createdAt: Date;
    packAccess: AuditorPackAccessRef[];
}

/**
 * Tenant read — every named auditor account for the tenant plus the
 * packs each currently has access to. `email` / `name` decrypt
 * transparently via the Epic B middleware. Backs the auditor-management
 * admin surface (`/audits/auditors`).
 */
export async function listAuditors(ctx: RequestContext): Promise<AuditorSummary[]> {
    assertCanManageAuditors(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const rows = await tdb.auditorAccount.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: { createdAt: 'desc' },
            include: { packAccess: { select: { auditPackId: true, grantedAt: true } } },
            take: 500,
        });
        return rows.map((a) => ({
            id: a.id,
            email: a.email,
            name: a.name ?? null,
            status: a.status as AuditorSummary['status'],
            createdAt: a.createdAt,
            packAccess: a.packAccess.map((p) => ({ auditPackId: p.auditPackId, grantedAt: p.grantedAt })),
        }));
    });
}

export interface PackShareRow {
    id: string;
    createdAt: Date;
    expiresAt: Date | null;
    revokedAt: Date | null;
    createdByUserId: string;
    /** #6032 — the last valid open, and how many there have been. */
    lastOpenedAt: Date | null;
    openCount: number;
}

/**
 * Tenant read — the share links minted for a pack (active + revoked),
 * newest first. Token hashes are never returned; the raw token is only
 * ever surfaced once, at creation time, by `generateShareLink`.
 */
export async function listPackShares(ctx: RequestContext, packId: string): Promise<PackShareRow[]> {
    assertCanSharePack(ctx);
    return runInTenantContext(ctx, async (tdb) => {
        const pack = await tdb.auditPack.findFirst({ where: { id: packId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
        if (!pack) throw notFound('Audit pack not found');
        const rows = await tdb.auditPackShare.findMany({
            where: { tenantId: ctx.tenantId, auditPackId: packId },
            orderBy: { createdAt: 'desc' },
            select: { id: true, createdAt: true, expiresAt: true, revokedAt: true, createdByUserId: true, lastOpenedAt: true, openCount: true },
            take: 200,
        });
        return rows;
    });
}
