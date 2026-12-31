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

/** One tool a run called whose results are, or may be, a person's own: which run, and whose module's tool it is. */
interface PersonalCall {
    readonly runId: string;
    /** `null` when it is no module's own tool: `list_tasks`, Work IQ, or a connection that cannot say. */
    readonly module: ReturnType<typeof moduleOfMcpTool>;
}

/** Of these tools, those whose results are, or may be, a person's own, each with the module whose tool it is. */
async function personalTools(db: PrismaTx, tenantId: string, tools: readonly string[]): Promise<ReadonlyMap<string, PersonalCall['module']>> {
    const connectionIds = [...new Set(tools.flatMap((tool) => parseExternalToolName(tool)?.connectionId ?? []))];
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
    return new Map(tools.filter(personal).map((tool) => [tool, moduleOfMcpTool(tool)]));
}

/** What these runs' step ledgers show of reads that are, or may be, a person's own. */
async function personalCalls(db: PrismaTx, tenantId: string, runIds: readonly string[]): Promise<PersonalCall[]> {
    if (runIds.length === 0) return [];
    const calls = await db.workflowStep.groupBy({
        by: ['runId', 'toolCalled'],
        where: { tenantId, runId: { in: [...runIds] }, toolCalled: { not: null } },
    });
    const tools = await personalTools(db, tenantId, [...new Set(calls.flatMap((c) => c.toolCalled ?? []))]);
    return calls.flatMap((c) => {
        const owner = c.toolCalled === null ? undefined : tools.get(c.toolCalled);
        return owner === undefined ? [] : [{ runId: c.runId, module: owner }];
    });
}

/** Of the runs that never recorded it, those whose step ledger does not show they read nothing personal. */
async function unrecordedPersonalRuns(db: PrismaTx, tenantId: string, runIds: readonly string[]): Promise<Set<string>> {
    return new Set((await personalCalls(db, tenantId, runIds)).map((c) => c.runId));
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

/**
 * Which of these runs read a person's own data anywhere but in `module`.
 *
 * A module that asked for a run about one of its records (Islestone module
 * 6.3c) shows the answer beside that record, to whoever the module lets see it.
 * What the run read in the module is the module's own to show there; what it
 * read in another module, or in the person's mail, is not, and that text stays
 * with the run. A run marked as having read such data whose ledger does not
 * show where is judged as one that read it elsewhere.
 */
export async function runsWithPersonalDataBeyond(
    db: PrismaTx,
    tenantId: string,
    runIds: readonly string[],
    module: NonNullable<PersonalCall['module']>,
): Promise<ReadonlySet<string>> {
    const { ids, personal } = await readRuns(db, tenantId, runIds);
    const calls = await personalCalls(db, tenantId, [...personal]);
    const accounted = new Set(calls.map((c) => c.runId));
    const elsewhere = new Set(calls.flatMap((c) => (c.module === module ? [] : [c.runId])));
    return new Set(ids.filter((id) => personal.has(id) && (elsewhere.has(id) || !accounted.has(id))));
}

/**
 * Whether any of these tools reads a person's own data anywhere but in
 * `module`: for an agent that works through a key of its own, where no ledger
 * says what one piece of its work has read.
 */
export async function toolsReadPersonalDataBeyond(
    db: PrismaTx,
    tenantId: string,
    tools: readonly string[],
    module: NonNullable<PersonalCall['module']>,
): Promise<boolean> {
    return [...(await personalTools(db, tenantId, tools)).values()].some((owner) => owner !== module);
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
