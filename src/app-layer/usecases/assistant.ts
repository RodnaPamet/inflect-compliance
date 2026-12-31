/**
 * Conversational compliance assistant (PR-10).
 *
 * READ-MOSTLY + governed. A natural-language question is answered from the
 * tenant's live posture data (the stable `getDashboardData` stats shape, read
 * inside the tenant RLS context). Any ACTION the user asks for (raise a
 * finding / create a risk) is NEVER executed here — it is handed off to the
 * EXISTING agent-proposal queue (`createAgentProposal`) as a PENDING proposal
 * that a human approves in the review queue, which then runs the real
 * create-usecase. This reuses the load-bearing propose-not-commit safety gate
 * already built for external agents (see `agent-proposals.ts`) rather than
 * inventing a parallel one.
 *
 * Governed-AI ordering mirrors risk-suggestions / questionnaire:
 *   enforceFeatureGate → requireAssistantAccess → checkRateLimit
 *   → guardUntrustedInput → takeGeneration → answer/propose → guardEgress.
 *
 * WHAT IT IS ABOUT IS PER PERSON (Islestone module 6.4d). `AssistantAccess`
 * says whether that is the compliance product, held modules or both, and one
 * value of it, read once a turn, decides the prompt, the page context, the
 * tools, the pages an answer may name and the answer given without a model.
 *
 * The intent router is deterministic (keyword-based) in this first cut; a
 * provider-backed LLM tool-use loop is the additive enhancement — the
 * governance + tenant-scoping + propose-not-commit invariants are independent
 * of it.
 */
import { z } from 'zod';
import type { RequestContext } from '../types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { proposalKindNoun } from '@/lib/agentic/proposal-labels';
import { moduleProposalActionOfTool } from '@/lib/modules/agent-proposals';
import { MODULE_ASSISTANTS } from '@/lib/modules/assistant';
import { notReadIn, type WhatWasRead } from '@/lib/modules/not-read';
import { enforceFeatureGate } from '@/app-layer/ai/risk-assessment/feature-gate';
import { checkRateLimit, takeGeneration } from '@/app-layer/ai/risk-assessment/rate-limiter';
import { recordAiGeneration } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';
import { defangTurnMarkers } from '@/app-layer/ai/assistant/message-authority';
import { guardUntrustedInput, guardEgress, assertGuardAllowed, assertNoReviewRequired } from '@/app-layer/ai/guard';
import { findInMyChats, saveAssistantTurn } from './assistant-chats';
import { rememberFromQuestion } from './assistant-memory';
import { ASSISTANT_INSTRUCTIONS_REFUSED, ASSISTANT_MEMORY_REFUSED, readAssistantStanding, type AssistantStanding } from './assistant-profile';
import { ASSISTANT_SETTINGS_DEFAULTS } from './assistant-settings';
import { withStandingText } from '@/app-layer/ai/assistant/standing-text';
import { getDashboardData } from './dashboard';
import { runInTenantContext } from '@/lib/db-context';
import { localDateOf } from '@/lib/tasks/deadline';
import { ownReminderTimeZone } from '@/app-layer/usecases/task-reminders';
import { logAiDecision } from '@/app-layer/ai/decision-log';
import {
    RESIDENCY_SELECT,
    providerIdOf,
    residencyTermsFrom,
    resolveFlueModel,
    type FlueModelSelection,
} from '@/lib/agentic/flue/model-selection';
import {
    EXTERNAL_AI_ACK_SELECT,
    acknowledgementFrom,
    externalResidencyRefusal,
    type ExternalAiAcknowledgement,
} from '@/lib/agentic/external-residency-gate';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { hasReadPersonalData } from '@/lib/mcp/personal-reads';
import { attachmentTools } from '@/app-layer/ai/assistant/answer-attachments';
import type { AnswerAttachment } from '@/app-layer/ai/assistant/attachment-types';
import { chatsTool } from '@/app-layer/ai/assistant/chats-tool';
import { memoryTool } from '@/app-layer/ai/assistant/memory-tool';
import { joinedCover, type ChatCover } from '@/app-layer/ai/assistant/saved-turn';
import { assistantTools, offeredProposeKinds, type ProposalOutcome } from '@/app-layer/ai/assistant/tools';
import { assistantProviderFor } from '@/app-layer/ai/assistant/turn-provider';
import { assistantStopped } from '@/app-layer/ai/assistant/agents-stopped';
import {
    runAssistantLoop,
    haltLimit,
    haltNotice,
    DEFAULT_LOOP_BOUNDS,
    type AssistantTurnProvider,
    type LoopOutcome,
} from '@/app-layer/ai/assistant/tool-loop';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import type { AssistantSentence, SaidSentence } from '@/app-layer/ai/assistant/sentences';
import type { AssistantAccess } from '@/lib/modules/assistant-access';
import { requireAssistantAccess } from '@/lib/server/assistant-access.server';
import {
    AssistantHistorySchema,
    ASSISTANT_HISTORY_REFUSED,
    HISTORY_GUARD_SOURCE,
    historyGuardText,
} from '@/app-layer/ai/assistant/history';
import { ASSISTANT_QUESTION_MAX_CHARS, type AssistantHistoryTurn } from '@/app-layer/ai/assistant/limits';
import { isSealedByServer, sealAssistantAnswer } from '@/app-layer/ai/assistant/answer-seal';
import { ForbiddenError, RateLimitedError } from '@/lib/errors/types';
import { env } from '@/env';

/**
 * The user-facing sentence for one proposed item.
 *
 * A proposal the agentic output guard QUARANTINES never enters the review
 * queue, so telling the asker it is "queued for review" would be false — and
 * false in the direction that matters: they would wait for an approval that
 * cannot arrive, and nobody would look at the quarantine. See
 * `ai/guard/proposal-guard.ts`.
 */
function proposalMessage(withheld: boolean, { noun, named }: ProposedWhat, title: string): SaidSentence {
    const values = { ...named, title };
    const name = title || 'Untitled';
    if (withheld) {
        return {
            text:
                `I could not queue the ${noun} "${name}": its text was withheld by the ` +
                `content guard, which refuses material that reads as an instruction rather ` +
                `than as a record. Nothing was created. Rephrase it, or ask an administrator ` +
                `to review the quarantined item.`,
            sentence: { code: 'PROPOSAL_WITHHELD', values },
        };
    }
    const article = /^[aeiou]/i.test(noun) ? 'an' : 'a';
    return {
        text: `I've queued ${article} ${noun} "${name}" as a proposal for review — nothing is created until a reviewer approves it.`,
        sentence: { code: 'PROPOSAL_QUEUED', values },
    };
}

/**
 * The user-facing sentence for a turn that proposed something (#3882).
 *
 * ═══ COMPOSED, NEVER RELAYED ═══
 *
 * The model's own sentence is not used. The funnel's result tells the truth
 * and the system prompt instructs the model to repeat it, but an instruction
 * is not an enforcement: the model could paraphrase, and the paraphrase that
 * matters is "queued for review" about something that was quarantined. Then
 * the asker waits for an approval that cannot arrive and nobody looks at the
 * quarantine — false in the direction that costs most.
 *
 * So the verdict here comes only from WHICH ID ARRAY the funnel put an id in.
 * The title is quoted from the item, exactly as the deterministic keyword path
 * always did, and sanitised the same way.
 *
 * Every branch returns its code beside its English text (Islestone module
 * 6.4a), chosen in the same place, so the sheet's wording in the person's
 * language cannot state another verdict than the text does.
 */
function proposalOutcomeMessage(outcomes: readonly ProposalOutcome[]): SaidSentence {
    const queued = outcomes.flatMap((o) => o.queued);
    const quarantined = outcomes.flatMap((o) => o.quarantined);
    const unreadable = outcomes.some((o) => o.unreadable === true);
    const proposed = proposedWhat(outcomes);
    const { noun } = proposed;

    // An unreadable result is reported as unknown, never as "nothing was
    // created". A row may exist, and claiming otherwise is the one sentence
    // that cannot be walked back.
    if (unreadable) {
        return {
            text:
                `I submitted the ${noun} but could not read back what happened to it. ` +
                `Check the agent-proposals review queue before trying again — it may ` +
                `already be there, and asking twice would queue it twice.`,
            sentence: { code: 'PROPOSAL_UNREADABLE' },
        };
    }

    // ONE item, which is the overwhelmingly common case.
    if (queued.length + quarantined.length === 1) {
        const title = sanitizePlainText(outcomes.flatMap((o) => o.titles)[0] ?? '').slice(0, 200);
        return proposalMessage(quarantined.length === 1, proposed, title);
    }

    if (queued.length === 0) {
        return {
            text:
                `I could not queue ${quarantined.length} ${noun}(s): the content guard ` +
                `withheld them, which it does for material that reads as an instruction ` +
                `rather than as a record. Nothing was created and nothing is awaiting ` +
                `review. Rephrase, or ask an administrator to look at the quarantined items.`,
            sentence: { code: 'PROPOSALS_WITHHELD', values: { count: quarantined.length } },
        };
    }
    if (quarantined.length === 0) {
        return {
            text:
                `I've queued ${queued.length} ${noun}(s) as proposals for review — ` +
                `nothing is created until a reviewer approves them.`,
            sentence: { code: 'PROPOSALS_QUEUED', values: { count: queued.length } },
        };
    }
    // MIXED, and said as two facts rather than one summary. A single number
    // here is what let "3 proposed" stand for a batch that queued one.
    return {
        text:
            `I've queued ${queued.length} ${noun}(s) for review. ${quarantined.length} ` +
            `were withheld by the content guard and did NOT enter the queue — nothing ` +
            `was created for those, and no reviewer will see them.`,
        sentence: { code: 'PROPOSALS_MIXED', values: { queued: queued.length, withheld: quarantined.length } },
    };
}

