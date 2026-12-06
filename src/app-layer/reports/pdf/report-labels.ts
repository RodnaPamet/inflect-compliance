/**
 * PR-H — framework-derived labels for the export artifacts.
 *
 * Every user-facing string in the Audit Readiness / Gap Analysis PDFs derives
 * from the RESOLVED framework, never an ISO literal. "Annex A" / "Statement of
 * Applicability" wording is gated behind the ISO family — a SOC 2 / NIS2 report
 * reads "Coverage & Readiness" / "Requirements" so the auditor deliverable
 * names its real framework.
 *
 * Pure + exported so it can be unit-tested directly (PDF text extraction is
 * environment-fragile; the label logic is not). Worded in the report's
 * language (#5996); the English catalogue reads exactly as these did.
 */
import type { ReportWording } from '@/lib/pdf/wording';

export interface FrameworkLabelInput {
    /** Version-qualified display name, e.g. "ISO 27001:2022" or "SOC 2". */
    frameworkName: string;
    /** ISO-27001 family — gates the Annex-A / SoA wording. */
    hasStatementOfApplicability: boolean;
    /** Total requirement/control count for the "All N …" data-source note. */
    requirementCount: number;
}

export interface AuditReadinessLabels {
    reportSubtitle: string;
    /** Section heading — "Statement of Applicability" (ISO) or "Coverage & Readiness". */
    applicabilitySection: string;
    dataSourceDescription: string;
    /** The requirements/SoA table heading. */
    tableSectionTitle: string;
}

export function auditReadinessLabels(fw: FrameworkLabelInput, w: ReportWording): AuditReadinessLabels {
    const { t } = w;
    const section = t(fw.hasStatementOfApplicability ? 'framework.soa' : 'framework.coverageReadiness');
    return {
        reportSubtitle: t('framework.subtitle', { section, framework: fw.frameworkName }),
        applicabilitySection: section,
        dataSourceDescription: fw.hasStatementOfApplicability
            ? t('framework.soaDataSource', { count: fw.requirementCount })
            : t('framework.requirementsDataSource', { count: fw.requirementCount, framework: fw.frameworkName }),
        tableSectionTitle: t(fw.hasStatementOfApplicability ? 'framework.soa' : 'framework.requirements'),
    };
}

export interface GapAnalysisLabels {
    reportSubtitle: string;
    dataSourceDescription: string;
    /** Prose phrase for "requirements" — "<fw> Annex A requirements" (ISO) or "<fw> requirements". */
    requirementsPhrase: string;
    noGapsParagraph: string;
}

export function gapAnalysisLabels(
    fw: FrameworkLabelInput,
    gapCount: number,
    w: ReportWording,
): GapAnalysisLabels {
    const { t } = w;
    const requirementsPhrase = fw.hasStatementOfApplicability
        ? t('framework.annexRequirements', { framework: fw.frameworkName })
        : t('framework.frameworkRequirements', { framework: fw.frameworkName });
    return {
        reportSubtitle: t('framework.gapSubtitle', { framework: fw.frameworkName, count: gapCount }),
        dataSourceDescription: t('framework.gapDataSource', { requirements: requirementsPhrase }),
        requirementsPhrase,
        noGapsParagraph: fw.hasStatementOfApplicability
            ? t('framework.soaNoGaps')
            : t('framework.frameworkNoGaps', { framework: fw.frameworkName }),
    };
}
