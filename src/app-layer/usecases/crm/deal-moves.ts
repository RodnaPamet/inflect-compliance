/**
 * The one command that moves a deal (Inflect Business P04.2's rule, built in
 * P04.1): a destination stage, the version the caller read, and a command id
 * the caller chose.
 *
 * In one transaction it checks who acts (the deal's owner with
 * `crm.deals_manage`, or a sales manager), which workspace, and that the move
 * is allowed; then moves the deal, appends one `CrmStageChange`, writes the
 * timeline entry and the audit row, and records one outbox event for the
 * `crm-deal-stage-changed` consumer. All of it commits together or not at all.
 *
 * The command id is unique per workspace (`CrmStageChange_tenantId_commandId_key`):
 * - the same command again (same deal, destination, version, reason, note,
 *   correction, transfer and person) returns the change it recorded the first
 *   time and writes nothing;
 * - the id with anything changed is refused (409 `CRM_DEAL_COMMAND_REUSED`)
 *   and says nothing about what it recorded;
 * - a move from a stale version is refused (409 `CRM_STALE_VERSION`) with the
 *   deal as it is now, so the board can put the card back where it is.
 *
 * Moving into another pipeline needs an explicit transfer, and a transfer flag
 * on any other move is refused, so the flag is part of what a retry repeats.
 * Leaving Won or Lost (reopening) needs a recorded reason, and Lost needs a
 * lost reason. A bad move is corrected by a compensating move (kind
 * CORRECTED) that names the change it undoes, never by editing history. A
 * move alone never creates an invoice.
 */
import type { CrmDealLostReason, CrmStageChangeKind } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { appendModuleEvent } from '@/app-layer/automation/module-outbox';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { assertCrm, assertMayWorkDeal, isRecordId } from './policy';
import { appendTimeline, crmText, isUniqueViolation } from './records';
import { readVisibleDeal, stageChangeSelect, toDealView, type CrmDealView, type CrmStageChangeView } from './deals';
import { CRM_DEAL_STAGE_CHANGED_JOB } from './pipelines';

/**
 * A caller's command id: 8 to 128 letters, digits, `_` or `-`. It never holds
 * a `:`, so it never meets the ids the system writes itself (`create:…`,
 * `retire:…`).
 */
export const CRM_MOVE_COMMAND_ID = /^[A-Za-z0-9_-]{8,128}$/;

export const CRM_DEAL_LOST_REASONS: readonly CrmDealLostReason[] = [
    'PRICE',
    'COMPETITOR',
    'NO_BUDGET',
    'NO_DECISION',
    'TIMING',
    'OTHER',
];

export interface MoveCrmDealInput {
    toStageId: string;
    expectedVersion: number;
    commandId: string;
    /** Required when the destination is Lost; refused anywhere else. */
    lostReason?: CrmDealLostReason | null;
    /** Required to reopen a won or lost deal, and to correct a move. */
    moveNote?: string | null;
    /** Required to move into another pipeline. */
    transfer?: boolean;
    /** A compensating move: the deal's latest change, which this undoes. */
    correctsChangeId?: string | null;
}

export interface MoveCrmDealResult {
    /** The deal as it is now. */
    deal: CrmDealView;
    /** The change the command recorded (the first time, on a replay). */
    change: CrmStageChangeView;
    /** The persisted stage and version the command produced. */
    result: { stageId: string; version: number };
    replayed: boolean;
}

/** The deal moved since the caller read it: refused with the deal as it is now. */
function staleDeal(latest: CrmDealView): ConflictError {
    return new ConflictError('This deal was changed by someone else. It is shown as it is now.', {
        reason: 'CRM_STALE_VERSION',
        entity: 'CrmDeal',
        currentVersion: latest.version,
        latest,
    });
}

function commandReused(): ConflictError {
    return new ConflictError('That command id was already used for another move.', { reason: 'CRM_DEAL_COMMAND_REUSED' });
}

/**
 * A recorded change answers this command only if it is the same move by the
 * same person: same deal, destination, starting version, lost reason, note,
 * correction and transfer. `transfer` is true exactly when the move was a
 * transfer, because a transfer flag on any other move is refused.
 */
function sameCommand(
    ctx: RequestContext,
    dealId: string,
    recorded: CrmStageChangeView & { dealId: string },
    input: MoveCrmDealInput,
    note: string | null,
): boolean {
    return (
        recorded.dealId === dealId &&
        recorded.actorUserId === (ctx.userId ?? null) &&
        recorded.toStageId === input.toStageId &&
        recorded.fromVersion === input.expectedVersion &&
        (recorded.lostReason ?? null) === (input.lostReason ?? null) &&
        (recorded.moveNote ?? null) === note &&
        (recorded.correctsChangeId ?? null) === (input.correctsChangeId ?? null) &&
        (recorded.kind === 'TRANSFERRED') === (input.transfer === true)
    );
}

