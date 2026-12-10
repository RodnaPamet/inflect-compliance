/**
 * Evaluate an external NIS2 assessment's evidence against the 116 gap
 * questions (#6288, step 2b of epic #6286). The body of the
 * `nis2-external-evaluate` job.
 *
 *   claim the run (QUEUED → RUNNING)
 *     → the gates again, at the time the data would leave: residency
 *       (LOCAL_ONLY refused), the business-data acknowledgement, a model
 *     → at least one READY file
 *     → embed whatever passage has no vector yet (nis2-external-passages.ts)
 *     → per domain, in order:
 *         embed the domain's questions; take, round-robin over the
 *         questions, their nearest passages up to a character budget;
 *         the AI Guard on the passages and on what is sent; ONE model call;
 *         the AI Guard on the answer; every answer held to its citations
 *         (citations.ts); the domain's items, its decision-log row and the
 *         run's progress in ONE transaction
 *     → COMPLETED when every question was assessed, else PARTIAL
 *
 * ── Every question ends in a named state ───────────────────────────────
 *
 * A domain the guard blocked, the model failed or refused, or that found no
 * passage still writes one item per question, NOT_ASSESSED with the reason.
 * A question the model left out is NOT_ASSESSED `MODEL_OMITTED`. A MET or
 * PARTIAL answer with no citation that survives the check is NO_EVIDENCE
 * `NO_VERIFIED_CITATION`, with the model's verdict kept beside it. So a run
 * never holds fewer items than questions, and nothing reads as assessed that
 * was not.
 *
 * ── What leaves the deployment ─────────────────────────────────────────
 *
 * Only to the model the factory chose (`ai/nis2-external-evaluation`): the
 * domain's questions and the selected passages, fenced. Nothing here logs a
 * passage, a prompt or an answer; the decision log keeps a digest of the
 * input and counts.
 *
 * @module app-layer/services/nis2-external-evaluate
 */
import { buildSystemContext } from '@/app-layer/context-system';
import { runInTenantContext } from '@/lib/db-context';
import { RESIDENCY_SELECT } from '@/lib/agentic/flue/model-selection';
import {
    EXTERNAL_AI_ACK_SELECT,
    acknowledgementFrom,
    isAcknowledged,
} from '@/lib/agentic/external-residency-gate';
import { MAX_EMBED_BATCH, type EmbeddingProvider } from '@/lib/ai/embeddings/types';
import { guardEgress, guardUntrustedInput } from '@/app-layer/ai/guard';
import { logAiDecision } from '@/app-layer/ai/decision-log';
import { Nis2GapAssessmentRepository } from '@/app-layer/repositories/Nis2GapAssessmentRepository';
import {
    buildDomainPrompt,
    checkAnswer,
    getNis2Evaluator,
    type CheckedAnswer,
    type CitablePassage,
    type ItemVerdictReason,
    type Nis2Evaluator,
    type PromptPassage,
} from '@/app-layer/ai/nis2-external-evaluation';
import {
    embedAssessmentPassages,
    nearestPassages,
    passageEmbeddingProvider,
    type PassageEmbedDeps,
} from './nis2-external-passages';
import { recordNis2ExternalEvaluation } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';
import type { RequestContext } from '@/app-layer/types';

/** The nearest passages read per question. */
export const PASSAGES_PER_QUESTION = 6;
/**
 * The passage text one domain call may carry, in characters (about 30,000
 * tokens). Taken round-robin over the questions, so every question's nearest
 * passage is in before any question's second.
 */
export const DOMAIN_PASSAGE_CHAR_BUDGET = 120_000;
/** The feature name on the AI decision log. */
export const EVALUATION_DECISION_FEATURE = 'nis2-external-evaluation';

export type EvaluationRunOutcome = 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'NOT_QUEUED';

/** Why a run failed before any domain was asked. Each is the run's `statusReason`. */
export type EvaluationRunRefusal =
    | 'LOCAL_ONLY_RESIDENCY'
    | 'EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED'
    | 'MODEL_NOT_CONFIGURED'
    | 'NO_READABLE_FILE'
    | 'EMBEDDINGS_UNAVAILABLE'
    | 'UNEXPECTED';

