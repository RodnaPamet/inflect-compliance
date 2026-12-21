/**
 * REMEMBER — the pure rules (agent memory, Step 6; `docs/agent-memory-design.md`).
 *
 * After a Tool Runner run COMPLETES, the engine extracts short facts from what
 * the run saw and writes them as its agent's memories, mem0's two-call shape:
 * one call EXTRACTS facts from the run's material, a second DECIDES, for each
 * fact that resembles a memory the agent already holds, ADD, SUPERSEDE or NONE.
 * This module holds every rule of that pass that needs no I/O, so each is
 * unit-tested on its own:
 *
 *   rememberRefusal        whether this run remembers at all, and if not the
 *                          named reason, asked in a fixed order;
 *   buildRememberMaterial  what the extraction reads: the task, the tool
 *                          results the guard let through, the final answer,
 *                          bounded and fenced as data;
 *   parse*Answer           the two answers, read strictly: a model's answer
 *                          that is not exactly the asked shape writes nothing;
 *   personMentionsOf       the e-mail addresses and telephone numbers a fact
 *                          carries (owner decision D-MEM-8: a fact naming a
 *                          person is kept only when it names exactly one
 *                          workspace member, by address);
 *   applyDecisions         the decisions over the facts and their neighbours.
 *
 * Pure: no Prisma, no client, no clock.
 */
import { z } from 'zod';

import { AGENT_MEMORY_CATEGORIES, type AgentMemoryCategory } from './categories';
import type { ProfileMemoryMode } from './profile-memory';

// ─── Bounds ───────────────────────────────────────────────────────────

/** The most facts one run's extraction may yield. */
export const REMEMBER_MAX_FACTS = 20;
/** The longest fact the extraction may state, in characters. */
export const REMEMBER_FACT_MAX_CHARS = 300;
/** Each tool result is cut to this many characters before it reaches the extraction. */
export const REMEMBER_RESULT_MAX_CHARS = 2_000;
/** The task and the final answer are each cut to this many characters. */
export const REMEMBER_TEXT_MAX_CHARS = 4_000;
/** The whole material, in characters. The oldest tool results go first. */
export const REMEMBER_MATERIAL_MAX_CHARS = 30_000;
/** How many of the agent's memories the decision call is shown per fact. */
export const REMEMBER_NEIGHBOURS_PER_FACT = 5;
/** The similarity at or above which a memory is a neighbour of a fact. */
export const REMEMBER_NEIGHBOUR_SCORE_FLOOR = 0.8;
/** The output budget of each of the two calls. */
export const REMEMBER_MAX_TOKENS = 2_000;
/**
 * The input tokens a call may need, estimated generously from characters
 * (a character is at least a third of a token in every script the guard reads):
 * the material, the instruction and the neighbours.
 */
export function rememberInputTokenEstimate(materialChars: number): number {
    return Math.ceil((materialChars + 8_000) / 2);
}
/**
 * The tokens the whole pass may spend at most: both calls' output budgets and
 * both inputs. Remember starts only when the run has this much left, so it is
 * never what crosses the run's token cap.
 */
export function rememberTokenReserve(materialChars: number): number {
    return 2 * (REMEMBER_MAX_TOKENS + rememberInputTokenEstimate(materialChars));
}

// ─── Whether the run remembers ────────────────────────────────────────

export const REMEMBER_REFUSALS = [
    /** `AGENT_MEMORY_REMEMBER_ACTIVE` is false. */
    'BRAKE',
    /** The version does not remember, or the workspace's switch keeps memory off. */
    'NOT_REMEMBERING',
    /** A reviewer's Test run of a version (owner decision D-MEM-8). */
    'TEST_RUN',
    /** A run an A2A peer started: another organisation's content (owner decision D-MEM-8). */
    'A2A_STARTED',
    /** The workspace's guard is in audit mode: a flagged fact would not be stopped. */
    'GUARD_AUDIT_MODE',
    /** The run's steps or tokens left do not cover the pass. */
    'BUDGET_SPENT',
    /** The run read no tool result and answered nothing. */
    'NOTHING_TO_READ',
] as const;

export type RememberRefusal = (typeof REMEMBER_REFUSALS)[number];

export interface RememberEligibilityInput {
    readonly brakeReleased: boolean;
    /** The version's mode as the workspace's switch leaves it (`effectiveProfileMemory`). */
    readonly effectiveMode: ProfileMemoryMode;
    readonly testRun: boolean;
    readonly a2aStarted: boolean;
    readonly guardMode: 'strict' | 'balanced' | 'audit';
    readonly stepsLeft: number;
    readonly tokensLeft: number;
    /** `rememberTokenReserve` of the material. */
    readonly tokenReserve: number;
    readonly materialEmpty: boolean;
}

/** The two calls' steps. */
export const REMEMBER_STEPS_NEEDED = 2;

