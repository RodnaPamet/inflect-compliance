/**
 * Evidence retention notification job.
 * Finds evidence expiring within N days and creates reminder Tasks.
 * Idempotent: checks for existing tasks with same evidenceId link.
 *
 * Usage:
 *   import { runEvidenceRetentionNotifications } from '@/app-layer/jobs/retention-notifications';
 *   await runEvidenceRetentionNotifications({ days: 30 });           // all tenants
 *   await runEvidenceRetentionNotifications({ tenantId: 'xxx' });    // single tenant
 */
import { Prisma } from '@prisma/client';
import { formatDate } from '@inflect/ui/lib/format-date';
import { prisma } from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { CONFINED_ROLES } from '@/lib/roles';
import { TERMINAL_TASK_STATUSES } from '../domain/task-status';
import { isNotificationsEnabled } from '../notifications/settings';
import { buildDedupeKey } from '../notifications/enqueue';
import { emitAutomationEvent } from '../automation';
import { createTask, addTaskLink } from '../usecases/task';
import type { RequestContext } from '../types';
import { buildTenantSystemJobContext } from '../context-system';

/** Fire-and-forget automation trigger — never blocks the notification job. */
function emitEvidenceTrigger(
    event: 'EVIDENCE_EXPIRING' | 'EVIDENCE_EXPIRED',
    ev: { id: string; tenantId: string; title: string; controlId: string | null },
    dateIso: string | null,
): Promise<void> {
    // The bus only reads ctx.tenantId + ctx.userId; a full context isn't
    // needed for a system-initiated event.
    const ctx = { tenantId: ev.tenantId, userId: null } as unknown as RequestContext;
    const meta = { entityType: 'Evidence', entityId: ev.id, actorUserId: null };
    const p =
        event === 'EVIDENCE_EXPIRING'
            ? emitAutomationEvent(ctx, {
                  event: 'EVIDENCE_EXPIRING',
                  ...meta,
                  data: { title: ev.title, controlId: ev.controlId, retentionUntil: dateIso },
                  stableKey: `evidence-expiring-${ev.id}`,
              })
            : emitAutomationEvent(ctx, {
                  event: 'EVIDENCE_EXPIRED',
                  ...meta,
                  data: { title: ev.title, controlId: ev.controlId, expiredAt: dateIso },
                  stableKey: `evidence-expired-${ev.id}`,
              });
    return p.catch(() => {
        /* best-effort: automation emission must never break the notification job */
    });
}

export interface RetentionNotificationOptions {
    tenantId?: string;
    days?: number;
}

export interface RetentionNotificationResult {
    scanned: number;
    tasksCreated: number;
    skippedDuplicate: number;
    /** Items whose reminder failed and were skipped, so the sweep could go on (#5100). */
    failed: number;
}

