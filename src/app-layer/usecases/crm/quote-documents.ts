/**
 * CRM quote documents and customer links (Inflect Business P06.3a).
 *
 * A revision prints as a PDF in Bulgarian or English (`@/lib/crm/quote-document`).
 * A revision that has been approved is an OFFER: its document is rendered
 * once per language, stored (a `FileRecord` and a `CrmQuoteDocument` naming
 * the bytes' SHA-256), and every later read serves those stored bytes after
 * checking them, so a product, settings or template change made afterwards
 * never alters what was offered. A revision never approved renders as a
 * DRAFT, watermarked, and is not stored.
 *
 * A customer link (`cql_…`) hands one stored offer to somebody outside the
 * workspace for a bounded time (1 to 30 days). Only the token's SHA-256 is
 * kept; the token is shown once, to its creator. A link is created by a
 * seller who may work the deal, while presenting is not paused; it is revoked
 * by its creator or a `crm.team_manage` holder, once. The public read is
 * `quote-document-public.ts`.
 *
 * Rendering and the object-store write happen OUTSIDE the transaction (the
 * bytes depend only on the frozen revision); the transaction takes an
 * advisory lock per revision and language and keeps the first stored copy,
 * so two first readers store one document (the loser's bytes are left
 * unreferenced, the cheaper mistake).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { CrmQuoteDocumentLocale, CrmQuoteRevisionStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { buildTenantObjectKey, getProviderByName, getStorageProvider, type StorageProviderType } from '@/lib/storage';
import { getBlockedReason, isDownloadAllowed } from '@/lib/storage/av-scan';
import { CRM_QUOTE_PRESENTATION_ACTIVE } from '@/lib/crm/quote-brake';
import { renderQuoteDocument } from '@/lib/crm/quote-document/render';
import { QUOTE_DOCUMENT_LOCALES, type QuoteDocumentLocale } from '@/lib/crm/quote-document/format';
import { lockActiveMaker } from '@/app-layer/usecases/active-maker';

import { assertCrm, assertMayWorkDeal, holdsCrmKey, isRecordId } from './policy';
import { CRM_COMMAND_KEY, readVisibleDeal } from './deals';
import { readRevision, viewOf, type RevisionWithQuote } from './quote-decisions';
import { contentInputOf, quoteReference, type QuoteRevisionRow } from './quote-views';
import { utcToday } from './quote-values';

export const CRM_QUOTE_LINK_DAYS_DEFAULT = 14;
export const CRM_QUOTE_LINK_DAYS_MAX = 30;
/** A stored offer larger than this is not read back into memory. */
export const CRM_QUOTE_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_PREFIX = 'cql_';
/** `cql_` and 32 random bytes as base64url. */
export const CRM_QUOTE_LINK_TOKEN = /^cql_[A-Za-z0-9_-]{43}$/;

/** A customer link opens only an offer still standing or accepted. */
export const LINKABLE_REVISION_STATUSES: ReadonlySet<CrmQuoteRevisionStatus> = new Set(['APPROVED', 'PRESENTED', 'ACCEPTED']);

const LOCALE_OF: Record<QuoteDocumentLocale, CrmQuoteDocumentLocale> = { en: 'EN', bg: 'BG' };

export function parseQuoteDocumentLocale(value: string | null | undefined): QuoteDocumentLocale {
    const v = (value ?? '').trim().toLowerCase();
    if ((QUOTE_DOCUMENT_LOCALES as readonly string[]).includes(v)) return v as QuoteDocumentLocale;
    throw badRequest('The document language is bg or en.', { reason: 'CRM_QUOTE_DOCUMENT_LOCALE', field: 'locale' });
}

export function sha256Hex(data: Buffer | string): string {
    return createHash('sha256').update(data).digest('hex');
}

export interface CrmQuoteDocumentFile {
    bytes: Buffer;
    fileName: string;
    /** A revision never approved: rendered on request, watermarked, not stored. */
    draft: boolean;
    locale: QuoteDocumentLocale;
    contentHash: string;
    sha256: string;
    /** The stored document, for an offer. */
    documentId: string | null;
}