/** Why this run does not remember, or null when it does. Asked in `REMEMBER_REFUSALS` order. */
export function rememberRefusal(input: RememberEligibilityInput): RememberRefusal | null {
    if (!input.brakeReleased) return 'BRAKE';
    if (input.effectiveMode !== 'RECALL_AND_REMEMBER') return 'NOT_REMEMBERING';
    if (input.testRun) return 'TEST_RUN';
    if (input.a2aStarted) return 'A2A_STARTED';
    if (input.guardMode === 'audit') return 'GUARD_AUDIT_MODE';
    if (input.stepsLeft < REMEMBER_STEPS_NEEDED || input.tokensLeft < input.tokenReserve) return 'BUDGET_SPENT';
    if (input.materialEmpty) return 'NOTHING_TO_READ';
    return null;
}

// ─── The material ─────────────────────────────────────────────────────

/** One message of the run's conversation, as much of it as the material reads. */
export interface ConversationMessage {
    readonly role: string;
    readonly content?: unknown;
}

export const RUN_MATERIAL_OPEN = '<run_material source="tools">';
export const RUN_MATERIAL_CLOSE = '</run_material>';

export interface RememberMaterial {
    /** The fenced text the extraction reads, or '' when there is nothing to read. */
    readonly text: string;
    /** Tool results the material carries. */
    readonly results: number;
    /** Tool results left out to keep the material within its bound, oldest first. */
    readonly resultsDropped: number;
    readonly empty: boolean;
}

function cut(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, max)} […]`;
}

/** The text of a content value: a string, or the text blocks of an array. */
function textOfContent(content: unknown): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
        .map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
        .filter((t) => t.length > 0)
        .join('\n');
}

/**
 * What the extraction reads, from the run's final conversation and its final
 * answer: the opening message (the task), every tool result in the order the
 * run received it, and the answer. Each is cut, and the whole is held within
 * `REMEMBER_MATERIAL_MAX_CHARS` by leaving out the OLDEST results first.
 *
 * Only `tool_result` blocks are read from the run's user messages after the
 * first: those are what the guard let through. The assistant's own turns other
 * than the final answer are not read.
 */
export function buildRememberMaterial(input: {
    readonly messages: readonly ConversationMessage[];
    readonly finalText: string;
}): RememberMaterial {
    const first = input.messages[0];
    const task = first && first.role === 'user' ? cut(textOfContent(first.content).trim(), REMEMBER_TEXT_MAX_CHARS) : '';
    const results: string[] = [];
    for (const message of input.messages.slice(1)) {
        if (message.role !== 'user' || !Array.isArray(message.content)) continue;
        for (const block of message.content) {
            if (!block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'tool_result') continue;
            if ((block as { is_error?: unknown }).is_error === true) continue;
            const text = textOfContent((block as { content?: unknown }).content).trim();
            if (text.length > 0) results.push(cut(text, REMEMBER_RESULT_MAX_CHARS));
        }
    }
    const answer = cut(input.finalText.trim(), REMEMBER_TEXT_MAX_CHARS);
    if (results.length === 0 && answer.length === 0) {
        return { text: '', results: 0, resultsDropped: 0, empty: true };
    }

    const render = (kept: readonly string[], dropped: number): string =>
        [
            RUN_MATERIAL_OPEN,
            '## The task',
            task.length > 0 ? task : '(none)',
            ...(dropped > 0 ? ['', `(${dropped} earlier tool result(s) left out)`] : []),
            ...kept.flatMap((r, i) => ['', `## Tool result ${dropped + i + 1}`, r]),
            '',
            '## The run\'s answer',
            answer.length > 0 ? answer : '(none)',
            RUN_MATERIAL_CLOSE,
        ].join('\n');

    let dropped = 0;
    let text = render(results, 0);
    while (text.length > REMEMBER_MATERIAL_MAX_CHARS && dropped < results.length) {
        dropped += 1;
        text = render(results.slice(dropped), dropped);
    }
    return { text, results: results.length - dropped, resultsDropped: dropped, empty: false };
}

// ─── The two answers ──────────────────────────────────────────────────

/** The one JSON object of an answer: a fenced ```json block, or the whole text. */
function jsonOf(text: string): unknown {
    const fenced = /```(?:json)?\s*\n([\s\S]*?)\n?```/.exec(text);
    const raw = (fenced ? fenced[1] : text).trim();
    try {
        return JSON.parse(raw);
    } catch {
        return undefined;
    }
}

const ExtractedFactSchema = z
    .object({
        text: z.string().min(1).max(REMEMBER_FACT_MAX_CHARS),
        category: z.enum(AGENT_MEMORY_CATEGORIES),
        namesPerson: z.boolean(),
    })
    .strict();

const ExtractionAnswerSchema = z.object({ facts: z.array(ExtractedFactSchema).max(REMEMBER_MAX_FACTS) }).strict();

export type ExtractedFact = z.infer<typeof ExtractedFactSchema>;

/** The extraction's answer, read strictly, or null. */
export function parseExtractionAnswer(text: string): readonly ExtractedFact[] | null {
    const parsed = ExtractionAnswerSchema.safeParse(jsonOf(text));
    return parsed.success ? parsed.data.facts.map((f) => ({ ...f, text: f.text.trim() })).filter((f) => f.text.length > 0) : null;
}

