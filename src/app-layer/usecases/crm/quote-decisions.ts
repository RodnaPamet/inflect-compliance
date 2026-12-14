/**
 * CRM quote decisions (Inflect Business P06.2): the steps a quote revision
 * takes after it is priced. A seller SUBMITS a draft; within the workspace's
 * limits the submission is itself the approval (DRAFT → APPROVED), above them
 * it waits for a commercial approval (DRAFT → PENDING_APPROVAL), which a
 * holder of `crm.quotes_approve` gives or RETURNS with a reason. A seller
 * then PRESENTS the approved revision and records the customer's answer:
 * ACCEPT, with an acceptance record and the customer's time, or DECLINE, with
 * a reason. A live revision past its last valid day is stamped EXPIRED by the
 * first decision that meets it, and that decision is refused.
 *
 * Every decision is made in ONE transaction that verifies, after taking the
 * quote row's lock: the revision is the quote's current one and in the
 * action's status, the caller read its content hash (`expectedHash`), its
 * stored content re-prices and digests to that hash, the offer still stands,
 * the deal is open (accepted only while not lost), and the caller may decide:
 * a seller who may work the deal, or an approver who neither wrote the
 * revision nor owns the deal. An approval binds to one content hash, and a
 * changed price is a new revision with no approval of its own, so nothing
 * approved earlier ever carries over.
 *
 * The database holds the same rules a usecase could forget (triggers
 * `crm_quote_decision_guard`, `crm_quote_revision_guard`): a decision names
 * the revision's own hash and current status and follows its last applied
 * step; an approval is never the author's or the deal owner's; a revision
 * moves (supersession apart) only to what its newest decision names.
 *
 * Commands are idempotent: a command id is unique per workspace, the same id
 * from the same person with the same input returns the first decision, and
 * anything else under it is 409 `CRM_QUOTE_COMMAND_REUSED`.
 */
import { createHash } from 'node:crypto';
import type { CrmQuoteDecisionAction, CrmQuoteRevisionStatus, CrmTimelineKind, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { canonicalJson } from '@/lib/canonical-json';
import { formatBpAsPercent } from '@/lib/crm/quote-pricing';
import {
    acceptanceTimeRefusal,
    QUOTE_ACCEPTANCE_METHODS,
    QUOTE_DECISION_ACTIONS,
    QUOTE_DECISION_FROM,
    QUOTE_DECLINE_REASONS,
    QUOTE_RETURN_REASONS,
    quoteApprovalRequirement,
    type QuoteAcceptanceMethod,
    type QuoteApprovalReason,
    type QuoteDecisionAction,
} from '@/lib/crm/quote-approval';
import { CRM_QUOTE_PRESENTATION_ACTIVE } from '@/lib/crm/quote-brake';
import {
    assertCrm,
    assertMayApproveQuote,
    assertMayWorkDeal,
    holdsCrmKey,
    isRecordId,
    mayWorkDeal,
    quoteApprovalRefusal,
    visibleDealWhere,
} from './policy';
import { appendTimeline } from './records';
import { CRM_COMMAND_KEY, readVisibleDeal, type CrmDealRow } from './deals';
import { ensureQuoteSettingsInTx } from './quote-settings';
import { quoteText, utcToday } from './quote-values';
import {
    isLiveRevisionStatus,
    quoteRevisionSelect,
    toRevisionView,
    type CrmQuoteRevisionView,
    type QuoteRevisionRow,
} from './quote-views';

export const CRM_QUOTE_DECISION_NOTE_MAX = 2000;
export const CRM_QUOTE_SIGNATORY_MAX = 200;
export const CRM_QUOTE_ACCEPTANCE_REFERENCE_MAX = 200;
const CONTENT_HASH = /^[0-9a-f]{64}$/;
/** An ISO date-time naming its offset: `2026-12-14T10:30:00Z`, `…+02:00`. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

const SELLER_ACTIONS: ReadonlySet<QuoteDecisionAction> = new Set(['SUBMIT', 'PRESENT', 'ACCEPT', 'DECLINE']);
const APPROVER_ACTIONS: ReadonlySet<QuoteDecisionAction> = new Set(['APPROVE', 'RETURN']);

const TIMELINE_KIND: Record<CrmQuoteDecisionAction, CrmTimelineKind> = {
    SUBMIT: 'QUOTE_SUBMITTED',
    APPROVE: 'QUOTE_APPROVED',
    RETURN: 'QUOTE_RETURNED',
    PRESENT: 'QUOTE_PRESENTED',
    ACCEPT: 'QUOTE_ACCEPTED',
    DECLINE: 'QUOTE_DECLINED',
    EXPIRE: 'QUOTE_EXPIRED',
};

const AUDIT_ACTION: Record<CrmQuoteDecisionAction, string> = {
    SUBMIT: 'CRM_QUOTE_SUBMITTED',
    APPROVE: 'CRM_QUOTE_APPROVED',
    RETURN: 'CRM_QUOTE_RETURNED',
    PRESENT: 'CRM_QUOTE_PRESENTED',
    ACCEPT: 'CRM_QUOTE_ACCEPTED',
    DECLINE: 'CRM_QUOTE_DECLINED',
    EXPIRE: 'CRM_QUOTE_EXPIRED',
};

// ─── Inputs and views ───────────────────────────────────────────────────────

export interface CrmQuoteAcceptanceInput {
    method: QuoteAcceptanceMethod;
    /** ISO date-time with its offset: when the customer accepted. */
    customerAcceptedAt: string;
    /** Who signed or confirmed for the customer. */
    signatoryName?: string | null;
    /** The customer's order number, message reference or similar. */
    reference?: string | null;
}

