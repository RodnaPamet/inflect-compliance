/**
 * The PM module's cycles and cycle schedules (Islestone module A6a;
 * Islestone's `usecases/cycle.ts`, same licensor; its owner decisions 62 to
 * 75 and ADR 0006 "Cycle", "Cycle schedule").
 *
 * - A cycle belongs to one team and never overlaps another of the team (the
 *   `Cycle_no_overlap` exclusion constraint, and the same check here under
 *   the team's cycle lock so a person gets a 409, not a database error).
 * - A team's cycle schedule makes cycles: saving it fills the current window
 *   and `upcomingCount` more, replacing the schedule's own upcoming cycles
 *   that hold no items; the nightly rollover (A6b) keeps it filled.
 * - Status is derived (`cycleStatus`): "today" is the date in
 *   `NOTIFICATIONS_TZ` through the module's clock seam (`todayClock`).
 * - Counts read only items in projects the caller can see.
 * - Putting an item in a cycle is a single-field change: `If-Match`
 *   optional, the version increases, a completed cycle refuses.
 *
 * - The burn-up (A6b) is computed on every read from the transition record,
 *   over the items in projects the caller can see; never stored.
 *
 * Every write is audited (`logEvent`, with the transaction client).
 */
import type { CycleRollover, EstimateUnit, WorkflowStateCategory } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import {
    CYCLE_LENGTH_WEEKS,
    CYCLE_MAX_DAYS,
    CYCLE_UPCOMING_COUNT,
    cycleLabel,
    cycleStatus,
    dayKey,
    daysBetween,
    daysLeft,
    fromDayKey,
    planScheduledCycles,
    type CycleStatus,
} from '@/app-layer/domain/pm/cycle';
import { burnUp, type BurnUpMeasure } from '@/app-layer/domain/pm/burn-up';
import { assertCanManageCycles, assertCanReadCycles, mayReadCycles } from '@/app-layer/policies/pm/cycle';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { CycleRepository, type CycleRow, type CycleScheduleRow } from '@/app-layer/repositories/pm/CycleRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { BURN_UP_ITEM_CAP, WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository, type WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import { env } from '@/env';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { watchPhrase } from '@/lib/modules/pm/notification-sentences';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { BurnUpData, CycleCounts, CycleData, CycleScheduleData, ViewCycle } from '@/lib/pm/work-items/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { auditWords, auditWordsByProject } from './audit-words';
import { recordWorkItemEvent } from './automation-events';
import { ringWatchers } from './bells';
import { assertFieldWrite } from './field-set';
import { getWorkItem } from './work-item';
import { keyOf, loadWritableItem, throwWriteConflict } from './work-item-shared';
import { resolveWorkingCalendars } from './working-calendar';

/** The most items one cycle delete clears (an upcoming cycle; far above a real one). */
export const CYCLE_CLEAR_CAP = 5_000;

/** The zone "today" is read in for cycles, as for due dates. */
export function cycleTimeZone(): string {
    return env.NOTIFICATIONS_TZ;
}

/** The calendar date of `instant` in `timeZone`, as a date-only value (UTC midnight). */
export function dayIn(instant: Date, timeZone: string): Date {
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
    return fromDayKey(ymd);
}

/** "Today" as cycles read it: the date in `NOTIFICATIONS_TZ`, through the clock seam. */
export function cycleToday(): Date {
    const tz = cycleTimeZone();
    return dayIn(todayClock(tz), tz);
}

export function toViewCycle(c: CycleRow, on: Date): ViewCycle {
    return {
        id: c.id,
        teamId: c.teamId,
        number: c.number,
        name: c.name,
        startsOn: dayKey(c.startsOn),
        endsOn: dayKey(c.endsOn),
        status: cycleStatus(c, on),
    };
}

function emptyCounts(): CycleCounts {
    return { scope: 0, started: 0, completed: 0 };
}

