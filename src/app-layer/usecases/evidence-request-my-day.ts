/**
 * My Day (Infleqt Audit 4Ud, #6447; decisions 112-115).
 *
 * One person's evidence requests that need them soon: overdue, due today
 * and due in the next seven days, each with the working days left
 * (`src/lib/working-days.ts`, Monday to Friday less Bulgarian public
 * holidays). "Today" is the person's own day, in the time zone they keep on
 * the notifications page (Europe/Sofia until they choose another), so a
 * request is due today until midnight where they are.
 *
 * Whose requests:
 *   - an auditor's: the requests they ask or are asked (the list's "My
 *     requests", decision 104) that are with the client, OPEN or RETURNED,
 *     plus, in a group of its own, the ones they ask that are SUBMITTED and
 *     wait for their decision;
 *   - a Client's: the requests asked of them, through the Client scope
 *     (`clientEvidenceRequestWhere`), OPEN or RETURNED. A manager's company
 *     view stays on the list; My Day is the person's own.
 *
 * Audit edition only (decision 168): the auditor's is refused
 * `NOT_IN_EDITION` elsewhere, and the request list there asks for none; a
 * Client exists only in the audit edition.
 *
 * Only audits still under way count (planned or in progress), as on the
 * client dashboard: a completed or cancelled audit asks nothing of anybody.
 * Reads only. Each group reads one past its cap and says how many there are.
 */
import type { Prisma } from '@prisma/client';

import { LIVE_AUDIT_STATUSES } from '@/lib/audit-lifecycle';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { forbidden, notFound } from '@/lib/errors/types';
import { evidenceRequestLabel } from '@/lib/audit-evidence-requests/rules';
import { localDateOf } from '@/lib/tasks/deadline';
import { addCalendarDays, workingDaysBetween, type CalendarDay } from '@/lib/working-days';
import { assertCanReadEvidenceRequests } from '../policies/audit-evidence-request.policies';
import { clientEvidenceRequestWhere, clientViewerOf } from '../policies/client-scope';
import { ownReminderTimeZone } from './task-reminders';
import type { RequestContext } from '../types';

/** The calendar days after today that "coming up" covers. */
export const MY_DAY_HORIZON_DAYS = 7;
/** At most this many requests are listed in a group; the count says the rest. */
export const MY_DAY_GROUP_CAP = 25;

const WITH_THE_CLIENT = ['OPEN', 'RETURNED'] as const;

export interface MyDayItem {
    id: string;
    label: string;
    title: string;
    auditTitle: string;
    status: string;
    /** The day it is due, or null when it has none (only in `toDecide`). */
    due: CalendarDay | null;
    /** Working days from today to the due day; negative when late; null with no due day. */
    workingDays: number | null;
}

export interface MyDayGroup {
    count: number;
    items: MyDayItem[];
}

export interface MyDay {
    today: CalendarDay;
    timeZone: string;
    horizonDays: number;
    overdue: MyDayGroup;
    dueToday: MyDayGroup;
    upcoming: MyDayGroup;
    /** The auditor's submitted requests awaiting their decision; null for a Client. */
    toDecide: MyDayGroup | null;
}

const itemSelect = {
    id: true,
    number: true,
    title: true,
    dueDate: true,
    status: true,
    audit: { select: { title: true } },
} satisfies Prisma.AuditEvidenceRequestSelect;

type ItemRow = Prisma.AuditEvidenceRequestGetPayload<{ select: typeof itemSelect }>;

/** The calendar day a stored due date names (it is kept as that day's UTC midnight). */
function dueDayOf(dueDate: Date | null): CalendarDay | null {
    return dueDate ? dueDate.toISOString().slice(0, 10) : null;
}

/** The first instant of a calendar day as due dates are stored. */
function storedDay(day: CalendarDay): Date {
    return new Date(`${day}T00:00:00.000Z`);
}

function itemOf(row: ItemRow, today: CalendarDay): MyDayItem {
    const due = dueDayOf(row.dueDate);
    return {
        id: row.id,
        label: evidenceRequestLabel(row.number),
        title: row.title,
        auditTitle: row.audit.title,
        status: row.status,
        due,
        workingDays: due ? workingDaysBetween(today, due) : null,
    };
}

