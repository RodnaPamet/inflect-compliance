/**
 * CRM's handoff to external books, by hand (Inflect Business P07.1): finance
 * turns queued invoice intents into ONE INSTRUCTION each, in a numbered
 * handoff (`H-0001`), and downloads it as a CSV to issue the invoices outside
 * Inflect (an accounting product, an accountant). Nothing here issues an
 * invoice, sends a message, posts to a ledger or calls a provider; a fiscal
 * document is never made in CRM.
 *
 * The PREVIEW (`previewCrmInvoiceHandoff`) plans 1 to 100 intents and answers
 * one row per id in the order asked: INCLUDED with the figures it would hand
 * off, or EXCLUDED with a closed reason. Only a QUEUED intent whose accepted
 * revision, figures and stored PDFs still reconcile is included; one held,
 * already handed off, linked to an invoice or in review, or one that no
 * longer reconciles (`NEEDS_REVIEW`), is not, and an id the workspace does
 * not hold is `NOT_FOUND`. Totals are per currency, never converted.
 *
 * COMMITTING (`commitCrmInvoiceHandoff`) plans again under the workspace's
 * handoff lock with every named intent locked, writes the batch and its rows
 * once (triggers refuse any change), hands each included intent off (QUEUED
 * to HANDED_OFF, its issuer fixed to `MANUAL` for good: an instruction stays
 * with its original issuer) and records one history step per intent. The
 * caller's command id is unique per workspace: the same command again by the
 * same person with the same ids answers the batch it made (`replayed`), any
 * other use is 409. An intent is in at most one handoff (a partial unique
 * index), so a replay, a second click or two finance reviewers at once make
 * one instruction per accepted revision; a selection that includes nothing
 * is 409 `CRM_INVOICE_HANDOFF_EMPTY`.
 *
 * A commit names the preview it confirms (`expectedContentHash`, the
 * preview's `contentHash`), and writes only a plan with that hash: an entry
 * held, released, handed off or issued between the preview and the commit
 * makes it 409 `CRM_INVOICE_HANDOFF_PREVIEW_CHANGED`, carrying the plan as a
 * preview, and nothing is written, so a batch never holds what the person
 * did not see. The replay is answered before the hash is compared, and the
 * hash is not part of the command's fingerprint: a retry after a lost answer
 * gets the first batch back whatever the queue holds now.
 *
 * The DOWNLOAD re-reads each included revision and refuses (409
 * `CRM_INVOICE_HANDOFF_ALTERED`) one whose stored content no longer checks
 * out or is not the one handed off, so the file always carries what the
 * customer accepted. Everything here is a finance reviewer's: a person
 * holding `crm.finance_review`, never a key.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { assertModuleDispatchOpen } from '@/app-layer/automation/module-dispatch-hold';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { localDateOf } from '@/lib/tasks/deadline';
import { assertCrmFinanceReviewer, isRecordId } from './policy';
import { CRM_COMMAND_KEY } from './deals';
import { revisionWithQuoteSelect, viewOf, type RevisionWithQuote } from './quote-decisions';
import { quoteReference } from './quote-views';
import { utcToday } from './quote-values';
import { CRM_DEFAULT_TIME_ZONE } from './tasks';
import {
    handoffReference,
    intentSelect,
    reconcileWith,
    sha256Of,
    storedDocumentSelect,
    toView,
    type CrmInvoiceIntentView,
    type IntentRow,
    type StoredDocumentRow,
} from './invoice-intents';

/** The handoff contract a batch is written under; a later shape is a new version. */
export const CRM_INVOICE_HANDOFF_CONTRACT = 'crm-invoice-handoff/1';
/** The one route a handoff hands to today. */
export const CRM_INVOICE_HANDOFF_ISSUER = 'MANUAL';
/** At most this many intents in one handoff (a CHECK holds the same bound). */
export const CRM_INVOICE_HANDOFF_MAX = 100;
export const CRM_INVOICE_HANDOFF_PAGE_MAX = 100;

