/**
 * A CLIENT'S DASHBOARD (Infleqt Audit 4c, #6244; owner decisions 89-92).
 *
 * The summary at the top of a person's home in the Client namespace, above
 * the request list (decision 89). It reads only through the 2b scope
 * (`clientEvidenceRequestWhere`), so it counts exactly the requests the list
 * below can show, and nothing of the firm's: no draft, no finding, no
 * control.
 *
 * Whose requests (decision 90): a contributor's are always the ones asked of
 * them, which is all its scope holds. A manager chooses between the whole
 * company's (the default) and the ones asked of them; the choice is the
 * page's address.
 *
 * Which audits (decision 91): every planned or in-progress audit together. A
 * completed audit's requests are history, not work.
 *
 * Which figures (decision 92): waiting on the client (open or returned), the
 * overdue among them, returned (listed, each linked), due in the next 30 days
 * (listed, soonest first), with the auditor (submitted) and accepted. With
 * nothing asked at all there are no figures, never a row of zeros that would
 * read as "all done".
 *
 * It writes nothing.
 */
import type { AuditEvidenceRequestStatus, AuditStatus, Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { evidenceRequestLabel } from '@/lib/audit-evidence-requests/rules';
import { clientEvidenceRequestWhere, clientViewerOf } from '../policies/client-scope';
import type { RequestContext } from '../types';

/** How far ahead "due soon" looks, as on the firm's dashboards. */
export const CLIENT_UPCOMING_DUE_DAYS = 30;
/** How many requests each list shows; its count covers them all. */
export const CLIENT_DASHBOARD_LIST_CAP = 10;

export const CLIENT_DASHBOARD_VIEWS = ['COMPANY', 'MINE'] as const;
export type ClientDashboardView = (typeof CLIENT_DASHBOARD_VIEWS)[number];

const OPEN_AUDIT_STATUSES: readonly AuditStatus[] = ['PLANNED', 'IN_PROGRESS'];
const WAITING: readonly AuditEvidenceRequestStatus[] = ['OPEN', 'RETURNED'];
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ClientDashboardRequest {
    id: string;
    label: string;
    title: string;
    auditTitle: string;
    dueDate: string | null;
    overdue: boolean;
}

export interface ClientDashboardFigures {
    /** Open or returned: what the company still has to answer. */
    waiting: number;
    overdue: number;
    /** Submitted, waiting for the auditor's decision. */
    withAuditor: number;
    accepted: number;
    returned: { count: number; items: ClientDashboardRequest[] };
    upcoming: { count: number; days: number; items: ClientDashboardRequest[] };
}

export interface ClientDashboard {
    view: ClientDashboardView;
    /** A manager may switch between the company's requests and their own. */
    canChooseView: boolean;
    /** Null when nothing is asked in any open audit. */
    figures: ClientDashboardFigures | null;
}

const listSelect = {
    id: true,
    number: true,
    title: true,
    dueDate: true,
    status: true,
    audit: { select: { title: true } },
} satisfies Prisma.AuditEvidenceRequestSelect;

function startOfUtcDay(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function itemOf(
    row: Prisma.AuditEvidenceRequestGetPayload<{ select: typeof listSelect }>,
    today: Date,
): ClientDashboardRequest {
    return {
        id: row.id,
        label: evidenceRequestLabel(row.number),
        title: row.title,
        auditTitle: row.audit.title,
        dueDate: row.dueDate ? row.dueDate.toISOString() : null,
        overdue: row.dueDate !== null && WAITING.includes(row.status) && row.dueDate.getTime() < today.getTime(),
    };
}

export async function getClientDashboard(
    ctx: RequestContext,
    options: { view?: ClientDashboardView | null; now?: Date } = {},
): Promise<ClientDashboard> {
    const viewer = clientViewerOf(ctx);
    // No Client authority reads nothing, as the request list.
    if (!viewer) throw notFound('Evidence requests not found');
    const canChooseView = viewer.level === 'MANAGER';
    const view: ClientDashboardView = canChooseView ? (options.view ?? 'COMPANY') : 'MINE';
    const now = options.now ?? new Date();

    const where: Prisma.AuditEvidenceRequestWhereInput = {
        AND: [
            clientEvidenceRequestWhere(ctx),
            { audit: { status: { in: [...OPEN_AUDIT_STATUSES] } } },
            view === 'MINE' ? { requestees: { some: { userId: ctx.userId } } } : {},
        ],
    };

    const figures = await runInTenantContext(ctx, (db) => readClientFigures(db, where, now));
    return { view, canChooseView, figures };
}

async function readClientFigures(
    db: PrismaTx,
    where: Prisma.AuditEvidenceRequestWhereInput,
    now: Date,
): Promise<ClientDashboardFigures | null> {
    const today = startOfUtcDay(now);
    const horizon = new Date(today.getTime() + (CLIENT_UPCOMING_DUE_DAYS + 1) * DAY_MS);
    const order = [{ dueDate: { sort: 'asc', nulls: 'last' } }, { number: 'asc' }] as const;
    const waiting = { AND: [where, { status: { in: [...WAITING] } }] };
    const upcomingWhere = { AND: [waiting, { dueDate: { gte: today, lt: horizon } }] };
    const returnedWhere = { AND: [where, { status: 'RETURNED' as const }] };

    const [byStatus, overdue, upcomingCount, upcoming, returned] = await Promise.all([
        db.auditEvidenceRequest.groupBy({ by: ['status'], where, _count: { _all: true } }),
        db.auditEvidenceRequest.count({ where: { AND: [waiting, { dueDate: { lt: today } }] } }),
        db.auditEvidenceRequest.count({ where: upcomingWhere }),
        db.auditEvidenceRequest.findMany({
            where: upcomingWhere,
            select: listSelect,
            orderBy: [...order],
            take: CLIENT_DASHBOARD_LIST_CAP,
        }),
        db.auditEvidenceRequest.findMany({
            where: returnedWhere,
            select: listSelect,
            orderBy: [...order],
            take: CLIENT_DASHBOARD_LIST_CAP,
        }),
    ]);

    const count = (status: AuditEvidenceRequestStatus) =>
        byStatus.find((g) => g.status === status)?._count._all ?? 0;
    const total = byStatus.reduce((sum, g) => sum + g._count._all, 0);
    if (total === 0) return null;

    return {
        waiting: count('OPEN') + count('RETURNED'),
        overdue,
        withAuditor: count('SUBMITTED'),
        accepted: count('ACCEPTED'),
        returned: { count: count('RETURNED'), items: returned.map((r) => itemOf(r, today)) },
        upcoming: { count: upcomingCount, days: CLIENT_UPCOMING_DUE_DAYS, items: upcoming.map((r) => itemOf(r, today)) },
    };
}
