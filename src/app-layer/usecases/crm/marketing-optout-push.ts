/**
 * Telling the sink about opt-outs (Inflect Business P09.2a2). Every e-mail
 * suppression, lift, consent withdrawal and grant CRM records appends one
 * outbox event in the same transaction (`appendOptOutPushInTx`); the
 * `crm-marketing-optout-push` job then hands the fact to the sink's own
 * record (`recordSinkEntriesInTx`), once, by the fact's id. A provider keeps
 * such a record of its own, and refuses to deliver to an address it holds a
 * stop for: so an opt-out CRM later loses (a restore from an older backup)
 * still stops a campaign, and CRM reads it back before it sends.
 *
 * Only e-mail is pushed: campaigns are e-mail only. A phone number's facts
 * stay in CRM.
 *
 * A push can fail to run: the outbox holds an event back for good when, as it
 * is published, the workspace no longer holds CRM; a published push whose
 * workspace stops holding CRM before it runs is paused and never run again;
 * and a job can be lost. `pushOwedOptOuts` hands the sink every e-mail fact
 * it does not hold instead, and dispatch calls it before every batch (P09.H),
 * so the sink's record is current before anything is sent.
 */
import type { CrmContactChannel, Prisma } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { appendModuleEvent, consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { recordSinkEntriesInTx, type CrmSinkEntryInput } from './marketing-sink';
import { isRecordId } from './policy';

export const CRM_MARKETING_OPTOUT_PUSH_JOB = 'crm-marketing-optout-push';

/** The records an opt-out push names: one fact, or every grant of one submission. */
export type CrmOptOutPushEntity = 'CrmSuppression' | 'CrmConsentEvent' | 'CrmIntakeSubmission';

/**
 * Ask for a fact to be pushed to the sink, in the transaction that recorded
 * it. A fact on another channel than e-mail is not pushed.
 */
export async function appendOptOutPushInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { entityType: CrmOptOutPushEntity; entityId: string; channel: CrmContactChannel },
): Promise<void> {
    if (input.channel !== 'EMAIL') return;
    await appendModuleEvent(db, ctx, {
        owner: 'CRM',
        jobName: CRM_MARKETING_OPTOUT_PUSH_JOB,
        entityType: input.entityType,
        entityId: input.entityId,
    });
}

/** The most consents one intake submission grants: one per purpose its form asks. */
const SUBMISSION_GRANTS_MAX = 50;

const SUPPRESSION_FACT = { id: true, channel: true, contactHash: true, addressHint: true, kind: true, suppressionCode: true, occurredAt: true } as const;
const CONSENT_FACT = { id: true, contactHash: true, purposeKey: true, kind: true, withdrawalCode: true, occurredAt: true } as const;

type SuppressionFact = Prisma.CrmSuppressionGetPayload<{ select: typeof SUPPRESSION_FACT }>;
type ConsentFact = Prisma.CrmConsentEventGetPayload<{ select: typeof CONSENT_FACT }>;

/** What the sink is told about one e-mail suppression fact. */
function suppressionEntry(row: SuppressionFact): CrmSinkEntryInput {
    const stop = row.kind === 'SUPPRESSED';
    return {
        kind: stop ? 'SUPPRESSED' : 'UNSUPPRESSED',
        originKind: 'CrmSuppression',
        originFactId: row.id,
        contactHash: row.contactHash,
        purposeKey: null,
        originCode: stop ? row.suppressionCode : null,
        addressHint: stop ? row.addressHint : null,
        originOccurredAt: row.occurredAt,
    };
}

/** What the sink is told about one e-mail consent fact. */
function consentEntry(f: ConsentFact): CrmSinkEntryInput {
    return {
        kind: f.kind,
        originKind: 'CrmConsentEvent',
        originFactId: f.id,
        contactHash: f.contactHash,
        purposeKey: f.purposeKey,
        originCode: f.kind === 'WITHDRAWN' ? f.withdrawalCode : null,
        addressHint: null,
        originOccurredAt: f.occurredAt,
    };
}

/** What the sink is told about the facts an event names. */
async function entriesFor(db: PrismaTx, tenantId: string, entityType: string, entityId: string): Promise<CrmSinkEntryInput[] | null> {
    if (entityType === 'CrmSuppression') {
        const row = await db.crmSuppression.findFirst({ where: { tenantId, id: entityId }, select: SUPPRESSION_FACT });
        if (!row) return null;
        if (row.channel !== 'EMAIL') return [];
        return [suppressionEntry(row)];
    }
    const where =
        entityType === 'CrmConsentEvent'
            ? { tenantId, id: entityId, channel: 'EMAIL' as const }
            : { tenantId, submissionId: entityId, channel: 'EMAIL' as const, kind: 'GRANTED' as const };
    const facts = await db.crmConsentEvent.findMany({
        where,
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        // A submission grants at most one consent per purpose its form asks.
        take: SUBMISSION_GRANTS_MAX,
        select: CONSENT_FACT,
    });
    if (entityType === 'CrmConsentEvent' && facts.length === 0) {
        const exists = await db.crmConsentEvent.findFirst({ where: { tenantId, id: entityId }, select: { id: true } });
        return exists ? [] : null;
    }
    return facts.map((f) => consentEntry(f));
}

export type CrmOptOutPushOutcome = 'PUSHED' | 'NOTHING_TO_PUSH' | 'NOT_FOUND' | 'NOT_A_FACT' | 'ALREADY_CONSUMED';

const PUSH_ENTITIES = new Set<string>(['CrmSuppression', 'CrmConsentEvent', 'CrmIntakeSubmission']);