export interface DecideCrmQuoteRevisionInput {
    action: QuoteDecisionAction;
    /** The revision's content hash the caller read. */
    expectedHash: string;
    /** The caller's id for this command, unique per workspace. */
    commandId: string;
    /** Required for RETURN and DECLINE, refused otherwise. */
    reasonCode?: string | null;
    note?: string | null;
    /** Required for ACCEPT, refused otherwise. */
    acceptance?: CrmQuoteAcceptanceInput | null;
}

const decisionSelect = {
    id: true,
    revisionId: true,
    decisionNumber: true,
    action: true,
    fromStatus: true,
    toStatus: true,
    contentHash: true,
    policyJson: true,
    reasonCode: true,
    decisionNote: true,
    acceptanceMethod: true,
    customerAcceptedAt: true,
    signatoryName: true,
    acceptanceReference: true,
    actorUserId: true,
    commandFingerprint: true,
    createdAt: true,
} as const;

export type DecisionRow = Prisma.CrmQuoteDecisionGetPayload<{ select: typeof decisionSelect }>;

export interface CrmQuoteDecisionView {
    id: string;
    decisionNumber: number;
    action: CrmQuoteDecisionAction;
    fromStatus: CrmQuoteRevisionStatus;
    toStatus: CrmQuoteRevisionStatus;
    contentHash: string;
    /** For a submission: what the approval policy read. */
    policy: Prisma.JsonValue | null;
    reasonCode: string | null;
    note: string | null;
    acceptance: {
        method: QuoteAcceptanceMethod;
        customerAcceptedAt: Date;
        signatoryName: string | null;
        reference: string | null;
    } | null;
    actorUserId: string | null;
    createdAt: Date;
}

export interface CrmQuoteApprovalView {
    /** Whether the revision needs a commercial approval under the workspace's limits now. */
    required: boolean;
    reasons: QuoteApprovalReason[];
    approvalDiscountBp: number;
    approvalDiscountPercent: string;
    approvalForCustomLines: boolean;
}

/** A revision's decisions, its approval need, and what the caller may ask now. */
export interface CrmQuoteDecisionPanel {
    approval: CrmQuoteApprovalView;
    /** Oldest first. */
    decisions: CrmQuoteDecisionView[];
    /** As the server would decide each action now; a screen offers exactly these. */
    canDecide: Record<QuoteDecisionAction, boolean>;
    /**
     * Whether the caller may log a presentation of this revision, or make a
     * customer link to it, now (P06.3c): the checks of those two commands,
     * read without writing.
     */
    canRecord: { presentation: boolean; link: boolean };
}

export interface CrmQuoteDecisionResult {
    revision: CrmQuoteRevisionView;
    panel: CrmQuoteDecisionPanel;
    decision: CrmQuoteDecisionView;
}