export interface EvaluationRunResult {
    readonly outcome: EvaluationRunOutcome;
    readonly reason?: string;
    readonly domains: number;
    readonly items: number;
}

export interface EvaluationDeps {
    /** An evaluator to use instead of the factory's. Tests only. */
    readonly evaluator?: Nis2Evaluator;
    readonly embed?: PassageEmbedDeps;
}

/** The job's context: the tenant's, as a JOB, writing only this run's rows. */
export function evaluationContext(tenantId: string, runId: string): RequestContext {
    return buildSystemContext({
        tenantId,
        job: 'nis2-external-evaluate',
        discriminator: runId,
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
    });
}

export async function runNis2ExternalEvaluation(
    input: { tenantId: string; runId: string },
    deps: EvaluationDeps = {},
): Promise<EvaluationRunResult> {
    const started = performance.now();
    const ctx = evaluationContext(input.tenantId, input.runId);
    let result: EvaluationRunResult;
    try {
        result = await evaluate(ctx, input.runId, deps);
    } catch (err) {
        await finish(ctx, input.runId, 'FAILED', 'UNEXPECTED').catch(() => undefined);
        recordNis2ExternalEvaluation({ outcome: 'FAILED', reason: 'UNEXPECTED', durationMs: performance.now() - started });
        throw err;
    }
    recordNis2ExternalEvaluation({ outcome: result.outcome, reason: result.reason, durationMs: performance.now() - started });
    return result;
}

async function finish(
    ctx: RequestContext,
    runId: string,
    status: 'COMPLETED' | 'PARTIAL' | 'FAILED',
    reason: string | null,
): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        db.nis2ExternalEvaluationRun.updateMany({
            where: { id: runId, tenantId: ctx.tenantId, status: 'RUNNING' },
            data: { status, statusReason: reason, finishedAt: new Date() },
        }),
    );
}

async function fail(ctx: RequestContext, runId: string, reason: EvaluationRunRefusal): Promise<EvaluationRunResult> {
    await finish(ctx, runId, 'FAILED', reason);
    return { outcome: 'FAILED', reason, domains: 0, items: 0 };
}

interface DomainRow {
    id: number;
    code: string;
    name: Record<string, string>;
    description: Record<string, string>;
}

interface QuestionRow {
    id: string;
    domainId: number;
    text: Record<string, string>;
    plainText: Record<string, string>;
    legalBasis: string;
}

const en = (value: unknown): string =>
    value && typeof value === 'object' && typeof (value as Record<string, unknown>).en === 'string'
        ? ((value as Record<string, string>).en as string)
        : '';

