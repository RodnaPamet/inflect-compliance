/**
 * WHO MAY READ THE TEXT OF A RUN THAT READ A PERSON'S OWN DATA.
 *
 * A run acts for the person it was started by. When it read a module's
 * records or that person's mail and files (`@/lib/mcp/personal-reads`), the
 * text it recorded can repeat them: its step inputs and results, its context,
 * the model's words on the decision log, the files its programs wrote. Holding
 * the key to the run page or the decision log is standing over the RECORD, not
 * over that data. So those columns are shown to the person the run acted for
 * and to nobody else, and every other reader is told they are withheld.
 *
 * Every reader of run text asks here. A run that cannot be found, or cannot
 * show that it read nothing of the kind, is judged as one that did.
 */
import { isWorkIqServerUrl } from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { isExternalToolName, parseExternalToolName } from '@/lib/mcp/external-tool-name';
import { moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';

/**
 * No release before this day held a module's record or could read Work IQ, so
 * nothing recorded earlier can repeat either. Only rows that do not say for
 * themselves are judged by it.
 */
export const PERSONAL_SOURCES_SINCE = new Date('2026-12-13T00:00:00.000Z');

/** The columns of a run the rule reads. */
export interface RunAudience {
    readonly startedByUserId: string | null;
    readonly triggeredViaKeyId: string | null;
}

/** Is this caller the person the run acted for: in their own session, or through the very key that started it? */
function isRunsOwnReader(ctx: RequestContext, run: RunAudience): boolean {
    if (ctx.userId !== run.startedByUserId) return false;
    return (ctx.apiKeyId ?? null) === null ? (ctx.agentId ?? null) === null : ctx.apiKeyId === run.triggeredViaKeyId;
}

interface RunRow extends RunAudience {
    readonly id: string;
    readonly readPersonalData: boolean | null;
    readonly startedAt: Date;
}

/** Of the runs that never recorded it, those whose step ledger does not show they read nothing personal. */
async function unrecordedPersonalRuns(db: PrismaTx, tenantId: string, runIds: readonly string[]): Promise<Set<string>> {
    if (runIds.length === 0) return new Set();
    const calls = await db.workflowStep.groupBy({
        by: ['runId', 'toolCalled'],
        where: { tenantId, runId: { in: [...runIds] }, toolCalled: { not: null } },
    });
    const connectionIds = [
        ...new Set(calls.flatMap((c) => (c.toolCalled ? (parseExternalToolName(c.toolCalled)?.connectionId ?? []) : []))),
    ];
    const connections = connectionIds.length
        ? await db.integrationConnection.findMany({
              where: { tenantId, id: { in: connectionIds } },
              select: { id: true, configJson: true },
              take: connectionIds.length,
          })
        : [];
    // Known NOT to be Work IQ. A connection that is gone cannot say, so its runs stay withheld.
    const workspaceServers = new Set(
        connections.flatMap((c) => (isWorkIqServerUrl((c.configJson as { url?: unknown } | null)?.url) ? [] : [c.id])),
    );
    const personal = (tool: string): boolean => {
        // `list_tasks` returns a module's tasks beside the workspace's own, and the ledger names only the tool.
        if (tool === 'list_tasks' || moduleOfMcpTool(tool) !== null) return true;
        if (!isExternalToolName(tool)) return false;
        const connectionId = parseExternalToolName(tool)?.connectionId;
        return connectionId === undefined || !workspaceServers.has(connectionId);
    };
    return new Set(calls.flatMap((c) => (c.toolCalled && personal(c.toolCalled) ? [c.runId] : [])));
}

async function readRuns(db: PrismaTx, tenantId: string, runIds: readonly string[]) {
    const ids = [...new Set(runIds)];
    if (ids.length === 0) return { ids, runs: new Map<string, RunRow>(), personal: new Set<string>() };
    const rows: RunRow[] = await db.workflowRun.findMany({
        where: { tenantId, id: { in: ids } },
        select: { id: true, readPersonalData: true, startedAt: true, startedByUserId: true, triggeredViaKeyId: true },
        take: ids.length,
    });
    const runs = new Map(rows.map((r) => [r.id, r]));
    const unrecorded = await unrecordedPersonalRuns(
        db,
        tenantId,
        rows.flatMap((r) => (r.readPersonalData === null && r.startedAt >= PERSONAL_SOURCES_SINCE ? [r.id] : [])),
    );
    const personal = new Set(
        ids.filter((id) => !runs.has(id) || runs.get(id)?.readPersonalData === true || unrecorded.has(id)),
    );
    return { ids, runs, personal };
}

/** Which of these runs read a person's own data, whoever is asking. */
export async function runsWithPersonalData(
    db: PrismaTx,
    tenantId: string,
    runIds: readonly string[],
): Promise<ReadonlySet<string>> {
    return (await readRuns(db, tenantId, runIds)).personal;
}

/** Which of these runs keep their text from THIS caller. */
export async function runsWithheldFrom(
    db: PrismaTx,
    ctx: RequestContext,
    runIds: readonly string[],
): Promise<ReadonlySet<string>> {
    const { ids, runs, personal } = await readRuns(db, ctx.tenantId, runIds);
    return new Set(
        ids.filter((id) => {
            const run = runs.get(id);
            return personal.has(id) && !(run && isRunsOwnReader(ctx, run));
        }),
    );
}

/**
 * Does an assistant turn's row keep its text from this caller? The row says
 * whether the turn read a person's own data; one that does not say is shown
 * only to whoever asked, unless it was written before there was any to read.
 */
export function assistantTurnWithheldFrom(
    ctx: RequestContext,
    row: { readonly userId: string | null; readonly readPersonalData: boolean | null; readonly createdAt: Date },
): boolean {
    if (row.readPersonalData === false) return false;
    if (row.readPersonalData === null && row.createdAt < PERSONAL_SOURCES_SINCE) return false;
    const asked = row.userId !== null && row.userId === ctx.userId && !ctx.apiKeyId && !ctx.agentId;
    return !asked;
}
