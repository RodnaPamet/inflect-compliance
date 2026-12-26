/**
 * MODULE RECORD SCOPES (Islestone module 8.4c): the modules that can close a part
 * of their records to some of their people, each by its own declaration
 * (`src/lib/modules/<m>/record-scopes.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`; the contract is `./record-scope-types.ts`).
 *
 * PM is the only one: a project can be private (8.4b). CRM and ERP answer who may
 * read their records with the module's keys alone, so they have none.
 *
 * Their one reader is `src/app-layer/usecases/module-record-visibility.ts`. A hook is
 * loaded when it is first needed, because the pages that ask are the Platform's and
 * must not load a module's code for a workspace without it. Server-only.
 */
import type { GrantedModuleId } from './gate';
import type { ModuleRecordScopes } from './record-scope-types';

const SCOPES: Readonly<Record<GrantedModuleId, (() => Promise<ModuleRecordScopes>) | null>> = {
    CRM: null,
    ERP: null,
    PM: async () => (await import('./pm/record-scopes')).pmRecordScopes,
};

/** The modules that have scopes, in a fixed order. */
export const MODULES_WITH_SCOPES: readonly GrantedModuleId[] = (Object.keys(SCOPES) as GrantedModuleId[]).filter((id) => SCOPES[id] !== null).sort();

/** The module's hook, or null where its records have no scopes. */
export async function recordScopesOf(module: GrantedModuleId): Promise<ModuleRecordScopes | null> {
    const load = SCOPES[module];
    return load ? load() : null;
}