/** What was proposed: the noun of the English text, and what the sheet finds the review queue's own label by. */
interface ProposedWhat {
    readonly noun: string;
    readonly named: { readonly kind: string; readonly module?: string; readonly action?: string };
}

/**
 * Read from the funnel's own `kind`; for a module's proposal, whose kind says
 * only that it is one, from the action its propose tool queues.
 */
function proposedWhat(outcomes: readonly ProposalOutcome[]): ProposedWhat {
    const known = new Map<string, ProposedWhat>();
    for (const o of outcomes) {
        if (o.kind === 'unknown') continue;
        const action = o.kind === 'MODULE' ? moduleProposalActionOfTool(o.tool) : null;
        known.set(
            action ? o.tool : o.kind,
            action
                ? { noun: action.itemNoun, named: { kind: o.kind, module: action.module, action: action.action } }
                : // `proposalKindNoun` (#5053): `PROCESS_MAP` reads "process map", never "process_map".
                  { noun: proposalKindNoun(o.kind), named: { kind: o.kind } },
        );
    }
    // Several kinds in one turn, or none reported: a neutral noun rather than
    // a guessed one. Naming the wrong entity in a compliance record is worse
    // than naming none.
    return known.size === 1 ? [...known.values()][0]! : { noun: 'item', named: { kind: 'unknown' } };
}

/** Every proposal of the turn, each with its own verdict: the array the funnel put its id in, as for the sentence above. */
function answerProposals(outcomes: readonly ProposalOutcome[]): AnswerProposal[] {
    return outcomes.flatMap((o) => {
        const owner = o.kind === 'MODULE' ? moduleProposalActionOfTool(o.tool)?.module : undefined;
        const as = (status: string) => (id: string) => ({ id, kind: o.kind, status, ...(owner === undefined ? {} : { module: owner }) });
        return [...o.queued.map(as('PENDING')), ...o.quarantined.map(as('QUARANTINED'))];
    });
}

import { describePageContext, PageContextSchema, type PageContext } from '@/app-layer/ai/assistant/page-context';
import { checkGuidanceRoutes, GUIDANCE_ROUTE_REFUSAL, pathTokensIn } from '@/app-layer/ai/assistant/guidance';
import { assistantModuleScope, type AssistantModuleScope } from '@/app-layer/ai/assistant/module-scope';
import { recordsNamedIn, type AnswerRecords, type ModuleReads } from '@/app-layer/ai/assistant/records';
import type { AnswerProposal } from '@/app-layer/ai/assistant/stream-events';
import { assistantSystemPrompt } from '@/app-layer/ai/assistant/system-prompt';

export const AskAssistantSchema = z.object({
    /**
     * The limit is one shared constant (#5054): the browser's counter and
     * refusal read the same number, so they cannot disagree with this schema.
     * A whitespace-only question is refused here rather than reaching the
     * provider, which would refuse it as "the model was unavailable".
     */
    question: z.string().min(1).max(ASSISTANT_QUESTION_MAX_CHARS).regex(/\S/),
    /**
     * What the user is looking at (#3841). OPTIONAL, which is what keeps
     * `/assistant/ask` unchanged for its existing callers (#3822) — an older
     * client that sends only a question behaves exactly as before.
     */
    pageContext: PageContextSchema.optional(),
    /**
     * Earlier exchanges in the conversation (#5054). OPTIONAL for the same
     * reason as the page context: a client that sends only a question behaves
     * exactly as before. Everything in it is the person's own text, an
     * "answer" included, and is guarded as such in `runGoverned`.
     */
    history: AssistantHistorySchema.optional(),
    /**
     * The window's saved chat, `null` before its first saved turn. Its presence
     * says that the caller is a window that shows saved chats; whether anything
     * is saved is decided here (`assistant-chats.ts`). `/assistant/ask` saves
     * nothing.
     */
    chat: z.object({ id: z.string().min(1).max(64).nullable(), hasUnsaved: z.boolean().optional() }).optional(),
    /**
     * The caller is a window that shows what is remembered, with Undo. Without
     * it nothing is, because nobody would see it. `/assistant/ask` remembers
     * nothing.
     */
    showsRemembered: z.boolean().optional(),
});

export interface AssistantAnswer {
    kind: 'answer' | 'proposal';
    message: string;
    /** Present when kind='proposal' — the PENDING agent-proposal awaiting human approval. */
    proposalId?: string;
    proposalKind?: string;
    /**
     * The proposal's own status, so a CALLER can tell queued from quarantined
     * without parsing the message (#3847).
     *
     * `proposalMessage` already says the right thing in prose — a quarantined
     * item is told plainly that nothing was created. But a UI that wants to
     * render a status chip and a link to the review queue would otherwise have
     * to infer the status from that sentence, and the one thing it must never
     * do is call a quarantined proposal queued. Inferring a safety property
     * from prose is how that goes wrong, so the status travels as data.
     */
    proposalStatus?: string;
    /**
     * Every proposal the turn made, queued or withheld, each with its own status
     * (Islestone module 6.4c). The three fields above name the first one queued,
     * and stay for a caller from before this one.
     */
    proposals?: AnswerProposal[];
    /**
     * The server's seal on `message` for this asker (#5054). A client sends it
     * back with the answer as history, so the server's own words are not
     * scanned as though the person had typed them. See `answer-seal.ts`.
     */
    answerSeal?: string;
    /** Present when the server composed `message`: what the sheet words it from. See `sentences.ts`. */
    sentence?: AssistantSentence;
    /**
     * The held modules' pages `message` names (Islestone module 6.4a). Said by
     * the server, which has the manifests; the sheet links the product's own
     * pages from the text, and these from here.
     */
    pages?: string[];
    /**
     * The held modules' records `message` names, and the page of the list it
     * was read from (Islestone module 6.4b): keys and ids this turn's own
     * reads returned, and no word of the records themselves. See `records.ts`.
     */
    records?: AnswerRecords[];
    /**
     * The keys, dates and figures in `message` that stand in nothing this turn
     * read (gate H7), where a module whose records were read asks for it. Never
     * a refusal: a right answer may work something out. See `not-read.ts`.
     */
    notRead?: string[];
    /** The charts and files this turn made from what its tools returned. See `answer-attachments.ts`. */
    attachments?: AnswerAttachment[];
}


/**
 * Seams for the in-process callers that are not a person's request: the Ragas
 * answer stage (`scripts/rag-eval/answer.ts`) and the tests. The `/assistant`
 * routes pass NONE of this — `tests/guards/rag-evaluation-mount-unreachable.test.ts`
 * fails if any file under `src/` calls `askAssistant` with a third argument.
 */
export interface AssistantDeps {
    /**
     * The model client for a resolved choice, in place of the deployment's
     * (`assistantProviderFor`). The residency decision is still made first
     * (`resolveFlueModel`), the specifier still names the model the decision
     * log records, and the transfer gate still runs before the first call;
     * this replaces only the socket the call leaves on. The Ragas answer stage
     * points it at the loopback metering proxy, which holds the key and
     * charges every answer turn to the ragas share; the tests point it at a
     * fake. `null` falls back exactly as an unconfigured deployment does.
     */
    readonly turnProvider?: (choice: { ok: true; specifier: string; residency: 'EXTERNAL' | 'LOCAL_ONLY' }) => AssistantTurnProvider | null;
}

/**
 * Answer a read question from live tenant data, or PROPOSE an action (via the
 * existing agent-proposal queue — never a direct mutation).
 */
export async function askAssistant(
    ctx: RequestContext,
    input: z.infer<typeof AskAssistantSchema>,
    deps: AssistantDeps = {},
): Promise<AssistantAnswer> {
    return runGoverned(
        ctx,
        input.question,
        (question, contextBlock, history, access, standing) =>
            produceAnswer(ctx, access, question, contextBlock, {}, history, deps, standing),
        input.pageContext,
        input.history ?? [],
    );
}

/**
 * THE GOVERNED ORDERING, in one place (#3809).
 *
 * ```
 * enforceFeatureGate -> requireAssistantAccess -> checkRateLimit
 *   -> guardUntrustedInput -> takeGeneration -> <produce> -> guardEgress
 * ```
 *
 * Extracted when the streaming entry point arrived, because the alternative was
 * a second copy of this sequence. Two copies look identical at review time and
 * diverge at the first edit that touches only one — and what would diverge here
 * is the order of the guards, which is the one property this file exists to
 * hold. `tests/unit/usecases/assistant.test.ts` asserts the sequence; it now
 * asserts it for both callers at once.
 *
 * The producer sees a question that has ALREADY passed the input guard, and its
 * output is guarded on the way out. It cannot reorder either.
 */
