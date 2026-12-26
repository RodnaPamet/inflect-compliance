/**
 * Evidence request due reminders (auditor step 11, #6040).
 *
 * The daily scan rings the bell for an evidence request due in 7 days,
 * tomorrow or today, as `task-due-notification.ts` does for tasks. It reuses
 * that module's calendar-day windows (`classifyDueWindow`, counted in
 * `NOTIFICATIONS_TZ`), not a copy of them.
 *
 * Only OPEN and RETURNED requests are reminded: those are what the list calls
 * overdue. A draft tells nobody, a submitted request waits on the requesters,
 * and an accepted or cancelled one is finished. A soft-deleted audit's
 * requests are skipped, and so are a completed or cancelled audit's: it is
 * read-only, so nobody can answer them (4UH; owner decision, in both products).
 *
 * Both sides are reminded (owner decisions, #6040): every requester and every
 * person asked who is still an ACTIVE member of the tenant. The dedupe key
 * names the window and the run-day, so a re-run the same day rings nobody
 * twice. The row carries the number and title only, never the description.
 *
 * A Client asked of the request is also EMAILED at each window (Infleqt Audit
 * 3e part 2, #6240; owner decision 73), in the workspace's language: the
 * client side of an audit lives in its inbox, not in the product. Auditors are
 * not emailed. The email's dedupe key names the request, the window and the
 * run-day, so a re-run the same day sends nothing twice.
 */
import type { PrismaClient, Prisma } from '@prisma/client';
import { LIVE_AUDIT_STATUSES } from '@/lib/audit-lifecycle';
import { logger } from '@/lib/observability/logger';
import { MS_PER_DAY, classifyDueWindow, dayKeyInTz, startOfUtcDay, type TaskDueWindow } from '../notifications/task-due';
import { enqueueEmail } from '../notifications/enqueue';
import {
    applyRequestBells,
    choicesOf,
    readRequestBellChoices,
    type RequestBellChoices,
} from '../notifications/evidence-request-bells';
import {
    EVIDENCE_REQUEST_DUE_KIND,
    buildEvidenceRequestDueDedupeKey,
    createEvidenceRequestNotifications,
    evidenceRequestRecipients,
    mayHearOfEvidenceRequest,
} from '../notifications/evidence-request';

export interface EvidenceRequestDueNotificationOptions {
    /** When provided, scope ALL queries to this single tenant. */
    tenantId?: string;
    /** Override the "now" anchor — test-only seam. */
    now?: Date;
    /** IANA timezone for the calendar-day windows and the dedupe date. Defaults to `'UTC'`. */
    tz?: string;
}

export interface EvidenceRequestDueNotificationResult {
    /** OPEN or RETURNED requests with a due date inside the scan's horizon. */
    scanned: number;
    /** Notifications inserted. */
    created: number;
    /** Requests on a window whose every bell already existed (same run-day). */
    skippedDuplicate: number;
    /** Created notifications, by reminder window. */
    byWindow: Record<TaskDueWindow, number>;
    /** Due emails queued to Clients asked of a request (3e part 2). */
    emailed: number;
}

/** At most this many requests are read in one scan; more is logged as capped. */
export const EVIDENCE_REQUEST_DUE_SCAN_CAP = 5000;

