/**
 * TOOLS BEHIND A MOUNT GATE: offered only once an evaluation record shows
 * they work (G11 of the AI architecture roadmap: no record, no tool).
 *
 * `search_knowledge`, offered only while a passing RAG evaluation record exists
 * for the deployment's retriever revision (vector store Phase 3.5,
 * `app-layer/services/knowledge-search-mount.ts`), and on the same terms each
 * module's search by meaning (`src/lib/modules/knowledge-tools.ts`; PM's
 * `pm_find_related`, Islestone module 6.5d).
 *
 * And a module's PROPOSING tool that stands behind a skill of the module's
 * (`behindSkill` of its proposal action, module 6.6e). Its gate is the skills'
 * own: the record for the skill's exact text (`flue/skills/mount-gate.ts`). An
 * action whose release has not come (`offered: false`) has no tool anywhere, so
 * it has no gate here either.
 *
 * A gate answers in three states, and the difference matters to what a run
 * records:
 *
 *   MOUNTED    the tool is in the catalogue like any other.
 *   UNMOUNTED  the feature is configured and nothing has shown it works: the
 *              tool is in no catalogue, and a run that would have been offered
 *              it records `RETRIEVER_NOT_EVALUATED` or `SKILL_NOT_EVALUATED`
 *              (`unmountedTools`).
 *   ABSENT     the feature is not configured in this deployment at all: the
 *              tool is in no catalogue, and no run records anything about it.
 *
 * A workspace that does not hold a module is in a fourth: the module's keys are
 * switched off there (`withHeldModules`), so its tool is not one the invocation
 * would load, and nothing is recorded about it either.
 *
 * A module's proposing tool can be closed in ONE workspace besides, because people
 * there refused most of what it proposed (`agentic/module-skill-brake.ts`). That is
 * read with the invocation (`McpInvocation.pausedTools`), since the gates above are the
 * deployment's and know no workspace; a run records `SKILL_PAUSED` for it.
 *
 * It holds each tool's NAME and KEYS (`knowledge-search-descriptor.ts`, the
 * modules' `knowledge-tool.ts`, `agentic/module-proposal-catalogue.ts`), never
 * the tool: importing the tool would pull its usecase and the database layer
 * into every engine's offer.
 *
 * A module of its own rather than part of `tools/registry.ts`, and outside
 * `tools/` (whose files the read-suite guardrails treat as tool definitions):
 * the engines' offer (`engine-tools/offer-tools.ts`) asks it on every run, and
 * suites that replace the registry with a few functions must not lose the offer
 * by doing so.
 */
import { getKnowledgeSearchMount, getModuleKnowledgeMount } from '@/app-layer/services/knowledge-search-mount';
import { shippedSkillPasses } from '@/lib/agentic/flue/skills/resolve';
import { MODULE_PROPOSAL_ACTION_ENTRIES, type ModuleProposalActionEntry } from '@/lib/agentic/module-proposal-catalogue';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_KNOWLEDGE_TOOLS } from '@/lib/modules/knowledge-tools';

import { isToolLoadable, loadableSetOf, type McpInvocation } from './authorize';
import { SEARCH_KNOWLEDGE_KEYS, SEARCH_KNOWLEDGE_TOOL } from './knowledge-search-descriptor';
import { toolIsLoadable } from './loadable-tools';
import { canSee } from './tool-visibility';

export type MountGateState = 'MOUNTED' | 'UNMOUNTED' | 'ABSENT';

/** A gated tool as the offer needs it: its name, who would see it, its gate and what a run records of a closed one. Never the tool itself (see the header). */
interface MountGatedTool {
    readonly name: string;
    /** Asked of the acting context. A proposing tool names none: its keys are the principal's, asked when it is called. */
    readonly keys: readonly string[];
    /** A proposing tool's module, which the workspace has to hold. */
    readonly module?: GrantedModuleId;
    readonly state: () => MountGateState;
    readonly unmountedAs: 'RETRIEVER_NOT_EVALUATED' | 'SKILL_NOT_EVALUATED';
}

const MOUNT_GATED_TOOLS: readonly MountGatedTool[] = [
    { name: SEARCH_KNOWLEDGE_TOOL, keys: SEARCH_KNOWLEDGE_KEYS, state: () => getKnowledgeSearchMount().state, unmountedAs: 'RETRIEVER_NOT_EVALUATED' },
    ...GRANTED_MODULES.flatMap((module): MountGatedTool[] => {
        const tool = MODULE_KNOWLEDGE_TOOLS[module];
        return tool ? [{ name: tool.name, keys: tool.keys, state: () => getModuleKnowledgeMount(module).state, unmountedAs: 'RETRIEVER_NOT_EVALUATED' }] : [];
    }),
    ...(MODULE_PROPOSAL_ACTION_ENTRIES as readonly ModuleProposalActionEntry[]).flatMap(({ module, toolName, offered, behindSkill }): MountGatedTool[] =>
        behindSkill === undefined || offered === false
            ? []
            : [{ name: toolName, keys: [], module, state: () => (shippedSkillPasses(behindSkill) ? 'MOUNTED' : 'UNMOUNTED'), unmountedAs: 'SKILL_NOT_EVALUATED' }],
    ),
];

function gateOf(name: string): (() => MountGateState) | undefined {
    return MOUNT_GATED_TOOLS.find((g) => g.name === name)?.state;
}

/** Is this tool offered: its gate open, or no gate at all? */
export function toolMounted(name: string): boolean {
    const state = gateOf(name);
    return state === undefined || state() === 'MOUNTED';
}

/**
 * The gated tools this invocation WOULD load but for an UNMOUNTED gate:
 * exposed, granted, permitted by the card and visible to the acting context,
 * and withheld only because nothing has shown they work, or because this workspace
 * paused them. The engines record
 * each as an omission under its reason, so a run that was granted the tool says
 * why it was not offered rather than looking as if the grant were missing. A
 * tool whose feature is ABSENT is not listed: the deployment does not have it.
 */
export function unmountedTools(inv: McpInvocation): ReadonlyArray<{ readonly name: string; readonly reason: MountGatedTool['unmountedAs'] | 'SKILL_PAUSED' }> {
    const paused = inv.pausedTools ?? [];
    const loadableButForThePause = { ...loadableSetOf(inv), offered: paused };
    return [
        ...MOUNT_GATED_TOOLS.filter((g) => g.state() === 'UNMOUNTED')
            .filter((g) => g.module === undefined || inv.ctx.heldModules?.includes(g.module) === true)
            .filter((g) => isToolLoadable(inv, g.name) && canSee(inv, g.keys))
            .map((g) => ({ name: g.name, reason: g.unmountedAs })),
        ...paused.filter((name) => toolIsLoadable(loadableButForThePause, name)).map((name) => ({ name, reason: 'SKILL_PAUSED' as const })),
    ];
}

/** Every gated tool that this invocation is not offered now, whatever the reason. */
export function withheldToolNames(inv: McpInvocation): string[] {
    return [...MOUNT_GATED_TOOLS.filter((g) => g.state() !== 'MOUNTED').map((g) => g.name), ...(inv.pausedTools ?? [])];
}
