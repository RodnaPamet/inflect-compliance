/**
 * THE MODULE ROLE LAYER (owner decisions 802, 817 and 819; the Islestone module
 * map, section 5).
 *
 * A role-layered module's keys come from the person's role WITHIN the module,
 * never from their inflect role. This file holds the resolution:
 *   - the default from the inflect role when a member has no row (817);
 *   - inflect's OWNER always the module's OWNER, a confined role always none;
 *   - one path (`permissionsForMembership`), failing closed when a caller did
 *     not read the rows;
 *   - no inflect role and no custom role carries a module key (819);
 *   - a job's system context holds the layer's system role, only where held.
 */
import fc from 'fast-check';
import type { Role } from '@prisma/client';
import {
    PERMISSION_SCHEMA,
    getPermissionsForRole,
    moduleRoleOf,
    parsePermissionsJson,
    permissionsForMembership,
    resolveModuleRoles,
    systemModuleRoles,
    validatePermissionsJson,
    withHeldModules,
    withModuleRoles,
    type PermissionSet,
} from '@/lib/permissions';
import {
    MODULE_ROLE_LAYERS,
    PM_ROLE_LAYER,
    layerOfPermissionDomain,
    moduleRoleLayers,
} from '@/lib/modules/role-layers';
import {
    PM_MODULE_ROLES,
    PM_PERMISSION_SCHEMA,
    defaultPmRole,
    pmPermissionsForRole,
    resolvePmRole,
} from '@/lib/modules/pm/contract/roles';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { GRANTED_MODULES } from '@/lib/modules/gate';
import { TENANT_ROLES } from '@/lib/roles';
import { SCIM_GROUP_PM_ROLES } from '@/lib/scim/roles';

const PM_DOMAINS = Object.keys(PM_PERMISSION_SCHEMA);
const asRecord = (set: PermissionSet) => set as unknown as Record<string, Record<string, boolean>>;
const pmKeysHeld = (set: PermissionSet) =>
    PM_DOMAINS.flatMap((d) => Object.entries(asRecord(set)[d]).filter(([, v]) => v).map(([a]) => `${d}.${a}`));
const inflectSlice = (set: PermissionSet) =>
    Object.fromEntries(Object.entries(asRecord(set)).filter(([d]) => !PM_DOMAINS.includes(d)));

describe('the layer is declared once', () => {
    it('every manifest with a layer names the object MODULE_ROLE_LAYERS holds, and no other module has one', () => {
        for (const id of GRANTED_MODULES) {
            expect({ id, layer: GRANTED_MODULE_MANIFESTS[id].roleLayer ?? null }).toEqual({
                id,
                layer: MODULE_ROLE_LAYERS[id] ?? null,
            });
            if (MODULE_ROLE_LAYERS[id]) expect(GRANTED_MODULE_MANIFESTS[id].roleLayer).toBe(MODULE_ROLE_LAYERS[id]);
        }
        expect(moduleRoleLayers().map((l) => l.module)).toEqual(['PM']);
    });

    it("the layer's domains are exactly PM's, in the permission schema, and decide no inflect domain", () => {
        expect(Object.keys(PM_ROLE_LAYER.schema).sort()).toEqual([...PM_DOMAINS].sort());
        for (const d of PM_DOMAINS) expect(PERMISSION_SCHEMA[d as keyof PermissionSet]).toEqual(PM_PERMISSION_SCHEMA[d as keyof typeof PM_PERMISSION_SCHEMA]);
        for (const d of ['controls', 'tasks', 'crm', 'erp', 'admin']) expect(layerOfPermissionDomain(d)).toBeNull();
        expect(layerOfPermissionDomain('pm_projects')).toBe(PM_ROLE_LAYER);
    });
});

describe('what a directory group may give (part 8.3b)', () => {
    it("is every role a person may be given but the module's owner, each holding all the next holds", () => {
        const { groupRoles, assignableRoles, roles } = PM_ROLE_LAYER;
        expect(groupRoles).toEqual(assignableRoles.filter((r) => r !== roles[0]));
        // The tie between two groups goes to the first, so it must take nothing away.
        groupRoles.slice(1).forEach((role, i) => {
            const more = pmKeysHeld(PM_ROLE_LAYER.permissionsForRole(groupRoles[i]) as unknown as PermissionSet);
            const less = pmKeysHeld(PM_ROLE_LAYER.permissionsForRole(role) as unknown as PermissionSet);
            expect(less.length).toBeGreaterThan(0);
            expect(less.filter((key) => !more.includes(key))).toEqual([]);
        });
    });

    it("a SCIM push gives those but the module's Admin", () => {
        expect(SCIM_GROUP_PM_ROLES).toEqual(PM_ROLE_LAYER.groupRoles.filter((r) => r !== 'ADMIN'));
    });
});