async function recordedChange(db: PrismaTx, ctx: RequestContext, commandId: string) {
    return db.crmStageChange.findFirst({
        where: { tenantId: ctx.tenantId, commandId },
        select: { ...stageChangeSelect, dealId: true },
    });
}

async function replay(
    db: PrismaTx,
    ctx: RequestContext,
    dealId: string,
    recorded: CrmStageChangeView & { dealId: string },
    input: MoveCrmDealInput,
    note: string | null,
): Promise<MoveCrmDealResult> {
    if (!sameCommand(ctx, dealId, recorded, input, note)) throw commandReused();
    const deal = await readVisibleDeal(db, ctx, dealId);
    const { dealId: _d, ...change } = recorded;
    void _d;
    return {
        deal: toDealView(ctx, deal),
        change,
        result: { stageId: change.toStageId, version: change.toVersion },
        replayed: true,
    };
}

/** Move a deal to another stage. See the module comment for every rule. */
export async function moveCrmDeal(ctx: RequestContext, dealId: string, input: MoveCrmDealInput): Promise<MoveCrmDealResult> {
    await assertCrm(ctx, 'deals_manage', 'CrmDeal', dealId);
    if (!CRM_MOVE_COMMAND_ID.test(input.commandId)) {
        throw badRequest('A command id is 8 to 128 letters, digits, _ or -', { reason: 'CRM_COMMAND_ID_INVALID' });
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version of the deal you read.', { reason: 'CRM_EXPECTED_VERSION_REQUIRED' });
    }
    if (!isRecordId(input.toStageId)) throw notFound('Stage not found.', { reason: 'CRM_STAGE_NOT_FOUND' });
    const note = crmText(input.moveNote);
    return runInTenantContext(ctx, async (db) => {
        const prior = await recordedChange(db, ctx, input.commandId);
        if (prior) return replay(db, ctx, dealId, prior, input, note);

        const deal = await readVisibleDeal(db, ctx, dealId);
        await assertMayWorkDeal(ctx, deal);
        if (deal.version !== input.expectedVersion) throw staleDeal(toDealView(ctx, deal));

        // FOR SHARE: a stage being retired holds its row until it commits, so
        // this move waits and then sees it retired; a retirement that starts
        // after this lock waits for the move and then migrates its deal.
        const [dest] = await db.$queryRawUnsafe<
            Array<{ id: string; pipelineId: string; kind: 'OPEN' | 'WON' | 'LOST'; retiredAt: Date | null }>
        >(
            'SELECT "id", "pipelineId", "kind", "retiredAt" FROM "CrmStage" WHERE "tenantId" = $1 AND "id" = $2 FOR SHARE',
            ctx.tenantId,
            input.toStageId,
        );
        if (!dest) throw notFound('Stage not found.', { reason: 'CRM_STAGE_NOT_FOUND' });
        if (dest.retiredAt) {
            throw new ConflictError('That stage was retired. Reload the pipeline.', { reason: 'CRM_STAGE_RETIRED' });
        }
        if (dest.id === deal.stageId) {
            throw badRequest('The deal is already in that stage.', { reason: 'CRM_DEAL_ALREADY_IN_STAGE' });
        }

        let kind: CrmStageChangeKind = 'MOVED';
        if (input.correctsChangeId) {
            const undone = await db.crmStageChange.findFirst({
                where: { id: input.correctsChangeId, tenantId: ctx.tenantId, dealId: deal.id },
                select: { kind: true, fromStageId: true, toVersion: true },
            });
            if (!undone || undone.kind === 'CREATED' || undone.toVersion !== deal.version) {
                throw badRequest('Only the deal’s latest move can be corrected.', { reason: 'CRM_DEAL_CORRECTION_NOT_LATEST' });
            }
            if (undone.fromStageId !== dest.id) {
                throw badRequest('A correction puts the deal back where that move took it from.', {
                    reason: 'CRM_DEAL_CORRECTION_DESTINATION',
                });
            }
            if (!note) {
                throw badRequest('Say why the move is being corrected.', { reason: 'CRM_DEAL_CORRECTION_REASON_REQUIRED' });
            }
            if (input.transfer === true) {
                throw badRequest('A correction puts the deal back. It is not a transfer.', {
                    reason: 'CRM_DEAL_TRANSFER_UNEXPECTED',
                });
            }
            kind = 'CORRECTED';
        } else if (dest.pipelineId === deal.pipelineId) {
            if (input.transfer === true) {
                throw badRequest('That stage is in the deal’s own pipeline. A transfer is a move into another pipeline.', {
                    reason: 'CRM_DEAL_TRANSFER_UNEXPECTED',
                });
            }
        } else {
            if (input.transfer !== true) {
                throw badRequest('Moving a deal into another pipeline is a transfer. Ask for one explicitly.', {
                    reason: 'CRM_DEAL_MOVE_ACROSS_PIPELINES',
                });
            }
            kind = 'TRANSFERRED';
        }

        const lostReason = input.lostReason ?? null;
        if (dest.kind === 'LOST' && !lostReason) {
            throw badRequest('Say why the deal was lost.', { reason: 'CRM_DEAL_LOST_REASON_REQUIRED' });
        }
        if (dest.kind !== 'LOST' && lostReason) {
            throw badRequest('Only a lost deal carries a lost reason.', { reason: 'CRM_DEAL_LOST_REASON_UNEXPECTED' });
        }
        if (deal.stage.kind !== 'OPEN' && !note) {
            throw badRequest('Say why this closed deal is being reopened.', { reason: 'CRM_DEAL_REOPEN_REASON_REQUIRED' });
        }

        const now = new Date();
        const moved = await db.crmDeal.updateMany({
            where: { id: deal.id, tenantId: ctx.tenantId, version: input.expectedVersion },
            data: {
                pipelineId: dest.pipelineId,
                stageId: dest.id,
                stageEnteredAt: now,
                lostReason: dest.kind === 'LOST' ? lostReason : null,
                closedAt: dest.kind === 'OPEN' ? null : now,
                version: { increment: 1 },
            },
        });
        if (moved.count === 0) {
            // Somebody moved it first. If it was this very command (a
            // concurrent retry), its change is committed now: answer with it.
            const raced = await recordedChange(db, ctx, input.commandId);
            if (raced) return replay(db, ctx, dealId, raced, input, note);
            throw staleDeal(toDealView(ctx, await readVisibleDeal(db, ctx, deal.id)));
        }

        let change: CrmStageChangeView;
        try {
            change = await db.crmStageChange.create({
                data: {
                    tenantId: ctx.tenantId,
                    dealId: deal.id,
                    kind,
                    commandId: input.commandId,
                    fromStageId: deal.stageId,
                    toStageId: dest.id,
                    fromPipelineId: deal.pipelineId,
                    toPipelineId: dest.pipelineId,
                    fromVersion: input.expectedVersion,
                    toVersion: input.expectedVersion + 1,
                    lostReason: dest.kind === 'LOST' ? lostReason : null,
                    moveNote: note,
                    correctsChangeId: input.correctsChangeId ?? null,
                    actorUserId: ctx.userId ?? null,
                },
                select: stageChangeSelect,
            });
        } catch (err) {
            // The same id, committed meanwhile for another deal's move.
            if (isUniqueViolation(err)) throw commandReused();
            throw err;
        }

        await appendTimeline(db, ctx, {
            kind: 'DEAL_MOVED',
            accountId: deal.accountId,
            data: { dealId: deal.id, changeId: change.id, fromStageId: deal.stageId, toStageId: dest.id, kind },
        });
        await logEvent(db, ctx, {
            action: 'CRM_DEAL_MOVED',
            entityType: 'CrmDeal',
            entityId: deal.id,
            details: 'Deal moved',
            detailsJson: {
                category: 'custom',
                event: 'crm_deal_moved',
                changeId: change.id,
                kind,
                fromStageId: deal.stageId,
                toStageId: dest.id,
                fromPipelineId: deal.pipelineId,
                toPipelineId: dest.pipelineId,
                toVersion: change.toVersion,
                lostReason: change.lostReason,
            },
        });
        await appendModuleEvent(db, ctx, {
            owner: 'CRM',
            jobName: CRM_DEAL_STAGE_CHANGED_JOB,
            entityType: 'CrmStageChange',
            entityId: change.id,
        });

        const after = await readVisibleDeal(db, ctx, deal.id);
        if (after.version !== change.toVersion) throw internal('CRM deal version moved inside its own move');
        return {
            deal: toDealView(ctx, after),
            change,
            result: { stageId: change.toStageId, version: change.toVersion },
            replayed: false,
        };
    });
}
