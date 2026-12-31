/**
 * What the PM module's capacity, time-off and workload usecases share
 * (Islestone module A21; Islestone's `workload-shared.ts`, sub-phase 3.5a, same
 * licensor): today and the current week in the workspace calendar's zone, a
 * person of the Workload page, and the lock on the person a write names.
 */
import { todayIn, type EpochDay } from '@/app-layer/domain/pm/schedule/calendar';
import { mondayOf } from '@/app-layer/domain/pm/workload/capacity';
import { PmMemberRepository, type WorkloadPersonRecord } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, notFound } from '@/lib/errors/types';
import { todayClock } from '@/lib/pm/clock';
import { WORKLOAD_LIMITS } from '@/lib/pm/workload/time-off';

import { refuseForSeat } from './person-refusal';
import { resolveWorkingCalendars, type WorkingCalendarSet } from './working-calendar';

/** Minutes a week of a member with no capacity of their own, while no settings row is saved (40 hours). */
export const DEFAULT_WEEKLY_MINUTES = 2_400;

export interface WorkspaceToday {
    today: EpochDay;
    /** The current week's Monday. */
    currentWeek: EpochDay;
    timeZone: string;
}

/** Today and the current week's Monday in the zone of a set's workspace calendar. */
export function todayOfCalendars(calendars: WorkingCalendarSet): WorkspaceToday {
    const timeZone = calendars.workspace.timeZone;
    const today = todayIn(timeZone, todayClock(timeZone));
    return { today, currentWeek: mondayOf(today), timeZone };
}

/** Today and the current week's Monday for the workspace. */
export async function workspaceToday(db: PrismaTx, ctx: RequestContext): Promise<WorkspaceToday> {
    return todayOfCalendars(await resolveWorkingCalendars(db, ctx, []));
}

/** One person of the Workload page, whatever their status; 404 for anybody else. */
export async function loadWorkloadPerson(db: PrismaTx, ctx: RequestContext, userId: string): Promise<WorkloadPersonRecord> {
    const [person] = await PmMemberRepository.workloadPeople(db, ctx, { active: [], anyStatus: [userId] }, 1);
    if (!person) throw notFound('Member not found');
    return person;
}

/** The 422 of a read past the most people one covers. */
export function assertPeopleBound(count: number): void {
    if (count <= WORKLOAD_LIMITS.personLimit) return;
    throw new AppError(`This covers more than ${WORKLOAD_LIMITS.personLimit} people.`, 'WORKLOAD_TOO_LARGE', 422, true, { reason: 'WORKLOAD_TOO_LARGE', limit: WORKLOAD_LIMITS.personLimit });
}

/**
 * Lock the membership of the person a write names `FOR KEY SHARE` (Islestone's
 * decision 280): a removal in flight is waited for, and a person who is gone,
 * not ACTIVE or a Guest in the module is a 400.
 */
export async function lockActivePerson(db: PrismaTx, ctx: RequestContext, userId: string): Promise<void> {
    const active = await PmMemberRepository.lockActiveUserIds(db, ctx, null, [userId]);
    if (!active.has(userId)) await refuseForSeat(db, ctx, [userId], { reason: 'NOT_A_MEMBER' });
    if (!active.has(userId)) throw badRequest('That person is not an active member of this workspace.', { reason: 'NOT_A_MEMBER' });
}
