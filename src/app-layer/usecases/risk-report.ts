/**
 * RQ-10 — executive risk reporting (capstone).
 *
 * Assembles data from across the risk-quantification surfaces (portfolio
 * ALE + top risks + Monte Carlo VaR + appetite + BIA) and renders a
 * board-ready PDF/CSV, stored via the file provider with a ReportRun
 * lifecycle row. Plus template + schedule management.
 *
 * @module usecases/risk-report
 */
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import { notFound, badRequest } from '@/lib/errors/types';
import { assertCanReadRisk, assertCanUpdateRisk } from '../policies/risk.policies';
import { assertCanWrite } from '../policies/common';
import { resolveALE } from './fair-calculator';
import { getLatestSimulation } from './monte-carlo';
import { getAppetiteStatus } from './risk-appetite';
import { renderCsv, renderPdf, renderPptx, type ReportData } from '../reports/risk-report-render';
import { workspaceReportWording } from '@/lib/pdf/wording';
import { findObjectByKey, getStorageProvider, generatePathKey } from '@/lib/storage';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import { sendEmail } from '@/lib/mailer';
import { logger } from '@/lib/observability/logger';
import { resolveTenantEmailEnvelope } from '../notifications/settings';
import { emailWording } from '../notifications/email-wording';
import { readWorkspaceLocale } from '@/lib/i18n/workspace-text';
import { getSharePointClient, listSharePointConnections } from '../integrations/providers/sharepoint';
import {
    resolveScheduleRecipients,
    MAX_EMAIL_ATTACHMENT_BYTES,
} from './report-recipients';
import { buildTailByRisk } from '@/lib/risk/per-risk-results';
import { addMonthsClampedUtc } from '../utils/cadence';
import { SYSTEM_REPORT_TEMPLATES } from '@/lib/risk-report/system-templates';

export type ReportFormat = 'PDF' | 'CSV' | 'PPTX';

