/**
 * Capacity in the PM module: the workspace's default and a member's hours a
 * week from a Monday (Islestone module A21a; Islestone's
 * `workload-capacity.ts`, sub-phase 3.5a, same licensor; its ADR 0013 §1 and
 * owner decisions 284, 285 and 298). The only module that writes
 * `TenantWorkloadSettings` and `MemberCapacity`.
 *
 *   - **The default** (`pm_workload.manage` to write, `.view` to read): 0 to
 *     6,000 minutes a week, 2,400 when no row is saved; `If-Match` names the
 *     version; audited `WORKLOAD_SETTINGS_SET` (before and after).
 *   - **A member's capacity** (`pm_workload.manage`): from a Monday (400
 *     `NOT_A_MONDAY`), 0 to 6,000 minutes, on the workspace's calendar or a
 *     named team's (400 `TEAM_NOT_FOUND`); replaces that Monday's row (its
 *     version checked, 409 `VERSION_CONFLICT`) or adds one; audited
 *     `MEMBER_CAPACITY_SET` with the person, the Monday, the minutes and the
 *     calendar before and after.
 *   - **Removing a change** is only for a row whose Monday is after the current
 *     week (409 `CAPACITY_IN_EFFECT`): past and current rows are history.
 *     Audited `MEMBER_CAPACITY_REMOVED`.
 *   - **A person only**: never an API key, an agent or a job. Every write locks
 *     the person's membership `FOR KEY SHARE` first and refuses one who is gone
 *     (400 `NOT_A_MEMBER`); the membership's cascade takes their rows with it.
 */
import { fromEpochDay, isoWeekday, toEpochDay, type EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageWorkload, assertCanSetCapacity, assertCanViewWorkload } from '@/app-layer/policies/pm/workload';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkloadRepository, type MemberCapacityRow } from '@/app-layer/repositories/pm/WorkloadRepository';
import type { SetMemberCapacityInput, WorkloadSettingsInput } from '@/app-layer/schemas/pm/workload.schemas';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { dateKeyOf, dateOnlyValue } from '@/lib/pm/time/week';
import { WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';
import type { MemberCapacityData, MemberCapacityHistory, WorkloadMembersData, WorkloadSettingsData } from '@/lib/pm/workload/types';

import { DEFAULT_WEEKLY_MINUTES, assertPeopleBound, loadWorkloadPerson, lockActivePerson, workspaceToday } from './workload-shared';

/** The most capacity rows the settings page reads for its members (a few per person). */
const MEMBER_ROWS_TAKE = 20_000;
const TEAMS_TAKE = 500;

function toCapacityData(row: MemberCapacityRow): MemberCapacityData {
    return {
        id: row.id,
        userId: row.userId,
        effectiveFrom: dateKeyOf(row.effectiveFrom),
        weeklyMinutes: row.weeklyMinutes,
        calendarTeamId: row.calendarTeamId,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
    };
}

const versionConflict = (current: WorkloadSettingsData | MemberCapacityData | null) => new ConflictError('This changed since you read it.', { reason: 'VERSION_CONFLICT', current });

// ─── The workspace's default ────────────────────────────────────────

export async function getWorkloadSettings(ctx: RequestContext): Promise<WorkloadSettingsData> {
    await assertCanViewWorkload(ctx, 'TenantWorkloadSettings');
    const row = await runInPmReadContext(ctx, (db) => WorkloadRepository.settings(db, ctx));
    return row ?? { defaultWeeklyMinutes: DEFAULT_WEEKLY_MINUTES, version: 0 };
}

/** Change the default (`pm_workload.manage`, a person). An unchanged save writes nothing. */
export async function setWorkloadSettings(ctx: RequestContext, input: WorkloadSettingsInput, expectedVersion?: number): Promise<WorkloadSettingsData> {
    await assertCanSetCapacity(ctx, 'TenantWorkloadSettings', ctx.tenantId);
    return runInPmContext(ctx, async (db) => {
        await WorkloadRepository.lockSettings(db, ctx);
        const before = (await WorkloadRepository.settings(db, ctx)) ?? { defaultWeeklyMinutes: DEFAULT_WEEKLY_MINUTES, version: 0 };
        if (expectedVersion !== undefined && expectedVersion !== before.version) throw versionConflict(before);
        if (input.defaultWeeklyMinutes === before.defaultWeeklyMinutes) return before;
        const count = await WorkloadRepository.writeSettings(db, ctx, input.defaultWeeklyMinutes, before.version);
        if (count !== 1) throw versionConflict(before);
        const after: WorkloadSettingsData = { defaultWeeklyMinutes: input.defaultWeeklyMinutes, version: before.version + 1 };
        await logEvent(db, ctx, {
            action: 'WORKLOAD_SETTINGS_SET',
            entityType: 'TenantWorkloadSettings',
            entityId: ctx.tenantId,
            details: `Default capacity set to ${input.defaultWeeklyMinutes} minutes a week`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'TenantWorkloadSettings', operation: before.version === 0 ? 'created' : 'updated', changedFields: ['defaultWeeklyMinutes'] },
            metadata: { before: { defaultWeeklyMinutes: before.defaultWeeklyMinutes }, after: { defaultWeeklyMinutes: after.defaultWeeklyMinutes } },
        });
        return after;
    });
}

