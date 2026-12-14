/**
 * CRM quote presentation log (Inflect Business P06.3a): the seller records,
 * by hand, each time an approved offer was put in front of the customer: how
 * (in person, by e-mail, post, phone, a customer link or otherwise), when,
 * to whom, and which stored document or link was handed over. Nothing is
 * sent from here: e-mail stays off, and the log records what the seller did.
 *
 * The first entry on an APPROVED revision is also its PRESENT decision
 * (`present/<commandId>`, a command id no caller can type), written in the
 * same transaction, so the revision is PRESENTED exactly when its log has an
 * entry. Later entries are added while it stays PRESENTED. Every entry is
 * made after the same checks a decision makes, under the quote row's lock:
 * the revision is the current one, its content checks out, the caller read
 * its hash, the offer still stands (an expired one is stamped EXPIRED and the
 * entry refused), the deal is open, the caller may work the deal, and
 * presenting is not paused.
 *
 * The database holds the rest (trigger `crm_quote_presentation_guard`): an
 * entry names its revision's quote and hash, is written while the revision
 * is PRESENTED, at a time not before the revision and not after now (five
 * minutes' grace), its document, link and decision are the revision's own,
 * and it is never changed afterwards. The recipient's name and the note are
 * encrypted and in no audit row.
 */
import { createHash } from 'node:crypto';
import type { CrmQuotePresentationChannel } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { CRM_QUOTE_PRESENTATION_ACTIVE } from '@/lib/crm/quote-brake';
import { assertCrm, assertMayWorkDeal, isRecordId } from './policy';
import { CRM_COMMAND_KEY, readVisibleDeal } from './deals';
import { applyDecision, readRevision, viewOf } from './quote-decisions';
import { isLiveRevisionStatus, type CrmQuoteRevisionView } from './quote-views';
import { quoteText, utcToday } from './quote-values';

export const CRM_QUOTE_PRESENTATION_CHANNELS = ['IN_PERSON', 'EMAIL', 'POST', 'PHONE', 'LINK', 'OTHER'] as const satisfies readonly CrmQuotePresentationChannel[];
export const CRM_QUOTE_PRESENTED_TO_MAX = 200;
export const CRM_QUOTE_PRESENTATION_NOTE_MAX = 2000;
/** How far ahead of the server's clock a presentation time may be. */
export const CRM_QUOTE_PRESENTED_AT_GRACE_MS = 5 * 60 * 1000;

const CONTENT_HASH = /^[0-9a-f]{64}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export interface LogCrmQuotePresentationInput {
    commandId: string;
    expectedHash: string;
    channel: string;
    /** ISO instant with its offset. */
    presentedAt: string;
    presentedToName?: string | null;
    note?: string | null;
    documentId?: string | null;
    linkId?: string | null;
}

export interface CrmQuotePresentationView {
    id: string;
    revisionId: string;
    channel: CrmQuotePresentationChannel;
    presentedAt: Date;
    presentedToName: string | null;
    note: string | null;
    documentId: string | null;
    linkId: string | null;
    decisionId: string | null;
    contentHash: string;
    recordedByUserId: string;
    createdAt: Date;
}

export interface CrmQuotePresentationResult {
    presentation: CrmQuotePresentationView;
    revision: CrmQuoteRevisionView;
    replayed: boolean;
}

const presentationSelect = {
    id: true,
    revisionId: true,
    channel: true,
    presentedAt: true,
    presentedToName: true,
    presentationNote: true,
    documentId: true,
    linkId: true,
    decisionId: true,
    contentHash: true,
    recordedByUserId: true,
    commandFingerprint: true,
    createdAt: true,
} as const;

type PresentationRow = {
    id: string;
    revisionId: string;
    channel: CrmQuotePresentationChannel;
    presentedAt: Date;
    presentedToName: string | null;
    presentationNote: string | null;
    documentId: string | null;
    linkId: string | null;
    decisionId: string | null;
    contentHash: string;
    recordedByUserId: string;
    commandFingerprint: string;
    createdAt: Date;
};

