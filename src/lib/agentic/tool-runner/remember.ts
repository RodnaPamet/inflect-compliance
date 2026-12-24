/**
 * REMEMBER — what a run leaves its agent (agent memory, Step 6, and Step 7
 * for the Managed Agents engine; `docs/agent-memory-design.md`, owner
 * decisions D-MEM-8 and D-MEM-9 of 2026-12-21).
 *
 * After the parent's loop ends as a COMPLETED run would, and before the run
 * settles, a run whose version remembers extracts short facts from what it saw
 * and writes them as its agent's memories. mem0's two-call shape, with every
 * rule that needs no I/O in `memory/remember-rules.ts`:
 *
 *   1. EXTRACT: the run's material (the task, the run's own summary of any
 *      compacted turns, the tool results the guard let through, the final
 *      answer: `buildRememberMaterial`), fenced as data, to the run's own model
 *      through the run's own client. A strict JSON answer.
 *   2. Each fact of a kind the version names is dropped when it is an order to
 *      the agent (`memoryDirectiveOf`, Step 10, D-MEM-11) or repeats a memory
 *      this run recalled, then scanned by BOTH
 *      guards and dropped on any verdict but CLEAN; a fact naming a person is kept only
 *      with the one workspace member its address belongs to (`subjectUserId`).
 *   3. The facts' neighbours: the agent's live memories each fact resembles.
 *   4. DECIDE, only when a fact has neighbours: ADD, SUPERSEDE or NONE.
 *   5. WRITE through `writeExtractedMemories`, the one writer, after the kill
 *      switch and the lease are read once more. A run writes once.
 *
 * Remember is a part of the run like compaction is: each call is preceded by
 * the kill switch, the breaker and one STEPS charge (`beforeModelCall`), its
 * tokens are the run's, it is a MODEL_CALL step (`purpose: 'memory-extraction'`
 * / `'memory-decision'`) with its own Art 12 row, and a kill read before or
 * after it settles the run as a kill. It never makes a COMPLETED run fail: it
 * starts only with the budget for the extraction and a decision call, asks the
 * decision's real size again before sending it, and every other failure (an
 * open or unreadable breaker, a kill switch that could not be read, an answer
 * that will not read, an embedding or a write refusal, a throw) skips the
 * write, is metered and logged by its code, and the run settles as it would
 * have: the engine clears those stops after the pass.
 *
 * NEVER IN A SINK: a fact's text reaches no step, decision row summary, log
 * line, metric or audit row. The decision rows carry no output summary,
 * because the log is immutable and a memory is not (a person deletes it).
 */
import type Anthropic from '@anthropic-ai/sdk';
import type { BetaToolRunnerParams } from '@anthropic-ai/sdk/lib/tools/BetaToolRunner';
import type { BetaMessage } from '@anthropic-ai/sdk/resources/beta/messages/messages';

import { computeInputDigest } from '@/app-layer/ai/decision-log';
import { guardEgress, guardUntrustedInput, resolveGuardMode } from '@/app-layer/ai/guard';
import type { RequestContext } from '@/app-layer/types';
import { membersByEmail } from '@/app-layer/services/agent-memory-people';
import { runsWithPersonalData } from '@/app-layer/services/personal-run-text';
import type { MemoryEmbedder } from '@/app-layer/services/agent-memory-embedding';
import { normaliseMemoryText, readRememberNeighbours, writeExtractedMemories } from '@/app-layer/usecases/agent-memory';
import { readAgentOversightSettings } from '@/app-layer/usecases/agent-oversight-settings';
import { parseProfileRunKey, remembers } from '@/lib/agentic/agent-profile';
import { recordStep } from '@/lib/agentic/drivers/step-recorder';
import { stepVerdictOf } from '@/lib/agentic/engine-tools';
import { AGENT_MEMORY_REMEMBER_ACTIVE } from '@/lib/agentic/memory/remember-brake';
import {
    REMEMBER_MAX_TOKENS,
    REMEMBER_NEIGHBOURS_PER_FACT,
    REMEMBER_NEIGHBOUR_SCORE_FLOOR,
    applyDecisions,
    buildRememberMaterial,
    insideFence,
    parseDecisionAnswer,
    parseExtractionAnswer,
    memoryDirectiveOf,
    personRuleOf,
    rememberCallReserve,
    rememberRefusal,
    rememberTokenReserve,
    type ConversationMessage,
    type FactForDecision,
} from '@/lib/agentic/memory/remember-rules';
import { effectiveProfileMemory } from '@/lib/agentic/memory/profile-memory';
import type { RunBudget, RunCapHalt } from '@/lib/agentic/run-caps';
import type { WorkflowDefinition } from '@/lib/agentic/workflow-types';
import { runInTenantContext } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { recordAgentMemoryRemember } from '@/lib/observability/integration-metrics';
import { logger } from '@/lib/observability/logger';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { lastRequestShape } from './client';
import { runSummaryOf } from './compaction';
import { tokensOf } from './message-usage';
import { MEMORY_DECISION_INSTRUCTION, MEMORY_EXTRACTION_INSTRUCTION, rememberParams } from './params';

