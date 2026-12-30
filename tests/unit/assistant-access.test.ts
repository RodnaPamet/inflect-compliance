/**
 * Who has the assistant, and what it is about for them (Islestone module
 * 6.4d): the whole table of inflect roles and module roles, in both module
 * policy modes, with the deployment's switch open and closed.
 */
import { MODULE_ASSISTANTS } from '@/lib/modules/assistant';
import { assistantAccess, assistantReach, coversAccess, type AssistantAccess, type AssistantCaller } from '@/lib/modules/assistant-access';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_POLICY_MODES, type ModulePolicyMode } from '@/lib/modules/policy';
import { getPermissionsForRole, withModuleRoles, withRestrictedAccess } from '@/lib/permissions';
import { ROUTE_PERMISSIONS } from '@/lib/security/route-permissions';

const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR'] as const;
const PM_ROLES = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER', 'GUEST', null] as const;
type InflectRole = (typeof ROLES)[number];
type PmRole = (typeof PM_ROLES)[number];

const caller = (role: InflectRole, pm: PmRole, over: Partial<AssistantCaller> = {}): AssistantCaller => ({
    permissions: { canWrite: ['OWNER', 'ADMIN', 'EDITOR'].includes(role) },
    appPermissions: withModuleRoles(getPermissionsForRole(role), pm === null ? {} : { PM: pm }),
    heldModules: ['PM'],
    person: true,
    ...over,
});
const at = (policy: ModulePolicyMode, modulesOpen = true) => ({ policy, modulesOpen });
const everybody = ROLES.flatMap((role) => PM_ROLES.map((pm) => [role, pm] as const));

/** One letter a person: Both, the Module with proposals, the Module to ask alone, or nothing. */
const letter = (a: AssistantAccess | null): string => (a === null ? '-' : a.compliance ? (a.modules.length > 0 ? 'B' : 'C') : a.proposes ? 'M' : 'm');
const table = (policy: ModulePolicyMode, modulesOpen: boolean) =>
    Object.fromEntries(ROLES.map((role) => [role, PM_ROLES.map((pm) => letter(assistantAccess(caller(role, pm), at(policy, modulesOpen)))).join('')]));

describe('the table of roles, in the order OWNER ADMIN MEMBER VIEWER GUEST none of the module', () => {
    const before = { OWNER: 'BBBBCC', ADMIN: 'BBBBCC', EDITOR: 'BBBBCC', READER: '------', AUDITOR: '------' };
    const nobody = { OWNER: '------', ADMIN: '------', EDITOR: '------', READER: '------', AUDITOR: '------' };

    it('is what it was until the deployment opens it', () => {
        expect(table('LEGACY', false)).toEqual(before);
        expect(table('EXPLICIT', false)).toEqual(nobody);
    });

    it('beside the compliance product, adds those whose module role may write, to ask about the module', () => {
        expect(table('LEGACY', true)).toEqual({ ...before, READER: 'mmm---', AUDITOR: 'mmm---' });
    });

    it('without it, is about the module for everyone who may open it and may write', () => {
        const writer = 'MMMM--';
        expect(table('EXPLICIT', true)).toEqual({ OWNER: writer, ADMIN: writer, EDITOR: writer, READER: 'mmm---', AUDITOR: 'mmm---' });
    });
});

it('takes nothing from anybody: each has at least what they had, and the same where no module is held', () => {
    for (const [role, pm] of everybody) {
        const had = assistantAccess(caller(role, pm), at('LEGACY', false));
        const has = assistantAccess(caller(role, pm), at('LEGACY'));
        if (had !== null) expect(has).toEqual(had);
        for (const heldModules of [[], undefined, null]) {
            const alone = caller(role, null, { heldModules });
            const writes = alone.permissions.canWrite;
            expect(assistantAccess(alone, at('LEGACY'))).toEqual(writes ? { compliance: true, modules: [], proposes: true } : null);
            expect(assistantAccess(alone, at('EXPLICIT'))).toBeNull();
        }
    }
});

it('gives no one more without the compliance product than beside it: the gate asks the second and relies on it', () => {
    for (const [role, pm] of everybody) {
        const without = assistantAccess(caller(role, pm), at('EXPLICIT'));
        if (without !== null) expect(coversAccess(assistantAccess(caller(role, pm), at('LEGACY')), without)).toBe(true);
    }
});

it.each<[string, Partial<AssistantCaller>]>([
    ['an API key, which keeps what it had', { person: false }],
    ['a module whose own key the person does not hold, as nobody holds the bank’s by a role', { heldModules: ['ERP'] as GrantedModuleId[] }],
    ['a module the workspace does not hold, whatever keys the person has', { heldModules: [] }],
])('is not opened by %s', (_what, over) => {
    for (const [role, pm] of everybody) expect(assistantAccess(caller(role, pm, over), at('EXPLICIT'))).toBeNull();
    // Beside the compliance product the first ground is as it was.
    expect(assistantAccess(caller('EDITOR', 'MEMBER', over), at('LEGACY'))).toMatchObject({ compliance: true });
    expect(assistantAccess(caller('READER', 'MEMBER', over), at('LEGACY'))).toBeNull();
});

