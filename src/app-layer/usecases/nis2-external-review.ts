/**
 * External NIS2 assessment, step 3: the assessor's review (#6289, epic #6286).
 *
 * The evaluation (step 2) drafts a verdict per gap question. Here an
 * administrator ACCEPTS the draft or OVERRIDES it with another verdict and a
 * note (owner decision 3, 2026-12-10). The draft itself is never changed:
 * the review sits beside it, so every row can say whether it is AI-drafted or
 * assessor-confirmed, and what the model said.
 *
 * The score is the self-assessment's own (`scoreNis2Assessment`), over each
 * question's FINAL verdict — the assessor's where there is one, else the
 * draft (owner decisions, 2026-12-10, on #6289):
 *
 *   MET → YES · PARTIAL → PARTIALLY · NOT_MET and NO_EVIDENCE → NO
 *   NOT_ASSESSED → unscored
 *
 * NO_EVIDENCE counts as not met: an external assessor cannot credit what the
 * evidence does not show. Until every scored question is confirmed the score
 * is PROVISIONAL, and says so.
 *
 * External runs assess a CLIENT, so they are listed in the self-assessment
 * history labelled "External" and never feed the workspace's own readiness
 * score, trend or findings (`listNis2ExternalHistory`).
 *
 * @module app-layer/usecases/nis2-external-review
 */
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertCanRunNis2ExternalAssessment } from '../policies/nis2-external-assessment.policies';
import { logEvent } from '../events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { Nis2GapAssessmentRepository } from '@/app-layer/repositories/Nis2GapAssessmentRepository';
import {
    scoreNis2Assessment,
    type Bilingual,
    type Nis2Answer,
    type ScoringDomain,
    type ScoringQuestion,
} from './nis2-readiness';

export const REVIEWABLE_VERDICTS = ['MET', 'PARTIAL', 'NOT_MET', 'NO_EVIDENCE'] as const;
export type ReviewableVerdict = (typeof REVIEWABLE_VERDICTS)[number];
export type ReviewDecision = 'ACCEPTED' | 'OVERRIDDEN';

/** A note is a sentence or a paragraph, not a document. */
export const REVIEW_NOTE_MAX = 2000;
/** The assessments the history lists: the self-assessment history's own bound. */
const HISTORY_ASSESSMENTS = 50;
/** Items read for the history: one per question of each listed run. */
const HISTORY_ITEMS_MAX = HISTORY_ASSESSMENTS * 200;

const VERDICT_ANSWER: Record<string, Nis2Answer | null> = {
    MET: 'YES',
    PARTIAL: 'PARTIALLY',
    NOT_MET: 'NO',
    NO_EVIDENCE: 'NO',
    NOT_ASSESSED: null,
};

/** The verdict that counts: the assessor's where there is one, else the draft. */
export function effectiveVerdict(item: { verdict: string; finalVerdict: string | null }): string {
    return item.finalVerdict ?? item.verdict;
}

/** Each scored question's answer, for `scoreNis2Assessment`. */
export function externalAnswers(
    items: ReadonlyArray<{ questionId: string; verdict: string; finalVerdict: string | null }>,
): Record<string, Nis2Answer> {
    const answers: Record<string, Nis2Answer> = {};
    for (const item of items) {
        const answer = VERDICT_ANSWER[effectiveVerdict(item)];
        if (answer) answers[item.questionId] = answer;
    }
    return answers;
}

export interface ExternalReadiness {
    overall: number;
    byDomain: Array<{ domainId: number; code: string; score: number; answered: number; total: number }>;
    gapCount: number;
    fineExposureGaps: number;
    /** Questions scored (every verdict but NOT_ASSESSED). */
    answered: number;
    total: number;
    /** Scored questions an assessor has confirmed. */
    confirmed: number;
    /** True while any scored question is still an AI draft. */
    provisional: boolean;
}

type QuestionRow = {
    id: string;
    domainId: number;
    criticality: string;
    consequence: string;
    fineExposure: boolean;
    timeToFix: string;
    legalBasis: string;
    plainText: unknown;
};
type DomainRow = { id: number; code: string; name: unknown };

function scoreExternal(
    items: ReadonlyArray<{ questionId: string; verdict: string; finalVerdict: string | null }>,
    questions: readonly QuestionRow[],
    domains: readonly DomainRow[],
) {
    const sq: ScoringQuestion[] = questions.map((q) => ({
        id: q.id,
        domainId: q.domainId,
        criticality: q.criticality,
        consequence: q.consequence,
        fineExposure: q.fineExposure,
        timeToFix: q.timeToFix,
        legalBasis: q.legalBasis,
        plainText: q.plainText as Bilingual,
    }));
    const sd: ScoringDomain[] = domains.map((d) => ({ id: d.id, code: d.code, name: d.name as Bilingual }));
    return scoreNis2Assessment(sq, sd, externalAnswers(items));
}

