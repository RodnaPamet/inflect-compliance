/**
 * MODULE API KEY LIMITS (Islestone module A37; the module map's decision 824).
 *
 * An API key is the Platform's (`TenantApiKey`). A module may narrow one
 * further, on records only it knows: PM limits a key to named projects. The
 * module keeps that limit in its own table, naming the key, and registers a
 * hook here:
 *
 *   - `write`, in the transaction that creates the key, so a key that asked for
 *     a limit never exists without it;
 *   - `read`, each time the key is verified (`src/lib/auth/api-key-modules.ts`),
 *     whose answer is carried on `ctx.apiKeyModuleLimits` for the module's own
 *     policies. A context of a key with no answer is a key that reaches nothing
 *     in the module, never everything;
 *   - `describe`, for the API keys page.
 *
 * A limit is set when the key is made and never changed: re-issue the key.
 *
 * Each hook is loaded when it is first needed: verification runs on every
 * request a key makes, and only a key with a module's scope needs one. The
 * registry is exhaustive over the granted modules, as the other module hooks
 * are. Server-only.
 */
import type { ApiKeyLimitHook } from '@/lib/modules/api-key-limit-types';
import type { GrantedModuleId } from '@/lib/modules/gate';

const HOOKS: Readonly<Record<GrantedModuleId, (() => Promise<ApiKeyLimitHook>) | null>> = {
    CRM: null,
    ERP: null,
    PM: async () => (await import('@/lib/modules/pm/api-key-limits')).pmApiKeyLimitHook,
};

/** The module's hook, or null when it narrows no key. */
export async function apiKeyLimitHookOf(module: GrantedModuleId): Promise<ApiKeyLimitHook | null> {
    const load = HOOKS[module];
    return load ? load() : null;
}
