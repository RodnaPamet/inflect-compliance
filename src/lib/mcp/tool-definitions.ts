/**
 * The live tool DEFINITIONS this build carries, as one list.
 *
 * `tool-catalogue.ts` is the leaf list of tool NAMES and stays that way — its
 * whole reason for existing is that an admin route granting a tool should not
 * drag the dashboard cache and the proposal queue in behind it. This module is
 * the opposite trade, made once and deliberately: the manifest-approval surface
 * needs the DESCRIPTIONS and the SCHEMAS, which only the registries hold, so it
 * pays the import cost that the name list refuses.
 *
 * Nothing on the hot path imports this. The MCP funnel already has the tool
 * object in hand, and the boundary store works from hashes; this is read by the
 * admin usecase, once per request, on a route a person clicks.
 */
import { RUN_CODE_TOOL_DEFINITION } from '@/lib/agentic/code-execution/run-code-tool';
import { RECALL_MEMORY_DESCRIPTOR } from '@/lib/agentic/memory/recall-tool-shape';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';

import { moduleReadToolsFor, READ_TOOLS } from './tools/registry';
import { proposeToolsFor } from './tools/propose-tools';
import type { ToolDefinition } from './tool-manifest';

/** The three fields a pin covers. A built-in or a module tool pins no annotations: its hints are code (`pinned-definition.ts`). */
const definitionOf = ({ name, description, inputSchema }: ToolDefinition): ToolDefinition => ({ name, description, inputSchema });

/**
 * Every tool of this build that a workspace holding `held` can be offered, in
 * catalogue order: the read and propose tools `tools/list` advertises, those of
 * the modules it holds, and the two an engine binds to a run (`run_code`,
 * `recall_memory`). Each goes through the same funnel, which pins its
 * definition on first use and refuses it when that changes, so each must be
 * here: a tool left out would stay refused for good, because the approval would
 * answer that no such tool exists (#6808).
 *
 * Derived from the registries rather than restated, so a tool cannot be added
 * to the server and left out of the approval surface. An external tool has a
 * surface of its own (`usecases/external-mcp-tools.ts`).
 */
export function toolDefinitionsFor(held: readonly GrantedModuleId[] | null | undefined): ToolDefinition[] {
    return [
        ...READ_TOOLS.map(definitionOf),
        ...moduleReadToolsFor(held).map(definitionOf),
        ...proposeToolsFor(held).map(definitionOf),
        definitionOf(RUN_CODE_TOOL_DEFINITION),
        definitionOf(RECALL_MEMORY_DESCRIPTOR),
    ];
}

/** Every tool this build defines, whichever modules a workspace holds. */
export function allToolDefinitions(): ToolDefinition[] {
    return toolDefinitionsFor(GRANTED_MODULES);
}

/** One tool's live definition, or `null` when this build does not define it. */
export function toolDefinitionByName(name: string): ToolDefinition | null {
    return allToolDefinitions().find((d) => d.name === name) ?? null;
}