/** Group-by rows (cycle × category) into the three numbers per cycle; cancelled items count nowhere. */
export function countsOf(rows: ReadonlyArray<{ cycleId: string | null; stateCategory: WorkflowStateCategory; _count: { _all: number } }>) {
    const out = new Map<string, CycleCounts>();
    for (const r of rows) {
        if (!r.cycleId || r.stateCategory === 'CANCELLED') continue;
        const c = out.get(r.cycleId) ?? emptyCounts();
        c.scope += r._count._all;
        if (r.stateCategory === 'STARTED' || r.stateCategory === 'DONE') c.started += r._count._all;
        if (r.stateCategory === 'DONE') c.completed += r._count._all;
        out.set(r.cycleId, c);
    }
    return out;
}

function toCycleData(c: CycleRow, on: Date, counts: CycleCounts | undefined): CycleData {
    return {
        ...toViewCycle(c, on),
        fromSchedule: c.fromSchedule,
        completedAt: c.completedAt ? c.completedAt.toISOString() : null,
        daysLeft: c.completedAt ? 0 : daysLeft(c, on),
        counts: counts ?? emptyCounts(),
    };
}

async function cycleDataList(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, cycles: readonly CycleRow[], on: Date) {
    const counts = countsOf(await WorkItemRepository.countsByCycle(db, ctx, v, cycles.map((c) => c.id)));
    return cycles.map((c) => toCycleData(c, on, counts.get(c.id)));
}

/** The cycles the views name (pickers, filters, lanes); `[]` for a viewer without `pm_cycles.view`. */
export async function viewCyclesInTx(db: PrismaTx, ctx: RequestContext): Promise<ViewCycle[]> {
    if (!mayReadCycles(ctx)) return [];
    const on = cycleToday();
    return (await CycleRepository.list(db, ctx)).map((c) => toViewCycle(c, on));
}

/** The ids of the cycles current today, each team's (the list filter's `current`, A6c). */
export async function currentCycleIdsInTx(db: PrismaTx, ctx: RequestContext): Promise<string[]> {
    const on = cycleToday();
    return (await CycleRepository.list(db, ctx)).filter((c) => cycleStatus(c, on) === 'current').map((c) => c.id);
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function listCycles(ctx: RequestContext, query: { teamId?: string; status?: CycleStatus } = {}): Promise<CycleData[]> {
    await assertCanReadCycles(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const on = cycleToday();
        const v = await visibleProjects(ctx, db);
        const cycles = (await CycleRepository.list(db, ctx, { teamId: query.teamId })).filter((c) => !query.status || cycleStatus(c, on) === query.status);
        return cycleDataList(db, ctx, v, cycles, on);
    });
}

export async function getCycle(ctx: RequestContext, id: string): Promise<CycleData & { team: { id: string; name: string } }> {
    await assertCanReadCycles(ctx, id);
    return runInPmReadContext(ctx, async (db) => {
        const cycle = await CycleRepository.getById(db, ctx, id);
        if (!cycle) throw notFound('Cycle not found');
        const team = await TeamRepository.getById(db, ctx, cycle.teamId);
        if (!team) throw notFound('Cycle not found');
        const [data] = await cycleDataList(db, ctx, await visibleProjects(ctx, db), [cycle], cycleToday());
        return { ...data!, team: { id: team.id, name: team.name } };
    });
}

/**
 * The measures a cycle's burn-up offers (A19a; Islestone's decision 259):
 * items always; points or hours while the cycle's team estimates in them.
 */
export function burnUpMeasuresFor(unit: EstimateUnit | null | undefined): BurnUpMeasure[] {
    if (unit === 'POINTS') return ['items', 'points'];
    if (unit === 'HOURS') return ['items', 'hours'];
    return ['items'];
}

