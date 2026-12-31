/**
 * Whether the deployment opened the module's texts to the knowledge index
 * (`PM_KNOWLEDGE`, Islestone module 6.5). Closed, nothing of the module is read
 * or embedded for search by meaning, and its writers mark only what the index
 * already knows (`src/app-layer/repositories/pm/knowledge-marks.ts`).
 *
 * The Platform asks the same switch by the module's declaration
 * (`moduleKnowledgeOpen`); a repository cannot import that. Server-only.
 */
import { env } from '@/env';

export function isPmKnowledgeOpen(): boolean {
    return env.PM_KNOWLEDGE === '1';
}