async function evaluate(ctx: RequestContext, runId: string, deps: EvaluationDeps): Promise<EvaluationRunResult> {
    // ── Claim: one worker evaluates a run, once. ──────────────────────
    const claimed = await runInTenantContext(ctx, (db) =>
        db.nis2ExternalEvaluationRun.updateMany({
            where: { id: runId, tenantId: ctx.tenantId, status: 'QUEUED' },
            data: { status: 'RUNNING', startedAt: new Date() },
        }),
    );
    if (claimed.count === 0) return { outcome: 'NOT_QUEUED', domains: 0, items: 0 };

    const { run, settings, readyFiles } = await runInTenantContext(ctx, async (db) => {
        const run = await db.nis2ExternalEvaluationRun.findFirstOrThrow({
            where: { id: runId, tenantId: ctx.tenantId },
            select: { assessmentId: true },
        });
        const settings = await db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { ...RESIDENCY_SELECT, ...EXTERNAL_AI_ACK_SELECT },
        });
        const readyFiles = await db.nis2ExternalAssessmentFile.count({
            where: { tenantId: ctx.tenantId, assessmentId: run.assessmentId, status: 'READY' },
        });
        return { run, settings, readyFiles };
    });

    // ── The gates again, now: a setting changed since the click counts. ──
    if (settings?.aiResidency === 'LOCAL_ONLY') return fail(ctx, runId, 'LOCAL_ONLY_RESIDENCY');
    if (!isAcknowledged(acknowledgementFrom(settings))) {
        return fail(ctx, runId, 'EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED');
    }
    let evaluator: Nis2Evaluator;
    if (deps.evaluator) {
        evaluator = deps.evaluator;
    } else {
        const choice = getNis2Evaluator({ residency: settings?.aiResidency ?? null });
        if (!choice.ok) return fail(ctx, runId, choice.reason);
        evaluator = choice.evaluator;
    }
    if (readyFiles === 0) return fail(ctx, runId, 'NO_READABLE_FILE');

    // ── Every READY passage has a vector of the configured model. ─────
    const chosen = await passageEmbeddingProvider(ctx, deps.embed);
    if (!chosen.ok) return fail(ctx, runId, 'EMBEDDINGS_UNAVAILABLE');
    const embedder = chosen.provider;
    const caughtUp = await embedAssessmentPassages(ctx, { assessmentId: run.assessmentId }, { provider: embedder });
    if (!caughtUp.ok) return fail(ctx, runId, 'EMBEDDINGS_UNAVAILABLE');

    const { domains, questions } = await runInTenantContext(ctx, async (db) => ({
        domains: (await Nis2GapAssessmentRepository.listDomains(db)) as unknown as DomainRow[],
        questions: (await Nis2GapAssessmentRepository.listQuestions(db)) as unknown as QuestionRow[],
    }));
    const byDomain = new Map<number, QuestionRow[]>();
    for (const q of questions) {
        const list = byDomain.get(q.domainId) ?? [];
        list.push(q);
        byDomain.set(q.domainId, list);
    }
    const asked = domains.filter((d) => (byDomain.get(d.id)?.length ?? 0) > 0);

    await runInTenantContext(ctx, (db) =>
        db.nis2ExternalEvaluationRun.updateMany({
            where: { id: runId, tenantId: ctx.tenantId },
            data: {
                domainsTotal: asked.length,
                filesRead: readyFiles,
                provider: evaluator.provider,
                model: evaluator.model,
                embeddingModel: embedder.model,
            },
        }),
    );

    const notAssessed = new Map<string, number>();
    let items = 0;
    // One domain at a time: each is one model call, and its rows are written
    // before the next is asked, so a run that dies mid-way keeps what it did.
    for (const domain of asked) { // guardrail-allow: n+1
        const domainQuestions = byDomain.get(domain.id) ?? [];
        const written = await evaluateDomain(ctx, runId, run.assessmentId, domain, domainQuestions, evaluator, embedder);
        items += written.length;
        for (const item of written) {
            if (item.verdict === 'NOT_ASSESSED' && item.verdictReason) {
                notAssessed.set(item.verdictReason, (notAssessed.get(item.verdictReason) ?? 0) + 1);
            }
        }
    }

    if (notAssessed.size === 0) {
        await finish(ctx, runId, 'COMPLETED', null);
        return { outcome: 'COMPLETED', domains: asked.length, items };
    }
    const commonest = [...notAssessed.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    await finish(ctx, runId, 'PARTIAL', commonest);
    return { outcome: 'PARTIAL', reason: commonest, domains: asked.length, items };
}

interface ItemDraft {
    questionId: string;
    verdict: string;
    verdictReason: ItemVerdictReason | null;
    modelVerdict: string | null;
    rationale: string | null;
    gap: string | null;
    remediation: string | null;
    citations: string | null;
    citationsDropped: number;
}

function notAssessedItems(questions: readonly QuestionRow[], reason: ItemVerdictReason): ItemDraft[] {
    return questions.map((q) => ({
        questionId: q.id,
        verdict: 'NOT_ASSESSED',
        verdictReason: reason,
        modelVerdict: null,
        rationale: null,
        gap: null,
        remediation: null,
        citations: null,
        citationsDropped: 0,
    }));
}