/**
 * A cycle's burn-up (Islestone's owner decisions 65 and 66), over the items
 * the caller can see: live, unarchived projects', as the counts read them, so
 * a deleted or archived project's items leave the chart as they leave the
 * counts. Days end at midnight in the zone of the team's working calendar
 * (the workspace's, else `NOTIFICATIONS_TZ`; A22a, Islestone's decision 316),
 * so this chart and an Analytics burn-up of the same cycle agree; today at `now`.
 */
export async function getCycleBurnUp(ctx: RequestContext, id: string, now: Date = new Date(), measure: BurnUpMeasure = 'items'): Promise<BurnUpData> {
    await assertCanReadCycles(ctx, id);
    return runInPmReadContext(ctx, async (db) => {
        const cycle = await CycleRepository.getById(db, ctx, id);
        if (!cycle) throw notFound('Cycle not found');
        // The team's CURRENT unit decides what may be counted (A19a): the
        // other column is kept on the items, hidden and uncounted.
        const measures = burnUpMeasuresFor(await TeamRepository.estimateUnitOf(db, ctx, cycle.teamId));
        if (!measures.includes(measure)) {
            throw badRequest("This cycle's team does not estimate in that unit.", { reason: 'MEASURE_UNAVAILABLE', measures });
        }
        const tz = (await resolveWorkingCalendars(db, ctx, [cycle.teamId])).forTeam(cycle.teamId).timeZone;
        const on = dayIn(todayClock(tz, now), tz);
        if (on.getTime() < cycle.startsOn.getTime()) return { points: [], truncated: false, measure, measures };
        const ids = await WorkItemTransitionRepository.itemIdsEverInCycle(db, ctx, cycle.id);
        const truncated = ids.length > BURN_UP_ITEM_CAP;
        const rows = await WorkItemTransitionRepository.transitionsOf(db, ctx, ids.slice(0, BURN_UP_ITEM_CAP), now);
        const visible = new Set((await ProjectRepository.list(db, ctx, await visibleProjects(ctx, db))).map((p) => p.id));
        const points = burnUp({
            cycleId: cycle.id,
            startsOn: cycle.startsOn,
            endsOn: cycle.endsOn,
            today: on,
            now,
            tz,
            measure,
            transitions: rows
                .filter((r) => visible.has(r.projectId))
                .map((r) => ({
                    workItemId: r.workItemId,
                    cycleId: r.cycleId,
                    stateCategory: r.stateCategory,
                    deleted: r.deleted,
                    at: r.at,
                    seq: Number(r.id),
                    estimatePoints: r.estimatePoints,
                    estimateMinutes: r.estimateMinutes,
                })),
        });
        return { points, truncated, measure, measures };
    });
}

// ─── Cycle writes ─────────────────────────────────────────────────────────

function cleanName(name: string | null | undefined): string | null {
    if (name === undefined || name === null) return null;
    const clean = sanitizePlainText(name).trim();
    return clean || null;
}

function assertSpan(startsOn: Date, endsOn: Date) {
    const span = daysBetween(startsOn, endsOn);
    if (span < 0) throw badRequest('A cycle ends on or after the day it starts.');
    if (span + 1 > CYCLE_MAX_DAYS) throw badRequest(`A cycle lasts at most ${CYCLE_MAX_DAYS} days.`);
}

async function assertNoOverlap(db: PrismaTx, ctx: RequestContext, teamId: string, startsOn: Date, endsOn: Date, exceptId?: string) {
    const clash = await CycleRepository.overlapping(db, ctx, teamId, startsOn, endsOn, exceptId);
    if (clash.length > 0) {
        throw new ConflictError(`These dates overlap ${cycleLabel(clash[0]!)} (${dayKey(clash[0]!.startsOn)} to ${dayKey(clash[0]!.endsOn)}).`, {
            reason: 'CYCLE_OVERLAP',
            cycleId: clash[0]!.id,
        });
    }
}

