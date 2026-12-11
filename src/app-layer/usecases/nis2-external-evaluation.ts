/**
 * External NIS2 assessment, step 2: evaluate the evidence (#6288, epic #6286).
 *
 * "Evaluate evidence" starts a run. Before anything is read or queued, the run
 * is refused by name when:
 *
 *   AI is switched off for the workspace, or its plan has no AI (the feature
 *     gate, as risk suggestions and vendor-document extraction use it)
 *   the AI rate limit is reached
 *   the workspace keeps AI inside the deployment (LOCAL_ONLY_RESIDENCY)
 *   nobody has acknowledged sending business data to an external model
 *     (EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED)
 *   no model is configured in production (MODEL_NOT_CONFIGURED)
 *   the assessment holds no readable file (NO_READABLE_FILE)
 *   a run is already queued or running (EVALUATION_IN_PROGRESS)
 *
 * The job asks the first gates again when it starts: a setting changed in
 * between counts. A run left QUEUED or RUNNING with no progress for
 * `EVALUATION_ABANDONED_AFTER_MS` is closed FAILED `ABANDONED` by the next
 * start, so a dead worker never locks an assessment.
 *
 * Every verdict a run writes is a DRAFT (owner decision 3): an assessor
 * confirms or changes it in step 3, and nothing here touches the workspace's
 * own controls, evidence or self-assessments.
 *
 * @module app-layer/usecases/nis2-external-evaluation
 */
import { Prisma } from '@prisma/client';
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertCanRunNis2ExternalAssessment } from '../policies/nis2-external-assessment.policies';
import { logEvent } from '../events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, forbidden, notFound } from '@/lib/errors/types';
import { enforceFeatureGate } from '@/app-layer/ai/risk-assessment/feature-gate';
import { checkRateLimit } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { RESIDENCY_SELECT } from '@/lib/agentic/flue/model-selection';
import { EXTERNAL_AI_ACK_SELECT, acknowledgementFrom, isAcknowledged } from '@/lib/agentic/external-residency-gate';
import { getNis2Evaluator, type VerifiedCitation } from '@/app-layer/ai/nis2-external-evaluation';
import { Nis2GapAssessmentRepository } from '@/app-layer/repositories/Nis2GapAssessmentRepository';
import { enqueue } from '@/app-layer/jobs/queue';
import {
    scoreExternalItems,
    type ExternalReadiness,
    type ReviewDecision,
    type ReviewableVerdict,
} from './nis2-external-review';
import { logger } from '@/lib/observability/logger';

/** A live run with no progress for this long is taken as abandoned. */
export const EVALUATION_ABANDONED_AFTER_MS = 30 * 60_000;
/** Every item of one run: one per gap question. */
export const MAX_ITEMS_PER_RUN = 200;

export type Nis2EvaluationRunStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';

export interface Nis2EvaluationRunView {
    id: string;
    status: Nis2EvaluationRunStatus;
    statusReason: string | null;
    provider: string | null;
    model: string | null;
    domainsTotal: number;
    domainsDone: number;
    filesRead: number;
    passagesSent: number;
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
}

export interface Nis2EvaluationItemView {
    questionId: string;
    domainId: number;
    domainCode: string;
    domainName: Record<string, string>;
    question: Record<string, string>;
    legalBasis: string;
    verdict: 'MET' | 'PARTIAL' | 'NOT_MET' | 'NO_EVIDENCE' | 'NOT_ASSESSED';
    verdictReason: string | null;
    modelVerdict: string | null;
    rationale: string | null;
    gap: string | null;
    remediation: string[];
    citations: VerifiedCitation[];
    citationsDropped: number;
    /** The assessor's review (#6289): null while the verdict is an AI draft. */
    review: {
        decision: ReviewDecision;
        finalVerdict: ReviewableVerdict;
        note: string | null;
        reviewedAt: Date;
        reviewerName: string | null;
    } | null;
    /** The opt-in remediation task made for this gap in this workspace (#6290), if any. */
    gapTask: { id: string; key: string | null } | null;
}

export interface Nis2EvaluationView {
    /** The latest run, whatever its status: what the progress and notices describe. */
    run: Nis2EvaluationRunView | null;
    /**
     * The run the verdicts are from: the latest FINISHED one (COMPLETED or
     * PARTIAL). A later run that failed or is still going does not hide them,
     * and it is the run a review applies to.
     */
    reviewedRunId: string | null;
    items: Nis2EvaluationItemView[];
    /** The score over each question's final verdict (#6289); null with no items. */
    readiness: ExternalReadiness | null;
}

const RUN_SELECT = {
    id: true,
    status: true,
    statusReason: true,
    provider: true,
    model: true,
    domainsTotal: true,
    domainsDone: true,
    filesRead: true,
    passagesSent: true,
    createdAt: true,
    startedAt: true,
    finishedAt: true,
} as const;

