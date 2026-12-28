/**
 * The module agent template registry (Inflect Business P11.3c; U25).
 *
 * One list per granted module, each the module's own declaration
 * (`src/lib/modules/<m>/agent-templates.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`). Its one reader is the lightweight
 * agent builder (`src/app-layer/usecases/agent-builder.ts`), which offers a
 * module's templates only where the workspace holds the module.
 *
 * Kept out of the module manifests on purpose: the manifests are read in the
 * browser, and templates are server data.
 */
import { CRM_AGENT_TEMPLATES } from './crm/agent-templates';
import { ERP_AGENT_TEMPLATES } from './erp/agent-templates';
import type { GrantedModuleId } from './gate';
import type { ModuleAgentTemplate } from './agent-template-types';
import { PM_AGENT_TEMPLATES } from './pm/agent-templates';

export const MODULE_AGENT_TEMPLATES: Readonly<Record<GrantedModuleId, readonly ModuleAgentTemplate[]>> = {
    CRM: CRM_AGENT_TEMPLATES,
    ERP: ERP_AGENT_TEMPLATES,
    PM: PM_AGENT_TEMPLATES,
};

export interface RegisteredAgentTemplate extends ModuleAgentTemplate {
    readonly module: GrantedModuleId;
    /** `<module>:<name>`, the key the builder and its API use. */
    readonly key: string;
}

function registered(moduleId: GrantedModuleId, t: ModuleAgentTemplate): RegisteredAgentTemplate {
    return { ...t, module: moduleId, key: `${moduleId}:${t.name}` };
}

/** Every template, module by module in a fixed order, each list as declared. */
export function moduleAgentTemplates(): readonly RegisteredAgentTemplate[] {
    return (Object.keys(MODULE_AGENT_TEMPLATES) as GrantedModuleId[])
        .sort()
        .flatMap((moduleId) => MODULE_AGENT_TEMPLATES[moduleId].map((t) => registered(moduleId, t)));
}

/** The templates of the modules a workspace holds, and no other. */
export function agentTemplatesFor(held: readonly GrantedModuleId[] | null | undefined): readonly RegisteredAgentTemplate[] {
    const holds = new Set(held ?? []);
    return moduleAgentTemplates().filter((t) => holds.has(t.module));
}

/** The template a key names, only among the held modules' templates. */
export function agentTemplateFor(
    held: readonly GrantedModuleId[] | null | undefined,
    key: string,
): RegisteredAgentTemplate | null {
    return agentTemplatesFor(held).find((t) => t.key === key) ?? null;
}
