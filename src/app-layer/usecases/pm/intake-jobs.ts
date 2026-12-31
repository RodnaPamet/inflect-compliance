/**
 * The PM module's two intake jobs, for one workspace (Islestone module A8;
 * Islestone's `usecases/intake-jobs.ts`, sub-phase 2.6a, same licensor; its
 * owner decision 90), run as the workspace's system user: both act for
 * nobody. Each is a nightly job of the module's manifest, so Platform's
 * `module-maintenance-dispatch` enqueues it once a day for every live
 * workspace holding PM.
 *
 * - The wake (`pm-intake-snooze-wake`): snoozed requests whose day has come
 *   go back to new, in batches, each by a conditional update (still snoozed,
 *   still due), with one counts-only `INTAKE_REQUESTS_WOKEN` entry per batch.
 *   Whoever snoozed each one is rung (A12b). The same job asks again for the
 *   emails that waited to be read (`askWaitingInboundEmails`, 8.1b).
 * - The purge (`pm-intake-purge`): decided requests whose decision is older
 *   than the window (90 days; spam 7) are hard-deleted in batches, with one
 *   counts-only `INTAKE_REQUESTS_PURGED` entry per batch. The work item an
 *   accepted request became is untouched. It also deletes the inbound email
 *   deliveries (A9c) older than 30 days, with one counts-only
 *   `INTAKE_INBOUND_EMAILS_PURGED` entry.
 */
import { dayKey } from '@/app-layer/domain/pm/cycle';
import { INBOUND_RETENTION_DAYS, INTAKE_PURGE_DAYS, INTAKE_SPAM_PURGE_DAYS } from '@/app-layer/domain/pm/intake';
import { logEvent } from '@/app-layer/events/audit';
import { IntakeEmailRepository } from '@/app-layer/repositories/pm/IntakeEmailRepository';
import { IntakeRepository, INTAKE_JOB_BATCH } from '@/app-layer/repositories/pm/IntakeRepository';
import type { RequestContext } from '@/app-layer/types';
import { todayClock } from '@/lib/pm/clock';
import { runInPmContext } from '@/lib/pm/db-context';

import { ringIntakeWoken } from './bells';
import { cycleTimeZone, dayIn } from './cycle';

const MS_PER_DAY = 86_400_000;
/** At most this many batches per workspace per run: the next run continues. */
const MAX_BATCHES = 20;

export async function wakeSnoozedRequests(ctx: RequestContext, now: Date = new Date()): Promise<{ woken: number }> {
    const tz = cycleTimeZone();
    const today = dayIn(todayClock(tz, now), tz);
    let woken = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
        // guardrail-allow: n+1 — one transaction per bounded batch, so a long backlog commits as it goes.
        const r = await runInPmContext(ctx, async (db) => {
            const due = await IntakeRepository.listDueSnoozed(db, ctx, today);
            if (due.length === 0) return { woken: 0, more: false };
            const ids = new Set(await IntakeRepository.wake(db, ctx, due.map((d) => d.id), today));
            const done = due.filter((d) => ids.has(d.id));
            if (done.length > 0) {
                await logEvent(db, ctx, {
                    action: 'INTAKE_REQUESTS_WOKEN',
                    entityType: 'IntakeRequest',
                    entityId: done[0]!.id,
                    details: `Woke ${done.length} snoozed request(s)`,
                    detailsJson: { category: 'status_change', entityName: 'IntakeRequest', fromStatus: 'SNOOZED', toStatus: 'PENDING', reason: 'snooze_ended' },
                    metadata: { count: done.length, requestIds: done.map((d) => d.id) },
                });
                ringIntakeWoken(db, ctx, done, dayKey(today));
            }
            return { woken: done.length, more: due.length === INTAKE_JOB_BATCH };
        });
        woken += r.woken;
        if (!r.more) break;
    }
    return { woken };
}

export async function purgeDecidedRequests(ctx: RequestContext, now: Date = new Date()): Promise<{ purged: number }> {
    let purged = 0;
    const passes = [
        { spam: false, before: new Date(now.getTime() - INTAKE_PURGE_DAYS * MS_PER_DAY), statuses: ['ACCEPTED', 'DECLINED', 'MERGED'] as const },
        { spam: true, before: new Date(now.getTime() - INTAKE_SPAM_PURGE_DAYS * MS_PER_DAY), statuses: ['DECLINED'] as const },
    ];
    for (const pass of passes) {
        for (let batch = 0; batch < MAX_BATCHES; batch++) {
            // guardrail-allow: n+1 — one transaction per bounded batch.
            const n = await runInPmContext(ctx, async (db) => {
                const count = await IntakeRepository.purgeDecided(db, ctx, pass);
                if (count > 0) {
                    await logEvent(db, ctx, {
                        action: 'INTAKE_REQUESTS_PURGED',
                        entityType: 'IntakeRequest',
                        entityId: ctx.tenantId,
                        details: `Purged ${count} decided request(s)`,
                        detailsJson: {
                            category: 'data_lifecycle',
                            operation: 'purged',
                            recordCount: count,
                            model: 'IntakeRequest',
                            reason: pass.spam ? 'spam_retention' : 'decided_retention',
                            graceDays: pass.spam ? INTAKE_SPAM_PURGE_DAYS : INTAKE_PURGE_DAYS,
                        },
                    });
                }
                return count;
            });
            purged += n;
            if (n < INTAKE_JOB_BATCH) break;
        }
    }
    await runInPmContext(ctx, async (db) => {
        const count = await IntakeEmailRepository.purgeInbound(db, ctx, new Date(now.getTime() - INBOUND_RETENTION_DAYS * MS_PER_DAY));
        if (count === 0) return;
        await logEvent(db, ctx, {
            action: 'INTAKE_INBOUND_EMAILS_PURGED',
            entityType: 'IntakeInboundEmail',
            entityId: ctx.tenantId,
            details: `Purged ${count} inbound email deliveries`,
            detailsJson: {
                category: 'data_lifecycle',
                operation: 'purged',
                recordCount: count,
                model: 'IntakeInboundEmail',
                reason: 'inbound_retention',
                graceDays: INBOUND_RETENTION_DAYS,
            },
        });
    });
    return { purged };
}