function toDecisionView(row: DecisionRow): CrmQuoteDecisionView {
    return {
        id: row.id,
        decisionNumber: row.decisionNumber,
        action: row.action,
        fromStatus: row.fromStatus,
        toStatus: row.toStatus,
        contentHash: row.contentHash,
        policy: row.policyJson ?? null,
        reasonCode: row.reasonCode,
        note: row.decisionNote,
        acceptance: row.acceptanceMethod && row.customerAcceptedAt
            ? {
                method: row.acceptanceMethod,
                customerAcceptedAt: row.customerAcceptedAt,
                signatoryName: row.signatoryName,
                reference: row.acceptanceReference,
            }
            : null,
        actorUserId: row.actorUserId,
        createdAt: row.createdAt,
    };
}

type PanelDeal = Pick<CrmDealRow, 'id' | 'ownerUserId'> & {
    stage: { kind: string };
    account: { visibility: string };
};

type SettingsRow = Awaited<ReturnType<typeof ensureQuoteSettingsInTx>>;

function approvalOf(view: CrmQuoteRevisionView, settings: SettingsRow): CrmQuoteApprovalView {
    const requirement = quoteApprovalRequirement(
        { maxDiscountBp: view.maxDiscountBp, customLineCount: view.customLineCount },
        { approvalDiscountBp: settings.approvalDiscountBp, approvalForCustomLines: settings.approvalForCustomLines },
    );
    return {
        ...requirement,
        approvalDiscountBp: settings.approvalDiscountBp,
        approvalDiscountPercent: formatBpAsPercent(settings.approvalDiscountBp),
        approvalForCustomLines: settings.approvalForCustomLines,
    };
}

/** What the caller may ask now: the transaction's checks, read without writing. */
/** What the caller may record now: a presentation, a customer link (P06.3c). */
function recordAffordances(
    ctx: RequestContext,
    view: CrmQuoteRevisionView,
    isCurrent: boolean,
    deal: PanelDeal,
): CrmQuoteDecisionPanel['canRecord'] {
    if (!isCurrent || view.integrity !== 'VERIFIED' || !CRM_QUOTE_PRESENTATION_ACTIVE) return { presentation: false, link: false };
    const status = view.effectiveStatus;
    const seller = holdsCrmKey(ctx, 'deals_manage') && mayWorkDeal(ctx, deal);
    return {
        presentation: seller && deal.stage.kind === 'OPEN' && (status === 'APPROVED' || status === 'PRESENTED'),
        link: seller && (status === 'APPROVED' || status === 'PRESENTED' || status === 'ACCEPTED'),
    };
}

function affordances(
    ctx: RequestContext,
    view: CrmQuoteRevisionView,
    isCurrent: boolean,
    deal: PanelDeal,
    approval: CrmQuoteApprovalView,
): Record<QuoteDecisionAction, boolean> {
    const none = { SUBMIT: false, APPROVE: false, RETURN: false, PRESENT: false, ACCEPT: false, DECLINE: false };
    if (!isCurrent || view.integrity !== 'VERIFIED') return none;
    const status = view.effectiveStatus;
    const seller = holdsCrmKey(ctx, 'deals_manage') && mayWorkDeal(ctx, deal);
    const approver = quoteApprovalRefusal(ctx, view, deal) === null;
    const open = deal.stage.kind === 'OPEN';
    return {
        SUBMIT: status === 'DRAFT' && seller && open && !(approval.required && deal.account.visibility === 'PRIVATE'),
        APPROVE: status === 'PENDING_APPROVAL' && approver && open,
        RETURN: status === 'PENDING_APPROVAL' && approver,
        PRESENT: status === 'APPROVED' && seller && open && CRM_QUOTE_PRESENTATION_ACTIVE,
        ACCEPT: status === 'PRESENTED' && seller && deal.stage.kind !== 'LOST' && CRM_QUOTE_PRESENTATION_ACTIVE,
        DECLINE: status === 'PRESENTED' && seller,
    };
}

async function readDecisions(db: PrismaTx, ctx: RequestContext, revisionId: string): Promise<DecisionRow[]> {
    return db.crmQuoteDecision.findMany({
        where: { tenantId: ctx.tenantId, revisionId },
        orderBy: { decisionNumber: 'asc' },
        // A revision takes a handful of steps; a return and resubmission adds two.
        take: 200,
        select: decisionSelect,
    });
}

/**
 * The decision panel of a revision the caller may already see: its approval
 * need under today's limits, its decisions, and the caller's affordances.
 */
