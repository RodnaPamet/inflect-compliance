/**
 * Compliance Digest Job — Weekly Executive Summary Email
 *
 * Generates and sends a concise compliance digest email to tenant
 * admin/owner users. Reuses ComplianceSnapshot data to avoid
 * redundant aggregation queries.
 *
 * Architecture:
 *   ┌──────────────┐     ┌───────────────────────┐     ┌─────────┐
 *   │  Scheduler    │────▶│  runComplianceDigest() │────▶│  Mailer  │
 *   │  Mon 08:00 UTC│     │  per-tenant loop       │     │  (SMTP)  │
 *   └──────────────┘     └───────────────────────┘     └─────────┘
 *                               │
 *                    ┌──────────┴──────────┐
 *                    │ ComplianceSnapshot   │  ← Reuses daily snapshot
 *                    │ (latest + 7d prior)  │     data, not live queries
 *                    └─────────────────────┘
 *
 * Data Reuse:
 *   The digest reads from the ComplianceSnapshot table (populated by
 *   the daily 05:00 UTC snapshot job), NOT from live operational tables.
 *   This means:
 *     - Zero additional load on operational tables
 *     - Consistent with dashboard trend data
 *     - Digest only works after ≥1 snapshot exists
 *
 * @module app-layer/jobs/compliance-digest
 */
import { runJob } from '@/lib/observability/job-runner';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';
import { COMPLIANCE_WORKSPACE_WHERE } from '@/lib/server/module-grants.server';
import { sendEmail } from '@/lib/mailer';
import { resolveTenantEmailEnvelope } from '@/app-layer/notifications/settings';
import type { JobRunResult } from './types';
import { workspaceEmailWording, type EmailWording } from '@/app-layer/notifications/email-wording';

// ─── Types ──────────────────────────────────────────────────────────

export interface DigestOptions {
    tenantId?: string;
    recipientOverrides?: string[];
    trendDays?: number;
}

interface DigestData {
    tenantName: string;
    snapshotDate: string;
    // Current KPIs (from latest snapshot)
    controlCoveragePercent: number;
    controlsImplemented: number;
    controlsApplicable: number;
    risksTotal: number;
    risksOpen: number;
    risksCritical: number;
    risksHigh: number;
    evidenceOverdue: number;
    evidenceDueSoon7d: number;
    policiesOverdueReview: number;
    tasksOpen: number;
    tasksOverdue: number;
    findingsOpen: number;
    // Trend deltas (vs N days ago)
    coverageDelta: number | null;
    risksOpenDelta: number | null;
    evidenceOverdueDelta: number | null;
    findingsOpenDelta: number | null;
}

// ─── Main Entry Point ───────────────────────────────────────────────

