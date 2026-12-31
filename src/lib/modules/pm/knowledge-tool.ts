/**
 * `pm_find_related` as the Platform's mount gate needs it (Islestone module
 * 6.5d; the contract is `../knowledge-tools.ts`). The tool itself is in
 * `./agent-tools.ts` and takes its name and keys from here, so the two cannot
 * name different ones. A leaf: no use case, no database.
 *
 * It searches the passages and with the floor the module's own pages do. Both are
 * part of what an evaluation record is about, so when either changes, the tool
 * closes until a run has measured the search as it is then.
 */
import { KNOWLEDGE_REVISION } from '@/lib/pm/search/knowledge';
import { MIN_SIMILARITY } from '@/lib/pm/search/related';

import type { ModuleKnowledgeTool } from '../knowledge-tools';

export const pmKnowledgeTool = {
    name: 'pm_find_related',
    keys: ['pm_work_items.view'],
    chunker: `pm:${KNOWLEDGE_REVISION}`,
    minSimilarity: MIN_SIMILARITY,
    openWith: 'PM_KNOWLEDGE',
} as const satisfies ModuleKnowledgeTool;
