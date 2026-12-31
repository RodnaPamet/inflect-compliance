/**
 * Auditor step 11 (#6040) — the bell for an evidence request.
 *
 * Who hears what (owner decisions 2026-12-01 and 2026-12-02, recorded on
 * #6040). The person acting is never told of their own act, and a draft tells
 * nobody:
 *
 *   OPENED, RETURNED, REOPENED  → the people asked   ("…was opened for you")
 *   SUBMITTED                   → the requesters     ("…submitted for your review")
 *   RECALLED (a Client, 3b)     → the requesters     ("…was taken back by the client")
 *   COLLEAGUES_ADDED (3c)       → the requesters     ("the client added people to answer…")
 *   RELEASE_FAILED (4Uj)        → the requesters and the scheduler, from the release job
 *   ACCEPTED, CANCELLED         → both sides
 *   DUE_WEEK / DUE_DAY / TODAY  → both sides, for OPEN or RETURNED requests
 *
 * The audience follows the stock sentence each kind already carries
 * (`@/lib/notifications/stock-notifications`), so nobody reads "for you" about
 * a request that is not theirs to answer.
 *
 * BELL ONLY. The opening email (`EVIDENCE_REQUESTS_OPENED`) is the usecase's
 * own, and skipping it never skips the bell.
 *
 * The row NEVER carries the description, the response note or a return
 * reason: those are encrypted at rest and a notification row is not. The
 * label is the request's number and title (`R-3 "Leaver list"`).
 *
 * `createMany({ skipDuplicates: true })` on a unique `dedupeKey`:
 *   - a step's key names the act's instant, so a retry of the same act rings
 *     nobody twice while the same step taken again later (a second return)
 *     still rings;
 *   - a due key names the window and the run-day, the `task-due.ts` shape, so
 *     the daily scan rings each person at most once per window.
 */
import type { PrismaClient, Role } from '@prisma/client';

import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import { STOCK_NOTIFICATIONS, recordLabel, stockNotificationText } from '@/lib/notifications/stock-notifications';
import { evidenceRequestLabel } from '@/lib/audit-evidence-requests/rules';
import { insertedNotificationIds } from './inserted-ids';
import { clientHomePath, clientRequestPath, readClientUserIds } from './client-links';
import { dayKeyInTz, type TaskDueWindow } from './task-due';

export type EvidenceRequestStepKind =
    | 'EVIDENCE_REQUEST_OPENED'
    | 'EVIDENCE_REQUEST_SUBMITTED'
    | 'EVIDENCE_REQUEST_RETURNED'
    | 'EVIDENCE_REQUEST_ACCEPTED'
    | 'EVIDENCE_REQUEST_REOPENED'
    | 'EVIDENCE_REQUEST_CANCELLED'
    | 'EVIDENCE_REQUEST_RECALLED'
    | 'EVIDENCE_REQUEST_COLLEAGUES_ADDED'
    | 'EVIDENCE_REQUEST_RELEASE_FAILED';

export type EvidenceRequestDueKind =
    | 'EVIDENCE_REQUEST_DUE_WEEK'
    | 'EVIDENCE_REQUEST_DUE_DAY'
    | 'EVIDENCE_REQUEST_DUE_TODAY';

export type EvidenceRequestBellKind = EvidenceRequestStepKind | EvidenceRequestDueKind;

/** The reminder window each due kind rings for, in `task-due.ts`'s calendar days. */
export const EVIDENCE_REQUEST_DUE_KIND: Record<TaskDueWindow, EvidenceRequestDueKind> = {
    week: 'EVIDENCE_REQUEST_DUE_WEEK',
    day: 'EVIDENCE_REQUEST_DUE_DAY',
    today: 'EVIDENCE_REQUEST_DUE_TODAY',
};

type Audience = 'REQUESTEES' | 'REQUESTERS' | 'BOTH';

/** Who each kind is for. Exhaustive, so a new kind has to be placed. */
export const EVIDENCE_REQUEST_AUDIENCE: Record<EvidenceRequestBellKind, Audience> = {
    EVIDENCE_REQUEST_OPENED: 'REQUESTEES',
    EVIDENCE_REQUEST_RETURNED: 'REQUESTEES',
    EVIDENCE_REQUEST_REOPENED: 'REQUESTEES',
    EVIDENCE_REQUEST_SUBMITTED: 'REQUESTERS',
    EVIDENCE_REQUEST_RECALLED: 'REQUESTERS',
    EVIDENCE_REQUEST_COLLEAGUES_ADDED: 'REQUESTERS',
    EVIDENCE_REQUEST_RELEASE_FAILED: 'REQUESTERS',
    EVIDENCE_REQUEST_ACCEPTED: 'BOTH',
    EVIDENCE_REQUEST_CANCELLED: 'BOTH',
    EVIDENCE_REQUEST_DUE_WEEK: 'BOTH',
    EVIDENCE_REQUEST_DUE_DAY: 'BOTH',
    EVIDENCE_REQUEST_DUE_TODAY: 'BOTH',
};

