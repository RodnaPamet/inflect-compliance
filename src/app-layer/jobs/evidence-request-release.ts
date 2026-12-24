/**
 * Releases (Infleqt Audit 4Uj, #6453; owner decisions 136-142): a drafted
 * evidence request reaches the client on its release date by itself.
 *
 * Hourly from 08:00 to 20:00 in `NOTIFICATIONS_TZ`, the scan opens every draft
 * whose release date is today or earlier. The first run of the day releases
 * them at 08:00; the later runs are there so that a deploy or a worker restart
 * across 08:00 delays a release by an hour, not a day.
 *
 * Each release is the SCHEDULER's act (decision 136), never the job's: the
 * person who set the date is resolved again as a member when it runs
 * (`resolveMemberContextWithReason`), and the opening goes through
 * `openEvidenceRequests` in their context, so the OPEN rule, the people rule
 * and the audit's state are asked again on the day, exactly as their own click
 * would ask them. `release.dueOn` makes it refuse a request that is no longer a
 * draft they scheduled for that day (somebody opened, cancelled or re-dated it
 * meanwhile), and the job leaves such a request alone.
 *
 * Drafts of one audit, scheduled by one person with one email choice, open
 * together, and each person asked gets one email for them, as a bulk Open
 * sends (one for each hundred drafts of a larger group). If opening them
 * together is refused, the unfit ones are found by halving, so a draft that can
 * no longer be opened holds back nobody else's; the email still goes out once,
 * naming every draft that opened.
 *
 * Setting a date is the audit edition's (decision 168). Whether to open a draft
 * asks no edition, so a date a Compliance workspace stored before that still
 * runs. Only the words of the bell for a release that was not done depend on it.
 *
 * A release that cannot be done (decision 138) is not retried: the date is
 * cleared, the day and the reason are recorded on the request
 * (`releaseFailedOn` / `releaseFailure`), and its requesters and its scheduler
 * hear of it on the bell. A failure that is not about the request (the
 * database, the mailer) is logged and left for the next hourly run, and never
 * stops the drafts after it.
 */
import type { PrismaClient } from '@prisma/client';
import { logger } from '@/lib/observability/logger';
import { runInTenantContext } from '@/lib/db-context';
import { dayIn, dayAsDate, releaseFailureOf, type ReleaseFailure } from '@/lib/audit-evidence-requests/release';
import { CONFINED_ROLES } from '@/lib/roles';
import { maySeeEvidenceRequest } from '@/lib/audit-evidence-requests/rules';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import {
    buildTenantSystemJobContext,
    resolveMemberContextWithReason,
    type MemberContextResolution,
} from '../context-system';
import { emailOpenedRequests, openEvidenceRequests, recordReleaseFailureInTx } from '../usecases/audit-evidence-requests';
import { createEvidenceRequestNotifications } from '../notifications/evidence-request';
import { applyRequestBells, choicesOf, readRequestBellChoices } from '../notifications/evidence-request-bells';
import type { RequestContext } from '../types';

export interface EvidenceRequestReleaseOptions {
    /** When provided, scope the scan to this single tenant. */
    tenantId?: string;
    /** Override the "now" anchor — test-only seam. */
    now?: Date;
    /** IANA timezone the release day is counted in. Defaults to `'UTC'`. */
    tz?: string;
}

export interface EvidenceRequestReleaseResult {
    /** Drafts due for release that the scan read. */
    scanned: number;
    /** Drafts opened. */
    released: number;
    /** Drafts that could not be released: their date cleared, the reason recorded. */
    failed: number;
    /** Drafts changed by a person meanwhile, or that hit an error the next run may not: left alone. */
    left: number;
    /** Failures by reason. */
    byFailure: Partial<Record<ReleaseFailure, number>>;
}

/** At most this many drafts are released in one run; more wait for the next hour. */
export const EVIDENCE_REQUEST_RELEASE_SCAN_CAP = 2000;