/** Why an intent is left out of a handoff. A CHECK holds the same list. */
export const CRM_INVOICE_HANDOFF_EXCLUSIONS = ['NOT_FOUND', 'HELD', 'HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW', 'NEEDS_REVIEW'] as const;
export type CrmInvoiceHandoffExclusion = (typeof CRM_INVOICE_HANDOFF_EXCLUSIONS)[number];

const EXCLUSION_MESSAGE: Record<CrmInvoiceHandoffExclusion, string> = {
    NOT_FOUND: 'Finance queue entry not found.',
    HELD: 'It is held for review: release it first.',
    HANDED_OFF: 'It was already handed off.',
    ISSUING: 'It is being issued through an accounting connection.',
    LINKED: 'It already names its invoice.',
    IN_REVIEW: 'Its invoice reference is in review.',
    NEEDS_REVIEW: 'It no longer matches its accepted quote or stored offer: check it before handing it off.',
};

// ─── Views ──────────────────────────────────────────────────────────────────

export interface CrmInvoiceHandoffTotal {
    currency: string;
    count: number;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
}

/** One row of a planned handoff. */
export interface CrmInvoiceHandoffPlanRow {
    position: number;
    requestedId: string;
    outcome: 'INCLUDED' | 'EXCLUDED';
    intent: CrmInvoiceIntentView | null;
    exclusion: { code: CrmInvoiceHandoffExclusion; message: string } | null;
}

export interface CrmInvoiceHandoffPreview {
    contractVersion: string;
    issuer: string;
    rows: CrmInvoiceHandoffPlanRow[];
    instructionCount: number;
    totals: CrmInvoiceHandoffTotal[];
    /** SHA-256 of the rows the commit would write, for the same selection now. */
    contentHash: string;
}

export interface CrmInvoiceHandoffView {
    id: string;
    reference: string;
    batchNumber: number;
    contractVersion: string;
    issuer: string;
    instructionCount: number;
    totals: CrmInvoiceHandoffTotal[];
    contentHash: string;
    createdByUserId: string;
    createdAt: Date;
}

/** One stored row of a handoff, as written. */
export interface CrmInvoiceHandoffRowView {
    position: number;
    requestedId: string;
    intentId: string | null;
    outcome: 'INCLUDED' | 'EXCLUDED';
    exclusionCode: CrmInvoiceHandoffExclusion | null;
    quoteReference: string | null;
    revisionNumber: number | null;
    currency: string | null;
    netMinor: number | null;
    taxMinor: number | null;
    grossMinor: number | null;
    contentHash: string | null;
    orderReference: string | null;
}

export interface CrmInvoiceHandoffDetail {
    batch: CrmInvoiceHandoffView;
    rows: CrmInvoiceHandoffRowView[];
}

export interface CrmInvoiceHandoffCommitResult extends CrmInvoiceHandoffDetail {
    replayed: boolean;
}

export interface CrmInvoiceHandoffPage {
    items: CrmInvoiceHandoffView[];
    nextCursor: string | null;
}

export interface PreviewCrmInvoiceHandoffInput {
    intentIds: string[];
}

export interface CommitCrmInvoiceHandoffInput {
    intentIds: string[];
    commandId: string;
    /** The `contentHash` of the preview the person confirmed. */
    expectedContentHash: string;
}

export interface CrmInvoiceHandoffListInput {
    cursor?: string | null;
    limit?: number;
}

// ─── Rows ───────────────────────────────────────────────────────────────────

const batchSelect = {
    id: true,
    batchNumber: true,
    contractVersion: true,
    issuer: true,
    instructionCount: true,
    totalsJson: true,
    contentHash: true,
    createdByUserId: true,
    commandId: true,
    commandFingerprint: true,
    createdAt: true,
} as const;

type BatchRow = Prisma.CrmInvoiceHandoffBatchGetPayload<{ select: typeof batchSelect }>;

const rowSelect = {
    position: true,
    requestedId: true,
    intentId: true,
    outcome: true,
    exclusionCode: true,
    quoteNumber: true,
    revisionNumber: true,
    currency: true,
    netMinor: true,
    taxMinor: true,
    grossMinor: true,
    contentHash: true,
    orderReference: true,
} as const;

