/**
 * The PM scale seed's time entries (Islestone module A19c; Islestone's
 * `scripts/seed-scale/time.ts`, same licensor, its volumes): about five
 * entries on 60 % of the live items over the last 26 weeks, by writers drawn
 * as assignees are, and a full working week for the heavy member every week
 * (four entries a day, Monday to Friday), so a person's week and an item's
 * time read real volume. Minutes 15 to 240, never past 24 hours in one
 * person's day; a fifth billable, a fifth with a description, encrypted by the
 * client under the workspace's own key. No running timer.
 */
import { runWithAuditContext } from '@/lib/audit-context';
import { addDays, dateOnlyValue, weekStartOf } from '@/lib/pm/time/week';
import { prisma } from '@/lib/prisma';

import { stream, zipf } from './random';

const ITEMS_WITH_TIME = 0.6;
const ENTRIES_PER_ITEM = 5;
const WEEKS = 26;
const HEAVY_PER_DAY = 4;
const BILLABLE = 0.2;
const DESCRIBED = 0.2;
const MINUTES = [15, 30, 45, 60, 90, 120, 180, 240] as const;
const CHUNK = 2_000;

/** The entries of a workspace, written once, when it holds none. `heavyUserId` works a full week every week. */
export async function seedTimeEntries(tenantId: string, slug: string, writerIds: readonly string[], heavyUserId: string): Promise<void> {
    if (await prisma.timeEntry.findFirst({ where: { tenantId }, select: { id: true } })) return;
    const rng = stream(slug, 'time');
    const items = await prisma.workItem.findMany({ where: { tenantId, deletedAt: null }, orderBy: { id: 'asc' }, select: { id: true, projectId: true } });
    const writer = zipf(writerIds.length);
    const today = new Date().toISOString().slice(0, 10);
    const used = new Map<string, number>();
    const rows: Array<{ tenantId: string; userId: string; createdByUserId: string; workItemId: string; projectId: string; workDate: Date; minutes: number; source: 'MANUAL'; billable: boolean; description: string | null }> = [];
    const add = (userId: string, item: { id: string; projectId: string }, date: string): boolean => {
        const minutes = rng.pick(MINUTES);
        const key = `${userId}:${date}`;
        const before = used.get(key) ?? 0;
        if (before + minutes > 1_440) return false;
        used.set(key, before + minutes);
        rows.push({
            tenantId,
            userId,
            createdByUserId: userId,
            workItemId: item.id,
            projectId: item.projectId,
            workDate: dateOnlyValue(date),
            minutes,
            source: 'MANUAL',
            billable: rng.next() < BILLABLE,
            description: rng.next() < DESCRIBED ? `Worked ${minutes} minutes` : null,
        });
        return true;
    };
    for (const item of items) {
        if (rng.next() >= ITEMS_WITH_TIME) continue;
        for (let n = 0; n < ENTRIES_PER_ITEM; n++) {
            const date = addDays(today, -rng.int(0, WEEKS * 7 - 1));
            // A writer whose day is full hands the entry to another, drawn evenly.
            if (!add(writerIds[writer(rng)]!, item, date)) add(rng.pick(writerIds), item, date);
        }
    }
    const thisMonday = weekStartOf(today);
    for (let week = 0; week < WEEKS; week++) {
        for (let d = 0; d < 5; d++) {
            const date = addDays(thisMonday, d - week * 7);
            if (date > today) continue;
            for (let n = 0; n < HEAVY_PER_DAY; n++) add(heavyUserId, rng.pick(items), date);
        }
    }
    // Through the client, which encrypts each description under the workspace's own key.
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        for (let at = 0; at < rows.length; at += CHUNK) {
            // guardrail-allow: n+1 — a bulk insert in chunks, once.
            await prisma.timeEntry.createMany({ data: rows.slice(at, at + CHUNK) });
        }
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."TimeEntry"');
}

/** What the time entries promise, as problems (none when they hold). */
export async function verifyTimeEntries(tenantId: string, slug: string): Promise<string[]> {
    const problems: string[] = [];
    const live = await prisma.workItem.count({ where: { tenantId, deletedAt: null } });
    const entries = await prisma.timeEntry.count({ where: { tenantId } });
    if (entries < live * 2 || entries > live * 4 + 600) problems.push(`${slug} has ${entries} time entries for ${live} live items (about three each, and the heavy member's weeks)`);
    const [wrong] = await prisma.$queryRaw<Array<{ envelopes: bigint; days: bigint }>>`
        SELECT (SELECT count(*) FROM "pm"."TimeEntry" WHERE "tenantId" = ${tenantId} AND "description" IS NOT NULL AND "description" NOT LIKE 'v2:%') AS envelopes,
               (SELECT count(*) FROM (SELECT 1 FROM "pm"."TimeEntry" WHERE "tenantId" = ${tenantId} GROUP BY "userId", "workDate" HAVING sum("minutes") > 1440) d) AS days`;
    if (Number(wrong?.envelopes ?? 0) > 0) problems.push(`${slug} has time entries not under the workspace's own key`);
    if (Number(wrong?.days ?? 0) > 0) problems.push(`${slug} has days of more than 24 hours`);
    return problems;
}