function itemFrom(questionId: string, checked: CheckedAnswer): ItemDraft {
    return {
        questionId,
        verdict: checked.verdict,
        verdictReason: checked.verdictReason,
        modelVerdict: checked.modelVerdict,
        rationale: checked.rationale || null,
        gap: checked.gap || null,
        remediation: checked.remediation.length > 0 ? JSON.stringify(checked.remediation) : null,
        citations: checked.citations.length > 0 ? JSON.stringify(checked.citations) : null,
        citationsDropped: checked.citationsDropped,
    };
}

/** Embed the domain's questions as queries, in batches the provider takes. */
async function embedQuestions(embedder: EmbeddingProvider, questions: readonly QuestionRow[]): Promise<number[][] | null> {
    const texts = questions.map((q) => `${en(q.text)} ${en(q.plainText)}`.trim());
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += MAX_EMBED_BATCH) {
        const result = await embedder.embed(texts.slice(start, start + MAX_EMBED_BATCH), { inputType: 'query' });
        if (!result.ok || result.model !== embedder.model) return null;
        vectors.push(...result.vectors.map((v) => [...v]));
    }
    return vectors.length === texts.length ? vectors : null;
}

/** Round-robin over the questions' ranked hits, distinct, up to the budget. */
function pickPassageIds(
    hits: ReadonlyArray<{ queryIndex: number; chunkId: string }>,
    questionCount: number,
): string[] {
    const ranked: string[][] = Array.from({ length: questionCount }, () => []);
    for (const h of hits) ranked[h.queryIndex]?.push(h.chunkId);
    const order: string[] = [];
    const seen = new Set<string>();
    for (let rank = 0; rank < PASSAGES_PER_QUESTION; rank += 1) {
        for (const list of ranked) {
            const id = list[rank];
            if (id && !seen.has(id)) {
                seen.add(id);
                order.push(id);
            }
        }
    }
    return order;
}

