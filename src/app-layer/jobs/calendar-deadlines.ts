/**
 * Epic 49 — Calendar Deadlines Monitor
 *
 * Detects upcoming + overdue compliance deadlines for entities NOT
 * already covered by the existing monitors:
 *
 *   - AuditCycle (periodEndAt)        — close-out date
 *   - VendorDocument (validTo)        — document expiry
 *   - Finding (dueDate)               — remediation deadline
 *   - AuditEvidenceRequest (dueDate)  — evidence due from the client (#6040)
 *
 * The existing `deadline-monitor` already handles Control/Policy/Task/
 * Risk/TestPlan; `evidence-expiry-monitor` handles Evidence retention;
 * `vendor-renewal-check` handles Vendor renewals. Adding a parallel
 * source here would double-count those entities, so we narrow to the
 * three new sources.
 *
 * Output is `DueItem[]` — the same contract every other monitor uses.
 * The `notification-dispatch` orchestrator merges this stream with the
 * existing deadline-monitor output and feeds the combined list to
 * `dispatchDigest({ category: 'DEADLINE_DIGEST', items })`.
 *
 * Dedupe: `dispatchDigest` builds `{tenantId}:DEADLINE_DIGEST:{email}:digest:{YYYY-MM-DD}`
 * and Prisma's `@unique` on `NotificationOutbox.dedupeKey` silently
 * skips duplicates. Re-running this job daily is therefore a no-op for
 * any (tenant, recipient, day) tuple that already received a digest.
 *
 * Tenant safety: every Prisma query starts with `tenantId` filtering;
 * job is per-tenant when `payload.tenantId` is supplied, otherwise
 * sweeps all tenants.
 */

import { prisma } from '@/lib/prisma';
import { LIVE_AUDIT_STATUSES } from '@/lib/audit-lifecycle';
import { DEFAULT_REMINDER_WINDOWS } from '@/lib/urgency';
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';
import type { DueItem, JobRunResult } from './types';
import { classifyUrgency } from './deadline-monitor';

// ─── Public types ────────────────────────────────────────────────────

export interface CalendarDeadlineMonitorOptions {
    tenantId?: string;
    /** Detection windows in days. Default: [30, 7, 1]. */
    windows?: number[];
    /** Override "now" for testing. */
    now?: Date;
}

/**
 * What one scanner actually did — not just what it produced.
 *
 * `scanned` is rows READ; `items` is rows that survived urgency
 * classification. The run record used to report the produced count as
 * `itemsScanned` and hardcode `itemsSkipped: 0`, so a scan that hit its cap or
 * filtered thousands of rows looked identical to one with nothing to do.
 */
interface ScanOutcome {
    items: DueItem[];
    scanned: number;
    capped: boolean;
    /**
     * Rows that produced at least one item, when a row can produce several
     * (an evidence request is one item per person). Absent: one item per row.
     */
    rowsEmitted?: number;
}

export interface CalendarDeadlineMonitorResult {
    items: DueItem[];
    counts: {
        overdue: number;
        urgent: number;
        upcoming: number;
    };
    byEntity: {
        AUDIT_CYCLE: number;
        VENDOR_DOCUMENT: number;
        FINDING: number;
        AUDIT_EVIDENCE_REQUEST: number;
    };
    /** Rows READ across all scanners. */
    scanned: number;
    /** Rows read but not emitted (outside every reminder window). */
    skipped: number;
    /** Scanners that hit SCAN_CAP — later deadlines were dropped this tick. */
    cappedSources: string[];
}

// ─── Per-source scanners ─────────────────────────────────────────────

/**
 * Per-source scan cap. On the tenant-less production sweep these queries scan
 * across every tenant, so an unbounded `findMany` could pull the entire table.
 * Bound each scan and log loudly if the cap is hit rather than silently
 * truncating — a hit means we need a paged sweep for that source.
 */
const SCAN_CAP = 5000;

