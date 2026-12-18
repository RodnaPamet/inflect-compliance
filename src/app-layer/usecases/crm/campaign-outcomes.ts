/**
 * Delivery outcomes (Inflect Business P09.3a): what the sink reported about
 * the messages it accepted, recorded by CRM once each, and a campaign's
 * delivery report.
 *
 * The sink (the provider's side, `marketing-sink.ts`) reports events as a
 * provider does by webhook: a delivery, a delay (a soft bounce), a hard
 * bounce, a complaint, an unsubscribe. A report wakes the
 * `crm-marketing-sink-events` job through the outbox, and campaign dispatch
 * reads them too before every batch, so a stop the sink reported is in force
 * before CRM sends again.
 *
 * Each event is recorded ONCE, by the sink's own id, under a lock per event:
 * a duplicate delivery of the same event, a retried job or two runs at once
 * record nothing twice. An event about a test send changes nothing. Otherwise:
 *
 *   - a hard bounce or a complaint suppresses the address (source
 *     DELIVERY_EVENT), unless it is already stopped, or a person lifted a
 *     stop AFTER the event happened (a late event never overrides a later
 *     decision);
 *   - an unsubscribe withdraws consent for the message's purpose, at the
 *     time it happened, unless consent is already withdrawn, or the person
 *     agreed again after it;
 *   - a delivery or a delay is recorded and changes nothing.
 *
 * A stop or a withdrawal takes its id from the event, so recording the event
 * again after CRM was restored from a backup finds the fact it wrote (or the
 * sink's copy of it, written back by the reconciliation) rather than writing
 * another. Each is audited, and pushed to the sink's own record of opt-outs,
 * as every stop CRM records is.
 *
 * The report counts every recipient of the frozen audience into exactly one
 * bucket (`tallyCampaignOutcomes`) and says whether the buckets add up to it.
 * It is aggregates only: no person's outcome is read out, and no open or
 * click is ever recorded.
 */