/**
 * How a turn was actually produced, for the Art 12 row.
 *
 * Reported by the producer rather than assumed by the logger, because the two
 * paths differ in the one way the record must not get wrong: the loop calls a
 * MODEL, and the keyword router calls none. A row naming a provider and model
 * for an answer the deterministic router composed would be a false Art 12
 * record — and false in the direction that matters, since the whole purpose of
 * the row is to say what produced the output.
 */
interface ProducedBy {
    readonly provider: string;
    readonly model: string | null;
    readonly toolCalls: number;
    /**
     * What the turn cost, null when unknown (#3833).
     *
     * ═══ THE ASSISTANT IS METERED SEPARATELY, AND HERE IS WHY ═══
     *
     * `agentMonthlyTokenBudget` is AGENT-scoped by name, and `spentThisMonth`
     * sums `workflowRun.costTokens`. The assistant creates no run, so its spend
     * is invisible to that ceiling — which the roadmap correctly flagged as a
     * second, unbudgeted path.
     *
     * It is NOT folded into that sum. Doing so would silently redefine a
     * setting tenants have already configured: an agent budget would begin
     * refusing agent runs because a human used the assistant, and every other
     * AI feature's spend would start counting too.
     *
     * What bounds it instead: `takeGeneration` already applies
     * `AI_RISK_DAILY_QUOTA` (50 turns per tenant per day by default) and
     * `AI_RISK_USER_RPM` (5 per user per minute). With `MAX_TOKENS` at 8192 per
     * round-trip and the loop capped at 6 iterations, a turn's ceiling is
     * ~49k output tokens and a tenant's day is bounded above by 50 of those.
     * That is a real bound, derived rather than asserted.
     *
     * Input is bounded too, and its figure sits beside the output one: the
     * question and the earlier turns sent with it (#5054) are capped by the
     * schema, and `ASSISTANT_USER_INPUT_CEILING` states their worst case per
     * request, per turn and per tenant-day. `tokensIn` below includes them,
     * because it is the provider's own count.
     *
     * AND HERE IS HOW BIG IT IS (#3918). "Bounded" without a magnitude reads as
     * "safe" when it only means "finite", so the figure belongs beside the
     * reasoning that accepted it: `ASSISTANT_SPEND_CEILING` in
     * `ai/assistant/spend-ceiling.ts` multiplies these three constants out —
     * ~49k output tokens a turn, ~2.5M a tenant-day, ~74M a tenant-month. It is
     * computed from the live constants rather than typed here, so raising any of
     * them moves the stated ceiling instead of quietly invalidating it.
     *
     * And the spend is RECORDED per turn here, so it is visible and
     * attributable even though no ceiling refuses it. An unrecorded cost would
     * be the actual defect; an un-gated but measured one is a decision.
     */
    readonly tokensIn: number | null;
    readonly tokensOut: number | null;
    /**
     * Did this turn read a person's own data (`lib/mcp/personal-reads.ts`)? It
     * decides who may read the answer on the decision log.
     */
    readonly readPersonalData: boolean;
    /** The paths in this turn's tool results (`AssistantToolSet.quotedPaths`). */
    readonly quotedPaths: ReadonlySet<string>;
    /**
     * What this turn read, where the answer is the model's account of it. Empty
     * for a sentence the server composed: what became of a proposal, or that
     * the turn was stopped.
     */
    readonly moduleReads: readonly ModuleReads[];
    /** What each read of this turn asked for and returned, with what it recalled of earlier chats: what the answer may say. */
    readonly read: readonly unknown[];
}

/** What the decision log says of an answer the outbound guard kept from the person. */
const ANSWER_WITHHELD = 'The answer was withheld by the outbound guard. The person saw none of it.';

/** For a producer called without them: what a workspace has at first, and no text. */
const NO_STANDING: AssistantStanding = { settings: ASSISTANT_SETTINGS_DEFAULTS, instructions: null, savesChats: false, memory: null };