export const FORMAT_META: Record<ReportFormat, { ext: string; mime: string }> = {
    PDF: { ext: 'pdf', mime: 'application/pdf' },
    CSV: { ext: 'csv', mime: 'text/csv' },
    PPTX: { ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
};

export interface ReportParameters {
    confidenceLevel?: number;
    riskId?: string;
}

// ── Data assembly ─────────────────────────────────────────────────────

export async function assembleReportData(
    ctx: RequestContext,
    title: string,
    opts: { riskId?: string } = {},
): Promise<ReportData> {
    const [risks, latestSim, appetite, tenant] = await Promise.all([
        runInTenantContext(ctx, (db) =>
            db.risk.findMany({
                // PR-L — RISK_DEEP_DIVE scopes to a single risk when a riskId
                // is supplied; otherwise the report is portfolio-wide.
                where: { tenantId: ctx.tenantId, deletedAt: null, ...(opts.riskId ? { id: opts.riskId } : {}) },
                select: { id: true, title: true, category: true, fairAle: true, sleAmount: true, aroAmount: true, rtoHours: true, rpoHours: true, revenueAtRisk: true },
                take: 10000,
            }),
        ),
        getLatestSimulation(ctx),
        getAppetiteStatus(ctx),
        // Tenant is global (no RLS) — resolve the display name for the report header.
        runInTenantContext(ctx, (db) => db.tenant.findUnique({ where: { id: ctx.tenantId }, select: { name: true, currencySymbol: true } })),
    ]);

    // RQ3-4 — per-risk P90s from the latest run's cached results.
    // B2-6 — shared parse. This used to accept rows the canonical reader
    // rejects (no `aleMean` check), so a malformed row could show a tail
    // figure on the board and none in the report from the SAME run.
    const tailByRisk = buildTailByRisk(latestSim?.perRiskResultsJson);

    let totalAle = 0, quantifiedCount = 0, maxAle = 0, withRto = 0, withRpo = 0, totalRevenueAtRisk = 0;
    const quantified: Array<{ title: string; category: string | null; ale: number; aleP90: number | null }> = [];
    for (const r of risks) {
        const ale = resolveALE({ fairAle: r.fairAle, sleAmount: r.sleAmount, aroAmount: r.aroAmount });
        if (ale != null) { totalAle += ale; quantifiedCount++; if (ale > maxAle) maxAle = ale; quantified.push({ title: r.title, category: r.category, ale, aleP90: tailByRisk[r.id] ?? null }); }
        if (r.rtoHours != null) withRto++;
        if (r.rpoHours != null) withRpo++;
        if (r.revenueAtRisk != null) totalRevenueAtRisk += r.revenueAtRisk;
    }
    const topRisks = quantified.sort((a, b) => b.ale - a.ale).slice(0, 10);

    return {
        title,
        tenantName: tenant?.name ?? ctx.tenantId,
        currencySymbol: tenant?.currencySymbol ?? '€',
        generatedAt: new Date().toISOString(),
        totals: { totalRiskCount: risks.length, quantifiedCount, totalAle, avgAle: quantifiedCount > 0 ? totalAle / quantifiedCount : null, maxAle: quantifiedCount > 0 ? maxAle : null },
        var: latestSim ? { mean: latestSim.portfolioMean, p95: latestSim.portfolioP95, p99: latestSim.portfolioP99 } : null,
        appetite: appetite.status === 'NONE' ? null : { status: appetite.status, portfolioAle: appetite.portfolioAle },
        topRisks,
        bia: { withRto, withRpo, totalRevenueAtRisk },
    };
}

// ── Templates ─────────────────────────────────────────────────────────

// The stock templates live with their reader-language names (client-safe).
const SYSTEM_TEMPLATES = SYSTEM_REPORT_TEMPLATES;

/** List templates, lazily seeding the 3 system templates for the tenant. */
export async function listTemplates(ctx: RequestContext) {
    assertCanReadRisk(ctx);
    return runInTenantContext(ctx, async (db) => {
        const existing = await db.reportTemplate.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'asc' }, take: 200 });
        const haveSystem = new Set(existing.filter((t) => t.isSystem).map((t) => t.type));
        const missing = SYSTEM_TEMPLATES.filter((t) => !haveSystem.has(t.type));
        if (missing.length === 0) return existing;
        await db.reportTemplate.createMany({
            data: missing.map((t) => ({ tenantId: ctx.tenantId, name: t.name, description: t.description, type: t.type, configJson: {} as Prisma.InputJsonValue, isSystem: true })),
        });
        return db.reportTemplate.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'asc' }, take: 200 });
    });
}

export async function createTemplate(ctx: RequestContext, input: { name: string; type: string; description?: string; configJson?: Record<string, unknown> }) {
    assertCanUpdateRisk(ctx);
    return runInTenantContext(ctx, (db) =>
        db.reportTemplate.create({ data: { tenantId: ctx.tenantId, name: input.name, type: input.type, description: input.description ?? null, configJson: (input.configJson ?? {}) as Prisma.InputJsonValue, isSystem: false } }),
    );
}

// ── Generation ────────────────────────────────────────────────────────