/**
 * Apply one published `crm-marketing-optout-push` event, as the workspace's
 * system principal. The sink keeps a fact once, by its id, so a retry or a
 * duplicate delivery tells it nothing twice; the event is stamped consumed
 * once the sink holds the facts.
 */
export async function applyCrmMarketingOptOutPush(payload: ModuleEventJobPayload): Promise<{ outcome: CrmOptOutPushOutcome; pushed: number }> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: CRM_MARKETING_OPTOUT_PUSH_JOB,
        discriminator: payload.outboxEventId,
    });
    const event = await runInTenantContext(ctx, (db) =>
        db.moduleOutboxEvent.findFirst({ where: { id: payload.outboxEventId, tenantId: ctx.tenantId }, select: { consumedAt: true } }),
    );
    if (!event || event.consumedAt) return { outcome: 'ALREADY_CONSUMED', pushed: 0 };
    let outcome: CrmOptOutPushOutcome;
    let pushed = 0;
    if (!PUSH_ENTITIES.has(payload.entityType) || !isRecordId(payload.entityId)) {
        outcome = 'NOT_A_FACT';
    } else {
        // The provider's side: its own transaction, as a call to it would be.
        const result = await runInTenantContext(ctx, async (db) => {
            const entries = await entriesFor(db, ctx.tenantId, payload.entityType, payload.entityId);
            if (entries === null) return { outcome: 'NOT_FOUND' as const, pushed: 0 };
            if (entries.length === 0) return { outcome: 'NOTHING_TO_PUSH' as const, pushed: 0 };
            return { outcome: 'PUSHED' as const, pushed: await recordSinkEntriesInTx(db, ctx.tenantId, entries) };
        });
        outcome = result.outcome;
        pushed = result.pushed;
    }
    const consumed = await runInTenantContext(ctx, (db) => consumeModuleEventInTx(db, ctx, payload.outboxEventId));
    return consumed ? { outcome, pushed } : { outcome: 'ALREADY_CONSUMED', pushed: 0 };
}

// ─── Pushes not yet applied ──────────────────────────────────────────────

/** How many owed facts one run hands to the sink. */
export const CRM_OWED_PUSH_RUN_MAX = 200;

/**
 * Every e-mail suppression or consent fact of the workspace the sink does not
 * hold, oldest first: what a push held back, paused, lost or still waiting
 * for its job has not told it. Read from the facts, not from the outbox, so a
 * push whose event is gone is owed all the same; a pushed fact leaves the
 * list, so a run reads only what is still owed.
 */
const OWED_FACTS_SQL = `
SELECT f."originKind", f."id"
  FROM (
        SELECT 'CrmSuppression' AS "originKind", s."id", s."occurredAt"
          FROM "CrmSuppression" s
         WHERE s."tenantId" = $1 AND s."channel" = 'EMAIL'
           AND NOT EXISTS (SELECT 1 FROM "CrmMarketingSinkEntry" e
                            WHERE e."tenantId" = s."tenantId" AND e."originKind" = 'CrmSuppression' AND e."originFactId" = s."id")
        UNION ALL
        SELECT 'CrmConsentEvent' AS "originKind", c."id", c."occurredAt"
          FROM "CrmConsentEvent" c
         WHERE c."tenantId" = $1 AND c."channel" = 'EMAIL'
           AND NOT EXISTS (SELECT 1 FROM "CrmMarketingSinkEntry" e
                            WHERE e."tenantId" = c."tenantId" AND e."originKind" = 'CrmConsentEvent' AND e."originFactId" = c."id")
       ) f
 ORDER BY f."occurredAt" ASC, f."id" ASC
 LIMIT $2`;

/**
 * Hand the sink every e-mail stop, lift, withdrawal and grant it does not
 * hold, at most `max` facts in one run, in the sink's own transaction, as a
 * push would. The outbox is left as it is (a held-back event is never
 * published or consumed, and a waiting push still runs, telling the sink
 * nothing new); the sink keeps a fact once, by its id, so a second run, or a
 * push that runs after all, tells it nothing twice. `more` says that facts
 * remain beyond `max`.
 */
export async function pushOwedOptOuts(
    ctx: RequestContext,
    options: { max?: number } = {},
): Promise<{ facts: number; pushed: number; more: boolean }> {
    const max = Math.max(1, Math.min(options.max ?? CRM_OWED_PUSH_RUN_MAX, 1000));
    return runInTenantContext(ctx, async (db) => {
        const owed = await db.$queryRawUnsafe<Array<{ originKind: string; id: string }>>(OWED_FACTS_SQL, ctx.tenantId, max + 1);
        const facts = owed.slice(0, max);
        if (facts.length === 0) return { facts: 0, pushed: 0, more: false };
        const idsOf = (kind: string) => facts.filter((f) => f.originKind === kind).map((f) => f.id);
        const suppressionIds = idsOf('CrmSuppression');
        const consentIds = idsOf('CrmConsentEvent');
        const suppressions = suppressionIds.length
            ? await db.crmSuppression.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: suppressionIds } },
                  take: suppressionIds.length,
                  select: SUPPRESSION_FACT,
              })
            : [];
        const consents = consentIds.length
            ? await db.crmConsentEvent.findMany({
                  where: { tenantId: ctx.tenantId, id: { in: consentIds } },
                  take: consentIds.length,
                  select: CONSENT_FACT,
              })
            : [];
        const entries = [...suppressions.map((row) => suppressionEntry(row)), ...consents.map((f) => consentEntry(f))];
        return { facts: facts.length, pushed: await recordSinkEntriesInTx(db, ctx.tenantId, entries), more: owed.length > max };
    });
}