async function runGoverned(
    ctx: RequestContext,
    question: string,
    produce: (
        question: string,
        contextBlock: string | null,
        history: readonly AssistantHistoryTurn[],
        access: AssistantAccess,
        standing: AssistantStanding,
    ) => Promise<{ answer: AssistantAnswer; by: ProducedBy }>,
    pageContext?: PageContext,
    history: readonly AssistantHistoryTurn[] = [],
): Promise<AssistantAnswer> {
    await enforceFeatureGate(ctx, 'assistant');
    // The gate asked whether this person has the assistant anywhere; this asks
    // whether they have it HERE, and what for (6.4d). Before the limit is
    // counted, so a refusal costs the workspace nothing.
    const access = await requireAssistantAccess(ctx);
    await checkRateLimit(ctx.tenantId, ctx.userId);

    // The question is untrusted external input — guard before it steers
    // anything. H2 — auto-draft surface: abort on ANY review-required verdict
    // (flag OR block) so an injected prompt never reaches the model/router even
    // under the default balanced guard mode.
    assertNoReviewRequired(await guardUntrustedInput(ctx, question, { source: 'assistant' }));

    // What the person wrote for every question, guarded inside: text of theirs
    // that is refused refuses the question, and says that it was that text.
    const standing = await readAssistantStanding(ctx);

    // The page context is a SIXTH customer-controlled field (#3841), so it is
    // guarded on the same path as the question rather than trusted for having
    // a narrow schema. Its shape forbids most prose; "disregard the above" is
    // only letters and spaces, so shape alone is not the defence.
    //
    // A separate `source` so a refusal says WHICH field carried the injection:
    // "the assistant refused" with no field named is a report that arrives
    // without a reproduction.
    const scope = assistantModuleScope(ctx, access);
    const contextBlock = describePageContext(pageContext, scope);
    if (contextBlock !== null) {
        assertNoReviewRequired(
            await guardUntrustedInput(ctx, contextBlock, { source: 'assistant:page-context' }),
        );
    }

    // ── EARLIER TURNS ARE THE PERSON'S TEXT, AND ARE GUARDED AS SUCH (#5054) ──
    //
    // History comes from the browser, which can send any "answer" it likes, so
    // an earlier assistant turn is no more trusted than the question. Same
    // scanner, same predicate, before anything is produced: a refused history
    // refuses the WHOLE request, exactly as a refused question does. Nothing
    // is dropped silently, because a conversation with a turn quietly removed
    // is one the person did not write.
    //
    // ONE scan over the joined turns (`historyGuardText`): a payload split
    // across two turns is caught, and a refusal writes one audit row. The
    // refusal keeps the guard's message, so its prefix still reads as a guard
    // refusal, and adds a named reason so the stream can say which field it was.
    //
    // EXCEPT the server's own answers. An answer that comes back with a seal
    // this server made for this asker over exactly that text is product
    // output, egress-guarded when it left, and the input rules fire on
    // ordinary assistant prose ("quarantined", "the answer is false"). Scanning
    // it would log an injection attempt against the person for words the
    // product wrote, and lock the conversation. Every question, and every
    // answer without a valid seal, which is what a forged turn is, is scanned.
    if (history.length > 0) {
        const historyText = historyGuardText(history, (t) => isSealedByServer(ctx, t.answer, t.answerSeal));
        const outcome = await guardUntrustedInput(ctx, historyText, { source: HISTORY_GUARD_SOURCE });
        try {
            assertNoReviewRequired(outcome);
        } catch (err) {
            throw new ForbiddenError(err instanceof Error ? err.message : String(err), {
                reason: ASSISTANT_HISTORY_REFUSED,
            });
        }
    }

    // Counted before the model is called, in the step that compares, so of many
    // questions at once only as many are asked as there are places. Every turn that
    // ends stays counted: one whose provider failed is answered with that, and an
    // answer that is withheld below cost the same (issue 6849). A turn that fails
    // altogether was never counted, so it gives its place back.
    const giveBack = await takeGeneration(ctx.tenantId, ctx.userId);
    const startedAt = Date.now();
    // `let`, not `const`: the guidance check below replaces the answer when it
    // names a route the nav cannot vouch for.
    let { answer, by } = await produce(question, contextBlock, history, access, standing).catch(async (err: unknown) => {
        await giveBack();
        throw err;
    });
    recordAiGeneration({ feature: 'assistant' }); // H6 — AI cost visibility

    // ── ART 12 RECORD: ONE ROW PER TURN (#3828) ──
    //
    // The unit is the turn, and the append-only trigger is what settles it: a
    // conversation-level row could not accumulate turns, so it would have to be
    // written once at the end — leaving NO record for a conversation the user
    // abandons, which is the wrong failure for record-keeping. Conversation
    // grouping, when wanted, is `sessionRef` across turn rows.
    //
    // Written AFTER the egress guard, so the summary records what the user was
    // actually allowed to see rather than what the model first produced; of an
    // answer the guard withheld, only that it was.
    //
    // Best-effort: a logging failure must not deny the user their answer. The
    // row is the record of a decision already made, not a precondition for it.
    const record = async (outputSummary: string): Promise<void> => {
        try {
            await runInTenantContext(ctx, (db) =>
                logAiDecision(db, ctx, {
                    feature: 'assistant',
                    provider: by.provider,
                    model: by.model,
                    // The history is BOUND by the digest, never stored: the row is
                    // the record of the whole input the model saw, and the text
                    // itself is kept nowhere the question is not. With no history
                    // the input is `{ question }` exactly as before, so an existing
                    // digest does not move.
                    // Nor with no standing instructions and nothing remembered, which are bound the same way.
                    sanitizedInput: {
                        question: sanitizePlainText(question),
                        ...(history.length === 0
                            ? {}
                            : {
                                  history: history.map((t) => ({
                                      question: sanitizePlainText(t.question),
                                      answer: sanitizePlainText(t.answer),
                                  })),
                              }),
                        ...(standing.instructions === null ? {} : { instructions: standing.instructions }),
                        ...(standing.memory?.length ? { memory: standing.memory } : {}),
                    },
                    outputSummary,
                    latencyMs: Date.now() - startedAt,
                    tokensIn: by.tokensIn,
                    tokensOut: by.tokensOut,
                    sessionRef: ctx.requestId,
                    // No step ever reviews an assistant answer: it goes straight to
                    // the person who asked. Written terminal, so the log does not
                    // carry it as "awaiting review" for ever (#4896, owner decision
                    // 2026-11-01).
                    humanOutcome: 'AUTONOMOUS',
                    // An earlier turn may have read a module's record, and nothing
                    // sent back with it says so; an answer can repeat it.
                    readPersonalData:
                        by.readPersonalData || (history.length > 0 && (ctx.heldModules?.length ?? 0) > 0),
                }),
            );
        } catch (err) {
            logger.warn('assistant: decision log write failed', {
                component: 'assistant',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    };

    // Guard the outbound message before it leaves the boundary.
    // With it what a list left out (roadmap 7.3): the model's words too, shown below the answer as they are.
    const leftOut = by.moduleReads.flatMap((read) => read.shown?.leftOut ?? []);
    // And the charts and files: their titles are the model's words, and their rows the workspace's.
    const attached = answer.attachments;
    const outbound = await guardEgress(ctx, { message: answer.message, ...(leftOut.length > 0 ? { leftOut } : {}), ...(attached === undefined ? {} : { attachments: attached }) }, {
        source: 'assistant:outbound',
    });
    if (outbound.blocked) await record(ANSWER_WITHHELD);
    assertGuardAllowed(outbound);

    // ── GUIDANCE MUST STAY INSIDE THE REAL IA (#3845) ──
    //
    // The route table is in the prompt, which makes naming a path recall-free
    // — but an instruction is not an enforcement, so the answer is checked.
    // A path the nav cannot vouch for replaces the ANSWER rather than being
    // stripped from it: deleting the path would leave the surrounding
    // sentence ("open and read the panel on the right") reading as though a
    // screen exists, which is the same wrong belief with the evidence
    // removed.
    //
    // Deliberately AFTER the egress guard and BEFORE the decision-log row, so
    // what gets recorded is what the user was actually shown.
    //
    // NOT a proposal outcome (#5317). That sentence is COMPOSED by
    // `proposalOutcomeMessage` from the funnel's result, not written by the
    // model, so it names no screen — only the item's title, which the person
    // chose and may contain a path ("missing auth on /api/upload"). Replacing
    // it hid a proposal that exists, inviting a second, duplicate request.
    const composedProposalOutcome = answer.kind === 'proposal' || answer.proposalStatus !== undefined;
    //
    // NOR a path the answer only repeats (Islestone module 6.4a): one in what
    // the person sent, or in what a tool returned this turn. An item called
    // "Fix /api/login" is the workspace's own data, and replacing the answer
    // that names it kept a person from asking about it at all. A repeated path
    // is text; only a page of the product becomes a link.
    const quoted = new Set([
        ...by.quotedPaths,
        ...[question, contextBlock ?? '', standing.instructions ?? '', ...(standing.memory ?? []), ...history.flatMap((t) => [t.question, t.answer])].flatMap(pathTokensIn),
    ]);
    const guidance = composedProposalOutcome
        ? { ok: true as const }
        : checkGuidanceRoutes(answer.message, { product: scope.compliance, routes: scope.routes, quoted });
    if (!guidance.ok) {
        logger.warn('assistant.guidance_route_refused', {
            tenantId: ctx.tenantId,
            unknownRoutes: guidance.unknownRoutes,
        });
        answer = { kind: 'answer', message: GUIDANCE_ROUTE_REFUSAL, sentence: { code: 'SCREEN_NOT_VERIFIED' } };
    } else if (!composedProposalOutcome) {
        const pages = pathTokensIn(answer.message).filter((p) => scope.routes.includes(p));
        const records = recordsNamedIn(answer.message, by.moduleReads);
        // Not `scope`'s modules: one that is held and was not read says nothing of this answer.
        const notRead = by.moduleReads.some((r) => MODULE_ASSISTANTS[r.module]?.namesNotRead)
            ? await notReadBy(ctx, answer.message, {
                  results: by.read,
                  texts: [question, contextBlock ?? '', standing.instructions ?? '', ...(standing.memory ?? []), ...history.flatMap((t) => [t.question, t.answer])],
              })
            : [];
        answer = {
            ...answer,
            ...(pages.length > 0 ? { pages } : {}),
            ...(records.length > 0 ? { records } : {}),
            ...(notRead.length > 0 ? { notRead } : {}),
        };
    }

    await record(answer.message);
    // Sealed LAST, over exactly the text the person is shown (after the
    // guidance check may have replaced it), so the seal vouches for that text.
    return { ...answer, answerSeal: sealAssistantAnswer(ctx, answer.message) };
}

/** The non-streaming producer: action intents propose, everything else answers. */
async function produceAnswer(
    ctx: RequestContext,
    access: AssistantAccess,
    question: string,
    contextBlock: string | null = null,
    /**
     * Streaming observers, threaded through to the loop (#3899).
     *
     * Empty by default, so the `/assistant/ask` caller is unchanged. The
     * streaming surface used to re-implement a SUBSET of this function and so
     * could not reach the propose branches below at all — the UI rendered a
     * queued-proposal block that nothing could ever produce. One producer for
     * both surfaces, which is the argument `runGoverned` makes one level up:
     * the sequence exists once so two callers cannot drift, and this is the
     * drift that happened a level beneath it.
     */
    observe: ToolLoopObservers = {},
    /**
     * Earlier turns, already guarded (#5054). Reaches the model only: the
     * keyword fallback answers from the question alone, as it always did.
     */
    history: readonly AssistantHistoryTurn[] = [],
    deps: AssistantDeps = {},
    /** The workspace's switches and the asker's own instructions, already guarded. The model only, as the history is. */
    standing: AssistantStanding = NO_STANDING,
): Promise<{ answer: AssistantAnswer; by: ProducedBy }> {
    const q = question.toLowerCase();
    let answer: AssistantAnswer;
    let by: ProducedBy = DETERMINISTIC;

    // Which policy-card version governs a proposal queued from here. The
    // assistant speaks for a HUMAN — `ctx.agentId` is absent on a session
    // context — so this resolves to `NO_POLICY_CARD` without a query. Written
    // anyway rather than left NULL: "no card governed this" and "this row
    // predates pinning" are different facts, and the queue is one table whose
    // rows come from both an agent and a person.
    // NO policy-card pin computed here any more (#3882).
    //
    // It has not been lost — it MOVED, and to a better place. `runProposeTool`
    // pins `pinFromCard(inv.policyCard?.inForce)`: the version that AUTHORIZED
    // this call, taken from the invocation the gate already checked. The pin
    // this line used to compute was a fresh `resolvePolicyCardPin` read, which
    // answers "what is in force now" — a different claim, and the funnel's own
    // comment says why that difference matters: between the gate and the write
    // an operator can have edited the card.

    // ── EVERY intent goes through the loop now (#3882) ──
    //
    // The two keyword propose branches that used to sit here are GONE, not
    // kept as a fallback. They matched a verb and a noun — "raise a finding
    // about X" — and anything phrased differently was answered as a read
    // question, so the capability was reachable only by guessing the pattern.
    //
    // Deleting them rather than leaving them in front of the loop is the point.
    // With both, the keyword branch would win whenever its regex happened to
    // match, so the two producers would disagree on which phrasings propose
    // and a user would get a proposal or an answer depending on their wording.
    // One path means one behaviour.
    //
    // What is NOT lost: the sentence stays deterministic. The loop's propose
    // outcomes are composed by `proposalOutcomeMessage` from the funnel's own
    // id arrays, never from the model's prose — see that function's header.
    const loop = await answerFromToolLoop(ctx, access, question, observe, contextBlock, history, deps, standing);
    if (loop.answer !== null) {
        answer = loop.answer;
        by = loop.by;
    } else if (!access.compliance) {
        // The router below counts the compliance records, which are nothing to
        // a person whose assistant is about a module alone (6.4d).
        answer = unansweredAboutModules(assistantModuleScope(ctx, access), loop.by !== null);
        by = loop.by ?? DETERMINISTIC;
    } else {
        // The deterministic router, still the fallback when no model is
        // configured. It answers READ questions only, which is honest: with no
        // model there is nothing to turn a request into a proposal.
        answer = await answerFromKeywords(ctx, q);
    }

    return { answer, by };
}

/**
 * The provenance of an answer no model produced.
 *
 * Named rather than inlined so the Art 12 row says `deterministic` explicitly
 * instead of carrying an empty provider that a reader would have to interpret.
 * "No model was called" and "we did not record which model" are different
 * facts, and only one of them is true here.
 */
const DETERMINISTIC: ProducedBy = {
    provider: 'deterministic',
    model: null,
    toolCalls: 0,
    // Zero, not null: a path that calls no model is KNOWN to have cost nothing.
    tokensIn: 0,
    tokensOut: 0,
    // It reads counts, never a record's own words.
    readPersonalData: false,
    quotedPaths: new Set(),
    moduleReads: [],
    read: [],
};

/**
 * The deterministic read router — still here, now as the FALLBACK.
 *
 * `assistant.ts` called this "the first cut", and #3808 replaced it as the
 * PRIMARY path rather than deleting it. Deleting it would regress a tenant who
 * has the assistant enabled and no model configured: today they get real
 * answers from live posture data, and refusing them instead would be a
 * regression dressed as a feature.
 *
 * It is also what makes the assistant the legitimate exception to
 * `resolveFlueModel`'s refuse-rather-than-fall-back rule. That rule exists
 * because "there is no deterministic substitute for a model call" — true for an
 * agent run, false here. This IS the substitute, and it answers from the same
 * RLS-scoped data the loop would read.
 */
async function answerFromKeywords(ctx: RequestContext, q: string): Promise<AssistantAnswer> {
    const { stats } = await getDashboardData(ctx);
    // The code is what the sheet words it from (6.4d): this answer is the
    // server's own sentence like a refusal is, and it was English for everybody.
    const say = (message: string, code: AssistantSentence['code'], values: AssistantSentence['values'] = {}): AssistantAnswer => ({
        kind: 'answer',
        message,
        sentence: { code, values },
    });
    const { controls, risks, highRisks, openFindings, openTasks, evidence, pendingEvidence, overdueEvidence } = stats;

    if (/\bhigh[-\s]?risk|top risk|critical risk/.test(q)) {
        return say(`You have ${highRisks} high-severity risk(s) (inherent score ≥ 15) out of ${risks} total.`, 'COUNT_HIGH_RISKS', { high: highRisks, total: risks });
    }
    if (/\brisk/.test(q)) {
        return say(`You have ${risks} risk(s) on the register, ${highRisks} of them high-severity.`, 'COUNT_RISKS', { high: highRisks, total: risks });
    }
    if (/\bfinding/.test(q)) {
        return say(`You have ${openFindings} open finding(s).`, 'COUNT_FINDINGS', { count: openFindings });
    }
    if (/\btask|remediat|action item/.test(q)) {
        return say(`You have ${openTasks} open task(s) in progress.`, 'COUNT_TASKS', { count: openTasks });
    }
    if (/\bevidence/.test(q)) {
        return say(
            `You have ${evidence} evidence item(s); ${pendingEvidence} awaiting review and ${overdueEvidence} overdue for re-review.`,
            'COUNT_EVIDENCE',
            { total: evidence, pending: pendingEvidence, overdue: overdueEvidence },
        );
    }
    if (/\bcontrol|coverage|soc\s?2|iso|posture|status|summary|overview/.test(q)) {
        return say(
            `Posture: ${controls} control(s), ${risks} risk(s) (${highRisks} high), ${openFindings} open finding(s), ${openTasks} open task(s), ${evidence} evidence item(s).`,
            'COUNT_ALL',
            { controls, risks, high: highRisks, findings: openFindings, tasks: openTasks, evidence },
        );
    }
    // No offer to queue actions (#5317): this router runs only when no model is
    // configured, and without a model nothing here can turn a request into a
    // proposal, however it is phrased.
    return say(
        'I can answer read questions about your posture (high risks, open findings, tasks, evidence status, control coverage). What would you like to know?',
        'COUNTS_ON_OFFER',
    );
}

/** The person's day in their own zone. */
async function todayOf(ctx: RequestContext): Promise<string> {
    return localDateOf(new Date(), await runInTenantContext(ctx, (db) => ownReminderTimeZone(db, ctx)));
}

/** That day, for a module whose questions turn on it (#6958). */
async function withToday(ctx: RequestContext, scope: AssistantModuleScope): Promise<AssistantModuleScope> {
    return scope.modules.some((m) => m.assistant.needsToday) ? { ...scope, today: await todayOf(ctx) } : scope;
}

/** What an answer says and the turn did not read (gate H7). It is a note beside the answer, so the answer is not lost where it cannot be made. */
async function notReadBy(ctx: RequestContext, answer: string, read: Omit<WhatWasRead, 'today'>): Promise<string[]> {
    try {
        const said = notReadIn(answer, { ...read, today: await todayOf(ctx) });
        if (said.length > 0) logger.info('assistant.not_read', { component: 'assistant', tenantId: ctx.tenantId, count: said.length });
        return said;
    } catch (err) {
        logger.error('assistant.not_read_failed', { component: 'assistant', tenantId: ctx.tenantId, error: err instanceof Error ? err.name : 'unknown' });
        return [];
    }
}

/**
 * What a person whose assistant is about a module alone is told when nothing
 * was answered (Islestone module 6.4d): that no model is there to ask, or that
 * the one asked said nothing, and where their work is. No count and no record:
 * a module declares pages to the assistant, not questions it can answer itself.
 */
function unansweredAboutModules(scope: AssistantModuleScope, asked: boolean): AssistantAnswer {
    const pages = scope.modules.flatMap((m) => Object.values(m.assistant.recordPages)).filter((page) => scope.routes.includes(page));
    const message = asked
        ? 'The language model gave no answer to this question. Try asking it another way.'
        : 'No AI model is available in this workspace, so the assistant cannot answer questions here.';
    return {
        kind: 'answer',
        // The addresses stand in the text because the links under an answer are read out of it.
        message: pages.length === 0 ? message : `${message} You can look for yourself: ${pages.join(', ')}.`,
        sentence: { code: asked ? 'NOTHING_SAID' : 'NO_MODEL', values: { pages: pages.length } },
    };
}

/**
 * Answer through the LLM tool-use loop, or `answer: null` to fall back (#3808).
 * `by` then says why: `null` where there was no model to ask, and what the turn
 * cost where one was asked and said nothing.
 *
 * ═══ WHAT BOUNDS WHAT THIS CAN READ ═══
 *
 * `resolveMcpInvocation(ctx)` on a session context yields `agentId: null`, so
 * `grantedTools` is null and the deny-by-default exposure term is SKIPPED
 * rather than narrowed — `workflow-runs.ts` calls that state "the worse one"
 * for an unbound caller. The binding filter is the one `loadableReadTools`
 * applies last: `canSee(inv, t.authorize.keys)`, the ACTING CONTEXT's own
 * permission keys.
 *
 * So the loop is offered exactly the tools this user could call themselves, and
 * every call runs under their own `RequestContext`. The assistant cannot
 * out-read its asker, and there is no service-account path to make it able to.
 *
 * READ TOOLS ONLY, deliberately — see the note on `readOnly` below.
 */
interface ToolLoopObservers {
    readonly signal?: AbortSignal;
    readonly onToolCall?: (name: string) => void;
    readonly onToolResult?: (name: string, ok: boolean, truncated: boolean) => void;
    /** `limit` is the bound the halt names, in the sentence's own unit, or `null` where it names none; `flagged` the records a guard's halt names. */
    readonly onHalt?: (outcome: LoopOutcome, notice: string, limit: number | null, flagged: readonly string[]) => void;
    /** Something the person said was kept. Nothing is where nobody is there to be told. */
    readonly onRemembered?: (memory: { readonly id: string; readonly text: string }) => void;
    /** The saved chat the question is in, which a search of the others leaves out. */
    readonly chatId?: string | null;
    /** Earlier chats were given to the model, and what they may repeat. */
    readonly onRecalled?: (cover: ChatCover) => void;
}

/**
 * The named reason on the refusal a turn gets when it would send a
 * business-system connection's rows to an external model with no
 * acknowledgement on record (#3872; owner decision 2026-11-16). The stream
 * reads it to say what happened; the `/ask` route returns it in the 403.
 */
export const ASSISTANT_EXTERNAL_AI_TRANSFER_REFUSED = 'EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED';

/** The two per-tenant postures a turn needs, read together. */
interface AssistantPostures {
    readonly residency: FlueModelSelection;
    readonly acknowledgement: ExternalAiAcknowledgement;
}

/**
 * The tenant's residency terms and its business-data transfer acknowledgement,
 * in ONE read, as both run drivers' `posturesFor` read them (#5364). One read
 * so the two cannot disagree: a residency read from one moment and an
 * acknowledgement from another could clear a turn that neither moment would
 * have cleared. `EXTERNAL_AI_ACK_SELECT` stays separate from `RESIDENCY_SELECT`
 * for the reason its docblock gives, and is spread beside it here.
 *
 * THROUGH `runInTenantContext`, not the global client.
 * `tests/unit/no-direct-prisma.test.ts` forbids a usecase importing
 * `@/lib/prisma`, and the read is tenant-scoped, so it belongs inside the RLS
 * context like every other read on this path.
 */
async function assistantPosturesFor(ctx: RequestContext): Promise<AssistantPostures> {
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { ...RESIDENCY_SELECT, ...EXTERNAL_AI_ACK_SELECT },
        }),
    );
    return { residency: residencyTermsFrom(settings), acknowledgement: acknowledgementFrom(settings) };
}

