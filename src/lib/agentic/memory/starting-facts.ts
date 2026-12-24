/**
 * STARTING FACTS: what a person may tell one agent before it has learned
 * anything (agent memory; `docs/agent-memory-design.md`, owner decision
 * D-MEM-12 of 2026-12-24).
 *
 * The limits, the reasons a fact is refused, and the preview's shape, shared by
 * the usecase and the dialog. Pure and client-safe: no server import.
 */
import type { AgentMemoryCategory } from './categories';

/** The most facts one person may add at a time. Equal to `AGENT_MEMORY_MAX_PER_WRITE` (a unit test reads both). */
export const STARTING_FACTS_MAX = 50;
/** The longest starting fact, after cleaning: the length a learned fact may have. */
export const STARTING_FACT_MAX_CHARS = 300;
/** How long a starting fact is kept when the agent's version names no retention (it recalls and does not remember). */
export const STARTING_FACT_DEFAULT_DAYS = 365;

/** Why a fact is not kept. A code, never the rule that caught it. */
export const MEMORY_FACT_REFUSALS = [
    'EMPTY',
    'TOO_LONG',
    'KIND_NOT_USED',
    /** Phrased as an order to the agent (D-MEM-11). */
    'READS_AS_ORDER',
    /** The run recalled this fact, so it did not learn it. Never a starting fact's. */
    'ALREADY_KNOWN',
    'LOOKS_LIKE_ATTACK',
    'LOOKS_LIKE_SECRET',
    /** Cleaning would take out words, not only formatting: `n<max are late`. Only a starting fact's. */
    'TEXT_WOULD_BE_LOST',
    /** A telephone or personal number. */
    'PERSONAL_NUMBER',
    'SEVERAL_PEOPLE',
    /** Said to be about a person, with no address. */
    'PERSON_WITHOUT_ADDRESS',
    /** An address no ACTIVE member of the workspace has. */
    'NOT_A_MEMBER',
] as const;
export type MemoryFactRefusal = (typeof MEMORY_FACT_REFUSALS)[number];

/** What a preview adds to those: the agent holds the fact, or the list says it twice. */
export type StartingFactRefusal = Exclude<MemoryFactRefusal, 'ALREADY_KNOWN'> | 'ALREADY_HELD' | 'REPEATED';

export type StartingFactPreview =
    | {
          readonly outcome: 'ACCEPTED';
          readonly text: string;
          /** Whether the fact names a member, and the name when that member has one. */
          readonly namesMember: boolean;
          readonly memberName: string | null;
      }
    | { readonly outcome: 'REFUSED'; readonly text: string; readonly reason: StartingFactRefusal };

export interface StartingFactsPreview {
    readonly agentId: string;
    /** The approved version in force that was read; the confirm names it. */
    readonly profileVersion: number;
    readonly category: AgentMemoryCategory;
    readonly retentionDays: number;
    /** ISO time: when the facts stop being recalled if they are added now. */
    readonly expiresAt: string;
    /** In the order given. */
    readonly facts: readonly StartingFactPreview[];
    readonly accepted: number;
    /** Places left in the agent's memory. */
    readonly free: number;
    /** Whether every accepted fact fits. When false, nothing can be added. */
    readonly fits: boolean;
}

/** One agent that can be given facts. */
export interface StartingFactsTarget {
    readonly agentId: string;
    readonly name: string;
    readonly status: string;
    readonly profileVersion: number;
    readonly categories: readonly AgentMemoryCategory[];
    readonly retentionDays: number;
}

/**
 * The facts in a pasted list: one a line, blank lines left out, a list marker
 * at the head of a line taken off ("- ", "* ", "• ", "1. ", "2) ").
 */
export function parseFactLines(raw: string): string[] {
    return raw
        .replace(/^\uFEFF/, '')
        .split(/\r\n|\r|\n/)
        .map((line) => line.replace(/^\s*(?:[-*•–]|\d{1,3}[.)])(?:\s+|$)/, '').trim())
        .filter((line) => line.length > 0);
}
