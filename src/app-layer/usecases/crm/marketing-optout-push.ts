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
 */
import type { CrmContactChannel } from '@prisma/client';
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

/** What the sink is told about the facts an event names. */
async function entriesFor(db: PrismaTx, tenantId: string, entityType: string, entityId: string): Promise<CrmSinkEntryInput[] | null> {
    if (entityType === 'CrmSuppression') {
        const row = await db.crmSuppression.findFirst({
            where: { tenantId, id: entityId },
            select: { id: true, channel: true, contactHash: true, addressHint: true, kind: true, suppressionCode: true, occurredAt: true },
        });
        if (!row) return null;
        if (row.channel !== 'EMAIL') return [];
        const stop = row.kind === 'SUPPRESSED';
        return [
            {
                kind: stop ? 'SUPPRESSED' : 'UNSUPPRESSED',
                originKind: 'CrmSuppression',
                originFactId: row.id,
                contactHash: row.contactHash,
                purposeKey: null,
                originCode: stop ? row.suppressionCode : null,
                addressHint: stop ? row.addressHint : null,
                originOccurredAt: row.occurredAt,
            },
        ];
    }
    const where =
        entityType === 'CrmConsentEvent'
            ? { tenantId, id: entityId, channel: 'EMAIL' as const }
            : { tenantId, submissionId: entityId, channel: 'EMAIL' as const, kind: 'GRANTED' as const };
    const facts = await db.crmConsentEvent.findMany({
        where,
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        // A submission grants at most one consent per purpose its form asks.
        take: 50,
        select: { id: true, contactHash: true, purposeKey: true, kind: true, withdrawalCode: true, occurredAt: true },
    });
    if (entityType === 'CrmConsentEvent' && facts.length === 0) {
        const exists = await db.crmConsentEvent.findFirst({ where: { tenantId, id: entityId }, select: { id: true } });
        return exists ? [] : null;
    }
    return facts.map((f) => ({
        kind: f.kind,
        originKind: 'CrmConsentEvent' as const,
        originFactId: f.id,
        contactHash: f.contactHash,
        purposeKey: f.purposeKey,
        originCode: f.kind === 'WITHDRAWN' ? f.withdrawalCode : null,
        addressHint: null,
        originOccurredAt: f.occurredAt,
    }));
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
