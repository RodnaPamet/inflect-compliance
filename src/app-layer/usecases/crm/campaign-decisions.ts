/**
 * A campaign's decisions (Inflect Business P09.2): freezing its audience,
 * submitting it, withdrawing it, approving or returning it, cancelling and
 * archiving it, and what a reader sees of it.
 *
 * Freezing decides every candidate of the campaign's list and segment once,
 * exactly as an audience read does (`readAudienceDecisionsInTx`), and keeps
 * each with its decision (`CrmCampaignRecipient`, written once). The
 * audience's hash covers every kept row in order; an approval binds it with
 * the current revision's content hash. Nothing re-decides a frozen audience:
 * a person added to the list later is not in it, and dispatch (P09.2a2)
 * rechecks consent and suppressions for each eligible recipient when it
 * sends.
 *
 * Approval is a person holding `crm.campaigns_approve` who neither wrote the
 * current revision, froze the audience nor submitted it; a return carries a
 * code; a cancellation carries one too. The database holds every step and
 * the approval rule (trigger `crm_campaign_decision_guard`); this module is
 * the refusal that names why.
 *
 * Starting and resuming an approved campaign (P09.2a2) first read the sink
 * back (`reconcileMarketingSink`), and are refused while the workspace's
 * campaigns are held or sending is switched off; a start, a resume and a
 * cancellation of a campaign that was sending ask dispatch for its next
 * batch in the decision's own transaction (`appendCampaignDispatchInTx`).
 */
