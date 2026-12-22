/**
 * The Monday summary to client users (Infleqt Audit 3e part 2, #6240; owner
 * decisions 74, 75 and 76 in docs/infleqt-audit-roadmap.md).
 *
 * Every Monday each ACTIVE client user in an audit-edition workspace who has
 * not switched it off (`TenantMembership.clientWeeklySummary`) is emailed the
 * requests still waiting for them: OPEN or RETURNED, asked of them, in an audit
 * that is not deleted and still planned or in progress (4UH): a completed or
 * cancelled audit is read-only, so nothing in it waits for anybody. Overdue
 * first, then by due date. Written in the workspace's default language
 * (decision 74).
 *
 * Sent only when something is waiting: an empty summary is no news, and zero
 * is never reported as "all done". The dedupe key names the run-day, so a
 * re-run the same Monday sends nothing twice.
 *
 * A request's description is never in the email, only its number and title.
 */
import type { PrismaClient, Prisma } from '@prisma/client';
import { LIVE_AUDIT_STATUSES } from '@/lib/audit-lifecycle';
import { logger } from '@/lib/observability/logger';
import { enqueueEmail } from '../notifications/enqueue';
import { dayKeyInTz } from '../notifications/task-due';
import { isOverdue } from '../usecases/client-evidence-requests';

export interface ClientRequestDigestOptions {
    /** When provided, scope ALL queries to this single tenant. */
    tenantId?: string;
    /** Override the "now" anchor — test-only seam. */
    now?: Date;
    /** IANA timezone for the dedupe day. Defaults to `'UTC'`. */
    tz?: string;
}

export interface ClientRequestDigestResult {
    /** Client users with the summary on, in audit-edition workspaces. */
    readers: number;
    /** Summaries queued. */
    sent: number;
    /** Readers with nothing waiting: no email. */
    skippedNothingWaiting: number;
    /** Readers whose summary already went this run-day, or whose workspace has notifications off. */
    skippedDuplicate: number;
}

/** At most this many readers, and this many waiting requests, are read in one run; more is logged as capped. */
export const CLIENT_DIGEST_READER_CAP = 5000;
export const CLIENT_DIGEST_REQUEST_CAP = 20000;

export async function processClientRequestDigest(
    db: PrismaClient,
    options: ClientRequestDigestOptions = {},
): Promise<ClientRequestDigestResult> {
    const now = options.now ?? new Date();
    const tz = options.tz ?? 'UTC';
    const { tenantId } = options;

    // The readers: ACTIVE Clients with the summary on, in a workspace that is
    // still in the audit edition (a Client is made only there, but a
    // workspace can leave it).
    const membershipWhere: Prisma.TenantMembershipWhereInput = {
        status: 'ACTIVE',
        role: { equals: 'CLIENT' },
        clientWeeklySummary: true,
        // A removed workspace keeps its memberships ACTIVE (#3178): nobody in it is emailed.
        AND: [{ tenant: { deletedAt: null } }, { tenant: { organization: { productEdition: 'AUDIT' } } }],
    };
    if (tenantId) membershipWhere.tenantId = tenantId;
    const readers = await db.tenantMembership.findMany({
        where: membershipWhere,
        select: {
            tenantId: true,
            userId: true,
            tenant: { select: { slug: true } },
            user: { select: { email: true, name: true } },
        },
        orderBy: { id: 'asc' },
        take: CLIENT_DIGEST_READER_CAP + 1,
    });
    if (readers.length > CLIENT_DIGEST_READER_CAP) {
        logger.warn('client-request-digest readers capped', { component: 'client-request-digest', cap: CLIENT_DIGEST_READER_CAP });
        readers.length = CLIENT_DIGEST_READER_CAP;
    }
    const result: ClientRequestDigestResult = { readers: readers.length, sent: 0, skippedNothingWaiting: 0, skippedDuplicate: 0 };
    if (readers.length === 0) {
        logger.info('client-request-digest complete', { component: 'client-request-digest', ...result });
        return result;
    }

    // Everything waiting on any of them, read once.
    const tenants = [...new Set(readers.map((r) => r.tenantId))];
    const people = [...new Set(readers.map((r) => r.userId))];
    const requests = await db.auditEvidenceRequest.findMany({
        where: {
            tenantId: { in: tenants },
            status: { in: ['OPEN', 'RETURNED'] },
            audit: { deletedAt: null, status: { in: [...LIVE_AUDIT_STATUSES] } },
            requestees: { some: { userId: { in: people } } },
        },
        select: {
            id: true,
            tenantId: true,
            number: true,
            title: true,
            status: true,
            dueDate: true,
            audit: { select: { title: true } },
            requestees: { select: { userId: true } },
        },
        orderBy: [{ dueDate: 'asc' }, { number: 'asc' }],
        take: CLIENT_DIGEST_REQUEST_CAP + 1,
    });
    if (requests.length > CLIENT_DIGEST_REQUEST_CAP) {
        logger.warn('client-request-digest requests capped', { component: 'client-request-digest', cap: CLIENT_DIGEST_REQUEST_CAP });
        requests.length = CLIENT_DIGEST_REQUEST_CAP;
    }
    const waiting = new Map<string, typeof requests>();
    for (const r of requests) {
        for (const p of r.requestees) {
            const key = `${r.tenantId}:${p.userId}`;
            const list = waiting.get(key);
            if (list) list.push(r);
            else waiting.set(key, [r]);
        }
    }

    const runDay = dayKeyInTz(now, tz);
    for (const reader of readers) {
        const theirs = waiting.get(`${reader.tenantId}:${reader.userId}`) ?? [];
        if (theirs.length === 0 || !reader.user.email) {
            result.skippedNothingWaiting++;
            continue;
        }
        const lines = theirs
            .map((r) => ({ r, overdue: isOverdue(r, now) }))
            .sort((a, b) => Number(b.overdue) - Number(a.overdue));
        // guardrail-allow: n+1 — one outbox row per reader; the readers are capped
        const queued = await enqueueEmail(db, {
            tenantId: reader.tenantId,
            type: 'CLIENT_REQUEST_DIGEST',
            toEmail: reader.user.email,
            entityId: `${reader.userId}:${runDay}`,
            payload: {
                recipientName: reader.user.name || reader.user.email,
                tenantSlug: reader.tenant.slug,
                requests: lines.map(({ r, overdue }) => ({
                    number: r.number,
                    title: r.title,
                    dueDate: r.dueDate ? r.dueDate.toISOString() : null,
                    auditTitle: r.audit.title,
                    status: r.status as 'OPEN' | 'RETURNED',
                    overdue,
                })),
            },
        });
        if (queued) result.sent++;
        else result.skippedDuplicate++;
    }

    logger.info('client-request-digest complete', { component: 'client-request-digest', ...result });
    return result;
}
