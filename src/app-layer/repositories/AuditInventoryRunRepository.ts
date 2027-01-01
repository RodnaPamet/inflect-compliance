/**
 * THE ONLY WRITER of the calculations over whole lists (Infleqt Audit 7c):
 * `AuditInventoryRun`, what it read and what it found
 * (`tests/guards/audit-dataset-single-write-seam.test.ts`). A run is added by one
 * statement with everything of it, and set aside once; nothing else of it changes and
 * nothing is deleted.
 *
 * What is calculated is the caller's SQL (`AuditInventoryValuationSql.ts`), which reads
 * the client's data and writes nothing.
 */
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { PrismaTx } from '@/lib/db-context';
import { RUNS_PER_AUDIT_READ, type RunProcedure } from '@/lib/audit-inventory/runs';
import type { RequestContext } from '../types';

type Ctx = Pick<RequestContext, 'tenantId'>;
type Actor = Pick<RequestContext, 'tenantId' | 'userId'>;
const { raw } = Prisma;

const WITH_SOURCES = { sources: { select: { datasetId: true, role: true, contentHash: true } } } as const satisfies Prisma.AuditInventoryRunInclude;
export type StoredRun = Prisma.AuditInventoryRunGetPayload<{ include: typeof WITH_SOURCES }>;
export type StoredResult = Prisma.AuditInventoryResultGetPayload<object>;
const WITH_LAST_DECISION = { decisions: { orderBy: { ordinal: 'desc' }, take: 1, select: { decisionCode: true, explained: true } } } as const satisfies Prisma.AuditInventoryResultInclude;
export type ResultWithDecision = Prisma.AuditInventoryResultGetPayload<{ include: typeof WITH_LAST_DECISION }>;
export type RunSourceRole = 'PRICE' | 'SALES' | 'PURCHASES' | 'MOVEMENTS';

export interface RunToAdd {
    auditId: string;
    number: number;
    procedure: RunProcedure;
    formulaVersion: number;
    stockDatasetId: string;
    stockDatasetHash: string;
    /** `YYYY-MM-DD`. */
    asAtOn: string;
    currency: string | null;
    parameters: object;
    warnings: readonly string[];
    commandKey: string;
    /** A comparison's count, and the mark of what was recorded in it then (7e). */
    countId?: string | null;
    standsOn?: string | null;
    sources: ReadonlyArray<{ datasetId: string; role: RunSourceRole; contentHash: string }>;
}

export class AuditInventoryRunRepository {
    /**
     * How the calculation is planned and how long it may take, until the transaction
     * ends. Every row of a file is read, so an index would only fetch them one by one,
     * and a merge would sort them first. Nothing is compiled: that takes longer than the read.
     */
    static async prepare(db: PrismaTx, timeoutMs: number): Promise<void> {
        await db.$queryRaw`
            SELECT set_config('statement_timeout', ${String(timeoutMs)}, true), set_config('work_mem', '64MB', true), set_config('jit', 'off', true),
                   set_config('max_parallel_workers_per_gather', '0', true), set_config('enable_nestloop', 'off', true), set_config('enable_mergejoin', 'off', true), set_config('enable_indexscan', 'off', true)`;
    }

    /** After it, for the reads of the answer. */
    static async planAsUsual(db: PrismaTx): Promise<void> {
        await db.$queryRaw`SELECT set_config('enable_nestloop', 'on', true), set_config('enable_mergejoin', 'on', true), set_config('enable_indexscan', 'on', true)`;
    }

