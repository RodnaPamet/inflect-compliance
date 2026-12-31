/**
 * The PM scale seed's estimates, capacity and time off (Islestone module A21b;
 * Islestone's `scripts/seed-scale/workload.ts`, sub-phase 3.5b, same licensor,
 * its volumes), so the Workload page's reads meet real volume:
 *
 *   - **Estimate units**: at 10k the one team in hours; at 100k the first
 *     three teams in hours, the fourth in points and the fifth not at all (the
 *     20,000-item project is the fifth's, so the counted work stays under the
 *     read's bound of 20,000).
 *   - **Estimates** on 60 % of the items of a team that estimates, drawn from
 *     a stream of their own: hours from 30 minutes to 3 days, points on a
 *     Fibonacci scale.
 *   - **Capacity** rows for a quarter of the members (a third of those part
 *     time, some on the first team's calendar): one from a Monday in the past
 *     and one from a Monday in the next weeks.
 *   - **Time off** for half the members: 25 dates each over the past and the
 *     next 26 weeks, whole days and part days, each type padded and then
 *     encrypted by the client under the workspace's own key, as in production.
 *
 * The heavy member always has both.
 */
import type { EstimateUnit } from '@prisma/client';

import { runWithAuditContext } from '@/lib/audit-context';
import { addDays, dateOnlyValue, weekStartOf } from '@/lib/pm/time/week';
import { padTimeOffType, TIME_OFF_TYPES } from '@/lib/pm/workload/time-off';
import { prisma } from '@/lib/prisma';

import { isAbout } from './draws';
import { stream, type Rng } from './random';
import { teamOfProject, type Shape } from './shapes';

const WITH_CAPACITY = 0.25;
const PART_TIME = 1 / 3;
const WITH_TIME_OFF = 0.5;
const TIME_OFF_DATES = 25;
const PART_DAYS = 0.3;
/** Share of a team's items carrying an estimate in its unit. */
const ESTIMATED = 0.6;

const ESTIMATE_MINUTES = [30, 60, 90, 120, 180, 240, 360, 480, 720, 960, 1440] as const;
const ESTIMATE_POINTS = [1, 2, 3, 5, 8, 13] as const;

/** A team's estimate unit by its index (Islestone's): hours at 10k; hours, hours, hours, points, none at 100k. */
export function seedEstimateUnit(teamIndex: number): EstimateUnit | null {
    if (teamIndex < 3) return 'HOURS';
    return teamIndex === 3 ? 'POINTS' : null;
}

/** The estimate columns of the next item of `rng`'s stream. */
export function estimateFor(rng: Rng, unit: EstimateUnit | null): { estimateMinutes: number | null; estimatePoints: number | null } {
    if (unit === null || !rng.chance(ESTIMATED)) return { estimateMinutes: null, estimatePoints: null };
    return unit === 'HOURS' ? { estimateMinutes: rng.pick(ESTIMATE_MINUTES), estimatePoints: null } : { estimateMinutes: null, estimatePoints: rng.pick(ESTIMATE_POINTS) };
}

/** Capacity rows and time off for the writers, written once, when the workspace holds none. The heavy member is the first. */
export async function seedCapacityAndTimeOff(tenantId: string, slug: string, writerIds: readonly string[], teamId: string): Promise<void> {
    if (await prisma.timeOff.findFirst({ where: { tenantId }, select: { id: true } })) return;
    const rng = stream(slug, 'workload');
    const owner = writerIds[0]!;
    const thisMonday = weekStartOf(new Date().toISOString().slice(0, 10));
    const capacity: Array<{ tenantId: string; userId: string; effectiveFrom: Date; weeklyMinutes: number; calendarTeamId: string | null; createdByUserId: string }> = [];
    const timeOff: Array<{ tenantId: string; userId: string; day: Date; minutes: number | null; offType: string; createdByUserId: string; updatedByUserId: string }> = [];
    for (const [i, userId] of writerIds.entries()) {
        if (i === 0 || rng.chance(WITH_CAPACITY)) {
            const partTime = rng.chance(PART_TIME);
            const calendarTeamId = rng.chance(0.3) ? teamId : null;
            for (const week of [rng.int(-26, -1), rng.int(1, 12)]) {
                capacity.push({
                    tenantId,
                    userId,
                    effectiveFrom: dateOnlyValue(addDays(thisMonday, week * 7)),
                    weeklyMinutes: partTime ? rng.pick([1200, 1440, 1800]) : rng.pick([2250, 2400]),
                    calendarTeamId,
                    createdByUserId: owner,
                });
            }
        }
        if (i === 0 || rng.chance(WITH_TIME_OFF)) {
            const days = new Set<number>();
            while (days.size < TIME_OFF_DATES) days.add(rng.int(-26 * 7, 26 * 7));
            for (const d of days) {
                timeOff.push({
                    tenantId,
                    userId,
                    day: dateOnlyValue(addDays(thisMonday, d)),
                    minutes: rng.chance(PART_DAYS) ? rng.pick([60, 120, 240]) : null,
                    offType: padTimeOffType(rng.pick(TIME_OFF_TYPES)),
                    createdByUserId: userId,
                    updatedByUserId: userId,
                });
            }
        }
    }
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.memberCapacity.createMany({ data: capacity });
        await prisma.timeOff.createMany({ data: timeOff });
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."MemberCapacity"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."TimeOff"');
}

/** What the estimates, capacity and time off promise, as problems (none when they hold). */
export async function verifyWorkload(tenantId: string, slug: string, shape: Shape): Promise<string[]> {
    const problems: string[] = [];
    const estimated = await prisma.workItem.count({ where: { tenantId, OR: [{ estimateMinutes: { not: null } }, { estimatePoints: { not: null } }] } });
    const expected = ESTIMATED * shape.projects.reduce((sum, size, p) => sum + (seedEstimateUnit(teamOfProject(shape, p)) === null ? 0 : size), 0);
    if (!isAbout(estimated, expected, 0.2)) problems.push(`${slug} has ${estimated} estimated items, about ${Math.round(expected)} expected`);
    const [row] = await prisma.$queryRaw<Array<{ people: bigint; dates: bigint; plain: bigint; lengths: bigint; capacity: bigint }>>`
        SELECT count(DISTINCT "userId") AS people, count(*) AS dates,
               count(*) FILTER (WHERE "offType" NOT LIKE 'v2:%') AS plain, count(DISTINCT length("offType")) AS lengths,
               (SELECT count(*) FROM "pm"."MemberCapacity" WHERE "tenantId" = ${tenantId}) AS capacity
          FROM "pm"."TimeOff" WHERE "tenantId" = ${tenantId}`;
    if (Number(row?.dates ?? 0) !== Number(row?.people ?? 0) * TIME_OFF_DATES || Number(row?.dates ?? 0) === 0) problems.push(`${slug} has ${row?.dates ?? 0} dates of time off for ${row?.people ?? 0} people, ${TIME_OFF_DATES} each expected`);
    if (Number(row?.plain ?? 0) > 0) problems.push(`${slug} has time off not under the workspace's own key`);
    if (Number(row?.lengths ?? 0) > 1) problems.push(`${slug} has time-off types whose ciphertexts differ in length`);
    if (Number(row?.capacity ?? 0) < 2) problems.push(`${slug} has ${row?.capacity ?? 0} capacity rows, the heavy member's two at least`);
    return problems;
}