type StoredRow = Prisma.CrmInvoiceHandoffRowGetPayload<{ select: typeof rowSelect }>;

function totalsOf(json: Prisma.JsonValue): CrmInvoiceHandoffTotal[] {
    if (!Array.isArray(json)) return [];
    const out: CrmInvoiceHandoffTotal[] = [];
    for (const entry of json) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const e = entry as Record<string, unknown>;
        if (typeof e.currency !== 'string') continue;
        out.push({
            currency: e.currency,
            count: Number(e.count) || 0,
            netMinor: Number(e.netMinor) || 0,
            taxMinor: Number(e.taxMinor) || 0,
            grossMinor: Number(e.grossMinor) || 0,
        });
    }
    return out;
}

function exclusionCodeOf(value: string | null): CrmInvoiceHandoffExclusion | null {
    return value !== null && (CRM_INVOICE_HANDOFF_EXCLUSIONS as readonly string[]).includes(value)
        ? (value as CrmInvoiceHandoffExclusion)
        : null;
}

function toBatchView(row: BatchRow): CrmInvoiceHandoffView {
    return {
        id: row.id,
        reference: handoffReference(row.batchNumber),
        batchNumber: row.batchNumber,
        contractVersion: row.contractVersion,
        issuer: row.issuer,
        instructionCount: row.instructionCount,
        totals: totalsOf(row.totalsJson),
        contentHash: row.contentHash,
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
    };
}

function toRowView(row: StoredRow): CrmInvoiceHandoffRowView {
    return {
        position: row.position,
        requestedId: row.requestedId,
        intentId: row.intentId,
        outcome: row.outcome,
        exclusionCode: exclusionCodeOf(row.exclusionCode),
        quoteReference: row.quoteNumber !== null ? quoteReference(row.quoteNumber) : null,
        revisionNumber: row.revisionNumber,
        currency: row.currency,
        netMinor: row.netMinor,
        taxMinor: row.taxMinor,
        grossMinor: row.grossMinor,
        contentHash: row.contentHash,
        orderReference: row.orderReference,
    };
}

// ─── Planning ───────────────────────────────────────────────────────────────

/** 1 to 100 distinct ids of 1 to 64 characters, in the order asked. */
function parseIntentIds(input: unknown): string[] {
    const ids = Array.isArray(input) ? input : [];
    if (ids.length === 0 || ids.length > CRM_INVOICE_HANDOFF_MAX) {
        throw badRequest(`Name 1 to ${CRM_INVOICE_HANDOFF_MAX} finance queue entries.`, {
            reason: 'CRM_INVOICE_HANDOFF_SIZE',
            field: 'intentIds',
            max: CRM_INVOICE_HANDOFF_MAX,
        });
    }
    for (const id of ids) {
        if (typeof id !== 'string' || id.length < 1 || id.length > 64) {
            throw badRequest('That is not a finance queue entry id.', { reason: 'CRM_INVOICE_HANDOFF_ID', field: 'intentIds' });
        }
    }
    if (new Set(ids).size !== ids.length) {
        throw badRequest('An entry is named once.', { reason: 'CRM_INVOICE_HANDOFF_DUPLICATE', field: 'intentIds' });
    }
    return ids as string[];
}

