/**
 * The shell's module navigation, as data (Inflect Business P01.2).
 *
 * What the switcher offers, which rail a module page shows, and which stored
 * location the switcher may link back to. The components that bind these are
 * held by `tests/rendered/module-switcher.test.tsx` and
 * `tests/rendered/module-frame.test.tsx`; the server's refusals by
 * `module-gate.test.ts`.
 */
import {
    MODULE_LOCATION_PREFIX,
    holdsDottedKey,
    moduleLocationKey,
    moduleRail,
    railGroups,
    rememberedHref,
    switcherEntries,
} from '@/lib/modules/navigation';
import { heldGrantedModules, heldGrantedModulesOfKey, heldModulesKey, moduleOfPathname, moduleOwningPathname } from '@/lib/modules/gate';
import { CRM_MANIFEST } from '@/lib/modules/crm/manifest';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';

describe('heldGrantedModules', () => {
    it('counts a module only on an explicit true', () => {
        expect(heldGrantedModules({ crm: true, erp: true })).toEqual(['CRM', 'ERP']);
        expect(heldGrantedModules({ crm: true })).toEqual(['CRM']);
        expect(heldGrantedModules({ erp: true, crm: false })).toEqual(['ERP']);
    });

    it('reads a missing or malformed answer as nothing held', () => {
        expect(heldGrantedModules(undefined)).toEqual([]);
        expect(heldGrantedModules(null)).toEqual([]);
        expect(heldGrantedModules({})).toEqual([]);
        expect(heldGrantedModules({ crm: 'true' as unknown as boolean, erp: 1 as unknown as boolean })).toEqual([]);
    });
});

describe('heldModulesKey', () => {
    it('names every root of the registry that is held, PM included, and round-trips', () => {
        expect(heldModulesKey({ crm: true, erp: true, pm: true })).toBe('crm,erp,pm');
        expect(heldGrantedModulesOfKey(heldModulesKey({ pm: true }))).toEqual(['PM']);
        expect(heldGrantedModulesOfKey(heldModulesKey({ crm: true, pm: true }))).toEqual(['CRM', 'PM']);
    });

    it('reads anything but an explicit true as not held', () => {
        expect(heldModulesKey(undefined)).toBe('');
        expect(heldModulesKey({ pm: 'true' as unknown as boolean })).toBe('');
        expect(heldGrantedModulesOfKey('')).toEqual([]);
        expect(heldGrantedModulesOfKey('pm,nonsense')).toEqual(['PM']);
    });
});

describe('railGroups', () => {
    const items = [
        { href: 'pm', labelKey: 'pm.nav.home' },
        { href: 'pm/work', labelKey: 'pm.nav.work', sectionKey: 'pm.nav.sections.work', permission: 'pm_work_items.view' },
        { href: 'pm/time', labelKey: 'pm.nav.time', sectionKey: 'pm.nav.sections.time', permission: 'pm_time.view' },
        { href: 'pm/board', labelKey: 'pm.nav.board', sectionKey: 'pm.nav.sections.work' },
    ];

    it('groups entries by heading in the order each group first appears', () => {
        const groups = railGroups(items, () => true);
        expect(groups.map((g) => [g.sectionKey, g.items.map((i) => i.href)])).toEqual([
            [null, ['pm']],
            ['pm.nav.sections.work', ['pm/work', 'pm/board']],
            ['pm.nav.sections.time', ['pm/time']],
        ]);
    });

    it('leaves out an entry whose key the person does not hold, and a group left empty', () => {
        const groups = railGroups(items, (key) => key === 'pm_work_items.view');
        expect(groups.map((g) => [g.sectionKey, g.items.map((i) => i.href)])).toEqual([
            [null, ['pm']],
            ['pm.nav.sections.work', ['pm/work', 'pm/board']],
        ]);
    });

    it('keeps the CRM rail, which names no headings or keys, as one group', () => {
        expect(railGroups(CRM_MANIFEST.navigation, () => false)).toEqual([{ sectionKey: null, items: CRM_MANIFEST.navigation }]);
    });

    it('draws the employment entries of the ERP rail only for a person who may open them', () => {
        const hrefs = (keys: string[]) => railGroups(ERP_MANIFEST.navigation, (key) => keys.includes(key)).flatMap((g) => g.items.map((i) => i.href));
        const books = ['erp', 'erp/ledger', 'erp/journals', 'erp/assets', 'erp/stock-value', 'erp/stock-reconciliation', 'erp/tax', 'erp/close', 'erp/filings', 'erp/financial-statements', 'erp/year-end'];
        expect(hrefs([])).toEqual(books);
        const leaveAndPayslips = ['erp/hr/team', 'erp/hr/payroll/own'];
        expect(hrefs(['erp_hr.team_view'])).toEqual([...books, ...leaveAndPayslips]);
        expect(hrefs(['erp_hr.view', 'erp_hr.team_view'])).toEqual([...books, 'erp/hr', 'erp/hr/attendance', ...leaveAndPayslips]);
        // Payroll is a key held by a person (U20): no employment key opens it.
        expect(hrefs(['erp.payroll_view'])).toEqual([...books, 'erp/hr/payroll']);
        // So is an illness: the sick notes open with the medical key alone.
        expect(hrefs(['erp.medical_view'])).toEqual([...books, 'erp/hr/benefits']);
        // The documents, the books and the move from a former system (P27) are read with the books.
        const withBooks = ['erp', 'erp/invoices', 'erp/bills', 'erp/customers', 'erp/suppliers', 'erp/receivables', ...books.slice(1).flatMap((b) => (b === 'erp/filings' ? ['erp/deadlines', b, 'erp/mandates'] : [b])), 'erp/books', 'erp/cutover'];
        expect(hrefs(['erp_accounting.view'])).toEqual(withBooks);
    });
});