const DecisionSchema = z
    .object({
        fact: z.number().int().min(0),
        action: z.enum(['ADD', 'SUPERSEDE', 'NONE']),
        memoryId: z.string().min(1).max(128).optional(),
    })
    .strict();

const DecisionAnswerSchema = z.object({ decisions: z.array(DecisionSchema).max(REMEMBER_MAX_FACTS * 2) }).strict();

export type RememberDecision = z.infer<typeof DecisionSchema>;

/** The decision call's answer, read strictly, or null. */
export function parseDecisionAnswer(text: string): readonly RememberDecision[] | null {
    const parsed = DecisionAnswerSchema.safeParse(jsonOf(text));
    return parsed.success ? parsed.data.decisions : null;
}

// ─── People ───────────────────────────────────────────────────────────

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/**
 * A telephone number: a leading + and at least seven digits, or at least nine
 * digits, with the usual separators. Dates are removed first, so a fact about
 * what happened on 2026-12-21 is not read as naming somebody.
 */
const PHONE_RE = /\+\d(?:[\s().-]*\d){6,}|\b\d(?:[\s().-]*\d){8,}\b/;
const DATE_RES = [
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?\b/g,
    /\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/g,
];

export interface PersonMentions {
    /** Distinct addresses, lower-cased, in first-appearance order. */
    readonly emails: readonly string[];
    readonly hasPhone: boolean;
}

/** The e-mail addresses and telephone numbers a fact carries. */
export function personMentionsOf(text: string): PersonMentions {
    const emails = [...new Set((text.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()))];
    const withoutEmails = DATE_RES.reduce((t, re) => t.replace(re, ' '), text.replace(EMAIL_RE, ' '));
    return { emails, hasPhone: PHONE_RE.test(withoutEmails) };
}

/**
 * Whether a fact must name a member to be kept, and by which address:
 *   KEEP      names nobody;
 *   LINK      names exactly one person, by one address: kept only if that
 *             address is exactly one workspace member's;
 *   DROP      a telephone number, several addresses, or a person flagged with
 *             no address (owner decision D-MEM-8).
 */
export type PersonRule =
    | { readonly kind: 'KEEP' }
    | { readonly kind: 'LINK'; readonly email: string }
    | { readonly kind: 'DROP' };

export function personRuleOf(fact: { readonly text: string; readonly namesPerson: boolean }): PersonRule {
    const m = personMentionsOf(fact.text);
    if (m.hasPhone || m.emails.length > 1) return { kind: 'DROP' };
    if (m.emails.length === 1) return { kind: 'LINK', email: m.emails[0] };
    return fact.namesPerson ? { kind: 'DROP' } : { kind: 'KEEP' };
}

// ─── The decisions ────────────────────────────────────────────────────

export interface FactForDecision {
    readonly text: string;
    readonly category: AgentMemoryCategory;
    readonly subjectUserId: string | null;
}

export interface DecidedItem extends FactForDecision {
    readonly supersedesId: string | null;
}

export interface AppliedDecisions {
    readonly items: readonly DecidedItem[];
    /** Facts the decision kept as they are (NONE, or no decision). */
    readonly none: number;
    /** SUPERSEDE decisions naming a memory not shown for that fact: added instead. */
    readonly supersedeOutsideNeighbours: number;
}

/**
 * The decisions over the facts. A fact with no neighbour is ADDed whatever the
 * answer says, and needs none. For a fact with neighbours: SUPERSEDE replaces
 * the named memory only if it was one of that fact's neighbours (otherwise the
 * fact is added and nothing is retired), ADD adds, NONE and no decision keep the
 * memory as it is. The first decision for a fact counts.
 */
export function applyDecisions(
    facts: readonly FactForDecision[],
    neighbourIds: readonly (readonly string[])[],
    decisions: readonly RememberDecision[],
): AppliedDecisions {
    const firstFor = new Map<number, RememberDecision>();
    for (const d of decisions) if (!firstFor.has(d.fact)) firstFor.set(d.fact, d);
    const items: DecidedItem[] = [];
    let none = 0;
    let supersedeOutsideNeighbours = 0;
    facts.forEach((fact, i) => {
        const neighbours = neighbourIds[i] ?? [];
        if (neighbours.length === 0) {
            items.push({ ...fact, supersedesId: null });
            return;
        }
        const d = firstFor.get(i);
        if (!d || d.action === 'NONE') {
            none += 1;
            return;
        }
        if (d.action === 'SUPERSEDE') {
            if (d.memoryId !== undefined && neighbours.includes(d.memoryId)) {
                items.push({ ...fact, supersedesId: d.memoryId });
            } else {
                supersedeOutsideNeighbours += 1;
                items.push({ ...fact, supersedesId: null });
            }
            return;
        }
        items.push({ ...fact, supersedesId: null });
    });
    return { items, none, supersedeOutsideNeighbours };
}
