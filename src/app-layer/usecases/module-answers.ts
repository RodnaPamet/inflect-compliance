/**
 * THE ONE DOOR THROUGH WHICH A MODULE ASKS A MODEL ONE QUESTION (Islestone
 * module 7.9; owner decision 852). `docs/module-questions.md` is for whoever
 * adds a question.
 *
 * A module hands over a question it has declared (`src/lib/modules/questions.ts`)
 * and gets claims back, each with the facts it rests on, or a refusal with a code.
 * It never sees a prompt, a provider, a model's key or an answer that failed.
 *
 * In this order, and each step is a refusal of its own. Nothing is read before
 * the person may ask, nothing is paid for before the texts were looked at:
 *
 *   the module is held, the deployment's switch is on, a person asks and holds
 *   the question's keys, a model has passed the question's evaluation
 *     → AI and the assistant are on here and this person has it, no stop is in
 *       force, the workspace may use an outside model, there is one
 *     → what the module's plan includes for the month (no limit today, 8.1c), the
 *       modules' own daily number and the person's minute
 *     → the facts, read as this person, within the question's limits
 *     → the guard on every text and on what would leave
 *     → the call → no stop came meanwhile → the guard on the answer
 *     → every claim stands in its facts → the module's own check
 *
 * A call that was made leaves one row in the decision log, whatever came of it:
 * a digest of what was sent, counts and codes. No prompt, fact or word of the
 * answer goes into a log, a span or an error.
 *
 * WHO MAY ASK is whoever has the assistant (`requireAssistantAccess`): the same
 * people, the same switch of the workspace, the same stop. A question costs what
 * a turn of the assistant costs, and one more switch would be one more to forget.
 */
import { randomUUID } from 'node:crypto';

import { assistantStopped } from '@/app-layer/ai/assistant/agents-stopped';
import { logAiDecision, recordDecisionOutcome, recordRunDecisionsUnreviewed, type AiDecisionOutcome } from '@/app-layer/ai/decision-log';
import { assertNoReviewRequired, guardEgress, guardUntrustedInput, scanEgress, scanInjection, type GuardOutcome } from '@/app-layer/ai/guard';
import { joinTexts } from '@/app-layer/ai/guard/own-texts';
import { enforceFeatureGate } from '@/app-layer/ai/risk-assessment/feature-gate';
import { checkRateLimit, LIMITS, takeGeneration, type AiBudget } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { structuredCall, type StructuredCallResult } from '@/app-layer/ai/structured-call';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import { env } from '@/env';
import { agentFlueModel, RESIDENCY_SELECT } from '@/lib/agentic/flue/model-selection';
import { evaluatedQuestion } from '@/lib/agentic/flue/skills/resolve';
import { inSpan, startModelCallSpan } from '@/lib/agentic/gen-ai-spans';
import { moduleAiStanding } from '@/lib/agentic/module-ai-use';
import { isModuleSkillPaused } from '@/lib/agentic/module-skill-brake';
import { runInTenantContext } from '@/lib/db-context';
import { AppError, ConflictError, forbidden, internal } from '@/lib/errors/types';
import { moduleOfSkill } from '@/lib/modules/agent-skills';
import { holdsDottedKey } from '@/lib/modules/dotted-key';
import { checkGrounds } from '@/lib/modules/question-grounds';
import { answerShape, factId, factsToSend, renderQuestion, textsOfFacts, type WrittenClaim } from '@/lib/modules/question-message';
import {
    FACT_VALUE_CHARS,
    QUESTION_MESSAGE_CHARS,
    type AnswerLanguage,
    type ModuleClaim,
    type ModuleQuestion,
    type SentFact,
} from '@/lib/modules/question-types';
import { MODULE_QUESTIONS, moduleQuestionNamed, overCeilings } from '@/lib/modules/questions';
import { requireAssistantAccess } from '@/lib/server/assistant-access.server';
import { logger } from '@/lib/observability/logger';
import { recordAiGeneration } from '@/lib/observability/integration-metrics';

