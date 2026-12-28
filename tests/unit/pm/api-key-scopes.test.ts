/**
 * What an API key's scopes name in the PM module, and how far the projects it is
 * limited to narrow what it sees (Islestone module A37a; Islestone's
 * `tests/unit/api-keys/scopes.test.ts`, same licensor; its owner decisions 645,
 * 647 and 648).
 */
import { projectRowVisibilityWhere, projectVisibilityWhere, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { VALID_SCOPES, scopesToPermissions } from '@/lib/auth/api-key-auth';
import { layerKeysOfScopes, layerOfKeyScope, PM_ROLE_LAYER } from '@/lib/modules/role-layers';
import { PM_API_KEY_SCOPE_KEYS, PM_API_KEY_SCOPES, isPmApiKeyScope } from '@/lib/modules/pm/contract/api-keys';
import { PM_PERMISSION_SCHEMA, pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';

const everyKey = [...layerKeysOfScopes(PM_ROLE_LAYER, PM_API_KEY_SCOPES)].sort();

describe("the module's API key scopes", () => {
    it('are a closed list without a wildcard, all of them issuable', () => {
        expect([...PM_API_KEY_SCOPES]).toEqual(['pm:read', 'pm_work_items:read', 'pm_work_items:write', 'pm_comments:write', 'pm_work_items:delete']);
        expect(PM_API_KEY_SCOPES.filter((s) => s.includes('*') || !VALID_SCOPES.includes(s))).toEqual([]);
        expect(['pm:*', 'pm:write', 'pm_work_items:*', '*', 'tasks:read', 'toString'].filter((s) => isPmApiKeyScope(s) || layerOfKeyScope(s) !== null)).toEqual([]);
        expect(VALID_SCOPES.filter((s) => s.startsWith('pm') && !isPmApiKeyScope(s))).toEqual([]);
    });

    it('name real keys of the module only', () => {
        const schema: Record<string, readonly string[]> = PM_PERMISSION_SCHEMA;
        expect(everyKey.filter((key) => !schema[key.split('.')[0]!]?.includes(key.split('.')[1]!))).toEqual([]);
    });

    it('reach exactly these keys: no configuration, integration, automation, export, and nothing that is a person’s own', () => {
        expect(everyKey).toEqual([
            'pm.view',
            'pm_cycles.view',
            'pm_projects.view',
            'pm_work_items.assign',
            'pm_work_items.comment',
            'pm_work_items.create',
            'pm_work_items.delete',
            'pm_work_items.edit',
            'pm_work_items.view',
        ]);
    });

    it('let a read scope change nothing', () => {
        const reads = PM_API_KEY_SCOPES.filter((s) => s.endsWith(':read'));
        expect([...layerKeysOfScopes(PM_ROLE_LAYER, reads)].filter((key) => !key.endsWith('.view'))).toEqual([]);
    });

    it('delete only with their own scope, which a Member’s role does not hold', () => {
        const withDelete = PM_API_KEY_SCOPES.filter((s) => PM_API_KEY_SCOPE_KEYS[s].pm_work_items?.includes('delete'));
        expect(withDelete).toEqual(['pm_work_items:delete']);
        expect(pmPermissionsForRole('MEMBER').pm_work_items.delete).toBe(false);
    });

    it('give nothing on the scopes alone: the role is asked where the key is verified', () => {
        const perms = scopesToPermissions(['*', ...PM_API_KEY_SCOPES]) as unknown as Record<string, Record<string, boolean>>;
        const held = Object.keys(PM_PERMISSION_SCHEMA).flatMap((d) => Object.entries(perms[d] ?? {}).flatMap(([a, on]) => (on ? [`${d}.${a}`] : [])));
        expect(held).toEqual([]);
    });
});

describe('the projects a key is limited to', () => {
    // No project is private here: the one read answers none (`ProjectAccessRepository.accessOf`); project-visibility.test.ts has the private ones.
    const NONE_PRIVATE = { $queryRaw: async () => [] } as unknown as PrismaTx;
    const sees = (extra: Partial<RequestContext>) => visibleProjects({ tenantId: 't1', userId: 'u1', moduleRoles: { PM: 'MEMBER' }, ...extra } as RequestContext, NONE_PRIVATE);

    it('narrow what its creator sees, and only narrow', async () => {
        expect(await sees({})).toEqual({ kind: 'ALL' });
        expect(await sees({ apiKeyId: 'k', apiKeyModuleLimits: { PM: { projectIds: null } } })).toEqual({ kind: 'ALL' });
        const limited = await sees({ apiKeyId: 'k', apiKeyModuleLimits: { PM: { projectIds: ['p1'] } } });
        expect(limited).toEqual({ kind: 'GRANTED', projectIds: ['p1'] });
        expect(projectVisibilityWhere(limited)).toEqual({ project: { deletedAt: null, archivedAt: null }, projectId: { in: ['p1'] } });
        expect(projectRowVisibilityWhere(limited)).toEqual({ deletedAt: null, archivedAt: null, id: { in: ['p1'] } });
        const guest = await sees({ moduleRoles: { PM: 'GUEST' }, apiKeyId: 'k', apiKeyModuleLimits: { PM: { projectIds: ['p1'] } } });
        expect(guest).toEqual({ kind: 'GRANTED', projectIds: [], projectsOnly: true });
    });

    it('fail closed: a key whose limit was never read, or whose projects are gone, sees none', async () => {
        const none = { kind: 'GRANTED', projectIds: [] };
        expect(await sees({ apiKeyId: 'k' })).toEqual(none);
        expect(await sees({ apiKeyId: 'k', apiKeyModuleLimits: {} })).toEqual(none);
        expect(await sees({ apiKeyId: 'k', apiKeyModuleLimits: { PM: { projectIds: [] } } })).toEqual(none);
    });
});