it('a writer whose own role lost the key to the controls has the module and none of the rest', () => {
    const custom = caller('EDITOR', 'MEMBER');
    const appPermissions = { ...(custom.appPermissions as Record<string, object>), controls: { view: false } };
    expect(assistantAccess({ ...custom, appPermissions }, at('LEGACY'))).toEqual({ compliance: false, modules: ['PM'], proposes: true });
    expect(assistantAccess({ ...custom, appPermissions }, at('LEGACY', false))).toBeNull();
});

it.each(MODULE_POLICY_MODES)('the settings page has the assistant in an %s workspace exactly where somebody can have it', (policy) => {
    for (const modulesOpen of [true, false]) {
        for (const held of [[], ['PM'], ['CRM', 'ERP']] as GrantedModuleId[][]) {
            // Beside the roles, one whose custom role keeps CRM's accounts: CRM and ERP have no roles of their own.
            const reader = getPermissionsForRole('READER');
            const people = [
                ...everybody.map(([role, pm]) => caller(role, pm, { heldModules: held })),
                caller('READER', null, { heldModules: held, appPermissions: { ...reader, crm: { ...reader.crm, accounts_manage: true } } }),
            ];
            const somebody = people.some((who) => assistantAccess(who, at(policy, modulesOpen)) !== null);
            const reach = assistantReach(held, at(policy, modulesOpen));
            expect({ held, modulesOpen, any: reach.any }).toEqual({ held, modulesOpen, any: somebody });
            // And names a module exactly where it brings a person inflect's roles do not.
            const wider = people.some((who) => !who.permissions.canWrite && assistantAccess(who, at(policy, modulesOpen)) !== null);
            expect(reach.modules.length > 0).toBe(wider);
        }
    }
});

describe('a turn goes on only while the person still has all it began with', () => {
    const full: AssistantAccess = { compliance: true, modules: ['PM'], proposes: true };
    it.each<[string, AssistantAccess | null, boolean]>([
        ['the same', full, true],
        ['more', { ...full, modules: ['CRM', 'PM'] }, true],
        ['nothing', null, false],
        ['the module alone', { ...full, compliance: false }, false],
        ['no module', { ...full, modules: [] }, false],
        ['no proposals', { ...full, proposes: false }, false],
    ])('%s', (_what, now, goesOn) => {
        expect(coversAccess(now, full)).toBe(goesOn);
    });

    it('and is not cut for having gained some', () => {
        expect(coversAccess(full, { compliance: false, modules: ['PM'], proposes: false })).toBe(true);
    });
});

describe('CRM and ERP (#6958)', () => {
    const people = (policy: ModulePolicyMode, heldModules: GrantedModuleId[], over: Partial<AssistantCaller> = {}) =>
        Object.fromEntries(ROLES.map((role) => [role, letter(assistantAccess(caller(role, null, { heldModules, ...over }), at(policy)))]));

    it('beside the compliance product bring it to nobody new, and make it about them for those who have it', () => {
        expect(people('LEGACY', ['CRM'])).toEqual({ OWNER: 'B', ADMIN: 'B', EDITOR: 'B', READER: '-', AUDITOR: '-' });
        // ERP is opened by the bank key, which no role brings.
        expect(people('LEGACY', ['ERP'])).toEqual({ OWNER: 'C', ADMIN: 'C', EDITOR: 'C', READER: '-', AUDITOR: '-' });
    });

    it('alone are the assistant’s whole subject for those who may write, and only where the deployment opened it', () => {
        expect(people('EXPLICIT', ['CRM'])).toEqual({ OWNER: 'M', ADMIN: 'M', EDITOR: 'M', READER: '-', AUDITOR: '-' });
        expect(people('EXPLICIT', ['ERP'])).toEqual({ OWNER: '-', ADMIN: '-', EDITOR: '-', READER: '-', AUDITOR: '-' });
        for (const role of ROLES) expect(assistantAccess(caller(role, null, { heldModules: ['CRM', 'ERP'] }), at('EXPLICIT', false))).toBeNull();
    });

    it('are opened by a person’s own keys: a custom role that keeps accounts, and the bank key an owner gave', () => {
        const reader = getPermissionsForRole('READER');
        const keeper = { ...reader, crm: { ...reader.crm, accounts_manage: true } };
        expect(assistantAccess(caller('READER', null, { heldModules: ['CRM'], appPermissions: keeper }), at('EXPLICIT'))).toEqual({ compliance: false, modules: ['CRM'], proposes: false });
        const bank = withRestrictedAccess(getPermissionsForRole('EDITOR'), ['erp.bank_view']);
        expect(assistantAccess(caller('EDITOR', null, { heldModules: ['CRM', 'ERP'], appPermissions: bank }), at('LEGACY'))).toEqual({ compliance: true, modules: ['CRM', 'ERP'], proposes: true });
    });
});

it('both routes ask for the least key each ground can have, and no other', () => {
    const openers = Object.values(MODULE_ASSISTANTS).flatMap((a) => a?.permission ?? []);
    const rules = ROUTE_PERMISSIONS.filter((r) => ['ask', 'stream'].some((leaf) => r.path.test(`/api/t/acme/assistant/${leaf}`)));
    expect(rules).toHaveLength(2);
    for (const rule of rules) expect(rule).toMatchObject({ permission: ['controls.view', ...openers], mode: 'any' });
});