describe('the default from the inflect role (decision 817)', () => {
    it.each([
        ['OWNER', 'OWNER'],
        ['ADMIN', 'ADMIN'],
        ['EDITOR', 'MEMBER'],
        ['READER', 'VIEWER'],
        ['AUDITOR', 'VIEWER'],
        ['AI_ADMIN', null],
        ['EXTERNAL_AUDITOR', null],
        ['CLIENT', null],
        ['PROJECT_GUEST', 'GUEST'],
    ] as const)('%s → %s', (inflect, module) => {
        expect(defaultPmRole(inflect)).toBe(module);
        expect(resolvePmRole(null, inflect)).toBe(module);
    });

    it('covers every inflect role', () => {
        for (const role of TENANT_ROLES) expect(() => defaultPmRole(role)).not.toThrow();
    });
});

describe('a row overrides the default, within the rules', () => {
    const anyStored = fc.oneof(fc.constantFrom<string | null>(null, ...PM_MODULE_ROLES), fc.string());
    const anyRole = fc.constantFrom<Role>(...(TENANT_ROLES as readonly Role[]));

    it("inflect's OWNER is always the module's OWNER, whatever the row says", () => {
        fc.assert(fc.property(anyStored, (stored) => resolvePmRole(stored, 'OWNER') === 'OWNER'));
    });

    it('a confined role holds none, whatever the row says', () => {
        fc.assert(
            fc.property(anyStored, fc.constantFrom<Role>('EXTERNAL_AUDITOR', 'CLIENT'), (stored, role) => resolvePmRole(stored, role) === null),
        );
    });

    it('a project’s guest is GUEST, whatever the row says, and nobody else is (8.4f)', () => {
        fc.assert(fc.property(anyStored, (stored) => resolvePmRole(stored, 'PROJECT_GUEST') === 'GUEST'));
        for (const role of TENANT_ROLES.filter((r) => r !== 'PROJECT_GUEST' && r !== 'OWNER')) expect({ role, got: resolvePmRole('GUEST', role) }).toEqual({ role, got: null });
    });

    it("otherwise a known row wins, an unknown one is none, and no row is the default", () => {
        fc.assert(
            fc.property(anyStored, anyRole, (stored, role) => {
                fc.pre(!['OWNER', 'EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST'].includes(role));
                const got = resolvePmRole(stored, role);
                if (stored === null) return got === defaultPmRole(role);
                return got === ((PM_MODULE_ROLES as readonly string[]).includes(stored) && stored !== 'GUEST' ? stored : null);
            }),
        );
    });

    it('a row can give an AI_ADMIN a module role: none is only its default', () => {
        expect(resolvePmRole('MEMBER', 'AI_ADMIN')).toBe('MEMBER');
    });
});

describe("the module's role sets", () => {
    it('each role holds a subset of the role above it (OWNER ⊇ ADMIN ⊇ MEMBER ⊇ VIEWER ⊇ GUEST)', () => {
        const held = (r: (typeof PM_MODULE_ROLES)[number]) =>
            new Set(Object.entries(pmPermissionsForRole(r)).flatMap(([d, a]) => Object.entries(a).filter(([, v]) => v).map(([k]) => `${d}.${k}`)));
        for (let i = 1; i < PM_MODULE_ROLES.length; i++) {
            const above = held(PM_MODULE_ROLES[i - 1]);
            const below = [...held(PM_MODULE_ROLES[i])].filter((k) => !above.has(k));
            expect({ role: PM_MODULE_ROLES[i], beyondTheRoleAbove: below }).toEqual({ role: PM_MODULE_ROLES[i], beyondTheRoleAbove: [] });
        }
    });

    it("only the module's OWNER allows a file; GUEST and no role hold nothing", () => {
        expect(pmPermissionsForRole('OWNER').pm_admin.allow_files).toBe(true);
        expect(pmPermissionsForRole('ADMIN').pm_admin.allow_files).toBe(false);
        expect(pmPermissionsForRole('OWNER').pm_admin.public_links).toBe(true);
        expect(pmPermissionsForRole('ADMIN').pm_admin.public_links).toBe(false);
        expect(pmPermissionsForRole('OWNER').pm_admin.guests).toBe(true);
        expect(pmPermissionsForRole('ADMIN').pm_admin.guests).toBe(false);
        for (const r of ['GUEST', null] as const) {
            expect(Object.values(pmPermissionsForRole(r)).flatMap((a) => Object.values(a)).some(Boolean)).toBe(false);
        }
    });

    it('a VIEWER saves personal views but never shares one (Islestone decision 60)', () => {
        expect(pmPermissionsForRole('VIEWER').pm_views).toEqual({ view: true, create: true, edit: true, share: false });
    });
});

