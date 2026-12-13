/**
 * A WORKSPACE TURNS SENDING ITS AGENT RUNS TO MICROSOFT AGENT 365 ON OR OFF
 * (Step 3a of `docs/microsoft-agent-365-integration-design.md`, #6338; owner
 * decisions 2026-12-12 and 2026-12-13).
 *
 * THE ONE WRITER of `TenantSecuritySettings.agent365TelemetryEnabled` and of
 * the acknowledgement beside it. Its route carries a literal
 * `requirePermission('admin.tenant_lifecycle')`, and this usecase asks the same
 * key again and asks that the caller is a PERSON in their own session: an API
 * key, an agent and a job are refused, whatever they hold. The export sends
 * run content (the run's input, model replies, tool arguments and the final
 * summary) into the customer's own Microsoft tenant, where Microsoft acts for
 * the customer (owner decision 2026-12-13): that is a decision an owner takes
 * knowingly, never one a credential or a schedule takes.
 *
 * TURNING IT ON requires `acknowledged: true` (`AGENT365_TELEMETRY_NOT_ACKNOWLEDGED`)
 * and exactly one enabled `microsoft-agent-365` connection
 * (`AGENT365_TELEMETRY_NO_CONNECTION` / `_AMBIGUOUS_CONNECTION`): an export
 * with nowhere to go is not offered. The acknowledgement records who and
 * when; a CHECK refuses the setting on without them.
 *
 * TURNING IT OFF is always allowed, and cancels every PENDING export in the
 * same transaction (`CANCELLED`, reason `TELEMETRY_DISABLED`), so nothing the
 * owner has just stopped is sent afterwards. The exporter asks the setting
 * again before it sends, for a row it already holds.
 *
 * Every change is audited (`AGENT365_TELEMETRY_CHANGED`, category `access`).
 */
import { logEvent } from '@/app-layer/events/audit';
import { MICROSOFT_AGENT_365_PROVIDER_ID } from '@/app-layer/integrations/providers/microsoft-agent-365';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError, forbidden } from '@/lib/errors/types';

/** What the owner's section shows. */
export interface Agent365TelemetrySetting {
    readonly enabled: boolean;
    /** When the owner last acknowledged where run content goes, if ever. */
    readonly acknowledgedAt: string | null;
    /** The workspace's Agent 365 blueprint connections, enabled ones only. */
    readonly connection: 'CONNECTED' | 'NONE' | 'AMBIGUOUS';
    /** Registered agents with an ACTIVE Entra agent identity: only their runs are sent. */
    readonly activeIdentities: number;
    /** Exports waiting to be sent. */
    readonly pendingExports: number;
    /** Exports settled in the last 30 days, by how they ended (Step 3b). */
    readonly recent: Agent365TelemetryRecent;
}

/** The last 30 days of settled exports. Counts and Inflect's own codes only. */
export interface Agent365TelemetryRecent {
    readonly sent: number;
    /** Settled without reaching Microsoft's sinks: rejected, refused, not eligible or failed. */
    readonly notSent: number;
    /** The most recent reason a run was not sent, or null. */
    readonly lastProblem: { readonly status: string; readonly reason: string | null; readonly at: string } | null;
}

/** How far back the section's tally reads. */
export const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const NOT_SENT_STATUSES = ['REJECTED', 'REFUSED', 'NOT_ELIGIBLE', 'FAILED'];

export type Agent365TelemetryRefusal =
    | 'AGENT365_TELEMETRY_NOT_ACKNOWLEDGED'
    | 'AGENT365_TELEMETRY_NO_CONNECTION'
    | 'AGENT365_TELEMETRY_AMBIGUOUS_CONNECTION';

const REFUSAL_MESSAGE: Record<Agent365TelemetryRefusal, string> = {
    AGENT365_TELEMETRY_NOT_ACKNOWLEDGED:
        'Confirm that agent run content will be sent to your Microsoft tenant before turning this on.',
    AGENT365_TELEMETRY_NO_CONNECTION:
        'Connect your Microsoft Agent 365 blueprint on Admin → Integrations before turning this on.',
    AGENT365_TELEMETRY_AMBIGUOUS_CONNECTION:
        'More than one Microsoft Agent 365 connection is enabled. Keep exactly one enabled, then try again.',
};

/** OWNER-tier, and a person in their own session. */
function assertOwnerPerson(ctx: RequestContext): void {
    if (!ctx.appPermissions?.admin?.tenant_lifecycle) {
        throw forbidden('Only an owner can view or change whether agent runs are sent to Microsoft Agent 365.', {
            reason: 'AGENT365_TELEMETRY_IS_OWNER_TIER',
        });
    }
    // A context with no actor type is a signed-in person's (`logEvent` reads it as USER).
    if (ctx.apiKeyId || ctx.agentId || (ctx.actorType !== undefined && ctx.actorType !== 'USER')) {
        throw forbidden(
            'Whether agent runs are sent to Microsoft Agent 365 is decided by a person in their own session, never by '
                + 'an API key, an agent or a scheduled job.',
            { reason: 'AGENT365_TELEMETRY_NOT_A_PERSON' },
        );
    }
}

