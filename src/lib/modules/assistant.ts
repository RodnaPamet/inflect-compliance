/**
 * The module registry of the in-product assistant (Islestone module 6.4a).
 *
 * One declaration per granted module (`src/lib/modules/<m>/assistant.ts`,
 * imported here through a seam in `eslint-rules/module-boundaries.js`), or
 * `null` for a module the assistant knows only by its tools, as it knew every
 * module before. A workspace is told only about a module it holds, and a
 * person only about one they may open.
 *
 * Light and client-safe: the sheet reads it in the browser.
 */
import type { ModuleAssistant, ModuleAssistantStarter } from './assistant-types';
import type { GrantedModuleId } from './gate';
import { CRM_ASSISTANT } from './crm/assistant';
import { ERP_ASSISTANT } from './erp/assistant';
import { PM_ASSISTANT } from './pm/assistant';

export const MODULE_ASSISTANTS: Readonly<Record<GrantedModuleId, ModuleAssistant | null>> = {
    CRM: CRM_ASSISTANT,
    ERP: ERP_ASSISTANT,
    PM: PM_ASSISTANT,
};

export interface HeldModuleAssistant {
    readonly module: GrantedModuleId;
    readonly assistant: ModuleAssistant;
}

/** The declarations that count for a person: of a module the workspace holds, whose opening key they hold. */
export function moduleAssistantsFor(
    held: readonly GrantedModuleId[] | null | undefined,
    holds: (permission: string) => boolean,
): HeldModuleAssistant[] {
    return (held ?? []).flatMap((module) => {
        const assistant = MODULE_ASSISTANTS[module] ?? null;
        return assistant !== null && holds(assistant.permission) ? [{ module, assistant }] : [];
    });
}

/** The most starters one page offers. */
const MAX_STARTERS = 3;

/** The starters of the first declaration that has one for `path` (after `/t/<slug>`), and its texts. */
export function moduleStartersOn(
    path: string,
    beside: string | null,
    modules: readonly HeldModuleAssistant[],
    holds: (permission: string) => boolean,
): { texts: string; starters: readonly ModuleAssistantStarter[] } | null {
    for (const { assistant } of modules) {
        const at = beside === assistant.beside.kind ? assistant.beside.page : path;
        const starters = assistant.starters.filter((s) => s.on.test(at) && holds(s.permission)).slice(0, MAX_STARTERS);
        if (starters.length > 0) return { texts: assistant.texts, starters };
    }
    return null;
}
