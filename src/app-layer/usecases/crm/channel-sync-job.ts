/**
 * The `crm-channel-sync` job (Inflect Business P08.2, P08.3): one published
 * outbox event asks for one connection to be read, a mailbox into the inbox
 * (`syncCrmMailbox`) or a calendar's busy times into CRM (`syncCrmCalendar`),
 * as the workspace's system principal. The workspace comes from the outbox
 * row; the kind is read from the connection when the job runs.
 */
import { runInTenantContext } from '@/lib/db-context';
import { consumeModuleEventInTx, type ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { CRM_CHANNEL_SYNC_JOB } from './channel-sync';
import { syncCrmMailbox, type CrmMailboxSyncOutcome } from './mail-sync';
import { syncCrmCalendar, type CrmCalendarSyncOutcome } from './calendar-sync';

export type CrmChannelSyncJobOutcome = CrmMailboxSyncOutcome | CrmCalendarSyncOutcome | 'ALREADY_CONSUMED' | 'NOT_A_CONNECTION';

/**
 * Apply one published `crm-channel-sync` event. An event already applied is
 * not read again; the event is stamped consumed once the synchronisation has
 * finished (whatever it found), and a synchronisation that throws leaves it
 * for the job's retry, which writes nothing twice.
 */
export async function applyCrmChannelSync(payload: ModuleEventJobPayload): Promise<CrmChannelSyncJobOutcome> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: payload.tenantId,
        job: CRM_CHANNEL_SYNC_JOB,
        discriminator: payload.outboxEventId,
    });
    const found = await runInTenantContext(ctx, async (db) => {
        const event = await db.moduleOutboxEvent.findFirst({
            where: { id: payload.outboxEventId, tenantId: ctx.tenantId },
            select: { consumedAt: true },
        });
        const connection = payload.entityType === 'CrmChannelConnection'
            ? await db.crmChannelConnection.findFirst({
                  where: { id: payload.entityId, tenantId: ctx.tenantId },
                  select: { kind: true },
              })
            : null;
        return { event, connection };
    });
    if (!found.event || found.event.consumedAt) return 'ALREADY_CONSUMED';
    let outcome: CrmChannelSyncJobOutcome;
    if (payload.entityType !== 'CrmChannelConnection') outcome = 'NOT_A_CONNECTION';
    else if (!found.connection) outcome = 'NOT_FOUND';
    else if (found.connection.kind === 'CALENDAR') outcome = (await syncCrmCalendar(ctx, payload.entityId)).outcome;
    else outcome = (await syncCrmMailbox(ctx, payload.entityId)).outcome;
    const consumed = await runInTenantContext(ctx, (db) => consumeModuleEventInTx(db, ctx, payload.outboxEventId));
    return consumed ? outcome : 'ALREADY_CONSUMED';
}