async function scanAuditCycles(
    now: Date,
    maxWindow: number,
    windows: number[],
    tenantId?: string,
): Promise<ScanOutcome> {
    const horizon = new Date(now.getTime() + maxWindow * 86_400_000);
    const rows = await prisma.auditCycle.findMany({
        where: {
            ...(tenantId && { tenantId }),
            deletedAt: null,
            // Only cycles still in flight (PLANNING / IN_PROGRESS / READY).
            // COMPLETE cycles are done — no notification value.
            status: { in: ['PLANNING', 'IN_PROGRESS', 'READY'] },
            periodEndAt: { not: null, lte: horizon },
        },
        select: {
            id: true,
            tenantId: true,
            name: true,
            frameworkKey: true,
            periodEndAt: true,
            createdByUserId: true,
        },
        orderBy: { periodEndAt: 'asc' },
        take: SCAN_CAP,
    });
    if (rows.length === SCAN_CAP) {
        logger.warn('calendar-deadlines: auditCycle scan hit cap — later deadlines dropped this tick', {
            component: 'calendar-deadlines',
            source: 'AUDIT_CYCLE',
            cap: SCAN_CAP,
            tenantId: tenantId ?? 'all',
        });
    }

    const items: DueItem[] = [];
    for (const r of rows) {
        if (!r.periodEndAt) continue;
        const classified = classifyUrgency(r.periodEndAt, now, windows);
        if (!classified) continue;
        items.push({
            entityType: 'AUDIT_CYCLE',
            entityId: r.id,
            tenantId: r.tenantId,
            name: `Audit cycle: ${r.name} (${r.frameworkKey})`,
            reason:
                classified.urgency === 'OVERDUE'
                    ? 'Audit cycle past period end'
                    : 'Audit cycle period ending',
            urgency: classified.urgency,
            dueDate: r.periodEndAt.toISOString(),
            daysRemaining: classified.daysRemaining,
            ownerUserId: r.createdByUserId,
        });
    }
    return { items, scanned: rows.length, capped: rows.length === SCAN_CAP };
}

async function scanVendorDocuments(
    now: Date,
    maxWindow: number,
    windows: number[],
    tenantId?: string,
): Promise<ScanOutcome> {
    const horizon = new Date(now.getTime() + maxWindow * 86_400_000);
    const rows = await prisma.vendorDocument.findMany({
        where: {
            ...(tenantId && { tenantId }),
            validTo: { not: null, lte: horizon },
            vendor: {
                status: { not: 'OFFBOARDED' },
                deletedAt: null,
            },
        },
        select: {
            id: true,
            tenantId: true,
            type: true,
            validTo: true,
            vendor: {
                select: {
                    name: true,
                    ownerUserId: true,
                },
            },
        },
        orderBy: { validTo: 'asc' },
        take: SCAN_CAP,
    });
    if (rows.length === SCAN_CAP) {
        logger.warn('calendar-deadlines: vendorDocument scan hit cap — later deadlines dropped this tick', {
            component: 'calendar-deadlines',
            source: 'VENDOR_DOCUMENT',
            cap: SCAN_CAP,
            tenantId: tenantId ?? 'all',
        });
    }

    const items: DueItem[] = [];
    for (const r of rows) {
        if (!r.validTo) continue;
        const classified = classifyUrgency(r.validTo, now, windows);
        if (!classified) continue;
        items.push({
            entityType: 'VENDOR',
            entityId: r.id,
            tenantId: r.tenantId,
            name: `${r.type}: ${r.vendor.name}`,
            reason:
                classified.urgency === 'OVERDUE'
                    ? 'Vendor document expired'
                    : 'Vendor document expiring',
            urgency: classified.urgency,
            dueDate: r.validTo.toISOString(),
            daysRemaining: classified.daysRemaining,
            ownerUserId: r.vendor.ownerUserId ?? undefined,
        });
    }
    return { items, scanned: rows.length, capped: rows.length === SCAN_CAP };
}