function parseCommandId(commandId: unknown): string {
    if (typeof commandId !== 'string' || !CRM_COMMAND_KEY.test(commandId)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    return commandId;
}

const CONTENT_HASH = /^[0-9a-f]{64}$/;

function parseExpectedContentHash(value: unknown): string {
    if (typeof value !== 'string' || !CONTENT_HASH.test(value)) {
        throw badRequest('Name the preview this handoff confirms.', {
            reason: 'CRM_INVOICE_HANDOFF_PREVIEW_REQUIRED',
            field: 'expectedContentHash',
        });
    }
    return value;
}

interface Planned {
    position: number;
    requestedId: string;
    intent: IntentRow | null;
    exclusion: CrmInvoiceHandoffExclusion | null;
}

interface Plan {
    rows: Planned[];
    included: IntentRow[];
    totals: CrmInvoiceHandoffTotal[];
    contentHash: string;
}

/** EUR first, then by code: the order every CRM total is shown in. */
function compareCurrency(a: string, b: string): number {
    if (a === b) return 0;
    if (a === 'EUR') return -1;
    if (b === 'EUR') return 1;
    return a < b ? -1 : 1;
}

function totalsFor(included: readonly IntentRow[]): CrmInvoiceHandoffTotal[] {
    const by = new Map<string, CrmInvoiceHandoffTotal>();
    for (const i of included) {
        const t = by.get(i.currency) ?? { currency: i.currency, count: 0, netMinor: 0, taxMinor: 0, grossMinor: 0 };
        // At most 100 rows of at most 2,000,000,000 minor units: exact in a double.
        t.count += 1;
        t.netMinor += i.netMinor;
        t.taxMinor += i.taxMinor;
        t.grossMinor += i.grossMinor;
        by.set(i.currency, t);
    }
    return [...by.values()].sort((a, b) => compareCurrency(a.currency, b.currency));
}

/** The canonical content of a planned row, as the batch's hash covers it and the row stores it. */
function rowContent(p: Planned): Record<string, unknown> {
    const included = p.exclusion === null && p.intent !== null;
    return {
        position: p.position,
        requestedId: p.requestedId,
        intentId: p.intent?.id ?? null,
        outcome: included ? 'INCLUDED' : 'EXCLUDED',
        exclusionCode: p.exclusion,
        quoteNumber: included ? p.intent!.quoteNumber : null,
        revisionNumber: included ? p.intent!.revisionNumber : null,
        currency: included ? p.intent!.currency : null,
        netMinor: included ? p.intent!.netMinor : null,
        taxMinor: included ? p.intent!.taxMinor : null,
        grossMinor: included ? p.intent!.grossMinor : null,
        contentHash: included ? p.intent!.contentHash : null,
        orderReference: included ? p.intent!.orderReference : null,
    };
}

/**
 * Plan a handoff of the named intents, from three batched reads: the
 * intents, their accepted revisions and every stored document of those
 * revisions.
 */
async function planIn(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Plan> {
    const valid = ids.filter(isRecordId);
    const intents = valid.length === 0
        ? []
        : await db.crmInvoiceIntent.findMany({
            where: { tenantId: ctx.tenantId, id: { in: valid } },
            take: valid.length,
            select: intentSelect,
        });
    const intentById = new Map(intents.map((i) => [i.id, i]));
    const revisionIds = [...new Set(intents.filter((i) => i.status === 'QUEUED').map((i) => i.revisionId))];
    const [revisions, documents] = revisionIds.length === 0
        ? [[] as RevisionWithQuote[], [] as StoredDocumentRow[]]
        : await Promise.all([
            db.crmQuoteRevision.findMany({
                where: { tenantId: ctx.tenantId, id: { in: revisionIds } },
                take: revisionIds.length,
                select: revisionWithQuoteSelect,
            }),
            db.crmQuoteDocument.findMany({
                where: { tenantId: ctx.tenantId, revisionId: { in: revisionIds } },
                // At most one document per language and stored content: two each.
                take: revisionIds.length * 10,
                select: storedDocumentSelect,
            }),
        ]);
    const revisionById = new Map(revisions.map((r) => [r.id, r]));

    const rows: Planned[] = ids.map((requestedId, index) => {
        const intent = intentById.get(requestedId) ?? null;
        const position = index + 1;
        if (!intent) return { position, requestedId, intent: null, exclusion: 'NOT_FOUND' };
        if (intent.status !== 'QUEUED') {
            return { position, requestedId, intent, exclusion: intent.status as Exclude<CrmInvoiceHandoffExclusion, 'NOT_FOUND' | 'NEEDS_REVIEW'> };
        }
        const revision = revisionById.get(intent.revisionId);
        if (!revision || reconcileWith(ctx, intent, revision, documents).state !== 'RECONCILED') {
            return { position, requestedId, intent, exclusion: 'NEEDS_REVIEW' };
        }
        return { position, requestedId, intent, exclusion: null };
    });
    const included = rows.filter((r) => r.exclusion === null).map((r) => r.intent!);
    return {
        rows,
        included,
        totals: totalsFor(included),
        contentHash: sha256Of({
            contractVersion: CRM_INVOICE_HANDOFF_CONTRACT,
            issuer: CRM_INVOICE_HANDOFF_ISSUER,
            rows: rows.map(rowContent),
        }),
    };
}

function planRowView(p: Planned): CrmInvoiceHandoffPlanRow {
    return {
        position: p.position,
        requestedId: p.requestedId,
        outcome: p.exclusion === null ? 'INCLUDED' : 'EXCLUDED',
        intent: p.intent ? toView(p.intent) : null,
        exclusion: p.exclusion ? { code: p.exclusion, message: EXCLUSION_MESSAGE[p.exclusion] } : null,
    };
}

function previewOf(plan: Plan): CrmInvoiceHandoffPreview {
    return {
        contractVersion: CRM_INVOICE_HANDOFF_CONTRACT,
        issuer: CRM_INVOICE_HANDOFF_ISSUER,
        rows: plan.rows.map(planRowView),
        instructionCount: plan.included.length,
        totals: plan.totals,
        contentHash: plan.contentHash,
    };
}

/** What a handoff of these intents would hold now. Writes nothing. */
export async function previewCrmInvoiceHandoff(ctx: RequestContext, input: PreviewCrmInvoiceHandoffInput): Promise<CrmInvoiceHandoffPreview> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceHandoffBatch');
    const ids = parseIntentIds(input.intentIds);
    return runInTenantContext(ctx, async (db) => previewOf(await planIn(db, ctx, ids)));
}

// ─── Commit ─────────────────────────────────────────────────────────────────

async function readDetail(db: PrismaTx, ctx: RequestContext, batch: BatchRow): Promise<CrmInvoiceHandoffDetail> {
    const rows = await db.crmInvoiceHandoffRow.findMany({
        where: { tenantId: ctx.tenantId, batchId: batch.id },
        orderBy: { position: 'asc' },
        take: CRM_INVOICE_HANDOFF_MAX,
        select: rowSelect,
    });
    return { batch: toBatchView(batch), rows: rows.map(toRowView) };
}

/**
 * Hand the named queued intents off to the manual route as one numbered
 * batch. The same command again answers the batch it made.
 */
export async function commitCrmInvoiceHandoff(ctx: RequestContext, input: CommitCrmInvoiceHandoffInput): Promise<CrmInvoiceHandoffCommitResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceHandoffBatch');
    const ids = parseIntentIds(input.intentIds);
    const commandId = parseCommandId(input.commandId);
    const expectedContentHash = parseExpectedContentHash(input.expectedContentHash);
    // The preview's hash stays out of the fingerprint: the same command is
    // the same intention, so a retry answers its batch even when the person's
    // screen has since read the queue again.
    const fingerprint = sha256Of({ scope: 'handoff', userId: ctx.userId ?? null, intentIds: ids });

    return runInTenantContext(ctx, async (db): Promise<CrmInvoiceHandoffCommitResult> => {
        // One handoff at a time per workspace: batch numbers stay gapless and a
        // second click waits for the first, then finds its batch or its intents
        // already handed off.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-invoice-handoff:${ctx.tenantId}`);
        const prior = await db.crmInvoiceHandoffBatch.findFirst({
            where: { tenantId: ctx.tenantId, commandId },
            select: batchSelect,
        });
        if (prior) {
            if (prior.createdByUserId !== ctx.userId || prior.commandFingerprint !== fingerprint) {
                throw new ConflictError('That command id was already used for another handoff.', { reason: 'CRM_INVOICE_HANDOFF_COMMAND_REUSED' });
            }
            return { ...(await readDetail(db, ctx, prior)), replayed: true };
        }
        // After a database restore nothing new is handed off until CRM's
        // restore checks release the hold (P13.2a): a restored queued intent
        // may already have been handed off in the lost timeline.
        await assertModuleDispatchOpen(db, ctx.tenantId, 'CRM');

        const valid = ids.filter(isRecordId);
        if (valid.length > 0) {
            // Every named intent, locked in id order, so a hold, a release or a
            // reference recorded meanwhile waits for this handoff or is seen by it.
            await db.$queryRawUnsafe(
                'SELECT "id" FROM "CrmInvoiceIntent" WHERE "tenantId" = $1 AND "id" = ANY($2::text[]) ORDER BY "id" FOR UPDATE',
                ctx.tenantId,
                valid,
            );
        }
        const plan = await planIn(db, ctx, ids);
        if (plan.contentHash !== expectedContentHash) {
            // Something moved since the person looked: an entry held,
            // released, handed off or issued meanwhile. Nothing is written;
            // they see what the handoff would hold now and confirm that.
            throw new ConflictError('The queue changed after this handoff was previewed. Check it again before handing it off.', {
                reason: 'CRM_INVOICE_HANDOFF_PREVIEW_CHANGED',
                preview: previewOf(plan),
            });
        }
        if (plan.included.length === 0) {
            throw new ConflictError('Nothing in the selection can be handed off.', {
                reason: 'CRM_INVOICE_HANDOFF_EMPTY',
                rows: plan.rows.map((r) => ({ position: r.position, requestedId: r.requestedId, exclusion: r.exclusion })),
            });
        }

        const last = await db.crmInvoiceHandoffBatch.aggregate({
            where: { tenantId: ctx.tenantId },
            _max: { batchNumber: true },
        });
        const batchNumber = (last._max.batchNumber ?? 0) + 1;
        const takenAt = new Date();
        const batch = await db.crmInvoiceHandoffBatch.create({
            data: {
                tenantId: ctx.tenantId,
                batchNumber,
                contractVersion: CRM_INVOICE_HANDOFF_CONTRACT,
                issuer: CRM_INVOICE_HANDOFF_ISSUER,
                instructionCount: plan.included.length,
                totalsJson: plan.totals as unknown as Prisma.InputJsonValue,
                contentHash: plan.contentHash,
                createdByUserId: ctx.userId!,
                commandId,
                commandFingerprint: fingerprint,
                createdAt: takenAt,
            },
            select: batchSelect,
        });
        await db.crmInvoiceHandoffRow.createMany({
            data: plan.rows.map((p) => {
                const c = rowContent(p);
                return {
                    tenantId: ctx.tenantId,
                    batchId: batch.id,
                    position: p.position,
                    requestedId: p.requestedId,
                    intentId: p.intent?.id ?? null,
                    outcome: c.outcome as 'INCLUDED' | 'EXCLUDED',
                    exclusionCode: p.exclusion,
                    quoteNumber: c.quoteNumber as number | null,
                    revisionNumber: c.revisionNumber as number | null,
                    currency: c.currency as string | null,
                    netMinor: c.netMinor as number | null,
                    taxMinor: c.taxMinor as number | null,
                    grossMinor: c.grossMinor as number | null,
                    contentHash: c.contentHash as string | null,
                    orderReference: c.orderReference as string | null,
                    createdAt: takenAt,
                };
            }),
        });

        // Every included intent was read QUEUED under its lock, so each moves
        // one version: the issuer is fixed with the step and never changes.
        const includedIds = plan.included.map((i) => i.id);
        const moved = await db.crmInvoiceIntent.updateMany({
            where: { tenantId: ctx.tenantId, id: { in: includedIds }, status: 'QUEUED', issuer: null },
            data: {
                status: 'HANDED_OFF',
                issuer: CRM_INVOICE_HANDOFF_ISSUER,
                issuerLockedAt: takenAt,
                version: { increment: 1 },
            },
        });
        if (moved.count !== includedIds.length) throw internal('A handed-off intent moved under its lock.');
        await db.crmInvoiceIntentEvent.createMany({
            data: plan.included.map((i) => ({
                tenantId: ctx.tenantId,
                intentId: i.id,
                kind: 'HANDED_OFF' as const,
                fromStatus: 'QUEUED' as const,
                toStatus: 'HANDED_OFF' as const,
                toVersion: i.version + 1,
                batchId: batch.id,
                actorUserId: ctx.userId,
                // `/` is outside every caller's key alphabet: the handoff's own step.
                commandId: `handoff/${batch.id}/${i.id}`,
                commandFingerprint: sha256Of({ scope: 'handoff-step', batchId: batch.id, intentId: i.id, toVersion: i.version + 1 }),
                createdAt: takenAt,
            })),
        });
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_HANDOFF_CREATED',
            entityType: 'CrmInvoiceHandoffBatch',
            entityId: batch.id,
            details: 'Invoice instructions handed off to finance’s manual route',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_handoff_created',
                batchNumber,
                contractVersion: CRM_INVOICE_HANDOFF_CONTRACT,
                issuer: CRM_INVOICE_HANDOFF_ISSUER,
                instructionCount: plan.included.length,
                excludedCount: plan.rows.length - plan.included.length,
                intentIds: includedIds,
                totals: plan.totals,
                contentHash: plan.contentHash,
            },
        });
        return { ...(await readDetail(db, ctx, batch)), replayed: false };
    });
}

