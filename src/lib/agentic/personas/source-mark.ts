/**
 * THE PERSONA SOURCE MARK (agent personas, Step 2; decision D3 of
 * `docs/agent-personas.md`).
 *
 * A profile version adopted from a persona records which persona, which version
 * of it, and a hash of what that persona was (`personaContentHash`). Whether
 * the version has been EDITED from the persona is never stored: it is derived
 * by hashing the version's own settings in the same shape and comparing.
 *
 * The hash covers every setting a version holds that decides what its agent
 * does: the instructions, tools, skills, tier, effort, turns, compaction,
 * deferred tools, memory, output kind, triggers, flow and sub-agents. A persona
 * has no flow or sub-agents, so a version that adds either reads as edited.
 * Lists are sorted here, so the order a caller wrote them in never decides.
 *
 * Server only: it uses `node:crypto`, and a client component may import the
 * catalogue (`./index`), so the hash lives apart from it.
 */
import { createHash } from 'node:crypto';

/** Domain of the hash. A change to its shape is a new domain, never a re-base. */
export const PERSONA_COMPARABLE_HASH_DOMAIN = 'inflect-agent-persona-comparable/1';

/** The settings the hash reads, as the version stores them (instructions decrypted). */
export interface PersonaComparableFields {
    readonly instructions: string;
    readonly toolNames: readonly string[];
    readonly skillRefs: readonly { readonly origin: string; readonly name: string }[];
    readonly modelTier: string;
    readonly effort: string;
    readonly maxTurns: number;
    readonly compactionThresholdTokens: number | null;
    readonly deferredToolNames: readonly string[];
    readonly memoryMode: string;
    readonly memoryRetentionDays: number | null;
    readonly memoryCategories: readonly string[];
    readonly outputKind: string;
    readonly allowedTriggers: readonly string[];
    readonly flowJson: string | null;
    readonly subagentsJson: string | null;
}

const sorted = (xs: readonly string[]): string[] => [...xs].sort();

/** Hex SHA-256 of the version's settings in one fixed shape. */
export function personaComparableHash(f: PersonaComparableFields): string {
    const skills = sorted(f.skillRefs.map((r) => `${r.origin}:${r.name}`));
    return createHash('sha256')
        .update(
            JSON.stringify([
                PERSONA_COMPARABLE_HASH_DOMAIN,
                f.instructions,
                sorted(f.toolNames),
                skills,
                f.modelTier,
                f.effort,
                f.maxTurns,
                f.compactionThresholdTokens,
                sorted(f.deferredToolNames),
                f.memoryMode,
                f.memoryRetentionDays,
                sorted(f.memoryCategories),
                f.outputKind,
                sorted(f.allowedTriggers),
                f.flowJson,
                f.subagentsJson,
            ]),
            'utf8',
        )
        .digest('hex');
}

/** The mark as the version stores it: all three columns, or none (CHECK). */
export interface PersonaSourceMark {
    readonly personaKey: string;
    readonly personaVersion: number;
    readonly personaContentHash: string;
}

/** A stored mark, or null when the version was not adopted from a persona. */
export function storedPersonaMark(row: {
    personaKey: string | null;
    personaVersion: number | null;
    personaContentHash: string | null;
}): PersonaSourceMark | null {
    if (row.personaKey === null || row.personaVersion === null || row.personaContentHash === null) return null;
    return { personaKey: row.personaKey, personaVersion: row.personaVersion, personaContentHash: row.personaContentHash };
}