export async function generateReport(
    ctx: RequestContext,
    templateId: string,
    parameters: ReportParameters,
    format: ReportFormat,
    /**
     * Who to record as having requested this run.
     *
     * Defaults to `ctx.userId`, which is right for an interactive request. The
     * scheduled-delivery cron passes the SCHEDULE'S AUTHOR instead: it executes
     * as a synthetic system principal, and stamping that principal here would
     * lose the only record of who set the recurring export up. Explicit `null`
     * is honest for a pre-existing schedule whose authorship was never captured.
     */
    opts: { requestedBy?: string | null } = {},
) {
    assertCanWrite(ctx);
    assertCanReadRisk(ctx);
    const template = await runInTenantContext(ctx, (db) => db.reportTemplate.findFirst({ where: { id: templateId, tenantId: ctx.tenantId } }));
    if (!template) throw notFound('Report template not found');

    const run = await runInTenantContext(ctx, (db) =>
        db.reportRun.create({ data: { tenantId: ctx.tenantId, templateId, parametersJson: parameters as unknown as Prisma.InputJsonValue, format, status: 'GENERATING', requestedBy: opts.requestedBy !== undefined ? opts.requestedBy : ctx.userId, startedAt: new Date() } }),
    );

    try {
        // RISK_DEEP_DIVE honours parameters.riskId to scope to one risk.
        const scopeRiskId = template.type === 'RISK_DEEP_DIVE' ? parameters.riskId : undefined;
        const data = await assembleReportData(ctx, template.name, { riskId: scopeRiskId });
        // A stored report is read by whoever downloads it later, so it is in
        // the workspace's default language (#5996), as an email is.
        const wording = await runInTenantContext(ctx, (db) => workspaceReportWording(db, ctx.tenantId));
        const buffer = format === 'CSV' ? renderCsv(data, wording) : format === 'PPTX' ? await renderPptx(data, wording) : await renderPdf(data, wording);
        const { ext, mime } = FORMAT_META[format];
        const pathKey = generatePathKey(ctx.tenantId, `report-${run.id}.${ext}`);
        await getStorageProvider().write(pathKey, buffer, { mimeType: mime });
        return runInTenantContext(ctx, (db) =>
            db.reportRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', outputPath: pathKey, outputSizeBytes: buffer.length, completedAt: new Date() } }),
        );
    } catch (err) {
        await runInTenantContext(ctx, (db) =>
            db.reportRun.update({ where: { id: run.id }, data: { status: 'FAILED', errorMessage: err instanceof Error ? err.message : String(err), completedAt: new Date() } }),
        );
        throw err;
    }
}

export async function getReport(ctx: RequestContext, reportRunId: string) {
    assertCanReadRisk(ctx);
    const r = await runInTenantContext(ctx, (db) => db.reportRun.findFirst({ where: { id: reportRunId, tenantId: ctx.tenantId } }));
    if (!r) throw notFound('Report run not found');
    return r;
}

/**
 * Open a COMPLETED report's stored artefact as a stream, asserting the storage
 * key belongs to this tenant first.
 *
 * ── Why ctx is a parameter ──────────────────────────────────────────
 *
 * This took a bare `outputPath` with no ctx, which made the tenant assertion
 * structurally impossible to write — the function had nothing to compare
 * against. Not exploitable today (`outputPath` is only ever produced by
 * `generatePathKey(ctx.tenantId, …)` and the ReportRun row is read
 * tenant-scoped), but that is a property of the current callers, not of this
 * function, and it is exactly the missing guard that made the cross-tenant read
 * in audit-hardening possible elsewhere. `findObjectByKey` asks it, and finds
 * a report written before the configured store changed: the run keeps only the
 * key.
 *
 * Returns the stream, NOT a Buffer: the download route used to Buffer.concat
 * the whole artefact into memory before writing a byte to the client.
 */
export async function openReportArtefact(ctx: RequestContext, outputPath: string) {
    return (await findReportArtefact(ctx, outputPath)).open();
}

async function findReportArtefact(ctx: RequestContext, outputPath: string) {
    assertCanReadRisk(ctx);
    const artefact = await findObjectByKey(outputPath, { tenantId: ctx.tenantId });
    if (!artefact) throw notFound('The stored report was not found. Generate it again.');
    return artefact;
}

/**
 * Read a COMPLETED report's artefact fully into memory.
 *
 * Only for paths that genuinely need the bytes at once — an email attachment
 * (which must be sized and encoded) and the SharePoint upload primitive. Prefer
 * `openReportArtefact` anywhere the destination is a stream.
 */
export async function readReportArtefact(ctx: RequestContext, outputPath: string): Promise<Buffer> {
    const artefact = await findReportArtefact(ctx, outputPath);
    if (artefact.sizeBytes > MAX_IN_MEMORY_BYTES) {
        throw badRequest('The report is too large to send. Download it instead.', { reason: 'REPORT_TOO_LARGE_TO_SEND' });
    }
    const chunks: Buffer[] = [];
    for await (const c of artefact.open()) chunks.push(Buffer.from(c as Buffer));
    return Buffer.concat(chunks);
}