import type { CrmCampaignAudienceDecision, CrmCampaignDecisionKind, CrmCampaignStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { addressHintOf, CRM_AUDIENCE_EXCLUSIONS, parseSegmentRules, type CrmSegmentRules } from '@/lib/crm/marketing-audience';
import {
    campaignActions,
    campaignStepTo,
    campaignSubmitBlocker,
    CRM_CAMPAIGN_CANCEL_CODES,
    CRM_CAMPAIGN_PERSON_DECISIONS,
    CRM_CAMPAIGN_RETURN_CODES,
    isCampaignPreSend,
    isOwnCampaignWork,
    type CrmCampaignAction,
    type CrmCampaignPersonDecision,
    type CrmCampaignState,
} from '@/lib/crm/campaign-lifecycle';
import {
    assertCrmCampaignReader,
    assertCrmMarketer,
    assertMayApproveCampaign,
    assertMayCancelCampaign,
    isCrmCampaignApprover,
    isCrmMarketer,
    isRecordId,
} from './policy';
import { staleVersion } from './records';
import {
    campaignNotFound,
    campaignStepRefused,
    campaignViewOf,
    lockCampaignInTx,
    nextDecisionNumberInTx,
    readCampaignInTx,
    type CampaignRow,
    type CrmCampaignView,
} from './marketing-campaigns';
import { readAudienceDecisionsInTx } from './marketing-audience';
import {
    campaignCommandIdOf,
    campaignCommandReused,
    findCampaignCommandInTx,
    isSameCampaignCommand,
    readRevisionInTx,
    revisionViewOf,
    testSendViewOf,
    type CrmCampaignRevisionView,
    type CrmCampaignTestSendView,
} from './campaign-revisions';
import { campaignHashOf } from './marketing-sink';
import { CRM_CAMPAIGN_DISPATCH_ACTIVE } from '@/lib/crm/campaign-brake';
import {
    appendCampaignDispatchInTx,
    deliveryCountsInTx,
    isMarketingDispatchHeldInTx,
    reconcileMarketingSink,
    type CrmCampaignDeliveryCounts,
} from './campaign-dispatch';

export const CRM_CAMPAIGN_AUDIENCE_HASH_VERSION = 'crm-campaign-audience/1';
const RECIPIENT_WRITE_CHUNK = 1000;
export const CRM_CAMPAIGN_RECIPIENT_PAGE_SIZE = 50;

export interface CrmCampaignDecisionView {
    id: string;
    decisionNumber: number;
    kind: CrmCampaignDecisionKind;
    fromStatus: CrmCampaignStatus;
    toStatus: CrmCampaignStatus;
    revisionId: string | null;
    contentHash: string | null;
    audienceHash: string | null;
    decidedByUserId: string | null;
    decisionCode: string | null;
    decidedAt: string;
}

const decisionSelect = {
    id: true,
    decisionNumber: true,
    kind: true,
    fromStatus: true,
    toStatus: true,
    revisionId: true,
    contentHash: true,
    audienceHash: true,
    decidedByUserId: true,
    decisionCode: true,
    decidedAt: true,
} as const;

function decisionViewOf(row: {
    id: string;
    decisionNumber: number;
    kind: CrmCampaignDecisionKind;
    fromStatus: CrmCampaignStatus;
    toStatus: CrmCampaignStatus;
    revisionId: string | null;
    contentHash: string | null;
    audienceHash: string | null;
    decidedByUserId: string | null;
    decisionCode: string | null;
    decidedAt: Date;
}): CrmCampaignDecisionView {
    return { ...row, decidedAt: row.decidedAt.toISOString() };
}

export interface CrmCampaignDecisionResult {
    campaign: CrmCampaignView;
    decision: CrmCampaignDecisionView;
    replayed: boolean;
}

async function replayDecision(db: PrismaTx, ctx: RequestContext, campaign: CampaignRow, decisionId: string): Promise<CrmCampaignDecisionResult> {
    const decision = (await db.crmCampaignDecision.findFirst({ where: { tenantId: ctx.tenantId, id: decisionId }, select: decisionSelect }))!;
    return { campaign: campaignViewOf(campaign), decision: decisionViewOf(decision), replayed: true };
}

function archivedRefusal(): ConflictError {
    return new ConflictError('An archived campaign cannot be changed.', { reason: 'CRM_CAMPAIGN_ARCHIVED' });
}

// ─── Freezing the audience ──────────────────────────────────────────────

/** One kept candidate, as the audience hash reads it. */
export interface FrozenRecipientRow {
    position: number;
    subscriptionId: string;
    personId: string;
    language: string;
    decision: CrmCampaignAudienceDecision;
    contactHash: string | null;
}

/** A frozen audience's hash: the campaign, its list, segment and purpose, and every kept row in order. */
export function campaignAudienceHash(
    campaign: { id: string; listId: string; segmentId: string | null; purposeKey: string; channel: string },
    rows: readonly FrozenRecipientRow[],
): string {
    return campaignHashOf({
        version: CRM_CAMPAIGN_AUDIENCE_HASH_VERSION,
        campaignId: campaign.id,
        listId: campaign.listId,
        segmentId: campaign.segmentId,
        purposeKey: campaign.purposeKey,
        channel: campaign.channel,
        rows: rows.map((r) => [r.position, r.subscriptionId, r.personId, r.language, r.decision, r.contactHash]),
    });
}

/**
 * A marketer freezes a draft's audience: every candidate is decided now and
 * kept with its decision, and the campaign moves to READY. Final: a frozen
 * audience is never decided again. An audience with nobody eligible is not
 * frozen (409 `CRM_CAMPAIGN_AUDIENCE_EMPTY`).
 */
export async function freezeCrmCampaignAudience(
    ctx: RequestContext,
    campaignId: string,
    input: { expectedVersion: number; commandId: string },
): Promise<CrmCampaignDecisionResult> {
    await assertCrmMarketer(ctx, 'CrmCampaign', isRecordId(campaignId) ? campaignId : '-');
    const commandId = campaignCommandIdOf(input.commandId);
    const fingerprint = campaignHashOf({ scope: 'crm-campaign-freeze/1', campaignId, userId: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        const before = await lockCampaignInTx(db, ctx, campaignId);
        const recorded = await findCampaignCommandInTx(db, ctx, commandId);
        if (recorded) {
            if (!isSameCampaignCommand(recorded, 'DECISION', before.id, ctx, fingerprint)) throw campaignCommandReused();
            return replayDecision(db, ctx, before, recorded.id);
        }
        if (before.status === 'ARCHIVED') throw archivedRefusal();
        const to = campaignStepTo('FREEZE', before.status);
        if (to === null || before.audienceFrozenAt !== null) throw campaignStepRefused(before.status);
        if (before.version !== input.expectedVersion) throw staleVersion('CrmCampaign', before.version);

        const list = await db.crmMarketingList.findFirst({ where: { tenantId: ctx.tenantId, id: before.listId }, select: { status: true } });
        if (!list || list.status !== 'ACTIVE') {
            throw new ConflictError('That list was archived.', { reason: 'CRM_MARKETING_LIST_ARCHIVED' });
        }
        let rules: CrmSegmentRules | null = null;
        if (before.segmentId !== null) {
            const segment = await db.crmSegment.findFirst({
                where: { tenantId: ctx.tenantId, id: before.segmentId },
                select: { status: true, rulesJson: true },
            });
            if (!segment || segment.status !== 'ACTIVE') {
                throw new ConflictError('That segment was archived. Choose another or clear it.', { reason: 'CRM_SEGMENT_ARCHIVED' });
            }
            rules = parseSegmentRules(segment.rulesJson);
            if (!rules) {
                throw new ConflictError('This segment’s rules cannot be read. Save them again.', { reason: 'CRM_SEGMENT_RULES_UNREADABLE' });
            }
        }
        const decided = await readAudienceDecisionsInTx(db, ctx, {
            listId: before.listId,
            segmentId: before.segmentId,
            purposeKey: before.purposeKey,
            channel: before.channel,
            rules,
        });
        const rows: FrozenRecipientRow[] = decided.decisions.map((d, i) => ({
            position: i + 1,
            subscriptionId: d.candidate.subscriptionId,
            personId: d.candidate.personId,
            language: d.candidate.language,
            decision: d.reason,
            // A private person's and an address-less person's row keeps no address hash.
            contactHash: d.reason === 'RESTRICTED' || d.reason === 'NO_ADDRESS' ? null : d.candidate.emailHash,
        }));
        const eligibleCount = rows.filter((r) => r.decision === 'ELIGIBLE').length;
        if (eligibleCount === 0) {
            throw new ConflictError('Nobody in this audience may be written to. Nothing was frozen.', { reason: 'CRM_CAMPAIGN_AUDIENCE_EMPTY' });
        }
        const audienceHash = campaignAudienceHash(before, rows);
        for (let i = 0; i < rows.length; i += RECIPIENT_WRITE_CHUNK) {
            await db.crmCampaignRecipient.createMany({
                data: rows.slice(i, i + RECIPIENT_WRITE_CHUNK).map((r) => ({
                    tenantId: ctx.tenantId,
                    campaignId: before.id,
                    position: r.position,
                    personId: r.personId,
                    subscriptionId: r.subscriptionId,
                    language: r.language,
                    contactHash: r.contactHash,
                    decision: r.decision,
                })),
            });
        }
        const revision = before.currentRevisionId ? await readRevisionInTx(db, ctx, before.currentRevisionId) : null;
        const decision = await db.crmCampaignDecision.create({
            data: {
                tenantId: ctx.tenantId,
                campaignId: before.id,
                decisionNumber: await nextDecisionNumberInTx(db, ctx, before.id),
                kind: 'FREEZE',
                fromStatus: before.status,
                toStatus: to,
                revisionId: revision?.id ?? null,
                contentHash: revision?.contentHash ?? null,
                audienceHash,
                decidedByUserId: ctx.userId as string,
                commandId,
                commandFingerprint: fingerprint,
            },
            select: decisionSelect,
        });
        const moved = await db.crmCampaign.updateMany({
            where: { id: before.id, tenantId: ctx.tenantId, version: before.version },
            data: {
                status: to,
                audienceFrozenAt: new Date(),
                frozenByUserId: ctx.userId as string,
                audienceHash,
                recipientCount: rows.length,
                eligibleCount,
                outsideSegmentCount: decided.subscriptions - rows.length,
                version: { increment: 1 },
            },
        });
        if (moved.count !== 1) throw staleVersion('CrmCampaign', before.version);
        const after = (await readCampaignInTx(db, ctx, before.id))!;
        await logEvent(db, ctx, {
            action: 'CRM_CAMPAIGN_AUDIENCE_FROZEN',
            entityType: 'CrmCampaign',
            entityId: after.id,
            details: 'Campaign audience frozen',
            detailsJson: {
                category: 'custom',
                event: 'crm_campaign_audience_frozen',
                audienceHash,
                recipientCount: rows.length,
                eligibleCount,
                outsideSegmentCount: decided.subscriptions - rows.length,
            },
        });
        return { campaign: campaignViewOf(after), decision: decisionViewOf(decision), replayed: false };
    });
}

// ─── Decisions a person takes ───────────────────────────────────────────

const MARKETER_DECISIONS = new Set<CrmCampaignPersonDecision>(['SUBMIT', 'WITHDRAW', 'ARCHIVE']);
const APPROVER_DECISIONS = new Set<CrmCampaignPersonDecision>(['APPROVE', 'RETURN']);
/** The decisions that let dispatch send. */
const DISPATCH_DECISIONS = new Set<CrmCampaignPersonDecision>(['START', 'RESUME']);

export interface DecideCrmCampaignInput {
    kind: string;
    expectedVersion: number;
    commandId: string;
    code?: string | null;
}

function parseDecision(input: DecideCrmCampaignInput): { kind: CrmCampaignPersonDecision; code: string | null } {
    if (!(CRM_CAMPAIGN_PERSON_DECISIONS as readonly string[]).includes(input.kind)) {
        throw badRequest('That is not a campaign decision.', { reason: 'CRM_CAMPAIGN_DECISION_INVALID', field: 'kind' });
    }
    const kind = input.kind as CrmCampaignPersonDecision;
    const code = input.code ?? null;
    const allowed: readonly string[] | null = kind === 'RETURN' ? CRM_CAMPAIGN_RETURN_CODES : kind === 'CANCEL' ? CRM_CAMPAIGN_CANCEL_CODES : null;
    if (allowed === null) {
        if (code !== null) throw badRequest('This decision carries no code.', { reason: 'CRM_CAMPAIGN_CODE', field: 'code' });
        // A person's pause is always theirs; dispatch's own pauses carry their reason.
        return { kind, code: kind === 'PAUSE' ? 'BY_PERSON' : null };
    }
    if (code === null || !allowed.includes(code)) {
        throw badRequest('Choose why.', { reason: 'CRM_CAMPAIGN_CODE', field: 'code' });
    }
    return { kind, code };
}

/** Who last submitted the campaign, or null. */
async function latestSubmitterInTx(db: PrismaTx, ctx: RequestContext, campaignId: string): Promise<string | null> {
    const row = await db.crmCampaignDecision.findFirst({
        where: { tenantId: ctx.tenantId, campaignId, kind: 'SUBMIT' },
        orderBy: { decisionNumber: 'desc' },
        select: { decidedByUserId: true },
    });
    return row?.decidedByUserId ?? null;
}

/** The languages the revision was test-sent in. */
async function testSentLanguagesInTx(db: PrismaTx, ctx: RequestContext, campaignId: string, revisionId: string | null): Promise<string[]> {
    if (revisionId === null) return [];
    const rows = await db.crmCampaignTestSend.findMany({
        where: { tenantId: ctx.tenantId, campaignId, revisionId },
        distinct: ['language'],
        take: 2,
        select: { language: true },
    });
    return rows.map((r) => r.language).sort();
}

const SUBMIT_REFUSALS = {
    NOT_READY: null,
    NO_MESSAGE: { reason: 'CRM_CAMPAIGN_NO_MESSAGE', message: 'Write the campaign’s message first.' },
    AUDIENCE_EMPTY: { reason: 'CRM_CAMPAIGN_AUDIENCE_EMPTY', message: 'Nobody in this audience may be written to.' },
    TEST_SEND_REQUIRED: {
        reason: 'CRM_CAMPAIGN_TEST_SEND_REQUIRED',
        message: 'Send a test of the current message in Bulgarian and in English first.',
    },
} as const;

function dispatchStoppedRefusal(): ConflictError {
    return new ConflictError('Campaign sending is switched off. Nothing can start or resume now.', { reason: 'CRM_CAMPAIGN_DISPATCH_STOPPED' });
}

function dispatchHeldRefusal(): ConflictError {
    return new ConflictError(
        'Campaigns are held: CRM found the mail sink ahead of it, as after a restore. A sales manager releases them once CRM has read the sink back.',
        { reason: 'CRM_MARKETING_DISPATCH_HELD' },
    );
}

/**
 * A person decides one step of a campaign: a marketer submits, withdraws or
 * archives it; an approver approves or returns it; either starts, pauses,
 * resumes or cancels it. The body names the version read and one command id.
 */
export async function decideCrmCampaign(
    ctx: RequestContext,
    campaignId: string,
    input: DecideCrmCampaignInput,
): Promise<CrmCampaignDecisionResult> {
    const { kind, code } = parseDecision(input);
    const entityId = isRecordId(campaignId) ? campaignId : '-';
    if (MARKETER_DECISIONS.has(kind)) {
        await assertCrmMarketer(ctx, 'CrmCampaign', entityId);
    } else if (APPROVER_DECISIONS.has(kind)) {
        // The key and the person are asked before any lock; whose work the
        // campaign is, once it is read.
        await assertMayApproveCampaign(ctx, entityId, false);
    } else {
        await assertMayCancelCampaign(ctx, entityId);
    }
    const commandId = campaignCommandIdOf(input.commandId);
    const fingerprint = campaignHashOf({ scope: 'crm-campaign-decision/1', campaignId, userId: ctx.userId, kind, code });
    // Before anything may send, CRM reads the sink back: a stop CRM lost to a
    // restore is written back, and a restore found holds every campaign.
    if (DISPATCH_DECISIONS.has(kind) && CRM_CAMPAIGN_DISPATCH_ACTIVE) await reconcileMarketingSink(ctx);
    return runInTenantContext(ctx, async (db) => {
        const before = await lockCampaignInTx(db, ctx, campaignId);
        const recorded = await findCampaignCommandInTx(db, ctx, commandId);
        if (recorded) {
            if (!isSameCampaignCommand(recorded, 'DECISION', before.id, ctx, fingerprint)) throw campaignCommandReused();
            return replayDecision(db, ctx, before, recorded.id);
        }
        if (before.status === 'ARCHIVED') throw archivedRefusal();
        const to = campaignStepTo(kind, before.status);
        if (to === null) throw campaignStepRefused(before.status);
        if (before.version !== input.expectedVersion) throw staleVersion('CrmCampaign', before.version);
        if (DISPATCH_DECISIONS.has(kind)) {
            if (!CRM_CAMPAIGN_DISPATCH_ACTIVE) throw dispatchStoppedRefusal();
            if (await isMarketingDispatchHeldInTx(db, ctx.tenantId)) throw dispatchHeldRefusal();
        }

        const revision = before.currentRevisionId ? await readRevisionInTx(db, ctx, before.currentRevisionId) : null;
        if (APPROVER_DECISIONS.has(kind)) {
            const submittedByUserId = await latestSubmitterInTx(db, ctx, before.id);
            const ownWork = isOwnCampaignWork(
                { authorUserId: revision?.authorUserId ?? null, frozenByUserId: before.frozenByUserId, submittedByUserId },
                ctx.userId ?? null,
            );
            await assertMayApproveCampaign(ctx, before.id, ownWork);
        }
        if (kind === 'SUBMIT') {
            const blocker = campaignSubmitBlocker({
                status: before.status,
                hasRevision: revision !== null,
                eligibleCount: before.eligibleCount,
                testSentLanguages: await testSentLanguagesInTx(db, ctx, before.id, revision?.id ?? null),
            });
            const refusal = blocker === null ? null : SUBMIT_REFUSALS[blocker];
            if (blocker !== null) {
                if (refusal === null) throw campaignStepRefused(before.status);
                throw new ConflictError(refusal.message, { reason: refusal.reason });
            }
        }
        if ((kind === 'SUBMIT' || kind === 'APPROVE' || DISPATCH_DECISIONS.has(kind)) && revision?.formId) {
            const form = await db.crmIntakeForm.findFirst({ where: { tenantId: ctx.tenantId, id: revision.formId }, select: { status: true } });
            if (form?.status !== 'PUBLISHED') {
                throw new ConflictError('The form the message links is no longer published.', { reason: 'CRM_CAMPAIGN_FORM_NOT_PUBLISHED' });
            }
        }
        const decision = await db.crmCampaignDecision.create({
            data: {
                tenantId: ctx.tenantId,
                campaignId: before.id,
                decisionNumber: await nextDecisionNumberInTx(db, ctx, before.id),
                kind,
                fromStatus: before.status,
                toStatus: to,
                revisionId: revision?.id ?? null,
                contentHash: revision?.contentHash ?? null,
                audienceHash: before.audienceHash,
                decidedByUserId: ctx.userId as string,
                decisionCode: code,
                commandId,
                commandFingerprint: fingerprint,
            },
            select: decisionSelect,
        });
        const moved = await db.crmCampaign.updateMany({
            where: { id: before.id, tenantId: ctx.tenantId, version: before.version },
            data: {
                status: to,
                ...(kind === 'APPROVE' ? { approvedRevisionId: revision?.id ?? null } : {}),
                version: { increment: 1 },
            },
        });
        if (moved.count !== 1) throw staleVersion('CrmCampaign', before.version);
        // Dispatch sends from a start or a resume, and settles what a cancelled send left claimed.
        if (DISPATCH_DECISIONS.has(kind) || (kind === 'CANCEL' && (before.status === 'SENDING' || before.status === 'PAUSED'))) {
            await appendCampaignDispatchInTx(db, ctx, before.id);
        }
        const after = (await readCampaignInTx(db, ctx, before.id))!;
        await logEvent(db, ctx, {
            action: 'CRM_CAMPAIGN_DECIDED',
            entityType: 'CrmCampaign',
            entityId: after.id,
            details: 'Campaign decision recorded',
            detailsJson: {
                category: 'custom',
                event: 'crm_campaign_decided',
                kind,
                fromStatus: before.status,
                toStatus: to,
                decisionCode: code,
                revisionId: revision?.id ?? null,
                contentHash: revision?.contentHash ?? null,
                audienceHash: before.audienceHash,
            },
        });
        return { campaign: campaignViewOf(after), decision: decisionViewOf(decision), replayed: false };
    });
}

// ─── Reading a campaign ─────────────────────────────────────────────────

export interface CrmCampaignAudienceFreeze {
    frozenAt: string;
    frozenByUserId: string;
    audienceHash: string;
    recipientCount: number;
    eligibleCount: number;
    outsideSegmentCount: number;
    excluded: Array<{ reason: (typeof CRM_AUDIENCE_EXCLUSIONS)[number]; count: number }>;
    eligibleByLanguage: { bg: number; en: number };
}

export interface CrmCampaignRevisionSummary {
    id: string;
    revisionNumber: number;
    contentHash: string;
    authorUserId: string;
    createdAt: string;
}

export interface CrmCampaignDetail {
    campaign: CrmCampaignView;
    /** The current message in full, or null before one is written. */
    revision: CrmCampaignRevisionView | null;
    revisions: CrmCampaignRevisionSummary[];
    decisions: CrmCampaignDecisionView[];
    /** The current revision's test sends, newest first. */
    testSends: CrmCampaignTestSendView[];
    audience: CrmCampaignAudienceFreeze | null;
    /** Why the campaign cannot be submitted now, or null. */
    submitBlocker: ReturnType<typeof campaignSubmitBlocker>;
    /** Who wrote the message, froze the audience and last submitted it. */
    parties: { authorUserId: string | null; frozenByUserId: string | null; submittedByUserId: string | null };
    /** How the campaign's deliveries stand, once sending has started; null before. */
    deliveries: CrmCampaignDeliveryCounts | null;
    /** Whether the workspace's campaigns are held, and whether sending is switched off. */
    dispatch: { held: boolean; stopped: boolean };
    can: Record<CrmCampaignAction, boolean>;
}

/** A campaign with its message, history, test sends, frozen audience and what the reader may do. */
export async function getCrmCampaignDetail(ctx: RequestContext, campaignId: string): Promise<CrmCampaignDetail> {
    await assertCrmCampaignReader(ctx, isRecordId(campaignId) ? campaignId : '-');
    return runInTenantContext(ctx, async (db) => {
        const campaign = await readCampaignInTx(db, ctx, campaignId);
        if (!campaign) throw campaignNotFound();
        const revision = campaign.currentRevisionId ? await readRevisionInTx(db, ctx, campaign.currentRevisionId) : null;
        const revisions = await db.crmCampaignRevision.findMany({
            where: { tenantId: ctx.tenantId, campaignId: campaign.id },
            orderBy: { revisionNumber: 'desc' },
            take: 100,
            select: { id: true, revisionNumber: true, contentHash: true, authorUserId: true, createdAt: true },
        });
        const decisions = await db.crmCampaignDecision.findMany({
            where: { tenantId: ctx.tenantId, campaignId: campaign.id },
            orderBy: { decisionNumber: 'desc' },
            take: 200,
            select: decisionSelect,
        });
        const testSends = revision
            ? await db.crmCampaignTestSend.findMany({
                  where: { tenantId: ctx.tenantId, campaignId: campaign.id, revisionId: revision.id },
                  orderBy: [{ sentAt: 'desc' }, { id: 'desc' }],
                  take: 50,
                  select: { id: true, revisionId: true, language: true, requestedByUserId: true, sinkMessageId: true, renderedHash: true, sentAt: true },
              })
            : [];
        let audience: CrmCampaignAudienceFreeze | null = null;
        if (campaign.audienceFrozenAt !== null) {
            const byDecision = await db.crmCampaignRecipient.groupBy({
                by: ['decision', 'language'],
                where: { tenantId: ctx.tenantId, campaignId: campaign.id },
                orderBy: [{ decision: 'asc' }, { language: 'asc' }],
                _count: { _all: true },
            });
            const countOf = (decision: string) => byDecision.filter((g) => g.decision === decision).reduce((n, g) => n + g._count._all, 0);
            const eligibleIn = (language: string) =>
                byDecision.filter((g) => g.decision === 'ELIGIBLE' && g.language === language).reduce((n, g) => n + g._count._all, 0);
            audience = {
                frozenAt: campaign.audienceFrozenAt.toISOString(),
                frozenByUserId: campaign.frozenByUserId as string,
                audienceHash: campaign.audienceHash as string,
                recipientCount: campaign.recipientCount as number,
                eligibleCount: campaign.eligibleCount as number,
                outsideSegmentCount: campaign.outsideSegmentCount as number,
                excluded: CRM_AUDIENCE_EXCLUSIONS.map((reason) => ({ reason, count: countOf(reason) })),
                eligibleByLanguage: { bg: eligibleIn('bg'), en: eligibleIn('en') },
            };
        }
        const submittedByUserId = decisions.find((d) => d.kind === 'SUBMIT')?.decidedByUserId ?? null;
        const testSentLanguages = [...new Set(testSends.map((t) => t.language))].sort();
        const dispatch = { held: await isMarketingDispatchHeldInTx(db, ctx.tenantId), stopped: !CRM_CAMPAIGN_DISPATCH_ACTIVE };
        const deliveries = isCampaignPreSend(campaign.status) ? null : await deliveryCountsInTx(db, ctx.tenantId, campaign.id);
        const state: CrmCampaignState = {
            status: campaign.status,
            frozen: campaign.audienceFrozenAt !== null,
            eligibleCount: campaign.eligibleCount,
            hasRevision: revision !== null,
            testSentLanguages,
            authorUserId: revision?.authorUserId ?? null,
            frozenByUserId: campaign.frozenByUserId,
            submittedByUserId,
            dispatchHeld: dispatch.held,
            dispatchStopped: dispatch.stopped,
        };
        return {
            campaign: campaignViewOf(campaign),
            revision: revision ? revisionViewOf(revision) : null,
            revisions: revisions.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
            decisions: decisions.map(decisionViewOf),
            testSends: testSends.map(testSendViewOf),
            audience,
            submitBlocker: campaign.status === 'READY' ? campaignSubmitBlocker(state) : null,
            parties: { authorUserId: state.authorUserId, frozenByUserId: state.frozenByUserId, submittedByUserId },
            deliveries,
            dispatch,
            can: campaignActions(state, {
                userId: ctx.userId ?? null,
                isMarketer: isCrmMarketer(ctx),
                isApprover: isCrmCampaignApprover(ctx),
            }),
        };
    });
}

export interface CrmCampaignRecipientRow {
    position: number;
    personId: string;
    /** Null when the person has since been made private. */
    fullName: string | null;
    addressHint: string | null;
    language: string;
}

/**
 * The eligible people of a campaign's frozen audience, a page at a time, in
 * the order they were decided: a name and the first letter and domain of the
 * address. An excluded person is only counted (the detail's `audience`), and
 * a person made private since the freeze is not named.
 */
export async function listCrmCampaignRecipients(
    ctx: RequestContext,
    campaignId: string,
    query: { cursor?: string } = {},
): Promise<{ rows: CrmCampaignRecipientRow[]; nextCursor: string | null }> {
    await assertCrmCampaignReader(ctx, isRecordId(campaignId) ? campaignId : '-');
    if (query.cursor !== undefined && !/^\d{1,5}$/.test(query.cursor)) {
        throw badRequest('That page does not exist.', { reason: 'CRM_FIELD_INVALID', field: 'cursor' });
    }
    const after = query.cursor === undefined ? 0 : Number(query.cursor);
    return runInTenantContext(ctx, async (db) => {
        const campaign = await readCampaignInTx(db, ctx, campaignId);
        if (!campaign) throw campaignNotFound();
        if (campaign.audienceFrozenAt === null) {
            throw new ConflictError('The campaign’s audience is not frozen yet.', { reason: 'CRM_CAMPAIGN_NOT_FROZEN' });
        }
        const rows = await db.crmCampaignRecipient.findMany({
            where: { tenantId: ctx.tenantId, campaignId: campaign.id, decision: 'ELIGIBLE', position: { gt: after } },
            orderBy: { position: 'asc' },
            take: CRM_CAMPAIGN_RECIPIENT_PAGE_SIZE + 1,
            select: { position: true, personId: true, language: true },
        });
        const page = rows.slice(0, CRM_CAMPAIGN_RECIPIENT_PAGE_SIZE);
        const people = page.length
            ? await db.crmPerson.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: page.map((r) => r.personId) }, visibility: 'TEAM' },
                  take: page.length,
                  select: { id: true, fullName: true, emailAddress: true },
              })
            : [];
        const byId = new Map(people.map((p) => [p.id, p]));
        return {
            rows: page.map((r) => {
                const person = byId.get(r.personId);
                return {
                    position: r.position,
                    personId: r.personId,
                    fullName: person?.fullName ?? null,
                    addressHint: person ? addressHintOf(person.emailAddress) : null,
                    language: r.language,
                };
            }),
            nextCursor: rows.length > CRM_CAMPAIGN_RECIPIENT_PAGE_SIZE ? String(page[page.length - 1].position) : null,
        };
    });
}