/** One external gap, ranked by the self-assessment's own priority formula. */
export interface ExternalGapRank {
    questionId: string;
    priority: number;
    priorityTier: 'URGENT' | 'HIGH' | 'MEDIUM' | 'LOW';
}

/**
 * The gaps (a final verdict of PARTIAL, NOT_MET or NO_EVIDENCE), highest
 * priority first (#6290). The ranking is `scoreNis2Assessment`'s, so a gap
 * ranks here exactly as the same answer would in a self-assessment.
 */
export function prioritizedExternalGaps(
    items: ReadonlyArray<{ questionId: string; verdict: string; finalVerdict: string | null }>,
    questions: readonly QuestionRow[],
    domains: readonly DomainRow[],
): ExternalGapRank[] {
    return scoreExternal(items, questions, domains).gaps.map(({ questionId, priority, priorityTier }) => ({
        questionId,
        priority,
        priorityTier,
    }));
}

export function scoreExternalItems(
    items: ReadonlyArray<{ questionId: string; verdict: string; finalVerdict: string | null; reviewDecision: string | null }>,
    questions: readonly QuestionRow[],
    domains: readonly DomainRow[],
): ExternalReadiness {
    const readiness = scoreExternal(items, questions, domains);
    const scored = items.filter((i) => VERDICT_ANSWER[effectiveVerdict(i)]);
    const confirmed = scored.filter((i) => i.reviewDecision !== null).length;
    return {
        overall: readiness.score.overall,
        byDomain: readiness.score.byDomain.map(({ domainId, code, score, answered, total }) => ({
            domainId,
            code,
            score,
            answered,
            total,
        })),
        gapCount: readiness.gaps.length,
        fineExposureGaps: readiness.fineExposureGaps,
        answered: readiness.answeredTotal,
        total: readiness.questionTotal,
        confirmed,
        // Zero is never complete: a run that scored nothing is not "final".
        provisional: scored.length === 0 || confirmed < scored.length,
    };
}

export type ReviewInput =
    | { decision: 'ACCEPT'; note?: string | null }
    | { decision: 'OVERRIDE'; verdict: ReviewableVerdict; note: string };

export interface ReviewResult {
    questionId: string;
    reviewDecision: ReviewDecision;
    finalVerdict: ReviewableVerdict;
    reviewedAt: Date;
}

/**
 * Accept or override one drafted verdict of the assessment's latest run.
 * A decision can be changed by deciding again; the draft never changes.
 */
export async function reviewNis2ExternalVerdict(
    ctx: RequestContext,
    assessmentId: string,
    questionId: string,
    input: ReviewInput,
): Promise<ReviewResult> {
    assertCanRunNis2ExternalAssessment(ctx);
    const note = input.note ? sanitizePlainText(input.note).trim().slice(0, REVIEW_NOTE_MAX) : '';
    if (input.decision === 'OVERRIDE' && note.length === 0) {
        throw badRequest('Say why the verdict is overridden.', { reason: 'OVERRIDE_NEEDS_NOTE' });
    }

    const result = await runInTenantContext(ctx, async (db) => {
        const assessment = await db.nis2ExternalAssessment.findFirst({
            where: { id: assessmentId, tenantId: ctx.tenantId },
            select: { id: true },
        });
        if (!assessment) throw notFound('External assessment not found');

        // The run the page shows verdicts from: the latest FINISHED one. While a
        // newer run is going its drafts are about to replace these, so wait.
        const latest = await db.nis2ExternalEvaluationRun.findFirst({
            where: { tenantId: ctx.tenantId, assessmentId },
            orderBy: { createdAt: 'desc' },
            select: { id: true, status: true },
        });
        if (latest && (latest.status === 'QUEUED' || latest.status === 'RUNNING')) {
            throw new ConflictError('An evaluation of this assessment is already running.', {
                reason: 'EVALUATION_IN_PROGRESS',
            });
        }
        const run = await db.nis2ExternalEvaluationRun.findFirst({
            where: { tenantId: ctx.tenantId, assessmentId, status: { in: ['COMPLETED', 'PARTIAL'] } },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
        });
        if (!run) {
            throw new ConflictError('Only a finished evaluation can be reviewed.', { reason: 'RUN_NOT_REVIEWABLE' });
        }
        const item = await db.nis2ExternalEvaluationItem.findFirst({
            where: { tenantId: ctx.tenantId, runId: run.id, questionId },
            select: { id: true, verdict: true, reviewDecision: true, finalVerdict: true },
        });
        if (!item) throw notFound('Verdict not found');

        let decision: ReviewDecision;
        let finalVerdict: ReviewableVerdict;
        if (input.decision === 'ACCEPT') {
            if (item.verdict === 'NOT_ASSESSED') {
                throw badRequest('A question that was not assessed has no verdict to accept. Override it instead.', {
                    reason: 'NOT_ASSESSED_CANNOT_BE_ACCEPTED',
                });
            }
            decision = 'ACCEPTED';
            finalVerdict = item.verdict as ReviewableVerdict;
        } else {
            if (input.verdict === item.verdict) {
                throw badRequest('That is the drafted verdict. Accept it instead.', { reason: 'OVERRIDE_SAME_AS_DRAFT' });
            }
            decision = 'OVERRIDDEN';
            finalVerdict = input.verdict;
        }

        const reviewedAt = new Date();
        await db.nis2ExternalEvaluationItem.updateMany({
            where: { id: item.id, tenantId: ctx.tenantId },
            data: {
                reviewDecision: decision,
                finalVerdict,
                reviewNote: note.length > 0 ? note : null,
                reviewedById: ctx.userId,
                reviewedAt,
            },
        });
        // What changed, never the note: it can quote the client's documents.
        await logEvent(db, ctx, {
            action: 'NIS2_EXTERNAL_VERDICT_REVIEWED',
            entityType: 'Nis2ExternalEvaluationItem',
            entityId: item.id,
            details: 'External NIS2 assessment verdict reviewed',
            detailsJson: {
                category: 'entity_lifecycle',
                assessmentId,
                runId: run.id,
                questionId,
                decision,
                draftVerdict: item.verdict,
                finalVerdict,
                previousDecision: item.reviewDecision,
                previousFinalVerdict: item.finalVerdict,
            },
        });
        return { questionId, reviewDecision: decision, finalVerdict, reviewedAt };
    });
    return result;
}

