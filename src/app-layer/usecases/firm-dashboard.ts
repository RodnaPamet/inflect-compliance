/**
 * The firm dashboard across clients (Infleqt Audit 4b, #6243; owner decisions
 * 85-88): an audit firm's organization home.
 *
 * Whose clients (decision 86): the Clients list's own rule. A partner or
 * manager (the firm's Owners and Admins) reads every client, staff only those
 * they hold a membership of (`listFirmClients`).
 *
 * Which audit (decision 87): each client's current audit, the newest planned
 * or in progress, the one its own dashboard opens on (`readCurrentAudit`).
 * A client with none is listed as having no open audit and counts in no total.
 *
 * Which figures (decision 88): per client, and summed for the firm, the
 * requests overdue, waiting for the auditor and due in the next 30 days, and
 * the open findings by severity, read by `readAuditFigures` exactly as the
 * client's own dashboard reads them, drafts left out: the firm figures count
 * only what clients have been asked.
 *
 * How it reads: one workspace at a time, inside `withTenantDb`, the portfolio
 * drill-downs' shape. Row-level security binds the WORKSPACE, not the person,
 * so the figures are read only where the caller holds an ACTIVE membership
 * whose permissions read audits; anywhere else the row says why it has none,
 * never zeros. It writes nothing.
 */
import type { AuditStatus, FindingSeverity } from '@prisma/client';
import prisma from '@/lib/prisma';
import { withTenantDb } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { permissionsForMembership } from '@/lib/permissions';
import type { OrgContext } from '../types';
import { listFirmClients } from './org-tenants';
import { readAuditFigures, readCurrentAudit, UPCOMING_DUE_DAYS } from './audit-dashboard';

/** How many clients are read at once: each read is its own short transaction. */
export const FIRM_DASHBOARD_CONCURRENCY = 4;

export type FirmClientGap = 'NO_OPEN_AUDIT' | 'NOT_A_MEMBER' | 'NO_AUDIT_VIEW';

export interface FirmClientFigures {
    overdue: number;
    awaitingReview: number;
    upcoming: number;
    /** Open and returned: what the client still has to answer. */
    openRequests: number;
    openFindings: Record<FindingSeverity, number>;
}

export interface FirmClientRow {
    tenantId: string;
    name: string;
    slug: string;
    audit: { id: string; title: string; status: AuditStatus } | null;
    figures: FirmClientFigures | null;
    /** Why a row has no figures; null exactly when it has them. */
    gap: FirmClientGap | null;
}

export interface FirmDashboard {
    /** Most overdue first, then most waiting for review, then by name; rows without figures last. */
    clients: FirmClientRow[];
    /** More clients exist than the page lists. */
    truncated: boolean;
    days: number;
    /** Null when no client was counted: a firm total over no audit is not a zero. */
    totals: {
        clientsCounted: number;
        overdue: number;
        awaitingReview: number;
        upcoming: number;
        criticalFindings: number;
        highFindings: number;
    } | null;
}

async function inBatches<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    for (let i = 0; i < items.length; i += size) {
        out.push(...(await Promise.all(items.slice(i, i + size).map(run))));
    }
    return out;
}

export async function getFirmDashboard(ctx: OrgContext, options: { now?: Date } = {}): Promise<FirmDashboard> {
    if (ctx.edition !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
    const now = options.now ?? new Date();
    const { rows, truncated } = await listFirmClients(ctx);
    const tenantIds = rows.map((r) => r.tenantId);

    // The caller's own memberships of these clients, with what they hold there.
    const memberships = tenantIds.length
        ? await prisma.tenantMembership.findMany({
              where: { userId: ctx.userId, status: 'ACTIVE', tenantId: { in: tenantIds } },
              select: {
                  tenantId: true,
                  role: true,
                  restrictedAccess: true,
                  customRole: { select: { permissionsJson: true, baseRole: true } },
              },
              take: tenantIds.length,
          })
        : [];
    const byTenant = new Map(memberships.map((m) => [m.tenantId, m]));

    const clients = await inBatches(rows, FIRM_DASHBOARD_CONCURRENCY, async (client): Promise<FirmClientRow> => {
        const base = { tenantId: client.tenantId, name: client.name, slug: client.slug };
        const membership = byTenant.get(client.tenantId);
        if (!membership) return { ...base, audit: null, figures: null, gap: 'NOT_A_MEMBER' };
        const perms = permissionsForMembership(membership);
        if (perms.audits?.view !== true) return { ...base, audit: null, figures: null, gap: 'NO_AUDIT_VIEW' };

        return withTenantDb(client.tenantId, async (db) => {
            const audit = await readCurrentAudit(db, client.tenantId);
            if (!audit) return { ...base, audit: null, figures: null, gap: 'NO_OPEN_AUDIT' as const };
            const { requests, findings } = await readAuditFigures(db, client.tenantId, audit.id, {
                seeDrafts: false,
                readsFindings: true,
                now,
                listUpcoming: 0,
            });
            return {
                ...base,
                audit: { id: audit.id, title: audit.title, status: audit.status },
                figures: {
                    overdue: requests.overdue,
                    awaitingReview: requests.awaitingReview,
                    upcoming: requests.upcoming.count,
                    openRequests: (requests.byStatus.OPEN ?? 0) + (requests.byStatus.RETURNED ?? 0),
                    openFindings: findings!.open,
                },
                gap: null,
            };
        });
    });

    clients.sort((a, b) => {
        if (!a.figures || !b.figures) return a.figures ? -1 : b.figures ? 1 : a.name.localeCompare(b.name);
        return (
            b.figures.overdue - a.figures.overdue ||
            b.figures.awaitingReview - a.figures.awaitingReview ||
            a.name.localeCompare(b.name)
        );
    });

    const counted = clients.filter((c) => c.figures);
    const totals =
        counted.length > 0
            ? counted.reduce(
                  (t, c) => ({
                      clientsCounted: t.clientsCounted + 1,
                      overdue: t.overdue + c.figures!.overdue,
                      awaitingReview: t.awaitingReview + c.figures!.awaitingReview,
                      upcoming: t.upcoming + c.figures!.upcoming,
                      criticalFindings: t.criticalFindings + c.figures!.openFindings.CRITICAL,
                      highFindings: t.highFindings + c.figures!.openFindings.HIGH,
                  }),
                  { clientsCounted: 0, overdue: 0, awaitingReview: 0, upcoming: 0, criticalFindings: 0, highFindings: 0 },
              )
            : null;

    return { clients, truncated, days: UPCOMING_DUE_DAYS, totals };
}