/**
 * QUESTION 7 to the owner (plan of phase 7): how many answers a day may the
 * modules of one workspace ask for? Built as recommended, 100, apart from the
 * number the assistant and the compliance features share, so that a busy
 * project never leaves the workspace without its assistant.
 */
const ANSWERS_A_DAY = 100;
export const MODULE_ANSWERS_BUDGET: AiBudget = { name: 'module-answers', daily: ANSWERS_A_DAY, perMinute: LIMITS.USER_PER_MINUTE_LIMIT };

/** As the evaluation asks it (`scripts/skills-evaluate.ts`), so a record says how the door behaves. Thinking and the answer together. */
const MAX_TOKENS = 16_000;
const EFFORT = 'medium';
/** A person waits for it. */
const TIMEOUT_MS = 120_000;
/** Far more than the most claims at their longest. */
const MAX_ANSWER_CHARS = 60_000;

export interface ModuleAnswer {
    /** In the model's order. None at all is an answer too: the facts did not hold one. */
    readonly claims: readonly ModuleClaim[];
    /** The model that wrote it, for the line that says a model did. */
    readonly model: string;
    /** For `recordModuleAnswerOutcome`, when the person has decided. */
    readonly answerId: string;
}

const stopped = () => new ConflictError('AI is stopped here for now, so there is no draft.', { reason: 'AI_STOPPED' });

/** What it takes to ask, or the first refusal. Reads no fact, costs nothing. */
async function mayAsk<Input>(ctx: RequestContext, question: ModuleQuestion<Input>): Promise<{ instructions: string; apiKey: string }> {
    const { name, keys } = question;
    const owner = moduleOfSkill(name);
    // Mistakes of the code that calls, never of the person: no refusal, no words for them.
    if (owner === null || moduleQuestionNamed(name) !== question) throw internal('A module asks a question that it has not declared.');
    if (overCeilings(question).length > 0) throw internal('A module\'s question allows itself more than the ceilings.');

    if (!ctx.heldModules?.includes(owner)) throw forbidden('This workspace does not offer that module to you.', { reason: 'MODULE_NOT_HELD' });
    // An answer is there to be filed, and nothing can be.
    if (ctx.readOnlyModules?.includes(owner)) throw forbidden('This module is read-only for this workspace.', { reason: 'MODULE_READ_ONLY' });
    if (env.AI_MODULE_QUESTIONS !== '1') throw forbidden('Drafting with AI is not turned on in this deployment.', { reason: 'AI_QUESTIONS_OFF' });
    if (!isPersonContext(ctx)) throw forbidden('Only a person can ask for this.', { reason: 'AI_PERSON_ONLY' });
    if (!keys.every((key) => holdsDottedKey(ctx.appPermissions, key))) throw forbidden('You may not read what this draft would rest on.', { reason: 'AI_FACTS_NOT_YOURS' });
    const text = evaluatedQuestion(name);
    if (!text) throw new ConflictError('This draft is not open: the AI model used here has not passed its evaluation.', { reason: 'AI_QUESTION_NOT_EVALUATED' });

    await enforceFeatureGate(ctx, 'assistant');
    await requireAssistantAccess(ctx);
    if (await assistantStopped(ctx)) throw stopped();
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: RESIDENCY_SELECT }));
    if (settings?.aiResidency === 'LOCAL_ONLY') {
        throw forbidden('This workspace keeps AI inside the deployment, and the model for this draft is outside it.', { reason: 'LOCAL_ONLY_RESIDENCY' });
    }
    if (!env.ANTHROPIC_API_KEY) throw new ConflictError('No AI model is configured in this deployment.', { reason: 'MODEL_NOT_CONFIGURED' });
    if (await isModuleSkillPaused(ctx.tenantId, owner, name)) {
        throw new ConflictError('People in this workspace refused most of these drafts, so asking for one is paused here. An owner or administrator can allow it again under Admin, AI features.', { reason: 'AI_QUESTION_PAUSED' });
    }
    if ((await moduleAiStanding(ctx.tenantId, owner))?.standing === 'USED_UP') {
        throw new ConflictError('The AI that the plan includes is used up for this month. You can ask again from the first day of next month (UTC).', { reason: 'AI_MONTH_USED_UP' });
    }
    await checkRateLimit(ctx.tenantId, ctx.userId, MODULE_ANSWERS_BUDGET);
    return { instructions: text.instructions, apiKey: env.ANTHROPIC_API_KEY };
}

