/**
 * The granted modules' tools that search by meaning, as the mount gate needs
 * them (Islestone module 6.5d): each tool's name, its keys, what its search is
 * made of and the deployment's switch. Never the tool: the gate is asked
 * on every run of every engine (`src/lib/mcp/mount-gated-tools.ts`), and a tool
 * would bring its use case and the database layer with it.
 *
 * One declaration per module, each the module's own file
 * (`src/lib/modules/<m>/knowledge-tool.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`). A module that searches by meaning only
 * on its own pages declares none. What opens a tool is an evaluation record,
 * never its declaration (`src/app-layer/services/knowledge-search-mount.ts`).
 */
import type { PermissionKey } from '@/lib/security/permission-key';

import type { GrantedModuleId } from './gate';
import type { ModuleDeploymentSwitch } from './manifest-types';
import { pmKnowledgeTool } from './pm/knowledge-tool';

export interface ModuleKnowledgeTool {
    readonly name: string;
    /** What the funnel asks of the acting context: the tool's own `authorize.keys`. */
    readonly keys: readonly PermissionKey[];
    /**
     * How the module's texts are made into passages, by a name that begins with the module's and moves
     * when it does. Like the next, part of the revision a record is about, so a record of one module's
     * search is never another's.
     */
    readonly chunker: `${string}:${string}`;
    /** A passage less similar than this is no answer. */
    readonly minSimilarity: number;
    /** The switch of the module's texts. While it is not `1`, the deployment has no such tool. */
    readonly openWith: ModuleDeploymentSwitch;
}

export const MODULE_KNOWLEDGE_TOOLS: Readonly<Record<GrantedModuleId, ModuleKnowledgeTool | null>> = {
    CRM: null,
    ERP: null,
    PM: pmKnowledgeTool,
};
