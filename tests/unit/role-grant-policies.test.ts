/**
 * Nobody hands out authority they do not hold — the rule itself
 * (`policies/role-grant.policies.ts`), over every built-in role and every
 * API-key scope.
 *
 * The half that matters most to an ordinary workspace is what the rule does NOT
 * refuse. A built-in ADMIN deliberately lacks keys other roles carry (the
 * OWNER-tier three, the restricted ERP keys, the keys of a module the workspace
 * does not hold), and none of those may stop them inviting an ADMIN, an EDITOR,
 * a READER or an AUDITOR, or issuing any key scope the API offers. Who asks the
 * rule is `tests/unit/built-in-role-grant-writers.test.ts`.
 */
import { makeRequestContext } from '../helpers/make-context';
import {
    assertMayGrant,
    assertMayGrantBuiltInRole,
    grantBeyondHolder,
} from '@/app-layer/policies/role-grant.policies';
import { scopesToPermissions, VALID_SCOPES } from '@/lib/auth/api-key-auth';
import { CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER } from '@/lib/custom-role-grant-refusal';
import { getPermissionsForRole, withHeldModules, type PermissionSet } from '@/lib/permissions';
import { ASSIGNABLE_TENANT_ROLES } from '@/lib/roles';
import type { RequestContext } from '@/app-layer/types';

type Modules = Pick<RequestContext, 'heldModules' | 'readOnlyModules'>;

const WORKSPACES: ReadonlyArray<readonly [string, Modules]> = [
    ['a workspace with no module', { heldModules: [] }],
    ['a workspace holding CRM', { heldModules: ['CRM'] }],
    ['a workspace whose CRM is read-only', { heldModules: ['CRM'], readOnlyModules: ['CRM'] }],
    ['a workspace holding CRM and ERP', { heldModules: ['CRM', 'ERP'] }],
];

/** A caller as `resolveTenantContext` builds one: the set masked by the workspace's modules. */
function caller(role: 'OWNER' | 'ADMIN', modules: Modules, set: PermissionSet = getPermissionsForRole(role)) {
    return makeRequestContext(role, {
        ...modules,
        appPermissions: withHeldModules(set, modules.heldModules, modules.readOnlyModules),
    });
}

function without(set: PermissionSet, domain: keyof PermissionSet, key: string): PermissionSet {
    return { ...set, [domain]: { ...set[domain], [key]: false } } as PermissionSet;
}

describe.each(WORKSPACES)('in %s', (_label, modules) => {
    it.each(ASSIGNABLE_TENANT_ROLES.map((r) => [r]))('an OWNER hands out %s', (role) => {
        expect(() => assertMayGrantBuiltInRole(caller('OWNER', modules), role)).not.toThrow();
    });

    it.each(ASSIGNABLE_TENANT_ROLES.filter((r) => r !== 'OWNER').map((r) => [r]))(
        'an ordinary ADMIN hands out %s',
        (role) => {
            expect(() => assertMayGrantBuiltInRole(caller('ADMIN', modules), role)).not.toThrow();
        },
    );

    it('an ADMIN does not hand out OWNER: it holds exactly the three OWNER-tier keys they lack', () => {
        expect(grantBeyondHolder(caller('ADMIN', modules), getPermissionsForRole('OWNER')).sort()).toEqual([
            'admin.agent_ownership',
            'admin.owner_management',
            'admin.tenant_lifecycle',
        ]);
    });

    it.each(['OWNER', 'ADMIN'] as const)('an ordinary %s issues a key with any scope, `*` included', (role) => {
        const ctx = caller(role, modules);
        const beyond = [...VALID_SCOPES, '*']
            .map((scope) => [scope, grantBeyondHolder(ctx, scopesToPermissions([scope]))] as const)
            .filter(([, keys]) => keys.length > 0);
        expect(beyond).toEqual([]);
    });
});

describe('an administrator whose custom role withholds something', () => {
    const full = getPermissionsForRole('ADMIN');
    const narrowed = without(without(full, 'admin', 'sso'), 'controls', 'edit');
    const ctx = caller('ADMIN', { heldModules: [] }, narrowed);

    it('hands out no role that carries it, and is told which keys', () => {
        expect.assertions(2);
        try {
            assertMayGrantBuiltInRole(ctx, 'ADMIN');
        } catch (err) {
            expect(err).toMatchObject({ status: 403, details: { reason: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER } });
            expect((err as { details: { exceeded: string[] } }).details.exceeded.sort()).toEqual([
                'admin.sso',
                'controls.edit',
            ]);
        }
    });

    it('is refused an EDITOR for the key EDITOR carries, and hands out a READER and an AUDITOR', () => {
        expect(grantBeyondHolder(ctx, getPermissionsForRole('EDITOR'))).toEqual(['controls.edit']);
        expect(() => assertMayGrantBuiltInRole(ctx, 'READER')).not.toThrow();
        expect(() => assertMayGrantBuiltInRole(ctx, 'AUDITOR')).not.toThrow();
    });

    it('is judged on what a change adds: a permission the person already has is not handed out', () => {
        // A demotion, and a move that adds only what they hold.
        expect(() => assertMayGrantBuiltInRole(ctx, 'EDITOR', full)).not.toThrow();
        // From a set lacking one of the two, only that one is added.
        expect(grantBeyondHolder(ctx, full, without(full, 'admin', 'sso'))).toEqual(['admin.sso']);
        expect(grantBeyondHolder(ctx, full, full)).toEqual([]);
    });

    it('issues no key scope that carries it', () => {
        expect(() => assertMayGrant(ctx, scopesToPermissions(['*']))).toThrow(/controls\.edit/);
        expect(() => assertMayGrant(ctx, scopesToPermissions(['controls:read']))).not.toThrow();
    });
});