async function auditCycle(db: PrismaTx, ctx: RequestContext, action: string, c: CycleRow, operation: 'created' | 'updated' | 'deleted', extra: Record<string, unknown> = {}) {
    await logEvent(db, ctx, {
        action,
        entityType: 'Cycle',
        entityId: c.id,
        details: `${operation === 'created' ? 'Created' : operation === 'deleted' ? 'Deleted' : 'Changed'} ${cycleLabel(c)} (${dayKey(c.startsOn)} to ${dayKey(c.endsOn)})`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Cycle', operation, summary: action },
        metadata: { teamId: c.teamId, number: c.number, startsOn: dayKey(c.startsOn), endsOn: dayKey(c.endsOn), ...extra },
    });
}

export interface CreateCycleInput {
    teamId: string;
    name?: string | null;
    startsOn: string;
    endsOn: string;
}

/** A one-off cycle: any dates that end today or later and overlap no cycle of the team. */
export async function createCycle(ctx: RequestContext, input: CreateCycleInput): Promise<CycleData> {
    await assertCanManageCycles(ctx);
    const startsOn = fromDayKey(input.startsOn);
    const endsOn = fromDayKey(input.endsOn);
    assertSpan(startsOn, endsOn);
    const on = cycleToday();
    if (endsOn.getTime() < on.getTime()) throw badRequest('A new cycle must end today or later.');
    const name = cleanName(input.name);
    return runInPmContext(ctx, async (db) => toCycleData(await createCycleInTx(db, ctx, { teamId: input.teamId, name, startsOn, endsOn }), on, undefined));
}

/** The cycle in a caller's transaction, which checked its span and its end: a person's own, and the sample project's (8.2). */
export async function createCycleInTx(db: PrismaTx, ctx: RequestContext, input: { teamId: string; name: string | null; startsOn: Date; endsOn: Date }): Promise<CycleRow> {
    await CycleRepository.lockTeamCycles(db, input.teamId);
    const team = await TeamRepository.getById(db, ctx, input.teamId);
    if (!team) throw notFound('Team not found');
    await assertNoOverlap(db, ctx, team.id, input.startsOn, input.endsOn);
    const number = await CycleRepository.nextNumber(db, ctx, team.id);
    const cycle = await CycleRepository.create(db, ctx, { ...input, teamId: team.id, number, fromSchedule: false });
    await auditCycle(db, ctx, 'CYCLE_CREATED', cycle, 'created', { fromSchedule: false });
    return cycle;
}

/**
 * A cycle an import makes from a Jira sprint (A39d; Islestone's decision 726),
 * in the import's transaction: a one-off cycle's rules, audited with
 * `via: 'import'`. A refusal throws and the import stops: its dry run chose
 * only sprints that passed.
 */
export async function createImportedCycleInTx(db: PrismaTx, ctx: RequestContext, input: { teamId: string; name: string | null; startsOn: string; endsOn: string }, importId: string): Promise<CycleRow> {
    await assertCanManageCycles(ctx);
    const startsOn = fromDayKey(input.startsOn);
    const endsOn = fromDayKey(input.endsOn);
    assertSpan(startsOn, endsOn);
    if (endsOn.getTime() < cycleToday().getTime()) throw badRequest('A new cycle must end today or later.', { reason: 'CYCLE_ENDED' });
    await CycleRepository.lockTeamCycles(db, input.teamId);
    await assertNoOverlap(db, ctx, input.teamId, startsOn, endsOn);
    const number = await CycleRepository.nextNumber(db, ctx, input.teamId);
    const cycle = await CycleRepository.create(db, ctx, { teamId: input.teamId, number, name: cleanName(input.name), startsOn, endsOn, fromSchedule: false });
    await auditCycle(db, ctx, 'CYCLE_CREATED', cycle, 'created', { fromSchedule: false, via: 'import', importId });
    return cycle;
}

export interface UpdateCycleInput {
    name?: string | null;
    startsOn?: string;
    endsOn?: string;
}

