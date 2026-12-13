/**
 * CRM pipelines and their stages (Inflect Business P04.1).
 *
 * A workspace's first pipeline is made on first use, under an advisory lock,
 * with the default stages: New, Quote and Negotiation (open, in that order),
 * then the Won and Lost outcomes. A sales manager (`crm.team_manage`) may add
 * another pipeline, and add, rename, reorder and retire a pipeline's OPEN
 * stages. Won and Lost are outcomes: they can be renamed, never reordered or
 * retired.
 *
 * Every change to a pipeline's stages names the pipeline version it read and
 * moves it by one, so two managers editing at once cannot both win, and a
 * board that reads the version knows its column order is current. Retiring a
 * stage that still holds deals requires a destination: each deal is migrated
 * with a recorded stage change (kind MIGRATED) in the same transaction, so a
 * retired stage never holds a deal and the history says where each one went.
 */
import type { CrmStageKind } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { appendModuleEvent } from '@/app-layer/automation/module-outbox';
import { assertCrm, isRecordId } from './policy';
import { appendTimeline, crmName, staleVersion } from './records';

/** The default stages, in order. Names are the workspace's to change. */
export const CRM_DEFAULT_STAGES: ReadonlyArray<{ name: string; kind: CrmStageKind }> = [
    { name: 'New', kind: 'OPEN' },
    { name: 'Quote', kind: 'OPEN' },
    { name: 'Negotiation', kind: 'OPEN' },
    { name: 'Won', kind: 'WON' },
    { name: 'Lost', kind: 'LOST' },
];

/** The default pipeline's name. */
export const CRM_DEFAULT_PIPELINE_NAME = 'Sales';

/** The most open stages one pipeline may have. */
export const CRM_OPEN_STAGES_MAX = 20;
/** The most pipelines one workspace may have. */
export const CRM_PIPELINES_MAX = 20;

/** The event a deal's stage change publishes: its consumer is `crm-deal-stage-changed`. */
export const CRM_DEAL_STAGE_CHANGED_JOB = 'crm-deal-stage-changed';

const PIPELINE_NAME_MAX = 120;
const STAGE_NAME_MAX = 80;

export interface CrmStageView {
    id: string;
    name: string;
    kind: CrmStageKind;
    /** An open stage's place, from 1; null for Won and Lost. */
    position: number | null;
    retiredAt: Date | null;
}

export interface CrmPipelineView {
    id: string;
    name: string;
    isDefault: boolean;
    version: number;
    /** Live stages in board order: open stages by position, then Won, then Lost. */
    stages: CrmStageView[];
    /** Retired open stages, newest first: their history stays readable. */
    retiredStages: CrmStageView[];
}

const stageSelect = { id: true, name: true, kind: true, position: true, retiredAt: true } as const;

/** Board order: open stages by position, then Won, then Lost. */
function boardOrder(a: CrmStageView, b: CrmStageView): number {
    const rank = (s: CrmStageView) => (s.kind === 'OPEN' ? 0 : s.kind === 'WON' ? 1 : 2);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    return (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id);
}

async function readPipeline(db: PrismaTx, ctx: RequestContext, pipelineId: string): Promise<CrmPipelineView> {
    if (!isRecordId(pipelineId)) throw notFound('Pipeline not found.', { reason: 'CRM_PIPELINE_NOT_FOUND' });
    const row = await db.crmPipeline.findFirst({
        where: { id: pipelineId, tenantId: ctx.tenantId },
        select: { id: true, name: true, isDefault: true, version: true, stages: { select: stageSelect, take: 200 } },
    });
    if (!row) throw notFound('Pipeline not found.', { reason: 'CRM_PIPELINE_NOT_FOUND' });
    return toPipelineView(row);
}