/**
 * At most this many drafts open in one transaction: fewer than one opening
 * accepts (500), so that each batch is short and its email follows at once: a
 * run stopped between batches has emailed everything it opened.
 */
export const EVIDENCE_REQUEST_RELEASE_BATCH = 100;

const JOB = 'evidence-request-release';

interface DueDraft {
    id: string;
    tenantId: string;
    auditId: string;
    number: number;
    title: string;
    releaseOn: Date | null;
    releaseNotifyByEmail: boolean | null;
    releaseScheduledByUserId: string | null;
    tenant: { slug: string };
    requesters: Array<{ userId: string }>;
}

function errorReason(err: unknown): string | undefined {
    if (typeof err !== 'object' || err === null) return undefined;
    const details = (err as { details?: unknown }).details;
    if (typeof details === 'object' && details !== null && 'reason' in details) {
        const reason = (details as { reason?: unknown }).reason;
        return typeof reason === 'string' ? reason : undefined;
    }
    return undefined;
}

function messageOf(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

export async function processEvidenceRequestReleases(
    db: PrismaClient,
    options: EvidenceRequestReleaseOptions = {},
): Promise<EvidenceRequestReleaseResult> {
    const now = options.now ?? new Date();
    const tz = options.tz ?? 'UTC';
    const today = dayIn(now, tz);
    const result: EvidenceRequestReleaseResult = { scanned: 0, released: 0, failed: 0, left: 0, byFailure: {} };

    const drafts: DueDraft[] = await db.auditEvidenceRequest.findMany({
        where: {
            status: 'DRAFT',
            releaseOn: { lte: dayAsDate(today) },
            audit: { deletedAt: null },
            // A removed workspace releases nothing.
            tenant: { deletedAt: null },
            ...(options.tenantId ? { tenantId: options.tenantId } : {}),
        },
        select: {
            id: true,
            tenantId: true,
            auditId: true,
            number: true,
            title: true,
            releaseOn: true,
            releaseNotifyByEmail: true,
            releaseScheduledByUserId: true,
            tenant: { select: { slug: true } },
            requesters: { select: { userId: true } },
        },
        orderBy: [{ releaseOn: 'asc' }, { id: 'asc' }],
        take: EVIDENCE_REQUEST_RELEASE_SCAN_CAP + 1,
    });
    if (drafts.length > EVIDENCE_REQUEST_RELEASE_SCAN_CAP) {
        logger.warn('evidence-request-release scan capped; the rest wait for the next run', {
            component: JOB,
            cap: EVIDENCE_REQUEST_RELEASE_SCAN_CAP,
        });
        drafts.length = EVIDENCE_REQUEST_RELEASE_SCAN_CAP;
    }
    result.scanned = drafts.length;

    // One group, so one email, per audit, scheduler and email choice.
    const groups = new Map<string, DueDraft[]>();
    for (const d of drafts) {
        if (!d.releaseScheduledByUserId) continue;
        const key = `${d.tenantId}:${d.auditId}:${d.releaseScheduledByUserId}:${d.releaseNotifyByEmail === true}`;
        const group = groups.get(key) ?? [];
        group.push(d);
        groups.set(key, group);
    }

    for (const group of groups.values()) {
        const first = group[0];
        const schedulerId = first.releaseScheduledByUserId as string;
        let resolved: MemberContextResolution;
        try {
            // guardrail-allow: n+1 — one membership read per scheduler group; the scan is capped
            resolved = await resolveMemberContextWithReason({
                tenantId: first.tenantId,
                userId: schedulerId,
                job: JOB,
                discriminator: first.auditId,
            });
        } catch (err) {
            result.left += group.length;
            logger.warn('evidence-request-release: a scheduler could not be read; their drafts are left for the next run', {
                component: JOB,
                tenantId: first.tenantId,
                count: group.length,
                error: messageOf(err),
            });
            continue;
        }
        if (!resolved.ok) {
            const failure: ReleaseFailure = resolved.reason === 'NOT_A_MEMBER' ? 'SCHEDULER_NOT_A_MEMBER' : 'SCHEDULER_NOT_ACTIVE';
            for (const d of group) await recordFailure(db, d, failure, result);
            continue;
        }
        const ctx = resolved.ctx;
        // Still a member, but a draft is no longer theirs to see (they lost
        // `audits.view` or fieldwork): opening would answer "not found", which
        // names no failure, and every later hour would ask again.
        if (!maySeeEvidenceRequest(ctx, { status: 'DRAFT', openedAt: null })) {
            for (const d of group) await recordFailure(db, d, 'SCHEDULER_MAY_NOT_OPEN', result);
            continue;
        }
        for (let i = 0; i < group.length; i += EVIDENCE_REQUEST_RELEASE_BATCH) {
            const batch = group.slice(i, i + EVIDENCE_REQUEST_RELEASE_BATCH);
            const openedIds = await openBatch(db, ctx, batch, today, result);
            result.released += openedIds.length;
            if (first.releaseNotifyByEmail !== true || openedIds.length === 0) continue;
            // Straight after its batch: an opened request is no draft, so no
            // later run would find it to email, had this one been stopped.
            try {
                await emailOpenedRequests(ctx, openedIds);
            } catch (err) {
                logger.error('evidence-request-release: requests were opened but their email was not queued', {
                    component: JOB,
                    tenantId: first.tenantId,
                    count: openedIds.length,
                    error: messageOf(err),
                });
            }
        }
    }

    logger.info('evidence-request-release scan complete', {
        component: JOB,
        scope: options.tenantId ? 'tenant-scoped' : 'system-wide',
        today,
        ...result,
    });
    return result;
}

/**
 * Open drafts together or, if that is refused, each half apart, down to the
 * ones that cannot be opened, which are settled. Halving finds one unfit draft
 * among a hundred in a few acts rather than a hundred, so the email that
 * follows is soon behind the first opening. Returns the ids opened; it emails
 * nobody: the caller sends one email for the batch, however many acts it took.
 */
async function openBatch(
    db: PrismaClient,
    ctx: RequestContext,
    batch: DueDraft[],
    dueOn: string,
    result: EvidenceRequestReleaseResult,
): Promise<string[]> {
    try {
        const { opened } = await openEvidenceRequests(ctx, { requestIds: batch.map((d) => d.id), notifyByEmail: false }, { dueOn });
        return opened.map((v) => v.id);
    } catch (err) {
        if (batch.length === 1) {
            await settleRefusal(db, batch[0], err, result);
            return [];
        }
    }
    const half = Math.ceil(batch.length / 2);
    return [
        ...(await openBatch(db, ctx, batch.slice(0, half), dueOn, result)),
        ...(await openBatch(db, ctx, batch.slice(half), dueOn, result)),
    ];
}

/** A refused opening: a failure the request carries, or one the job leaves alone. */
async function settleRefusal(
    db: PrismaClient,
    d: DueDraft,
    err: unknown,
    result: EvidenceRequestReleaseResult,
): Promise<void> {
    const failure = releaseFailureOf(errorReason(err));
    if (failure) {
        await recordFailure(db, d, failure, result);
        return;
    }
    result.left++;
    const reason = errorReason(err);
    if (reason !== 'RELEASE_CHANGED' && reason !== 'WRONG_STATUS' && reason !== 'EVIDENCE_REQUEST_CHANGED') {
        logger.warn('evidence-request-release: a draft was not released and is left for the next run', {
            component: JOB,
            tenantId: d.tenantId,
            requestId: d.id,
            reason: reason ?? 'UNEXPECTED',
        });
    }
}

/**
 * Record a release that cannot be done: the date cleared, the day and the
 * reason kept, an audit row, and a bell to the requesters and the scheduler.
 * Conditional on the draft still carrying the same scheduled day, so a person
 * who re-dated it meanwhile keeps their new date.
 *
 * It never throws, so one draft's error stops nobody else's release. A record
 * that could not be written leaves the date on the draft for the next run. A
 * bell that could not be rung is only logged: the failure is committed by
 * then, and an audit firm's page shows it.
 */
async function recordFailure(
    db: PrismaClient,
    d: DueDraft,
    failure: ReleaseFailure,
    result: EvidenceRequestReleaseResult,
): Promise<void> {
    if (!d.releaseOn || !d.releaseScheduledByUserId) return;
    const releaseOn = d.releaseOn;
    const scheduledBy = d.releaseScheduledByUserId;
    let recorded: boolean;
    try {
        // guardrail-allow: n+1 — one system context per failed draft; failures are rare and the scan is capped
        const ctx = await buildTenantSystemJobContext({ tenantId: d.tenantId, tenantSlug: d.tenant.slug, job: JOB });
        recorded = await runInTenantContext(ctx, (tx) =>
            recordReleaseFailureInTx(tx, ctx, {
                id: d.id,
                auditId: d.auditId,
                number: d.number,
                releaseOn,
                scheduledByUserId: scheduledBy,
                failure,
            }),
        );
    } catch (err) {
        result.left++;
        logger.warn('evidence-request-release: a failed release could not be recorded and is left for the next run', {
            component: JOB,
            tenantId: d.tenantId,
            requestId: d.id,
            failure,
            error: messageOf(err),
        });
        return;
    }
    if (!recorded) {
        result.left++;
        return;
    }
    result.failed++;
    result.byFailure[failure] = (result.byFailure[failure] ?? 0) + 1;
    try {
        await ringReleaseFailed(db, d, releaseOn, scheduledBy);
    } catch (err) {
        logger.warn('evidence-request-release: the bell for a failed release was not rung', {
            component: JOB,
            tenantId: d.tenantId,
            requestId: d.id,
            failure,
            error: messageOf(err),
        });
    }
}

/** Tell the requesters and the scheduler that a release was not done. */
async function ringReleaseFailed(db: PrismaClient, d: DueDraft, releaseOn: Date, scheduledBy: string): Promise<void> {
    const recipients = [...new Set([...d.requesters.map((p) => p.userId), scheduledBy])].sort();
    const activeIds = new Set(
        (
            await db.tenantMembership.findMany({
                // The request is still a draft, which a confined role never sees.
                where: {
                    tenantId: d.tenantId,
                    userId: { in: recipients },
                    status: 'ACTIVE',
                    role: { notIn: [...CONFINED_ROLES] },
                },
                select: { userId: true },
                take: recipients.length,
            })
        ).map((m) => m.userId),
    );
    const day = releaseOn.toISOString().slice(0, 10);
    // Infleqt Audit 4Uk: somebody who switched this request's bell off is not
    // told; a failed release is not a step, so an ON adds nobody.
    const bells = await readRequestBellChoices(db, d.tenantId, [d.id]);
    // Only an audit firm's page says why (decision 168); elsewhere the bell says what to do.
    const saysWhy = (await readTenantEdition({ tenantId: d.tenantId })) === 'AUDIT';
    await createEvidenceRequestNotifications(
        db,
        'EVIDENCE_REQUEST_RELEASE_FAILED',
        { tenantId: d.tenantId, tenantSlug: d.tenant.slug, requestId: d.id, number: d.number, title: d.title },
        applyRequestBells(
            recipients.filter((id) => activeIds.has(id)),
            choicesOf(bells, d.id),
            { subscribersHear: false, actorUserId: null },
        ),
        (userId) => `${d.tenantId}:EVIDENCE_REQUEST_RELEASE_FAILED:${d.id}:${userId}:${day}`,
        saysWhy ? {} : { sentence: 'EVIDENCE_REQUEST_RELEASE_FAILED_NO_REASON' },
    );
}
