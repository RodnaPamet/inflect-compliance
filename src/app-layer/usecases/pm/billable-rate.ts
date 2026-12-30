/**
 * The PM module's billable rates and a project's billable default (Islestone
 * module A20b; Islestone's `billable-rate.ts`, same licensor; its ADR 0012 §6
 * and owner decisions 271 to 274). The only writer of `BillableRate` and of
 * `Project.timeBillableByDefault`.
 *
 *   - **`pm_time.rates` only** (decision 274): every read and write here asks
 *     it; the module's Owners and Admins hold it. A refusal is audited.
 *   - **History** (decision 273): a rate is set for a level, a scope and a
 *     date, in force from that date until the scope's next row; setting one
 *     for a date that has a row replaces it. A NULL rate is "no rate at this
 *     level from this date". A row is removed only while its date has not
 *     come (409 `RATE_IN_FORCE`); a past rate is changed by a newer row.
 *     Approved weeks are untouched by any change: their rates are frozen.
 *   - **One currency** (decision 273): a rate is set only once the workspace
 *     names its currency (409 `CURRENCY_REQUIRED`); every rate write takes the
 *     settings' lock, as the currency's change does, so neither races the
 *     other.
 *   - **Audited** `BILLABLE_RATE_SET` / `_REMOVED` with the level, scope and
 *     date, and `PROJECT_UPDATED` naming `timeBillableByDefault`. Never the
 *     amount, unlike Islestone's: here an Auditor reads the audit log and may
 *     see no rate. The repository writes with `updateMany`, which the audit
 *     extension does not diff.
 */
import { rateBook, type RateBook, type RateRow } from '@/app-layer/domain/pm/billable-rate';
import { logEvent } from '@/app-layer/events/audit';
import { seesProjectOrNone, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageRates } from '@/app-layer/policies/pm/time';
import { BillableRateRepository, type BillableRateRow, type RateScope } from '@/app-layer/repositories/pm/BillableRateRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TimesheetRepository } from '@/app-layer/repositories/pm/TimesheetRepository';
import type { SetBillableRateInput } from '@/app-layer/schemas/pm/billable-rate.schemas';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { TIME_TOTALS_LIMITS, type BillableRateData, type BillableRatesData } from '@/lib/pm/time/totals';
import { dateKeyOf, dateOnlyValue } from '@/lib/pm/time/week';

import { auditWords } from './audit-words';
import { dueToday } from './bells';
import { refuseForSeat } from './person-refusal';

/** Today in `NOTIFICATIONS_TZ` through the clock seam: a rate dated after it may be removed. */
const today = (): string => dateKeyOf(dueToday());

function toRateData(row: BillableRateRow, todayKey: string): BillableRateData {
    const effectiveFrom = dateKeyOf(row.effectiveFrom);
    return {
        id: row.id,
        level: row.level,
        projectId: row.projectId,
        userId: row.userId,
        hourlyRateMinor: row.hourlyRateMinor,
        effectiveFrom,
        createdAt: row.createdAt.toISOString(),
        removable: effectiveFrom > todayKey,
    };
}

/** The cascade's rows of `rows`, for `resolveRate`. */
function rateRowsOf(rows: readonly BillableRateRow[]): RateRow[] {
    return rows.map((r) => ({ level: r.level, projectId: r.projectId, userId: r.userId, hourlyRateMinor: r.hourlyRateMinor, effectiveFrom: dateKeyOf(r.effectiveFrom) }));
}

function tooManyRates(): never {
    throw new AppError(`The workspace holds more than ${TIME_TOTALS_LIMITS.rateRowsMax} rates.`, 'BILLABLE_RATES_TOO_MANY', 422, true, {
        reason: 'BILLABLE_RATES_TOO_MANY',
        limit: TIME_TOTALS_LIMITS.rateRowsMax,
    });
}

/** The workspace's rate book for days up to `until`, in the caller's transaction (422 above the cap, never cut). */
export async function loadRateBookInTx(db: PrismaTx, ctx: RequestContext, until: Date): Promise<RateBook> {
    const rows = await BillableRateRepository.listUntil(db, ctx, until);
    if (rows.length > TIME_TOTALS_LIMITS.rateRowsMax) tooManyRates();
    return rateBook(rateRowsOf(rows));
}