describe('holdsDottedKey', () => {
    it('reads one action of one domain as an explicit true', () => {
        const set = { pm: { view: true, export: false } };
        expect(holdsDottedKey(set, 'pm.view')).toBe(true);
        expect(holdsDottedKey(set, 'pm.export')).toBe(false);
        expect(holdsDottedKey(set, 'pm_time.view')).toBe(false);
    });

    it('refuses a malformed key or a missing set', () => {
        const set = { pm: { view: true } };
        expect(holdsDottedKey(set, 'pm')).toBe(false);
        expect(holdsDottedKey(set, 'pm.view.extra')).toBe(false);
        expect(holdsDottedKey(undefined, 'pm.view')).toBe(false);
        expect(holdsDottedKey({ pm: { view: 'true' } }, 'pm.view')).toBe(false);
    });
});

describe('moduleOfPathname', () => {
    it('names the module of a workspace page or API path', () => {
        expect(moduleOfPathname('/t/acme/crm')).toBe('CRM');
        expect(moduleOfPathname('/t/acme/crm/accounts?status=ACTIVE')).toBe('CRM');
        expect(moduleOfPathname('/api/t/acme/erp/ledger')).toBe('ERP');
    });

    it('is null outside a module, including a root that only starts with a module name', () => {
        expect(moduleOfPathname('/t/acme/dashboard')).toBeNull();
        expect(moduleOfPathname('/t/acme/crmish')).toBeNull();
        expect(moduleOfPathname('/org/acme/crm')).toBeNull();
        expect(moduleOfPathname('')).toBeNull();
        expect(moduleOfPathname(null)).toBeNull();
    });

    it('is null in a module\'s admin console section, where the console keeps its own navigation (P04.2b)', () => {
        expect(moduleOfPathname('/t/acme/admin/crm')).toBeNull();
        expect(moduleOfPathname('/t/acme/admin/crm-pipelines/x')).toBeNull();
        expect(moduleOfPathname('/api/t/acme/admin/erp')).toBeNull();
    });
});

describe('moduleOwningPathname', () => {
    it('names the module a path needs, its pages and its admin console section alike', () => {
        expect(moduleOwningPathname('/t/acme/crm/accounts')).toBe('CRM');
        expect(moduleOwningPathname('/t/acme/admin/crm')).toBe('CRM');
        expect(moduleOwningPathname('/t/acme/admin/CRM-pipelines?x=1')).toBe('CRM');
        expect(moduleOwningPathname('/api/t/acme/admin/erp/x')).toBe('ERP');
    });

    it('is null for the console\'s own sections and outside a module', () => {
        expect(moduleOwningPathname('/t/acme/admin')).toBeNull();
        expect(moduleOwningPathname('/t/acme/admin/members')).toBeNull();
        expect(moduleOwningPathname('/t/acme/admin/crmish')).toBeNull();
        expect(moduleOwningPathname('/t/acme/members/admin/crm')).toBeNull();
        expect(moduleOwningPathname(null)).toBeNull();
    });
});