function toView(row: PresentationRow): CrmQuotePresentationView {
    return {
        id: row.id,
        revisionId: row.revisionId,
        channel: row.channel,
        presentedAt: row.presentedAt,
        presentedToName: row.presentedToName,
        note: row.presentationNote,
        documentId: row.documentId,
        linkId: row.linkId,
        decisionId: row.decisionId,
        contentHash: row.contentHash,
        recordedByUserId: row.recordedByUserId,
        createdAt: row.createdAt,
    };
}

interface ParsedEntry {
    channel: CrmQuotePresentationChannel;
    presentedAt: Date;
    presentedToName: string | null;
    note: string | null;
    documentId: string | null;
    linkId: string | null;
}

function optionalId(value: string | null | undefined, field: string): string | null {
    if (value === null || value === undefined || value === '') return null;
    if (!isRecordId(value)) throw badRequest('That is not a record id.', { reason: 'CRM_RECORD_ID_INVALID', field });
    return value;
}

function parseEntry(input: LogCrmQuotePresentationInput): ParsedEntry {
    if (!CRM_COMMAND_KEY.test(input.commandId ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    if (!CONTENT_HASH.test(input.expectedHash ?? '')) {
        throw badRequest('Name the content hash of the revision you read.', { reason: 'CRM_QUOTE_HASH_INVALID', field: 'expectedHash' });
    }
    if (!(CRM_QUOTE_PRESENTATION_CHANNELS as readonly string[]).includes(input.channel)) {
        throw badRequest('Choose how the offer was presented.', { reason: 'CRM_QUOTE_PRESENTATION_CHANNEL', field: 'channel' });
    }
    const at = ISO_INSTANT.test(input.presentedAt ?? '') ? new Date(input.presentedAt) : null;
    if (!at || Number.isNaN(at.getTime())) {
        throw badRequest('Give the presentation time as a date and time with its offset.', {
            reason: 'CRM_QUOTE_PRESENTED_AT_INVALID',
            field: 'presentedAt',
        });
    }
    const channel = input.channel as CrmQuotePresentationChannel;
    const linkId = optionalId(input.linkId, 'linkId');
    if (channel === 'LINK' && !linkId) {
        throw badRequest('A presentation by link names the link.', { reason: 'CRM_QUOTE_PRESENTATION_LINK_REQUIRED', field: 'linkId' });
    }
    return {
        channel,
        presentedAt: at,
        presentedToName: quoteText(input.presentedToName, CRM_QUOTE_PRESENTED_TO_MAX, 'presentedToName'),
        note: quoteText(input.note, CRM_QUOTE_PRESENTATION_NOTE_MAX, 'note'),
        documentId: optionalId(input.documentId, 'documentId'),
        linkId,
    };
}

function fingerprintOf(ctx: RequestContext, revisionId: string, input: LogCrmQuotePresentationInput, entry: ParsedEntry): string {
    return createHash('sha256').update(canonicalJson({
        scope: 'present',
        userId: ctx.userId ?? null,
        revisionId,
        expectedHash: input.expectedHash,
        channel: entry.channel,
        presentedAt: entry.presentedAt.toISOString(),
        presentedToName: entry.presentedToName,
        note: entry.note,
        documentId: entry.documentId,
        linkId: entry.linkId,
    }), 'utf8').digest('hex');
}

type Outcome = { kind: 'logged'; result: CrmQuotePresentationResult } | { kind: 'expired'; revisionId: string };

/** The presentations of a revision, newest first. */
export async function listCrmQuotePresentations(ctx: RequestContext, revisionId: string): Promise<CrmQuotePresentationView[]> {
    await assertCrm(ctx, 'view', 'CrmQuoteRevision', revisionId);
    if (!isRecordId(revisionId)) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });
    return runInTenantContext(ctx, async (db) => {
        await readRevision(db, ctx, revisionId);
        const rows = await db.crmQuotePresentation.findMany({
            where: { tenantId: ctx.tenantId, revisionId },
            orderBy: [{ presentedAt: 'desc' }, { id: 'desc' }],
            take: 200,
            select: presentationSelect,
        });
        return rows.map(toView);
    });
}