    /**
     * Calculate, and keep the run with what it read and found, in one statement.
     * `calculation` stands after `WITH` and ends with `figures`, one row, and `listed`,
     * the rows to keep, whose columns are `columns` in this order.
     */
    static async add(db: PrismaTx, ctx: Actor, run: RunToAdd, calculation: Prisma.Sql, columns: readonly (keyof StoredResult)[]): Promise<string> {
        const id = randomUUID();
        const { sources } = run;
        await db.$queryRaw`
            WITH ${calculation},
                 made AS (
                    INSERT INTO "AuditInventoryRun" ("id", "tenantId", "auditId", "number", "procedure", "formulaVersion", "stockDatasetId", "stockDatasetHash", "asAtOn", "currency", "parameters", "figures", "warnings", "countId", "standsOn", "commandKey", "createdByUserId", "createdAt")
                    SELECT ${id}, ${ctx.tenantId}, ${run.auditId}, ${run.number}::int, ${run.procedure}, ${run.formulaVersion}::int, ${run.stockDatasetId}, ${run.stockDatasetHash}, ${run.asAtOn}::date, ${run.currency},
                           ${JSON.stringify(run.parameters)}::jsonb, f."figures", ${[...run.warnings]}::text[], ${run.countId ?? null}, ${run.standsOn ?? null}, ${run.commandKey}, ${ctx.userId}, now() AT TIME ZONE 'UTC'
                      FROM figures f),
                 read AS (
                    INSERT INTO "AuditInventoryRunSource" ("tenantId", "runId", "datasetId", "role", "contentHash")
                    SELECT ${ctx.tenantId}, ${id}, s."datasetId", s."role", s."contentHash"
                      FROM unnest(${sources.map(({ datasetId }) => datasetId)}::text[], ${sources.map(({ role }) => role)}::text[], ${sources.map(({ contentHash }) => contentHash)}::text[]) AS s("datasetId", "role", "contentHash"))
            INSERT INTO "AuditInventoryResult" ("tenantId", "runId", "procedure", ${raw(columns.map((column) => `"${column}"`).join(', '))})
            SELECT ${ctx.tenantId}, ${id}, ${run.procedure}, l.* FROM listed l`;
        return id;
    }

    static async get(db: PrismaTx, ctx: Ctx, runId: string): Promise<StoredRun | null> {
        return db.auditInventoryRun.findFirst({ where: { id: runId, tenantId: ctx.tenantId, audit: { deletedAt: null } }, include: WITH_SOURCES });
    }

    static async findByCommand(db: PrismaTx, ctx: Ctx, commandKey: string): Promise<StoredRun | null> {
        return db.auditInventoryRun.findUnique({ where: { tenantId_commandKey: { tenantId: ctx.tenantId, commandKey } }, include: WITH_SOURCES });
    }

    /** The number and procedure of each, for the way back from a finding or a request (7f). */
    static async namesOf(db: PrismaTx, ctx: Ctx, runIds: readonly string[]): Promise<Array<{ id: string; number: number; procedure: string }>> {
        if (runIds.length === 0) return [];
        return db.auditInventoryRun.findMany({ where: { tenantId: ctx.tenantId, id: { in: [...runIds] } }, select: { id: true, number: true, procedure: true }, take: runIds.length });
    }

    /** Of one procedure, the newest first. */
    static async listForAudit(db: PrismaTx, ctx: Ctx, auditId: string, procedure: RunProcedure): Promise<StoredRun[]> {
        return db.auditInventoryRun.findMany({ where: { tenantId: ctx.tenantId, auditId, procedure }, orderBy: { number: 'desc' }, take: RUNS_PER_AUDIT_READ, include: WITH_SOURCES });
    }

    /** Those of its procedure made after this one over the same rows, the newest first, those set aside left out. */
    static async madeAfter(db: PrismaTx, ctx: Ctx, run: Pick<StoredRun, 'auditId' | 'procedure' | 'stockDatasetHash' | 'number'>): Promise<Array<Pick<StoredRun, 'id' | 'number' | 'parameters'>>> {
        const { auditId, procedure, stockDatasetHash, number } = run;
        return db.auditInventoryRun.findMany({
            where: { tenantId: ctx.tenantId, auditId, procedure, stockDatasetHash, number: { gt: number }, setAsideAt: null },
            orderBy: { number: 'desc' },
            take: RUNS_PER_AUDIT_READ,
            select: { id: true, number: true, parameters: true },
        });
    }

    /** What the limits ask of every run of an audit, the newest first. */
    static async howMany(db: PrismaTx, ctx: Ctx, auditId: string): Promise<Array<{ number: number; procedure: string; live: boolean }>> {
        const runs = await db.auditInventoryRun.findMany({ where: { tenantId: ctx.tenantId, auditId }, orderBy: { number: 'desc' }, take: RUNS_PER_AUDIT_READ, select: { number: true, procedure: true, setAsideAt: true } });
        return runs.map(({ number, procedure, setAsideAt }) => ({ number, procedure, live: setAsideAt === null }));
    }

