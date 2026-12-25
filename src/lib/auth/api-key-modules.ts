/**
 * What an API key holds in the role-layered modules (Islestone module A37;
 * Islestone's `permissionsForKey`, same licensor; its owner decisions 645, 647
 * and 648; the module map's decision 824).
 *
 * A Platform domain is granted to a key by its scopes alone. A layered module's
 * is not: its keys come from a person's role IN the module, so a key holds the
 * INTERSECTION of
 *
 *   - the module keys its scopes name (`ModuleRoleLayer.keyApi`), and
 *   - the keys its CREATOR holds in the module now: their ACTIVE membership and
 *     their module role, read again each time the key is verified. A creator who
 *     left, or was deactivated, holds none, so neither does the key.
 *
 * Beside them it carries the module's own limit on the key
 * (`src/lib/modules/api-key-limits.ts`: PM's projects) and the creator's module
 * role, which the module's visibility rules read. It can only narrow.
 *
 * A key bound to an agent holds the READ keys alone, whatever its scopes name
 * (`agentMayHoldModuleScope`): an agent reads the module through its own tools
 * at `/api/mcp`, and what it would change is a proposal a person approves,
 * never a write of its key.
 *
 * A key that names no module scope costs no query.
 */
import type { Role } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { membershipInflectRole, permissionsForMembership, resolveModuleRoles } from '@/lib/permissions';
import prisma from '@/lib/prisma';
import type { ModuleKeyLimit } from '@/lib/modules/api-key-limit-types';
import { apiKeyLimitHookOf } from '@/lib/modules/api-key-limits';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { layerKeysOfScopes, layerOfKeyScope, moduleRoleLayers, type ModuleRoles } from '@/lib/modules/role-layers';

export interface ApiKeyModuleAuthority {
    /** The layered domains as the key holds them; laid over the scope-derived set. */
    readonly domains: Record<string, Record<string, boolean>>;
    readonly moduleRoles: ModuleRoles;
    readonly limits: Partial<Record<GrantedModuleId, ModuleKeyLimit>>;
}

const NOTHING: ApiKeyModuleAuthority = { domains: {}, moduleRoles: {}, limits: {} };

/** The action every read key of a layered module is spelled with. */
const READ_ACTION = 'view';

/** Whether an agent's key may name this module scope: one that names read keys and no other. */
export function agentMayHoldModuleScope(scope: string): boolean {
    const layer = layerOfKeyScope(scope);
    if (layer === null) return false;
    const named = [...layerKeysOfScopes(layer, [scope])];
    return named.length > 0 && named.every((key) => key.endsWith(`.${READ_ACTION}`));
}

/** The scopes of a layered module among `scopes`. */
export function moduleScopesOf(scopes: readonly string[]): string[] {
    return scopes.filter((s) => layerOfKeyScope(s) !== null);
}

/**
 * The key's authority in every held, layered module its scopes name. `ctx` is
 * the key's context as built so far: its workspace, its creator, its id and the
 * modules the workspace holds.
 */
export async function resolveApiKeyModuleAuthority(ctx: RequestContext, scopes: readonly string[]): Promise<ApiKeyModuleAuthority> {
    const layers = moduleRoleLayers().filter(
        (l) => ctx.heldModules?.includes(l.module) && scopes.some((s) => layerOfKeyScope(s) === l),
    );
    if (layers.length === 0) return NOTHING;

    const membership = await prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: ctx.tenantId, userId: ctx.userId } },
        select: {
            role: true,
            status: true,
            customRole: { select: { permissionsJson: true, baseRole: true } },
            moduleRoles: { select: { module: true, role: true } },
        },
    });
    if (!membership || membership.status !== 'ACTIVE') return NOTHING;

    const held = permissionsForMembership(membership) as unknown as Record<string, Record<string, boolean>>;
    const inflectRole: Role = membershipInflectRole(membership);
    const roles = resolveModuleRoles(membership.moduleRoles, inflectRole, layers.map((l) => l.module));

    const domains: Record<string, Record<string, boolean>> = {};
    const limits: Partial<Record<GrantedModuleId, ModuleKeyLimit>> = {};
    for (const layer of layers) {
        const named = layerKeysOfScopes(layer, scopes);
        for (const [domain, actions] of Object.entries(layer.schema)) {
            domains[domain] = Object.fromEntries(actions.map((a) => [a, held[domain]?.[a] === true && named.has(`${domain}.${a}`) && (!ctx.agentId || a === READ_ACTION)]));
        }
        const hook = await apiKeyLimitHookOf(layer.module);
        if (hook) limits[layer.module] = await hook.read(ctx);
    }
    return { domains, moduleRoles: roles, limits };
}