/**
 * RQ-10 delivery — email a generated report to its schedule recipients as an
 * attachment. No-op if the run isn't COMPLETED, there are no recipients, or the
 * workspace has switched email notifications off. Returns the number of
 * recipients the email was addressed to.
 *
 * Sent from the workspace's sender identity with its compliance-mailbox BCC,
 * the envelope the outbox uses (#4469). It used to go out from the deployment
 * sender with no BCC, and regardless of the email switch. Only the EMAIL is
 * governed by the switch: the run is still generated, and the SharePoint push
 * beside this is not email.
 */
export async function deliverReportByEmail(
    ctx: RequestContext,
    run: { id: string; outputPath: string | null; format: string; status: string },
    recipients: string[],
    label: string,
): Promise<number> {
    if (run.status !== 'COMPLETED' || !run.outputPath || recipients.length === 0) return 0;
    // Before the artefact is read: a switched-off workspace costs no storage read.
    // The workspace's default language is read beside it: every email is
    // written in it (#5996, owner decision 2026-11-28).
    const { envelope, locale } = await runInTenantContext(ctx, async (db) => ({
        envelope: await resolveTenantEmailEnvelope(db, ctx.tenantId),
        locale: await readWorkspaceLocale(db, ctx.tenantId),
    }));
    if (!envelope) {
        logger.info('report-delivery: email skipped — email notifications are switched off', {
            component: 'report-delivery',
            tenantId: ctx.tenantId,
            runId: run.id,
        });
        return 0;
    }
    const meta = FORMAT_META[run.format as ReportFormat] ?? FORMAT_META.PDF;
    const content = await readReportArtefact(ctx, run.outputPath);
    // mailer.ts has no size logic, so without this an oversized artefact was
    // handed straight to the transport — failing the delivery opaquely, or
    // succeeding and mailing tens of megabytes to every recipient. Refuse
    // loudly instead: the run itself is COMPLETED and downloadable.
    if (content.length > MAX_EMAIL_ATTACHMENT_BYTES) {
        throw badRequest(
            `Report is ${Math.round(content.length / 1024 / 1024)} MB, over the ` +
                `${Math.round(MAX_EMAIL_ATTACHMENT_BYTES / 1024 / 1024)} MB email attachment limit. ` +
                'Deliver it to SharePoint or download it directly.',
        );
    }
    const { t } = await emailWording(locale);
    await sendEmail({
        to: recipients.join(', '),
        subject: t('riskReport.subject', { label }),
        text: t('riskReport.body', { label, file: `report-${run.id}.${meta.ext}` }),
        attachments: [{ filename: `risk-report-${run.id}.${meta.ext}`, content, contentType: meta.mime }],
        ...envelope,
    });
    return recipients.length;
}

/**
 * RQ-10 delivery — push a generated report to a SharePoint drive folder via the
 * SP-3 Graph client (`uploadNewFile`). No-op if the run isn't COMPLETED, no
 * driveId is configured, or the tenant has no SharePoint connection. Returns the
 * created drive-item id, or null if nothing was pushed.
 */