import type { CrmCampaignDeliveryStatus, CrmMarketingEventKind } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { appendModuleEvent, consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { ConflictError } from '@/lib/errors/types';
import { addressHintOf, CRM_AUDIENCE_EXCLUSIONS } from '@/lib/crm/marketing-audience';
import {
    CRM_DELIVERY_EVENT_EFFECTS,
    CRM_MARKETING_EVENT_KINDS,
    excludedByReason,
    outcomeBucketsReconcile,
    tallyCampaignOutcomes,
    type CrmCampaignOutcomeTally,
    type CrmDeliveryEventEffect,
    type CrmDeliveryGroup,
    type CrmMarketingEventKindValue,
} from '@/lib/crm/campaign-outcomes';
import { assertCrmCampaignReader, isRecordId } from './policy';
import { lockCrmContactPointInTx } from './records';
import { readLatestSuppressionByHash } from './marketing-audience';
import { readDecidingConsentFacts } from './consent';
import { appendOptOutPushInTx } from './marketing-optout-push';
import { campaignNotFound, readCampaignInTx } from './marketing-campaigns';
import {
    campaignHashOf,
    countUnrecordedSinkEventsInTx,
    emitMarketingSinkEventsInTx,
    readUnrecordedSinkEventsInTx,
    type CrmSinkEventInput,
    type CrmSinkEventRow,
} from './marketing-sink';

export const CRM_MARKETING_SINK_EVENTS_JOB = 'crm-marketing-sink-events';

/** How many events one read takes. */
const SINK_EVENT_PAGE = 100;

/** How many events one run of the job records before it asks for another run. */
export const CRM_SINK_EVENT_RUN_MAX = 500;

/** How far a report counts the events CRM has not recorded yet. */
const PENDING_COUNT_CAP = 1000;

/** The address hint a stop is written with when CRM no longer holds the address. */
const UNKNOWN_ADDRESS_HINT = '…';

/** The id of the stop or withdrawal an event writes: the same every time it is recorded. */
export function deliveryEventFactId(tenantId: string, providerEventId: string): string {
    return `cde${campaignHashOf({ key: 'crm-delivery-event-fact/1', tenantId, providerEventId }).slice(0, 40)}`;
}

// ─── The sink's reports reach CRM ───────────────────────────────────────

/**
 * Ask for the sink's unrecorded events to be read, in the transaction that
 * learnt of them. A request while an unpublished one waits joins it; once a
 * request is published a new one is written, so a run never misses an event
 * reported while it read.
 */
async function appendSinkEventsReadInTx(db: PrismaTx, ctx: RequestContext, firstEventId: string): Promise<void> {
    const waiting = await db.moduleOutboxEvent.findFirst({
        where: {
            tenantId: ctx.tenantId,
            jobName: CRM_MARKETING_SINK_EVENTS_JOB,
            publishedAt: null,
            heldBackAt: null,
            consumedAt: null,
        },
        select: { id: true },
    });
    if (waiting) return;
    await appendModuleEvent(db, ctx, {
        owner: 'CRM',
        jobName: CRM_MARKETING_SINK_EVENTS_JOB,
        entityType: 'CrmMarketingSinkEvent',
        entityId: firstEventId,
    });
}

/**
 * The simulated provider reports events (P09.3a): the sink logs them, and
 * CRM's side of the webhook asks for them to be read, in one transaction.
 * Only the sink's own messages can be reported on. Nothing reaches anybody:
 * this stands for a provider calling CRM back.
 */
export async function reportMarketingSinkEvents(ctx: RequestContext, events: readonly CrmSinkEventInput[]): Promise<string[]> {
    if (events.length === 0) return [];
    return runInTenantContext(ctx, async (db) => {
        const ids = await emitMarketingSinkEventsInTx(db, ctx.tenantId, events);
        await appendSinkEventsReadInTx(db, ctx, ids[0]);
        return ids;
    });
}

// ─── Recording one event ────────────────────────────────────────────────

type CrmSinkEventApplication = { recorded: true; effect: CrmDeliveryEventEffect } | { recorded: false };

/** The earlier of the event's time and now: a provider's clock never puts a fact in CRM's future. */
function notAfterNow(at: Date): Date {
    const now = new Date();
    return at.getTime() > now.getTime() ? now : at;
}

/** A hard bounce or a complaint: stop the address, unless it is stopped or a person lifted a stop since. */
async function stopAddressInTx(
    db: PrismaTx,
    ctx: RequestContext,
    event: CrmSinkEventRow,
    contactHash: string,
): Promise<{ effect: CrmDeliveryEventEffect; factId: string }> {
    const factId = deliveryEventFactId(ctx.tenantId, event.id);
    await lockCrmContactPointInTx(db, ctx.tenantId, 'EMAIL', contactHash);
    const written = await db.crmSuppression.findFirst({ where: { tenantId: ctx.tenantId, id: factId }, select: { id: true } });
    if (written) return { effect: 'ALREADY_STOPPED', factId };
    const latest = (await readLatestSuppressionByHash(db, ctx.tenantId, 'EMAIL', [contactHash])).get(contactHash);
    if (latest?.kind === 'SUPPRESSED') return { effect: 'ALREADY_STOPPED', factId: latest.id };
    if (latest?.kind === 'LIFTED' && latest.occurredAt.getTime() > event.occurredAt.getTime()) {
        return { effect: 'LIFTED_SINCE', factId: latest.id };
    }
    const person = await db.crmPerson.findFirst({
        where: { tenantId: ctx.tenantId, emailHash: contactHash },
        orderBy: { createdAt: 'asc' },
        select: { emailAddress: true },
    });
    const code = event.kind === 'HARD_BOUNCE' ? 'HARD_BOUNCE' : 'COMPLAINT';
    await db.crmSuppression.create({
        data: {
            id: factId,
            tenantId: ctx.tenantId,
            channel: 'EMAIL',
            contactHash,
            addressHint: addressHintOf(person?.emailAddress) ?? UNKNOWN_ADDRESS_HINT,
            kind: 'SUPPRESSED',
            source: 'DELIVERY_EVENT',
            suppressionCode: code,
            recordedByUserId: null,
        },
        select: { id: true },
    });
    await logEvent(db, ctx, {
        action: 'CRM_SUPPRESSION_RECORDED',
        entityType: 'CrmSuppression',
        entityId: factId,
        details: 'Address suppressed',
        detailsJson: { category: 'custom', event: 'crm_suppression_recorded', channel: 'EMAIL', code, source: 'DELIVERY_EVENT' },
    });
    await appendOptOutPushInTx(db, ctx, { entityType: 'CrmSuppression', entityId: factId, channel: 'EMAIL' });
    return { effect: 'STOPPED', factId };
}

/** An unsubscribe: withdraw consent for the message's purpose, unless withdrawn or granted again since. */
async function withdrawConsentInTx(
    db: PrismaTx,
    ctx: RequestContext,
    event: CrmSinkEventRow,
    contactHash: string,
): Promise<{ effect: CrmDeliveryEventEffect; factId: string }> {
    const factId = deliveryEventFactId(ctx.tenantId, event.id);
    await lockCrmContactPointInTx(db, ctx.tenantId, 'EMAIL', contactHash);
    const written = await db.crmConsentEvent.findFirst({ where: { tenantId: ctx.tenantId, id: factId }, select: { id: true } });
    if (written) return { effect: 'ALREADY_WITHDRAWN', factId };
    const [deciding] = await readDecidingConsentFacts(db, ctx.tenantId, 'EMAIL', contactHash, event.purposeKey);
    if (deciding?.kind === 'WITHDRAWN') return { effect: 'ALREADY_WITHDRAWN', factId: deciding.id };
    if (deciding?.kind === 'GRANTED' && deciding.occurredAt.getTime() > event.occurredAt.getTime()) {
        return { effect: 'GRANTED_SINCE', factId: deciding.id };
    }
    await db.crmConsentEvent.create({
        data: {
            id: factId,
            tenantId: ctx.tenantId,
            channel: 'EMAIL',
            contactHash,
            purposeKey: event.purposeKey,
            kind: 'WITHDRAWN',
            source: 'DELIVERY_EVENT',
            withdrawalCode: 'UNSUBSCRIBED',
            occurredAt: notAfterNow(event.occurredAt),
        },
        select: { id: true },
    });
    await logEvent(db, ctx, {
        action: 'CRM_CONSENT_WITHDRAWN',
        entityType: 'CrmConsentEvent',
        entityId: factId,
        details: 'Consent withdrawal recorded',
        detailsJson: {
            category: 'custom',
            event: 'crm_consent_withdrawn',
            channel: 'EMAIL',
            purposeKey: event.purposeKey,
            code: 'UNSUBSCRIBED',
            source: 'DELIVERY_EVENT',
        },
    });
    await appendOptOutPushInTx(db, ctx, { entityType: 'CrmConsentEvent', entityId: factId, channel: 'EMAIL' });
    return { effect: 'WITHDRAWN', factId };
}

/**
 * Record one sink event, once: under a lock per event, an event already
 * recorded is a duplicate and writes nothing.
 */
async function applySinkEventInTx(db: PrismaTx, ctx: RequestContext, event: CrmSinkEventRow): Promise<CrmSinkEventApplication> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-sink-event:${ctx.tenantId}:${event.id}`);
    const recorded = await db.crmCampaignDeliveryEvent.findFirst({
        where: { tenantId: ctx.tenantId, providerEventId: event.id },
        select: { id: true },
    });
    if (recorded) return { recorded: false };
    let outcome: { effect: CrmDeliveryEventEffect; factId: string | null };
    if (event.testUserId !== null || event.contactHash === null) outcome = { effect: 'TEST_SEND', factId: null };
    else if (event.kind === 'HARD_BOUNCE' || event.kind === 'COMPLAINT') outcome = await stopAddressInTx(db, ctx, event, event.contactHash);
    else if (event.kind === 'UNSUBSCRIBED') outcome = await withdrawConsentInTx(db, ctx, event, event.contactHash);
    else outcome = { effect: 'RECORDED', factId: null };
    await db.crmCampaignDeliveryEvent.create({
        data: {
            tenantId: ctx.tenantId,
            providerEventId: event.id,
            sinkMessageId: event.sinkMessageId,
            campaignId: event.campaignId,
            kind: event.kind,
            occurredAt: event.occurredAt,
            effect: outcome.effect,
            effectFactId: outcome.factId,
        },
        select: { id: true },
    });
    return { recorded: true, effect: outcome.effect };
}

async function applySinkEvent(ctx: RequestContext, event: CrmSinkEventRow): Promise<CrmSinkEventApplication> {
    return runInTenantContext(ctx, (db) => applySinkEventInTx(db, ctx, event));
}

async function readUnrecordedPage(ctx: RequestContext, take: number): Promise<CrmSinkEventRow[]> {
    return runInTenantContext(ctx, (db) => readUnrecordedSinkEventsInTx(db, ctx.tenantId, take));
}

export interface CrmSinkEventIngest {
    recorded: number;
    /** Events another run recorded first. */
    duplicates: number;
    /** Whether events are left unrecorded after this run's share. */
    more: boolean;
    effects: Record<CrmDeliveryEventEffect, number>;
}

/**
 * Record the sink's unrecorded events, oldest report first, each in its own
 * transaction, at most `maxEvents`. Any context of the workspace that holds
 * CRM may do it: the job's and dispatch's system principal.
 */
export async function ingestMarketingSinkEvents(ctx: RequestContext, options: { maxEvents?: number } = {}): Promise<CrmSinkEventIngest> {
    const max = Math.max(1, Math.min(options.maxEvents ?? CRM_SINK_EVENT_RUN_MAX, 5000));
    const effects = Object.fromEntries(CRM_DELIVERY_EVENT_EFFECTS.map((e) => [e, 0])) as Record<CrmDeliveryEventEffect, number>;
    let recorded = 0;
    let duplicates = 0;
    let read = 0;
    let more = false;
    while (read < max) {
        const page = await readUnrecordedPage(ctx, Math.min(SINK_EVENT_PAGE, max - read));
        for (const event of page) {
            const applied = await applySinkEvent(ctx, event);
            if (applied.recorded) {
                recorded++;
                effects[applied.effect]++;
            } else duplicates++;
        }
        read += page.length;
        if (page.length === 0) break;
        if (read >= max) more = (await readUnrecordedPage(ctx, 1)).length > 0;
    }
    return { recorded, duplicates, more, effects };
}

// ─── The job ────────────────────────────────────────────────────────────

export type CrmSinkEventsRunOutcome = 'RECORDED' | 'NOTHING_NEW' | 'ALREADY_CONSUMED';

export interface CrmSinkEventsRun extends Omit<CrmSinkEventIngest, 'effects'> {
    outcome: CrmSinkEventsRunOutcome;
}

/**
 * Apply one published `crm-marketing-sink-events` request, as the
 * workspace's system principal: record up to `CRM_SINK_EVENT_RUN_MAX` of the
 * sink's events, then consume the request and, when events are left, ask
 * for another run in the same transaction.
 */
export async function applyCrmMarketingSinkEvents(payload: ModuleEventJobPayload): Promise<CrmSinkEventsRun> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: CRM_MARKETING_SINK_EVENTS_JOB,
        discriminator: payload.outboxEventId,
    });
    const request = await runInTenantContext(ctx, (db) =>
        db.moduleOutboxEvent.findFirst({ where: { id: payload.outboxEventId, tenantId: ctx.tenantId }, select: { consumedAt: true } }),
    );
    if (!request || request.consumedAt) return { outcome: 'ALREADY_CONSUMED', recorded: 0, duplicates: 0, more: false };
    const ingest = await ingestMarketingSinkEvents(ctx);
    const finish = await runInTenantContext(ctx, async (db) => {
        if (!(await consumeModuleEventInTx(db, ctx, payload.outboxEventId))) return { consumed: false, more: false };
        if (!ingest.more) return { consumed: true, more: false };
        const [next] = await readUnrecordedSinkEventsInTx(db, ctx.tenantId, 1);
        if (next) await appendSinkEventsReadInTx(db, ctx, next.id);
        return { consumed: true, more: next !== undefined };
    });
    if (!finish.consumed) return { outcome: 'ALREADY_CONSUMED', recorded: ingest.recorded, duplicates: ingest.duplicates, more: false };
    return {
        outcome: ingest.recorded > 0 ? 'RECORDED' : 'NOTHING_NEW',
        recorded: ingest.recorded,
        duplicates: ingest.duplicates,
        more: finish.more,
    };
}

// ─── The report ─────────────────────────────────────────────────────────

export interface CrmCampaignDeliveryReport extends CrmCampaignOutcomeTally {
    campaignId: string;
    status: string;
    /** The frozen audience: every recipient decided at the freeze. */
    frozen: number;
    eligible: number;
    excludedBy: Array<{ reason: (typeof CRM_AUDIENCE_EXCLUSIONS)[number]; count: number }>;
    /** Whether the buckets add up to the frozen audience. */
    reconciles: boolean;
    events: {
        /** Events CRM recorded about the campaign's messages, by kind (a duplicate is recorded once). */
        byKind: Array<{ kind: CrmMarketingEventKindValue; count: number }>;
        /** Addresses stopped, and consents withdrawn, because of them. */
        stopped: number;
        withdrawn: number;
        /** Events the sink reported that CRM has not recorded yet, counted up to `pendingCap`. */
        pending: number;
        pendingCap: number;
    };
}

interface DeliveryGroupRow {
    status: CrmCampaignDeliveryStatus;
    outcomeCode: string | null;
    dl: boolean;
    sb: boolean;
    hb: boolean;
    cp: boolean;
    us: boolean;
    n: number;
}

/** A campaign's deliveries grouped by status, code and the kinds of event recorded about each message. */
async function readDeliveryGroupsInTx(db: PrismaTx, tenantId: string, campaignId: string): Promise<CrmDeliveryGroup[]> {
    const rows = await db.$queryRawUnsafe<DeliveryGroupRow[]>(
        `SELECT d."status"::text AS "status", d."outcomeCode",
                COALESCE(f.dl, false) AS "dl", COALESCE(f.sb, false) AS "sb", COALESCE(f.hb, false) AS "hb",
                COALESCE(f.cp, false) AS "cp", COALESCE(f.us, false) AS "us",
                count(*)::int AS "n"
           FROM "CrmCampaignDelivery" d
           LEFT JOIN LATERAL (
                SELECT bool_or(e."kind" = 'DELIVERED') AS dl, bool_or(e."kind" = 'SOFT_BOUNCE') AS sb,
                       bool_or(e."kind" = 'HARD_BOUNCE') AS hb, bool_or(e."kind" = 'COMPLAINT') AS cp,
                       bool_or(e."kind" = 'UNSUBSCRIBED') AS us
                  FROM "CrmCampaignDeliveryEvent" e
                 WHERE e."tenantId" = d."tenantId" AND e."sinkMessageId" = d."sinkMessageId"
           ) f ON true
          WHERE d."tenantId" = $1 AND d."campaignId" = $2
          GROUP BY 1, 2, 3, 4, 5, 6, 7`,
        tenantId,
        campaignId,
    );
    return rows.map((r) => ({
        status: r.status,
        outcomeCode: r.outcomeCode,
        events: { delivered: r.dl, softBounce: r.sb, hardBounce: r.hb, complaint: r.cp, unsubscribed: r.us },
        count: r.n,
    }));
}

/**
 * A frozen campaign's delivery report: every recipient of the frozen
 * audience in one bucket (excluded, queued, sending, awaiting a result,
 * delivered, failed, not sent), why the excluded and the unsent were, the
 * events recorded and still pending, and whether it all adds up. A marketer
 * or an approver reads it. Aggregates only.
 */
export async function getCrmCampaignDeliveryReport(ctx: RequestContext, campaignId: string): Promise<CrmCampaignDeliveryReport> {
    await assertCrmCampaignReader(ctx, isRecordId(campaignId) ? campaignId : '-');
    return runInTenantContext(ctx, async (db) => {
        const campaign = await readCampaignInTx(db, ctx, campaignId);
        if (!campaign) throw campaignNotFound();
        if (campaign.audienceFrozenAt === null) {
            throw new ConflictError('The campaign’s audience is not frozen yet.', { reason: 'CRM_CAMPAIGN_NOT_FROZEN' });
        }
        const decisions = await db.crmCampaignRecipient.groupBy({
            by: ['decision'],
            where: { tenantId: ctx.tenantId, campaignId: campaign.id },
            orderBy: { decision: 'asc' },
            _count: { _all: true },
        });
        const byDecision = new Map(decisions.map((d) => [d.decision as string, d._count._all]));
        const eligible = byDecision.get('ELIGIBLE') ?? 0;
        const excludedBy = excludedByReason(byDecision);
        const tally = tallyCampaignOutcomes({ excludedBy, eligible, deliveries: await readDeliveryGroupsInTx(db, ctx.tenantId, campaign.id) });
        const kinds = await db.crmCampaignDeliveryEvent.groupBy({
            by: ['kind', 'effect'],
            where: { tenantId: ctx.tenantId, campaignId: campaign.id },
            orderBy: [{ kind: 'asc' }, { effect: 'asc' }],
            _count: { _all: true },
        });
        const kindCount = (kind: CrmMarketingEventKind) => kinds.filter((k) => k.kind === kind).reduce((n, k) => n + k._count._all, 0);
        const effectCount = (effect: CrmDeliveryEventEffect) =>
            kinds.filter((k) => k.effect === effect).reduce((n, k) => n + k._count._all, 0);
        const frozen = campaign.recipientCount ?? 0;
        return {
            campaignId: campaign.id,
            status: campaign.status,
            frozen,
            eligible,
            excludedBy,
            ...tally,
            reconciles: outcomeBucketsReconcile(frozen, tally.buckets),
            events: {
                byKind: CRM_MARKETING_EVENT_KINDS.map((kind) => ({ kind, count: kindCount(kind) })),
                stopped: effectCount('STOPPED'),
                withdrawn: effectCount('WITHDRAWN'),
                pending: await countUnrecordedSinkEventsInTx(db, ctx.tenantId, campaign.id, PENDING_COUNT_CAP),
                pendingCap: PENDING_COUNT_CAP,
            },
        };
    });
}