    /** What stands on a dataset: the runs that read it, as their list or beside it, and were not set aside. */
    static async standingOn(db: PrismaTx, ctx: Ctx, datasetId: string): Promise<Array<{ id: string; number: number; procedure: string }>> {
        return db.auditInventoryRun.findMany({
            where: { tenantId: ctx.tenantId, setAsideAt: null, OR: [{ stockDatasetId: datasetId }, { sources: { some: { datasetId } } }] },
            orderBy: { number: 'asc' },
            take: RUNS_PER_AUDIT_READ,
            select: { id: true, number: true, procedure: true },
        });
    }

    /** False: somebody set it aside meanwhile. */
    static async setAside(db: PrismaTx, ctx: Actor, runId: string, why: { code: string; note: string | null }): Promise<boolean> {
        const { count } = await db.auditInventoryRun.updateMany({
            where: { id: runId, tenantId: ctx.tenantId, setAsideAt: null },
            data: { setAsideAt: new Date(), setAsideByUserId: ctx.userId, setAsideCode: why.code, setAsideNote: why.note },
        });
        return count === 1;
    }

    // ─── What it found ───

    /** The rows of one outcome after this one, the largest first. `decided`: only those with a decision, or only those without. */
    /** `group`: of a margin, only the products listed under that product group, null for those that name none. */
    static async results(db: PrismaTx, ctx: Ctx, runId: string, outcome: string, after: number, most: number, decided?: boolean, group?: string | null): Promise<StoredResult[]> {
        const decisions = decided === undefined ? {} : { decisions: decided ? { some: {} } : { none: {} } };
        const inGroup = group === undefined ? {} : { productGroup: group };
        return db.auditInventoryResult.findMany({ where: { tenantId: ctx.tenantId, runId, outcome, rank: { gt: after }, ...decisions, ...inGroup }, orderBy: { rank: 'asc' }, take: most });
    }

    /** How many rows of one outcome a margin lists under one product group (8c). */
    static async countInGroup(db: PrismaTx, ctx: Ctx, runId: string, outcome: string, group: string | null): Promise<number> {
        return db.auditInventoryResult.count({ where: { tenantId: ctx.tenantId, runId, outcome, productGroup: group } });
    }

    /** Every row of a run, of every outcome: of a comparison, a row for each line of its count. */
    static async allOf(db: PrismaTx, ctx: Ctx, runId: string, most: number): Promise<StoredResult[]> {
        return db.auditInventoryResult.findMany({ where: { tenantId: ctx.tenantId, runId }, orderBy: [{ outcome: 'asc' }, { rank: 'asc' }], take: most });
    }

    static async result(db: PrismaTx, ctx: Ctx, runId: string, outcome: string, rank: number): Promise<StoredResult | null> {
        return db.auditInventoryResult.findUnique({ where: { tenantId_runId_outcome_rank: { tenantId: ctx.tenantId, runId, outcome, rank } } });
    }

    /** These rows of one run, those that are not there left out. */
    static async resultsOf(db: PrismaTx, ctx: Ctx, runId: string, keys: ReadonlyArray<{ outcome: string; rank: number }>): Promise<StoredResult[]> {
        if (keys.length === 0) return [];
        return db.auditInventoryResult.findMany({ where: { tenantId: ctx.tenantId, runId, OR: keys.map(({ outcome, rank }) => ({ outcome, rank })) }, orderBy: [{ outcome: 'asc' }, { rank: 'asc' }], take: keys.length });
    }

    /** Everything these runs list of one item, each with the last decision about it. */
    static async resultsOfItem(db: PrismaTx, ctx: Ctx, runIds: readonly string[], itemCode: string, outcomes: number): Promise<ResultWithDecision[]> {
        if (runIds.length === 0) return [];
        return db.auditInventoryResult.findMany({ where: { tenantId: ctx.tenantId, runId: { in: [...runIds] }, itemCode }, orderBy: [{ runId: 'asc' }, { outcome: 'asc' }, { rank: 'asc' }], take: runIds.length * outcomes, include: WITH_LAST_DECISION });
    }

    /** Under which outcomes these items are listed. */
    static async outcomesOf(db: PrismaTx, ctx: Ctx, runId: string, itemCodes: readonly string[], outcomes: number): Promise<Array<{ itemCode: string | null; outcome: string; rank: number }>> {
        if (itemCodes.length === 0) return [];
        return db.auditInventoryResult.findMany({ where: { tenantId: ctx.tenantId, runId, itemCode: { in: [...itemCodes] } }, orderBy: [{ outcome: 'asc' }, { rank: 'asc' }], take: itemCodes.length * outcomes, select: { itemCode: true, outcome: true, rank: true } });
    }
}