export async function quoteDecisionPanelInTx(
    db: PrismaTx,
    ctx: RequestContext,
    view: CrmQuoteRevisionView,
    quote: { dealId: string; latestRevision: number },
): Promise<CrmQuoteDecisionPanel> {
    const [settings, deal, decisions] = await Promise.all([
        ensureQuoteSettingsInTx(db, ctx),
        db.crmDeal.findFirst({
            where: { id: quote.dealId, tenantId: ctx.tenantId },
            select: { id: true, ownerUserId: true, stage: { select: { kind: true } }, account: { select: { visibility: true } } },
        }),
        readDecisions(db, ctx, view.id),
    ]);
    if (!deal) throw internal('CRM quote has no deal');
    const approval = approvalOf(view, settings);
    return {
        approval,
        decisions: decisions.map(toDecisionView),
        canDecide: affordances(ctx, view, view.revisionNumber === quote.latestRevision, deal, approval),
        canRecord: recordAffordances(ctx, view, view.revisionNumber === quote.latestRevision, deal),
    };
}

// ─── Reading the command ────────────────────────────────────────────────────

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface ParsedCommand {
    action: QuoteDecisionAction;
    reasonCode: string | null;
    note: string | null;
    acceptance: {
        method: QuoteAcceptanceMethod;
        customerAcceptedAt: Date;
        signatoryName: string | null;
        reference: string | null;
    } | null;
}

function parseCommand(input: DecideCrmQuoteRevisionInput): ParsedCommand {
    if (!(QUOTE_DECISION_ACTIONS as readonly string[]).includes(input.action)) {
        throw badRequest('That is not a quote decision.', { reason: 'CRM_QUOTE_ACTION_INVALID' });
    }
    if (!CRM_COMMAND_KEY.test(input.commandId ?? '')) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    if (!CONTENT_HASH.test(input.expectedHash ?? '')) {
        throw badRequest('Name the content hash of the revision you read.', { reason: 'CRM_QUOTE_HASH_INVALID', field: 'expectedHash' });
    }
    const action = input.action;
    const code = input.reasonCode ?? null;
    let reasonCode: string | null = null;
    if (action === 'RETURN' || action === 'DECLINE') {
        const allowed: readonly string[] = action === 'RETURN' ? QUOTE_RETURN_REASONS : QUOTE_DECLINE_REASONS;
        if (code === null || !allowed.includes(code)) {
            throw badRequest('Choose a reason.', { reason: 'CRM_QUOTE_REASON_REQUIRED', field: 'reasonCode', allowed });
        }
        reasonCode = code;
    } else if (code !== null) {
        throw badRequest('This decision takes no reason code.', { reason: 'CRM_QUOTE_REASON_NOT_TAKEN', field: 'reasonCode' });
    }
    const note = quoteText(input.note, CRM_QUOTE_DECISION_NOTE_MAX, 'note');

    let acceptance: ParsedCommand['acceptance'] = null;
    if (action === 'ACCEPT') {
        const a = input.acceptance;
        if (!a) {
            throw badRequest('Record how and when the customer accepted.', { reason: 'CRM_QUOTE_ACCEPTANCE_REQUIRED', field: 'acceptance' });
        }
        if (!(QUOTE_ACCEPTANCE_METHODS as readonly string[]).includes(a.method)) {
            throw badRequest('That is not a way of accepting.', { reason: 'CRM_QUOTE_ACCEPTANCE_METHOD_INVALID', field: 'acceptance.method' });
        }
        const at = ISO_INSTANT.test(a.customerAcceptedAt ?? '') ? new Date(a.customerAcceptedAt) : null;
        if (!at || Number.isNaN(at.getTime())) {
            throw badRequest('Give the acceptance time as a date and time with its offset.', {
                reason: 'CRM_QUOTE_ACCEPTANCE_TIME_INVALID',
                field: 'acceptance.customerAcceptedAt',
            });
        }
        acceptance = {
            method: a.method,
            customerAcceptedAt: at,
            signatoryName: quoteText(a.signatoryName, CRM_QUOTE_SIGNATORY_MAX, 'acceptance.signatoryName'),
            reference: quoteText(a.reference, CRM_QUOTE_ACCEPTANCE_REFERENCE_MAX, 'acceptance.reference'),
        };
    } else if (input.acceptance) {
        throw badRequest('Only an acceptance carries an acceptance record.', { reason: 'CRM_QUOTE_ACCEPTANCE_NOT_TAKEN', field: 'acceptance' });
    }
    return { action, reasonCode, note, acceptance };
}