async function readSetting(ctx: RequestContext): Promise<Agent365TelemetrySetting> {
    return runInTenantContext(ctx, async (db) => {
        const settings = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { agent365TelemetryEnabled: true, agent365TelemetryAcknowledgedAt: true },
        });
        const connections = await db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId, provider: MICROSOFT_AGENT_365_PROVIDER_ID, isEnabled: true },
            select: { id: true },
            take: 2,
        });
        const activeIdentities = await db.agentEntraIdentity.count({
            where: { tenantId: ctx.tenantId, state: 'ACTIVE' },
        });
        const pendingExports = await db.agent365TelemetryExport.count({
            where: { tenantId: ctx.tenantId, status: 'PENDING' },
        });
        const since = new Date(Date.now() - RECENT_WINDOW_MS);
        const sent = await db.agent365TelemetryExport.count({
            where: { tenantId: ctx.tenantId, status: 'SENT', settledAt: { gte: since } },
        });
        const notSent = await db.agent365TelemetryExport.count({
            where: { tenantId: ctx.tenantId, status: { in: NOT_SENT_STATUSES }, settledAt: { gte: since } },
        });
        const last = await db.agent365TelemetryExport.findFirst({
            where: { tenantId: ctx.tenantId, status: { in: NOT_SENT_STATUSES }, settledAt: { gte: since } },
            orderBy: { settledAt: 'desc' },
            select: { status: true, outcomeReason: true, settledAt: true },
        });
        return {
            enabled: settings?.agent365TelemetryEnabled ?? false,
            acknowledgedAt: settings?.agent365TelemetryAcknowledgedAt?.toISOString() ?? null,
            connection: connections.length === 0 ? 'NONE' : connections.length > 1 ? 'AMBIGUOUS' : 'CONNECTED',
            activeIdentities,
            pendingExports,
            recent: {
                sent,
                notSent,
                lastProblem: last?.settledAt
                    ? { status: last.status, reason: last.outcomeReason, at: last.settledAt.toISOString() }
                    : null,
            },
        };
    });
}

/** The setting, for the owner's section. */
export async function getAgent365TelemetrySetting(ctx: RequestContext): Promise<Agent365TelemetrySetting> {
    assertOwnerPerson(ctx);
    return readSetting(ctx);
}

export interface Agent365TelemetryChange {
    readonly enabled: boolean;
    /** Required true to turn the export on; ignored when turning it off. */
    readonly acknowledged?: boolean;
}

export interface Agent365TelemetryResult {
    readonly setting: Agent365TelemetrySetting;
    /** Pending exports a turn-off cancelled; 0 otherwise. */
    readonly cancelledExports: number;
}

/** Turn sending this workspace's agent runs to Agent 365 on or off. */
export async function setAgent365Telemetry(
    ctx: RequestContext,
    change: Agent365TelemetryChange,
): Promise<Agent365TelemetryResult> {
    assertOwnerPerson(ctx);
    const before = await readSetting(ctx);
    if (before.enabled === change.enabled) return { setting: before, cancelledExports: 0 };

    if (change.enabled) {
        const refusal: Agent365TelemetryRefusal | null =
            change.acknowledged !== true
                ? 'AGENT365_TELEMETRY_NOT_ACKNOWLEDGED'
                : before.connection === 'NONE'
                  ? 'AGENT365_TELEMETRY_NO_CONNECTION'
                  : before.connection === 'AMBIGUOUS'
                    ? 'AGENT365_TELEMETRY_AMBIGUOUS_CONNECTION'
                    : null;
        if (refusal) throw new ConflictError(REFUSAL_MESSAGE[refusal], { reason: refusal });
    }

    const now = new Date();
    const cancelledExports = await runInTenantContext(ctx, async (db) => {
        const acknowledgement = change.enabled
            ? { agent365TelemetryAcknowledgedAt: now, agent365TelemetryAcknowledgedByUserId: ctx.userId }
            : {};
        await db.tenantSecuritySettings.upsert({
            where: { tenantId: ctx.tenantId },
            create: { tenantId: ctx.tenantId, agent365TelemetryEnabled: change.enabled, ...acknowledgement },
            update: { agent365TelemetryEnabled: change.enabled, ...acknowledgement },
        });
        const cancelled = change.enabled
            ? { count: 0 }
            : await db.agent365TelemetryExport.updateMany({
                  where: { tenantId: ctx.tenantId, status: 'PENDING' },
                  data: { status: 'CANCELLED', outcomeReason: 'TELEMETRY_DISABLED', settledAt: now },
              });
        await logEvent(db, ctx, {
            action: 'AGENT365_TELEMETRY_CHANGED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: change.enabled
                ? 'Turned on sending agent runs to Microsoft Agent 365'
                : 'Turned off sending agent runs to Microsoft Agent 365',
            // `access`: this decides whether run content leaves for the
            // customer's Microsoft tenant.
            detailsJson: {
                category: 'access',
                operation: change.enabled ? 'grant' : 'revoke',
                summary: change.enabled ? 'Agent 365 telemetry: on' : 'Agent 365 telemetry: off',
            },
            metadata: { from: before.enabled, to: change.enabled, cancelledExports: cancelled.count },
        });
        return cancelled.count;
    });

    return { setting: await readSetting(ctx), cancelledExports };
}