export function quoteDocumentFileName(quoteNumber: number, revisionNumber: number, locale: QuoteDocumentLocale, draft: boolean): string {
    return `${quoteReference(quoteNumber)}-r${revisionNumber}-${locale}${draft ? '-draft' : ''}.pdf`;
}

/** Read a stored object, refusing one larger than the cap. */
export async function readStoredBytes(stream: Readable, maxBytes = CRM_QUOTE_DOCUMENT_MAX_BYTES): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream) {
        const piece = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array);
        total += piece.length;
        if (total > maxBytes) {
            stream.destroy();
            throw new ConflictError('The stored quote document is larger than expected.', { reason: 'CRM_QUOTE_DOCUMENT_ALTERED' });
        }
        chunks.push(piece);
    }
    return Buffer.concat(chunks);
}

const storedDocumentSelect = {
    id: true,
    locale: true,
    contentHash: true,
    sha256: true,
    sizeBytes: true,
    fileRecord: { select: { pathKey: true, sha256: true, storageProvider: true, scanStatus: true } },
} as const;

type StoredDocument = {
    id: string;
    locale: CrmQuoteDocumentLocale;
    contentHash: string;
    sha256: string;
    sizeBytes: number;
    fileRecord: { pathKey: string; sha256: string; storageProvider: string; scanStatus: string };
};

async function readStoredDocument(db: PrismaTx, tenantId: string, revisionId: string, locale: QuoteDocumentLocale): Promise<StoredDocument | null> {
    return db.crmQuoteDocument.findFirst({
        where: { tenantId, revisionId, locale: LOCALE_OF[locale] },
        select: storedDocumentSelect,
    });
}

/** Whether a decision ever approved the revision. */
export async function revisionWasApproved(db: PrismaTx, tenantId: string, revisionId: string): Promise<boolean> {
    const approval = await db.crmQuoteDecision.findFirst({
        where: { tenantId, revisionId, toStatus: 'APPROVED' },
        select: { id: true },
    });
    return approval !== null;
}

/**
 * Serve a stored document's bytes after checking them against the document
 * row and its file record. Exported for the public link read. Inflect wrote
 * the bytes itself (`SKIPPED`), but a serving path asks the one download gate
 * all the same, so a file record somebody marked INFECTED is never served.
 */
export async function loadStoredDocumentBytes(doc: StoredDocument): Promise<Buffer> {
    if (!isDownloadAllowed(doc.fileRecord.scanStatus)) {
        throw forbidden(getBlockedReason());
    }
    if (doc.fileRecord.sha256 !== doc.sha256) {
        throw new ConflictError('The stored quote document does not check out.', { reason: 'CRM_QUOTE_DOCUMENT_ALTERED' });
    }
    const provider = getProviderByName(doc.fileRecord.storageProvider as StorageProviderType);
    const bytes = await readStoredBytes(provider.readStream(doc.fileRecord.pathKey));
    if (bytes.length !== doc.sizeBytes || sha256Hex(bytes) !== doc.sha256) {
        throw new ConflictError('The stored quote document does not check out.', { reason: 'CRM_QUOTE_DOCUMENT_ALTERED' });
    }
    return bytes;
}

function renderInput(ctx: RequestContext, row: RevisionWithQuote, locale: QuoteDocumentLocale, draft: boolean) {
    const { quote, ...revision } = row;
    return {
        content: contentInputOf(ctx.tenantId, quote.quoteNumber, revision as QuoteRevisionRow),
        contentHash: row.contentHash,
        issuedAt: row.createdAt,
        locale,
        draft,
    };
}

function assertRenderable(ctx: RequestContext, row: RevisionWithQuote): void {
    const view = viewOf(ctx, row, utcToday());
    if (view.integrity !== 'VERIFIED') {
        throw new ConflictError('The revision’s stored content does not check out; write a new revision.', {
            reason: 'CRM_QUOTE_INTEGRITY',
            integrity: view.integrity,
        });
    }
}