export async function runComplianceDigest(options: DigestOptions = {}): Promise<{ result: JobRunResult }> {
    return runJob('compliance-digest', async () => {
        const startedAt = new Date().toISOString();
        const startMs = performance.now();

        /*
            REMOVED TENANCIES ARE NOT SCANNED (#3164).

            This branch had no filter, so the job swept every row. A removed
            tenancy is not inert: in production seven of them still held ~11
            ACTIVE ADMIN memberships each — precisely what the recipient query
            below selects — so the digest found people to mail about something
            that no longer exists.

            It leaves no trace in `NotificationOutbox`, because this job calls
            `sendEmail` directly instead of enqueuing. An empty outbox therefore
            says nothing about this path, which is the reasoning that nearly let
            it off.

            `deletedAt` is the line every other surface draws — the org listing,
            `resolveTenantContext`, the JWT membership query — and the one this
            job was not asking about.

            The explicit-id branch is narrowed too, so a manual re-run cannot do
            by hand what the schedule no longer does.
        */
        // An EXPLICIT module workspace reaches no GRC page, so its people are
        // sent no GRC digest either, by hand or by schedule.
        const tenants = options.tenantId
            ? await prisma.tenant.findMany({
                where: { id: options.tenantId, deletedAt: null, ...COMPLIANCE_WORKSPACE_WHERE },
                select: { id: true, name: true, slug: true },
            })
            : await prisma.tenant.findMany({
                where: { deletedAt: null, ...COMPLIANCE_WORKSPACE_WHERE },
                select: { id: true, name: true, slug: true },
            });

        let scanned = 0;
        let actioned = 0;
        let skipped = 0;

        for (const tenant of tenants) {
            scanned++;
            try {
                const sent = await generateAndSendDigest(
                    tenant,
                    options.recipientOverrides,
                    options.trendDays ?? 7,
                );
                if (sent) actioned++;
                else skipped++;
            } catch (err) {
                skipped++;
                logger.error('Digest generation failed for tenant', {
                    component: 'compliance-digest',
                    tenantId: tenant.id,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
        }

        const result: JobRunResult = {
            jobName: 'compliance-digest',
            jobRunId: crypto.randomUUID(),
            success: true,
            startedAt,
            completedAt: new Date().toISOString(),
            durationMs: Math.round(performance.now() - startMs),
            itemsScanned: scanned,
            itemsActioned: actioned,
            itemsSkipped: skipped,
            details: { tenantsSkipped: skipped },
        };

        return { result };
    });
}

// ─── Per-Tenant Digest ──────────────────────────────────────────────

async function generateAndSendDigest(
    tenant: { id: string; name: string; slug: string },
    recipientOverrides?: string[],
    trendDays: number = 7,
): Promise<boolean> {
    // 0. The workspace's email switch, sender and compliance BCC (#4469).
    //
    // This job calls `sendEmail` directly rather than through the outbox, so
    // nothing upstream of it reads the switch: it mailed a workspace that had
    // switched email notifications off, from the deployment sender, with no
    // copy to the compliance mailbox the settings page says receives "all"
    // email. Read FIRST, before any snapshot query, so a switched-off
    // workspace costs nothing. A manual re-run with `recipientOverrides` is
    // governed by the same switch — it is the workspace's, not the caller's.
    const envelope = await resolveTenantEmailEnvelope(prisma, tenant.id);
    if (!envelope) {
        logger.info('Skipping digest — email notifications are switched off', {
            component: 'compliance-digest',
            tenantId: tenant.id,
        });
        return false;
    }

    // 1. Get latest snapshot
    const latestSnapshot = await prisma.complianceSnapshot.findFirst({
        where: { tenantId: tenant.id },
        orderBy: { snapshotDate: 'desc' },
    });

    if (!latestSnapshot) {
        logger.debug('Skipping digest — no snapshots yet', {
            component: 'compliance-digest',
            tenantId: tenant.id,
        });
        return false;
    }

    // 2. Get comparison snapshot (N days ago)
    const comparisonDate = new Date(latestSnapshot.snapshotDate.getTime() - trendDays * 86400000);
    const priorSnapshot = await prisma.complianceSnapshot.findFirst({
        where: {
            tenantId: tenant.id,
            snapshotDate: { lte: comparisonDate },
        },
        orderBy: { snapshotDate: 'desc' },
    });

    // 3. Build digest data
    const data: DigestData = {
        tenantName: tenant.name,
        snapshotDate: latestSnapshot.snapshotDate.toISOString().slice(0, 10),
        // The column is coverage % × 10 (753 = 75.3%), as the snapshot job
        // writes it and the trends usecase reads it (#5091).
        controlCoveragePercent: latestSnapshot.controlCoverageBps / 10,
        controlsImplemented: latestSnapshot.controlsImplemented,
        controlsApplicable: latestSnapshot.controlsApplicable,
        risksTotal: latestSnapshot.risksTotal,
        risksOpen: latestSnapshot.risksOpen,
        risksCritical: latestSnapshot.risksCritical,
        risksHigh: latestSnapshot.risksHigh,
        evidenceOverdue: latestSnapshot.evidenceOverdue,
        evidenceDueSoon7d: latestSnapshot.evidenceDueSoon7d,
        policiesOverdueReview: latestSnapshot.policiesOverdueReview,
        tasksOpen: latestSnapshot.tasksOpen,
        tasksOverdue: latestSnapshot.tasksOverdue,
        findingsOpen: latestSnapshot.findingsOpen,
        coverageDelta: priorSnapshot
            ? (latestSnapshot.controlCoverageBps - priorSnapshot.controlCoverageBps) / 10
            : null,
        risksOpenDelta: priorSnapshot
            ? latestSnapshot.risksOpen - priorSnapshot.risksOpen
            : null,
        evidenceOverdueDelta: priorSnapshot
            ? latestSnapshot.evidenceOverdue - priorSnapshot.evidenceOverdue
            : null,
        findingsOpenDelta: priorSnapshot
            ? latestSnapshot.findingsOpen - priorSnapshot.findingsOpen
            : null,
    };

    // 4. Resolve recipients
    const recipients = recipientOverrides ?? await getDigestRecipients(tenant.id);
    if (recipients.length === 0) {
        logger.debug('Skipping digest — no eligible recipients', {
            component: 'compliance-digest',
            tenantId: tenant.id,
        });
        return false;
    }

    // 5. Render and send, in the workspace's default language
    const w = await workspaceEmailWording(prisma, tenant.id);
    const { subject, text, html } = renderDigestEmail(data, trendDays, w);

    for (const email of recipients) {
        await sendEmail({
            to: email,
            subject,
            text,
            html,
            ...envelope,
        });
    }

    logger.info('Compliance digest sent', {
        component: 'compliance-digest',
        tenantId: tenant.id,
        recipients: recipients.length,
        snapshotDate: data.snapshotDate,
    });

    return true;
}

/**
 * Get digest recipients: ACTIVE OWNER and ADMIN members, deduplicated.
 * OWNERs are included (#5203): a workspace created by sign-up has only its
 * OWNER, and an ADMIN-only filter resolved nobody there.
 * Returns email addresses only — no PII leaks in logs.
 */
async function getDigestRecipients(tenantId: string): Promise<string[]> {
    const members = await prisma.tenantMembership.findMany({
        where: {
            tenantId,
            status: 'ACTIVE',
            role: { in: ['OWNER', 'ADMIN'] },
        },
        select: {
            user: { select: { email: true } },
        },
    });

    return [...new Set(members
        .map(m => m.user.email)
        .filter((e): e is string => !!e))];
}

// ─── Email Rendering ────────────────────────────────────────────────

function formatDelta(w: EmailWording, val: number | null, suffix: string = ''): string {
    if (val === null) return w.t('complianceDigest.notAvailable');
    const sign = val > 0 ? '+' : '';
    return `${sign}${val.toFixed(1)}${suffix}`;
}

function deltaColor(val: number | null, invertBetter: boolean = false): string {
    if (val === null) return '#94a3b8';
    const isBetter = invertBetter ? val > 0 : val < 0;
    if (val === 0) return '#94a3b8';
    return isBetter ? '#22c55e' : '#ef4444';
}

/**
 * The tenant name is chosen by whoever created the workspace, so it is
 * untrusted text in a mail sent from the deployment's own address (#5307).
 * Escaped in the HTML body, and stripped of CR/LF (and every other control
 * character) in the subject, the only header it reaches.
 */
function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function headerSafe(str: string): string {
    return str.replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

/**
 * The digest in the workspace's default language (#5996, owner decision
 * 2026-11-28), as every email is. It quotes no catalogue text: numbers and
 * the workspace's own name only.
 */
function renderDigestEmail(data: DigestData, trendDays: number, w: EmailWording): { subject: string; text: string; html: string } {
    const { t } = w;
    const k = (key: string, values?: Record<string, string | number>) => t(`complianceDigest.${key}`, values);
    const subject = k('subject', { tenant: headerSafe(data.tenantName), date: data.snapshotDate });
    const days = trendDays;

    // Plain text version
    const text = [
        k('title', { tenant: data.tenantName }),
        k('reportDate', { date: data.snapshotDate }),
        ``,
        k('sectionCoverage'),
        k('coverageLine', { percent: data.controlCoveragePercent.toFixed(1), implemented: data.controlsImplemented, applicable: data.controlsApplicable }),
        k('coverageChange', { days, delta: formatDelta(w, data.coverageDelta, 'pp') }),
        ``,
        k('sectionRisk'),
        k('riskTotals', { total: data.risksTotal, open: data.risksOpen }),
        k('riskSeverity', { critical: data.risksCritical, high: data.risksHigh }),
        k('riskChange', { days, delta: formatDelta(w, data.risksOpenDelta) }),
        ``,
        k('sectionEvidence'),
        k('evidenceLine', { overdue: data.evidenceOverdue, soon: data.evidenceDueSoon7d }),
        k('evidenceChange', { days, delta: formatDelta(w, data.evidenceOverdueDelta) }),
        ``,
        k('sectionWork'),
        k('tasksLine', { open: data.tasksOpen, overdue: data.tasksOverdue }),
        k('findingsLine', { open: data.findingsOpen }),
        k('findingsChange', { days, delta: formatDelta(w, data.findingsOpenDelta) }),
        ``,
        k('sectionAttention'),
        ...(data.policiesOverdueReview > 0 ? [k('attentionPolicies', { count: data.policiesOverdueReview })] : []),
        ...(data.tasksOverdue > 0 ? [k('attentionTasks', { count: data.tasksOverdue })] : []),
        ...(data.evidenceOverdue > 0 ? [k('attentionEvidence', { count: data.evidenceOverdue })] : []),
        ...(data.risksCritical > 0 ? [k('attentionRisks', { count: data.risksCritical })] : []),
        ...(data.policiesOverdueReview === 0 && data.tasksOverdue === 0 && data.evidenceOverdue === 0 && data.risksCritical === 0
            ? [`  ✓ ${k('attentionNone')}`] : []),
        ``,
        t('common.signOff'),
    ].join('\n');

    const e = (key: string, values?: Record<string, string | number>) => escapeHtml(k(key, values));

    // HTML version
    const html = `<!DOCTYPE html>
<html lang="${w.locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;padding:0;background:#0f172a;color:#f1f5f9;font-family:Inter,system-ui,sans-serif;">
<div style="max-width:600px;margin:0 auto;padding:32px 24px;">
  <h1 style="font-size:20px;font-weight:700;margin:0 0 4px;">${e('heading')}</h1>
  <p style="font-size:13px;color:#94a3b8;margin:0 0 24px;">${escapeHtml(data.tenantName)} — ${data.snapshotDate}</p>

  <!-- Coverage -->
  <div style="background:rgba(30,41,59,0.8);border:1px solid rgba(51,65,85,0.5);border-radius:12px;padding:16px;margin-bottom:12px;">
    <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">${e('cardCoverage')}</div>
    <div style="display:flex;align-items:baseline;gap:8px;">
      <span style="font-size:28px;font-weight:700;color:#22c55e;">${data.controlCoveragePercent.toFixed(1)}%</span>
      <span style="font-size:13px;color:#94a3b8;">${e('coverageOf', { implemented: data.controlsImplemented, applicable: data.controlsApplicable })}</span>
      <span style="font-size:12px;color:${deltaColor(data.coverageDelta, true)};margin-left:auto;">${escapeHtml(formatDelta(w, data.coverageDelta, 'pp'))}</span>
    </div>
    <div style="background:#1e293b;border-radius:999px;height:6px;margin-top:8px;overflow:hidden;">
      <div style="background:linear-gradient(90deg,#6366f1,#22c55e);height:100%;border-radius:999px;width:${Math.min(data.controlCoveragePercent, 100)}%;"></div>
    </div>
  </div>

  <!-- Risk + Evidence row -->
  <div style="display:flex;gap:12px;margin-bottom:12px;">
    <div style="flex:1;background:rgba(30,41,59,0.8);border:1px solid rgba(51,65,85,0.5);border-radius:12px;padding:16px;">
      <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">${e('cardRisks')}</div>
      <div style="font-size:24px;font-weight:700;color:#f59e0b;">${data.risksOpen}</div>
      <div style="font-size:11px;color:#94a3b8;">${e('risksOpenOf', { total: data.risksTotal })}</div>
      ${data.risksCritical > 0 ? `<div style="font-size:11px;color:#ef4444;margin-top:4px;">${e('risksCritical', { count: data.risksCritical })}</div>` : ''}
    </div>
    <div style="flex:1;background:rgba(30,41,59,0.8);border:1px solid rgba(51,65,85,0.5);border-radius:12px;padding:16px;">
      <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">${e('cardEvidence')}</div>
      <div style="font-size:24px;font-weight:700;color:${data.evidenceOverdue > 0 ? '#ef4444' : '#22c55e'};">${data.evidenceOverdue}</div>
      <div style="font-size:11px;color:#94a3b8;">${e('overdue')}</div>
      ${data.evidenceDueSoon7d > 0 ? `<div style="font-size:11px;color:#f59e0b;margin-top:4px;">${e('evidenceDueThisWeek', { count: data.evidenceDueSoon7d })}</div>` : ''}
    </div>
  </div>

  <!-- Tasks + Findings row -->
  <div style="display:flex;gap:12px;margin-bottom:12px;">
    <div style="flex:1;background:rgba(30,41,59,0.8);border:1px solid rgba(51,65,85,0.5);border-radius:12px;padding:16px;">
      <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">${e('cardTasks')}</div>
      <div style="font-size:24px;font-weight:700;color:#818cf8;">${data.tasksOpen}</div>
      <div style="font-size:11px;color:#94a3b8;">${e('open')}</div>
      ${data.tasksOverdue > 0 ? `<div style="font-size:11px;color:#ef4444;margin-top:4px;">${e('tasksOverdue', { count: data.tasksOverdue })}</div>` : ''}
    </div>
    <div style="flex:1;background:rgba(30,41,59,0.8);border:1px solid rgba(51,65,85,0.5);border-radius:12px;padding:16px;">
      <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">${e('cardFindings')}</div>
      <div style="font-size:24px;font-weight:700;color:#a855f7;">${data.findingsOpen}</div>
      <div style="font-size:11px;color:#94a3b8;">${e('open')}</div>
    </div>
  </div>

  <!-- Attention Required -->
  ${(() => {
      const items: string[] = [];
      if (data.risksCritical > 0) items.push(`<span style="color:#ef4444;">● ${e('chipRisks', { count: data.risksCritical })}</span>`);
      if (data.evidenceOverdue > 0) items.push(`<span style="color:#ef4444;">● ${e('chipEvidence', { count: data.evidenceOverdue })}</span>`);
      if (data.tasksOverdue > 0) items.push(`<span style="color:#f59e0b;">● ${e('chipTasks', { count: data.tasksOverdue })}</span>`);
      if (data.policiesOverdueReview > 0) items.push(`<span style="color:#f59e0b;">● ${e('chipPolicies', { count: data.policiesOverdueReview })}</span>`);
      if (items.length === 0) items.push(`<span style="color:#22c55e;">✓ ${e('chipNone')}</span>`);
      return `
  <div style="background:rgba(30,41,59,0.8);border:1px solid rgba(51,65,85,0.5);border-radius:12px;padding:16px;margin-bottom:24px;">
    <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">${e('cardAttention')}</div>
    <div style="font-size:13px;line-height:1.8;">${items.join('<br>')}</div>
  </div>`;
  })()}

  <p style="font-size:11px;color:#64748b;text-align:center;margin:0;">
    ${e('footer')}
  </p>
</div>
</body>
</html>`;

    return { subject, text, html };
}

// ─── Exported for Testing ───────────────────────────────────────────

export { renderDigestEmail as _renderDigestEmail };
export { getDigestRecipients as _getDigestRecipients };
export type { DigestData };