export async function runEvidenceRetentionNotifications(
    options: RetentionNotificationOptions = {},
): Promise<RetentionNotificationResult> {
    const days = options.days ?? 30;
    const futureDate = new Date(Date.now() + days * 86_400_000);

    const where: Prisma.EvidenceWhereInput = {
        retentionUntil: { not: null, lte: futureDate, gt: new Date() },
        isArchived: false,
        deletedAt: null,
        /*
            THE TENANT MUST STILL EXIST (#3178).

            `deletedAt: null` above is `Evidence.deletedAt` — the entity. A tenant
            soft-delete does NOT cascade to its rows, so every predicate here was
            satisfiable by evidence sitting in a workspace that had been removed,
            and with no `options.tenantId` this sweep visits every tenant there is.

            What followed was not read-only. The sweep resolved an OWNER from
            `TenantMembership` to write the task as (#4400 has since replaced that
            with the tenant's SYSTEM user), and a tenant's memberships SURVIVE its
            removal — 88 of production's 105 ACTIVE memberships belong to the seven
            tenants removed in September. A real Task was then minted through the
            canonical `createTask`: a TSK key, an audit row, an automation event and
            an assignee notification. So a removed workspace gained work items and
            somebody was told about them. Writing as the SYSTEM user changes none of
            that, so this filter still holds the line.

            A RELATION FILTER HERE RATHER THAN A PRE-RESOLVED ID LIST, because this
            sweep does not group by tenant — it scans evidence and discovers tenants
            on the way. `digest-dispatcher` took the other shape for the opposite
            reason (#3176). Either is correct; the choke point is what matters, and
            this is it: nothing downstream runs without a row from this query.

            The `options.tenantId` branch below is narrowed by the same predicate
            rather than exempted, so a manual invocation naming a removed tenant
            cannot do by hand what the schedule no longer does — the same reasoning
            as #3169's explicit-id branch.
        */
        tenant: { deletedAt: null },
    };
    if (options.tenantId) where.tenantId = options.tenantId;

    // Evidence↔Control is a many-to-many join now; the notification payload +
    // reminder Task carry a single controlId, so resolve the first linked
    // control per evidence and expose it as `controlId` for the loop below.
    const expiringRaw = await prisma.evidence.findMany({
        where,
        select: {
            id: true, tenantId: true, title: true, owner: true,
            ownerUserId: true, retentionUntil: true,
            evidenceControlLinks: { select: { controlId: true }, take: 1 },
        },
    });
    const expiring = expiringRaw.map((ev) => ({
        ...ev,
        controlId: ev.evidenceControlLinks[0]?.controlId ?? null,
    }));

    /*
        The reminder is written as the tenant's SYSTEM user (#4400), one context
        per tenant. `Task.createdByUserId` is NOT NULL with a foreign key to
        `User`, so this job used to borrow a person to satisfy it: the
        evidence's owner, else the tenant's oldest ACTIVE OWNER, under an
        ADMIN-shaped context. The task and its audit rows then said that person
        had raised it. And a tenant whose evidence had no owner and which had no
        ACTIVE OWNER got no reminder at all, because there was nobody to borrow.
        The owner is still the ASSIGNEE below; only the author changed.
    */
    const systemCtx = new Map<string, Promise<RequestContext>>();
    function retentionCtx(tenantId: string): Promise<RequestContext> {
        let ctx = systemCtx.get(tenantId);
        if (!ctx) {
            ctx = buildTenantSystemJobContext({ tenantId, job: 'retention-notifications' });
            systemCtx.set(tenantId, ctx);
        }
        return ctx;
    }

    let tasksCreated = 0;
    let skippedDuplicate = 0;

    // Owners who still hold an ACTIVE membership, read once (#5100). A
    // departed owner, or one whose role cannot open evidence, is not made the
    // reminder's assignee: `createTask` refuses
    // a non-member assignee, and that refusal used to abort the sweep for every
    // expiring item after it, across all tenants, including the EVIDENCE_EXPIRED
    // pass below.
    const ownerPairs = expiring.filter((ev) => ev.ownerUserId);
    const activeOwners = new Set<string>();
    if (ownerPairs.length) {
        const memberships = await prisma.tenantMembership.findMany({ // guardrail-allow: unbounded -- bounded by the expiring set
            where: {
                status: 'ACTIVE',
                role: { notIn: [...CONFINED_ROLES] },
                OR: ownerPairs.map((ev) => ({ tenantId: ev.tenantId, userId: ev.ownerUserId! })),
            },
            select: { tenantId: true, userId: true },
        });
        for (const m of memberships) activeOwners.add(`${m.tenantId}:${m.userId}`);
    }
    let failed = 0;

    for (const ev of expiring) {
        // One item's failure is counted and logged, never allowed to stop the
        // sweep for every item after it (#5100).
        try {
            // TP-5 — idempotency is keyed on the WORK SOURCE, not the task
            // type: an open `EVIDENCE_EXPIRY` task already linked to this
            // evidence means the reminder is live, so the sweep does not mint
            // a duplicate. Once that task is closed (or CANCELED — terminal),
            // a future sweep may raise a fresh one.
            const existingTask = await prisma.task.findFirst({
                where: {
                    tenantId: ev.tenantId,
                    // An evidence-expiry task is the legacy product's own, never
                    // a module's (P02.3): the owning client binds no modules,
                    // so the read names the legacy rows explicitly.
                    sourceModule: null,
                    source: 'EVIDENCE_EXPIRY',
                    status: { notIn: [...TERMINAL_TASK_STATUSES] },
                    links: {
                        some: {
                            entityType: 'EVIDENCE',
                            entityId: ev.id,
                        },
                    },
                } satisfies Prisma.TaskWhereInput,
            });

            if (existingTask) {
                skippedDuplicate++;
                continue;
            }

            // Create Task + link
            // retentionUntil is non-null: the where clause filters `retentionUntil: { not: null }`
            const daysLeft = Math.ceil((new Date(ev.retentionUntil!).getTime() - Date.now()) / 86_400_000);
            // TP-1 — route through the canonical createTask so the reminder
            // task carries a TSK-N key + TASK_CREATED audit/automation event +
            // assignee bell/email, same as every other task (was a raw
            // prisma.task.create that produced a keyless, unaudited task).
            const ctx = await retentionCtx(ev.tenantId);
            const task = await createTask(ctx, {
                // TP-5 — a neutral TASK carrying the EVIDENCE_EXPIRY source
                // so it lands in the universal /tasks inbox and is filterable
                // by where it came from.
                type: 'TASK',
                source: 'EVIDENCE_EXPIRY',
                title: `Refresh expiring evidence: ${ev.title}`,
                description: `Evidence "${ev.title}" expires in ${daysLeft} days (${formatDate(ev.retentionUntil)}). Please upload refreshed evidence or extend the retention date.`,
                priority: daysLeft <= 7 ? 'P1' : 'P2',
                // Assign to the evidence owner when one exists so the reminder
                // reaches the person responsible for it, unless they have left.
                ...(ev.ownerUserId && activeOwners.has(`${ev.tenantId}:${ev.ownerUserId}`)
                    ? { assigneeUserId: ev.ownerUserId }
                    : {}),
                ...(ev.controlId ? { controlId: ev.controlId } : {}),
            });

            // Link the task to the evidence it was raised for.
            await addTaskLink(ctx, task.id, 'EVIDENCE', ev.id);

            // Enqueue EVIDENCE_EXPIRING email to tenant admins/editors
            // Tenant notification eligibility — skip if notifications are disabled.
            // Uses the same isNotificationsEnabled check as enqueue.ts and digest-dispatcher.
            try {
                const enabled = await isNotificationsEnabled(prisma, ev.tenantId);
                if (!enabled) {
                    logger.info('retention notification suppressed — notifications disabled for tenant', {
                        component: 'retention-notifications',
                        tenantId: ev.tenantId,
                        evidenceId: ev.id,
                    });
                } else {
                    const members = await prisma.tenantMembership.findMany({
                        // ACTIVE members only, and OWNERs too (#5101): a former
                        // editor kept receiving the tenant's evidence titles, and
                        // a tenant with only an OWNER resolved nobody.
                        where: { tenantId: ev.tenantId, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN', 'EDITOR'] } },
                        include: { user: { select: { email: true, name: true } } },
                    });

                    // `controlName` was previously looked up here but
                    // never referenced in the notification body —
                    // CodeQL `js/useless-assignment-to-local` caught it.
                    // Removed the dead lookup; if a future template wants
                    // the control name, surface it through a single
                    // `include: { control: { select: { name: true } } }`
                    // on the parent evidence query instead of a per-row
                    // extra `prisma.control.findUnique`.

                    for (const m of members) {
                        if (!m.user.email) continue;
                        await prisma.notificationOutbox.create({
                            data: {
                                tenantId: ev.tenantId,
                                type: 'EVIDENCE_EXPIRING',
                                toEmail: m.user.email,
                                subject: `${daysLeft <= 7 ? '⚠️ ' : ''}Evidence expiring in ${daysLeft} day(s): ${ev.title}`,
                                bodyText: `Evidence "${ev.title}" expires in ${daysLeft} days. Please upload refreshed evidence or extend the retention date.`,
                                bodyHtml: null,
                                // The shared helper hashes the address (#5307):
                                // `processOutbox` logs the key on every failed
                                // send, and a raw email must not reach the logs.
                                dedupeKey: buildDedupeKey(ev.tenantId, 'EVIDENCE_EXPIRING', m.user.email, ev.id),
                            },
                        }).catch(() => {
                            // Silently skip duplicates (P2002)
                        });
                    }
                }
            } catch (err) {
                logger.warn('failed to enqueue evidence expiring emails', { component: 'job' });
            }

            // Audit event
            await prisma.auditLog.create({
                data: {
                    tenantId: ev.tenantId,
                    entity: 'Evidence',
                    entityId: ev.id,
                    action: 'EVIDENCE_EXPIRING_SOON',
                    details: JSON.stringify({ daysLeft, taskId: task.id, title: ev.title }),
                },
            });

            // Automation trigger — let rules fire on evidence going stale.
            await emitEvidenceTrigger(
                'EVIDENCE_EXPIRING',
                ev,
                ev.retentionUntil ? new Date(ev.retentionUntil).toISOString() : null,
            );

            tasksCreated++;
        } catch (err) {
            failed++;
            logger.error('retention reminder failed for one evidence item', {
                component: 'retention-notifications',
                tenantId: ev.tenantId,
                evidenceId: ev.id,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    // Already-expired evidence → EVIDENCE_EXPIRED trigger (separate signal).
    const expiredWhere: Prisma.EvidenceWhereInput = {
        deletedAt: null,
        isArchived: false,
        expiredAt: { not: null, lt: new Date() },
        // Same predicate, same reason as the expiring query above (#3178). Both
        // are choke points and a filter on one of them is not a filter.
        tenant: { deletedAt: null },
    };
    if (options.tenantId) expiredWhere.tenantId = options.tenantId;
    const expiredRaw = await prisma.evidence.findMany({
        where: expiredWhere,
        select: {
            id: true, tenantId: true, title: true, expiredAt: true,
            evidenceControlLinks: { select: { controlId: true }, take: 1 },
        },
        take: 1000,
    });
    const expired = expiredRaw.map((ev) => ({
        ...ev,
        controlId: ev.evidenceControlLinks[0]?.controlId ?? null,
    }));
    for (const ev of expired) {
        await emitEvidenceTrigger(
            'EVIDENCE_EXPIRED',
            ev,
            ev.expiredAt ? new Date(ev.expiredAt).toISOString() : null,
        );
    }

    return { scanned: expiring.length, tasksCreated, skippedDuplicate, failed };
}