// ─── Reads ──────────────────────────────────────────────────────────────────

function parseCursor(cursor: string | null | undefined): { createdAt: Date; id: string } | null {
    if (!cursor) return null;
    const [at, id] = cursor.split('_');
    const when = at ? new Date(Number(at)) : null;
    if (!when || Number.isNaN(when.getTime()) || !isRecordId(id)) {
        throw badRequest('That is not a page cursor.', { reason: 'CRM_CURSOR_INVALID', field: 'cursor' });
    }
    return { createdAt: when, id };
}

/** The workspace's handoffs, newest first. */
export async function listCrmInvoiceHandoffs(ctx: RequestContext, input: CrmInvoiceHandoffListInput = {}): Promise<CrmInvoiceHandoffPage> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceHandoffBatch');
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), CRM_INVOICE_HANDOFF_PAGE_MAX);
    const after = parseCursor(input.cursor);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmInvoiceHandoffBatch.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: limit + 1,
            select: batchSelect,
        });
        const page = rows.slice(0, limit);
        const last = page[page.length - 1];
        return {
            items: page.map(toBatchView),
            nextCursor: rows.length > limit && last ? `${last.createdAt.getTime()}_${last.id}` : null,
        };
    });
}

async function readBatch(db: PrismaTx, ctx: RequestContext, batchId: string): Promise<BatchRow> {
    if (!isRecordId(batchId)) throw notFound('Handoff not found.', { reason: 'CRM_INVOICE_HANDOFF_NOT_FOUND' });
    const batch = await db.crmInvoiceHandoffBatch.findFirst({
        where: { tenantId: ctx.tenantId, id: batchId },
        select: batchSelect,
    });
    if (!batch) throw notFound('Handoff not found.', { reason: 'CRM_INVOICE_HANDOFF_NOT_FOUND' });
    return batch;
}