/**
 * What the engine lends the pass: a client, the run's budget, ledger counter
 * and stops, and the engine's own guard source and decision recorder. The Tool
 * Runner lends its run's client; the Managed Agents engine (Step 7) a remember
 * client on the run's workspace, which sends nothing but a Messages call to the
 * run's model.
 */
export interface RememberRuntime {
    readonly ctx: RequestContext;
    readonly runId: string;
    readonly def: WorkflowDefinition;
    readonly client: Anthropic;
    /** The prefix of every guard source the pass scans under: the engine's own. */
    readonly guardSource: string;
    /** Write the call's Art 12 row, with no output summary: the engine's own recorder. */
    recordDecision(
        request: unknown,
        usage: { tokensIn: number; tokensOut: number },
        model: string,
        latencyMs: number | null,
    ): Promise<void>;
    readonly budget: RunBudget;
    /** The parent runner's parameters: the run's model, and its fallbacks where it had them. */
    readonly runner: Pick<BetaToolRunnerParams, 'model' | 'fallbacks' | 'betas'>;
    /** The policy card version the run opened under, or null with none. */
    readonly policyCardVersion: number | null;
    readonly signal: AbortSignal;
    /** The kill switch, the breaker and one STEPS charge: true when the call may not be sent. */
    beforeModelCall(): Promise<boolean>;
    /** Read the kill switch again (latching it): true when the run has stopped. */
    checkKill(): Promise<boolean>;
    /** Is a stop latched? */
    stopped(): boolean;
    stopAtCap(halt: RunCapHalt): void;
    /** Add a call's tokens to the run's total, and return the total. */
    addTokens(n: number): number;
    nextSeq(): number;
    sinceActivity(): number;
    markActivity(): void;
    /** The texts of the memories this segment recalled: a fact repeating one is not kept. */
    recalledTexts?(): readonly string[];
}

export interface RememberDeps {
    readonly embedder?: MemoryEmbedder;
    readonly now?: Date;
}

export type RememberOutcome = 'written' | 'nothing' | 'skipped' | 'failed' | 'error';

export interface RememberDropped {
    readonly category: number;
    /** Facts phrased as an order to the agent (Step 10, D-MEM-11). */
    readonly directive: number;
    /** Facts repeating, word for word, a memory this run recalled. */
    readonly recalled: number;
    readonly guard: number;
    readonly person: number;
}

export interface RememberResult {
    readonly outcome: RememberOutcome;
    /** The code of a skip or a failure. */
    readonly reason?: string;
    readonly extracted: number;
    readonly written: number;
    readonly duplicates: number;
    readonly none: number;
    /** Facts the writer left out because the agent's memory is full. */
    readonly leftOutFull: number;
    readonly dropped: RememberDropped;
}

const NO_DROPS: RememberDropped = { category: 0, directive: 0, recalled: 0, guard: 0, person: 0 };

function result(outcome: RememberOutcome, partial: Partial<Omit<RememberResult, 'outcome'>> = {}): RememberResult {
    return { outcome, extracted: 0, written: 0, duplicates: 0, none: 0, leftOutFull: 0, dropped: NO_DROPS, ...partial };
}