/**
 * The stored offer for a revision and language, made on first use. The caller
 * has read the revision under the deal's visibility and knows it was approved.
 */
export async function ensureStoredQuoteDocument(
    ctx: RequestContext,
    row: RevisionWithQuote,
    locale: QuoteDocumentLocale,
): Promise<{ document: StoredDocument; bytes: Buffer | null; stored: boolean }> {
    const existing = await runInTenantContext(ctx, (db) => readStoredDocument(db, ctx.tenantId, row.id, locale));
    if (existing) return { document: existing, bytes: null, stored: false };

    assertRenderable(ctx, row);
    const bytes = await renderQuoteDocument(renderInput(ctx, row, locale, false));
    const sha256 = sha256Hex(bytes);
    const fileName = quoteDocumentFileName(row.quote.quoteNumber, row.revisionNumber, locale, false);
    const storage = getStorageProvider();
    const pathKey = buildTenantObjectKey(ctx.tenantId, 'reports', fileName);
    const { Readable: NodeReadable } = await import('node:stream');
    const written = await storage.write(pathKey, NodeReadable.from(bytes), { mimeType: 'application/pdf' });
    if (written.sha256 !== sha256 || written.sizeBytes !== bytes.length) {
        throw new ConflictError('The quote document was not stored intact.', { reason: 'CRM_QUOTE_DOCUMENT_ALTERED' });
    }

    return runInTenantContext(ctx, async (db) => {
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-quote-document:${row.id}:${locale}`);
        const raced = await readStoredDocument(db, ctx.tenantId, row.id, locale);
        if (raced) return { document: raced, bytes: null, stored: false };
        const file = await db.fileRecord.create({
            data: {
                tenantId: ctx.tenantId,
                pathKey,
                originalName: fileName,
                mimeType: 'application/pdf',
                sizeBytes: bytes.length,
                sha256,
                status: 'STORED',
                uploadedByUserId: ctx.userId,
                storedAt: new Date(),
                storageProvider: storage.name,
                domain: 'reports',
                scanStatus: 'SKIPPED',
            },
            select: { id: true },
        });
        const document = await db.crmQuoteDocument.create({
            data: {
                tenantId: ctx.tenantId,
                quoteId: row.quote.id,
                revisionId: row.id,
                locale: LOCALE_OF[locale],
                templateVersion: row.templateVersion,
                contentHash: row.contentHash,
                fileRecordId: file.id,
                sha256,
                sizeBytes: bytes.length,
                renderedByUserId: ctx.userId,
            },
            select: storedDocumentSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_QUOTE_DOCUMENT_STORED',
            entityType: 'CrmQuoteDocument',
            entityId: document.id,
            details: 'Quote document stored',
            detailsJson: {
                category: 'custom',
                event: 'crm_quote_document_stored',
                quoteId: row.quote.id,
                revisionId: row.id,
                revisionNumber: row.revisionNumber,
                locale,
                templateVersion: row.templateVersion,
                contentHash: row.contentHash,
                sha256,
                sizeBytes: bytes.length,
            },
        });
        return { document, bytes, stored: true };
    });
}

/**
 * The revision as a PDF in one language: the stored offer once approved,
 * otherwise a draft rendered on request. Read under `crm.view` and the
 * deal's visibility.
 */
export async function getCrmQuoteDocument(ctx: RequestContext, revisionId: string, localeInput: string | null | undefined): Promise<CrmQuoteDocumentFile> {
    await assertCrm(ctx, 'view', 'CrmQuoteRevision', revisionId);
    const locale = parseQuoteDocumentLocale(localeInput);
    if (!isRecordId(revisionId)) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });

    const { row, approved } = await runInTenantContext(ctx, async (db) => ({
        row: await readRevision(db, ctx, revisionId),
        approved: await revisionWasApproved(db, ctx.tenantId, revisionId),
    }));

    if (!approved) {
        assertRenderable(ctx, row);
        const bytes = await renderQuoteDocument(renderInput(ctx, row, locale, true));
        return {
            bytes,
            fileName: quoteDocumentFileName(row.quote.quoteNumber, row.revisionNumber, locale, true),
            draft: true,
            locale,
            contentHash: row.contentHash,
            sha256: sha256Hex(bytes),
            documentId: null,
        };
    }

    const ensured = await ensureStoredQuoteDocument(ctx, row, locale);
    const bytes = ensured.bytes ?? (await loadStoredDocumentBytes(ensured.document));
    return {
        bytes,
        fileName: quoteDocumentFileName(row.quote.quoteNumber, row.revisionNumber, locale, false),
        draft: false,
        locale,
        contentHash: ensured.document.contentHash,
        sha256: ensured.document.sha256,
        documentId: ensured.document.id,
    };
}

// ─── Customer links ─────────────────────────────────────────────────────────

export type CrmQuoteLinkState = 'LIVE' | 'EXPIRED' | 'REVOKED';

export interface CrmQuoteDocumentLinkView {
    id: string;
    revisionId: string;
    documentId: string;
    locale: QuoteDocumentLocale;
    state: CrmQuoteLinkState;
    createdAt: Date;
    expiresAt: Date;
    createdByUserId: string;
    revokedAt: Date | null;
    revokedByUserId: string | null;
    openCount: number;
    lastOpenedAt: Date | null;
    canRevoke: boolean;
}

export interface CreateCrmQuoteDocumentLinkInput {
    locale: string;
    expiresInDays?: number;
    commandId: string;
}

export interface CrmQuoteDocumentLinkCreated {
    link: CrmQuoteDocumentLinkView;
    /** The token, shown once; `null` on a replay (it is not kept). */
    token: string | null;
    replayed: boolean;
}

const linkSelect = {
    id: true,
    revisionId: true,
    documentId: true,
    createdAt: true,
    expiresAt: true,
    createdByUserId: true,
    revokedAt: true,
    revokedByUserId: true,
    openCount: true,
    lastOpenedAt: true,
    document: { select: { locale: true } },
} as const;

type LinkRow = {
    id: string;
    revisionId: string;
    documentId: string;
    createdAt: Date;
    expiresAt: Date;
    createdByUserId: string;
    revokedAt: Date | null;
    revokedByUserId: string | null;
    openCount: number;
    lastOpenedAt: Date | null;
    document: { locale: CrmQuoteDocumentLocale };
};

export function quoteLinkState(link: { revokedAt: Date | null; expiresAt: Date }, now: Date = new Date()): CrmQuoteLinkState {
    if (link.revokedAt) return 'REVOKED';
    return link.expiresAt.getTime() <= now.getTime() ? 'EXPIRED' : 'LIVE';
}

function mayRevokeLink(ctx: RequestContext, link: { createdByUserId: string }): boolean {
    if (ctx.apiKeyId) return holdsCrmKey(ctx, 'team_manage');
    return holdsCrmKey(ctx, 'team_manage') || (holdsCrmKey(ctx, 'deals_manage') && link.createdByUserId === ctx.userId);
}

function toLinkView(ctx: RequestContext, row: LinkRow, now: Date = new Date()): CrmQuoteDocumentLinkView {
    const state = quoteLinkState(row, now);
    return {
        id: row.id,
        revisionId: row.revisionId,
        documentId: row.documentId,
        locale: row.document.locale === 'BG' ? 'bg' : 'en',
        state,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        createdByUserId: row.createdByUserId,
        revokedAt: row.revokedAt,
        revokedByUserId: row.revokedByUserId,
        openCount: row.openCount,
        lastOpenedAt: row.lastOpenedAt,
        canRevoke: state !== 'REVOKED' && mayRevokeLink(ctx, row),
    };
}

function parseLinkDays(value: number | undefined): number {
    if (value === undefined) return CRM_QUOTE_LINK_DAYS_DEFAULT;
    if (!Number.isInteger(value) || value < 1 || value > CRM_QUOTE_LINK_DAYS_MAX) {
        throw badRequest(`A link lasts 1 to ${CRM_QUOTE_LINK_DAYS_MAX} days.`, { reason: 'CRM_QUOTE_LINK_DAYS', field: 'expiresInDays' });
    }
    return value;
}

function parseCommandId(value: string): string {
    if (typeof value !== 'string' || !CRM_COMMAND_KEY.test(value)) {
        throw badRequest('A command id is 8 to 200 letters, digits or ._:-', { reason: 'CRM_COMMAND_ID', field: 'commandId' });
    }
    return value;
}

/** The links made for a revision, newest first. Never the token. */
export async function listCrmQuoteDocumentLinks(ctx: RequestContext, revisionId: string): Promise<CrmQuoteDocumentLinkView[]> {
    await assertCrm(ctx, 'view', 'CrmQuoteRevision', revisionId);
    if (!isRecordId(revisionId)) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });
    return runInTenantContext(ctx, async (db) => {
        await readRevision(db, ctx, revisionId);
        const rows = await db.crmQuoteDocumentLink.findMany({
            where: { tenantId: ctx.tenantId, revisionId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 100,
            select: linkSelect,
        });
        const now = new Date();
        return rows.map((r) => toLinkView(ctx, r, now));
    });
}

/**
 * Make a customer link to the stored offer in one language. Answers the
 * token once; the same command from the same person with the same input
 * answers the link again without it.
 */
export async function createCrmQuoteDocumentLink(
    ctx: RequestContext,
    revisionId: string,
    input: CreateCrmQuoteDocumentLinkInput,
): Promise<CrmQuoteDocumentLinkCreated> {
    await assertCrm(ctx, 'view', 'CrmQuoteRevision', revisionId);
    await assertCrm(ctx, 'deals_manage', 'CrmQuoteRevision', revisionId);
    const locale = parseQuoteDocumentLocale(input.locale);
    const days = parseLinkDays(input.expiresInDays);
    const commandId = parseCommandId(input.commandId);
    if (!isRecordId(revisionId)) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });

    const replayOf = (row: LinkRow): CrmQuoteDocumentLinkCreated => {
        const sameInput = row.revisionId === revisionId
            && row.createdByUserId === ctx.userId
            && row.document.locale === LOCALE_OF[locale]
            && row.expiresAt.getTime() - row.createdAt.getTime() === days * DAY_MS;
        if (!sameInput) {
            throw new ConflictError('That command id was already used for another link.', { reason: 'CRM_QUOTE_COMMAND_REUSED' });
        }
        return { link: toLinkView(ctx, row), token: null, replayed: true };
    };
    const recorded = (db: PrismaTx) => db.crmQuoteDocumentLink.findFirst({
        where: { tenantId: ctx.tenantId, commandId },
        select: linkSelect,
    });

    const { row, prior } = await runInTenantContext(ctx, async (db) => ({
        prior: await recorded(db),
        row: await readRevision(db, ctx, revisionId),
    }));
    if (prior) return replayOf(prior);

    const deal = await runInTenantContext(ctx, (db) => readVisibleDeal(db, ctx, row.quote.dealId));
    await assertMayWorkDeal(ctx, deal);
    if (!CRM_QUOTE_PRESENTATION_ACTIVE) {
        throw new ConflictError('Presenting and accepting quotes is paused.', { reason: 'CRM_QUOTE_PRESENTATION_PAUSED' });
    }
    const view = viewOf(ctx, row, utcToday());
    if (!LINKABLE_REVISION_STATUSES.has(view.effectiveStatus)) {
        throw new ConflictError('A link is made only to an approved offer that still stands, or an accepted one.', {
            reason: 'CRM_QUOTE_STATE',
            status: view.effectiveStatus,
        });
    }
    if (view.effectiveStatus !== 'ACCEPTED' && row.revisionNumber !== row.quote.latestRevision) {
        throw new ConflictError('A newer revision of this quote replaced it.', {
            reason: 'CRM_QUOTE_NOT_CURRENT',
            latestRevision: row.quote.latestRevision,
        });
    }

    const { document } = await ensureStoredQuoteDocument(ctx, row, locale);
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + days * DAY_MS);

    return runInTenantContext(ctx, async (db): Promise<CrmQuoteDocumentLinkCreated> => {
        // The quote row orders this against a new revision or a decision.
        await db.crmQuote.updateMany({ where: { id: row.quote.id, tenantId: ctx.tenantId }, data: { version: { increment: 1 } } });
        const raced = await recorded(db);
        if (raced) return replayOf(raced);
        const current = await readRevision(db, ctx, revisionId);
        const now = viewOf(ctx, current, utcToday());
        if (!LINKABLE_REVISION_STATUSES.has(now.effectiveStatus)
            || (now.effectiveStatus !== 'ACCEPTED' && current.revisionNumber !== current.quote.latestRevision)) {
            throw new ConflictError('The revision moved while the link was being made.', { reason: 'CRM_QUOTE_STATE', status: now.effectiveStatus });
        }
        // The link ends with its maker's membership.
        await lockActiveMaker(db, ctx);
        const link = await db.crmQuoteDocumentLink.create({
            data: {
                tenantId: ctx.tenantId,
                documentId: document.id,
                revisionId,
                tokenHash: sha256Hex(token),
                expiresAt,
                createdAt,
                createdByUserId: ctx.userId,
                commandId,
            },
            select: linkSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_QUOTE_DOCUMENT_LINK_CREATED',
            entityType: 'CrmQuoteDocumentLink',
            entityId: link.id,
            details: 'Quote customer link created',
            detailsJson: {
                category: 'custom',
                event: 'crm_quote_document_link_created',
                quoteId: row.quote.id,
                revisionId,
                documentId: document.id,
                locale,
                expiresAt: expiresAt.toISOString(),
                days,
            },
        });
        return { link: toLinkView(ctx, link), token, replayed: false };
    });
}

/** Revoke a link. Revoking a revoked link answers it as it stands. */
export async function revokeCrmQuoteDocumentLink(ctx: RequestContext, linkId: string): Promise<CrmQuoteDocumentLinkView> {
    await assertCrm(ctx, 'view', 'CrmQuoteDocumentLink', linkId);
    await assertCrm(ctx, 'deals_manage', 'CrmQuoteDocumentLink', linkId);
    if (!isRecordId(linkId)) throw notFound('Link not found.', { reason: 'CRM_QUOTE_LINK_NOT_FOUND' });
    return runInTenantContext(ctx, async (db) => {
        const link = await db.crmQuoteDocumentLink.findFirst({ where: { id: linkId, tenantId: ctx.tenantId }, select: linkSelect });
        if (!link) throw notFound('Link not found.', { reason: 'CRM_QUOTE_LINK_NOT_FOUND' });
        // The revision is read under the deal's visibility: a link to a
        // revision the caller cannot see is a 404 too.
        await readRevision(db, ctx, link.revisionId).catch(() => {
            throw notFound('Link not found.', { reason: 'CRM_QUOTE_LINK_NOT_FOUND' });
        });
        if (link.revokedAt) return toLinkView(ctx, link);
        if (!mayRevokeLink(ctx, link)) {
            await assertCrm(ctx, 'team_manage', 'CrmQuoteDocumentLink', linkId);
        }
        const revokedAt = new Date();
        const moved = await db.crmQuoteDocumentLink.updateMany({
            where: { id: linkId, tenantId: ctx.tenantId, revokedAt: null },
            data: { revokedAt, revokedByUserId: ctx.userId },
        });
        const after = await db.crmQuoteDocumentLink.findFirstOrThrow({ where: { id: linkId, tenantId: ctx.tenantId }, select: linkSelect });
        if (moved.count === 1) {
            await logEvent(db, ctx, {
                action: 'CRM_QUOTE_DOCUMENT_LINK_REVOKED',
                entityType: 'CrmQuoteDocumentLink',
                entityId: linkId,
                details: 'Quote customer link revoked',
                detailsJson: {
                    category: 'custom',
                    event: 'crm_quote_document_link_revoked',
                    revisionId: link.revisionId,
                    documentId: link.documentId,
                    openCount: after.openCount,
                },
            });
        }
        return toLinkView(ctx, after);
    });
}