export interface ExternalRunSummary {
    /** The external assessment's id: the history row links to it. */
    id: string;
    source: 'EXTERNAL';
    title: string;
    /** REVIEWED when every scored question is confirmed, else DRAFT. */
    status: 'REVIEWED' | 'DRAFT';
    runId: string;
    createdAt: string;
    completedAt: string | null;
    overall: number;
    gapCount: number;
    answered: number;
    total: number;
    confirmed: number;
}

/**
 * Each external assessment's latest finished evaluation, scored, for the
 * self-assessment history table. Read in three bounded queries, whatever the
 * number of assessments.
 */
export async function listNis2ExternalHistory(ctx: RequestContext): Promise<ExternalRunSummary[]> {
    assertCanRead(ctx);
    return runInTenantContext(ctx, async (db) => {
        const runs = await db.nis2ExternalEvaluationRun.findMany({
            where: { tenantId: ctx.tenantId, status: { in: ['COMPLETED', 'PARTIAL'] } },
            orderBy: [{ assessmentId: 'asc' }, { createdAt: 'desc' }],
            distinct: ['assessmentId'],
            select: {
                id: true,
                assessmentId: true,
                createdAt: true,
                finishedAt: true,
                assessment: { select: { title: true } },
            },
            take: HISTORY_ASSESSMENTS,
        });
        if (runs.length === 0) return [];
        const [items, domains, questions] = await Promise.all([
            db.nis2ExternalEvaluationItem.findMany({
                where: { tenantId: ctx.tenantId, runId: { in: runs.map((r) => r.id) } },
                select: { runId: true, questionId: true, verdict: true, finalVerdict: true, reviewDecision: true },
                take: HISTORY_ITEMS_MAX,
            }),
            Nis2GapAssessmentRepository.listDomains(db),
            Nis2GapAssessmentRepository.listQuestions(db),
        ]);
        const byRun = new Map<string, typeof items>();
        for (const item of items) {
            const list = byRun.get(item.runId) ?? [];
            list.push(item);
            byRun.set(item.runId, list);
        }
        return runs
            .map((run): ExternalRunSummary => {
                const readiness = scoreExternalItems(byRun.get(run.id) ?? [], questions, domains);
                return {
                    id: run.assessmentId,
                    source: 'EXTERNAL',
                    title: run.assessment.title,
                    status: readiness.provisional ? 'DRAFT' : 'REVIEWED',
                    runId: run.id,
                    createdAt: run.createdAt.toISOString(),
                    completedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
                    overall: readiness.overall,
                    gapCount: readiness.gapCount,
                    answered: readiness.answered,
                    total: readiness.total,
                    confirmed: readiness.confirmed,
                };
            })
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
}