function toPipelineView(row: {
    id: string;
    name: string;
    isDefault: boolean;
    version: number;
    stages: CrmStageView[];
}): CrmPipelineView {
    const live = row.stages.filter((s) => s.retiredAt === null).sort(boardOrder);
    const retired = row.stages
        .filter((s) => s.retiredAt !== null)
        .sort((a, b) => (b.retiredAt?.getTime() ?? 0) - (a.retiredAt?.getTime() ?? 0));
    return { id: row.id, name: row.name, isDefault: row.isDefault, version: row.version, stages: live, retiredStages: retired };
}

async function insertPipeline(
    db: PrismaTx,
    ctx: RequestContext,
    name: string,
    isDefault: boolean,
): Promise<string> {
    const pipeline = await db.crmPipeline.create({
        data: { tenantId: ctx.tenantId, name, isDefault, createdByUserId: ctx.userId ?? null },
        select: { id: true },
    });
    let position = 0;
    await db.crmStage.createMany({
        data: CRM_DEFAULT_STAGES.map((s) => ({
            tenantId: ctx.tenantId,
            pipelineId: pipeline.id,
            name: s.name,
            kind: s.kind,
            position: s.kind === 'OPEN' ? ++position : null,
        })),
    });
    await logEvent(db, ctx, {
        action: 'CRM_PIPELINE_CREATED',
        entityType: 'CrmPipeline',
        entityId: pipeline.id,
        details: isDefault ? 'Default pipeline created' : 'Pipeline created',
        detailsJson: { category: 'custom', event: 'crm_pipeline_created', isDefault },
    });
    return pipeline.id;
}

/**
 * The workspace's default pipeline, made with the default stages the first
 * time it is needed. Two first uses at once make one: the second waits on the
 * lock and then finds it.
 */