export async function processEvidenceRequestDueNotifications(
    db: PrismaClient,
    options: EvidenceRequestDueNotificationOptions = {},
): Promise<EvidenceRequestDueNotificationResult> {
    const now = options.now ?? new Date();
    const { tenantId } = options;
    const tz = options.tz ?? 'UTC';
    const scope = tenantId ? 'tenant-scoped' : 'system-wide';

    logger.info('evidence-request-due notification scan starting', {
        component: 'evidence-request-due-notification',
        scope,
        ...(tenantId ? { tenantId } : {}),
    });

    // The same deliberately wide UTC range as the task scan: a day either side
    // of the 0-7 day horizon, so no request near a local midnight is missed;
    // `classifyDueWindow` then keeps exactly the 7, 1 and 0 day ones.
    const utcMidnight = startOfUtcDay(now);
    const where: Prisma.AuditEvidenceRequestWhereInput = {
        status: { in: ['OPEN', 'RETURNED'] },
        audit: { deletedAt: null, status: { in: [...LIVE_AUDIT_STATUSES] } },
        // A removed workspace keeps its memberships ACTIVE (#3178): its people
        // are not reminded, and not emailed.
        tenant: { deletedAt: null },
        dueDate: {
            gte: new Date(utcMidnight.getTime() - MS_PER_DAY),
            lt: new Date(utcMidnight.getTime() + 9 * MS_PER_DAY),
        },
    };
    if (tenantId) where.tenantId = tenantId;

    const requests = await db.auditEvidenceRequest.findMany({
        where,
        select: {
            id: true,
            tenantId: true,
            number: true,
            title: true,
            dueDate: true,
            audit: { select: { title: true } },
            tenant: { select: { slug: true } },
            requesters: { select: { userId: true } },
            requestees: { select: { userId: true } },
        },
        orderBy: { dueDate: 'asc' },
        take: EVIDENCE_REQUEST_DUE_SCAN_CAP + 1,
    });
    if (requests.length > EVIDENCE_REQUEST_DUE_SCAN_CAP) {
        logger.warn('evidence-request-due scan capped', {
            component: 'evidence-request-due-notification',
            cap: EVIDENCE_REQUEST_DUE_SCAN_CAP,
        });
        requests.length = EVIDENCE_REQUEST_DUE_SCAN_CAP;
    }

    const due = requests
        .map((r) => ({ r, window: r.dueDate ? classifyDueWindow(r.dueDate, now, tz) : null }))
        .filter((d): d is { r: (typeof requests)[number]; window: TaskDueWindow } => d.window !== null);

    // Who is still a member, read once for every tenant the reminders touch. An
    // External auditor is asked nothing and opens no request, so is never one,
    // nor is a project's guest.
    const people = [...new Set(due.flatMap(({ r }) => [...r.requesters, ...r.requestees].map((p) => p.userId)))];
    const tenants = [...new Set(due.map(({ r }) => r.tenantId))];
    const memberships = people.length === 0
        ? []
        : await db.tenantMembership.findMany({
              where: {
                  tenantId: { in: tenants },
                  userId: { in: people },
                  status: 'ACTIVE',
                  role: { notIn: ['EXTERNAL_AUDITOR', 'PROJECT_GUEST'] },
              },
              select: { tenantId: true, userId: true, role: true, user: { select: { email: true, name: true } } },
              take: tenants.length * people.length,
          });
    const roleOf = new Map(memberships.map((m) => [`${m.tenantId}:${m.userId}`, m.role]));
    // The Clients among them, who are also emailed (3e part 2).
    const clients = new Map(
        memberships
            .filter((m) => m.role === 'CLIENT' && m.user.email)
            .map((m) => [`${m.tenantId}:${m.userId}`, { email: m.user.email as string, name: m.user.name }]),
    );
    const runDay = dayKeyInTz(now, tz);
    // Infleqt Audit 4Uk: somebody who switched a request's bell off hears no
    // reminder of it; a reminder is not a step, so an ON adds nobody.
    const bells = new Map<string, RequestBellChoices>();
    for (const tenantId of tenants) {
        const ids = due.filter(({ r }) => r.tenantId === tenantId).map(({ r }) => r.id);
        // guardrail-allow: n+1 — one read per tenant the reminders touch; the scan is capped
        for (const [requestId, choices] of await readRequestBellChoices(db, tenantId, ids)) bells.set(requestId, choices);
    }

    const byWindow: Record<TaskDueWindow, number> = { week: 0, day: 0, today: 0 };
    let created = 0;
    let skippedDuplicate = 0;
    let emailed = 0;

    for (const { r, window } of due) {
        const kind = EVIDENCE_REQUEST_DUE_KIND[window];
        const asked = new Set(r.requestees.map((p) => p.userId));
        const recipients = evidenceRequestRecipients(
            kind,
            r.requesters.map((p) => p.userId),
            [...asked],
            null,
        ).filter((userId) => mayHearOfEvidenceRequest(roleOf.get(`${r.tenantId}:${userId}`), asked.has(userId)));
        const heard = applyRequestBells(recipients, choicesOf(bells, r.id), { subscribersHear: false, actorUserId: null });
        if (heard.length === 0) continue;
        // guardrail-allow: n+1 — one insert per request due on a window; the scan is capped
        const { created: n } = await createEvidenceRequestNotifications(
            db,
            kind,
            { tenantId: r.tenantId, tenantSlug: r.tenant.slug, requestId: r.id, number: r.number, title: r.title },
            heard,
            (userId) => buildEvidenceRequestDueDedupeKey(r.tenantId, window, r.id, userId, now, tz),
        );
        if (n > 0) {
            created += n;
            byWindow[window] += n;
        } else {
            skippedDuplicate++;
        }
        for (const p of r.requestees) {
            const client = clients.get(`${r.tenantId}:${p.userId}`);
            if (!client) continue;
            // guardrail-allow: n+1 — one outbox row per Client asked; at most five people per request
            const queued = await enqueueEmail(db, {
                tenantId: r.tenantId,
                type: 'EVIDENCE_REQUEST_DUE',
                toEmail: client.email,
                entityId: `${r.id}:${window}:${runDay}`,
                payload: {
                    recipientName: client.name || client.email,
                    auditTitle: r.audit.title,
                    tenantSlug: r.tenant.slug,
                    requestId: r.id,
                    window,
                    request: {
                        number: r.number,
                        title: r.title,
                        dueDate: r.dueDate ? r.dueDate.toISOString() : null,
                    },
                },
            });
            if (queued) emailed++;
        }
    }

    logger.info('evidence-request-due notification scan complete', {
        component: 'evidence-request-due-notification',
        scope,
        scanned: requests.length,
        created,
        skippedDuplicate,
        byWindow,
        emailed,
    });

    return { scanned: requests.length, created, skippedDuplicate, byWindow, emailed };
}