/** One handoff with every row as it was written. */
export async function getCrmInvoiceHandoff(ctx: RequestContext, batchId: string): Promise<CrmInvoiceHandoffDetail> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceHandoffBatch', batchId);
    return runInTenantContext(ctx, async (db) => readDetail(db, ctx, await readBatch(db, ctx, batchId)));
}

// ─── Download ───────────────────────────────────────────────────────────────

/** The file's columns: one row per quote line, each instruction's own columns repeated. */
export const CRM_INVOICE_HANDOFF_CSV_HEADER = [
    'handoff',
    'instruction',
    'quote',
    'revision',
    'order_reference',
    'buyer',
    'buyer_identifiers',
    'billing_address',
    'currency',
    'line',
    'description',
    'quantity',
    'unit',
    'unit_price',
    'discount_percent',
    'tax_rate_percent',
    'line_net',
    'line_tax',
    'line_gross',
    'instruction_net',
    'instruction_tax',
    'instruction_gross',
    'accepted_on',
    'customer_reference',
    'content_hash',
] as const;

/**
 * The handoff as a CSV for the person issuing the invoices: one row per line
 * of each accepted revision, in the handoff's order. Cells are neutralised
 * against spreadsheet formulas. Refused when a revision no longer checks out.
 */
export async function downloadCrmInvoiceHandoff(
    ctx: RequestContext,
    batchId: string,
    input: { locale: string },
): Promise<{ filename: string; csv: string; instructions: number }> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceHandoffBatch', batchId);
    return runInTenantContext(ctx, async (db) => {
        const batch = await readBatch(db, ctx, batchId);
        const rows = await db.crmInvoiceHandoffRow.findMany({
            where: { tenantId: ctx.tenantId, batchId: batch.id, outcome: 'INCLUDED' },
            orderBy: { position: 'asc' },
            take: CRM_INVOICE_HANDOFF_MAX,
            select: { ...rowSelect, intent: { select: { revisionId: true, acceptanceDecisionId: true } } },
        });
        const revisionIds = rows.map((r) => r.intent!.revisionId);
        const decisionIds = rows.map((r) => r.intent!.acceptanceDecisionId);
        const [revisions, decisions] = await Promise.all([
            db.crmQuoteRevision.findMany({
                where: { tenantId: ctx.tenantId, id: { in: revisionIds } },
                take: revisionIds.length,
                select: revisionWithQuoteSelect,
            }),
            db.crmQuoteDecision.findMany({
                where: { tenantId: ctx.tenantId, id: { in: decisionIds } },
                take: decisionIds.length,
                select: { id: true, customerAcceptedAt: true, acceptanceReference: true },
            }),
        ]);
        const revisionById = new Map(revisions.map((r) => [r.id, r]));
        const decisionById = new Map(decisions.map((d) => [d.id, d]));
        const reference = handoffReference(batch.batchNumber);
        const today = utcToday();

        const table: string[][] = [[...CRM_INVOICE_HANDOFF_CSV_HEADER]];
        for (const r of rows) {
            const revision = revisionById.get(r.intent!.revisionId);
            const view = revision ? viewOf(ctx, revision, today) : null;
            if (!view || view.integrity !== 'VERIFIED' || view.contentHash !== r.contentHash) {
                throw new ConflictError('A handed-off quote no longer matches what was accepted; the file is not made.', {
                    reason: 'CRM_INVOICE_HANDOFF_ALTERED',
                    position: r.position,
                    intentId: r.intentId,
                });
            }
            const currency = r.currency!;
            const decision = decisionById.get(r.intent!.acceptanceDecisionId);
            const instruction = [
                reference,
                String(r.position),
                quoteReference(r.quoteNumber!),
                String(r.revisionNumber),
                r.orderReference ?? '',
                view.buyer.name,
                view.buyer.identifiers.map((i) => `${i.kind}:${i.jurisdiction}:${i.value}`).join('; '),
                view.buyer.billingAddress ?? '',
                currency,
            ];
            const tail = [
                formatMinorAsDecimal(r.netMinor!, currency),
                formatMinorAsDecimal(r.taxMinor!, currency),
                formatMinorAsDecimal(r.grossMinor!, currency),
                // Its day in Bulgaria, as a delivery note's is: just after midnight there is still the day before in UTC.
                decision?.customerAcceptedAt ? localDateOf(decision.customerAcceptedAt, CRM_DEFAULT_TIME_ZONE) : '',
                decision?.acceptanceReference ?? '',
                r.contentHash!,
            ];
            for (const line of view.lines) {
                table.push([
                    ...instruction,
                    String(line.position),
                    line.lineLabel,
                    line.quantity,
                    line.unitLabel,
                    line.unitPrice,
                    line.discountPercent,
                    line.taxRatePercent,
                    line.net,
                    line.tax,
                    line.gross,
                    ...tail,
                ]);
            }
        }
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_HANDOFF_DOWNLOADED',
            entityType: 'CrmInvoiceHandoffBatch',
            entityId: batch.id,
            details: 'Invoice handoff downloaded',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_handoff_downloaded',
                batchNumber: batch.batchNumber,
                instructions: rows.length,
                contentHash: batch.contentHash,
            },
        });
        return {
            filename: `invoice-handoff-${reference}.csv`,
            csv: csvForLocale(toCsv(table), input.locale),
            instructions: rows.length,
        };
    });
}