/** Turns whose text says that nothing was answered from what was read, so it offers nothing of that either. */
const NO_ACCOUNT: ReadonlySet<LoopOutcome> = new Set<LoopOutcome>(['halted-provider-unavailable', 'halted-guard-review']);

async function answerFromToolLoop(
    ctx: RequestContext,
    access: AssistantAccess,
    question: string,
    observe: ToolLoopObservers = {},
    contextBlock: string | null = null,
    history: readonly AssistantHistoryTurn[] = [],
    deps: AssistantDeps = {},
    standing: AssistantStanding = NO_STANDING,
): Promise<{ answer: AssistantAnswer; by: ProducedBy } | { answer: null; by: ProducedBy | null }> {
    const postures = await assistantPosturesFor(ctx);
    // AI sovereignty: the residency posture decides the model, and LOCAL_ONLY
    // short-circuits before any external consideration — including the
    // transfer gate below, which a turn that calls no model never reaches.
    // Never `setProvider` — see the header on `tool-loop.ts` for why a race
    // here is a cross-tenant egress rather than a flake.
    const choice = resolveFlueModel(postures.residency);
    const configured = choice.ok
        ? deps.turnProvider !== undefined
            ? deps.turnProvider(choice)
            : assistantProviderFor(choice, env)
        : null;
    if (!choice.ok || configured === null) {
        // Said, not silent: an operator reading the logs of a deployment whose
        // assistant answers only from the keyword router must be able to see
        // why no model was asked. The reason is a closed configuration value.
        logger.info('assistant.model_not_configured', {
            component: 'assistant',
            reason: choice.ok ? 'NO_TOOL_USE_PROVIDER' : choice.reason,
        });
        return { answer: null, by: null };
    }
    // A provider failure degrades the turn to `halted-provider-unavailable`
    // inside the loop, which keeps no error by design (the user is told the
    // model was unavailable, nothing more). Logged here, once per failed call,
    // so the cause — a refused key, a missing workspace header, an unknown
    // model — is visible to whoever runs the deployment. The message is the
    // provider's own error (status and the vendor's first 200 characters),
    // never the question or the system prompt.
    const provider: AssistantTurnProvider = {
        complete: async (req) => {
            try {
                return await configured.complete(req);
            } catch (err) {
                // A client that hung up is not a provider fault.
                if (req.signal?.aborted) throw err;
                logger.warn('assistant.provider_error', {
                    component: 'assistant',
                    specifier: choice.specifier,
                    error: (err instanceof Error ? err.message : String(err)).slice(0, 300),
                });
                throw err;
            }
        },
    };

    // What it proposes names the person who asked, so they can be shown it where they asked (6.4c).
    const inv = await resolveMcpInvocation(ctx, { askedInAssistant: true });
    // `readOnly: false` (#3882). The propose surface is offered to the MODEL
    // now, not merely to the adapter — the keyword intents that used to own
    // proposing are gone, so this is the only path to a proposal.
    //
    // WHERE QUARANTINE HONESTY LIVES, now that the ACTION branches are gone
    // (#3916). It is `proposalOutcomeMessage`, which composes the sentence from
    // the funnel's own id arrays rather than from the model's prose — so a
    // QUARANTINED item is still never described as queued. The comment removed
    // here attributed that property to the deleted branches, which would have
    // sent a reader to restore the wrong mechanism.
    //
    // Except for a person who could never see one accepted (6.4d), and for one
    // whose assistant is about a module, who is offered that module's tools.
    const set = assistantTools(inv, { readOnly: !access.proposes, ...(access.compliance ? {} : { onlyModules: access.modules }) });

    const attached = attachmentTools(set.results);
    const attaches = set.tools.length > 0 && standing.settings.attachments;
    const { onRemembered } = observe;
    const saves = standing.memory !== null && onRemembered !== undefined;
    let remembered = false;
    /** The text of earlier chats this turn was given. */
    const recalled: string[] = [];
    const tools = [
        ...set.tools,
        ...(attaches ? attached.tools : []),
        ...(saves
            ? [
                  memoryTool({
                      question,
                      hasRead: () => set.results().length > 0 || recalled.length > 0,
                      save: async (words, aboutSomebodyElse) => {
                          const kept = await rememberFromQuestion(ctx, words, aboutSomebodyElse, () => observe.signal?.aborted === true);
                          if (kept.saved) {
                              remembered = true;
                              onRemembered({ id: kept.memory.id, text: kept.memory.text });
                          }
                          return kept;
                      },
                  }),
              ]
            : []),
        ...(standing.savesChats
            ? [
                  chatsTool(async (words) => {
                      const { cover, ...earlier } = await findInMyChats(ctx, access, words, observe.chatId ?? null);
                      recalled.push(...earlier.found.flatMap((f) => [f.question, f.answer ?? '']));
                      observe.onRecalled?.(cover);
                      return earlier;
                  }),
              ]
            : []),
    ];

    // ── ROUTING AN ERP'S ROWS OUTSIDE THE DEPLOYMENT IS A TRANSFER (#3872) ──
    //
    // Asked here for the reasons both run engines ask it where they do (#5364;
    // owner decision 2026-11-16 for the assistant): AFTER the offer, because a
    // tool withheld from it transfers nothing, and BEFORE the loop's first
    // model call, because after one the transfer this gate exists to refuse has
    // happened. A session user is offered no external tool (no grants), so this
    // passes for them; an API key bound to a registered agent is offered that
    // agent's granted external tools, and that is the case it refuses.
    //
    // ONCE PER TURN, over the offered set, as the engines judge it once per
    // run. The set cannot change inside a turn: `runAssistantLoop` is handed
    // `set.tools` once and offers the same array on every round trip, and the
    // provider replays the same `tools` (a changed tools array would also break
    // the replayed thinking blocks' prefix). The acknowledgement travels with
    // the turn, read once above, for the reason the drivers give: the question
    // is what permitted this turn.
    //
    // The whole turn refuses, never by dropping the business-system tools and
    // answering anyway, and never by falling back to the keyword router: an
    // answer about an ERP the assistant was silently stopped from reading is
    // worse than a refusal that says why.
    const transferRefusal = externalResidencyRefusal({
        providerId: providerIdOf(choice.specifier),
        offered: set.externalConnections.map((c) => ({
            name: c.connectionName,
            connectionId: c.connectionId,
            connectionName: c.connectionName,
            reachesBusinessSystem: c.reachesBusinessSystem,
        })),
        acknowledgement: postures.acknowledgement,
        enginePrefix: 'assistant',
    });
    if (transferRefusal) {
        // A count, never the names or the question: the names reach the caller
        // in the refusal itself, and the log is the operator's signal that the
        // gate is firing.
        logger.warn('assistant.external_ai_transfer_refused', {
            component: 'assistant',
            tenantId: ctx.tenantId,
            connections: transferRefusal.connectionNames.length,
        });
        throw new ForbiddenError(transferRefusal.message, {
            reason: ASSISTANT_EXTERNAL_AI_TRANSFER_REFUSED,
            connectionNames: transferRefusal.connectionNames,
        });
    }

    const result = await runAssistantLoop({
        provider,
        specifier: choice.specifier,
        system: assistantSystemPrompt(
            contextBlock,
            offeredProposeKinds(set.tools),
            history.length > 0,
            await withToday(ctx, assistantModuleScope(ctx, access, set.tools)),
            ctx.userId,
            attaches,
            standing.instructions !== null,
            { listed: (standing.memory?.length ?? 0) > 0, saves },
            standing.savesChats,
        ),
        // The guard scanned the original text; the model gets it with any forged
        // turn boundary made plain, because a tenant in `audit` mode lets a
        // flagged message through.
        // With what the person wrote for every question before it.
        question: withStandingText(question, standing.instructions, standing.memory ?? []),
        // Sent as earlier user and assistant messages on every round trip.
        // Never into the system prompt: that is the one place untrusted text
        // must not go.
        priorTurns: history.map((t) => ({
            ...t,
            question: defangTurnMarkers(t.question),
            answer: defangTurnMarkers(t.answer),
        })),
        tools,
        guardTripped: set.reviewRequired,
        flaggedRecords: set.flaggedRecords,
        stopped: () => assistantStopped(ctx),
        signal: observe.signal,
        // LIVE, per dispatch (#3886). These used to be replayed from
        // `result.calls` AFTER the loop returned: the events arrived in the
        // right order with the right names, and all of them arrived together
        // just before the answer — so the `tool_call` event that exists to
        // explain a pause arrived after the pause had already happened.
        //
        // The replay loop that used to sit here is GONE rather than kept
        // alongside: with both, every call would be announced twice, and a
        // duplicate `tool_call` reads to a client as a second lookup the
        // assistant never made.
        onToolCall: observe.onToolCall,
        onToolResult: observe.onToolResult,
    });

    // What an earlier chat says may repeat a record of one person's, and is that person's own.
    // An answer to which nothing was read can only repeat what the person wrote or was told
    // before. Their standing instructions and what is remembered of them are theirs alone, and
    // an earlier answer may have repeated either: its text is then not for other readers of the log.
    const personal = standing.instructions !== null || (standing.memory?.length ?? 0) > 0 || remembered;
    const readPersonalData = hasReadPersonalData(inv) || recalled.length > 0 || ((personal || history.length > 0) && set.results().length === 0);
    // A path an earlier chat names is repeated, not invented.
    const quotedPaths = new Set([...set.quotedPaths(), ...recalled.flatMap(pathTokensIn)]);

    if (result.outcome !== 'answered') {
        const flagged = result.outcome === 'halted-guard-review' ? set.flaggedRecords() : [];
        const notice = haltNotice(result.outcome, DEFAULT_LOOP_BOUNDS, flagged);
        if (notice !== null) observe.onHalt?.(result.outcome, notice, haltLimit(result.outcome, DEFAULT_LOOP_BOUNDS), flagged);
    }

    // An empty answer is not an answer. Falling back rather than returning
    // nothing, so a model that said nothing useful does not become a blank
    // reply the user reads as a hang.
    // ── A PROPOSAL'S SENTENCE IS COMPOSED, NOT RELAYED (#3882) ──
    //
    // Checked BEFORE the empty-text fallback: a turn that proposed and then
    // said nothing still proposed, and falling through to the keyword router
    // would answer a read question about a write that already happened.
    const proposals = set.proposals();
    if (proposals.length > 0) {
        const queuedId = proposals.flatMap((o) => o.queued)[0];
        const kindOf = proposals.find((o) => o.queued.length > 0)?.kind;
        const said = proposalOutcomeMessage(proposals);
        const made = answerProposals(proposals);
        return {
            answer: {
                // `proposal` only when something is actually AWAITING REVIEW.
                // An all-quarantined turn created nothing a reviewer will see,
                // so calling it a proposal would be the same false claim in a
                // different field.
                kind: queuedId === undefined ? 'answer' : 'proposal',
                message: said.text,
                sentence: said.sentence,
                ...(queuedId === undefined ? {} : { proposalId: queuedId }),
                ...(kindOf === undefined || kindOf === 'unknown' ? {} : { proposalKind: kindOf }),
                ...(proposals.some((o) => o.quarantined.length > 0)
                    ? { proposalStatus: 'QUARANTINED' }
                    : queuedId === undefined
                      ? {}
                      : { proposalStatus: 'PENDING' }),
                ...(made.length === 0 ? {} : { proposals: made }),
            },
            by: {
                provider:
                    choice.specifier.slice(0, Math.max(0, choice.specifier.indexOf('/'))) ||
                    'unknown',
                model: choice.specifier.slice(choice.specifier.indexOf('/') + 1) || null,
                toolCalls: result.calls.length,
                tokensIn: result.tokensIn,
                tokensOut: result.tokensOut,
                readPersonalData,
                quotedPaths,
                moduleReads: [],
                read: [],
            },
        };
    }

    const by: ProducedBy = {
        // The specifier is `<provider-id>/<model-id>`; both halves are
        // recorded rather than the whole string, because the Art 12 row
        // asks which model, and a reader should not have to parse.
        provider: choice.specifier.slice(0, Math.max(0, choice.specifier.indexOf('/'))) || 'unknown',
        model: choice.specifier.slice(choice.specifier.indexOf('/') + 1) || null,
        toolCalls: result.calls.length,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        readPersonalData,
        quotedPaths,
        moduleReads: NO_ACCOUNT.has(result.outcome) ? [] : set.moduleReads(),
        read: [...set.results().map(({ args, data }) => ({ args, data })), ...recalled],
    };
    if (result.text.trim() === '') return { answer: null, by: { ...by, moduleReads: [] } };
    // Stopped before the first call: the record of the turn names no model, since none was asked.
    const attachments = NO_ACCOUNT.has(result.outcome) ? [] : [...attached.attachments()];
    return {
        answer: { kind: 'answer', message: result.text, ...(attachments.length === 0 ? {} : { attachments }) },
        by: result.iterations === 0 ? DETERMINISTIC : by,
    };
}

