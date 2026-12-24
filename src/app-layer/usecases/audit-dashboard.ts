/**
 * The audit dashboard for one client (Infleqt Audit 4a, #6242; owner
 * decisions 81-84): the workspace dashboard of an audit-edition workspace.
 *
 * One audit at a time (decision 82): the one the URL names, else the newest
 * audit that is planned or in progress, else the newest audit there is. Its
 * figures:
 *
 *   - requests by status, read with the request list's own visibility (an
 *     audit reader sees every request but one never sent, a draft or a draft
 *     that was cancelled, which only somebody doing fieldwork sees), so a
 *     figure never counts a request its reader could not open;
 *   - overdue (open or returned, due before today, as the list reads it);
 *   - awaiting the auditor's review (submitted);
 *   - due in the next 30 days (decision 84), open or returned, soonest first;
 *   - the audit's open findings by severity, with the closed ones counted
 *     beside them (decision 83), for a reader who may read findings.
 *
 * It writes nothing, and a workspace with no audit is `audit: null`, never a
 * dashboard of zeros: an audit that does not exist is not one with nothing
 * outstanding.
 */
import type { AuditEvidenceRequestStatus, AuditStatus, FindingSeverity } from '@prisma/client';
import { NEVER_SENT_WHERE } from '@/lib/audit-evidence-requests/rules';
import { LIVE_AUDIT_STATUSES } from '@/lib/audit-lifecycle';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import { assertCanReadEvidenceRequests } from '../policies/audit-evidence-request.policies';
import { canReadFindings } from '../policies/finding.policies';
import type { RequestContext } from '../types';

/** How far ahead "due soon" looks (decision 84). */
export const UPCOMING_DUE_DAYS = 30;
/** How many due-soon requests are listed; the count covers them all. */
export const UPCOMING_LIST_CAP = 10;
/** How many audits the picker offers, newest first; one more is read to say so. */
export const AUDIT_PICKER_CAP = 50;

/** The statuses a request is counted under, in the order the dashboard shows them. */
export const DASHBOARD_REQUEST_STATUSES = [
    'DRAFT',
    'OPEN',
    'SUBMITTED',
    'RETURNED',
    'ACCEPTED',
    'CANCELLED',
] as const satisfies readonly AuditEvidenceRequestStatus[];

export const DASHBOARD_FINDING_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const satisfies readonly FindingSeverity[];

const ANSWERABLE: readonly AuditEvidenceRequestStatus[] = ['OPEN', 'RETURNED'];
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DashboardAudit {
    id: string;
    title: string;
    status: AuditStatus;
    createdAt: string;
}

export interface UpcomingRequest {
    id: string;
    number: number;
    title: string;
    status: AuditEvidenceRequestStatus;
    dueDate: string;
}

export interface AuditDashboard {
    /** The audits the picker offers, newest first. */
    audits: DashboardAudit[];
    /** More audits exist than the picker lists. */
    auditsTruncated: boolean;
    /** The audit the figures are about; null when the workspace has none. */
    audit: DashboardAudit | null;
    /** Null exactly when `audit` is. */
    requests: {
        /** Counts per status; DRAFT is null for a reader who may not see drafts. */
        byStatus: Record<AuditEvidenceRequestStatus, number | null>;
        /** Every request the reader may see, of every status. */
        total: number;
        overdue: number;
        awaitingReview: number;
        upcoming: { count: number; items: UpcomingRequest[]; days: number };
    } | null;
    /** Null when there is no audit, or the reader may not read findings. */
    findings: {
        open: Record<FindingSeverity, number>;
        openTotal: number;
        closed: number;
    } | null;
}

function startOfUtcDay(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function toAudit(a: { id: string; title: string; status: AuditStatus; createdAt: Date }): DashboardAudit {
    return { id: a.id, title: a.title, status: a.status, createdAt: a.createdAt.toISOString() };
}

const isLive = (status: AuditStatus) => (LIVE_AUDIT_STATUSES as readonly AuditStatus[]).includes(status);

/** The audit shown when the URL names none (decision 82). */
export function defaultAudit<T extends { status: AuditStatus }>(newestFirst: readonly T[]): T | null {
    return newestFirst.find((a) => isLive(a.status)) ?? newestFirst[0] ?? null;
}

export async function getAuditDashboard(
    ctx: RequestContext,
    options: { auditId?: string | null; now?: Date } = {},
): Promise<AuditDashboard> {
    assertCanReadEvidenceRequests(ctx);
    const seeDrafts = mayDoAuditFieldwork(ctx);
    const readsFindings = canReadFindings(ctx);
    const now = options.now ?? new Date();

    return runInTenantContext(ctx, async (db) => {
        const auditSelect = { id: true, title: true, status: true, createdAt: true } as const;
        const listed = await db.audit.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: null },
            select: auditSelect,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: AUDIT_PICKER_CAP + 1,
        });
        const auditsTruncated = listed.length > AUDIT_PICKER_CAP;
        const offered = listed.slice(0, AUDIT_PICKER_CAP);

        let chosen: (typeof listed)[number] | null;
        if (options.auditId) {
            chosen =
                offered.find((a) => a.id === options.auditId) ??
                (await db.audit.findFirst({
                    where: { id: options.auditId, tenantId: ctx.tenantId, deletedAt: null },
                    select: auditSelect,
                }));
            if (!chosen) throw notFound('Audit not found');
        } else {
            chosen = offered.find((a) => isLive(a.status)) ?? null;
            // The newest live audit may sit past the picker's cap; ask for it directly.
            if (!chosen && auditsTruncated) {
                chosen = await db.audit.findFirst({
                    where: { tenantId: ctx.tenantId, deletedAt: null, status: { in: [...LIVE_AUDIT_STATUSES] } },
                    select: auditSelect,
                    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                });
            }
            chosen ??= defaultAudit(offered);
        }

        const audits = offered.map(toAudit);
        if (!chosen) {
            return { audits, auditsTruncated, audit: null, requests: null, findings: null };
        }
        const audit = toAudit(chosen);
        // An audit past the picker's cap that is shown is still offered, so the picker can name it.
        if (!audits.some((a) => a.id === audit.id)) audits.push(audit);

        const figures = await readAuditFigures(db, ctx.tenantId, chosen.id, { seeDrafts, readsFindings, now });
        return { audits, auditsTruncated, audit, ...figures };
    });
}

