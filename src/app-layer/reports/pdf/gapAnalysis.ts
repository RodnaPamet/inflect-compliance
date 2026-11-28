/**
 * Gap Analysis PDF Generator
 *
 * PR-U — computed off the readiness spine (`generateReadinessReport`), the SAME
 * payload the on-screen readiness view uses, so "gap" here means exactly what the
 * hub shows: the UNMAPPED requirements (the "Gap analysis — N unmapped" card) plus
 * the MAPPED-BUT-NOT-IMPLEMENTED count (the "Gaps" KPI). It no longer runs the
 * old SoA checks (a fourth, broader Annex-A-shaped definition), so a non-ISO gap
 * report is free of ISO Annex-A concepts.
 *
 *   Cover page → Metadata page → Summary → Unmapped requirements
 */
import crypto from 'crypto';
import type { RequestContext } from '@/app-layer/types';
import { generateReadinessReport } from '@/app-layer/usecases/framework/coverage';
import { resolveInstalledFrameworkKey } from '@/app-layer/usecases/soa';
import { gapAnalysisLabels } from './report-labels';
import { reportText, reportWording } from '@/lib/pdf/wording';
import type { Locale } from '@/lib/locale-constants';
import { createPdfDocument } from '@/lib/pdf/pdfKitFactory';
import { addCoverPage, addMetadataPage, applyHeadersAndFooters } from '@/lib/pdf/layout';
import { renderTable, autoColumnWidths } from '@/lib/pdf/table';
import { addSectionTitle, addSummaryMetrics, addSpacer, addParagraph } from '@/lib/pdf/sections';
import type { ReportMeta, TableColumn, WatermarkMode, DataSourceNote } from '@/lib/pdf/types';
import prisma from '@/lib/prisma';