describe('no inflect role carries a module key (decision 819)', () => {
    it.each(TENANT_ROLES)('%s', (role) => {
        expect(pmKeysHeld(getPermissionsForRole(role))).toEqual([]);
    });

    it('a custom role stating a module key true is refused, naming it', () => {
        const blob = asRecord(getPermissionsForRole('EDITOR'));
        const errors = validatePermissionsJson({ ...blob, pm_projects: { ...blob.pm_projects, view: true } });
        expect(errors).toEqual([`"pm_projects.view" is granted by the person's role in the module, never by a custom role`]);
    });

    it('a custom role may leave the module domains out, or state them all false', () => {
        const blob = asRecord(getPermissionsForRole('EDITOR'));
        const without = Object.fromEntries(Object.entries(blob).filter(([d]) => !PM_DOMAINS.includes(d)));
        expect(validatePermissionsJson(without)).toEqual([]);
        expect(validatePermissionsJson(blob)).toEqual([]);
    });

    it('a stored custom role is never read for a module key, whatever it says', () => {
        const blob = asRecord(getPermissionsForRole('ADMIN'));
        const allTrue = Object.fromEntries(PM_DOMAINS.map((d) => [d, Object.fromEntries(PERMISSION_SCHEMA[d as keyof PermissionSet].map((a) => [a, true]))]));
        expect(pmKeysHeld(parsePermissionsJson({ ...blob, ...allTrue }, 'ADMIN'))).toEqual([]);
    });
});

describe('the one path from a membership to its keys', () => {
    const editor = { role: 'EDITOR' as Role, customRole: null };

    it("lays the module role's keys over the inflect role's, and changes no inflect key", () => {
        const set = permissionsForMembership({ ...editor, moduleRoles: [] });
        expect(pmKeysHeld(set).sort()).toEqual(
            Object.entries(pmPermissionsForRole('MEMBER')).flatMap(([d, a]) => Object.entries(a).filter(([, v]) => v).map(([k]) => `${d}.${k}`)).sort(),
        );
        expect(inflectSlice(set)).toEqual(inflectSlice(getPermissionsForRole('EDITOR')));
    });

    it('a row narrows or widens the default', () => {
        expect(permissionsForMembership({ ...editor, moduleRoles: [{ module: 'PM', role: 'VIEWER' }] }).pm_work_items.edit).toBe(false);
        expect(permissionsForMembership({ ...editor, moduleRoles: [{ module: 'PM', role: 'ADMIN' }] }).pm_admin.manage).toBe(true);
    });

    it('a caller that did not read the rows holds no module key: it fails closed, never to the default', () => {
        expect(pmKeysHeld(permissionsForMembership({ role: 'OWNER', customRole: null }))).toEqual([]);
        expect(pmKeysHeld(permissionsForMembership({ ...editor, moduleRoles: null }))).toEqual([]);
    });

    it("a custom role's base decides the default", () => {
        const set = permissionsForMembership({
            role: 'EDITOR',
            customRole: { baseRole: 'READER', permissionsJson: {} },
            moduleRoles: [],
        });
        expect(set.pm_work_items).toEqual(pmPermissionsForRole('VIEWER').pm_work_items);
    });

    it('a workspace that does not hold the module holds none of its keys, and no module role', () => {
        const set = withHeldModules(permissionsForMembership({ role: 'OWNER', customRole: null, moduleRoles: [] }), ['CRM']);
        expect(pmKeysHeld(set)).toEqual([]);
        expect(resolveModuleRoles([], 'OWNER', ['CRM'])).toEqual({});
        expect(resolveModuleRoles([], 'OWNER', ['PM'])).toEqual({ PM: 'OWNER' });
    });

    it('withModuleRoles touches only the layered domains', () => {
        fc.assert(
            fc.property(fc.constantFrom<Role>(...(TENANT_ROLES as readonly Role[])), fc.constantFrom<string | null>(null, ...PM_MODULE_ROLES), (role, pm) => {
                const base = getPermissionsForRole(role);
                const laid = withModuleRoles(base, { PM: pm });
                return JSON.stringify(inflectSlice(laid)) === JSON.stringify(inflectSlice(base));
            }),
        );
    });
});

describe("a job's system context", () => {
    it("holds the layer's system role where the module is held, and nothing elsewhere", () => {
        expect(systemModuleRoles(['PM', 'CRM'])).toEqual({ PM: 'ADMIN' });
        expect(systemModuleRoles(['CRM'])).toEqual({});
        expect(systemModuleRoles(undefined)).toEqual({});
    });

    it('moduleRoleOf reads the context, and absence is no role', () => {
        expect(moduleRoleOf({ moduleRoles: { PM: 'MEMBER' } }, 'PM')).toBe('MEMBER');
        expect(moduleRoleOf({}, 'PM')).toBeNull();
    });
});