export async function deliverReportToSharePoint(
    ctx: RequestContext,
    run: { id: string; outputPath: string | null; format: string; status: string },
    driveId: string | null,
    folderId: string | null,
    label: string,
    deps: { fetchImpl?: typeof fetch } = {},
): Promise<string | null> {
    if (run.status !== 'COMPLETED' || !run.outputPath || !driveId) return null;
    // Two fixes in one line. `[0]` picked whichever connection the query
    // happened to return first — with `orderBy: createdAt desc` that is the
    // NEWEST, which is neither documented nor stable across a re-connect — and
    // it did not test `isEnabled`, which was selected and never read, so a
    // DISABLED integration still received pushed reports. Filter, then take the
    // oldest ENABLED one so the choice is deterministic and stable.
    const connections = await listSharePointConnections(ctx);
    const enabled = connections
        .filter((c: { isEnabled: boolean }) => c.isEnabled)
        .sort((a: { createdAt: Date }, b: { createdAt: Date }) => a.createdAt.getTime() - b.createdAt.getTime());
    const connectionId = enabled[0]?.id;
    if (!connectionId) return null;
    const client = await getSharePointClient(ctx, connectionId, deps);
    const meta = FORMAT_META[run.format as ReportFormat] ?? FORMAT_META.PDF;
    const content = await readReportArtefact(ctx, run.outputPath);
    const safe = label.replace(/[^\w.-]+/g, '-');
    const item = await client.uploadNewFile(driveId, folderId ?? 'root', `${safe}-${run.id}.${meta.ext}`, content, meta.mime);
    return item.id;
}

export async function listReports(ctx: RequestContext, opts: { limit?: number } = {}) {
    assertCanReadRisk(ctx);
    return runInTenantContext(ctx, (db) => db.reportRun.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'desc' }, take: Math.min(opts.limit ?? 50, 200) }));
}

// ── Schedules ─────────────────────────────────────────────────────────

/**
 * Next run instant for a cadence (pure).
 *
 * THROUGH `computeNextDueAt`, not month arithmetic of its own (#3802). This
 * used a bare `setUTCMonth(getUTCMonth() + n)`, which is the overflow
 * `utils/cadence.ts` exists to prevent and names in its own header as "the
 * bug": 31 January + 1 month landed on 3 MARCH. A month-end monthly schedule
 * therefore became a 3rd-of-month schedule after one roll and February got no
 * report at all, while the UI went on stating the schedule the user declared.
 *
 * STAYS IN UTC. `cadence.ts`'s `computeNextDueAt` is wall-clock on purpose — a
 * due date is a date a human reads off a calendar — but a schedule row is an
 * INSTANT that `report-delivery-jobs.ts` claims with `nextRunAt <= now`.
 * Measured: routing this through the wall-clock path moved a 15 January 00:00Z
 * quarterly schedule to 14 April 23:00Z, i.e. a schedule set for the 15th
 * became claimable on the 14th. So this uses the UTC-clamped sibling, and the
 * clamp — the part that was actually broken — is still defined once.
 *
 * MONTHLY remains the default for an unrecognised cadence, as before: a
 * schedule must get SOME next run rather than none.
 */
export function computeNextRun(cadence: string, from: Date): Date {
    if (cadence === 'WEEKLY') {
        const d = new Date(from);
        d.setUTCDate(d.getUTCDate() + 7);
        return d;
    }
    // MONTHLY is the default for an unrecognised cadence, preserved from the
    // original: a schedule must get SOME next run rather than none.
    return addMonthsClampedUtc(from, cadence === 'QUARTERLY' ? 3 : 1);
}

export interface CreateScheduleInput { templateId: string; cadence: 'WEEKLY' | 'MONTHLY' | 'QUARTERLY'; format?: ReportFormat; recipients: string[]; parameters?: ReportParameters; deliveryDay?: number; sharePointDriveId?: string | null; sharePointFolderId?: string | null }