/**
 * Why this person could not ask this question now, as the code of the refusal
 * they would get, or null when they could. For the page that offers the button:
 * it reads settings and counters, never a fact, and calls no model.
 */
export async function moduleQuestionRefusal<Input>(ctx: RequestContext, question: ModuleQuestion<Input>): Promise<string | null> {
    try {
        await mayAsk(ctx, question);
        return null;
    } catch (err) {
        if (err instanceof AppError && err.status < 500) return (err.details as { reason?: string } | undefined)?.reason ?? err.code;
        throw err;
    }
}

/**
 * What the page of the AI switches says of the texts a module drafts, which the
 * assistant's switch covers: how many a day the workspace may ask for, or the model
 * that has passed none of their evaluations, which closes them all. Null where the
 * deployment keeps them closed, or no module held here has one.
 */
export function moduleDrafts(ctx: RequestContext): { readonly aDay: number } | { readonly closedFor: string } | null {
    const questions = (ctx.heldModules ?? []).flatMap((held) => MODULE_QUESTIONS[held]);
    if (env.AI_MODULE_QUESTIONS !== '1' || questions.length === 0) return null;
    return questions.some((question) => evaluatedQuestion(question.name)) ? { aDay: MODULE_ANSWERS_BUDGET.daily } : { closedFor: agentFlueModel() };
}

/** The facts as this person may read them, in the form they are sent, or a refusal: none, or more than one answer takes in. */
async function factsFor<Input>(ctx: RequestContext, question: ModuleQuestion<Input>, input: Input, language: AnswerLanguage): Promise<{ sent: SentFact[]; message: string }> {
    const sent = factsToSend(await question.facts(ctx, input));
    if (sent.length === 0) throw new ConflictError('There is nothing yet for a draft to rest on.', { reason: 'AI_NO_FACTS' });
    const message = renderQuestion(sent, language);
    const long = sent.some(({ values }) => Object.values(values).some((v) => v.length > FACT_VALUE_CHARS));
    if (sent.length > question.limits.facts || long || message.length > QUESTION_MESSAGE_CHARS) {
        // Refused, not cut: an answer about half the facts reads like one about all of them.
        throw new ConflictError('There is more here than one draft can take in.', { reason: 'AI_TOO_MANY_FACTS' });
    }
    return { sent, message };
}

/** The guard's own rule for a surface nobody reviews first. Its sentence is rule ids, so the door says it in its own words. */
function isFlagged(outcome: GuardOutcome): boolean {
    try {
        assertNoReviewRequired(outcome);
        return false;
    } catch {
        return true;
    }
}

/** Two titles that stand one below the other are no sentence, so the guard is told where each ends. */
const textsOf = (sent: readonly SentFact[]) => joinTexts(textsOfFacts(sent));

/** Which of the module's records to look at, by its own ids. Empty where another guard than the patterns found it, or no text holds it alone. */
const atFault = (sent: readonly SentFact[], scan: typeof scanInjection): string[] =>
    sent.filter((fact) => {
        const { text, edges } = textsOf([fact]);
        return scan(text, edges).verdict !== 'clean';
    }).slice(0, 10).map((fact) => fact.ref);

async function guardWhatLeaves(ctx: RequestContext, source: string, sent: readonly SentFact[], message: string): Promise<GuardOutcome> {
    const { text, edges } = textsOf(sent);
    const found = await guardUntrustedInput(ctx, text, { source, edges });
    if (isFlagged(found)) {
        throw forbidden('One of the texts this draft would rest on reads like an instruction to the AI, so nothing was asked.', {
            reason: 'AI_FACT_READS_AS_ORDER',
            facts: atFault(sent, scanInjection),
        });
    }
    if (isFlagged(await guardEgress(ctx, message, { source }))) {
        throw forbidden('One of the texts this draft would rest on seems to hold a secret, so nothing was asked.', {
            reason: 'AI_FACT_HOLDS_SECRET',
            facts: atFault(sent, scanEgress),
        });
    }
    return found;
}

