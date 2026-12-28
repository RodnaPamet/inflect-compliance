/**
 * The shape of an agent persona (agent personas, Step 1;
 * `docs/agent-personas.md`).
 *
 * A persona is a STARTING POINT for an agent profile, written by Inflect: what
 * the agent is told, the tools and skills it works with, its memory settings
 * and the triggers it runs on. It grants nothing. Adopting one (Step 3) copies
 * it into a profile version a person edits, saves and a second person
 * approves, like any other; the version's tools are still intersected with the
 * agent's grants at run time, and a tool the agent is not granted is listed
 * for a person to grant (owner decision D2, 2026-12-21), never granted by the
 * adoption.
 *
 * Pure and client-safe: types and two leaf imports, so the persona picker
 * (Step 4) can import the catalogue.
 */
import type { MCP_PROPOSE_TOOL_NAMES, MCP_READ_TOOL_NAMES, RECALL_MEMORY_TOOL } from '@/lib/mcp/tool-catalogue';
import type { ProfileMemory } from '@/lib/agentic/memory/profile-memory';

/**
 * Where a persona sits in the IIA Three Lines model. The third line reviews
 * the first two, so a third-line persona only reads: no propose tool, and
 * every tool inside the auditor's remit (`AUDITOR_TOOL_REMIT`). The names
 * never claim the persona GIVES assurance: under the AI Act, oversight is a
 * person's (Art 26).
 */
export const PERSONA_LINES = ['FIRST', 'SECOND', 'THIRD'] as const;
export type PersonaLine = (typeof PERSONA_LINES)[number];

/** The areas a persona works in. A closed list, so a typo does not compile. */
export const PERSONA_DOMAINS = [
    'CONTROLS',
    'EVIDENCE',
    'RISK',
    'COMPLIANCE',
    'PRIVACY',
    'AI_GOVERNANCE',
    'THIRD_PARTY',
    'AUDIT',
] as const;
export type PersonaDomain = (typeof PERSONA_DOMAINS)[number];

/**
 * The tools a persona may name: Inflect's own read and propose tools, and
 * `recall_memory` for a persona whose memory recalls. Never `run_code`, an
 * external tool or a module's tool: a persona is for every workspace, whatever
 * it holds and connects.
 */
export type PersonaToolName =
    | (typeof MCP_READ_TOOL_NAMES)[number]
    | (typeof MCP_PROPOSE_TOOL_NAMES)[number]
    | typeof RECALL_MEMORY_TOOL;

/** The triggers a persona may start with. Agent 365's MESSAGE needs set-up a persona does not do, and DELEGATION a module's tool, which a persona never names. */
export type PersonaTrigger = 'ASK' | 'AUTOMATION' | 'TEST_RUN';

export interface AgentPersona {
    /** Unique, kebab-case, never reused for another persona (`control-drafting`). */
    readonly key: string;
    /** 1, 2, 3 …; raised whenever any field below changes. */
    readonly version: number;
    readonly line: PersonaLine;
    readonly domains: readonly PersonaDomain[];
    /**
     * One sentence for the AI system register's purpose. Adoption fills
     * `AiSystem.purpose` with it only when that is empty, and never
     * overwrites a purpose a person wrote (owner decision D4, 2026-12-21).
     */
    readonly intendedPurpose: string;
    /**
     * What the agent is told, in English. It opens with what the persona does,
     * never with "you are", and says the answer comes from an AI assistant and
     * that a person decides (the Article 50 sentence, decision D4).
     */
    readonly instructions: string;
    /** At least one read tool; every tool named in the instructions is here. */
    readonly toolNames: readonly PersonaToolName[];
    /** Shipped skills it mounts, by name; each must be mountable. */
    readonly skills: readonly string[];
    readonly memory: ProfileMemory;
    readonly allowedTriggers: readonly PersonaTrigger[];
    readonly modelTier: 'balanced' | 'deep';
    readonly effort: 'low' | 'medium' | 'high';
    readonly maxTurns: number;
}