/**
 * Rename a cycle, move a future cycle's dates, or move the end of a current
 * one (not before today). A completed cycle is read-only (409); a started one
 * keeps its start (409). A schedule's cycle whose dates a person moved is no
 * longer the schedule's to replace.
 */
export async function updateCycle(ctx: RequestContext, id: string, input: UpdateCycleInput): Promise<CycleData> {
    await assertCanManageCycles(ctx, id);
    const on = cycleToday();
    return runInPmContext(ctx, async (db) => {
        const existing = await CycleRepository.getById(db, ctx, id);
        if (!existing) throw notFound('Cycle not found');
        await CycleRepository.lockTeamCycles(db, existing.teamId);
        const cycle = await CycleRepository.getById(db, ctx, id);
        if (!cycle) throw notFound('Cycle not found');
        const status = cycleStatus(cycle, on);
        if (status === 'completed') throw new ConflictError('A completed cycle cannot be changed.', { reason: 'CYCLE_COMPLETED' });

        const data: { name?: string | null; startsOn?: Date; endsOn?: Date; fromSchedule?: boolean } = {};
        const changed: string[] = [];
        if (input.name !== undefined) {
            data.name = cleanName(input.name);
            changed.push('name');
        }
        const startsOn = input.startsOn !== undefined ? fromDayKey(input.startsOn) : cycle.startsOn;
        const endsOn = input.endsOn !== undefined ? fromDayKey(input.endsOn) : cycle.endsOn;
        const datesMoved = startsOn.getTime() !== cycle.startsOn.getTime() || endsOn.getTime() !== cycle.endsOn.getTime();
        if (datesMoved) {
            if (startsOn.getTime() !== cycle.startsOn.getTime() && status !== 'upcoming') {
                throw new ConflictError('A cycle that has started keeps its start date.', { reason: 'CYCLE_STARTED' });
            }
            if (status === 'upcoming' && startsOn.getTime() < on.getTime()) throw badRequest('An upcoming cycle cannot start in the past.');
            if (endsOn.getTime() < on.getTime()) throw badRequest('A cycle cannot end before today.');
            assertSpan(startsOn, endsOn);
            await assertNoOverlap(db, ctx, cycle.teamId, startsOn, endsOn, cycle.id);
            data.startsOn = startsOn;
            data.endsOn = endsOn;
            data.fromSchedule = false;
            changed.push('dates');
        }
        if (changed.length === 0) return (await cycleDataList(db, ctx, await visibleProjects(ctx, db), [cycle], on))[0]!;
        if ((await CycleRepository.update(db, ctx, id, data)) === 0) throw notFound('Cycle not found');
        const after = (await CycleRepository.getById(db, ctx, id))!;
        await auditCycle(db, ctx, 'CYCLE_UPDATED', after, 'updated', {
            changedFields: changed,
            ...(datesMoved ? { fromStartsOn: dayKey(cycle.startsOn), fromEndsOn: dayKey(cycle.endsOn) } : {}),
        });
        return (await cycleDataList(db, ctx, await visibleProjects(ctx, db), [after], on))[0]!;
    });
}

/**
 * Delete an upcoming cycle. Its items leave it first (their versions
 * increase, each audited), deleted items and items in hidden projects
 * included, or the RESTRICT foreign key would refuse the delete.
 */
export async function deleteCycle(ctx: RequestContext, id: string): Promise<{ deleted: true; clearedItems: number }> {
    await assertCanManageCycles(ctx, id);
    const on = cycleToday();
    return runInPmContext(ctx, async (db) => {
        const existing = await CycleRepository.getById(db, ctx, id);
        if (!existing) throw notFound('Cycle not found');
        await CycleRepository.lockTeamCycles(db, existing.teamId);
        const cycle = await CycleRepository.getById(db, ctx, id);
        if (!cycle) throw notFound('Cycle not found');
        if (cycleStatus(cycle, on) !== 'upcoming') {
            throw new ConflictError('Only an upcoming cycle can be deleted.', { reason: 'CYCLE_NOT_UPCOMING' });
        }
        const cleared = await clearCycleItemsInTx(db, ctx, cycle, 'cycle_deleted');
        await CycleRepository.delete(db, ctx, cycle.id);
        await auditCycle(db, ctx, 'CYCLE_DELETED', cycle, 'deleted', { clearedItems: cleared });
        return { deleted: true as const, clearedItems: cleared };
    });
}

