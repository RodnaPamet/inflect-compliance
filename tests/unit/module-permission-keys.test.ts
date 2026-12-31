/**
 * A MODULE'S PERMISSION KEYS SAY NOTHING WHERE THE MODULE IS NOT HELD
 * (Inflect Business P02.2b; U25 for the agent tools).
 *
 * `withHeldModules` switches off every key of a granted module the workspace
 * does not hold, after the role's set and an OWNER's restricted grant are laid
 * down. That only works if every key a module declares lives in a domain named
 * for the module, so this file holds the manifests to that rule, and holds
 * every module agent tool to declaring a key of its own module: switching the
 * key off is what keeps the tool from being offered or run.
 */
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { CRM_AGENT_TOOLS } from '@/lib/modules/crm/agent-tools';
import { ERP_AGENT_TOOLS } from '@/lib/modules/erp/agent-tools';
import { MODULE_PERSON_TOOLS, MODULE_READ_TOOLS, READ_TOOLS } from '@/lib/mcp/tools/registry';
import { PROPOSE_TOOLS } from '@/lib/mcp/tools/propose-tools';
import { GRANTED_MODULE_ROOTS, GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import {
    PERMISSION_SCHEMA,
    getPermissionsForRole,
    isModuleReadKey,
    moduleOfPermissionDomain,
    withHeldModules,
    withRestrictedAccess,
    type PermissionSet,
} from '@/lib/permissions';

const domainOf = (key: string) => key.slice(0, key.indexOf('.'));
const flat = (set: PermissionSet) =>
    Object.entries(set as unknown as Record<string, Record<string, boolean>>).flatMap(([d, actions]) =>
        Object.entries(actions).map(([a, v]) => [`${d}.${a}`, v] as const),
    );

describe('every key a module declares is in a domain named for the module', () => {
    it.each(GRANTED_MODULES)('%s', (id) => {
        const keys = GRANTED_MODULE_MANIFESTS[id].permissions;
        expect(keys.filter((k) => moduleOfPermissionDomain(domainOf(k)) !== id)).toEqual([]);
    });

    it('and every key in a module-named domain is declared by that module', () => {
        const declared = new Set(GRANTED_MODULES.flatMap((id) => GRANTED_MODULE_MANIFESTS[id].permissions));
        const inModuleDomains = Object.entries(PERMISSION_SCHEMA as Record<string, readonly string[]>)
            .filter(([domain]) => moduleOfPermissionDomain(domain) !== null)
            .flatMap(([domain, actions]) => actions.map((a) => `${domain}.${a}`));
        expect(inModuleDomains.length).toBeGreaterThan(0);
        expect(inModuleDomains.filter((k) => !declared.has(k))).toEqual([]);
    });

    it('the rule reads the root and an underscore, never a prefix that merely starts the same', () => {
        expect(moduleOfPermissionDomain('erp')).toBe('ERP');
        expect(moduleOfPermissionDomain('erp_ledger')).toBe('ERP');
        expect(moduleOfPermissionDomain('crm')).toBe('CRM');
        expect(moduleOfPermissionDomain('erpx')).toBeNull();
        expect(moduleOfPermissionDomain('crmish')).toBeNull();
        expect(moduleOfPermissionDomain('risks')).toBeNull();
        expect(moduleOfPermissionDomain('pm_projects')).toBe('PM');
        expect(moduleOfPermissionDomain('pmish')).toBeNull();
        // No legacy domain is mistaken for a module's: a domain no manifest
        // declares a key in is legacy, and belongs to no module.
        const declaredDomains = new Set(
            GRANTED_MODULES.flatMap((id) => GRANTED_MODULE_MANIFESTS[id].permissions.map(domainOf)),
        );
        const legacy = Object.keys(PERMISSION_SCHEMA).filter(
            (d) => !Object.keys(GRANTED_MODULE_ROOTS).includes(d) && !declaredDomains.has(d),
        );
        expect(legacy.length).toBeGreaterThan(0);
        expect(legacy.filter((d) => moduleOfPermissionDomain(d) !== null)).toEqual([]);
    });
});

describe('withHeldModules', () => {
    const granted = withRestrictedAccess(getPermissionsForRole('OWNER'), [
        'erp.payroll_view',
        'erp.bank_view',
        'erp.treasury_view',
        'erp.medical_view',
    ]);

    it('a workspace without ERP reads every ERP key false, an OWNER’s grant included', () => {
        const masked = withHeldModules(granted, []);
        expect(masked.erp).toEqual({ payroll_view: false, bank_view: false, treasury_view: false, medical_view: false });
        expect(withHeldModules(granted, ['CRM']).erp.payroll_view).toBe(false);
        expect(withHeldModules(granted, undefined).erp.payroll_view).toBe(false);
        expect(withHeldModules(granted, null).erp.payroll_view).toBe(false);
    });

    it('a workspace holding every module keeps the grant exactly, and gets the same object back', () => {
        const kept = withHeldModules(granted, ['ERP', 'CRM']);
        expect(kept).toBe(granted);
        expect(kept.erp).toEqual({ payroll_view: true, bank_view: true, treasury_view: true, medical_view: true });
    });

    it('holding ERP alone keeps ERP\'s keys and switches CRM\'s off', () => {
        const kept = withHeldModules(granted, ['ERP']);
        expect(kept.erp).toEqual({ payroll_view: true, bank_view: true, treasury_view: true, medical_view: true });
        expect(Object.values(kept.crm).every((v) => v === false)).toBe(true);
        expect(Object.values(granted.crm).some((v) => v === true)).toBe(true);
    });

    it('touches no key outside a module, and never turns one on', () => {
        const before = flat(granted).filter(([k]) => moduleOfPermissionDomain(domainOf(k)) === null);
        const after = flat(withHeldModules(granted, [])).filter(([k]) => moduleOfPermissionDomain(domainOf(k)) === null);
        expect(after).toEqual(before);
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'] as const) {
            const set = getPermissionsForRole(role);
            for (const held of [[], ['CRM'], ['ERP'], ['CRM', 'ERP']] as GrantedModuleId[][]) {
                const widened = flat(withHeldModules(set, held)).filter(
                    ([k, v]) => v && !flat(set).some(([k2, v2]) => k2 === k && v2),
                );
                expect(widened).toEqual([]);
            }
        }
    });

    describe('a module held read-only (P12.1b): its reading keys and nothing else', () => {
        it('keeps CRM.view and switches every CRM key that writes off', () => {
            const masked = withHeldModules(granted, ['CRM', 'ERP'], ['CRM']);
            expect(masked.crm.view).toBe(true);
            const others = Object.entries(masked.crm).filter(([a]) => !isModuleReadKey(a));
            expect(others.length).toBeGreaterThan(0);
            expect(others.every(([, v]) => v === false)).toBe(true);
            expect(masked.erp).toEqual(granted.erp);
        });

        it('keeps a person’s restricted reading key, never one the role did not grant', () => {
            const masked = withHeldModules(granted, ['ERP'], ['ERP']);
            expect(masked.erp).toEqual({ payroll_view: true, bank_view: true, treasury_view: true, medical_view: true });
            const owner = getPermissionsForRole('OWNER');
            expect(withHeldModules(owner, ['ERP'], ['ERP']).erp.payroll_view).toBe(false);
        });

        it('a module named read-only but not held holds nothing', () => {
            const masked = withHeldModules(granted, ['ERP'], ['CRM']);
            expect(Object.values(masked.crm).every((v) => v === false)).toBe(true);
        });

        it('every module domain keeps exactly its granted reading keys, for every role', () => {
            for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'] as const) {
                const set = getPermissionsForRole(role);
                const masked = withHeldModules(set, ['CRM', 'ERP'], ['CRM', 'ERP']);
                for (const [key, value] of flat(masked)) {
                    if (moduleOfPermissionDomain(domainOf(key)) === null) continue;
                    const was = flat(set).find(([k]) => k === key)?.[1] === true;
                    expect([key, value]).toEqual([key, was && isModuleReadKey(key.slice(key.indexOf('.') + 1))]);
                }
            }
        });

        it('the reading-key rule: `view` and `*_view`, nothing that merely contains the word', () => {
            expect(['view', 'payroll_view', 'bank_view'].every(isModuleReadKey)).toBe(true);
            expect(['views_manage', 'review', 'mail_review', 'finance_review', 'viewer'].some(isModuleReadKey)).toBe(false);
        });
    });
});