/**
 * One audit's figures, read in the caller's transaction: the 4a dashboard
 * reads them for the audit it shows, and the 4b firm dashboard for each
 * client's current audit, so a client's figures read the same on both.
 */
export async function readAuditFigures(
    db: PrismaTx,
    tenantId: string,
    auditId: string,
    options: { seeDrafts: boolean; readsFindings: boolean; now: Date; listUpcoming?: number },
): Promise<Pick<AuditDashboard, 'requests' | 'findings'> & { requests: NonNullable<AuditDashboard['requests']> }> {
    const { seeDrafts, readsFindings } = options;
    const today = startOfUtcDay(options.now);
    const horizon = new Date(today.getTime() + (UPCOMING_DUE_DAYS + 1) * DAY_MS);
    const listUpcoming = options.listUpcoming ?? UPCOMING_LIST_CAP;
    const visible = {
        tenantId,
        auditId,
        ...(!seeDrafts ? { NOT: NEVER_SENT_WHERE } : {}),
    };
    const answerableDue = { ...visible, status: { in: [...ANSWERABLE] } };

    const [grouped, overdue, upcomingCount, upcomingRows, findingGroups, closed] = await Promise.all([
        db.auditEvidenceRequest.groupBy({ by: ['status'], where: visible, _count: { _all: true } }),
        db.auditEvidenceRequest.count({ where: { ...answerableDue, dueDate: { lt: today } } }),
        db.auditEvidenceRequest.count({ where: { ...answerableDue, dueDate: { gte: today, lt: horizon } } }),
        listUpcoming > 0
            ? db.auditEvidenceRequest.findMany({
                  where: { ...answerableDue, dueDate: { gte: today, lt: horizon } },
                  select: { id: true, number: true, title: true, status: true, dueDate: true },
                  orderBy: [{ dueDate: 'asc' }, { number: 'asc' }],
                  take: listUpcoming,
              })
            : Promise.resolve([]),
        readsFindings
            ? db.finding.groupBy({
                  by: ['severity'],
                  where: { tenantId, auditId, deletedAt: null, status: { not: 'CLOSED' } },
                  _count: { _all: true },
              })
            : Promise.resolve([]),
        readsFindings
            ? db.finding.count({ where: { tenantId, auditId, deletedAt: null, status: 'CLOSED' } })
            : Promise.resolve(0),
    ]);

    const byStatus = Object.fromEntries(
        DASHBOARD_REQUEST_STATUSES.map((s) => [s, s === 'DRAFT' && !seeDrafts ? null : 0]),
    ) as Record<AuditEvidenceRequestStatus, number | null>;
    let total = 0;
    for (const g of grouped) {
        byStatus[g.status] = g._count._all;
        total += g._count._all;
    }

    const open = Object.fromEntries(DASHBOARD_FINDING_SEVERITIES.map((s) => [s, 0])) as Record<FindingSeverity, number>;
    let openTotal = 0;
    for (const g of findingGroups) {
        open[g.severity] = g._count._all;
        openTotal += g._count._all;
    }

    return {
        requests: {
            byStatus,
            total,
            overdue,
            awaitingReview: byStatus.SUBMITTED ?? 0,
            upcoming: {
                count: upcomingCount,
                days: UPCOMING_DUE_DAYS,
                items: upcomingRows.map((r) => ({
                    id: r.id,
                    number: r.number,
                    title: r.title,
                    status: r.status,
                    // The query names a due date, so every row has one.
                    dueDate: (r.dueDate as Date).toISOString(),
                })),
            },
        },
        findings: readsFindings ? { open, openTotal, closed } : null,
    };
}

/** A workspace's current audit: the newest planned or in progress (decisions 82, 87). */
export async function readCurrentAudit(db: PrismaTx, tenantId: string): Promise<DashboardAudit | null> {
    const row = await db.audit.findFirst({
        where: { tenantId, deletedAt: null, status: { in: [...LIVE_AUDIT_STATUSES] } },
        select: { id: true, title: true, status: true, createdAt: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return row ? toAudit(row) : null;
}
