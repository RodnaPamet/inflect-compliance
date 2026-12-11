/**
 * External NIS2 assessment, step 4: the spreadsheet and the opt-in tasks
 * (#6290, epic #6286).
 *
 * The SPREADSHEET is the deliverable to the client (owner decision,
 * 2026-12-11: "Spreadsheet by default, tasks as opt-in"). Four sheets:
 *
 *   Summary             the score over each question's final verdict, by domain
 *   Assessment          one row per gap question: final verdict, whether an
 *                       assessor confirmed it, the rationale and the sources
 *   Gaps & remediation  the gaps, ranked by the self-assessment's own priority
 *                       formula, with the remediation steps numbered
 *   Evidence index      every file, how reading it went, and which questions
 *                       cite it
 *
 * A source is named by file, page and section, NEVER quoted (owner decision,
 * 2026-12-11: "Source only, no quotes"): the client's own text does not leave
 * in the spreadsheet. The wording follows the exporter's language.
 *
 * The TASKS are opt-in, one per gap, made by an administrator in this
 * workspace and labelled with the assessment. A confirmed verdict only: a
 * task is work somebody will do, so it is not raised on an AI draft. No Risk
 * and no Control is ever created from an external assessment: those registers
 * describe this workspace, and an external assessment describes a client.
 *
 * @module app-layer/usecases/nis2-external-export
 */
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertCanRunNis2ExternalAssessment } from '../policies/nis2-external-assessment.policies';
import { logEvent } from '../events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { Nis2GapAssessmentRepository } from '@/app-layer/repositories/Nis2GapAssessmentRepository';
import { writeXlsx, type XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { reportText, type ReportWording } from '@/lib/pdf/wording';
import {
    NIS2_EXTERNAL_GAP_TASK_SOURCE,
    getNis2ExternalEvaluation,
    type Nis2EvaluationItemView,
} from './nis2-external-evaluation';
import { effectiveVerdict, prioritizedExternalGaps } from './nis2-external-review';
import { createTask } from './task';

/** The final verdicts that make a question a gap. */
const GAP_VERDICTS = new Set(['PARTIAL', 'NOT_MET', 'NO_EVIDENCE']);
/** Files an assessment lists: far above any real engagement, bounded all the same. */
const MAX_FILES = 500;
/** Days to a task's due date, by the gap's priority tier. */
const DUE_DAYS: Record<string, number> = { URGENT: 7, HIGH: 30, MEDIUM: 60, LOW: 90 };
const TASK_PRIORITY: Record<string, string> = { URGENT: 'P0', HIGH: 'P1', MEDIUM: 'P2', LOW: 'P3' };
const TASK_TITLE_MAX = 200;

type Locale = ReportWording['locale'];

function localized(value: Record<string, string> | null | undefined, locale: Locale): string {
    if (!value) return '';
    return value[locale] ?? value.en ?? Object.values(value)[0] ?? '';
}

/** The verdict that counts, from the view: the assessor's where there is one. */
function finalVerdictOf(item: Nis2EvaluationItemView): string {
    return effectiveVerdict({ verdict: item.verdict, finalVerdict: item.review?.finalVerdict ?? null });
}

/** "file.pdf, p. 3, Policy > Access": where a verdict's evidence is, no words of it. */
function sourceLine(
    w: ReportWording,
    c: { fileName: string; page: number | null; sectionPath: string | null },
): string {
    const parts = [c.fileName];
    if (c.page != null) parts.push(w.t('nis2External.page', { page: c.page }));
    if (c.sectionPath) parts.push(c.sectionPath);
    return parts.join(', ');
}

function slug(value: string): string {
    const s = value
        .normalize('NFKD')
        .replace(/[^\w\s-]/g, '')
        .trim()
        .replace(/\s+/g, '-')
        .toLowerCase()
        .slice(0, 60);
    return s || 'assessment';
}

export interface Nis2ExternalExport {
    filename: string;
    bytes: Uint8Array;
}

/**
 * The assessment as a workbook. Refused while there is no finished run: a
 * spreadsheet of nothing would read as a clean bill.
 */
export async function exportNis2ExternalAssessment(
    ctx: RequestContext,
    assessmentId: string,
    w: ReportWording,
): Promise<Nis2ExternalExport> {
    assertCanRead(ctx);
    const evaluation = await getNis2ExternalEvaluation(ctx, assessmentId);
    if (!evaluation.reviewedRunId || evaluation.items.length === 0 || !evaluation.readiness) {
        throw new ConflictError('This assessment has no finished evaluation to export.', {
            reason: 'NO_FINISHED_EVALUATION',
        });
    }
    const { assessment, files, questions, domains } = await runInTenantContext(ctx, async (db) => {
        const [assessment, files, questions, domains] = await Promise.all([
            db.nis2ExternalAssessment.findFirst({
                where: { id: assessmentId, tenantId: ctx.tenantId },
                select: { id: true, title: true },
            }),
            db.nis2ExternalAssessmentFile.findMany({
                where: { tenantId: ctx.tenantId, assessmentId },
                select: { id: true, originalName: true, status: true, statusReason: true, chunkCount: true },
                orderBy: { createdAt: 'asc' },
                take: MAX_FILES,
            }),
            Nis2GapAssessmentRepository.listQuestions(db),
            Nis2GapAssessmentRepository.listDomains(db),
        ]);
        return { assessment, files, questions, domains };
    });
    if (!assessment) throw notFound('External assessment not found');

    const { t, locale } = w;
    const items = evaluation.items;
    const readiness = evaluation.readiness;
    const questionById = new Map(questions.map((q) => [q.id, q]));
    const verdictLabel = (v: string) => t(`nis2External.verdict.${v}`);
    const statusLabel = (item: Nis2EvaluationItemView) =>
        item.review
            ? t(item.review.decision === 'OVERRIDDEN' ? 'nis2External.reviewOverridden' : 'nis2External.reviewConfirmed')
            : t('nis2External.reviewDraft');
    const criticalityLabel = (c: string | undefined) => (c ? t(`nis2External.criticality.${c}`) : '');
    const questionText = (item: Nis2EvaluationItemView) => reportText(w, localized(item.question, locale));
    const domainText = (item: Nis2EvaluationItemView) =>
        `${item.domainCode} ${reportText(w, localized(item.domainName, locale))}`.trim();

    // ── Summary ─────────────────────────────────────────────────────
    const summaryRows: Array<Array<string | number>> = [
        [t('nis2External.assessment'), assessment.title],
        [t('nis2External.overall'), readiness.overall],
        [t('nis2External.scoreStatus'), t(readiness.provisional ? 'nis2External.provisional' : 'nis2External.final')],
        [t('nis2External.questionsScored'), t('nis2External.ofTotal', { count: readiness.answered, total: readiness.total })],
        [t('nis2External.questionsConfirmed'), t('nis2External.ofTotal', { count: readiness.confirmed, total: readiness.answered })],
        [t('nis2External.gapCount'), readiness.gapCount],
        [t('nis2External.fineExposureGaps'), readiness.fineExposureGaps],
        [t('nis2External.filesRead'), files.filter((f) => f.status === 'READY').length],
        [],
        [t('nis2External.domain'), t('nis2External.score')],
    ];
    const domainById = new Map(domains.map((d) => [d.id, d]));
    for (const d of readiness.byDomain) {
        const name = domainById.get(d.domainId)?.name as Record<string, string> | undefined;
        summaryRows.push([`${d.code} ${reportText(w, localized(name, locale))}`.trim(), d.score]);
    }

    // ── Assessment ──────────────────────────────────────────────────
    const assessmentRows = items.map((item) => {
        const q = questionById.get(item.questionId);
        const final = finalVerdictOf(item);
        return [
            domainText(item),
            item.questionId,
            questionText(item),
            item.legalBasis,
            criticalityLabel(q?.criticality),
            verdictLabel(final),
            statusLabel(item),
            item.review && item.review.finalVerdict !== item.verdict ? verdictLabel(item.verdict) : '',
            item.rationale ?? '',
            GAP_VERDICTS.has(final) ? item.gap ?? '' : '',
            item.review?.note ?? '',
            item.citations.map((c) => sourceLine(w, c)).join('\n'),
        ];
    });

    // ── Gaps & remediation ──────────────────────────────────────────
    const itemById = new Map(items.map((i) => [i.questionId, i]));
    const ranked = prioritizedExternalGaps(
        items.map((i) => ({ questionId: i.questionId, verdict: i.verdict, finalVerdict: i.review?.finalVerdict ?? null })),
        questions,
        domains,
    );
    const gapRows = ranked
        .map((rank, index) => {
            const item = itemById.get(rank.questionId);
            if (!item) return null;
            const q = questionById.get(rank.questionId);
            return [
                index + 1,
                t(`nis2External.tier.${rank.priorityTier}`),
                domainText(item),
                item.questionId,
                questionText(item),
                item.legalBasis,
                verdictLabel(finalVerdictOf(item)),
                statusLabel(item),
                q?.fineExposure ? t('nis2External.yes') : t('nis2External.no'),
                item.gap ?? '',
                item.remediation.map((step, i) => `${i + 1}. ${step}`).join('\n'),
            ];
        })
        .filter((row): row is NonNullable<typeof row> => row !== null);

    // ── Evidence index ──────────────────────────────────────────────
    const citedBy = new Map<string, { questions: Set<string>; count: number }>();
    for (const item of items) {
        for (const c of item.citations) {
            const entry = citedBy.get(c.fileId) ?? { questions: new Set<string>(), count: 0 };
            entry.questions.add(item.questionId);
            entry.count += 1;
            citedBy.set(c.fileId, entry);
        }
    }
    const evidenceRows = files.map((f) => {
        const cited = citedBy.get(f.id);
        return [
            f.originalName,
            t(`nis2External.fileStatus.${f.status}`),
            f.statusReason ?? '',
            f.chunkCount,
            cited ? [...cited.questions].join(', ') : '',
            cited?.count ?? 0,
        ];
    });

    const sheets: XlsxSheet[] = [
        {
            name: t('nis2External.sheetSummary'),
            columns: [{ header: t('nis2External.measure'), width: 40 }, { header: t('nis2External.value'), width: 50, wrap: true }],
            rows: summaryRows,
        },
        {
            name: t('nis2External.sheetAssessment'),
            columns: [
                { header: t('nis2External.domain'), width: 28, wrap: true },
                { header: t('nis2External.questionId'), width: 12 },
                { header: t('nis2External.question'), width: 50, wrap: true },
                { header: t('nis2External.legalBasis'), width: 18, wrap: true },
                { header: t('nis2External.criticalityHeader'), width: 12 },
                { header: t('nis2External.finalVerdict'), width: 16 },
                { header: t('nis2External.reviewStatus'), width: 18 },
                { header: t('nis2External.draftVerdict'), width: 16 },
                { header: t('nis2External.rationale'), width: 60, wrap: true },
                { header: t('nis2External.gap'), width: 50, wrap: true },
                { header: t('nis2External.assessorNote'), width: 40, wrap: true },
                { header: t('nis2External.sources'), width: 50, wrap: true },
            ],
            rows: assessmentRows,
        },
        {
            name: t('nis2External.sheetGaps'),
            columns: [
                { header: t('nis2External.rank'), width: 6 },
                { header: t('nis2External.priority'), width: 12 },
                { header: t('nis2External.domain'), width: 28, wrap: true },
                { header: t('nis2External.questionId'), width: 12 },
                { header: t('nis2External.question'), width: 50, wrap: true },
                { header: t('nis2External.legalBasis'), width: 18, wrap: true },
                { header: t('nis2External.finalVerdict'), width: 16 },
                { header: t('nis2External.reviewStatus'), width: 18 },
                { header: t('nis2External.fineExposure'), width: 12 },
                { header: t('nis2External.gap'), width: 50, wrap: true },
                { header: t('nis2External.remediation'), width: 70, wrap: true },
            ],
            rows: gapRows,
        },
        {
            name: t('nis2External.sheetEvidence'),
            columns: [
                { header: t('nis2External.file'), width: 40, wrap: true },
                { header: t('nis2External.fileStatusHeader'), width: 14 },
                { header: t('nis2External.fileStatusReason'), width: 24 },
                { header: t('nis2External.passages'), width: 10 },
                { header: t('nis2External.citedBy'), width: 40, wrap: true },
                { header: t('nis2External.citations'), width: 10 },
            ],
            rows: evidenceRows,
        },
    ];

    const bytes = await writeXlsx(sheets);
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'NIS2_EXTERNAL_ASSESSMENT_EXPORTED',
            entityType: 'Nis2ExternalAssessment',
            entityId: assessmentId,
            details: 'Exported the external NIS2 assessment as a spreadsheet',
            detailsJson: {
                category: 'data_lifecycle',
                operation: 'exported',
                model: 'Nis2ExternalEvaluationItem',
                recordCount: items.length,
            },
            metadata: { runId: evaluation.reviewedRunId, gaps: gapRows.length, provisional: readiness.provisional },
        }),
    );
    return { filename: `nis2-external-${slug(assessment.title)}.xlsx`, bytes };
}