export async function createSchedule(ctx: RequestContext, input: CreateScheduleInput) {
    assertCanUpdateRisk(ctx);
    if (!input.recipients?.length && !input.sharePointDriveId) throw badRequest('A schedule needs at least one recipient or a SharePoint destination');

    // A schedule is a STANDING outbound feed, so its destination is validated
    // here rather than trusted from the request: every recipient must be an
    // ACTIVE member or allowlisted, and aiming off-tenant needs
    // `reports.schedule_external`. See report-recipients.ts.
    const { recipients } = await resolveScheduleRecipients(ctx, input.recipients ?? []);

    // Mirror generateReport's check (:128). Without it a cross-tenant id was
    // stamped with THIS tenant's tenantId, producing a schedule whose FK points
    // at another tenant's template — permanently broken, and a tenant/FK
    // inconsistency that no later read can repair.
    const template = await runInTenantContext(ctx, (db) =>
        db.reportTemplate.findFirst({ where: { id: input.templateId, tenantId: ctx.tenantId }, select: { id: true } }),
    );
    if (!template) throw notFound('Report template not found');

    return runInTenantContext(ctx, (db) =>
        db.reportSchedule.create({
            data: {
                tenantId: ctx.tenantId, templateId: input.templateId, cadence: input.cadence, format: input.format ?? 'PDF',
                recipientsJson: recipients as unknown as Prisma.InputJsonValue, parametersJson: (input.parameters ?? {}) as unknown as Prisma.InputJsonValue,
                deliveryDay: input.deliveryDay ?? null, isActive: true, nextRunAt: computeNextRun(input.cadence, new Date()),
                sharePointDriveId: input.sharePointDriveId ?? null, sharePointFolderId: input.sharePointFolderId ?? null,
                // Attribution, so the delivery cron never has to borrow an
                // admin identity to explain who set this up.
                createdByUserId: ctx.userId,
            },
        }),
    );
}

export async function updateSchedule(
    ctx: RequestContext,
    scheduleId: string,
    patch: {
        isActive?: boolean;
        cadence?: string;
        recipients?: string[];
        format?: ReportFormat;
        parameters?: ReportParameters;
    },
) {
    assertCanUpdateRisk(ctx);
    // The edit path is the same exfiltration channel as create — gating only
    // create would let a writer save an innocuous schedule and then re-point it.
    const resolved = patch.recipients
        ? (await resolveScheduleRecipients(ctx, patch.recipients)).recipients
        : undefined;
    // #4774 — emptying the recipients is allowed only for a schedule that
    // delivers to SharePoint, the rule `createSchedule` already holds; without
    // this an edit could leave a schedule with nowhere to send.
    if (resolved && resolved.length === 0) {
        const current = await runInTenantContext(ctx, (db) =>
            db.reportSchedule.findFirst({
                where: { id: scheduleId, tenantId: ctx.tenantId },
                select: { sharePointDriveId: true },
            }),
        );
        if (current && !current.sharePointDriveId) {
            throw badRequest('A schedule needs at least one recipient or a SharePoint destination');
        }
    }
    await runInTenantContext(ctx, (db) =>
        db.reportSchedule.updateMany({
            where: { id: scheduleId, tenantId: ctx.tenantId },
            data: {
                ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
                // Changing the cadence MUST move the next run with it.
                //
                // It did not, so switching MONTHLY → WEEKLY left the stored
                // `nextRunAt` a month out and the row went on rendering that
                // date — the UI stated a schedule the system was not keeping.
                // `computeNextRun` was already right here in this file.
                //
                // Recomputed from NOW rather than from the old nextRunAt: the
                // user has just re-declared how often they want this, and
                // anchoring to a date chosen under the previous cadence would
                // make the first run of the new one arbitrary.
                ...(patch.cadence
                    ? { cadence: patch.cadence, nextRunAt: computeNextRun(patch.cadence, new Date()) }
                    : {}),
                ...(resolved ? { recipientsJson: resolved as unknown as Prisma.InputJsonValue } : {}),
                ...(patch.format ? { format: patch.format } : {}),
                ...(patch.parameters
                    ? { parametersJson: patch.parameters as unknown as Prisma.InputJsonValue }
                    : {}),
            },
        }),
    );
}

export async function deleteSchedule(ctx: RequestContext, scheduleId: string) {
    assertCanUpdateRisk(ctx);
    await runInTenantContext(ctx, (db) => db.reportSchedule.deleteMany({ where: { id: scheduleId, tenantId: ctx.tenantId } }));
}

export async function listSchedules(ctx: RequestContext) {
    assertCanReadRisk(ctx);
    return runInTenantContext(ctx, (db) => db.reportSchedule.findMany({ where: { tenantId: ctx.tenantId }, orderBy: { createdAt: 'desc' }, take: 200 }));
}