export async function startNis2ExternalEvaluation(
    ctx: RequestContext,
    assessmentId: string,
): Promise<Nis2EvaluationRunView> {
    assertCanRunNis2ExternalAssessment(ctx);
    // A refused workspace costs no read: the gate and the quota come first.
    await enforceFeatureGate(ctx, 'risk');
    await checkRateLimit(ctx.tenantId, ctx.userId);

    const run = await runInTenantContext(ctx, async (db) => {
        const assessment = await db.nis2ExternalAssessment.findFirst({
            where: { id: assessmentId, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (!assessment) throw notFound('External assessment not found');

        const settings = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { ...RESIDENCY_SELECT, ...EXTERNAL_AI_ACK_SELECT },
        });
        if (settings?.aiResidency === 'LOCAL_ONLY') {
            throw forbidden(
                'This workspace keeps AI inside the deployment, so its evidence cannot be sent to the evaluation model.',
                { reason: 'LOCAL_ONLY_RESIDENCY' },
            );
        }
        if (!isAcknowledged(acknowledgementFrom(settings))) {
            throw forbidden(
                'An administrator must first acknowledge sending business data to an external AI model (Admin, AI features).',
                { reason: 'EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED' },
            );
        }
        const model = getNis2Evaluator({ residency: settings?.aiResidency ?? null });
        if (!model.ok) {
            throw new ConflictError('No evaluation model is configured in this deployment.', { reason: model.reason });
        }

        const ready = await db.nis2ExternalAssessmentFile.count({
            where: { tenantId: ctx.tenantId, assessmentId, status: 'READY' },
        });
        if (ready === 0) {
            throw badRequest('Add at least one file that has been read before evaluating.', { reason: 'NO_READABLE_FILE' });
        }

        const live = await db.nis2ExternalEvaluationRun.findFirst({
            where: { tenantId: ctx.tenantId, assessmentId, status: { in: ['QUEUED', 'RUNNING'] } },
            select: { id: true, updatedAt: true },
        });
        if (live) {
            if (Date.now() - live.updatedAt.getTime() < EVALUATION_ABANDONED_AFTER_MS) {
                throw new ConflictError('An evaluation of this assessment is already running.', {
                    reason: 'EVALUATION_IN_PROGRESS',
                });
            }
            await db.nis2ExternalEvaluationRun.updateMany({
                where: { id: live.id, tenantId: ctx.tenantId, status: { in: ['QUEUED', 'RUNNING'] } },
                data: { status: 'FAILED', statusReason: 'ABANDONED', finishedAt: new Date() },
            });
        }
        try {
            return await db.nis2ExternalEvaluationRun.create({
                data: { tenantId: ctx.tenantId, assessmentId, requestedById: ctx.userId },
                select: RUN_SELECT,
            });
        } catch (err) {
            // The partial unique index: another start won the race.
            if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
                throw new ConflictError('An evaluation of this assessment is already running.', {
                    reason: 'EVALUATION_IN_PROGRESS',
                });
            }
            throw err;
        }
    });

    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'NIS2_EXTERNAL_EVALUATION_REQUESTED',
            entityType: 'Nis2ExternalEvaluationRun',
            entityId: run.id,
            details: 'External NIS2 assessment evaluation requested',
            detailsJson: { category: 'entity_lifecycle', assessmentId },
        }),
    );

    try {
        await enqueue('nis2-external-evaluate', { tenantId: ctx.tenantId, runId: run.id, requestId: ctx.requestId });
    } catch (err) {
        logger.error('nis2-external: evaluation not enqueued', {
            component: 'nis2-external-evaluation',
            runId: run.id,
            error: err instanceof Error ? err.name : 'unknown',
        });
        await runInTenantContext(ctx, (db) =>
            db.nis2ExternalEvaluationRun.updateMany({
                where: { id: run.id, tenantId: ctx.tenantId, status: 'QUEUED' },
                data: { status: 'FAILED', statusReason: 'ENQUEUE_FAILED', finishedAt: new Date() },
            }),
        );
        return { ...toRunView(run), status: 'FAILED', statusReason: 'ENQUEUE_FAILED' };
    }
    return toRunView(run);
}

function toRunView(row: {
    id: string;
    status: string;
    statusReason: string | null;
    provider: string | null;
    model: string | null;
    domainsTotal: number;
    domainsDone: number;
    filesRead: number;
    passagesSent: number;
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
}): Nis2EvaluationRunView {
    return { ...row, status: row.status as Nis2EvaluationRunStatus };
}

function parseList<T>(json: string | null): T[] {
    if (!json) return [];
    try {
        const value = JSON.parse(json) as unknown;
        return Array.isArray(value) ? (value as T[]) : [];
    } catch {
        return [];
    }
}

/** The marker an external gap's remediation task carries in `metadataJson` (#6290). */
export const NIS2_EXTERNAL_GAP_TASK_SOURCE = 'NIS2_EXTERNAL_GAP';
/** Tasks read to find an assessment's: at most one per question is kept. */
const MAX_GAP_TASKS = 1000;

/**
 * The opt-in tasks already made for an assessment's gaps, by question: the
 * oldest live one per question. Matched on the marker in `metadataJson`,
 * which is not encrypted, so the database filters on it.
 */