// ─── A member's capacity ────────────────────────────────────────────

/** One person's capacity rows, newest first (`pm_workload.view`). */
export async function getMemberCapacity(ctx: RequestContext, userId: string): Promise<MemberCapacityHistory> {
    await assertCanViewWorkload(ctx);
    return runInPmReadContext(ctx, async (db) => {
        await loadWorkloadPerson(db, ctx, userId);
        const settings = await WorkloadRepository.settings(db, ctx);
        const rows = await WorkloadRepository.historyOf(db, ctx, userId);
        const { currentWeek } = await workspaceToday(db, ctx);
        return {
            userId,
            defaultWeeklyMinutes: settings?.defaultWeeklyMinutes ?? DEFAULT_WEEKLY_MINUTES,
            currentWeek: fromEpochDay(currentWeek),
            rows: rows.map(toCapacityData),
        };
    });
}

/** Set a member's capacity from a Monday (`pm_workload.manage`, a person); `expectedVersion` names that Monday's row when there is one. */
export async function setMemberCapacity(ctx: RequestContext, userId: string, input: SetMemberCapacityInput, expectedVersion?: number): Promise<MemberCapacityData> {
    await assertCanSetCapacity(ctx, 'MemberCapacity', userId);
    if (isoWeekday(toEpochDay(input.effectiveFrom)) !== 1) throw badRequest('Capacity changes from a Monday.', { reason: 'NOT_A_MONDAY' });
    return runInPmContext(ctx, async (db) => {
        await lockActivePerson(db, ctx, userId);
        if (input.calendarTeamId && !(await TeamRepository.getById(db, ctx, input.calendarTeamId))) {
            throw badRequest('That team is not in this workspace.', { reason: 'TEAM_NOT_FOUND' });
        }
        const effectiveFrom = dateOnlyValue(input.effectiveFrom);
        const next = { weeklyMinutes: input.weeklyMinutes, calendarTeamId: input.calendarTeamId };
        const before = await WorkloadRepository.findForMonday(db, ctx, userId, effectiveFrom);
        // A version names the row the browser read: none now, or another, is a conflict.
        if (expectedVersion !== undefined && expectedVersion !== before?.version) throw versionConflict(before && toCapacityData(before));
        let row: MemberCapacityRow;
        if (before) {
            const count = await WorkloadRepository.updateVersioned(db, ctx, before.id, before.version, next);
            if (count !== 1) throw versionConflict(toCapacityData(before));
            row = { ...before, ...next, version: before.version + 1 };
        } else {
            const made = await WorkloadRepository.create(db, ctx, { userId, effectiveFrom, ...next, createdByUserId: ctx.userId });
            if (!made) throw versionConflict(null);
            row = made;
        }
        await logEvent(db, ctx, {
            action: 'MEMBER_CAPACITY_SET',
            entityType: 'MemberCapacity',
            entityId: row.id,
            details: `Capacity from ${input.effectiveFrom} set to ${input.weeklyMinutes} minutes a week`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'MemberCapacity', operation: before ? 'updated' : 'created', changedFields: ['weeklyMinutes', 'calendarTeamId'] },
            metadata: {
                userId,
                effectiveFrom: input.effectiveFrom,
                before: before ? { weeklyMinutes: before.weeklyMinutes, calendarTeamId: before.calendarTeamId } : null,
                after: next,
            },
        });
        return toCapacityData(row);
    });
}