/** Joined with nothing between the blocks: a newline inside a JSON string would break the answer. */
function textOf(message: Pick<BetaMessage, 'content'>): string {
    return message.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

/** Refusals that say the write is not this execution's to make: a skip, not a failure. */
const WRITE_SKIPS: ReadonlySet<string> = new Set(['RUN_ALREADY_REMEMBERED', 'RUN_LEASE_LOST']);

/** One model call of the pass: what its step records, once the pass knows. */
interface PassCall {
    readonly purpose: 'memory-extraction' | 'memory-decision';
    readonly seq: number;
    readonly status: 'DONE' | 'FAILED';
    readonly tokens: number;
    readonly input: Record<string, unknown>;
    readonly output: Record<string, unknown>;
}

/**
 * The pass. Called by the engine with the parent's final conversation once the
 * loop ended as a COMPLETED run would and no stop is latched. Never throws.
 */
export async function rememberAfterRun(
    rt: RememberRuntime,
    conversation: {
        readonly messages: readonly ConversationMessage[];
        readonly finalText: string;
        /**
         * Why the engine could not read what the run saw (the Managed Agents
         * session's history, Step 7): the pass then writes nothing, skipped by
         * this code once every earlier refusal has been asked.
         */
        readonly unreadable?: string;
    },
    deps: RememberDeps = {},
): Promise<RememberResult> {
    const memory = rt.def.profile?.memory;
    // An ordinary run reads nothing and records nothing.
    if (!remembers(memory) || !memory) return result('skipped', { reason: 'NOT_REMEMBERING' });

    const pending: PassCall[] = [];
    const flush = async (summary: RememberResult): Promise<void> => {
        for (let i = 0; i < pending.length; i += 1) {
            const call = pending[i];
            const last = i === pending.length - 1;
            await recordStep(rt.ctx, rt.runId, call.seq, 'MODEL_CALL', {
                status: call.status,
                label: rt.def.key,
                tokens: call.tokens,
                input: { modelCalls: 1, purpose: call.purpose, ...call.input },
                output: last
                    ? {
                          ...call.output,
                          remembered: {
                              outcome: summary.outcome,
                              ...(summary.reason ? { reason: summary.reason } : {}),
                              extracted: summary.extracted,
                              written: summary.written,
                              duplicates: summary.duplicates,
                              none: summary.none,
                              leftOutFull: summary.leftOutFull,
                              dropped: summary.dropped,
                          },
                      }
                    : call.output,
            });
        }
        pending.length = 0;
    };
    const settle = async (summary: RememberResult): Promise<RememberResult> => {
        try {
            await flush(summary);
        } catch (err) {
            logger.warn('agent_memory.remember_step_unrecorded', {
                component: 'agentic',
                runId: rt.runId,
                error: err instanceof Error ? err.name : 'unknown',
            });
        }
        if (summary.reason !== 'NOT_REMEMBERING') {
            recordAgentMemoryRemember({ outcome: summary.outcome, reason: summary.reason });
            logger.info('agent_memory.remember', {
                component: 'agentic',
                runId: rt.runId,
                outcome: summary.outcome,
                reason: summary.reason ?? 'none',
                extracted: summary.extracted,
                written: summary.written,
                duplicates: summary.duplicates,
                none: summary.none,
                leftOutFull: summary.leftOutFull,
                droppedCategory: summary.dropped.category,
                droppedDirective: summary.dropped.directive,
                droppedRecalled: summary.dropped.recalled,
                droppedGuard: summary.dropped.guard,
                droppedPerson: summary.dropped.person,
            });
        }
        return summary;
    };

    try {
        // ── Whether this run remembers ─────────────────────────────────────
        const material = buildRememberMaterial({
            messages: conversation.messages,
            finalText: conversation.finalText,
            runSummary: runSummaryOf(conversation.messages),
        });
        const workspaceEnabled = (await readAgentOversightSettings(rt.ctx)).agentMemoryEnabled;
        const guardMode = resolveGuardMode(
            await runInTenantContext(rt.ctx, (db) =>
                db.tenantSecuritySettings.findUnique({ where: { tenantId: rt.ctx.tenantId }, select: { aiGuardMode: true } }),
            ),
        );
        const refusal = rememberRefusal({
            brakeReleased: AGENT_MEMORY_REMEMBER_ACTIVE,
            effectiveMode: effectiveProfileMemory(memory, workspaceEnabled).mode,
            testRun: parseProfileRunKey(rt.def.key)?.testRun === true,
            a2aStarted: Boolean(rt.ctx.a2aInbound),
            personalSource: await runInTenantContext(rt.ctx, async (db) =>
                (await runsWithPersonalData(db, rt.ctx.tenantId, [rt.runId])).has(rt.runId),
            ),
            guardMode,
            stepsLeft: rt.budget.remaining('STEPS'),
            tokensLeft: rt.budget.remaining('TOKENS'),
            tokenReserve: rememberTokenReserve(material.text.length),
            materialEmpty: conversation.unreadable === undefined && material.empty,
        });
        if (refusal) return await settle(result('skipped', { reason: refusal }));
        if (conversation.unreadable !== undefined) return await settle(result('skipped', { reason: conversation.unreadable }));
        const agentId = rt.ctx.agentId;
        if (!agentId) return await settle(result('skipped', { reason: 'NOT_AN_AGENT_RUN' }));

        // ── 1. Extract ─────────────────────────────────────────────────────
        const extraction = await call(rt, pending, 'memory-extraction', MEMORY_EXTRACTION_INSTRUCTION, [
            `The kinds of fact this agent keeps: ${memory.categories.join(', ')}.`,
            '',
            material.text,
        ].join('\n'), { materialResults: material.results, materialResultsDropped: material.resultsDropped, compacted: material.compacted });
        if (extraction.kind === 'STOPPED') return await settle(result('skipped', { reason: 'RUN_STOPPED' }));
        if (extraction.kind === 'FAILED') return await settle(result('failed', { reason: extraction.reason }));
        const answer = parseExtractionAnswer(extraction.text);
        if (answer === null) return await settle(result('failed', { reason: 'EXTRACTION_UNREADABLE' }));
        // Every check below reads the text the store will keep: markup is taken
        // out first, or an order or an address split by a tag would pass them.
        const facts = answer
            .map((f) => ({ ...f, text: sanitizePlainText(f.text).trim() }))
            .filter((f) => f.text.length > 0);

        // ── 2. Kinds, the guards, people ───────────────────────────────────
        const allowed = new Set<string>(memory.categories);
        let droppedCategory = 0;
        let droppedDirective = 0;
        let droppedRecalled = 0;
        let droppedGuard = 0;
        let droppedPerson = 0;
        // As the store compares facts. A memory this run recalled may have been
        // deleted since, and must not come back; a live one is held already.
        const recalled = new Set((rt.recalledTexts?.() ?? []).map((t) => normaliseMemoryText(t)));
        const scanned: { text: string; category: FactForDecision['category']; namesPerson: boolean }[] = [];
        for (const [i, fact] of facts.entries()) {
            if (!allowed.has(fact.category)) {
                droppedCategory += 1;
                continue;
            }
            // An order to the agent is never a memory, whatever the guard says
            // (Step 10, D-MEM-11). Only the count is kept, never the rule or the text.
            if (memoryDirectiveOf(fact.text) !== null) {
                droppedDirective += 1;
                continue;
            }
            if (recalled.size > 0 && recalled.has(normaliseMemoryText(fact.text))) {
                droppedRecalled += 1;
                continue;
            }
            const source = `${rt.guardSource}-memory-fact:${rt.runId}:${i}`;
            const [injection, egress] = await Promise.all([
                guardUntrustedInput(rt.ctx, fact.text, { source }),
                guardEgress(rt.ctx, fact.text, { source }),
            ]);
            if (stepVerdictOf(injection) !== 'CLEAN' || stepVerdictOf(egress) !== 'CLEAN') {
                droppedGuard += 1;
                continue;
            }
            scanned.push(fact);
        }
        const rules = scanned.map((f) => personRuleOf(f));
        const members = await membersByEmail(
            rt.ctx,
            rules.flatMap((r) => (r.kind === 'LINK' ? [r.email] : [])),
        );
        const kept: FactForDecision[] = [];
        scanned.forEach((fact, i) => {
            const rule = rules[i];
            if (rule.kind === 'KEEP') {
                kept.push({ text: fact.text, category: fact.category, subjectUserId: null });
                return;
            }
            const member = rule.kind === 'LINK' ? members.get(rule.email) : undefined;
            if (member === undefined) {
                droppedPerson += 1;
                return;
            }
            kept.push({ text: fact.text, category: fact.category, subjectUserId: member });
        });
        const dropped: RememberDropped = {
            category: droppedCategory,
            directive: droppedDirective,
            recalled: droppedRecalled,
            guard: droppedGuard,
            person: droppedPerson,
        };
        const counts = { extracted: facts.length, dropped };
        if (kept.length === 0) return await settle(result('nothing', counts));

        // ── 3. Neighbours ──────────────────────────────────────────────────
        const near = await readRememberNeighbours(
            rt.ctx,
            {
                facts: kept.map((f) => f.text),
                categories: memory.categories,
                perFact: REMEMBER_NEIGHBOURS_PER_FACT,
                floor: REMEMBER_NEIGHBOUR_SCORE_FLOOR,
            },
            { embedder: deps.embedder, now: deps.now },
        );
        if (!near.ok) return await settle(result('failed', { ...counts, reason: near.reason }));
        const neighbourIds = near.neighbours.map((n) => n.map((m) => m.id));

        // ── 4. Decide, when any fact resembles a memory ───────────────────
        let decisions: Parameters<typeof applyDecisions>[2] = [];
        if (neighbourIds.some((ids) => ids.length > 0)) {
            const shown = kept.map((fact, i) => ({
                fact: i,
                text: insideFence(fact.text),
                category: fact.category,
                memories: near.neighbours[i].map((m) => ({ memoryId: m.id, text: insideFence(m.text), category: m.category })),
            }));
            const body = ['<new_facts source="model">', JSON.stringify(shown), '</new_facts>'].join('\n');
            // Asked again with the real size, so this call does not cross the run's token cap.
            if (rememberCallReserve(body.length) > rt.budget.remaining('TOKENS')) {
                return await settle(result('skipped', { ...counts, reason: 'BUDGET_SPENT' }));
            }
            const decided = await call(
                rt,
                pending,
                'memory-decision',
                MEMORY_DECISION_INSTRUCTION,
                body,
                { facts: kept.length, withNeighbours: neighbourIds.filter((ids) => ids.length > 0).length },
            );
            if (decided.kind === 'STOPPED') return await settle(result('skipped', { ...counts, reason: 'RUN_STOPPED' }));
            if (decided.kind === 'FAILED') return await settle(result('failed', { ...counts, reason: decided.reason }));
            const parsed = parseDecisionAnswer(decided.text);
            if (parsed === null) return await settle(result('failed', { ...counts, reason: 'DECISION_UNREADABLE' }));
            decisions = parsed;
        }
        const applied = applyDecisions(kept, neighbourIds, decisions);
        if (applied.items.length === 0) return await settle(result('nothing', { ...counts, none: applied.none }));

        // ── 5. Write ───────────────────────────────────────────────────────
        // The guards, the neighbours and the embeddings took time: a kill, an
        // Abort or a lost lease since the last call writes nothing.
        if ((await rt.checkKill()) || rt.stopped()) {
            return await settle(result('skipped', { ...counts, none: applied.none, reason: 'RUN_STOPPED' }));
        }
        try {
            const written = await writeExtractedMemories(
                rt.ctx,
                {
                    agentId,
                    sourceRunId: rt.runId,
                    policyCardVersion: rt.policyCardVersion ?? 0,
                    profileVersion: rt.def.profile?.version ?? null,
                    retentionDays: memory.retentionDays ?? 30,
                    items: applied.items.map((item) => ({
                        text: item.text,
                        category: item.category,
                        guardVerdict: 'CLEAN' as const,
                        subjectUserId: item.subjectUserId,
                        supersedesId: item.supersedesId,
                    })),
                },
                { embedder: deps.embedder, now: deps.now },
            );
            return await settle(
                result('written', {
                    ...counts,
                    none: applied.none,
                    written: written.written,
                    duplicates: written.duplicates,
                    leftOutFull: written.leftOutFull,
                    ...(written.leftOutFull > 0
                        ? { reason: 'LEFT_OUT_FULL' }
                        : applied.supersedeOutsideNeighbours > 0
                          ? { reason: 'SUPERSEDE_OUTSIDE_NEIGHBOURS' }
                          : {}),
                }),
            );
        } catch (err) {
            if (!(err instanceof AppError)) throw err;
            const reason = (err.details as { reason?: unknown } | undefined)?.reason;
            const code = typeof reason === 'string' ? reason : 'WRITE_REFUSED';
            return await settle(
                result(WRITE_SKIPS.has(code) ? 'skipped' : 'failed', { ...counts, none: applied.none, reason: code }),
            );
        }
    } catch (err) {
        logger.warn('agent_memory.remember_failed', {
            component: 'agentic',
            runId: rt.runId,
            error: err instanceof Error ? err.name : 'unknown',
        });
        return settle(result('error', { reason: 'ERROR' }));
    }
}

type CallOutcome =
    | { readonly kind: 'ANSWERED'; readonly text: string }
    | { readonly kind: 'STOPPED' }
    | { readonly kind: 'FAILED'; readonly reason: string };

/** One of the pass's two model calls, gated, charged and recorded like every model call of the run. */
async function call(
    rt: RememberRuntime,
    pending: PassCall[],
    purpose: PassCall['purpose'],
    system: string,
    user: string,
    inputFacts: Record<string, unknown>,
): Promise<CallOutcome> {
    if (await rt.beforeModelCall()) return { kind: 'STOPPED' };
    const request = rememberParams(rt.runner, system, user, REMEMBER_MAX_TOKENS);
    const decisionDigest = computeInputDigest(request);
    const seq = rt.nextSeq();
    rt.markActivity();
    let reply: BetaMessage;
    try {
        reply = (await rt.client.beta.messages.create(request, { signal: rt.signal })) as BetaMessage;
    } catch {
        if (rt.stopped()) return { kind: 'STOPPED' };
        pending.push({ purpose, seq, status: 'FAILED', tokens: 0, input: { decisionDigest, ...inputFacts }, output: { failed: 'ERROR' } });
        return { kind: 'FAILED', reason: purpose === 'memory-extraction' ? 'EXTRACTION_ERROR' : 'DECISION_ERROR' };
    }
    const usage = tokensOf(reply);
    const costTokens = rt.addTokens(usage.total);
    const sent = lastRequestShape(rt.client);
    const text = textOf(reply);
    const failure =
        reply.stop_reason === 'refusal' ? 'REFUSAL' : reply.stop_reason === 'max_tokens' ? 'MAX_TOKENS' : text.trim() === '' ? 'NO_TEXT' : null;
    pending.push({
        purpose,
        seq,
        status: failure === null ? 'DONE' : 'FAILED',
        tokens: usage.total,
        input: {
            model: reply.model,
            stopReason: reply.stop_reason,
            decisionDigest,
            ...inputFacts,
            wire: sent ? { method: sent.method, path: sent.path, bodyKeys: sent.bodyKeys, threadMember: sent.threadMember } : null,
        },
        output: failure === null ? {} : { failed: failure },
    });
    // The Art 12 row, with no output summary: the answer carries the facts.
    await rt.recordDecision(request, { tokensIn: usage.tokensIn, tokensOut: usage.tokensOut }, reply.model, rt.sinceActivity());

    // The kill switch again, and the run's token cap: a kill engaged during the
    // call settles the run as a kill; the reserve keeps the cap out of reach.
    if ((await rt.checkKill()) || rt.stopped()) return { kind: 'STOPPED' };
    const halt = rt.budget.charge('TOKENS', costTokens - rt.budget.used('TOKENS'));
    if (halt) {
        rt.stopAtCap(halt);
        return { kind: 'STOPPED' };
    }
    if (failure !== null) return { kind: 'FAILED', reason: `${purpose === 'memory-extraction' ? 'EXTRACTION' : 'DECISION'}_${failure}` };
    return { kind: 'ANSWERED', text };
}