/**
 * What the model is told it is, and what it may not do.
 *
 * The prohibitions are the load-bearing half. Each one names a failure the
 * surrounding code cannot prevent on its own: the funnels stop an unpermitted
 * READ, but nothing except this text stops the model inventing a control status
 * when a read FAILED, or describing a quarantined proposal as queued.
 */
/**
 * The STREAMING entry point (#3809).
 *
 * ═══ ONE COPY OF THE GOVERNED ORDERING, NOT TWO ═══
 *
 * The sequence `askAssistant` runs — feature gate, rate limit, input guard,
 * answer, egress guard, record — is the thing this file exists to get right,
 * and two copies of it would be two chances to drift. So the ordering lives
 * once, in `runGoverned` below, and both entry points pass it a producer.
 *
 * Writing a second sequence here would have been the easier diff and the worse
 * one: the copies look identical at review time and diverge at the first edit
 * that touches only one of them.
 *
 * ═══ WHAT STREAMS TODAY, STATED PLAINLY ═══
 *
 * LIFECYCLE events stream: `thinking`, each `tool_call` by name, each
 * `tool_result` with its truncation flag, then the answer, then `done`. A
 * refusal or a halt arrives as its own event with a reason.
 *
 * The ANSWER TEXT arrives as one `answer` event rather than token deltas,
 * because no provider in this codebase streams — verified: zero matches for
 * `stream: true` across `src/app-layer/ai/**`. Token deltas need an SSE parser
 * per provider, which is its own capability and its own tests. The user sees
 * progress throughout either way, which is what stops a pause reading as a
 * hang; they do not yet see the answer assemble word by word.
 */