/** The command as asked, with who asked: a replay must match it exactly. */
function fingerprintOf(ctx: RequestContext, revisionId: string, input: DecideCrmQuoteRevisionInput, parsed: ParsedCommand): string {
    return sha256(canonicalJson({
        scope: 'decide',
        userId: ctx.userId ?? null,
        revisionId,
        action: parsed.action,
        expectedHash: input.expectedHash,
        reasonCode: parsed.reasonCode,
        note: parsed.note,
        acceptance: parsed.acceptance
            ? {
                method: parsed.acceptance.method,
                customerAcceptedAt: parsed.acceptance.customerAcceptedAt.toISOString(),
                signatoryName: parsed.acceptance.signatoryName,
                reference: parsed.acceptance.reference,
            }
            : null,
    }));
}

// ─── The command ────────────────────────────────────────────────────────────

export const revisionWithQuoteSelect = {
    ...quoteRevisionSelect,
    quote: { select: { id: true, quoteNumber: true, latestRevision: true, dealId: true } },
} as const;

export type RevisionWithQuote = Prisma.CrmQuoteRevisionGetPayload<{ select: typeof revisionWithQuoteSelect }>;

/** Read a revision with its quote, under the deal's visibility (404 otherwise). */
export async function readRevision(db: PrismaTx, ctx: RequestContext, revisionId: string): Promise<RevisionWithQuote> {
    const row = await db.crmQuoteRevision.findFirst({
        where: { id: revisionId, tenantId: ctx.tenantId, quote: { deal: visibleDealWhere(ctx) } },
        select: revisionWithQuoteSelect,
    });
    if (!row) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });
    return row;
}

export function viewOf(ctx: RequestContext, row: RevisionWithQuote, today: Date): CrmQuoteRevisionView {
    const { quote, ...revision } = row;
    return toRevisionView(ctx.tenantId, quote.quoteNumber, revision as QuoteRevisionRow, today);
}

async function resultOf(
    db: PrismaTx,
    ctx: RequestContext,
    revisionId: string,
    decision: DecisionRow,
): Promise<CrmQuoteDecisionResult> {
    const row = await readRevision(db, ctx, revisionId);
    const revision = viewOf(ctx, row, utcToday());
    return { revision, panel: await quoteDecisionPanelInTx(db, ctx, revision, row.quote), decision: toDecisionView(decision) };
}

/**
 * Write one decision, move the revision as it names, and record both. The
 * caller holds the quote row's lock and has made every check: the presentation
 * log (P06.3a) calls it for the PRESENT step its first entry takes.
 */
export async function applyDecision(
    db: PrismaTx,
    ctx: RequestContext,
    args: {
        row: RevisionWithQuote;
        deal: CrmDealRow;
        action: CrmQuoteDecisionAction;
        toStatus: CrmQuoteRevisionStatus;
        commandId: string;
        commandFingerprint: string;
        policy: Prisma.InputJsonObject | null;
        reasonCode: string | null;
        note: string | null;
        acceptance: ParsedCommand['acceptance'];
    },
): Promise<DecisionRow> {
    const { row, deal } = args;
    const last = await db.crmQuoteDecision.findFirst({
        where: { tenantId: ctx.tenantId, revisionId: row.id },
        orderBy: { decisionNumber: 'desc' },
        select: { decisionNumber: true },
    });
    const decision = await db.crmQuoteDecision.create({
        data: {
            tenantId: ctx.tenantId,
            quoteId: row.quote.id,
            revisionId: row.id,
            decisionNumber: (last?.decisionNumber ?? 0) + 1,
            action: args.action,
            fromStatus: row.status,
            toStatus: args.toStatus,
            contentHash: row.contentHash,
            ...(args.policy ? { policyJson: args.policy } : {}),
            reasonCode: args.reasonCode,
            decisionNote: args.note,
            acceptanceMethod: args.acceptance?.method ?? null,
            customerAcceptedAt: args.acceptance?.customerAcceptedAt ?? null,
            signatoryName: args.acceptance?.signatoryName ?? null,
            acceptanceReference: args.acceptance?.reference ?? null,
            actorUserId: ctx.userId ?? null,
            commandId: args.commandId,
            commandFingerprint: args.commandFingerprint,
        },
        select: decisionSelect,
    });
    const moved = await db.crmQuoteRevision.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: row.status },
        data: { status: args.toStatus, statusChangedAt: new Date() },
    });
    if (moved.count !== 1) throw internal('CRM quote revision moved under its lock');
    const facts = {
        quoteId: row.quote.id,
        dealId: deal.id,
        revisionId: row.id,
        revisionNumber: row.revisionNumber,
        decisionId: decision.id,
        decisionNumber: decision.decisionNumber,
        fromStatus: row.status,
        toStatus: args.toStatus,
        contentHash: row.contentHash,
    };
    await appendTimeline(db, ctx, { kind: TIMELINE_KIND[args.action], accountId: deal.accountId, data: facts });
    await logEvent(db, ctx, {
        action: AUDIT_ACTION[args.action],
        entityType: 'CrmQuoteRevision',
        entityId: row.id,
        details: `Quote ${args.action.toLowerCase()}`,
        detailsJson: {
            category: 'custom',
            event: AUDIT_ACTION[args.action].toLowerCase(),
            ...facts,
            ...(args.reasonCode ? { reasonCode: args.reasonCode } : {}),
            ...(args.acceptance ? { acceptanceMethod: args.acceptance.method } : {}),
        },
    });
    return decision;
}