/**
 * The people a kind rings, without the actor (a job has none), each once, in a
 * stable order.
 */
export function evidenceRequestRecipients(
    kind: EvidenceRequestBellKind,
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
    actorUserId: string | null,
): string[] {
    const audience = EVIDENCE_REQUEST_AUDIENCE[kind];
    const people = [
        ...(audience === 'REQUESTERS' || audience === 'BOTH' ? requesterIds : []),
        ...(audience === 'REQUESTEES' || audience === 'BOTH' ? requesteeIds : []),
    ];
    return [...new Set(people)].filter((id) => id !== actorUserId).sort();
}

/**
 * Whether somebody named on a request hears of it, from the role of their
 * ACTIVE membership (`undefined`: they have none). A Client hears of what it
 * was asked for, never as the person asking: a requester who has since come
 * back as a Client opens no request but its own. An External auditor and a
 * project's guest hear nothing.
 */
export function mayHearOfEvidenceRequest(role: Role | undefined, asked: boolean): boolean {
    if (role === undefined || role === 'EXTERNAL_AUDITOR' || role === 'PROJECT_GUEST') return false;
    return role !== 'CLIENT' || asked;
}

export interface EvidenceRequestBellTarget {
    tenantId: string;
    tenantSlug: string;
    requestId: string;
    number: number;
    /** Plaintext title only. */
    title: string;
}

/** `R-3 "Leaver list"`: the number and the title, nothing encrypted. */
export function evidenceRequestBellLabel(t: Pick<EvidenceRequestBellTarget, 'number' | 'title'>): string {
    return recordLabel(t.title, evidenceRequestLabel(t.number));
}

/** A step's key: the act's instant makes a retry dedupe and a later repeat ring. */
export function buildEvidenceRequestStepDedupeKey(
    tenantId: string,
    kind: EvidenceRequestStepKind,
    requestId: string,
    userId: string,
    actAt: Date,
): string {
    return `${tenantId}:${kind}:${requestId}:${userId}:${actAt.toISOString()}`;
}

/** A due key: one ring per window per person per run-day in `tz`. */
export function buildEvidenceRequestDueDedupeKey(
    tenantId: string,
    window: TaskDueWindow,
    requestId: string,
    userId: string,
    now: Date,
    tz = 'UTC',
): string {
    return `${tenantId}:EVIDENCE_REQUEST_DUE:${window}:${requestId}:${userId}:${dayKeyInTz(now, tz)}`;
}

/**
 * Write one bell per recipient and publish each row actually inserted.
 * `dedupeKeyFor` decides the step or due key shape. A recipient who is a
 * Client is sent to the client's own request page (Infleqt Audit 3e); everybody
 * else to the auditors'. A cancelled request is not a Client's to read
 * (decision 44), so its page answers "not found" to them: that bell leads to
 * their request list instead (4UH). `sentence` words a kind for readers whose
 * page does not show what the usual sentence sends them to read; the kind, and
 * so who hears and the key, stay the same.
 */
export async function createEvidenceRequestNotifications(
    db: Pick<PrismaClient, 'notification' | 'tenantMembership'>,
    kind: EvidenceRequestBellKind,
    target: EvidenceRequestBellTarget,
    recipientUserIds: readonly string[],
    dedupeKeyFor: (userId: string) => string,
    { sentence = kind }: { sentence?: EvidenceRequestBellKind | 'EVIDENCE_REQUEST_RELEASE_FAILED_NO_REASON' } = {},
): Promise<{ created: number }> {
    if (recipientUserIds.length === 0) return { created: 0 };

    const title = STOCK_NOTIFICATIONS[sentence].title;
    const message = stockNotificationText(sentence, { label: evidenceRequestBellLabel(target) });
    const firmLink = `/t/${target.tenantSlug}/audits/requests/${target.requestId}`;
    const clientLink =
        kind === 'EVIDENCE_REQUEST_CANCELLED'
            ? clientHomePath(target.tenantSlug)
            : clientRequestPath(target.tenantSlug, target.requestId);
    const clients = await readClientUserIds(db, target.tenantId, recipientUserIds);

    const rows = recipientUserIds.map((userId) => ({
        tenantId: target.tenantId,
        userId,
        type: 'EVIDENCE_REQUEST_UPDATE' as const,
        title,
        message,
        linkUrl: clients.has(userId) ? clientLink : firmLink,
        dedupeKey: dedupeKeyFor(userId),
    }));

    const result = await db.notification.createMany({ data: rows, skipDuplicates: true });

    if (result.count > 0) {
        const inserted = await insertedNotificationIds(db, target.tenantId, rows.map((r) => r.dedupeKey));
        for (const row of rows) {
            const written = inserted.get(row.dedupeKey);
            if (!written) continue;
            publishNotificationEvent(target.tenantId, row.userId, {
                id: written.id,
                type: row.type,
                title: row.title,
                message: row.message,
                read: false,
                linkUrl: row.linkUrl,
                createdAt: written.createdAt.toISOString(),
            });
        }
    }

    return { created: result.count };
}