async function evaluateDomain(
    ctx: RequestContext,
    runId: string,
    assessmentId: string,
    domain: DomainRow,
    questions: readonly QuestionRow[],
    evaluator: Nis2Evaluator,
    embedder: EmbeddingProvider,
): Promise<ItemDraft[]> {
    const write = async (
        drafts: ItemDraft[],
        decision?: Parameters<typeof logAiDecision>[2],
        passagesSent = 0,
        tokens: { in: number; out: number } = { in: 0, out: 0 },
    ) => {
        await runInTenantContext(ctx, async (db) => {
            await db.nis2ExternalEvaluationItem.createMany({
                data: drafts.map((d) => ({ ...d, tenantId: ctx.tenantId, runId, domainId: domain.id })),
            });
            if (decision) await logAiDecision(db, ctx, decision);
            await db.nis2ExternalEvaluationRun.updateMany({
                where: { id: runId, tenantId: ctx.tenantId },
                data: {
                    domainsDone: { increment: 1 },
                    passagesSent: { increment: passagesSent },
                    tokensIn: { increment: tokens.in },
                    tokensOut: { increment: tokens.out },
                },
            });
        });
        return drafts;
    };

    // ── Retrieval ───────────────────────────────────────────────────────
    const queries = await embedQuestions(embedder, questions);
    if (!queries) return write(notAssessedItems(questions, 'RETRIEVAL_FAILED'));
    const hits = await nearestPassages(ctx, assessmentId, embedder.model, queries, PASSAGES_PER_QUESTION);
    const ids = pickPassageIds(hits, questions.length);
    if (ids.length === 0) return write(notAssessedItems(questions, 'NO_PASSAGES'));

    const rows = await runInTenantContext(ctx, (db) =>
        db.nis2ExternalAssessmentChunk.findMany({
            where: { tenantId: ctx.tenantId, id: { in: ids } },
            select: {
                id: true,
                text: true,
                page: true,
                sectionPath: true,
                fileId: true,
                file: { select: { originalName: true } },
            },
            take: ids.length,
        }),
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const prompted: PromptPassage[] = [];
    const citable = new Map<string, CitablePassage>();
    const sentChunkIds: string[] = [];
    let chars = 0;
    for (const id of ids) {
        const row = byId.get(id);
        if (!row) continue;
        if (chars + row.text.length > DOMAIN_PASSAGE_CHAR_BUDGET && prompted.length > 0) break;
        chars += row.text.length;
        const ref = `P${prompted.length + 1}`;
        const passage = {
            fileId: row.fileId,
            fileName: row.file.originalName,
            page: row.page,
            sectionPath: row.sectionPath,
            text: row.text,
        };
        prompted.push({ ref, ...passage });
        citable.set(ref, passage);
        sentChunkIds.push(row.id);
    }
    if (prompted.length === 0) return write(notAssessedItems(questions, 'NO_PASSAGES'));

    const prompt = buildDomainPrompt({
        domainCode: domain.code,
        domainName: en(domain.name),
        domainDescription: en(domain.description),
        questions: questions.map((q) => ({
            id: q.id,
            text: en(q.text),
            plainText: en(q.plainText),
            legalBasis: q.legalBasis,
        })),
        passages: prompted,
    });

    // ── The AI Guard, in and out of the call ────────────────────────────
    const inputGuard = await guardUntrustedInput(ctx, prompted.map((p) => p.text).join('\n\n'), {
        source: 'nis2-external-evaluation',
    });
    const outboundGuard = await guardEgress(ctx, prompt.user, { source: 'nis2-external-evaluation:outbound' });
    if (inputGuard.blocked || outboundGuard.blocked) {
        logger.warn('nis2-external: domain withheld by the AI guard', {
            component: 'nis2-external-evaluate',
            runId,
            domain: domain.code,
            rules: [...inputGuard.ruleIds, ...outboundGuard.ruleIds],
        });
        return write(notAssessedItems(questions, 'GUARD_BLOCKED'));
    }

    const started = performance.now();
    const answer = await evaluator.evaluateDomain(prompt);
    const latencyMs = Math.round(performance.now() - started);
    const decisionBase = {
        feature: EVALUATION_DECISION_FEATURE,
        provider: evaluator.provider,
        // What was sent, as a digest: the domain, the questions and which
        // passages, never their text.
        sanitizedInput: { runId, domain: domain.code, questionIds: questions.map((q) => q.id), chunkIds: sentChunkIds },
        latencyMs,
        tokensIn: answer.tokensIn,
        tokensOut: answer.tokensOut,
        sessionRef: runId,
        guardVerdict: inputGuard.verdict,
    };
    const tokens = { in: answer.tokensIn, out: answer.tokensOut };

    if (!answer.ok) {
        logger.warn('nis2-external: domain not evaluated', {
            component: 'nis2-external-evaluate',
            runId,
            domain: domain.code,
            reason: answer.reason,
            detail: answer.detail,
        });
        return write(
            notAssessedItems(questions, answer.reason),
            { ...decisionBase, model: answer.model ?? evaluator.model, outputSummary: `${domain.code}: ${answer.reason} (${answer.detail})` },
            prompted.length,
            tokens,
        );
    }

    const answerGuard = await guardEgress(ctx, answer.answers, { source: 'nis2-external-evaluation:answer' });
    if (answerGuard.blocked) {
        return write(
            notAssessedItems(questions, 'GUARD_BLOCKED'),
            { ...decisionBase, model: answer.model, outputSummary: `${domain.code}: answer withheld by the AI guard` },
            prompted.length,
            tokens,
        );
    }

    const firstAnswer = new Map<string, (typeof answer.answers)[number]>();
    for (const a of answer.answers) if (!firstAnswer.has(a.questionId)) firstAnswer.set(a.questionId, a);
    const drafts = questions.map((q) => {
        const a = firstAnswer.get(q.id);
        return a ? itemFrom(q.id, checkAnswer(a, citable)) : notAssessedItems([q], 'MODEL_OMITTED')[0];
    });
    const tally = new Map<string, number>();
    for (const d of drafts) tally.set(d.verdict, (tally.get(d.verdict) ?? 0) + 1);
    const summary = `${domain.code}: ${[...tally.entries()].map(([v, n]) => `${v} ${n}`).join(', ')}`;
    return write(drafts, { ...decisionBase, model: answer.model, outputSummary: summary }, prompted.length, tokens);
}
