/**
 * A PM work item's estimate (Islestone module A19a; Islestone's
 * `usecases/work-item-estimate.ts`, same licensor; its ADR 0012 §1 and owner
 * decisions 257 to 259).
 *
 *   - The item's team's CURRENT unit decides the column: `estimatePoints`
 *     (whole points, 0 to 100) or `estimateMinutes` (0 to 60,000). A write
 *     sets only that column; the other is kept, hidden and uncounted, so a
 *     team that switches back finds its old values. A team that does not
 *     estimate takes no write (409 `ESTIMATES_OFF`, clearing included). A
 *     request may name the unit it means; another than the team's current
 *     one is 400 `ESTIMATE_UNIT`, so a value typed under one unit is never
 *     written under another after the team changed it.
 *   - A single-field change (`If-Match` optional, the version increases)
 *     under `pm_work_items.edit`, on open and closed items alike, through the
 *     field set (a hidden estimate is 400 `FIELD_HIDDEN`, clearing a required
 *     one on an open item 400 `FIELD_SET_UNMET`).
 *   - Audited `WORK_ITEM_ESTIMATE_CHANGED` with the unit and the old and new
 *     values (numbers, never text); the transition trigger records the
 *     change, which the burn-up's Points and Hours read. The item's
 *     watchers hear it (A12b's bells), and so do the automation rules (A35a).
 */
import type { EstimateUnit } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { estimatePhrase } from '@/lib/modules/pm/notification-sentences';
import { estimateColumnOf, formatDuration, isValidEstimate, parseEstimate, type EstimateColumns } from '@/lib/pm/work-items/estimate';

import { recordWorkItemEvent } from './automation-events';
import { ringWatchers } from './bells';
import { assertFieldWrite } from './field-set';
import { getWorkItem } from './work-item';
import { keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';

/** 409 `ESTIMATES_OFF`: the item's team does not estimate. */
export function estimatesOff(): ConflictError {
    return new ConflictError("This item's team does not estimate. An admin turns estimates on in Settings → Teams.", { reason: 'ESTIMATES_OFF' });
}

/** 400 `ESTIMATE_UNIT`: a value in a unit the team does not use now. */
export function estimateUnitRefused(teamUnit: EstimateUnit): Error {
    const details = { reason: 'ESTIMATE_UNIT', estimateUnit: teamUnit };
    if (teamUnit === 'POINTS') return badRequest("This item's team estimates in points.", details);
    return badRequest("This item's team estimates in hours.", details);
}

/** 400: a value out of the unit's range or not whole. */
function estimateOutOfRange(unit: EstimateUnit): Error {
    const details = { reason: 'ESTIMATE_RANGE' };
    if (unit === 'POINTS') return badRequest('An estimate in points is a whole number from 0 to 100.', details);
    return badRequest('An estimate in hours is whole minutes from 0 to 60,000 (1,000 hours).', details);
}

/**
 * The columns a create or a write sets for `value` under the team's `unit`,
 * after every refusal: off (409), another unit named (400), out of range
 * (400). `null` clears the current unit's column only.
 */
export function estimateWriteFor(unit: EstimateUnit | null, value: number | null, namedUnit?: EstimateUnit): Partial<EstimateColumns> {
    if (!unit) throw estimatesOff();
    if (namedUnit && namedUnit !== unit) throw estimateUnitRefused(unit);
    if (value !== null && !isValidEstimate(unit, value)) throw estimateOutOfRange(unit);
    return { [estimateColumnOf(unit)]: value };
}

/** An estimate as an agent writes it, read in the team's unit as a person's is typed (6.2c); refused as {@link estimateWriteFor} refuses one. */
export function typedEstimate(unit: EstimateUnit | null, typed: number | string): { unit: EstimateUnit; value: number } {
    if (!unit) throw estimatesOff();
    const value = parseEstimate(unit, String(typed));
    if (value === null) throw estimateOutOfRange(unit);
    return { unit, value };
}

/** A value for an audit line ("5 points", "2h 30m"). */
export function describeEstimate(unit: EstimateUnit, value: number | null): string {
    if (value === null) return 'none';
    return unit === 'POINTS' ? `${value} point${value === 1 ? '' : 's'}` : formatDuration(value);
}

/** An estimate a write names: a value of the team's unit (points, or minutes for hours), or none. */
export interface EstimateInput {
    value: number | null;
    unit?: EstimateUnit;
}

/**
 * What setting an item's estimate refuses, read and never written; answers the
 * team's unit, the column and what the item holds in it. Asked by the write,
 * and by an agent's proposal of one (6.2c).
 */
export async function assertEstimateFits(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, input: EstimateInput) {
    const unit = (await TeamRepository.estimateUnitOf(db, ctx, item.teamId)) ?? null;
    const patch = estimateWriteFor(unit, input.value, input.unit);
    const column = estimateColumnOf(unit!);
    const before = item[column];
    if (before !== input.value) await assertFieldWrite(db, ctx, item, { estimate: input.value }, unit);
    return { unit: unit!, column, patch, before };
}

/** Set the item's estimate in its team's current unit, or clear it (`null`). */
export async function setWorkItemEstimate(ctx: RequestContext, id: string, input: EstimateInput, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    await runInPmContext(ctx, (db) => setEstimateInTx(db, ctx, id, input, expectedVersion));
    return getWorkItem(ctx, id);
}

/** The same write in the caller's transaction, which has asked the key (an approved proposal, 6.2c). */
export async function setEstimateInTx(db: PrismaTx, ctx: RequestContext, id: string, input: EstimateInput, expectedVersion?: number): Promise<void> {
    const v = await visibleProjects(ctx, db);
    const item = await loadWritableItem(db, ctx, v, id);
    const { unit, column, patch, before } = await assertEstimateFits(db, ctx, item, input);
    if (before === input.value) return;
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, patch);
    if (count === 0) await throwWriteConflict(db, ctx, v, id);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_ESTIMATE_CHANGED',
        entityType: 'WorkItem',
        entityId: id,
        details: `Set the estimate of ${keyOf(item)} to ${describeEstimate(unit, input.value)}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItem', operation: 'updated', changedFields: [column] },
        metadata: { estimateUnit: unit, from: before, to: input.value },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_ESTIMATE_CHANGED', item, { unit });
    ringWatchers(db, ctx, id, 'updated', estimatePhrase(unit, input.value));
}