/**
 * Record one presentation of the current approved or presented revision.
 * The same command from the same person with the same input answers the
 * first entry with `replayed`.
 */
export async function logCrmQuotePresentation(
    ctx: RequestContext,
    revisionId: string,
    input: LogCrmQuotePresentationInput,
): Promise<CrmQuotePresentationResult> {
    await assertCrm(ctx, 'view', 'CrmQuoteRevision', revisionId);
    await assertCrm(ctx, 'deals_manage', 'CrmQuoteRevision', revisionId);
    const entry = parseEntry(input);
    if (!isRecordId(revisionId)) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });
    const fingerprint = fingerprintOf(ctx, revisionId, input, entry);

    const recordedCommand = (db: PrismaTx) => db.crmQuotePresentation.findFirst({
        where: { tenantId: ctx.tenantId, commandId: input.commandId },
        select: presentationSelect,
    });
    const replayOf = async (db: PrismaTx, recorded: PresentationRow): Promise<Outcome> => {
        if (recorded.revisionId !== revisionId || recorded.recordedByUserId !== ctx.userId || recorded.commandFingerprint !== fingerprint) {
            throw new ConflictError('That command id was already used for another entry.', { reason: 'CRM_QUOTE_COMMAND_REUSED' });
        }
        const row = await readRevision(db, ctx, revisionId);
        return { kind: 'logged', result: { presentation: toView(recorded), revision: viewOf(ctx, row, utcToday()), replayed: true } };
    };

    const outcome = await runInTenantContext(ctx, async (db): Promise<Outcome> => {
        const prior = await recordedCommand(db);
        if (prior) return replayOf(db, prior);
        const seen = await readRevision(db, ctx, revisionId);
        await db.crmQuote.updateMany({ where: { id: seen.quote.id, tenantId: ctx.tenantId }, data: { version: { increment: 1 } } });
        const raced = await recordedCommand(db);
        if (raced) return replayOf(db, raced);

        const row = await readRevision(db, ctx, revisionId);
        const deal = await readVisibleDeal(db, ctx, row.quote.dealId);
        await assertMayWorkDeal(ctx, deal);
        if (!CRM_QUOTE_PRESENTATION_ACTIVE) {
            throw new ConflictError('Presenting and accepting quotes is paused.', { reason: 'CRM_QUOTE_PRESENTATION_PAUSED' });
        }
        const view = viewOf(ctx, row, utcToday());
        if (view.integrity !== 'VERIFIED') {
            throw new ConflictError('The revision’s stored content does not check out; write a new revision.', {
                reason: 'CRM_QUOTE_INTEGRITY',
                integrity: view.integrity,
            });
        }
        if (input.expectedHash !== row.contentHash) {
            throw new ConflictError('The revision is not the one you read.', { reason: 'CRM_QUOTE_HASH_CHANGED', contentHash: row.contentHash });
        }
        if (row.revisionNumber !== row.quote.latestRevision) {
            throw new ConflictError('A newer revision of this quote replaced it.', {
                reason: 'CRM_QUOTE_NOT_CURRENT',
                latestRevision: row.quote.latestRevision,
            });
        }
        if (row.status === 'EXPIRED') {
            throw new ConflictError('The offer’s last valid day has passed; write a new revision.', { reason: 'CRM_QUOTE_EXPIRED' });
        }
        if (isLiveRevisionStatus(row.status) && view.effectiveStatus === 'EXPIRED') {
            await applyDecision(db, ctx, {
                row,
                deal,
                action: 'EXPIRE',
                toStatus: 'EXPIRED',
                commandId: `expire/${row.id}`,
                commandFingerprint: 'expire',
                policy: null,
                reasonCode: null,
                note: null,
                acceptance: null,
            });
            return { kind: 'expired', revisionId: row.id };
        }
        if (row.status !== 'APPROVED' && row.status !== 'PRESENTED') {
            throw new ConflictError('Only an approved offer is presented.', { reason: 'CRM_QUOTE_STATE', status: row.status, needs: 'APPROVED' });
        }
        if (deal.stage.kind !== 'OPEN') {
            throw new ConflictError('A quote is presented only while its deal is open.', { reason: 'CRM_QUOTE_DEAL_CLOSED' });
        }
        const now = Date.now();
        if (entry.presentedAt.getTime() < row.createdAt.getTime() || entry.presentedAt.getTime() > now + CRM_QUOTE_PRESENTED_AT_GRACE_MS) {
            throw badRequest('The offer is presented after it was written, and not later than now.', {
                reason: 'CRM_QUOTE_PRESENTED_AT',
                field: 'presentedAt',
            });
        }

        let documentId = entry.documentId;
        if (entry.linkId) {
            const link = await db.crmQuoteDocumentLink.findFirst({
                where: { id: entry.linkId, tenantId: ctx.tenantId, revisionId: row.id },
                select: { documentId: true, revokedAt: true, expiresAt: true },
            });
            if (!link) throw badRequest('That link is not this revision’s.', { reason: 'CRM_QUOTE_PRESENTATION_LINK', field: 'linkId' });
            if (link.revokedAt || link.expiresAt.getTime() <= now) {
                throw new ConflictError('That link no longer opens the offer.', { reason: 'CRM_QUOTE_LINK_NOT_LIVE' });
            }
            if (documentId && documentId !== link.documentId) {
                throw badRequest('The link opens another document.', { reason: 'CRM_QUOTE_PRESENTATION_DOCUMENT', field: 'documentId' });
            }
            documentId = link.documentId;
        }
        if (documentId) {
            const document = await db.crmQuoteDocument.findFirst({
                where: { id: documentId, tenantId: ctx.tenantId, revisionId: row.id },
                select: { id: true },
            });
            if (!document) throw badRequest('That document is not this revision’s.', { reason: 'CRM_QUOTE_PRESENTATION_DOCUMENT', field: 'documentId' });
        }

        let decisionId: string | null = null;
        if (row.status === 'APPROVED') {
            const decision = await applyDecision(db, ctx, {
                row,
                deal,
                action: 'PRESENT',
                toStatus: 'PRESENTED',
                // `/` is outside every caller's key alphabet: this decision is the entry's.
                commandId: `present/${input.commandId}`,
                commandFingerprint: fingerprint,
                policy: null,
                reasonCode: null,
                note: null,
                acceptance: null,
            });
            decisionId = decision.id;
        }

        const created = await db.crmQuotePresentation.create({
            data: {
                tenantId: ctx.tenantId,
                quoteId: row.quote.id,
                revisionId: row.id,
                channel: entry.channel,
                presentedAt: entry.presentedAt,
                presentedToName: entry.presentedToName,
                presentationNote: entry.note,
                documentId,
                linkId: entry.linkId,
                decisionId,
                contentHash: row.contentHash,
                recordedByUserId: ctx.userId,
                commandId: input.commandId,
                commandFingerprint: fingerprint,
            },
            select: presentationSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_QUOTE_PRESENTATION_LOGGED',
            entityType: 'CrmQuotePresentation',
            entityId: created.id,
            details: 'Quote presentation logged',
            detailsJson: {
                category: 'custom',
                event: 'crm_quote_presentation_logged',
                quoteId: row.quote.id,
                dealId: deal.id,
                revisionId: row.id,
                channel: entry.channel,
                presentedAt: entry.presentedAt.toISOString(),
                documentId,
                linkId: entry.linkId,
                decisionId,
                contentHash: row.contentHash,
            },
        });
        const after = await readRevision(db, ctx, revisionId);
        return { kind: 'logged', result: { presentation: toView(created), revision: viewOf(ctx, after, utcToday()), replayed: false } };
    });

    if (outcome.kind === 'expired') {
        throw new ConflictError('The offer’s last valid day has passed; write a new revision.', {
            reason: 'CRM_QUOTE_EXPIRED',
            revisionId: outcome.revisionId,
        });
    }
    return outcome.result;
}