interface Judged {
    readonly claims: readonly ModuleClaim[];
    /** Codes for the decision log: what the answer was dropped for. */
    readonly codes: readonly string[];
    readonly refusal: unknown;
}

const dropped = (refusal: AppError, codes: readonly string[]): Judged => ({ claims: [], codes, refusal });

/** Everything between the model's answer and the module. One failure drops the whole answer. */
async function judge(
    ctx: RequestContext,
    source: string,
    question: Pick<ModuleQuestion, 'limits' | 'check'>,
    sent: readonly SentFact[],
    call: StructuredCallResult<{ claims: WrittenClaim[] }>,
): Promise<Judged> {
    if (!call.ok) {
        return dropped(
            call.reason === 'MODEL_REFUSED'
                ? new ConflictError('The AI model declined to answer this.', { reason: 'AI_MODEL_DECLINED' })
                : new ConflictError('The AI model gave no usable answer. Try again in a while.', { reason: 'AI_NO_ANSWER' }),
            [call.detail],
        );
    }
    if (await assistantStopped(ctx)) return dropped(stopped(), ['STOPPED']);
    const written = call.answer.claims;
    if (isFlagged(await guardEgress(ctx, written.map((c) => c.text).join('\n'), { source }))) {
        return dropped(forbidden('The draft seemed to hold a secret, so it was dropped.', { reason: 'AI_ANSWER_HOLDS_SECRET' }), ['GUARD']);
    }
    const { claims, faults } = checkGrounds(written, new Map(sent.map((f, i) => [factId(i), f])), question.limits);
    const own = faults.length === 0 ? (question.check?.(claims, sent) ?? []) : [];
    if (faults.length === 0 && own.length === 0) return { claims, codes: [], refusal: null };
    // The module's sentences may repeat the answer, so only that there were some is said.
    const codes = [...new Set([...faults.map((f) => f.code), ...(own.length > 0 ? ['MODULE_CHECK'] : [])])];
    return dropped(new ConflictError('The AI wrote something that the records do not say, so the draft was dropped.', { reason: 'AI_ANSWER_NOT_SUPPORTED', faults: codes }), codes);
}

/**
 * Ask `question` about `input`, as this person, and get claims that stand in
 * the facts, or throw the refusal. It costs money each time, so a person's click
 * starts it: never a list, a page view, a job or a public request.
 *
 * What comes back is a DRAFT. The check cannot tell a true figure said of the
 * wrong thing, so a person reads it and files it, and the module says there how
 * it went (`recordModuleAnswerOutcome`).
 */