/** Remove a change that has not come yet (`pm_workload.manage`, a person). */
export async function removeMemberCapacity(ctx: RequestContext, userId: string, capacityId: string, expectedVersion?: number): Promise<void> {
    await assertCanSetCapacity(ctx, 'MemberCapacity', capacityId);
    await runInPmContext(ctx, async (db) => {
        const row = await WorkloadRepository.findById(db, ctx, userId, capacityId);
        if (!row) throw notFound('Capacity change not found');
        const { currentWeek } = await workspaceToday(db, ctx);
        if (toEpochDay(row.effectiveFrom) <= currentWeek) {
            throw new ConflictError('This capacity is in effect or past; set a new one from a later Monday instead.', { reason: 'CAPACITY_IN_EFFECT' });
        }
        const count = await WorkloadRepository.deleteVersioned(db, ctx, row.id, expectedVersion ?? row.version);
        if (count !== 1) throw versionConflict(toCapacityData(row));
        const effectiveFrom = dateKeyOf(row.effectiveFrom);
        await logEvent(db, ctx, {
            action: 'MEMBER_CAPACITY_REMOVED',
            entityType: 'MemberCapacity',
            entityId: row.id,
            details: `Capacity change from ${effectiveFrom} removed`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'MemberCapacity', operation: 'deleted' },
            metadata: { userId, effectiveFrom, weeklyMinutes: row.weeklyMinutes, calendarTeamId: row.calendarTeamId },
        });
    });
}

// ─── The settings page's members ────────────────────────────────────

/** Of one person's rows, oldest first: the one in force in `currentWeek`, and the next change. */
function inForceAndNext(rows: readonly MemberCapacityRow[], currentWeek: EpochDay) {
    const next = rows.find((r) => toEpochDay(r.effectiveFrom) > currentWeek) ?? null;
    const inForce = rows.filter((r) => toEpochDay(r.effectiveFrom) <= currentWeek).at(-1) ?? null;
    return { inForce: inForce && toCapacityData(inForce), next: next && toCapacityData(next) };
}

/**
 * Every active person with the capacity in force this week and the next change
 * (`pm_workload.manage`: the table is where capacity is changed). At most
 * `WORKLOAD_LIMITS.personLimit`, read one past and refused above (422).
 */
export async function listWorkloadMembers(ctx: RequestContext): Promise<WorkloadMembersData> {
    await assertCanManageWorkload(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const people = await PmMemberRepository.workloadPeople(db, ctx, { active: 'all' }, WORKLOAD_LIMITS.personLimit + 1);
        assertPeopleBound(people.length);
        const settings = await WorkloadRepository.settings(db, ctx);
        const rows = await WorkloadRepository.rowsOf(db, ctx, people.map((p) => p.userId), MEMBER_ROWS_TAKE);
        const { currentWeek } = await workspaceToday(db, ctx);
        const teams = await WorkloadRepository.teams(db, ctx, TEAMS_TAKE);
        const byPerson = new Map<string, MemberCapacityRow[]>();
        for (const r of rows) {
            const own = byPerson.get(r.userId);
            if (own) own.push(r);
            else byPerson.set(r.userId, [r]);
        }
        return {
            defaultWeeklyMinutes: settings?.defaultWeeklyMinutes ?? DEFAULT_WEEKLY_MINUTES,
            currentWeek: fromEpochDay(currentWeek),
            teams,
            members: people.map((p) => ({ ...p, ...inForceAndNext(byPerson.get(p.userId) ?? [], currentWeek) })),
        };
    });
}