// ─── Opt-in tasks ────────────────────────────────────────────────────

export interface Nis2ExternalGapTaskResult {
    taskId: string;
    key: string | null;
    /** False when a task for this gap already existed: nothing was made. */
    created: boolean;
}

/**
 * Make one task in this workspace for one confirmed gap of the assessment.
 * Idempotent: a second request returns the task the first made.
 */
export async function createNis2ExternalGapTask(
    ctx: RequestContext,
    assessmentId: string,
    questionId: string,
): Promise<Nis2ExternalGapTaskResult> {
    assertCanRunNis2ExternalAssessment(ctx);
    const evaluation = await getNis2ExternalEvaluation(ctx, assessmentId);
    const item = evaluation.items.find((i) => i.questionId === questionId);
    if (!evaluation.reviewedRunId || !item) {
        throw notFound('This question has no verdict in the assessment.');
    }
    if (!item.review) {
        throw new ConflictError('Confirm the verdict before making a task for it.', {
            reason: 'VERDICT_NOT_CONFIRMED',
        });
    }
    if (!GAP_VERDICTS.has(item.review.finalVerdict)) {
        throw new ConflictError('Only a gap can have a remediation task.', { reason: 'NOT_A_GAP' });
    }
    if (item.gapTask) return { taskId: item.gapTask.id, key: item.gapTask.key, created: false };

    const { title: assessmentTitle, questions, domains } = await runInTenantContext(ctx, async (db) => {
        const [assessment, questions, domains] = await Promise.all([
            db.nis2ExternalAssessment.findFirst({
                where: { id: assessmentId, tenantId: ctx.tenantId },
                select: { title: true },
            }),
            Nis2GapAssessmentRepository.listQuestions(db),
            Nis2GapAssessmentRepository.listDomains(db),
        ]);
        if (!assessment) throw notFound('External assessment not found');
        return { title: assessment.title, questions, domains };
    });
    const rank = prioritizedExternalGaps(
        evaluation.items.map((i) => ({ questionId: i.questionId, verdict: i.verdict, finalVerdict: i.review?.finalVerdict ?? null })),
        questions,
        domains,
    ).find((r) => r.questionId === questionId);
    const q = questions.find((x) => x.id === questionId);
    const question = localized(item.question, 'en');
    const title = `Remediate (${assessmentTitle}): ${question}`.slice(0, TASK_TITLE_MAX);
    const description = [
        `External NIS2 assessment "${assessmentTitle}", question ${questionId} (${item.legalBasis}).`,
        item.gap ? `Gap: ${item.gap}` : null,
        item.remediation.length
            ? `Remediation:\n${item.remediation.map((step, i) => `${i + 1}. ${step}`).join('\n')}`
            : null,
    ]
        .filter(Boolean)
        .join('\n\n');
    const tier = rank?.priorityTier ?? 'MEDIUM';
    const task = await createTask(ctx, {
        title,
        description,
        type: 'CONTROL_GAP',
        severity: q?.criticality ?? 'MEDIUM',
        priority: TASK_PRIORITY[tier] ?? 'P2',
        source: 'AUDIT',
        dueAt: new Date(Date.now() + (DUE_DAYS[tier] ?? 60) * 24 * 60 * 60 * 1000).toISOString(),
        metadataJson: {
            source: NIS2_EXTERNAL_GAP_TASK_SOURCE,
            assessmentId,
            questionId,
            legalBasis: item.legalBasis,
        },
    });
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'NIS2_EXTERNAL_GAP_TASK_CREATED',
            entityType: 'Nis2ExternalAssessment',
            entityId: assessmentId,
            details: `Made task ${task.key} for gap ${questionId} of an external NIS2 assessment`,
            detailsJson: { category: 'custom', questionId, taskId: task.id, priorityTier: tier },
        }),
    );
    return { taskId: task.id, key: task.key, created: true };
}