async function readGroup(
    db: PrismaTx,
    where: Prisma.AuditEvidenceRequestWhereInput,
    orderBy: Prisma.AuditEvidenceRequestOrderByWithRelationInput[],
    today: CalendarDay,
): Promise<MyDayGroup> {
    const [count, rows] = await Promise.all([
        db.auditEvidenceRequest.count({ where }),
        db.auditEvidenceRequest.findMany({ where, select: itemSelect, orderBy, take: MY_DAY_GROUP_CAP }),
    ]);
    return { count, items: rows.map((r) => itemOf(r, today)) };
}

const BY_DUE: Prisma.AuditEvidenceRequestOrderByWithRelationInput[] = [
    { dueDate: { sort: 'asc', nulls: 'last' } },
    { number: 'asc' },
];

async function readMyDay(
    db: PrismaTx,
    ctx: RequestContext,
    mine: Prisma.AuditEvidenceRequestWhereInput,
    toDecideWhere: Prisma.AuditEvidenceRequestWhereInput | null,
    now: Date,
): Promise<MyDay> {
    const timeZone = await ownReminderTimeZone(db, ctx);
    const today = localDateOf(now, timeZone);
    const todayStart = storedDay(today);
    const tomorrow = storedDay(addCalendarDays(today, 1));
    const horizonEnd = storedDay(addCalendarDays(today, MY_DAY_HORIZON_DAYS + 1));
    const waiting: Prisma.AuditEvidenceRequestWhereInput = {
        AND: [mine, { status: { in: [...WITH_THE_CLIENT] } }],
    };
    const [overdue, dueToday, upcoming, toDecide] = await Promise.all([
        readGroup(db, { AND: [waiting, { dueDate: { lt: todayStart } }] }, BY_DUE, today),
        readGroup(db, { AND: [waiting, { dueDate: { gte: todayStart, lt: tomorrow } }] }, BY_DUE, today),
        readGroup(db, { AND: [waiting, { dueDate: { gte: tomorrow, lt: horizonEnd } }] }, BY_DUE, today),
        toDecideWhere
            ? readGroup(db, toDecideWhere, [{ submittedAt: 'asc' }, { number: 'asc' }], today)
            : Promise.resolve(null),
    ]);
    return { today, timeZone, horizonDays: MY_DAY_HORIZON_DAYS, overdue, dueToday, upcoming, toDecide };
}

/** Audit edition only (owner decision 168): asked after the caller's own permission, before any request is read. */
async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

/** An auditor's My Day. */
export async function getMyDay(ctx: RequestContext, options: { now?: Date } = {}): Promise<MyDay> {
    assertCanReadEvidenceRequests(ctx);
    await assertInEdition(ctx);
    const now = options.now ?? new Date();
    const live: Prisma.AuditEvidenceRequestWhereInput = {
        tenantId: ctx.tenantId,
        audit: { deletedAt: null, status: { in: [...LIVE_AUDIT_STATUSES] } },
    };
    const mine: Prisma.AuditEvidenceRequestWhereInput = {
        AND: [
            live,
            {
                OR: [
                    { requesters: { some: { userId: ctx.userId } } },
                    { requestees: { some: { userId: ctx.userId } } },
                ],
            },
        ],
    };
    const toDecide: Prisma.AuditEvidenceRequestWhereInput = {
        AND: [live, { status: 'SUBMITTED' }, { requesters: { some: { userId: ctx.userId } } }],
    };
    return runInTenantContext(ctx, (db) => readMyDay(db, ctx, mine, toDecide, now));
}

/** A Client's My Day: the requests asked of them. */
export async function getClientMyDay(ctx: RequestContext, options: { now?: Date } = {}): Promise<MyDay> {
    // No Client authority reads nothing, as the request list.
    if (!clientViewerOf(ctx)) throw notFound('Evidence requests not found');
    const now = options.now ?? new Date();
    const mine: Prisma.AuditEvidenceRequestWhereInput = {
        AND: [
            clientEvidenceRequestWhere(ctx),
            { audit: { status: { in: [...LIVE_AUDIT_STATUSES] } } },
            { requestees: { some: { userId: ctx.userId } } },
        ],
    };
    return runInTenantContext(ctx, (db) => readMyDay(db, ctx, mine, null, now));
}