/** Take every item out of a cycle (see `idsInCycleIncludingDeleted`), each change audited. */
async function clearCycleItemsInTx(db: PrismaTx, ctx: RequestContext, cycle: CycleRow, reason: 'cycle_deleted'): Promise<number> {
    const rows = await WorkItemRepository.idsInCycleIncludingDeleted(db, ctx, cycle.id, CYCLE_CLEAR_CAP + 1);
    if (rows.length > CYCLE_CLEAR_CAP) {
        throw new ConflictError('This cycle holds too many work items to delete in one step. Move some to another cycle first.', {
            reason: 'CYCLE_TOO_LARGE',
        });
    }
    // Locked in id order before the write (Islestone's decision 173).
    const locked = await WorkItemRepository.lockForWrite(db, ctx, rows.map((r) => r.id));
    const count = await WorkItemRepository.clearCycleIncludingDeleted(db, ctx, locked, cycle.id);
    const wordsOf = await auditWordsByProject(db, ctx, rows.map((r) => r.projectId));
    for (const r of rows) {
        const say = wordsOf(r.projectId);
        // guardrail-allow: n+1 — one audit entry per item the cycle's delete cleared, at most CYCLE_CLEAR_CAP.
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_CYCLE_CHANGED',
            entityType: 'WorkItem',
            entityId: r.id,
            details: `Took ${keyOf(r)} out of ${say(cycleLabel(cycle))}`,
            detailsJson: { category: 'custom', event: 'cycle_changed', fromCycleId: cycle.id, toCycleId: null, reason },
            metadata: { fromCycleId: cycle.id, toCycleId: null, reason },
        });
        if (!r.deletedAt) recordWorkItemEvent(db, ctx, 'WORK_ITEM_CYCLE_CHANGED', r, { fromCycleId: cycle.id, toCycleId: null });
    }
    return count;
}

// ─── Schedules ────────────────────────────────────────────────────────────

function toScheduleData(teamId: string, s: CycleScheduleRow | null, on: Date): CycleScheduleData {
    if (!s) {
        return {
            teamId,
            saved: false,
            enabled: false,
            lengthWeeks: CYCLE_LENGTH_WEEKS.default,
            firstStartsOn: dayKey(on),
            upcomingCount: CYCLE_UPCOMING_COUNT.default,
            rollover: 'NEXT_CYCLE',
        };
    }
    return {
        teamId,
        saved: true,
        enabled: s.enabled,
        lengthWeeks: s.lengthWeeks,
        firstStartsOn: dayKey(s.firstStartsOn),
        upcomingCount: s.upcomingCount,
        rollover: s.rollover,
    };
}

export async function getCycleSchedule(ctx: RequestContext, teamId: string): Promise<CycleScheduleData> {
    await assertCanReadCycles(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const team = await TeamRepository.getById(db, ctx, teamId);
        if (!team) throw notFound('Team not found');
        return toScheduleData(team.id, await CycleRepository.getSchedule(db, ctx, team.id), cycleToday());
    });
}

export interface SetCycleScheduleInput {
    enabled: boolean;
    lengthWeeks: number;
    firstStartsOn: string;
    upcomingCount: number;
    rollover: CycleRollover;
}

/**
 * Save a team's cycle settings. While enabled, the schedule's own upcoming
 * cycles that hold no items are replaced and the windows refilled, in this
 * request; a disabled schedule keeps every cycle and still says where
 * unfinished items go at rollover.
 */