export interface StreamAssistantOptions {
    readonly emit: (event: AssistantStreamEvent) => void;
    readonly signal?: AbortSignal;
}

export async function streamAssistant(
    ctx: RequestContext,
    input: z.infer<typeof AskAssistantSchema>,
    opts: StreamAssistantOptions,
): Promise<void> {
    // What the window is sent, kept for as long as the turn: it is what a saved turn holds.
    const sent: AssistantStreamEvent[] = [];
    const emit = (event: AssistantStreamEvent): void => {
        sent.push(event);
        opts.emit(event);
    };
    const asked: { access?: AssistantAccess; standing?: AssistantStanding; recalled?: ChatCover } = {};
    try {
        const answer = await runGoverned(
            ctx,
            input.question,
            async (question, contextBlock, history, access, standing) => {
                Object.assign(asked, { access, standing });
                emit({ type: 'thinking' });
                // `produceAnswer`, NOT a re-implementation of part of it (#3899).
                //
                // This used to call `answerFromToolLoop` and fall back to
                // `answerFromKeywords` directly. Both of those answer READ
                // questions — the loop runs `readOnly: true` — so the propose
                // intents, which live only in `produceAnswer`, were unreachable
                // from the streaming route. The UI shipped a queued-proposal
                // block that nothing could produce, and `/assistant/ask` held
                // the only path that could, with no caller.
                return produceAnswer(ctx, access, question, contextBlock, {
                    signal: opts.signal,
                    onToolCall: (name) => emit({ type: 'tool_call', name }),
                    onToolResult: (name, ok, truncated) =>
                        emit({ type: 'tool_result', name, ok, truncated }),
                    onHalt: (outcome, notice, limit, flagged) =>
                        emit({ type: 'halt', outcome, notice, ...(limit === null ? {} : { limit }), ...(flagged.length === 0 ? {} : { flagged }) }),
                    chatId: input.chat?.id,
                    onRecalled: (cover) => (asked.recalled = asked.recalled === undefined ? cover : joinedCover(asked.recalled, cover)),
                    ...(input.showsRemembered ? { onRemembered: ({ id, text }) => emit({ type: 'remembered', id, text }) } : {}),
                }, history, {}, standing);
            },
            // The STREAMING surface gets the page context too. Threading it on
            // the ask path only would have been the subtler half-delivery: the
            // UI built in this prompt streams, so the context would have been
            // live in tests and absent in the product.
            input.pageContext,
            input.history ?? [],
        );

        emit({
            type: 'answer',
            text: answer.message,
            ...(answer.answerSeal === undefined ? {} : { seal: answer.answerSeal }),
            ...(answer.sentence === undefined ? {} : { sentence: answer.sentence }),
            ...(answer.pages === undefined ? {} : { pages: answer.pages }),
            // The proposal travels as structured data so the UI can render
            // "queued" with a link, or "not queued" with none, without
            // reading the sentence (#3847).
            ...(answer.kind === 'proposal' && answer.proposalId !== undefined
                ? {
                      proposal: {
                          id: answer.proposalId,
                          kind: answer.proposalKind ?? 'unknown',
                          status: answer.proposalStatus ?? 'unknown',
                      },
                  }
                : {}),
            ...(answer.proposals === undefined ? {} : { proposals: answer.proposals }),
        });
        if (answer.records !== undefined) emit({ type: 'records', records: answer.records });
        if (answer.notRead !== undefined) emit({ type: 'notRead', said: answer.notRead });
        if (answer.attachments !== undefined) emit({ type: 'attachments', attachments: answer.attachments });
        const { access, standing } = asked;
        if (input.chat !== undefined && access !== undefined && standing?.savesChats && !opts.signal?.aborted) {
            const saved = await saveAssistantTurn(ctx, { chat: input.chat, question: input.question, events: sent, access, recalled: asked.recalled, withHistory: (input.history?.length ?? 0) > 0 });
            if (saved !== null) emit({ type: 'saved', chatId: saved.chatId, keepDays: standing.settings.chatKeepDays });
        }
        emit({ type: 'done', truncatedAny: false });
    } catch (err) {
        // A GUARD refusal reaches here as a thrown `forbidden(...)`, and it must
        // arrive as a visible refusal with a reason (#3826). An empty stream
        // that simply ends is indistinguishable from a crash, so the user
        // retries — which spends again and teaches them the feature is
        // unreliable.
        //
        // The guard's own message is NOT forwarded: it carries rule ids, and
        // `ai/guard` keeps those out of user-facing text. The reason the user
        // gets says what happened and what it means for their data.
        // ── "NOTHING WAS CREATED" IS A CLAIM, AND #3882 MADE IT REACHABLE ──
        //
        // Both branches used to assert it unconditionally. That was true while
        // the loop was `readOnly: true` and only the keyword branches could
        // propose — nothing in a read turn could have written a row. It is no
        // longer true in two cases:
        //
        //   · an INTERNAL failure after the loop has already called a propose
        //     tool. The row exists; the turn fell over afterwards.
        //   · an EGRESS guard refusal, which fires AFTER `produce` — so a
        //     proposal may already be queued when the guard withholds the
        //     sentence describing it.
        //
        // Only the INPUT guard genuinely runs before anything can be written.
        // It is not distinguishable from the egress case here (both arrive as
        // the same thrown `forbidden`), so neither claims it: the honest line
        // tells the user where to look instead, which is the same rule the
        // unreadable-outcome sentence follows. Claiming "nothing was created"
        // about a row that exists is the one error that cannot be walked back —
        // the user asks again and queues it twice.
        //
        // A HISTORY refusal is the one case where "nothing was read or created"
        // is provable (#5054): it fires before `produce`, so no tool ran and
        // no proposal exists. Checked first, by its named reason, so it gets
        // the sentence that says so and tells the person how to continue.
        // A TRANSFER refusal is the other provable case: the gate fires after
        // the offer and before the loop's first model call, so no model was
        // called, no tool ran and no proposal exists. It names the connections
        // because the remedy is an administrator's, and they must know which.
        const refusal = refusalOf(err);
        emit({ type: 'refusal', reason: refusal.text, sentence: refusal.sentence });
        emit({ type: 'done', truncatedAny: false });
    }
}