async function scanFindings(
    now: Date,
    maxWindow: number,
    windows: number[],
    tenantId?: string,
): Promise<ScanOutcome> {
    const horizon = new Date(now.getTime() + maxWindow * 86_400_000);
    const rows = await prisma.finding.findMany({
        where: {
            ...(tenantId && { tenantId }),
            // Don't notify on closed findings.
            status: { not: 'CLOSED' },
            dueDate: { not: null, lte: horizon },
        },
        select: {
            id: true,
            tenantId: true,
            title: true,
            dueDate: true,
            // The FK, not the legacy free-text `owner` — see the emit below.
            assigneeUserId: true,
        },
        orderBy: { dueDate: 'asc' },
        take: SCAN_CAP,
    });
    if (rows.length === SCAN_CAP) {
        logger.warn('calendar-deadlines: finding scan hit cap — later deadlines dropped this tick', {
            component: 'calendar-deadlines',
            source: 'FINDING',
            cap: SCAN_CAP,
            tenantId: tenantId ?? 'all',
        });
    }

    const items: DueItem[] = [];
    for (const r of rows) {
        if (!r.dueDate) continue;
        const classified = classifyUrgency(r.dueDate, now, windows);
        if (!classified) continue;
        items.push({
            entityType: 'FINDING',
            entityId: r.id,
            tenantId: r.tenantId,
            name: `Finding: ${r.title}`,
            reason:
                classified.urgency === 'OVERDUE'
                    ? 'Finding overdue'
                    : 'Finding due',
            urgency: classified.urgency,
            dueDate: r.dueDate.toISOString(),
            daysRemaining: classified.daysRemaining,
            // `Finding.owner` is legacy free-text (a NAME); `assigneeUserId` is
            // the FK that supersedes it. Publishing the name here made finding
            // deadline notifications 100% unroutable — the dispatcher resolves
            // `ownerUserId` against `User.id`, so every one failed and was
            // counted as dropped rather than falling back to tenant admins.
            //
            // Consequence worth knowing at deploy: legacy findings that carry a
            // name in `owner` and no assignee now resolve as UNOWNED, so they
            // reach the admin fallback. Admins will see finding deadlines they
            // were never emailed before. That is the intended routing — it was
            // simply unreachable while the name occupied this field.
            ownerUserId: r.assigneeUserId ?? undefined,
        });
    }
    return { items, scanned: rows.length, capped: rows.length === SCAN_CAP };
}

/**
 * Evidence requests (#6040): OPEN or RETURNED, the states the list calls
 * overdue, in an audit that is not deleted and still planned or in progress: a
 * completed or cancelled one is read-only, so nothing in it can be answered
 * (4UH; owner decision, in both products). One item per requester and per
 * person asked (owner decision 2026-12-02): the dispatcher groups by owner,
 * so each of them finds it in their own digest, and leaves out a Client, who
 * has reminders of their own. Number and title only.
 */
async function scanEvidenceRequests(
    now: Date,
    maxWindow: number,
    windows: number[],
    tenantId?: string,
): Promise<ScanOutcome> {
    const horizon = new Date(now.getTime() + maxWindow * 86_400_000);
    const rows = await prisma.auditEvidenceRequest.findMany({
        where: {
            ...(tenantId && { tenantId }),
            status: { in: ['OPEN', 'RETURNED'] },
            audit: { deletedAt: null, status: { in: [...LIVE_AUDIT_STATUSES] } },
            dueDate: { not: null, lte: horizon },
        },
        select: {
            id: true,
            tenantId: true,
            number: true,
            title: true,
            dueDate: true,
            requesters: { select: { userId: true } },
            requestees: { select: { userId: true } },
        },
        orderBy: { dueDate: 'asc' },
        take: SCAN_CAP,
    });
    if (rows.length === SCAN_CAP) {
        logger.warn('calendar-deadlines: evidence request scan hit cap — later deadlines dropped this tick', {
            component: 'calendar-deadlines',
            source: 'AUDIT_EVIDENCE_REQUEST',
            cap: SCAN_CAP,
            tenantId: tenantId ?? 'all',
        });
    }

    const items: DueItem[] = [];
    let rowsEmitted = 0;
    for (const r of rows) {
        if (!r.dueDate) continue;
        const classified = classifyUrgency(r.dueDate, now, windows);
        if (!classified) continue;
        rowsEmitted++;
        const people = [...new Set([...r.requesters, ...r.requestees].map((p) => p.userId))].sort();
        for (const ownerUserId of people) {
            items.push({
                entityType: 'AUDIT_EVIDENCE_REQUEST',
                entityId: r.id,
                tenantId: r.tenantId,
                name: `Evidence request R-${r.number}: ${r.title}`,
                reason: classified.urgency === 'OVERDUE' ? 'Evidence request overdue' : 'Evidence request due',
                urgency: classified.urgency,
                dueDate: r.dueDate.toISOString(),
                daysRemaining: classified.daysRemaining,
                ownerUserId,
            });
        }
    }
    return { items, scanned: rows.length, capped: rows.length === SCAN_CAP, rowsEmitted };
}