export async function setCycleSchedule(ctx: RequestContext, teamId: string, input: SetCycleScheduleInput): Promise<CycleScheduleData & { created: number; replaced: number }> {
    await assertCanManageCycles(ctx);
    const on = cycleToday();
    return runInPmContext(ctx, async (db) => {
        await CycleRepository.lockTeamCycles(db, teamId);
        const team = await TeamRepository.getById(db, ctx, teamId);
        if (!team) throw notFound('Team not found');
        const schedule = await CycleRepository.upsertSchedule(db, ctx, team.id, {
            enabled: input.enabled,
            lengthWeeks: input.lengthWeeks,
            firstStartsOn: fromDayKey(input.firstStartsOn),
            upcomingCount: input.upcomingCount,
            rollover: input.rollover,
        });
        let replaced = 0;
        let created = 0;
        if (schedule.enabled) {
            replaced = await replaceEmptyScheduledCyclesInTx(db, ctx, team.id, on);
            created = await fillScheduleInTx(db, ctx, schedule, on);
        }
        await logEvent(db, ctx, {
            action: 'CYCLE_SCHEDULE_SET',
            entityType: 'CycleSchedule',
            entityId: schedule.id,
            details: `Saved the cycle schedule of ${team.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'CycleSchedule', operation: 'updated', summary: 'CYCLE_SCHEDULE_SET' },
            metadata: {
                teamId: team.id,
                enabled: schedule.enabled,
                lengthWeeks: schedule.lengthWeeks,
                firstStartsOn: dayKey(schedule.firstStartsOn),
                upcomingCount: schedule.upcomingCount,
                rollover: schedule.rollover,
                created,
                replaced,
            },
        });
        return { ...toScheduleData(team.id, schedule, on), created, replaced };
    });
}

/** Delete the schedule's upcoming cycles that hold no items at all (deleted items count). */
async function replaceEmptyScheduledCyclesInTx(db: PrismaTx, ctx: RequestContext, teamId: string, on: Date): Promise<number> {
    const candidates = (await CycleRepository.openForTeam(db, ctx, teamId)).filter((c) => c.fromSchedule && cycleStatus(c, on) === 'upcoming');
    if (candidates.length === 0) return 0;
    const used = new Set(await WorkItemRepository.cycleIdsInUse(db, ctx, candidates.map((c) => c.id)));
    let removed = 0;
    for (const c of candidates) {
        if (used.has(c.id)) continue;
        // guardrail-allow: n+1 — one delete per empty scheduled cycle, at most the schedule's upcoming count.
        removed += await CycleRepository.delete(db, ctx, c.id);
        await auditCycle(db, ctx, 'CYCLE_DELETED', c, 'deleted', { reason: 'schedule_replaced' });
    }
    return removed;
}

/**
 * Make the schedule's missing windows (`planScheduledCycles`), each a new
 * cycle numbered after the team's last, audited as the caller (a person
 * saving the schedule, or the rollover job's system user). The caller holds
 * the team's cycle lock.
 */
export async function fillScheduleInTx(
    db: PrismaTx,
    ctx: RequestContext,
    schedule: Pick<CycleScheduleRow, 'teamId' | 'lengthWeeks' | 'firstStartsOn' | 'upcomingCount' | 'enabled'>,
    on: Date,
): Promise<number> {
    if (!schedule.enabled) return 0;
    const existing = await CycleRepository.endingOnOrAfter(db, ctx, schedule.teamId, on);
    const plan = planScheduledCycles(schedule, existing, on);
    let number = plan.length > 0 ? await CycleRepository.nextNumber(db, ctx, schedule.teamId) : 0;
    for (const w of plan) {
        // guardrail-allow: n+1 — one cycle per missing window, at most the schedule's upcoming count plus one.
        const cycle = await CycleRepository.create(db, ctx, {
            teamId: schedule.teamId,
            number,
            name: null,
            startsOn: w.startsOn,
            endsOn: w.endsOn,
            fromSchedule: true,
        });
        await auditCycle(db, ctx, 'CYCLE_CREATED', cycle, 'created', { fromSchedule: true });
        number += 1;
    }
    return plan.length;
}

// ─── An item's cycle ──────────────────────────────────────────────────────

/**
 * The cycle an item of `teamId` may join: the team's own (400 otherwise; the
 * composite FK would refuse it too) and not completed (409 `CYCLE_COMPLETED`).
 */
export async function assertCycleTakesItems(db: PrismaTx, ctx: RequestContext, cycleId: string, teamId: string): Promise<CycleRow> {
    const cycle = await CycleRepository.getById(db, ctx, cycleId);
    if (!cycle) throw notFound('Cycle not found');
    if (cycle.teamId !== teamId) throw badRequest(`${cycleLabel(cycle)} belongs to another team.`);
    if (cycle.completedAt) throw new ConflictError(`${cycleLabel(cycle)} is completed and takes no work items.`, { reason: 'CYCLE_COMPLETED' });
    return cycle;
}

/** What putting an item in this cycle, or in none, refuses, read and never written; answers the cycle. Asked by the write, and by an agent's proposal of one (6.2c). */
export async function assertCycleFits(db: PrismaTx, ctx: RequestContext, item: WorkItemGateRow, cycleId: string | null): Promise<CycleRow | null> {
    await assertFieldWrite(db, ctx, item, { cycleId });
    return cycleId ? assertCycleTakesItems(db, ctx, cycleId, item.teamId) : null;
}

/**
 * Put an item in a cycle of its own team, or take it out (`null`). A
 * single-field change: `If-Match` optional, the version increases.
 */
export async function setWorkItemCycle(ctx: RequestContext, id: string, input: { cycleId: string | null }, expectedVersion?: number) {
    await assertCanEditWorkItems(ctx, id);
    await runInPmContext(ctx, (db) => setCycleInTx(db, ctx, id, input, expectedVersion));
    return getWorkItem(ctx, id);
}

/** The same write in the caller's transaction, which has asked the key (an approved proposal, 6.2c). */
export async function setCycleInTx(db: PrismaTx, ctx: RequestContext, id: string, input: { cycleId: string | null }, expectedVersion?: number): Promise<void> {
    const v = await visibleProjects(ctx, db);
    await loadWritableItem(db, ctx, v, id);
    await WorkItemRepository.lockForWrite(db, ctx, [id]);
    const item = await loadWritableItem(db, ctx, v, id);
    if (item.cycleId === input.cycleId) return;
    const to = await assertCycleFits(db, ctx, item, input.cycleId);
    const count = await WorkItemRepository.updateVersioned(db, ctx, v, id, expectedVersion, { cycleId: to?.id ?? null });
    if (count === 0) await throwWriteConflict(db, ctx, v, id);
    const say = await auditWords(db, ctx, item.projectId);
    await logEvent(db, ctx, {
        action: 'WORK_ITEM_CYCLE_CHANGED',
        entityType: 'WorkItem',
        entityId: id,
        details: to ? `Put ${keyOf(item)} in ${say(cycleLabel(to))}` : `Took ${keyOf(item)} out of its cycle`,
        detailsJson: { category: 'custom', event: 'cycle_changed', fromCycleId: item.cycleId, toCycleId: to?.id ?? null },
        metadata: { fromCycleId: item.cycleId, toCycleId: to?.id ?? null },
    });
    recordWorkItemEvent(db, ctx, 'WORK_ITEM_CYCLE_CHANGED', item, { fromCycleId: item.cycleId, toCycleId: to?.id ?? null });
    ringWatchers(db, ctx, id, 'updated', to ? watchPhrase('cycle', { name: cycleLabel(to) }) : watchPhrase('cycleCleared'));
}
