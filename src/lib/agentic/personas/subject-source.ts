/**
 * Which personas have nothing to work on without document search
 * (`docs/agent-personas.md`, "The picker").
 *
 * No tool reads a supplier, an AI system or a record of processing, so these
 * three learn what they review only from the documents `search_knowledge` finds.
 * Kept beside the catalogue and not in it: it says something about the tools,
 * not about the persona, so it moves no persona's version.
 */
export const PERSONAS_READING_ONLY_DOCUMENTS: readonly string[] = ['privacy-assessment', 'ai-governance', 'third-party-risk'];

/** Whether this persona has nothing to review, given the tools the agent cannot use: not offered here, or not granted. */
export function personaHasNoSubject(key: string, missingTools: readonly string[]): boolean {
    return PERSONAS_READING_ONLY_DOCUMENTS.includes(key) && missingTools.includes('search_knowledge');
}
