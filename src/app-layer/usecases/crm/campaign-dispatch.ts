/**
 * Sending an approved campaign (Inflect Business P09.2a2), to the simulated
 * marketing sink only (U06's fallback: no provider, external delivery off).
 *
 * A person starts, pauses or resumes a campaign (`campaign-decisions.ts`);
 * each start, resume and cancellation appends one `crm-campaign-dispatch`
 * outbox event, and the job (`runCrmCampaignDispatch`) sends one batch and
 * appends the next event until every eligible recipient is settled, when it
 * records COMPLETE itself.
 *
 * A batch first hands the sink every e-mail stop, lift, withdrawal and grant
 * it does not hold (`pushOwedOptOuts`, P09.H: a push held back or paused
 * while the workspace did not hold CRM, lost, or still waiting), so the
 * sink's own record is current before anything is sent; while more are owed
 * than one run pushes, nothing is sent. Then it reads the sink back (`reconcileMarketingSink`): the sink's
 * own record of opt-outs, and the messages it accepted. A stop the sink holds
 * and CRM does not, a message CRM has no delivery for, or CRM's read-back
 * standing behind what the sink says it acknowledged, means CRM was restored
 * from an older backup: the stop is written back (same id, source
 * PROVIDER_RECORD), the message is recorded as a reconciled delivery, and
 * every campaign of the workspace is HELD until a person holding
 * `crm.team_manage` releases it. CRM.md: "After a restore hold all external
 * dispatch until provider references and suppression state are reconciled."
 * Then it records what the sink reported about the messages it accepted
 * (`ingestMarketingSinkEvents`, P09.3a), so a bounce, a complaint or an
 * unsubscribe is in force before the batch is claimed.
 *
 * Each delivery is a claim (`CrmCampaignDelivery`, one per recipient, keyed
 * by campaign, recipient and revision), settled in one transaction that
 * holds the campaign shared (a cancellation or a pause waits for it, and it
 * for them), asks the sink whether it already holds the key (a restored
 * claim is never sent twice), asks CRM again under the address's lock
 * (`recheckDelivery`: the person, the address, the list, the latest
 * suppression, the deciding consent), and only then hands the message to the
 * sink, which refuses an address its own record stops.
 *
 * The simulated sink lives in this database, so its call sits inside the
 * delivery's transaction. A real provider is called outside one, with an
 * outcome that can be unknown, as CRM's mail replies are (P08.2a2): that is
 * the step that connects one, not this one.
 */
import type { CrmCampaignDeliveryStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { appendModuleEvent, consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { CRM_CAMPAIGN_DISPATCH_ACTIVE } from '@/lib/crm/campaign-brake';
import { recheckDelivery, type CrmCampaignDeliverySkipCode, type CrmCampaignDeliveryRefusalCode } from '@/lib/crm/campaign-delivery';
import type { CrmCampaignPauseCode } from '@/lib/crm/campaign-lifecycle';
import { firstNameOf, renderCampaignMessage, unsubscribeLinkFor, type CrmCampaignLanguage } from '@/lib/crm/campaign-template';
import { crmGate, holdsCrmKey, isRecordId, recordDenial, assertCrmCampaignReader } from './policy';
import { staleVersion } from './records';
import { lockCampaignInTx, nextDecisionNumberInTx, readCampaignInTx, type CampaignRow } from './marketing-campaigns';
import { readDecidingConsentByHash, readLatestSuppressionByHash } from './marketing-audience';
import { lockSuppressionAddressInTx } from './marketing-suppressions';
import { readRevisionInTx, textsOf } from './campaign-revisions';
import { CRM_SINK_EVENT_RUN_MAX, ingestMarketingSinkEvents } from './campaign-outcomes';
import { CRM_OWED_PUSH_RUN_MAX, pushOwedOptOuts } from './marketing-optout-push';
import {
    acknowledgeSinkInTx,
    campaignHashOf,
    findSinkMessageByKeyInTx,
    isSinkStopInForceInTx,
    lockSinkAccountInTx,
    readSinkAccountInTx,
    readSinkEntriesAfterInTx,
    readUnmatchedSinkMessagesInTx,
    submitCampaignMessageToSinkInTx,
    type CrmSinkEntryInput,
    type CrmSinkMessageRow,
} from './marketing-sink';

export const CRM_CAMPAIGN_DISPATCH_JOB = 'crm-campaign-dispatch';

/** How many deliveries one run settles. */
export const CRM_CAMPAIGN_DISPATCH_BATCH = 50;

/** How many of the sink's entries a reconciliation reads at a time. */
const SINK_ENTRY_PAGE = 500;

/** How many unmatched sink messages a reconciliation reads at once. */
const UNMATCHED_MESSAGE_READ = 500;

export const CRM_MARKETING_HOLD_CODES = ['RESTORE_SUSPECTED'] as const;
export type CrmMarketingHoldCode = (typeof CRM_MARKETING_HOLD_CODES)[number];

/** A campaign delivery's key: one per workspace, campaign, recipient and revision. */
export function campaignDeliveryKey(tenantId: string, campaignId: string, recipientId: string, revisionId: string): string {
    return campaignHashOf({ key: 'crm-campaign-delivery/1', tenantId, campaignId, recipientId, revisionId });
}

/** Ask for a campaign's next batch, in the transaction that started, resumed or cancelled it. */
export async function appendCampaignDispatchInTx(db: PrismaTx, ctx: RequestContext, campaignId: string): Promise<void> {
    await appendModuleEvent(db, ctx, {
        owner: 'CRM',
        jobName: CRM_CAMPAIGN_DISPATCH_JOB,
        entityType: 'CrmCampaign',
        entityId: campaignId,
    });
}

// ─── The workspace's read-back of the sink, and its hold ────────────────

interface DispatchStateRow {
    feedCursor: number;
    holdCode: string | null;
    heldAt: Date | null;
    releasedAt: Date | null;
    releasedByUserId: string | null;
    lastSyncedAt: Date | null;
    version: number;
}

const dispatchStateSelect = {
    feedCursor: true,
    holdCode: true,
    heldAt: true,
    releasedAt: true,
    releasedByUserId: true,
    lastSyncedAt: true,
    version: true,
} as const;

/** Lock the workspace's dispatch state for the rest of the transaction, making it first. */
async function lockDispatchStateInTx(db: PrismaTx, tenantId: string): Promise<DispatchStateRow> {
    await db.crmMarketingDispatchState.createMany({ data: [{ tenantId }], skipDuplicates: true });
    await db.$queryRawUnsafe('SELECT "id" FROM "CrmMarketingDispatchState" WHERE "tenantId" = $1 FOR UPDATE', tenantId);
    return (await db.crmMarketingDispatchState.findFirst({ where: { tenantId }, select: dispatchStateSelect }))!;
}

/** Whether the workspace's campaigns are held, read in the caller's transaction. */
export async function isMarketingDispatchHeldInTx(db: PrismaTx, tenantId: string): Promise<boolean> {
    const row = await db.crmMarketingDispatchState.findFirst({ where: { tenantId }, select: { holdCode: true } });
    return row?.holdCode != null;
}

export interface CrmMarketingReconcileResult {
    /** Whether CRM was found behind the sink: a restore from an older backup. */
    restoreFound: boolean;
    /** Stops the sink held and CRM did not, written back. */
    replayedStops: number;
    /** Lifts and grants the sink held and CRM did not; never written back. */
    missingLiftsOrGrants: number;
    /** Messages the sink accepted that CRM had no delivery for, recorded as reconciled deliveries. */
    matchedMessages: number;
    /** Messages the sink accepted that match no recipient CRM holds; reported, never sent again. */
    unknownMessages: number;
    held: boolean;
    feedCursor: number;
    sinkHead: number;
}

type ReplayOutcome = 'PRESENT' | 'REPLAYED' | 'ALREADY_STOPPED' | 'NOT_IN_FORCE' | 'NOT_A_STOP';

/**
 * One entry of the sink's record, against CRM's facts. A fact CRM still
 * holds is PRESENT. A stop CRM lost is written back under its own id when it
 * is still in force at the sink, as a PROVIDER_RECORD fact; a lift or a grant
 * CRM lost is not: only a person lifts a stop, and only a form grants.
 */
async function replayEntryInTx(db: PrismaTx, tenantId: string, entry: CrmSinkEntryInput & { sequence: number }): Promise<ReplayOutcome> {
    if (entry.originKind === 'CrmSuppression') {
        const present = await db.crmSuppression.findFirst({ where: { tenantId, id: entry.originFactId }, select: { id: true } });
        if (present) return 'PRESENT';
        if (entry.kind !== 'SUPPRESSED' || entry.originCode === null || entry.addressHint === null) return 'NOT_A_STOP';
        if (!(await isSinkStopInForceInTx(db, tenantId, entry))) return 'NOT_IN_FORCE';
        await lockSuppressionAddressInTx(db, tenantId, 'EMAIL', entry.contactHash);
        const latest = (await readLatestSuppressionByHash(db, tenantId, 'EMAIL', [entry.contactHash])).get(entry.contactHash);
        if (latest?.kind === 'SUPPRESSED') return 'ALREADY_STOPPED';
        await db.crmSuppression.create({
            data: {
                id: entry.originFactId,
                tenantId,
                channel: 'EMAIL',
                contactHash: entry.contactHash,
                addressHint: entry.addressHint,
                kind: 'SUPPRESSED',
                source: 'PROVIDER_RECORD',
                suppressionCode: entry.originCode,
                recordedByUserId: null,
            },
            select: { id: true },
        });
        return 'REPLAYED';
    }
    const present = await db.crmConsentEvent.findFirst({ where: { tenantId, id: entry.originFactId }, select: { id: true } });
    if (present) return 'PRESENT';
    if (entry.kind !== 'WITHDRAWN' || entry.originCode === null || entry.purposeKey === null) return 'NOT_A_STOP';
    if (!(await isSinkStopInForceInTx(db, tenantId, entry))) return 'NOT_IN_FORCE';
    await db.crmConsentEvent.create({
        data: {
            id: entry.originFactId,
            tenantId,
            channel: 'EMAIL',
            contactHash: entry.contactHash,
            purposeKey: entry.purposeKey,
            kind: 'WITHDRAWN',
            source: 'PROVIDER_RECORD',
            withdrawalCode: entry.originCode,
            occurredAt: entry.originOccurredAt,
        },
        select: { id: true },
    });
    return 'REPLAYED';
}

/** Replay a page of the sink's record; how many were stops written back, and how many lifts or grants CRM lacks. */
async function replayPageInTx(
    db: PrismaTx,
    tenantId: string,
    page: ReadonlyArray<CrmSinkEntryInput & { sequence: number }>,
): Promise<{ replayed: number; missing: number }> {
    let replayed = 0;
    let missing = 0;
    for (const entry of page) {
        const outcome = await replayEntryInTx(db, tenantId, entry);
        if (outcome === 'REPLAYED') replayed++;
        else if (outcome !== 'PRESENT') missing++;
    }
    return { replayed, missing };
}

/**
 * Record, as reconciled deliveries, the sink's messages CRM has no delivery
 * for. A message matches only an eligible recipient of its campaign, frozen
 * with its address and language, under the campaign's approved revision,
 * whose delivery key is the message's: anything else is unknown, reported,
 * and never sent again (the sink keeps its key).
 */
async function matchUnmatchedMessagesInTx(db: PrismaTx, tenantId: string, messages: readonly CrmSinkMessageRow[]): Promise<{ matched: number; unknown: number }> {
    if (messages.length === 0) return { matched: 0, unknown: 0 };
    const campaignIds = [...new Set(messages.map((m) => m.campaignId))];
    const hashes = [...new Set(messages.map((m) => m.contactHash as string))];
    const campaigns = await db.crmCampaign.findMany({
        where: { tenantId, id: { in: campaignIds } },
        take: campaignIds.length,
        select: { id: true, approvedRevisionId: true },
    });
    const recipients = await db.crmCampaignRecipient.findMany({
        where: { tenantId, campaignId: { in: campaignIds }, contactHash: { in: hashes }, decision: 'ELIGIBLE', delivery: { is: null } },
        take: messages.length * 4,
        select: { id: true, campaignId: true, language: true, contactHash: true },
    });
    const approvedOf = new Map(campaigns.map((c) => [c.id, c.approvedRevisionId]));
    let matched = 0;
    let unknown = 0;
    const rows = [];
    const taken = new Set<string>();
    for (const message of messages) {
        const recipient = recipients.find(
            (r) =>
                !taken.has(r.id) &&
                r.campaignId === message.campaignId &&
                r.contactHash === message.contactHash &&
                r.language === message.language &&
                approvedOf.get(r.campaignId) === message.revisionId &&
                campaignDeliveryKey(tenantId, r.campaignId, r.id, message.revisionId) === message.deliveryKey,
        );
        if (!recipient) {
            unknown++;
            continue;
        }
        taken.add(recipient.id);
        matched++;
        rows.push({
            tenantId,
            campaignId: message.campaignId,
            recipientId: recipient.id,
            revisionId: message.revisionId,
            deliveryKey: message.deliveryKey,
            language: message.language,
            contactHash: message.contactHash as string,
            status: 'ACCEPTED' as CrmCampaignDeliveryStatus,
            sinkMessageId: message.id,
            reconciled: true,
            claimedAt: message.acceptedAt,
            settledAt: new Date(),
        });
    }
    if (rows.length > 0) await db.crmCampaignDelivery.createMany({ data: rows, skipDuplicates: true });
    return { matched, unknown };
}

async function reconcileMarketingSinkInTx(db: PrismaTx, ctx: RequestContext): Promise<CrmMarketingReconcileResult> {
    const tenantId = ctx.tenantId;
    const state = await lockDispatchStateInTx(db, tenantId);
    const account = await lockSinkAccountInTx(db, tenantId);
    // CRM's read-back stands behind what the sink knows CRM read: CRM is older than it was.
    let restoreFound = state.feedCursor < account.ackedSequence;
    let cursor = state.feedCursor;
    let replayedStops = 0;
    let missingLiftsOrGrants = 0;
    while (cursor < account.headSequence) {
        const page = await readSinkEntriesAfterInTx(db, tenantId, cursor, SINK_ENTRY_PAGE);
        if (page.length === 0) break;
        const { replayed, missing } = await replayPageInTx(db, tenantId, page);
        replayedStops += replayed;
        missingLiftsOrGrants += missing;
        cursor = page[page.length - 1].sequence;
    }
    if (replayedStops > 0 || missingLiftsOrGrants > 0) restoreFound = true;
    const { matched, unknown } = await matchUnmatchedMessagesInTx(db, tenantId, await readUnmatchedSinkMessagesInTx(db, tenantId, UNMATCHED_MESSAGE_READ));
    if (matched > 0) restoreFound = true;
    await acknowledgeSinkInTx(db, tenantId, cursor);
    const holdNow = restoreFound && state.holdCode === null;
    await db.crmMarketingDispatchState.updateMany({
        where: { tenantId, version: state.version },
        data: {
            feedCursor: Math.max(cursor, state.feedCursor),
            lastSyncedAt: new Date(),
            ...(holdNow ? { holdCode: 'RESTORE_SUSPECTED', heldAt: new Date() } : {}),
            version: { increment: 1 },
        },
    });
    const held = state.holdCode !== null || holdNow;
    if (restoreFound || unknown > 0) {
        await logEvent(db, ctx, {
            action: holdNow ? 'CRM_MARKETING_DISPATCH_HELD' : 'CRM_MARKETING_SINK_RECONCILED',
            entityType: 'CrmMarketingDispatchState',
            entityId: tenantId,
            details: holdNow ? 'Campaign dispatch held: CRM was found behind the sink' : 'CRM read the sink back',
            detailsJson: {
                category: 'custom',
                event: holdNow ? 'crm_marketing_dispatch_held' : 'crm_marketing_sink_reconciled',
                restoreFound,
                replayedStops,
                missingLiftsOrGrants,
                matchedMessages: matched,
                unknownMessages: unknown,
                feedCursor: cursor,
                sinkHead: account.headSequence,
            },
        });
    }
    return {
        restoreFound,
        replayedStops,
        missingLiftsOrGrants,
        matchedMessages: matched,
        unknownMessages: unknown,
        held,
        feedCursor: Math.max(cursor, state.feedCursor),
        sinkHead: account.headSequence,
    };
}

/**
 * Read the sink back, in a transaction of its own: write back the stops CRM
 * lost, record the messages CRM forgot it sent, and hold every campaign when
 * CRM was found behind the sink.
 */
export async function reconcileMarketingSink(ctx: RequestContext): Promise<CrmMarketingReconcileResult> {
    return runInTenantContext(ctx, (db) => reconcileMarketingSinkInTx(db, ctx));
}

export interface CrmMarketingDispatchStateView {
    held: boolean;
    holdCode: CrmMarketingHoldCode | null;
    heldAt: string | null;
    releasedAt: string | null;
    releasedByUserId: string | null;
    lastSyncedAt: string | null;
    feedCursor: number;
    sinkHead: number;
    /** Null before the workspace's first reconciliation. */
    version: number | null;
    /** Whether the caller may release a hold. */
    canRelease: boolean;
}

function stateViewOf(row: DispatchStateRow | null, sinkHead: number, canRelease: boolean): CrmMarketingDispatchStateView {
    return {
        held: row?.holdCode != null,
        holdCode: (row?.holdCode as CrmMarketingHoldCode | null | undefined) ?? null,
        heldAt: row?.heldAt?.toISOString() ?? null,
        releasedAt: row?.releasedAt?.toISOString() ?? null,
        releasedByUserId: row?.releasedByUserId ?? null,
        lastSyncedAt: row?.lastSyncedAt?.toISOString() ?? null,
        feedCursor: row?.feedCursor ?? 0,
        sinkHead,
        version: row?.version ?? null,
        canRelease: canRelease && row?.holdCode != null,
    };
}

const notHeld = () => new ConflictError('Campaigns are not held.', { reason: 'CRM_MARKETING_NOT_HELD' });

/** Whether the caller may release a hold: a person holding `crm.team_manage`. */
export function mayReleaseMarketingHold(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !!ctx.userId && holdsCrmKey(ctx, 'team_manage');
}

/**
 * Whether the workspace's campaigns are held, as a marketer or an approver
 * reads it, and as a sales manager reads it to release a hold: the release
 * names the version read here.
 */
export async function readCrmMarketingDispatchState(ctx: RequestContext): Promise<CrmMarketingDispatchStateView> {
    if (mayReleaseMarketingHold(ctx)) await crmGate(ctx);
    else await assertCrmCampaignReader(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await db.crmMarketingDispatchState.findFirst({ where: { tenantId: ctx.tenantId }, select: dispatchStateSelect });
        const account = await readSinkAccountInTx(db, ctx.tenantId);
        return stateViewOf(row, account.headSequence, mayReleaseMarketingHold(ctx));
    });
}

/**
 * A sales manager releases the workspace's hold, after CRM has read the
 * whole of the sink back. The version named is the one the person read,
 * checked before the sink is read again (that read moves the version
 * itself); the release then applies only to the same hold, set at the same
 * moment, and not while the read-back is incomplete (409
 * `CRM_MARKETING_HOLD_UNRECONCILED`). Releasing sends nothing: each held
 * campaign was paused, and a person resumes it.
 */
export async function releaseCrmMarketingDispatchHold(
    ctx: RequestContext,
    input: { expectedVersion: number },
): Promise<CrmMarketingDispatchStateView> {
    await crmGate(ctx);
    if (!mayReleaseMarketingHold(ctx)) {
        const reason = ctx.apiKeyId || !ctx.userId ? 'CRM_MARKETING_NEEDS_A_PERSON' : 'CRM_TEAM_MANAGE_REQUIRED';
        await recordDenial(ctx, 'CrmMarketingDispatchState', ctx.tenantId, reason);
        if (reason === 'CRM_MARKETING_NEEDS_A_PERSON') throw forbidden('A hold is released by a person, not a key.', { reason });
        throw forbidden('You do not have permission to do this in CRM.', { reason });
    }
    const seen = await runInTenantContext(ctx, (db) =>
        db.crmMarketingDispatchState.findFirst({ where: { tenantId: ctx.tenantId }, select: dispatchStateSelect }),
    );
    if (!seen || seen.holdCode === null) throw notHeld();
    if (seen.version !== input.expectedVersion) throw staleVersion('CrmMarketingDispatchState', seen.version);
    await reconcileMarketingSink(ctx);
    return runInTenantContext(ctx, async (db) => {
        const state = await lockDispatchStateInTx(db, ctx.tenantId);
        if (state.holdCode === null) throw notHeld();
        if (state.heldAt?.getTime() !== seen.heldAt?.getTime()) throw staleVersion('CrmMarketingDispatchState', state.version);
        const account = await readSinkAccountInTx(db, ctx.tenantId);
        if (state.feedCursor < account.headSequence) {
            throw new ConflictError('CRM has not read the whole of the sink’s record back yet. Try again.', {
                reason: 'CRM_MARKETING_HOLD_UNRECONCILED',
            });
        }
        const releasedAt = new Date();
        await db.crmMarketingDispatchState.updateMany({
            where: { tenantId: ctx.tenantId, version: state.version },
            data: { holdCode: null, heldAt: null, releasedAt, releasedByUserId: ctx.userId as string, version: { increment: 1 } },
        });
        await logEvent(db, ctx, {
            action: 'CRM_MARKETING_DISPATCH_RELEASED',
            entityType: 'CrmMarketingDispatchState',
            entityId: ctx.tenantId,
            details: 'Campaign dispatch hold released',
            detailsJson: {
                category: 'custom',
                event: 'crm_marketing_dispatch_released',
                holdCode: state.holdCode,
                heldAt: state.heldAt?.toISOString() ?? null,
                feedCursor: state.feedCursor,
            },
        });
        const after = (await db.crmMarketingDispatchState.findFirst({ where: { tenantId: ctx.tenantId }, select: dispatchStateSelect }))!;
        return stateViewOf(after, account.headSequence, true);
    });
}

// ─── Decisions dispatch takes itself ────────────────────────────────────

/**
 * Dispatch pauses or completes a sending campaign itself: a decision by no
 * person, naming the current revision and audience. Nothing happens when the
 * campaign is no longer sending.
 */
async function recordDispatchDecision(ctx: RequestContext, campaignId: string, kind: 'PAUSE' | 'COMPLETE', code: CrmCampaignPauseCode | null): Promise<boolean> {
    return runInTenantContext(ctx, async (db) => {
        const campaign = await lockCampaignInTx(db, ctx, campaignId);
        return recordDispatchDecisionInTx(db, ctx, campaign, kind, code);
    });
}

async function recordDispatchDecisionInTx(
    db: PrismaTx,
    ctx: RequestContext,
    campaign: CampaignRow,
    kind: 'PAUSE' | 'COMPLETE',
    code: CrmCampaignPauseCode | null,
): Promise<boolean> {
    if (campaign.status !== 'SENDING') return false;
    const revision = campaign.currentRevisionId ? await readRevisionInTx(db, ctx, campaign.currentRevisionId) : null;
    const to = kind === 'PAUSE' ? 'PAUSED' : 'SENT';
    await db.crmCampaignDecision.create({
        data: {
            tenantId: ctx.tenantId,
            campaignId: campaign.id,
            decisionNumber: await nextDecisionNumberInTx(db, ctx, campaign.id),
            kind,
            fromStatus: 'SENDING',
            toStatus: to,
            revisionId: revision?.id ?? null,
            contentHash: revision?.contentHash ?? null,
            audienceHash: campaign.audienceHash,
            decidedByUserId: null,
            decisionCode: code,
        },
        select: { id: true },
    });
    const moved = await db.crmCampaign.updateMany({
        where: { id: campaign.id, tenantId: ctx.tenantId, version: campaign.version },
        data: { status: to, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw staleVersion('CrmCampaign', campaign.version);
    await logEvent(db, ctx, {
        action: 'CRM_CAMPAIGN_DECIDED',
        entityType: 'CrmCampaign',
        entityId: campaign.id,
        details: kind === 'PAUSE' ? 'Campaign paused by dispatch' : 'Campaign sent',
        detailsJson: {
            category: 'custom',
            event: 'crm_campaign_decided',
            kind,
            fromStatus: 'SENDING',
            toStatus: to,
            decisionCode: code,
            decidedBy: 'DISPATCH',
            revisionId: revision?.id ?? null,
            contentHash: revision?.contentHash ?? null,
            audienceHash: campaign.audienceHash,
        },
    });
    return true;
}

// ─── One delivery ───────────────────────────────────────────────────────

export type CrmDeliveryStep =
    | { kind: 'ACCEPTED'; reconciled: boolean }
    | { kind: 'REFUSED'; code: CrmCampaignDeliveryRefusalCode }
    | { kind: 'SKIPPED'; code: CrmCampaignDeliverySkipCode }
    | { kind: 'LEFT_OPEN' }
    | { kind: 'ALREADY_SETTLED' };

const deliverySelect = {
    id: true,
    campaignId: true,
    recipientId: true,
    revisionId: true,
    deliveryKey: true,
    language: true,
    contactHash: true,
    status: true,
    version: true,
} as const;

async function settleDeliveryInTx(
    db: PrismaTx,
    tenantId: string,
    delivery: { id: string; version: number },
    outcome: { status: 'ACCEPTED' | 'REFUSED' | 'SKIPPED'; outcomeCode?: string | null; sinkMessageId?: string | null; reconciled?: boolean },
): Promise<boolean> {
    const settled = await db.crmCampaignDelivery.updateMany({
        where: { tenantId, id: delivery.id, status: 'SUBMITTING', version: delivery.version },
        data: {
            status: outcome.status,
            outcomeCode: outcome.outcomeCode ?? null,
            sinkMessageId: outcome.sinkMessageId ?? null,
            reconciled: outcome.reconciled ?? false,
            settledAt: new Date(),
            version: { increment: 1 },
        },
    });
    return settled.count === 1;
}

/** What CRM knows of a recipient now, read under their address's lock. */
async function recheckFactsInTx(
    db: PrismaTx,
    tenantId: string,
    purposeKey: string,
    recipient: { personId: string; subscriptionId: string },
    contactHash: string,
) {
    const person = await db.crmPerson.findFirst({
        where: { tenantId, id: recipient.personId },
        select: { visibility: true, emailHash: true, fullName: true },
    });
    const subscription = await db.crmListSubscription.findFirst({ where: { tenantId, id: recipient.subscriptionId }, select: { status: true } });
    const suppression = (await readLatestSuppressionByHash(db, tenantId, 'EMAIL', [contactHash])).get(contactHash) ?? null;
    const consent = (await readDecidingConsentByHash(db, tenantId, 'EMAIL', [contactHash], purposeKey)).get(contactHash) ?? null;
    return {
        person,
        facts: {
            personVisibility: person?.visibility ?? null,
            personEmailHash: person?.emailHash ?? null,
            frozenContactHash: contactHash,
            subscriptionStatus: subscription?.status ?? null,
            latestSuppressionKind: suppression?.kind ?? null,
            decidingConsent: consent,
        },
    };
}

/**
 * Settle one claimed delivery, in one transaction: the campaign shared, the
 * delivery locked, the sink asked whether it holds the key, CRM asked again
 * under the address's lock, and only then the message handed to the sink.
 */
export async function settleCampaignDelivery(ctx: RequestContext, campaignId: string, deliveryId: string): Promise<CrmDeliveryStep> {
    return runInTenantContext(ctx, async (db) => {
        const tenantId = ctx.tenantId;
        await db.$queryRawUnsafe('SELECT "id" FROM "CrmCampaign" WHERE "tenantId" = $1 AND "id" = $2 FOR SHARE', tenantId, campaignId);
        await db.$queryRawUnsafe('SELECT "id" FROM "CrmCampaignDelivery" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', tenantId, deliveryId);
        const delivery = await db.crmCampaignDelivery.findFirst({ where: { tenantId, id: deliveryId, campaignId }, select: deliverySelect });
        if (!delivery || delivery.status !== 'SUBMITTING') return { kind: 'ALREADY_SETTLED' };
        const campaign = await readCampaignInTx(db, ctx, campaignId);
        if (!campaign) return { kind: 'LEFT_OPEN' };

        // The sink first, as a provider is asked by reference: a key it holds was sent.
        await lockSinkAccountInTx(db, tenantId);
        const held = await findSinkMessageByKeyInTx(db, tenantId, delivery.deliveryKey);
        if (held) {
            await settleDeliveryInTx(db, tenantId, delivery, { status: 'ACCEPTED', sinkMessageId: held.id, reconciled: true });
            return { kind: 'ACCEPTED', reconciled: true };
        }
        if (campaign.status === 'CANCELLED') {
            await settleDeliveryInTx(db, tenantId, delivery, { status: 'SKIPPED', outcomeCode: 'CAMPAIGN_CANCELLED' });
            return { kind: 'SKIPPED', code: 'CAMPAIGN_CANCELLED' };
        }
        if (campaign.status !== 'SENDING' || !CRM_CAMPAIGN_DISPATCH_ACTIVE) return { kind: 'LEFT_OPEN' };

        // CRM asked again, under the address's lock: a stop recorded since the freeze wins.
        await lockSuppressionAddressInTx(db, tenantId, 'EMAIL', delivery.contactHash);
        const recipient = await db.crmCampaignRecipient.findFirst({
            where: { tenantId, id: delivery.recipientId },
            select: { personId: true, subscriptionId: true },
        });
        if (!recipient) return { kind: 'LEFT_OPEN' };
        const { person, facts } = await recheckFactsInTx(db, tenantId, campaign.purposeKey, recipient, delivery.contactHash);
        const skip = recheckDelivery(facts, campaign.purposeKey);
        if (skip !== null) {
            await settleDeliveryInTx(db, tenantId, delivery, { status: 'SKIPPED', outcomeCode: skip });
            return { kind: 'SKIPPED', code: skip };
        }

        const revision = (await readRevisionInTx(db, ctx, delivery.revisionId))!;
        const account = await db.crmAccountPerson.findFirst({
            where: { tenantId, personId: recipient.personId, account: { visibility: 'TEAM' } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { account: { select: { name: true } } },
        });
        const language = delivery.language as CrmCampaignLanguage;
        const message = renderCampaignMessage(textsOf(revision), language, {
            first_name: firstNameOf(person?.fullName),
            full_name: person?.fullName ?? null,
            account_name: account?.account.name ?? null,
            unsubscribe_link: unsubscribeLinkFor(delivery.deliveryKey),
            form_link: revision.formPageUrl,
            review_link: revision.reviewPageUrl,
        });
        const answer = await submitCampaignMessageToSinkInTx(db, tenantId, {
            deliveryKey: delivery.deliveryKey,
            campaignId: campaign.id,
            revisionId: revision.id,
            purposeKey: campaign.purposeKey,
            language,
            contactHash: delivery.contactHash,
            testUserId: null,
            renderedHash: campaignHashOf({ subject: message.subject, body: message.body }),
        });
        if (answer.kind === 'REFUSED') {
            await settleDeliveryInTx(db, tenantId, delivery, { status: 'REFUSED', outcomeCode: answer.code });
            return { kind: 'REFUSED', code: answer.code };
        }
        const reconciled = !answer.receipt.accepted;
        await settleDeliveryInTx(db, tenantId, delivery, { status: 'ACCEPTED', sinkMessageId: answer.receipt.sinkMessageId, reconciled });
        return { kind: 'ACCEPTED', reconciled };
    });
}

// ─── A run ──────────────────────────────────────────────────────────────

export type CrmCampaignDispatchOutcome =
    | 'ALREADY_CONSUMED'
    | 'NOT_A_CAMPAIGN'
    | 'NOT_FOUND'
    | 'NOT_SENDING'
    | 'PAUSED'
    | 'BATCH_SENT'
    | 'COMPLETED'
    | 'CANCELLED_SETTLED'
    /** The sink reported more events than one run records: nothing sent until they are (P09.3a). */
    | 'EVENTS_PENDING'
    /** More opt-outs are owed to the sink than one run pushes: nothing sent until they are (P09.H). */
    | 'STOPS_PENDING';

export interface CrmCampaignDispatchRun {
    outcome: CrmCampaignDispatchOutcome;
    pauseCode: CrmCampaignPauseCode | null;
    accepted: number;
    refused: number;
    skipped: number;
    /** Whether another batch was asked for. */
    more: boolean;
}

function runOf(outcome: CrmCampaignDispatchOutcome, extra: Partial<CrmCampaignDispatchRun> = {}): CrmCampaignDispatchRun {
    return { outcome, pauseCode: null, accepted: 0, refused: 0, skipped: 0, more: false, ...extra };
}

/** Claim the campaign's next eligible recipients, up to `room`, while it is sending. */
async function claimNextRecipients(ctx: RequestContext, campaignId: string, room: number): Promise<number> {
    if (room < 1) return 0;
    return runInTenantContext(ctx, async (db) => {
        await db.$queryRawUnsafe('SELECT "id" FROM "CrmCampaign" WHERE "tenantId" = $1 AND "id" = $2 FOR SHARE', ctx.tenantId, campaignId);
        const campaign = await readCampaignInTx(db, ctx, campaignId);
        if (!campaign || campaign.status !== 'SENDING' || !campaign.approvedRevisionId) return 0;
        const next = await db.crmCampaignRecipient.findMany({
            where: { tenantId: ctx.tenantId, campaignId, decision: 'ELIGIBLE', delivery: { is: null } },
            orderBy: { position: 'asc' },
            take: room,
            select: { id: true, language: true, contactHash: true },
        });
        if (next.length === 0) return 0;
        const revisionId = campaign.approvedRevisionId;
        const claimed = await db.crmCampaignDelivery.createMany({
            data: next.map((r) => ({
                tenantId: ctx.tenantId,
                campaignId,
                recipientId: r.id,
                revisionId,
                deliveryKey: campaignDeliveryKey(ctx.tenantId, campaignId, r.id, revisionId),
                language: r.language,
                contactHash: r.contactHash as string,
                status: 'SUBMITTING' as CrmCampaignDeliveryStatus,
            })),
            skipDuplicates: true,
        });
        return claimed.count;
    });
}

/** The campaign's claimed, unsettled deliveries, oldest first. */
async function openDeliveryIds(ctx: RequestContext, campaignId: string, take: number): Promise<string[]> {
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmCampaignDelivery.findMany({
            where: { tenantId: ctx.tenantId, campaignId, status: 'SUBMITTING' },
            orderBy: [{ claimedAt: 'asc' }, { id: 'asc' }],
            take,
            select: { id: true },
        });
        return rows.map((r) => r.id);
    });
}

/** Settle each delivery in turn; stop at the first the campaign leaves open (it was paused). */
async function settleDeliveries(ctx: RequestContext, campaignId: string, ids: readonly string[]) {
    const tally = { accepted: 0, refused: 0, skipped: 0, leftOpen: false };
    for (const id of ids) {
        const step = await settleCampaignDelivery(ctx, campaignId, id);
        if (step.kind === 'ACCEPTED') tally.accepted++;
        else if (step.kind === 'REFUSED') tally.refused++;
        else if (step.kind === 'SKIPPED') tally.skipped++;
        else if (step.kind === 'LEFT_OPEN') {
            tally.leftOpen = true;
            break;
        }
    }
    return tally;
}

/** Whether the form a revision links to is still published. */
async function linkedFormPublished(ctx: RequestContext, campaign: CampaignRow): Promise<boolean> {
    if (!campaign.approvedRevisionId) return true;
    return runInTenantContext(ctx, async (db) => {
        const revision = await db.crmCampaignRevision.findFirst({
            where: { tenantId: ctx.tenantId, id: campaign.approvedRevisionId as string },
            select: { formId: true, form: { select: { status: true } } },
        });
        return !revision?.formId || revision.form?.status === 'PUBLISHED';
    });
}

/**
 * The run's last transaction: the event is consumed, and the campaign either
 * completes (every eligible recipient settled), asks for its next batch, or
 * stops where it is.
 */
async function finishRun(ctx: RequestContext, payload: ModuleEventJobPayload, campaignId: string): Promise<{ consumed: boolean; completed: boolean; more: boolean }> {
    return runInTenantContext(ctx, async (db) => {
        const campaign = await lockCampaignInTx(db, ctx, campaignId);
        const consumed = await consumeModuleEventInTx(db, ctx, payload.outboxEventId);
        if (!consumed) return { consumed: false, completed: false, more: false };
        const open = await db.crmCampaignDelivery.count({ where: { tenantId: ctx.tenantId, campaignId, status: 'SUBMITTING' } });
        if (campaign.status === 'CANCELLED') {
            if (open > 0) await appendCampaignDispatchInTx(db, ctx, campaignId);
            return { consumed: true, completed: false, more: open > 0 };
        }
        if (campaign.status !== 'SENDING') return { consumed: true, completed: false, more: false };
        const unclaimed = await db.crmCampaignRecipient.count({
            where: { tenantId: ctx.tenantId, campaignId, decision: 'ELIGIBLE', delivery: { is: null } },
        });
        if (open === 0 && unclaimed === 0) {
            await recordDispatchDecisionInTx(db, ctx, campaign, 'COMPLETE', null);
            return { consumed: true, completed: true, more: false };
        }
        await appendCampaignDispatchInTx(db, ctx, campaignId);
        return { consumed: true, completed: false, more: true };
    });
}

/** Consume an event that names nothing to send. */
async function consumeOnly(ctx: RequestContext, payload: ModuleEventJobPayload): Promise<boolean> {
    return runInTenantContext(ctx, (db) => consumeModuleEventInTx(db, ctx, payload.outboxEventId));
}

/**
 * Apply one published `crm-campaign-dispatch` event, as the workspace's
 * system principal: read the sink back, then claim and settle one batch.
 * Every step is idempotent, so a retried or duplicated event sends nothing
 * twice; the event is consumed in the run's last transaction.
 */
export async function runCrmCampaignDispatch(
    payload: ModuleEventJobPayload,
    options: { batchSize?: number } = {},
): Promise<CrmCampaignDispatchRun> {
    const batchSize = Math.max(1, Math.min(options.batchSize ?? CRM_CAMPAIGN_DISPATCH_BATCH, 500));
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: CRM_CAMPAIGN_DISPATCH_JOB,
        discriminator: payload.outboxEventId,
    });
    const event = await runInTenantContext(ctx, (db) =>
        db.moduleOutboxEvent.findFirst({ where: { id: payload.outboxEventId, tenantId: ctx.tenantId }, select: { consumedAt: true } }),
    );
    if (!event || event.consumedAt) return runOf('ALREADY_CONSUMED');
    if (payload.entityType !== 'CrmCampaign' || !isRecordId(payload.entityId)) {
        return runOf((await consumeOnly(ctx, payload)) ? 'NOT_A_CAMPAIGN' : 'ALREADY_CONSUMED');
    }
    const campaignId = payload.entityId;
    const campaign = await runInTenantContext(ctx, (db) => readCampaignInTx(db, ctx, campaignId));
    if (!campaign) return runOf((await consumeOnly(ctx, payload)) ? 'NOT_FOUND' : 'ALREADY_CONSUMED');

    if (campaign.status === 'CANCELLED') {
        const tally = await settleDeliveries(ctx, campaignId, await openDeliveryIds(ctx, campaignId, batchSize));
        const done = await finishRun(ctx, payload, campaignId);
        if (!done.consumed) return runOf('ALREADY_CONSUMED');
        return runOf('CANCELLED_SETTLED', { accepted: tally.accepted, skipped: tally.skipped, more: done.more });
    }
    if (campaign.status !== 'SENDING') return runOf((await consumeOnly(ctx, payload)) ? 'NOT_SENDING' : 'ALREADY_CONSUMED');

    const pause = async (code: CrmCampaignPauseCode): Promise<CrmCampaignDispatchRun> => {
        await recordDispatchDecision(ctx, campaignId, 'PAUSE', code);
        return runOf((await consumeOnly(ctx, payload)) ? 'PAUSED' : 'ALREADY_CONSUMED', { pauseCode: code });
    };
    if (!CRM_CAMPAIGN_DISPATCH_ACTIVE) return pause('DISPATCH_STOPPED');
    // Every e-mail fact the sink does not hold reaches it first (P09.H): a
    // push held back or paused while the workspace did not hold CRM never
    // runs. CRM refuses those addresses itself, but the sink's record is
    // what survives a restore of CRM from an older backup. While more are
    // owed than one run pushes, nothing is sent.
    const owed = await pushOwedOptOuts(ctx, { max: CRM_OWED_PUSH_RUN_MAX });
    if (owed.more) {
        const again = await runInTenantContext(ctx, async (db) => {
            if (!(await consumeModuleEventInTx(db, ctx, payload.outboxEventId))) return false;
            await appendCampaignDispatchInTx(db, ctx, campaignId);
            return true;
        });
        return runOf(again ? 'STOPS_PENDING' : 'ALREADY_CONSUMED', { more: again });
    }
    const reconciled = await reconcileMarketingSink(ctx);
    if (reconciled.held) return pause('WORKSPACE_HELD');
    if (!(await linkedFormPublished(ctx, campaign))) return pause('FORM_NOT_PUBLISHED');

    // What the sink reported first (P09.3a): a bounce, a complaint or an
    // unsubscribe it reported is in force before the batch is claimed. When
    // more are waiting than one run records, nothing is sent: the event is
    // consumed and dispatch asked again in one transaction.
    const reported = await ingestMarketingSinkEvents(ctx, { maxEvents: CRM_SINK_EVENT_RUN_MAX });
    if (reported.more) {
        const again = await runInTenantContext(ctx, async (db) => {
            if (!(await consumeModuleEventInTx(db, ctx, payload.outboxEventId))) return false;
            await appendCampaignDispatchInTx(db, ctx, campaignId);
            return true;
        });
        return runOf(again ? 'EVENTS_PENDING' : 'ALREADY_CONSUMED', { more: again });
    }

    const open = await openDeliveryIds(ctx, campaignId, batchSize);
    await claimNextRecipients(ctx, campaignId, batchSize - open.length);
    const tally = await settleDeliveries(ctx, campaignId, await openDeliveryIds(ctx, campaignId, batchSize));
    const done = await finishRun(ctx, payload, campaignId);
    if (!done.consumed) return runOf('ALREADY_CONSUMED');
    return runOf(done.completed ? 'COMPLETED' : 'BATCH_SENT', {
        accepted: tally.accepted,
        refused: tally.refused,
        skipped: tally.skipped,
        more: done.more,
    });
}

/** The job's body: one batch at the default size. */
export async function applyCrmCampaignDispatch(payload: ModuleEventJobPayload): Promise<CrmCampaignDispatchRun> {
    return runCrmCampaignDispatch(payload);
}

/** How a campaign's deliveries stand, counted. */
export interface CrmCampaignDeliveryCounts {
    submitting: number;
    accepted: number;
    refused: number;
    skipped: number;
}

export async function deliveryCountsInTx(db: PrismaTx, tenantId: string, campaignId: string): Promise<CrmCampaignDeliveryCounts> {
    const groups = await db.crmCampaignDelivery.groupBy({
        by: ['status'],
        where: { tenantId, campaignId },
        orderBy: { status: 'asc' },
        _count: { _all: true },
    });
    const countOf = (status: CrmCampaignDeliveryStatus) => groups.find((g) => g.status === status)?._count._all ?? 0;
    return { submitting: countOf('SUBMITTING'), accepted: countOf('ACCEPTED'), refused: countOf('REFUSED'), skipped: countOf('SKIPPED') };
}