describe('switcherEntries', () => {
    it('is empty when the workspace holds no module, so the shell is unchanged', () => {
        expect(switcherEntries('COMPLIANCE', [])).toEqual([]);
        expect(switcherEntries('AUDIT', [])).toEqual([]);
    });

    it('lists the workspace\'s own product first, then each held module at its home', () => {
        expect(switcherEntries('COMPLIANCE', ['CRM'])).toEqual([
            { id: 'GRC', href: '/dashboard' },
            { id: 'CRM', href: '/crm' },
        ]);
        expect(switcherEntries('AUDIT', ['ERP', 'CRM'])).toEqual([
            { id: 'AUDIT', href: '/dashboard' },
            { id: 'CRM', href: '/crm' },
            { id: 'ERP', href: '/erp' },
        ]);
    });

    it('opens a module where the person left it, when a location is remembered', () => {
        const remembered = (m: string) => (m === 'CRM' ? '/crm/accounts?status=ACTIVE&account=crm-acc-03' : null);
        expect(switcherEntries('COMPLIANCE', ['CRM', 'ERP'], remembered)).toEqual([
            { id: 'GRC', href: '/dashboard' },
            { id: 'CRM', href: '/crm/accounts?status=ACTIVE&account=crm-acc-03' },
            { id: 'ERP', href: '/erp' },
        ]);
    });

    it('never lists a module that is not held, whatever is remembered for it', () => {
        const entries = switcherEntries('COMPLIANCE', ['CRM'], () => '/erp/ledger');
        expect(entries.map((e) => e.id)).toEqual(['GRC', 'CRM']);
    });
});

describe('moduleRail', () => {
    it('is the module\'s own manifest navigation', () => {
        expect(moduleRail('CRM')).toBe(CRM_MANIFEST.navigation);
        expect(moduleRail('ERP')).toBe(ERP_MANIFEST.navigation);
        for (const item of [...moduleRail('CRM'), ...moduleRail('ERP')]) {
            expect(moduleOfPathname(`/t/acme/${item.href}`)).not.toBeNull();
        }
    });
});

describe('moduleLocationKey', () => {
    it('is per workspace, per person and per module', () => {
        const key = moduleLocationKey('acme', 'user-1', 'CRM');
        expect(key).toBe(`${MODULE_LOCATION_PREFIX}:acme:user-1:crm`);
        expect(moduleLocationKey('beta', 'user-1', 'CRM')).not.toBe(key);
        expect(moduleLocationKey('acme', 'user-2', 'CRM')).not.toBe(key);
        expect(moduleLocationKey('acme', 'user-1', 'ERP')).not.toBe(key);
    });
});

describe('rememberedHref — storage is the browser\'s, so only a page of this module in this workspace is linked', () => {
    it('returns the workspace-relative part of a page of the module, query kept', () => {
        expect(rememberedHref('/t/acme/crm/accounts?status=ACTIVE&account=crm-acc-03', 'acme', 'CRM')).toBe(
            '/crm/accounts?status=ACTIVE&account=crm-acc-03',
        );
        expect(rememberedHref('/t/acme/crm', 'acme', 'CRM')).toBe('/crm');
    });

    it.each([
        ['another workspace', '/t/beta/crm/accounts'],
        ['another module', '/t/acme/erp/ledger'],
        ['a product page', '/t/acme/controls'],
        ['an API path', '/api/t/acme/crm/accounts'],
        ['a lookalike root', '/t/acme/crmish'],
        ['an absolute URL', 'https://evil.example/t/acme/crm'],
        ['a protocol-relative path', '//evil.example/t/acme/crm'],
        ['a backslash', '/t/acme/crm\\..\\admin'],
        ['a fragment', '/t/acme/crm#x'],
        ['a doubled slash', '/t/acme//crm'],
        ['an empty value', ''],
        ['a non-string', 42],
        ['an over-long value', `/t/acme/crm/accounts?q=${'a'.repeat(2100)}`],
    ])('ignores %s', (_label, stored) => {
        expect(rememberedHref(stored, 'acme', 'CRM')).toBeNull();
    });
});
