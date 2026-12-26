/**
 * WHICH PROPOSALS AND RUNS ABOUT A MODULE'S RECORDS A READER MAY SEE (Islestone
 * module 8.4c).
 *
 * The queue of what agents proposed and the pages of agents' runs are the
 * Platform's, and two kinds of rows in them are about a module's records: what an
 * agent proposed for the module, and the run of an agent the module asked for. The
 * module may have closed the group of records such a row is about to some of its
 * people (a private project of PM), and the Platform's readers include people with
 * no role in the module at all. So every such reader asks here, and here the
 * module's declared hook is asked (`src/lib/modules/record-scopes.ts`), by ids and
 * never by its tables.
 *
 * A row about a closed group is left out WHOLE: it is in no list and no count, its
 * page answers as one that never was, and nobody decides, resumes or stops it who
 * cannot see it. Nothing is cut out of a row that is shown, so nothing has to be
 * found in its text.
 *
 * Whatever a hidden run proposed is hidden with it, whichever module or register it
 * is about: the run read the closed records, and wrote the proposal from them.
 *
 * WHILE NOTHING IS CLOSED every query below is the one its reader made before, and one
 * cheap read is asked beside it: in a workspace that holds the module, what is closed;
 * in one that does not, whether it still keeps a run of the module. A list of runs asks
 * neither until a run of the module is among its rows.
 *
 * Numbers that name no record (an agent's month, the governance reports, the runs in
 * flight) count every row, for whoever may read them.
 */
