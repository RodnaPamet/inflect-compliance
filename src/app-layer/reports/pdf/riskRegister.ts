/**
 * Risk Register PDF Generator
 *
 * Produces a branded risk register export with:
 *   Cover page → Metadata page → Summary metrics → Risk table with totals
 */
import crypto from 'crypto';
import type { RequestContext } from '@/app-layer/types';
import { getReports } from '@/app-layer/usecases/report';
import { getRiskMatrixConfig } from '@/app-layer/usecases/risk-matrix-config';
import { resolveBandForScore } from '@/lib/risk-matrix/scoring';
import { createPdfDocument } from '@/lib/pdf/pdfKitFactory';
import { addCoverPage, addMetadataPage, applyHeadersAndFooters } from '@/lib/pdf/layout';
import { renderTable, autoColumnWidths } from '@/lib/pdf/table';
import { addSectionTitle, addSummaryMetrics, addSpacer } from '@/lib/pdf/sections';
import type { ReportMeta, TableColumn, WatermarkMode, DataSourceNote } from '@/lib/pdf/types';
import prisma from '@/lib/prisma';
import { reportText, reportWording, type ReportWording } from '@/lib/pdf/wording';
import type { Locale } from '@/lib/locale-constants';

export async function generateRiskRegisterPdf(
    ctx: RequestContext,
    options?: { watermark?: WatermarkMode; locale?: Locale },
): Promise<PDFKit.PDFDocument> {
    // The exporter's language (#5996, owner decision 2026-11-28).
    const w = await reportWording(options?.locale);
    const { t } = w;
    // ─── Fetch data ───
    const data = await getReports(ctx);
    const risks = data.riskRegister;

    const tenant = await prisma.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { name: true },
    });

    // ─── Compute summary stats ───
    // RQ2-10 — severity buckets come from the TENANT'S OWN matrix
    // bands (the same resolveBandForScore the UI uses), not a second
    // hardcoded ≥15/8–14/<8 threshold set that silently disagreed
    // with the configured matrix the moment a tenant customised it.
    const matrix = await getRiskMatrixConfig(ctx);
    const totalRisks = risks.length;
    const bandCounts = matrix.bands.map((band) => ({
        band,
        count: risks.filter(
            (r) => resolveBandForScore(r.score, matrix.bands).name === band.name,
        ).length,
    }));
    const untreated = risks.filter(r => !r.treatmentDecision).length;

    // ─── Content hash ───
    const dataHash = crypto.createHash('sha256')
        .update(JSON.stringify({
            count: totalRisks,
            bands: bandCounts.map((b) => ({ name: b.band.name, count: b.count })),
        }))
        .digest('hex');

    // ─── Meta ───
    const meta: ReportMeta = {
        wording: w,
        tenantName: tenant?.name || t('layout.tenantFallback'),
        reportTitle: t('riskRegister.title'),
        reportSubtitle: t('riskRegister.subtitle', { count: totalRisks }),
        generatedAt: new Date().toISOString(),
        watermark: options?.watermark || 'NONE',
        contentHash: dataHash,
    };

    const dataSources: DataSourceNote[] = [
        { source: t('riskRegister.sourceRegister'), description: t('riskRegister.sourceRegisterDescription') },
        { source: t('riskRegister.sourceMappings'), description: t('riskRegister.sourceMappingsDescription') },
    ];

    // ─── Build PDF ───
    const doc = createPdfDocument(meta);

    // Cover
    addCoverPage(doc, meta);

    // Metadata page
    addMetadataPage(doc, meta, dataSources);

    // Content
    doc.addPage();

    // Summary
    addSectionTitle(doc, t('riskRegister.summary'));
    addSummaryMetrics(doc, [
        { label: t('riskRegister.totalRisks'), value: totalRisks },
        // Tenant-band buckets, severity-descending (bands are stored
        // ascending by score range).
        ...[...bandCounts].reverse().map((b) => ({
            label: t('riskRegister.band', { name: b.band.name, min: b.band.minScore, max: b.band.maxScore }),
            value: b.count,
        })),
        { label: t('riskRegister.untreated'), value: untreated },
    ]);

    addSpacer(doc);

    // Risk table — deterministic order by score desc, then title
    addSectionTitle(doc, t('riskRegister.title'));

    const sortedRisks = [...risks].sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.title.localeCompare(b.title);
    });

    const widths = autoColumnWidths([2.5, 1.5, 0.8, 0.8, 1.2, 1.5, 2]);
    const columns: TableColumn[] = [
        { key: 'title', header: t('riskRegister.colRisk'), width: widths[0] },
        { key: 'threat', header: t('riskRegister.colThreat'), width: widths[1] },
        { key: 'lxi', header: t('riskRegister.colLxI'), width: widths[2], align: 'center' },
        { key: 'score', header: t('riskRegister.colScore'), width: widths[3], align: 'center' },
        { key: 'treatment', header: t('riskRegister.colTreatment'), width: widths[4] },
        { key: 'owner', header: t('riskRegister.colOwner'), width: widths[5] },
        { key: 'controls', header: t('riskRegister.colControls'), width: widths[6] },
    ];

    const none = t('layout.none');
    const rows = sortedRisks.map(r => ({
        title: reportText(w, r.title),
        threat: r.threat || none,
        lxi: `${r.likelihood}×${r.impact}`,
        score: String(r.score),
        treatment: treatmentLabel(w, r.treatmentDecision),
        owner: r.hasOwner ? r.owner : t('riskRegister.unassigned'),
        controls: r.controlRefs.length > 0
            ? r.controlRefs.map((c) => (c.code ? `${c.code} ${reportText(w, c.name)}` : reportText(w, c.name))).join(', ')
            : none,
    }));

    const avgScore = totalRisks > 0 ? (risks.reduce((s, r) => s + r.score, 0) / totalRisks).toFixed(1) : '0';

    renderTable(doc, columns, rows, undefined, {
        values: {
            title: t('riskRegister.totalCount', { count: totalRisks }),
            threat: '',
            lxi: '',
            score: t('riskRegister.average', { average: avgScore }),
            treatment: t('riskRegister.untreatedCount', { count: untreated }),
            owner: '',
            controls: '',
        },
    });

    // Apply headers/footers/watermarks
    applyHeadersAndFooters(doc, meta);

    return doc;
}

/** The worded decisions; any other stored value is printed as stored. */
const TREATMENT_DECISIONS: ReadonlySet<string> = new Set(['TREAT', 'TOLERATE', 'TRANSFER', 'AVOID']);

function treatmentLabel(w: ReportWording, decision: string | null): string {
    if (!decision) return w.t('treatment.none');
    return TREATMENT_DECISIONS.has(decision) ? w.t(`treatment.${decision}`) : decision;
}