async function readGapTasks(
    db: PrismaTx,
    tenantId: string,
    assessmentId: string,
): Promise<Map<string, { id: string; key: string | null }>> {
    const rows = await db.task.findMany({
        where: {
            tenantId,
            deletedAt: null,
            metadataJson: { path: ['assessmentId'], equals: assessmentId },
        },
        select: { id: true, key: true, metadataJson: true },
        orderBy: { createdAt: 'asc' },
        take: MAX_GAP_TASKS,
    });
    const byQuestion = new Map<string, { id: string; key: string | null }>();
    for (const row of rows) {
        const m = row.metadataJson as { source?: unknown; questionId?: unknown } | null;
        if (m?.source !== NIS2_EXTERNAL_GAP_TASK_SOURCE || typeof m.questionId !== 'string') continue;
        if (!byQuestion.has(m.questionId)) byQuestion.set(m.questionId, { id: row.id, key: row.key });
    }
    return byQuestion;
}

/** The assessment's latest evaluation run and its items, in the bank's order. */
export async function getNis2ExternalEvaluation(
    ctx: RequestContext,
    assessmentId: string,
): Promise<Nis2EvaluationView> {
    assertCanRead(ctx);
    return runInTenantContext(ctx, async (db) => {
        const assessment = await db.nis2ExternalAssessment.findFirst({
            where: { id: assessmentId, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (!assessment) throw notFound('External assessment not found');

        const run = await db.nis2ExternalEvaluationRun.findFirst({
            where: { tenantId: ctx.tenantId, assessmentId },
            orderBy: { createdAt: 'desc' },
            select: RUN_SELECT,
        });
        if (!run) return { run: null, reviewedRunId: null, items: [], readiness: null };
        const finished =
            run.status === 'COMPLETED' || run.status === 'PARTIAL'
                ? run
                : await db.nis2ExternalEvaluationRun.findFirst({
                      where: { tenantId: ctx.tenantId, assessmentId, status: { in: ['COMPLETED', 'PARTIAL'] } },
                      orderBy: { createdAt: 'desc' },
                      select: { id: true },
                  });
        if (!finished) return { run: toRunView(run), reviewedRunId: null, items: [], readiness: null };

        const [rows, domains, questions] = await Promise.all([
            db.nis2ExternalEvaluationItem.findMany({
                where: { tenantId: ctx.tenantId, runId: finished.id },
                take: MAX_ITEMS_PER_RUN,
                orderBy: { questionId: 'asc' },
            }),
            Nis2GapAssessmentRepository.listDomains(db),
            Nis2GapAssessmentRepository.listQuestions(db),
        ]);
        const reviewerIds = [...new Set(rows.map((r) => r.reviewedById).filter((id): id is string => !!id))];
        const reviewers =
            reviewerIds.length > 0
                ? await db.user.findMany({
                      where: { id: { in: reviewerIds } },
                      select: { id: true, name: true },
                      take: reviewerIds.length,
                  })
                : [];
        const reviewerName = new Map(reviewers.map((u) => [u.id, u.name]));
        const gapTasks = await readGapTasks(db, ctx.tenantId, assessmentId);
        const domainById = new Map(domains.map((d) => [d.id, d]));
        const order = new Map(questions.map((q, i) => [q.id, i]));
        const questionById = new Map(questions.map((q) => [q.id, q]));
        const items = rows
            .map((r): Nis2EvaluationItemView => {
                const q = questionById.get(r.questionId);
                const d = domainById.get(r.domainId);
                return {
                    questionId: r.questionId,
                    domainId: r.domainId,
                    domainCode: d?.code ?? String(r.domainId),
                    domainName: (d?.name ?? {}) as Record<string, string>,
                    question: (q?.plainText ?? {}) as Record<string, string>,
                    legalBasis: q?.legalBasis ?? '',
                    verdict: r.verdict as Nis2EvaluationItemView['verdict'],
                    verdictReason: r.verdictReason,
                    modelVerdict: r.modelVerdict,
                    rationale: r.rationale,
                    gap: r.gap,
                    remediation: parseList<string>(r.remediation),
                    citations: parseList<VerifiedCitation>(r.citations),
                    citationsDropped: r.citationsDropped,
                    review:
                        r.reviewDecision && r.finalVerdict && r.reviewedAt
                            ? {
                                  decision: r.reviewDecision as ReviewDecision,
                                  finalVerdict: r.finalVerdict as ReviewableVerdict,
                                  note: r.reviewNote,
                                  reviewedAt: r.reviewedAt,
                                  reviewerName: (r.reviewedById && reviewerName.get(r.reviewedById)) || null,
                              }
                            : null,
                    gapTask: gapTasks.get(r.questionId) ?? null,
                };
            })
            .sort((a, b) => (order.get(a.questionId) ?? 0) - (order.get(b.questionId) ?? 0));
        return {
            run: toRunView(run),
            reviewedRunId: finished.id,
            items,
            readiness: rows.length > 0 ? scoreExternalItems(rows, questions, domains) : null,
        };
    });
}