import type { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { notFound } from '@/lib/errors/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { MODULES_WITH_SCOPES, recordScopesOf } from '@/lib/modules/record-scopes';

/** What a run's row says it is about; every reader of a run selects these two. */
export const RUN_ABOUT = { sourceModule: true, moduleScopeId: true } as const;

/** A row about a module's record, or about none (`sourceModule` null). */
interface AboutARecord {
    readonly sourceModule: GrantedModuleId | null;
    readonly moduleScopeId: string | null;
}

/** Per module with something hidden from this reader, the groups that are. A module that hides nothing from them is absent. */
type HiddenGroups = ReadonlyMap<GrantedModuleId, ReadonlySet<string>>;

const holds = (ctx: RequestContext, module: GrantedModuleId): boolean => ctx.heldModules?.includes(module) ?? false;

/**
 * Every closed group of a module: what somebody without a role in it may not see. Asked
 * as if the workspace held the module, in a transaction of its own, because its records
 * are read by no other request, and a run stays after the module is switched off. What
 * was closed stays closed then, and to everybody.
 */
async function closedGroups(ctx: RequestContext, module: GrantedModuleId): Promise<ReadonlySet<string>> {
    const nobody: RequestContext = { ...ctx, heldModules: [module], moduleRoles: undefined };
    return runInTenantContext(nobody, async (db) => (await recordScopesOf(module))?.hiddenFrom(db, nobody) ?? new Set<string>());
}

async function hiddenGroups(db: PrismaTx, ctx: RequestContext, modules: readonly GrantedModuleId[]): Promise<HiddenGroups> {
    const found = new Map<GrantedModuleId, ReadonlySet<string>>();
    for (const asked of modules) {
        // guardrail-allow: n+1 — one question for each module that has groups to close: one today.
        const hidden = holds(ctx, asked) ? await (await recordScopesOf(asked))?.hiddenFrom(db, ctx) : await closedGroups(ctx, asked);
        if (hidden && hidden.size > 0) found.set(asked, hidden);
    }
    return found;
}

/** Whether the workspace keeps a run any module asked for (the partial index `WorkflowRun_of_a_module`). */
const keepsModuleRun = async (db: PrismaTx, ctx: RequestContext): Promise<boolean> =>
    (await db.workflowRun.findFirst({ where: { tenantId: ctx.tenantId, sourceModule: { not: null } }, select: { id: true } })) !== null;

/**
 * The rows about nothing that is hidden. Written as what IS shown: a module's row
 * that does not say its group equals no group, so it is left out, as is one of a
 * build that did not write it yet.
 */
function shownWhere(hidden: HiddenGroups) {
    return {
        OR: [
            { sourceModule: null },
            { sourceModule: { notIn: [...hidden.keys()] } },
            ...[...hidden].map(([sourceModule, groups]) => ({ sourceModule, moduleScopeId: { notIn: [...groups] } })),
        ],
    };
}

const isHidden = (hidden: HiddenGroups, row: AboutARecord): boolean => {
    const groups = row.sourceModule === null ? undefined : hidden.get(row.sourceModule);
    return groups !== undefined && (row.moduleScopeId === null || groups.has(row.moduleScopeId));
};

// ─── Proposals ────────────────────────────────────────────────────────────

/**
 * What a query of proposals adds so that none about a closed record is in it: nothing
 * at all while none is hidden from this reader. It does not ask whether they may read
 * the module's proposals to begin with; `visibleProposalWhere` does both.
 *
 * A workspace that gave the module up shows none of its proposals to anybody, but what
 * a run of the module proposed for another register still waits there.
 */
export async function withoutClosedProposals(db: PrismaTx, ctx: RequestContext): Promise<Pick<Prisma.AgentProposalWhereInput, 'AND'>> {
    const held = MODULES_WITH_SCOPES.filter((module) => holds(ctx, module));
    const hidden = await hiddenGroups(db, ctx, held.length < MODULES_WITH_SCOPES.length && (await keepsModuleRun(db, ctx)) ? MODULES_WITH_SCOPES : held);
    if (hidden.size === 0) return {};
    const shown = shownWhere(hidden);
    return { AND: [shown, { OR: [{ runId: null }, { run: { is: shown } }] }] };
}

// ─── Runs ─────────────────────────────────────────────────────────────────

const modulesOf = (rows: readonly AboutARecord[]): GrantedModuleId[] => MODULES_WITH_SCOPES.filter((module) => rows.some((r) => r.sourceModule === module));

/**
 * A list of runs, with those this reader may not see left out by the query, so that a
 * page is as long as it would be without them. `read` is called with nothing to add,
 * and once more only where a module's run is among the rows and something is hidden.
 */
export async function readShownRuns<Row extends AboutARecord>(db: PrismaTx, ctx: RequestContext, read: (shown: Prisma.WorkflowRunWhereInput) => Promise<Row[]>): Promise<Row[]> {
    const rows = await read({});
    if (modulesOf(rows).length === 0) return rows;
    // Every module with groups, not only those among the rows: the second read may bring others.
    const hidden = await hiddenGroups(db, ctx, MODULES_WITH_SCOPES);
    return rows.some((row) => isHidden(hidden, row)) ? read(shownWhere(hidden)) : rows;
}

/** Whether this reader may not see the run whose row was read. Then it is to them a run that never was. */
export async function isRunHidden(db: PrismaTx, ctx: RequestContext, run: AboutARecord): Promise<boolean> {
    const modules = modulesOf([run]);
    return modules.length > 0 && isHidden(await hiddenGroups(db, ctx, modules), run);
}

/** Of these runs' ids, those this reader may not see: for rows that name a run and are not one. */
export async function hiddenRunsAmong(db: PrismaTx, ctx: RequestContext, runIds: readonly string[]): Promise<ReadonlySet<string>> {
    const ids = [...new Set(runIds)];
    if (ids.length === 0) return new Set();
    const rows = await db.workflowRun.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids }, sourceModule: { not: null } },
        select: { id: true, ...RUN_ABOUT },
        take: ids.length,
    });
    if (rows.length === 0) return new Set();
    const hidden = await hiddenGroups(db, ctx, modulesOf(rows));
    return new Set(rows.flatMap((row) => (isHidden(hidden, row) ? [row.id] : [])));
}

/** Refuse, as for a run that never was, whoever would act on a run they may not see (404). */
export async function assertRunShown(ctx: RequestContext, run: AboutARecord): Promise<void> {
    if (await runInTenantContext(ctx, (db) => isRunHidden(db, ctx, run))) throw notFound('Workflow run not found');
}

/**
 * Whether what a run or a proposal says may not go where anybody could read it: into
 * what its agent remembers for its later runs, out of the workspace, or into the audit
 * log. It is about a group of records that is closed now, to whomever it is open.
 */
export async function isAboutClosed(ctx: RequestContext, row: AboutARecord): Promise<boolean> {
    if (modulesOf([row]).length === 0) return false;
    const closed = await closedGroups(ctx, row.sourceModule!);
    return closed.size > 0 && (row.moduleScopeId === null || closed.has(row.moduleScopeId));
}