// ─── Public entry point ──────────────────────────────────────────────

/**
 * Detect upcoming + overdue calendar deadlines. Returns the unified
 * `DueItem[]` for downstream digest dispatch. Side-effect-free — does
 * NOT enqueue notifications itself; the orchestrator does that.
 */
export async function runCalendarDeadlineMonitor(
    options: CalendarDeadlineMonitorOptions = {},
): Promise<CalendarDeadlineMonitorResult> {
    const now = options.now ?? new Date();
    const windows = options.windows ?? [...DEFAULT_REMINDER_WINDOWS];
    const maxWindow = Math.max(...windows);

    const [auditCycles, vendorDocs, findings, evidenceRequests] = await Promise.all([
        scanAuditCycles(now, maxWindow, windows, options.tenantId),
        scanVendorDocuments(now, maxWindow, windows, options.tenantId),
        scanFindings(now, maxWindow, windows, options.tenantId),
        scanEvidenceRequests(now, maxWindow, windows, options.tenantId),
    ]);
    const outcomes = [auditCycles, vendorDocs, findings, evidenceRequests];

    const items = outcomes.flatMap((o) => o.items);
    const scanned = outcomes.reduce((n, o) => n + o.scanned, 0);
    const emitted = outcomes.reduce((n, o) => n + (o.rowsEmitted ?? o.items.length), 0);
    const cappedSources = (
        [
            ['AUDIT_CYCLE', auditCycles],
            ['VENDOR_DOCUMENT', vendorDocs],
            ['FINDING', findings],
            ['AUDIT_EVIDENCE_REQUEST', evidenceRequests],
        ] as const
    )
        .filter(([, o]) => o.capped)
        .map(([name]) => name as string);
    const counts = {
        overdue: items.filter((i) => i.urgency === 'OVERDUE').length,
        urgent: items.filter((i) => i.urgency === 'URGENT').length,
        upcoming: items.filter((i) => i.urgency === 'UPCOMING').length,
    };
    const byEntity = {
        AUDIT_CYCLE: auditCycles.items.length,
        VENDOR_DOCUMENT: vendorDocs.items.length,
        FINDING: findings.items.length,
        AUDIT_EVIDENCE_REQUEST: evidenceRequests.items.length,
    };

    logger.info('calendar deadline monitor scan complete', {
        component: 'calendar-deadlines',
        counts,
        byEntity,
        tenantId: options.tenantId ?? 'all',
    });

    return {
        items,
        counts,
        byEntity,
        scanned,
        // Rows read but not emitted: outside every reminder window, or a null date.
        skipped: scanned - emitted,
        cappedSources,
    };
}

/**
 * BullMQ-friendly wrapper. Allows the monitor to be enqueued + run on
 * its own (e.g., for ad-hoc scans), even though the production path is
 * via the `notification-dispatch` orchestrator.
 */
export interface CalendarDeadlinePayload {
    tenantId?: string;
    windows?: number[];
}

export async function runCalendarDeadlineJob(
    payload: CalendarDeadlinePayload,
): Promise<{ result: JobRunResult; monitor: CalendarDeadlineMonitorResult }> {
    const jobRunId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const startMs = performance.now();

    return runJob('calendar-deadlines', async () => {
        const monitor = await runCalendarDeadlineMonitor(payload);
        const durationMs = Math.round(performance.now() - startMs);
        const result: JobRunResult = {
            jobName: 'calendar-deadlines',
            jobRunId,
            success: true,
            startedAt,
            completedAt: new Date().toISOString(),
            durationMs,
            // Rows READ, not rows produced. This used to sum `byEntity`,
            // which counts emitted items — making `itemsScanned` and
            // `itemsActioned` identical by construction and `itemsSkipped: 0`
            // true only by definition.
            itemsScanned: monitor.scanned,
            itemsActioned: monitor.items.length,
            itemsSkipped: monitor.skipped,
            details: {
                counts: monitor.counts,
                byEntity: monitor.byEntity,
                // A capped scan silently dropped later deadlines this tick —
                // the one fact an operator needs and the run record never had.
                cappedSources: monitor.cappedSources,
            },
        };
        return { result, monitor };
    }, { tenantId: payload.tenantId });
}