export async function askModuleQuestion<Input>(
    ctx: RequestContext,
    question: ModuleQuestion<Input>,
    input: Input,
    { language }: { readonly language: AnswerLanguage },
): Promise<ModuleAnswer> {
    const { instructions, apiKey } = await mayAsk(ctx, question);
    const source = `module-answer:${question.name}`;
    const { sent, message } = await factsFor(ctx, question, input, language);
    const guarded = await guardWhatLeaves(ctx, source, sent, message);

    // Its place is taken before the call, in the step that compares, and kept
    // whatever comes of it: a call takes up to two minutes, and every click in
    // them would find the last free place.
    await takeGeneration(ctx.tenantId, ctx.userId, MODULE_ANSWERS_BUDGET);
    const model = agentFlueModel();
    const shape = answerShape(question.parts);
    const startedAt = Date.now();
    const call = await inSpan(
        startModelCallSpan({ provider: 'anthropic', model }),
        () => structuredCall({
            apiKey,
            workspaceId: env.ANTHROPIC_WORKSPACE_ID ?? null,
            model,
            effort: EFFORT,
            maxTokens: MAX_TOKENS,
            timeoutMs: TIMEOUT_MS,
            maxAnswerChars: MAX_ANSWER_CHARS,
            system: instructions,
            user: message,
            ...shape,
        }),
        { tokens: (r) => r, ending: (r) => (r.ok ? 'DONE' : 'FAILED') },
    );
    const latencyMs = Date.now() - startedAt;

    // What fails while the answer is judged still leaves its row below: the call was made.
    const judged = await judge(ctx, source, question, sent, call).catch((err: unknown): Judged => ({ claims: [], codes: ['NOT_JUDGED'], refusal: err }));
    const answerId = `${ANSWER_ID}${randomUUID()}`;
    await runInTenantContext(ctx, (db) => logAiDecision(db, ctx, {
        feature: source,
        provider: 'anthropic',
        model: call.model ?? model,
        sanitizedInput: { instructions, message },
        outputSummary: `${sent.length} facts sent; ${judged.refusal === null ? `${judged.claims.length} claims` : `no answer (${judged.codes.join(', ')})`}`,
        latencyMs,
        tokensIn: call.tokensIn,
        tokensOut: call.tokensOut,
        guardVerdict: guarded.verdict,
        sessionRef: answerId,
        // Nobody will be shown a dropped one, so it waits for nobody's decision.
        ...(judged.refusal === null ? {} : { humanOutcome: 'AUTONOMOUS' as const }),
    }));
    recordAiGeneration({ feature: 'module-answer', tokens: call.tokensIn + call.tokensOut });
    if (judged.refusal !== null) {
        logger.warn('module-answer.dropped', { component: 'ai', tenantId: ctx.tenantId, questionName: question.name, codes: judged.codes });
        throw judged.refusal;
    }
    return { claims: judged.claims, model: call.model ?? model, answerId };
}

const ANSWER_ID = 'module-answer:';

/**
 * The model that wrote an answer this person was shown to this question, by the
 * log's own row, or null for any other id. A module that writes "drafted by" into a
 * record asks here: what a browser says of it is not a source.
 */
export async function moduleAnswerModel(ctx: RequestContext, question: Pick<ModuleQuestion, 'name'>, answerId: string): Promise<string | null> {
    if (!answerId.startsWith(ANSWER_ID) || !isPersonContext(ctx)) return null;
    const row = await runInTenantContext(ctx, (db) => db.aiDecisionLog.findFirst({
        // A dropped answer (`AUTONOMOUS`) was shown to nobody.
        where: { tenantId: ctx.tenantId, sessionRef: answerId, feature: `${ANSWER_ID}${question.name}`, userId: ctx.userId, humanOutcome: { not: 'AUTONOMOUS' } },
        select: { model: true },
    }));
    return row?.model ?? null;
}

/**
 * What the person did with an answer: filed it as it was, filed it changed, or
 * threw it away. The module says so where its own record is filed. It stamps the
 * row that waits for it (EU AI Act, Article 14), once, and it says whether it did.
 */
export async function recordModuleAnswerOutcome(ctx: RequestContext, answerId: string, outcome: AiDecisionOutcome): Promise<boolean> {
    // The log holds the other features' rows too, and each has a way of its own to be decided.
    if (!answerId.startsWith(ANSWER_ID) || !isPersonContext(ctx)) return false;
    return (await runInTenantContext(ctx, (db) => recordDecisionOutcome(db, ctx, answerId, outcome))) > 0;
}

/**
 * The module could show this answer to nobody after all: what it was about had gone, or
 * it held nothing that the page could use. Nobody decided it, so its row says that, as a
 * dropped answer's does, and the count of refusals (`module-skill-brake.ts`) has none of it.
 */
export async function recordModuleAnswerUnseen(ctx: RequestContext, answerId: string): Promise<void> {
    if (!answerId.startsWith(ANSWER_ID) || !isPersonContext(ctx)) return;
    await runInTenantContext(ctx, (db) => recordRunDecisionsUnreviewed(db, ctx, answerId));
}
