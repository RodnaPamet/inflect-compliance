/**
 * The texts the granted modules offer to the Platform's knowledge store
 * (Islestone module 6.5b1; the contract is `./knowledge-source-types.ts`).
 *
 * One declaration per module, each the module's own file
 * (`src/lib/modules/<m>/knowledge-sources.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`). Their one reader is the Platform's use
 * case `src/app-layer/usecases/module-knowledge.ts`.
 *
 * GRC's five sources are not here: they are a closed list of their own
 * (`KNOWLEDGE_SOURCE_MODELS`), and the store files both by name in one column.
 * `tests/unit/module-knowledge-sources.test.ts` refuses a name used twice.
 */
import type { GrantedModuleId } from './gate';
import type { ModuleKnowledge, ModuleKnowledgeSource } from './knowledge-source-types';
import { pmKnowledge } from './pm/knowledge-sources';

export const MODULE_KNOWLEDGE: Readonly<Record<GrantedModuleId, ModuleKnowledge | null>> = {
    CRM: null,
    ERP: null,
    PM: pmKnowledge,
};

/** The module's source of that name. An unknown one is a mistake in the calling code, never an answer. */
export function moduleKnowledgeSource(module: GrantedModuleId, name: string): ModuleKnowledgeSource {
    const source = MODULE_KNOWLEDGE[module]?.sources.find((s) => s.name === name);
    if (!source) throw new Error(`the ${module} module declares no knowledge source of that name`);
    return source;
}