/** The rate book a person's week needs (the approval's stamp). */
export async function loadWeekRateBookInTx(db: PrismaTx, ctx: RequestContext, userId: string, projectIds: readonly string[], until: Date): Promise<RateBook> {
    const rows = await BillableRateRepository.forPersonAndProjects(db, ctx, userId, projectIds, until);
    if (rows.length > TIME_TOTALS_LIMITS.rateRowsMax) tooManyRates();
    return rateBook(rateRowsOf(rows));
}

// ─── Reads ──────────────────────────────────────────────────────────

/** Every rate of the workspace, but for those of projects the caller does not see (8.4b), and its currency (`pm_time.rates`): the settings and project pages' read. */
export async function getBillableRates(ctx: RequestContext): Promise<BillableRatesData> {
    await assertCanManageRates(ctx);
    const todayKey = today();
    return runInPmContext(ctx, async (db) => {
        const settings = await TimesheetRepository.settings(db, ctx);
        const rows = await BillableRateRepository.listUntil(db, ctx);
        if (rows.length > TIME_TOTALS_LIMITS.rateRowsMax) tooManyRates();
        const v = await visibleProjects(ctx, db);
        return { currency: settings?.currency ?? null, rates: rows.filter((r) => seesProjectOrNone(v, r.projectId)).map((r) => toRateData(r, todayKey)), today: todayKey };
    });
}

// ─── Writes ─────────────────────────────────────────────────────────

async function setRate(ctx: RequestContext, scope: RateScope, input: SetBillableRateInput, checkScope: (db: PrismaTx) => Promise<string>): Promise<BillableRateData> {
    await assertCanManageRates(ctx);
    const todayKey = today();
    return runInPmContext(ctx, async (db) => {
        // The currency's lock (decision 273): a rate and the currency's change never race.
        await TimesheetRepository.lockSettings(db, ctx);
        const settings = await TimesheetRepository.settings(db, ctx);
        if (!settings?.currency) throw new ConflictError("Choose the workspace's currency before the first rate.", { reason: 'CURRENCY_REQUIRED' });
        const scopeLabel = await checkScope(db);
        const day = dateOnlyValue(input.effectiveFrom);
        const existing = await BillableRateRepository.forDate(db, ctx, scope, day);
        if (existing && existing.hourlyRateMinor === input.hourlyRateMinor) return toRateData(existing, todayKey);
        let row: BillableRateRow;
        if (existing) {
            await BillableRateRepository.setRate(db, ctx, existing.id, input.hourlyRateMinor, ctx.userId);
            row = { ...existing, hourlyRateMinor: input.hourlyRateMinor };
        } else {
            row = await BillableRateRepository.create(db, ctx, scope, { hourlyRateMinor: input.hourlyRateMinor, effectiveFrom: day, createdByUserId: ctx.userId });
        }
        await logEvent(db, ctx, {
            action: 'BILLABLE_RATE_SET',
            entityType: 'BillableRate',
            entityId: row.id,
            details: `Set the ${scopeLabel} rate from ${input.effectiveFrom}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'BillableRate', operation: existing ? 'updated' : 'created', changedFields: ['hourlyRateMinor'] },
            // Never the amount: see the header.
            metadata: {
                level: scope.level,
                projectId: scope.projectId,
                userId: scope.userId,
                effectiveFrom: input.effectiveFrom,
                noRate: input.hourlyRateMinor === null,
                currency: settings.currency,
            },
        });
        return toRateData(row, todayKey);
    });
}

/** The workspace's rate from a date (`pm_time.rates`). */
export function setWorkspaceRate(ctx: RequestContext, input: SetBillableRateInput): Promise<BillableRateData> {
    return setRate(ctx, { level: 'WORKSPACE', projectId: null, userId: null }, input, async () => 'workspace');
}

/** A project's rate from a date (`pm_time.rates`): a live project, archived ones included. */
export function setProjectRate(ctx: RequestContext, projectId: string, input: SetBillableRateInput): Promise<BillableRateData> {
    return setRate(ctx, { level: 'PROJECT', projectId, userId: null }, input, async (db) => {
        const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), projectId);
        if (!project) throw notFound('Project not found');
        return `${project.keyPrefix} project`;
    });
}

/** A member's rate from a date (`pm_time.rates`): an ACTIVE member of the workspace. */
export function setMemberRate(ctx: RequestContext, userId: string, input: SetBillableRateInput): Promise<BillableRateData> {
    return setRate(ctx, { level: 'MEMBER', projectId: null, userId }, input, async (db) => {
        const active = await PmMemberRepository.activeUserIds(db, ctx, null, [userId]);
        if (!active.has(userId)) await refuseForSeat(db, ctx, [userId]);
        if (!active.has(userId)) throw notFound('Member not found');
        return 'member';
    });
}

/**
 * Remove a rate whose date has not come (`pm_time.rates`; 409 `RATE_IN_FORCE`
 * otherwise: a rate that has applied is changed by a newer row, never
 * removed, so the history stays what entries were priced by).
 */
export async function removeBillableRate(ctx: RequestContext, id: string): Promise<void> {
    await assertCanManageRates(ctx);
    const todayKey = today();
    await runInPmContext(ctx, async (db) => {
        await TimesheetRepository.lockSettings(db, ctx);
        const row = await BillableRateRepository.get(db, ctx, id);
        if (!row || !seesProjectOrNone(await visibleProjects(ctx, db), row.projectId)) throw notFound('Rate not found');
        const effectiveFrom = dateKeyOf(row.effectiveFrom);
        if (effectiveFrom <= todayKey) {
            throw new ConflictError('A rate that has applied is not removed; set a new rate from a later date instead.', { reason: 'RATE_IN_FORCE', effectiveFrom });
        }
        await BillableRateRepository.delete(db, ctx, id);
        await logEvent(db, ctx, {
            action: 'BILLABLE_RATE_REMOVED',
            entityType: 'BillableRate',
            entityId: id,
            details: `Removed the ${row.level.toLowerCase()} rate from ${effectiveFrom}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'BillableRate', operation: 'deleted' },
            metadata: { level: row.level, projectId: row.projectId, userId: row.userId, effectiveFrom },
        });
    });
}