export async function ensureDefaultPipelineInTx(db: PrismaTx, ctx: RequestContext): Promise<string> {
    const existing = await db.crmPipeline.findFirst({
        where: { tenantId: ctx.tenantId, isDefault: true },
        select: { id: true },
    });
    if (existing) return existing.id;
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-pipeline-default:${ctx.tenantId}`);
    const again = await db.crmPipeline.findFirst({
        where: { tenantId: ctx.tenantId, isDefault: true },
        select: { id: true },
    });
    if (again) return again.id;
    return insertPipeline(db, ctx, CRM_DEFAULT_PIPELINE_NAME, true);
}

/** Every pipeline of the workspace, the default first, with its stages. */
export async function listCrmPipelines(ctx: RequestContext): Promise<CrmPipelineView[]> {
    await assertCrm(ctx, 'view', 'CrmPipeline');
    return runInTenantContext(ctx, async (db) => {
        await ensureDefaultPipelineInTx(db, ctx);
        const rows = await db.crmPipeline.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
            take: CRM_PIPELINES_MAX,
            select: { id: true, name: true, isDefault: true, version: true, stages: { select: stageSelect, take: 200 } },
        });
        return rows.map(toPipelineView);
    });
}

/** One pipeline with its stages. */
export async function getCrmPipeline(ctx: RequestContext, pipelineId: string): Promise<CrmPipelineView> {
    await assertCrm(ctx, 'view', 'CrmPipeline', pipelineId);
    return runInTenantContext(ctx, (db) => readPipeline(db, ctx, pipelineId));
}

function pipelineName(value: string): string {
    const name = crmName(value);
    if (!name) throw badRequest('A pipeline needs a name.', { reason: 'CRM_PIPELINE_NAME_REQUIRED' });
    if (name.length > PIPELINE_NAME_MAX) {
        throw badRequest('The name is too long.', { reason: 'CRM_NAME_TOO_LONG', max: PIPELINE_NAME_MAX });
    }
    return name;
}

function stageName(value: string): string {
    const name = crmName(value);
    if (!name) throw badRequest('A stage needs a name.', { reason: 'CRM_STAGE_NAME_REQUIRED' });
    if (name.length > STAGE_NAME_MAX) {
        throw badRequest('The name is too long.', { reason: 'CRM_NAME_TOO_LONG', max: STAGE_NAME_MAX });
    }
    return name;
}

/** A sales manager adds a pipeline, with the default stages. */
export async function createCrmPipeline(ctx: RequestContext, input: { name: string }): Promise<CrmPipelineView> {
    await assertCrm(ctx, 'team_manage', 'CrmPipeline');
    const name = pipelineName(input.name);
    return runInTenantContext(ctx, async (db) => {
        await ensureDefaultPipelineInTx(db, ctx);
        const count = await db.crmPipeline.count({ where: { tenantId: ctx.tenantId } });
        if (count >= CRM_PIPELINES_MAX) {
            throw badRequest('This workspace has as many pipelines as it can.', { reason: 'CRM_PIPELINES_MAX', max: CRM_PIPELINES_MAX });
        }
        const id = await insertPipeline(db, ctx, name, false);
        return readPipeline(db, ctx, id);
    });
}

/**
 * Claim the pipeline at the version the caller read, moving it by one. Every
 * stage change does this first, so it is also the lock that serialises them.
 */
async function claimPipeline(db: PrismaTx, ctx: RequestContext, pipelineId: string, expectedVersion: number): Promise<CrmPipelineView> {
    const pipeline = await readPipeline(db, ctx, pipelineId);
    const claimed = await db.crmPipeline.updateMany({
        where: { id: pipelineId, tenantId: ctx.tenantId, version: expectedVersion },
        data: { version: { increment: 1 } },
    });
    if (claimed.count === 0) {
        const current = await readPipeline(db, ctx, pipelineId);
        throw staleVersion('CrmPipeline', current.version);
    }
    return pipeline;
}

/** The audit codes a stage change writes, each labelled in both catalogs. */
type CrmStageAuditAction = 'CRM_STAGE_ADDED' | 'CRM_STAGE_RENAMED' | 'CRM_STAGES_REORDERED' | 'CRM_STAGE_RETIRED';

async function stageEvent(
    db: PrismaTx,
    ctx: RequestContext,
    action: CrmStageAuditAction,
    pipelineId: string,
    details: string,
    facts: Record<string, string | number | null | string[]>,
): Promise<void> {
    await logEvent(db, ctx, {
        action,
        entityType: 'CrmPipeline',
        entityId: pipelineId,
        details,
        detailsJson: { category: 'custom', event: action.toLowerCase(), ...facts },
    });
}

/** A sales manager adds an open stage at the end, or at a position. */
export async function addCrmStage(
    ctx: RequestContext,
    pipelineId: string,
    input: { name: string; expectedVersion: number; position?: number },
): Promise<CrmPipelineView> {
    await assertCrm(ctx, 'team_manage', 'CrmPipeline', pipelineId);
    const name = stageName(input.name);
    return runInTenantContext(ctx, async (db) => {
        const pipeline = await claimPipeline(db, ctx, pipelineId, input.expectedVersion);
        const open = pipeline.stages.filter((s) => s.kind === 'OPEN');
        if (open.length >= CRM_OPEN_STAGES_MAX) {
            throw badRequest('This pipeline has as many open stages as it can.', { reason: 'CRM_OPEN_STAGES_MAX', max: CRM_OPEN_STAGES_MAX });
        }
        const at = Math.min(Math.max(1, Math.floor(input.position ?? open.length + 1)), open.length + 1);
        const created = await db.crmStage.create({
            data: { tenantId: ctx.tenantId, pipelineId, name, kind: 'OPEN', position: at },
            select: { id: true },
        });
        const order = [...open.map((s) => s.id)];
        order.splice(at - 1, 0, created.id);
        await writePositions(db, ctx, pipelineId, order);
        await stageEvent(db, ctx, 'CRM_STAGE_ADDED', pipelineId, 'Stage added', { stageId: created.id, position: at });
        return readPipeline(db, ctx, pipelineId);
    });
}

async function writePositions(db: PrismaTx, ctx: RequestContext, pipelineId: string, order: string[]): Promise<void> {
    for (const [index, id] of order.entries()) {
        await db.crmStage.updateMany({
            where: { id, tenantId: ctx.tenantId, pipelineId, kind: 'OPEN', retiredAt: null },
            data: { position: index + 1 },
        });
    }
}

async function readStage(db: PrismaTx, ctx: RequestContext, stageId: string) {
    if (!isRecordId(stageId)) throw notFound('Stage not found.', { reason: 'CRM_STAGE_NOT_FOUND' });
    const stage = await db.crmStage.findFirst({
        where: { id: stageId, tenantId: ctx.tenantId },
        select: { ...stageSelect, pipelineId: true },
    });
    if (!stage) throw notFound('Stage not found.', { reason: 'CRM_STAGE_NOT_FOUND' });
    return stage;
}

/** A sales manager renames a stage, an outcome included. */
export async function renameCrmStage(
    ctx: RequestContext,
    stageId: string,
    input: { name: string; expectedVersion: number },
): Promise<CrmPipelineView> {
    await assertCrm(ctx, 'team_manage', 'CrmStage', stageId);
    const name = stageName(input.name);
    return runInTenantContext(ctx, async (db) => {
        const stage = await readStage(db, ctx, stageId);
        if (stage.retiredAt) throw badRequest('A retired stage cannot be changed.', { reason: 'CRM_STAGE_RETIRED' });
        await claimPipeline(db, ctx, stage.pipelineId, input.expectedVersion);
        await db.crmStage.updateMany({ where: { id: stageId, tenantId: ctx.tenantId }, data: { name } });
        await stageEvent(db, ctx, 'CRM_STAGE_RENAMED', stage.pipelineId, 'Stage renamed', { stageId });
        return readPipeline(db, ctx, stage.pipelineId);
    });
}

/**
 * A sales manager sets the order of a pipeline's open stages. The list names
 * every live open stage exactly once; Won and Lost keep their place after
 * them.
 */
export async function reorderCrmStages(
    ctx: RequestContext,
    pipelineId: string,
    input: { stageIds: string[]; expectedVersion: number },
): Promise<CrmPipelineView> {
    await assertCrm(ctx, 'team_manage', 'CrmPipeline', pipelineId);
    return runInTenantContext(ctx, async (db) => {
        const pipeline = await claimPipeline(db, ctx, pipelineId, input.expectedVersion);
        const open = pipeline.stages.filter((s) => s.kind === 'OPEN').map((s) => s.id);
        const asked = input.stageIds;
        const sameSet =
            asked.length === open.length && new Set(asked).size === asked.length && asked.every((id) => open.includes(id));
        if (!sameSet) {
            throw badRequest('Name every open stage of the pipeline once, in the order you want.', {
                reason: 'CRM_STAGE_ORDER_INCOMPLETE',
            });
        }
        await writePositions(db, ctx, pipelineId, asked);
        await stageEvent(db, ctx, 'CRM_STAGES_REORDERED', pipelineId, 'Stages reordered', { stageIds: asked });
        return readPipeline(db, ctx, pipelineId);
    });
}

/**
 * A sales manager retires an open stage. A stage that still holds deals needs
 * a live open destination in the same pipeline; each deal moves there with a
 * recorded MIGRATED change, its own outbox event and a timeline entry, in this
 * transaction. The last open stage is never retired.
 */
export async function retireCrmStage(
    ctx: RequestContext,
    stageId: string,
    input: { expectedVersion: number; moveDealsToStageId?: string | null },
): Promise<{ pipeline: CrmPipelineView; migratedDeals: number }> {
    await assertCrm(ctx, 'team_manage', 'CrmStage', stageId);
    return runInTenantContext(ctx, async (db) => {
        const stage = await readStage(db, ctx, stageId);
        if (stage.kind !== 'OPEN') {
            throw badRequest('Won and Lost are outcomes and cannot be retired.', { reason: 'CRM_STAGE_OUTCOME_FIXED' });
        }
        if (stage.retiredAt) throw badRequest('A retired stage cannot be changed.', { reason: 'CRM_STAGE_RETIRED' });
        const pipeline = await claimPipeline(db, ctx, stage.pipelineId, input.expectedVersion);
        const open = pipeline.stages.filter((s) => s.kind === 'OPEN');
        if (open.length <= 1) {
            throw badRequest('A pipeline keeps at least one open stage.', { reason: 'CRM_STAGE_LAST_OPEN' });
        }

        // Retire first: the stage row's lock is what a move into this stage
        // waits on (it reads its destination FOR SHARE), so a move either
        // committed before this (and its deal is read below and migrated) or
        // finds the stage retired. Then lock the deals still in it: a move out
        // of it that committed meanwhile is no longer read here.
        await db.crmStage.updateMany({
            where: { id: stageId, tenantId: ctx.tenantId, retiredAt: null },
            data: { retiredAt: new Date() },
        });
        const deals = await db.$queryRawUnsafe<Array<{ id: string; version: number; accountId: string }>>(
            'SELECT "id", "version", "accountId" FROM "CrmDeal" WHERE "tenantId" = $1 AND "stageId" = $2 ORDER BY "id" FOR UPDATE',
            ctx.tenantId,
            stageId,
        );
        let destination: CrmStageView | undefined;
        if (deals.length > 0) {
            destination = open.find((s) => s.id === input.moveDealsToStageId && s.id !== stageId);
            if (!destination) {
                throw new ConflictError('This stage still holds deals. Choose another open stage to move them to.', {
                    reason: 'CRM_STAGE_HAS_DEALS',
                    dealCount: deals.length,
                });
            }
        }
        for (const deal of deals) {
            await migrateDeal(db, ctx, deal, stage.pipelineId, stageId, destination!.id);
        }
        await writePositions(
            db,
            ctx,
            stage.pipelineId,
            open.filter((s) => s.id !== stageId).map((s) => s.id),
        );
        await stageEvent(db, ctx, 'CRM_STAGE_RETIRED', stage.pipelineId, 'Stage retired', {
            stageId,
            movedToStageId: destination?.id ?? null,
            migratedDeals: deals.length,
        });
        return { pipeline: await readPipeline(db, ctx, stage.pipelineId), migratedDeals: deals.length };
    });
}

async function migrateDeal(
    db: PrismaTx,
    ctx: RequestContext,
    deal: { id: string; version: number; accountId: string },
    pipelineId: string,
    fromStageId: string,
    toStageId: string,
): Promise<void> {
    const moved = await db.crmDeal.updateMany({
        where: { id: deal.id, tenantId: ctx.tenantId, version: deal.version, stageId: fromStageId },
        data: { stageId: toStageId, stageEnteredAt: new Date(), version: { increment: 1 } },
    });
    if (moved.count !== 1) throw internal('CRM deal changed while its stage was retired');
    const change = await db.crmStageChange.create({
        data: {
            tenantId: ctx.tenantId,
            dealId: deal.id,
            kind: 'MIGRATED',
            commandId: `retire:${fromStageId}:${deal.id}`,
            fromStageId,
            toStageId,
            fromPipelineId: pipelineId,
            toPipelineId: pipelineId,
            fromVersion: deal.version,
            toVersion: deal.version + 1,
            actorUserId: ctx.userId ?? null,
        },
        select: { id: true },
    });
    await appendTimeline(db, ctx, {
        kind: 'DEAL_MOVED',
        accountId: deal.accountId,
        data: { dealId: deal.id, changeId: change.id, fromStageId, toStageId, kind: 'MIGRATED' },
    });
    await appendModuleEvent(db, ctx, {
        owner: 'CRM',
        jobName: CRM_DEAL_STAGE_CHANGED_JOB,
        entityType: 'CrmStageChange',
        entityId: change.id,
    });
}