type Outcome =
    | { kind: 'decided'; result: CrmQuoteDecisionResult; replayed: boolean }
    | { kind: 'expired'; revisionId: string };

/**
 * Decide one step of a revision. Answers the revision as it now stands, its
 * decision panel and the decision; `replayed` when the command had already
 * been applied.
 */
export async function decideCrmQuoteRevision(
    ctx: RequestContext,
    revisionId: string,
    input: DecideCrmQuoteRevisionInput,
): Promise<CrmQuoteDecisionResult & { replayed: boolean }> {
    await assertCrm(ctx, 'view', 'CrmQuoteRevision', revisionId);
    const parsed = parseCommand(input);
    if (SELLER_ACTIONS.has(parsed.action)) {
        await assertCrm(ctx, 'deals_manage', 'CrmQuoteRevision', revisionId);
    } else if (APPROVER_ACTIONS.has(parsed.action) && (ctx.apiKeyId || !ctx.userId || !holdsCrmKey(ctx, 'quotes_approve'))) {
        // The person and the key are refused before any lock; who wrote the
        // revision and owns the deal is asked again once both are read.
        await assertMayApproveQuote(ctx, { id: revisionId, createdByUserId: null }, { ownerUserId: null });
    }
    if (!isRecordId(revisionId)) throw notFound('Quote revision not found.', { reason: 'CRM_QUOTE_REVISION_NOT_FOUND' });
    const fingerprint = fingerprintOf(ctx, revisionId, input, parsed);

    const replayOf = async (db: PrismaTx, recorded: DecisionRow): Promise<Outcome> => {
        if (recorded.revisionId !== revisionId || recorded.actorUserId !== (ctx.userId ?? null) || recorded.commandFingerprint !== fingerprint) {
            throw new ConflictError('That command id was already used for another decision.', { reason: 'CRM_QUOTE_COMMAND_REUSED' });
        }
        return { kind: 'decided', result: await resultOf(db, ctx, revisionId, recorded), replayed: true };
    };
    const recordedCommand = (db: PrismaTx) => db.crmQuoteDecision.findFirst({
        where: { tenantId: ctx.tenantId, commandId: input.commandId },
        select: decisionSelect,
    });

    const outcome = await runInTenantContext(ctx, async (db): Promise<Outcome> => {
        const prior = await recordedCommand(db);
        if (prior) return replayOf(db, prior);

        const seen = await readRevision(db, ctx, revisionId);
        // The quote row is the decision's lock: a concurrent decision or
        // revision of this quote waits here, and every decision moves the
        // quote's version, so a seller repricing from a stale page reloads.
        await db.crmQuote.updateMany({
            where: { id: seen.quote.id, tenantId: ctx.tenantId },
            data: { version: { increment: 1 } },
        });
        const raced = await recordedCommand(db);
        if (raced) return replayOf(db, raced);
        const row = await readRevision(db, ctx, revisionId);
        const deal = await readVisibleDeal(db, ctx, row.quote.dealId);

        if (SELLER_ACTIONS.has(parsed.action)) await assertMayWorkDeal(ctx, deal);
        else await assertMayApproveQuote(ctx, row, deal);

        const today = utcToday();
        const view = viewOf(ctx, row, today);
        if (view.integrity !== 'VERIFIED') {
            throw new ConflictError('The revision’s stored content does not check out; write a new revision.', {
                reason: 'CRM_QUOTE_INTEGRITY',
                integrity: view.integrity,
            });
        }
        if (input.expectedHash !== row.contentHash) {
            throw new ConflictError('The revision is not the one you read.', {
                reason: 'CRM_QUOTE_HASH_CHANGED',
                contentHash: row.contentHash,
            });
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
            // Stamp it, commit the stamp, and refuse the decision afterwards.
            await applyDecision(db, ctx, {
                row,
                deal,
                action: 'EXPIRE',
                toStatus: 'EXPIRED',
                // `/` is outside every caller's key alphabet; a revision expires once.
                commandId: `expire/${row.id}`,
                commandFingerprint: 'expire',
                policy: null,
                reasonCode: null,
                note: null,
                acceptance: null,
            });
            return { kind: 'expired', revisionId: row.id };
        }
        const from = QUOTE_DECISION_FROM[parsed.action];
        if (row.status !== from) {
            throw new ConflictError('The revision is not at that step.', { reason: 'CRM_QUOTE_STATE', status: row.status, needs: from });
        }
        const stage = deal.stage.kind;
        if ((parsed.action === 'SUBMIT' || parsed.action === 'APPROVE' || parsed.action === 'PRESENT') && stage !== 'OPEN') {
            throw new ConflictError('A quote is submitted, approved and presented only while its deal is open.', { reason: 'CRM_QUOTE_DEAL_CLOSED' });
        }
        if (parsed.action === 'ACCEPT' && stage === 'LOST') {
            throw new ConflictError('A quote on a lost deal is not accepted.', { reason: 'CRM_QUOTE_DEAL_LOST' });
        }
        if ((parsed.action === 'PRESENT' || parsed.action === 'ACCEPT') && !CRM_QUOTE_PRESENTATION_ACTIVE) {
            throw new ConflictError('Presenting and accepting quotes is paused.', { reason: 'CRM_QUOTE_PRESENTATION_PAUSED' });
        }

        let toStatus: CrmQuoteRevisionStatus;
        let policy: Prisma.InputJsonObject | null = null;
        switch (parsed.action) {
            case 'SUBMIT': {
                const settings = await ensureQuoteSettingsInTx(db, ctx);
                const approval = approvalOf(view, settings);
                if (approval.required && deal.account.visibility === 'PRIVATE') {
                    throw new ConflictError('A quote that needs approval must be at an account the team can see.', {
                        reason: 'CRM_QUOTE_APPROVAL_NEEDS_TEAM_ACCOUNT',
                    });
                }
                toStatus = approval.required ? 'PENDING_APPROVAL' : 'APPROVED';
                policy = {
                    required: approval.required,
                    reasons: approval.reasons,
                    maxDiscountBp: view.maxDiscountBp,
                    approvalDiscountBp: approval.approvalDiscountBp,
                    customLineCount: view.customLineCount,
                    approvalForCustomLines: approval.approvalForCustomLines,
                };
                break;
            }
            case 'APPROVE':
                toStatus = 'APPROVED';
                break;
            case 'RETURN':
                toStatus = 'DRAFT';
                break;
            case 'PRESENT':
                toStatus = 'PRESENTED';
                break;
            case 'ACCEPT': {
                const refusal = acceptanceTimeRefusal(parsed.acceptance!.customerAcceptedAt, { createdAt: row.createdAt, validUntil: row.validUntil });
                if (refusal) {
                    throw badRequest('The customer accepts within the offer’s validity, and not later than now.', {
                        reason: 'CRM_QUOTE_ACCEPTANCE_TIME',
                        problem: refusal,
                        field: 'acceptance.customerAcceptedAt',
                    });
                }
                toStatus = 'ACCEPTED';
                break;
            }
            case 'DECLINE':
                toStatus = 'DECLINED';
                break;
        }

        const decision = await applyDecision(db, ctx, {
            row,
            deal,
            action: parsed.action,
            toStatus,
            commandId: input.commandId,
            commandFingerprint: fingerprint,
            policy,
            reasonCode: parsed.reasonCode,
            note: parsed.note,
            acceptance: parsed.acceptance,
        });
        return { kind: 'decided', result: await resultOf(db, ctx, revisionId, decision), replayed: false };
    });

    if (outcome.kind === 'expired') {
        throw new ConflictError('The offer’s last valid day has passed; write a new revision.', {
            reason: 'CRM_QUOTE_EXPIRED',
            revisionId: outcome.revisionId,
        });
    }
    return { ...outcome.result, replayed: outcome.replayed };
}