/**
 * Whether new entries on a project are billable by default (`pm_time.rates`;
 * decision 271): a versioned write (`If-Match` optional), audited
 * `PROJECT_UPDATED` naming `timeBillableByDefault`. Entries already recorded
 * keep their own flag.
 */
export async function setProjectBillableDefault(
    ctx: RequestContext,
    projectId: string,
    input: { billableByDefault: boolean },
    expectedVersion?: number,
): Promise<{ id: string; timeBillableByDefault: boolean; version: number }> {
    await assertCanManageRates(ctx);
    return runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
        if (!project) throw notFound('Project not found');
        if (expectedVersion !== undefined && expectedVersion !== project.version) {
            throw new ConflictError('The project changed since you read it.', { reason: 'VERSION_CONFLICT', version: project.version });
        }
        if (project.timeBillableByDefault === input.billableByDefault) return { id: project.id, timeBillableByDefault: project.timeBillableByDefault, version: project.version };
        await ProjectRepository.lock(db, ctx, projectId);
        const count = await ProjectRepository.setTimeBillableByDefault(db, ctx, projectId, expectedVersion ?? project.version, input.billableByDefault);
        if (count === 0) throw new ConflictError('The project changed since you read it.', { reason: 'VERSION_CONFLICT' });
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'PROJECT_UPDATED',
            entityType: 'Project',
            entityId: projectId,
            details: `${input.billableByDefault ? 'Made' : 'Stopped making'} new time on project ${say(project.name)} billable by default`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', changedFields: ['timeBillableByDefault'] },
            metadata: { timeBillableByDefault: input.billableByDefault },
        });
        const after = (await ProjectRepository.getVisible(db, ctx, v, projectId))!;
        return { id: after.id, timeBillableByDefault: after.timeBillableByDefault, version: after.version };
    });
}