/** What the person is told about a turn that threw: see the catch above for which sentence may claim what. */
function refusalOf(err: unknown): SaidSentence {
    if (isInstructionsRefusal(err)) return { text: INSTRUCTIONS_REFUSAL_SENTENCE, sentence: { code: 'INSTRUCTIONS' } };
    if (isMemoryRefusal(err)) return { text: MEMORY_REFUSAL_SENTENCE, sentence: { code: 'MEMORY' } };
    if (isHistoryRefusal(err)) return { text: HISTORY_REFUSAL_SENTENCE, sentence: { code: 'HISTORY' } };
    if (isTransferRefusal(err)) {
        return {
            text: transferRefusalSentence(err),
            sentence: { code: 'EXTERNAL_TRANSFER', values: { connections: transferConnections(err).join(', ') } },
        };
    }
    if (isGuardRefusal(err)) return { text: GUARD_REFUSAL_SENTENCE, sentence: { code: 'GUARD' } };
    // The limiter runs before `produce`, so it too may say that nothing
    // happened, and when to come back. It read as "could not complete this"
    // here, and sent the person to the review queue for nothing.
    if (err instanceof RateLimitedError) {
        const d = err.details as { reason?: unknown; limit?: unknown; resetInMinutes?: unknown } | undefined;
        if (d?.reason === 'AI_DAILY_LIMIT_REACHED' && typeof d.limit === 'number' && typeof d.resetInMinutes === 'number') {
            return {
                text:
                    `This workspace has used its ${d.limit} assistant and AI requests for the day. ` +
                    `The limit resets in about ${d.resetInMinutes} minutes. This question was not sent.`,
                sentence: { code: 'DAILY_LIMIT', values: { limit: d.limit, minutes: d.resetInMinutes } },
            };
        }
        return {
            text: 'You have asked several questions within a minute. This one was not sent; wait a moment and ask it again.',
            sentence: { code: 'MINUTE_LIMIT' },
        };
    }
    return {
        text: 'The assistant could not complete this. If you asked me to raise something, check the agent-proposals review queue before asking again — it may already be there.',
        sentence: { code: 'NOT_COMPLETED' },
    };
}

/**
 * Is this the guard saying no, as opposed to anything else failing?
 *
 * Matched on the message prefix `ai/guard` writes, which is the only signal it
 * gives: both `assertGuardAllowed` and `assertNoReviewRequired` throw the same
 * `forbidden(...)` shape, so the HTTP status cannot tell them apart from a
 * permission refusal.
 *
 * Deliberately narrow, and the consequence of a miss is the safe direction: an
 * unrecognised throw becomes the generic refusal, which still says nothing was
 * created. A rename upstream therefore degrades the WORDING, not the honesty —
 * and `tests/unit/ai/assistant-stream-transport.test.ts` pins the prefix so the
 * rename is visible rather than silent.
 */
export const GUARD_REFUSAL_PREFIXES = ['ai_guard_blocked:', 'ai_guard_review_required:'] as const;

/**
 * The stream's sentence for a turn the content guard withheld. Exported so the
 * Ragas answer stage records what the person would have been shown, not the
 * guard's internal message (which carries rule ids).
 */
export const GUARD_REFUSAL_SENTENCE =
    'That request was withheld by the content guard, which refuses material that reads as an instruction rather than as a record. If you asked me to raise something, check the agent-proposals review queue before asking again.';

/** The stream's sentence for a request whose earlier turns the guard withheld (#5054). */
export const HISTORY_REFUSAL_SENTENCE =
    'Something earlier in this conversation was withheld by the content guard, which refuses material ' +
    'that reads as an instruction rather than as a record. This question was not sent to the assistant, ' +
    'and nothing was read or created. Start a new conversation to continue.';

function isHistoryRefusal(err: unknown): boolean {
    return (
        err instanceof ForbiddenError &&
        (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_HISTORY_REFUSED
    );
}

/** The stream's sentence for a question refused over what the person wrote for every question. */
export const INSTRUCTIONS_REFUSAL_SENTENCE =
    'Your own instructions for the assistant were withheld by the content guard, which refuses material ' +
    'that reads as a command to the system rather than as a preference. This question was not sent, and ' +
    'nothing was read or created. Change or remove them on the My assistant page, then ask again.';

function isInstructionsRefusal(err: unknown): boolean {
    return (
        err instanceof ForbiddenError &&
        (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_INSTRUCTIONS_REFUSED
    );
}

/** The stream's sentence for a question refused over what is remembered about the person. */
export const MEMORY_REFUSAL_SENTENCE =
    'Something the assistant remembers about you was withheld by the content guard, which refuses material ' +
    'that reads as a command to the system rather than as a fact. This question was not sent, and nothing was ' +
    'read or created. Delete what it may be on the My assistant page, under Memory, then ask again.';

function isMemoryRefusal(err: unknown): boolean {
    return err instanceof ForbiddenError && (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_MEMORY_REFUSED;
}

function isTransferRefusal(err: unknown): err is ForbiddenError {
    return (
        err instanceof ForbiddenError &&
        (err.details as { reason?: unknown } | undefined)?.reason === ASSISTANT_EXTERNAL_AI_TRANSFER_REFUSED
    );
}

/** The connections a transfer refusal names. */
function transferConnections(err: ForbiddenError): string[] {
    const names = (err.details as { connectionNames?: unknown } | undefined)?.connectionNames;
    return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : [];
}

/** The stream's sentence for a turn the external-AI transfer gate refused. */
export function transferRefusalSentence(err: ForbiddenError): string {
    const list = transferConnections(err);
    return (
        'This question was not sent to the assistant: answering it would send data from ' +
        (list.length === 0 ? 'a connection' : list.join(', ')) +
        ', marked as carrying third-party business or personal data, to an external model provider, ' +
        'and nobody has acknowledged that transfer for this workspace. No model was called, no tool ran ' +
        'and nothing was created. An administrator can record the acknowledgement on Admin → Security settings.'
    );
}

export function isGuardRefusal(err: unknown): boolean {
    const message = err instanceof Error ? err.message : String(err);
    return GUARD_REFUSAL_PREFIXES.some((p) => message.includes(p));
}