// ─── Module agent tools (U25) ───────────────────────────────────────────

interface ToolShape {
    readonly name: string;
    readonly authorize?: { readonly keys?: readonly string[] };
}

/** A module's agent tool is gated by a key of its own module, so it goes where the module goes. */
function toolGatedByOwnModule(tool: ToolShape, owner: GrantedModuleId): boolean {
    return (tool.authorize?.keys ?? []).some((k) => moduleOfPermissionDomain(domainOf(k)) === owner);
}

describe('a module agent tool is gated by a key of its own module', () => {
    it('the rule: a key of the module passes; no key, a legacy key, or another module’s key does not', () => {
        expect(toolGatedByOwnModule({ name: 'list_payslips', authorize: { keys: ['erp.payroll_view'] } }, 'ERP')).toBe(true);
        expect(toolGatedByOwnModule({ name: 'list_payslips', authorize: { keys: ['risks.view'] } }, 'ERP')).toBe(false);
        expect(toolGatedByOwnModule({ name: 'list_payslips', authorize: {} }, 'ERP')).toBe(false);
        expect(toolGatedByOwnModule({ name: 'list_payslips' }, 'ERP')).toBe(false);
        expect(toolGatedByOwnModule({ name: 'list_deals', authorize: { keys: ['erp.bank_view'] } }, 'CRM')).toBe(false);
    });

    it('the registry reads one list per module, and each module’s file is the one it reads', () => {
        expect(Object.keys(MODULE_READ_TOOLS).sort()).toEqual([...GRANTED_MODULES].sort());
        expect(MODULE_READ_TOOLS.CRM).toBe(CRM_AGENT_TOOLS);
        expect(MODULE_READ_TOOLS.ERP).toBe(ERP_AGENT_TOOLS);
    });

    it.each(GRANTED_MODULES)('every %s tool names a key of its own module', (id) => {
        const tools = [...MODULE_READ_TOOLS[id], ...(MODULE_PERSON_TOOLS[id] ?? [])];
        expect(tools.filter((t) => !toolGatedByOwnModule(t, id)).map((t) => t.name)).toEqual([]);
    });

    it('no module tool takes the name of a built-in tool or another module’s', () => {
        const names = [...READ_TOOLS, ...PROPOSE_TOOLS, ...GRANTED_MODULES.flatMap((id) => [...MODULE_READ_TOOLS[id], ...(MODULE_PERSON_TOOLS[id] ?? [])])].map(
            (t) => t.name,
        );
        expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    });
});