export async function generateGapAnalysisPdf(
    ctx: RequestContext,
    options?: { watermark?: WatermarkMode; framework?: string; locale?: Locale },
): Promise<PDFKit.PDFDocument> {
    // The exporter's language (#5996, owner decision 2026-11-28).
    const w = await reportWording(options?.locale);
    const { t } = w;
    // ─── Fetch data — the readiness spine (same payload the view renders) ───
    const frameworkKey = options?.framework && options.framework.length > 0
        ? options.framework
        : await resolveInstalledFrameworkKey(ctx);
    const report = await generateReadinessReport(ctx, frameworkKey);
    const s = report.summary;

    // "Gap" = the two on-screen populations: no-mapping (unmapped) + mapped-not-
    // implemented (gapRequirements). One consistent meaning across screen + export.
    const unmappedCount = report.coverage.unmapped;
    const totalGaps = unmappedCount + s.gapRequirements;

    const tenant = await prisma.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { name: true },
    });

    // ─── Content hash ───
    const dataHash = crypto.createHash('sha256')
        .update(JSON.stringify({ framework: report.framework.key, unmapped: unmappedCount, gaps: s.gapRequirements }))
        .digest('hex');

    const frameworkName = report.framework.version
        ? `${reportText(w, report.framework.name)} ${report.framework.version}`
        : reportText(w, report.framework.name);

    // ─── Framework-derived labels (PR-H) — SoA/Annex-A wording gated on the ISO family ───
    const labels = gapAnalysisLabels(
        { frameworkName, hasStatementOfApplicability: report.hasStatementOfApplicability, requirementCount: s.totalRequirements },
        totalGaps,
        w,
    );
    const requirementsPhrase = labels.requirementsPhrase;

    // ─── Meta ───
    const meta: ReportMeta = {
        wording: w,
        tenantName: tenant?.name || t('layout.tenantFallback'),
        reportTitle: t('readiness.gapTitle'),
        reportSubtitle: labels.reportSubtitle,
        generatedAt: report.generatedAt,
        framework: report.framework.key,
        watermark: options?.watermark || 'NONE',
        contentHash: dataHash,
    };

    const dataSources: DataSourceNote[] = [
        { source: t('readiness.sourceCoverage'), description: t('readiness.sourceCoverageDescription', { requirements: requirementsPhrase }) },
        { source: t('readiness.sourceMappings'), description: t('readiness.sourceMappingsDescription') },
        { source: t('readiness.sourceImplementation'), description: t('readiness.sourceImplementationDescription') },
    ];

    // ─── Build PDF ───
    const doc = createPdfDocument(meta);
    addCoverPage(doc, meta);
    addMetadataPage(doc, meta, dataSources);
    doc.addPage();

    // Summary — the same populations the hub tiles show.
    addSectionTitle(doc, t('readiness.analysisSummary'));
    addSummaryMetrics(doc, [
        { label: t('readiness.totalRequirements'), value: s.totalRequirements },
        { label: t('readiness.unmapped'), value: unmappedCount },
        { label: t('readiness.mappedNotImplemented'), value: s.gapRequirements },
        { label: t('readiness.excepted'), value: s.exceptedRequirements },
        { label: t('readiness.coverage'), value: `${s.coveragePercent}%` },
    ]);

    addSpacer(doc);

    // THE SAME CLAIM AS THE AUDIT-READINESS PDF, AND IT MUST BE GATED THE SAME
    // WAY. `labels.noGapsParagraph` reads "...are fully mapped, justified, and
    // have associated evidence. The SoA is audit-ready." — an assertion about
    // EVIDENCE — while this branch tested only `totalGaps === 0`
    // (unmapped + gapRequirements). A tenant with every requirement mapped and
    // implemented and not one approved piece of evidence got it.
    //
    // Left unfixed, the two auditor-facing exports would have contradicted
    // each other for the same tenant on the same day, now that #2618 gates the
    // readiness PDF on evidence: one saying 51 controls lack evidence, the
    // other saying the SoA is audit-ready. `allImplemented` mirrors that PDF
    // exactly, including why gapRequirements === 0 is not enough — excepted
    // and not-applicable requirements increment neither counter.
    const allImplemented =
        s.totalRequirements > 0 && s.implementedRequirements === s.totalRequirements;
    if (totalGaps === 0 && allImplemented && s.missingEvidenceCount === 0) {
        addParagraph(doc, labels.noGapsParagraph);
    } else if (totalGaps === 0) {
        // No unmapped and nothing awaiting implementation, but the claim above
        // would still be false. Say which half is missing.
        const parts: string[] = [];
        if (!allImplemented) {
            parts.push(t('readiness.partImplemented', { implemented: s.implementedRequirements, total: s.totalRequirements }));
            if (s.exceptedRequirements > 0) parts.push(t('readiness.partExcepted', { count: s.exceptedRequirements }));
        }
        if (s.missingEvidenceCount > 0) parts.push(t('readiness.partMissingEvidence', { count: s.missingEvidenceCount }));
        addParagraph(doc, t('readiness.notYetReady', { parts: parts.join('; ') }));
    } else {
        addParagraph(doc, t('readiness.gapsToClose', { total: totalGaps, unmapped: unmappedCount, gaps: s.gapRequirements }));
    }

    addSpacer(doc);

    // Unmapped requirements — the "Gap analysis — N unmapped" card population.
    if (report.unmappedRequirements.length > 0) {
        addSectionTitle(doc, t('readiness.unmappedTitle', { count: report.unmappedRequirements.length }));
        const widths = autoColumnWidths([1.2, 4, 2]);
        const columns: TableColumn[] = [
            { key: 'code', header: t('readiness.colCode'), width: widths[0] },
            { key: 'title', header: t('readiness.colRequirement'), width: widths[1] },
            { key: 'section', header: t('readiness.colSection'), width: widths[2] },
        ];
        renderTable(doc, columns, [...report.unmappedRequirements]
            .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
            .map((r) => ({ code: r.code, title: reportText(w, r.title), section: reportText(w, r.section) || t('layout.none') })));
    } else {
        addSectionTitle(doc, t('readiness.noUnmappedTitle'));
        addParagraph(doc, t('readiness.everyMapped', { requirements: requirementsPhrase }));
    }

    applyHeadersAndFooters(doc, meta);
    return doc;
}
