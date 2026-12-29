/**
 * Who each admin server page admits, by role — `ADMIN_PAGE_REQUIREMENTS`.
 *
 * The page-by-page gate exists so that the server refuses exactly the callers
 * the client admin layout hides the page from (`admin.view`), plus whoever the
 * page's own read would refuse. For the built-in roles that is one fixed
 * matrix, and this file pins it:
 *
 *   · OWNER and ADMIN reach every gated page — no change for either;
 *   · EDITOR, READER and AI_ADMIN reach none — none holds `admin.view`, nor
 *     `identity_reconciliation.view`;
 *   · AUDITOR reaches the audit log (owner decision 2026-10-29: the read
 *     asserts `canAudit`, and an AUDITOR may read the log) and the legacy
 *     reconciliation queue (owner decisions 2026-11-15, #5695: the view key is
 *     enough to open it, and AUDITOR is the one role below ADMIN that holds it).
 *
 * A custom role is judged by its own keys, so its rows are spelled out below.
 * Every row also asks the membership's OWN role, as the edge reads it (#4581 B):
 * a custom role's keys never open an admin page to a Reader, Editor or Auditor
 * membership (the audit log aside, for an Auditor).
 */
import { makeRequestContext } from '../helpers/make-context';
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';
import { AI_ADMIN_ADMIN_PATH_PREFIXES, EDGE_ADMIN_ROLES } from '@/lib/auth/guard';
import { Role } from '@prisma/client';
import { mayOpenDsarRegister } from '@/lib/auth/dsar-register-access';
import { LAYERED_ADMIN_SECTION_REFUSED_ROLES, LAYERED_ADMIN_SECTION_ROLES, layeredModuleAdminSectionOf } from '@/lib/modules/layered-admin-section';
import { pmPermissionsForRole } from '@/lib/modules/pm/contract/roles';
import {
    ADMIN_PAGE_REQUIREMENTS,
    adminPageRouteForPath,
    admitsAdminPage,
    type AdminPageRequirement,
    type AdminPageRoute,
} from '@/app/t/[tenantSlug]/(app)/admin/_lib/admin-page-requirements';

const ALL_ROUTES = Object.keys(ADMIN_PAGE_REQUIREMENTS) as AdminPageRoute[];
/**
 * A role-layered module's section (decision 822): its pages are its own
 * Admins', whatever their inflect role, so the inflect matrix below does not
 * judge them; their own block does.
 */
const LAYERED_ROUTES = ALL_ROUTES.filter((r) => layeredModuleAdminSectionOf(`/t/acme${r.replace(/\[[^\]]+\]/g, 'x-1')}`) !== null);
const ROUTES = ALL_ROUTES.filter((r) => !LAYERED_ROUTES.includes(r));
/** The one page the reconciliation view key opens without `admin.view` (#5695). */
const RECON: AdminPageRoute = '/admin/integrations/[connectionId]/reconciliation';
/** The page the DSAR view key opens without `admin.view` (#6033). */
const DSAR: AdminPageRoute = '/admin/dsar-requests';
/** A built-in membership: its own role and its effective role are the same. */
const builtIn = (role: string) => makeRequestContext(role, { membershipRole: role as Role });
const admitted = (role: string, route: AdminPageRoute) =>
    admitsAdminPage(builtIn(role), ADMIN_PAGE_REQUIREMENTS[route]);

describe('built-in roles', () => {
    test('there is something to judge', () => {
        expect(ROUTES.length).toBeGreaterThan(0);
    });

    test.each(['OWNER', 'ADMIN'])('%s reaches every gated admin page', (role) => {
        expect(ROUTES.filter((r) => !admitted(role, r))).toEqual([]);
    });

    test.each(['EDITOR', 'READER', 'AI_ADMIN'])('%s reaches no gated admin page, the reconciliation queue included', (role) => {
        expect(ROUTES.filter((r) => admitted(role, r))).toEqual([]);
    });

    test('AUDITOR reaches the audit log, the reconciliation queue and the DSAR register, and nothing else', () => {
        expect(ROUTES.filter((r) => admitted('AUDITOR', r)).sort()).toEqual(['/admin/audit-log', RECON, DSAR].sort());
    });

    // #6033, owner decision 2026-11-29: the Auditor's DSAR view key opens the register.
    test('the DSAR register admits an AUDITOR membership on the view key, and refuses READER, EDITOR and a withheld key', () => {
        const row = ADMIN_PAGE_REQUIREMENTS[DSAR];
        expect(admitsAdminPage(makeRequestContext('AUDITOR', { membershipRole: 'AUDITOR' as Role }), row)).toBe(true);
        for (const role of ['READER', 'EDITOR', 'AI_ADMIN']) {
            const granted = { ...getPermissionsForRole(role as Role) };
            granted.admin = { ...granted.admin, compliance_dsar_view: true };
            const ctx = makeRequestContext(role, { membershipRole: role as Role, appPermissions: granted });
            expect({ role, admitted: admitsAdminPage(ctx, row) }).toEqual({ role, admitted: false });
        }
        const withheld = { ...getPermissionsForRole('AUDITOR') };
        withheld.admin = { ...withheld.admin, compliance_dsar_view: false };
        expect(admitsAdminPage(makeRequestContext('AUDITOR', { membershipRole: 'AUDITOR' as Role, appPermissions: withheld }), row)).toBe(false);
    });

    test('the reconciliation queue refuses a member whose custom role withholds the view key', () => {
        for (const role of ['OWNER', 'ADMIN', 'AUDITOR']) {
            const base = getPermissionsForRole(role as Role);
            const ctx = makeRequestContext(role, {
                membershipRole: role as Role,
                appPermissions: { ...base, identity_reconciliation: { view: false, confirm: false } },
            });
            expect({ role, admitted: admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[RECON]) }).toEqual({ role, admitted: false });
        }
    });

    test('a custom role GRANTING the view key opens the queue to no READER, EDITOR or AI_ADMIN membership', () => {
        // The row reads the membership's own role, as the edge does: the key
        // on one of these memberships reaches neither the page nor its API.
        for (const role of ['READER', 'EDITOR', 'AI_ADMIN']) {
            const ctx = makeRequestContext(role, {
                membershipRole: role as Role,
                appPermissions: { ...getPermissionsForRole(role as Role), identity_reconciliation: { view: true, confirm: false } },
            });
            expect({ role, admitted: admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[RECON]) }).toEqual({ role, admitted: false });
        }
    });
});

describe('custom roles are judged by their own keys', () => {
    /**
     * A membership whose base role is `base`, whose stored keys are `admin` /
     * `personnel` overrides, and whose own role is `membershipRole` (ADMIN
     * unless stated: the edge admits it, so these rows test the keys).
     */
    function custom(
        base: string,
        overrides: { admin?: Partial<PermissionSet['admin']>; personnel?: Partial<PermissionSet['personnel']> },
        membershipRole: Role = 'ADMIN',
    ) {
        const set = getPermissionsForRole(base as never);
        return makeRequestContext(base, {
            membershipRole,
            appPermissions: {
                ...set,
                admin: { ...set.admin, ...overrides.admin },
                personnel: { ...set.personnel, ...overrides.personnel },
            },
        });
    }

    test('admin.view on a READER base does not reach the roster: a READER base no longer holds personnel.view', () => {
        const ctx = custom('READER', { admin: { view: true } });
        expect(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS['/admin/personnel'])).toBe(false);
    });

    test('admin.view and personnel.view on a READER base reach the roster', () => {
        const ctx = custom('READER', { admin: { view: true }, personnel: { view: true } });
        expect(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS['/admin/personnel'])).toBe(true);
    });

    test('admin.view without personnel.view does not reach the roster', () => {
        const ctx = custom('ADMIN', { personnel: { view: false } });
        expect(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS['/admin/personnel'])).toBe(false);
    });

    test('admin.view without admin.members does not reach the member list on the RBAC page', () => {
        const ctx = custom('ADMIN', { admin: { members: false } });
        expect(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS['/admin/rbac'])).toBe(false);
    });

    test('a page whose read asserts canAdmin refuses admin.view on a READER base', () => {
        const ctx = custom('READER', { admin: { view: true } });
        expect(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS['/admin/privacy'])).toBe(false);
        expect(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS['/admin/mcp'])).toBe(false);
    });

    test('an ADMIN base with admin.view switched off reaches no admin.view page', () => {
        const ctx = custom('ADMIN', { admin: { view: false } });
        const reached = ROUTES.filter((r) => admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[r]));
        // The audit log asks `canAudit`, which the ADMIN base still carries; the
        // reconciliation queue (#5695) and the DSAR register (#6033) ask only
        // their own view keys.
        expect(reached.sort()).toEqual(['/admin/audit-log', RECON, DSAR].sort());
    });
});

describe('the membership\'s own role, as the edge reads it (#4581 B)', () => {
    /** Every admin key true, every personnel key true, on `base`, carried by a `membershipRole` membership. */
    function everything(base: string, membershipRole: Role) {
        const set = getPermissionsForRole('ADMIN');
        return makeRequestContext(base, { membershipRole, appPermissions: { ...getPermissionsForRole(base as never), admin: set.admin, personnel: set.personnel } });
    }

    test('the default rule is the edge\'s own set', () => {
        expect([...EDGE_ADMIN_ROLES].sort()).toEqual(['ADMIN', 'OWNER']);
    });

    test.each(['READER', 'EDITOR', 'AUDITOR'] as Role[])(
        'a custom role granting every admin key opens no admin.view page to a %s membership',
        (membershipRole) => {
            for (const base of ['ADMIN', 'EDITOR', 'READER', 'AUDITOR']) {
                const ctx = everything(base, membershipRole);
                const reached = ROUTES.filter((r) => admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[r]));
                // An AUDITOR membership keeps the audit log when its tier allows it.
                // An AUDITOR membership also opens the reconciliation queue when
                // its base holds identity_reconciliation.view (ADMIN and AUDITOR
                // bases do; #5695) — that row asks no admin key.
                const expected = [
                    ...(membershipRole === 'AUDITOR' && ctx.permissions.canAudit ? ['/admin/audit-log'] : []),
                    ...(membershipRole === 'AUDITOR' && ctx.appPermissions.identity_reconciliation.view ? [RECON] : []),
                    // …and the DSAR register on its view key (#6033), which this
                    // custom role grants.
                    ...(membershipRole === 'AUDITOR' && ctx.appPermissions.admin.compliance_dsar_view ? [DSAR] : []),
                ].sort();
                expect({ base, reached: reached.sort() }).toEqual({ base, reached: expected });
            }
        },
    );

    test('the same custom role on an ADMIN membership opens every page its keys and tier allow', () => {
        const ctx = everything('ADMIN', 'ADMIN');
        expect(ROUTES.filter((r) => !admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[r]))).toEqual([]);
    });

    test('the audit log admits an AUDITOR membership and still refuses a READER or EDITOR one', () => {
        const row = ADMIN_PAGE_REQUIREMENTS['/admin/audit-log'];
        expect(admitsAdminPage(builtIn('AUDITOR'), row)).toBe(true);
        expect(admitsAdminPage(makeRequestContext('AUDITOR', { membershipRole: 'READER' }), row)).toBe(false);
        expect(admitsAdminPage(makeRequestContext('AUDITOR', { membershipRole: 'EDITOR' }), row)).toBe(false);
    });

    test('AI_ADMIN opens no gated page, whatever it holds', () => {
        const ctx = everything('READER', 'AI_ADMIN');
        expect(ROUTES.filter((r) => admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[r]))).toEqual([]);
    });
});

describe("a role-layered module's section (decision 822)", () => {
    test('the PM section is exactly the layered rows', () => {
        expect(LAYERED_ROUTES.sort()).toEqual(['/admin/pm', '/admin/pm/ai-use', '/admin/pm/calendar-sync', '/admin/pm/chat', '/admin/pm/electrical-design', '/admin/pm/electrical-equipment', '/admin/pm/export', '/admin/pm/files', '/admin/pm/firms', '/admin/pm/guests', '/admin/pm/import', '/admin/pm/import/[importId]', '/admin/pm/intake', '/admin/pm/labels', '/admin/pm/project-templates', '/admin/pm/projects', '/admin/pm/public-links', '/admin/pm/recipient-lists', '/admin/pm/teams', '/admin/pm/teams/[teamId]', '/admin/pm/time-tracking', '/admin/pm/webhooks', '/admin/pm/webhooks/[webhookId]', '/admin/pm/work-item-types', '/admin/pm/work-item-types/[typeId]', '/admin/pm/work-item-types/[typeId]/review-steps', '/admin/pm/working-calendars', '/admin/pm/working-calendars/[teamId]', '/admin/pm/workload']);
    });

    /** Pages of the section on a key of their own: exporting everything is the module's Owners' alone (8.3a). */
    const OWN_KEY: Readonly<Record<string, string>> = { '/admin/pm/export': 'pm.export' };

    test('every row asks the module\'s own key and admits every product role, as the edge does', () => {
        for (const route of LAYERED_ROUTES) {
            const row: AdminPageRequirement = ADMIN_PAGE_REQUIREMENTS[route];
            expect({ route, keys: row.keys }).toEqual({ route, keys: [OWN_KEY[route] ?? 'pm_admin.view'] });
            expect({ route, roles: row.roles }).toEqual({ route, roles: LAYERED_ADMIN_SECTION_ROLES });
        }
    });

    test('the admitted and the refused roles are every role, once', () => {
        const all = Object.values(Role).sort();
        expect([...LAYERED_ADMIN_SECTION_ROLES, ...LAYERED_ADMIN_SECTION_REFUSED_ROLES].sort()).toEqual(all);
    });

    test.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'] as Role[])(
        "a %s membership holding the module's OWNER role opens every page; holding ADMIN, all but those of the Owners'; holding MEMBER, none",
        (membershipRole) => {
            const as = (moduleRole: 'OWNER' | 'ADMIN' | 'MEMBER') =>
                makeRequestContext(membershipRole, {
                    membershipRole,
                    appPermissions: { ...getPermissionsForRole(membershipRole), ...pmPermissionsForRole(moduleRole) },
                });
            expect(LAYERED_ROUTES.filter((r) => !admitsAdminPage(as('OWNER'), ADMIN_PAGE_REQUIREMENTS[r]))).toEqual([]);
            expect(LAYERED_ROUTES.filter((r) => !admitsAdminPage(as('ADMIN'), ADMIN_PAGE_REQUIREMENTS[r]))).toEqual(Object.keys(OWN_KEY));
            expect(LAYERED_ROUTES.filter((r) => admitsAdminPage(as('MEMBER'), ADMIN_PAGE_REQUIREMENTS[r]))).toEqual([]);
        },
    );

    test.each(['CLIENT', 'EXTERNAL_AUDITOR'] as Role[])('a %s membership opens none, whatever it holds', (membershipRole) => {
        const ctx = makeRequestContext(membershipRole, {
            membershipRole,
            appPermissions: { ...getPermissionsForRole(membershipRole), ...pmPermissionsForRole('OWNER') },
        });
        expect(LAYERED_ROUTES.filter((r) => admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[r]))).toEqual([]);
    });
});

describe('the requirement check fails closed', () => {
    test('a requirement naming nothing admits nobody, not even an OWNER', () => {
        expect(admitsAdminPage(builtIn('OWNER'), { keys: [] })).toBe(false);
    });

    test('a context with no permission set is refused', () => {
        const ctx = { ...builtIn('OWNER'), appPermissions: undefined as unknown as PermissionSet };
        expect(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS['/admin'])).toBe(false);
    });

    test('a context with no membership role is refused, as an API key\'s is', () => {
        expect(admitsAdminPage(makeRequestContext('OWNER'), ADMIN_PAGE_REQUIREMENTS['/admin'])).toBe(false);
        expect(admitsAdminPage(makeRequestContext('OWNER'), ADMIN_PAGE_REQUIREMENTS['/admin/audit-log'])).toBe(false);
    });
});

describe('the AI_ADMIN edge carve-out', () => {
    test('no gated page sits on a path the edge admits an AI_ADMIN to', () => {
        // The edge lets an AI_ADMIN reach the agent paths under /admin
        // (`AI_ADMIN_ADMIN_PATH_PREFIXES`), and every page there is a redirect
        // to `/agents`. None of the gated pages admits an AI_ADMIN (above), so a
        // page there that started rendering behind this gate would refuse the
        // role the edge was widened for. This fails until somebody decides.
        expect(AI_ADMIN_ADMIN_PATH_PREFIXES.length).toBeGreaterThan(0);
        const inside = ROUTES.filter((route) => {
            const template = `/t/[slug]${route}`;
            return AI_ADMIN_ADMIN_PATH_PREFIXES.some((p) => template === p || template.startsWith(`${p}/`));
        });
        expect(inside).toEqual([]);
    });
});

describe('the client layout reads the same rows (adminPageRouteForPath)', () => {
    test('every row is found from its own browser path', () => {
        for (const route of ALL_ROUTES) {
            const path = `/t/acme${route.replace(/\[[^\]]+\]/g, 'x-1')}`;
            expect(adminPageRouteForPath(path)).toBe(route);
        }
    });

    test('one trailing slash is the same page', () => {
        expect(adminPageRouteForPath('/t/acme/admin/audit-log/')).toBe('/admin/audit-log');
        expect(adminPageRouteForPath('/t/acme/admin/')).toBe('/admin');
    });

    test.each([
        '/admin/audit-log',
        '/t/acme/admin/audit-log/extra',
        '/t/acme/admin/audit-log-export',
        '/t/acme/admin//audit-log',
        '/t/acme/admin/AUDIT-LOG',
        '/t/acme/admin/audit-log?x=1',
        '/t/acme/admin/members',
        '/t/acme/admin/vendor-templates//',
        '/t/acme/dashboard',
        '/t//admin/audit-log',
        '',
    ])('%j names no row, so the layout stays on admin.view', (path) => {
        expect(adminPageRouteForPath(path)).toBeNull();
    });

    test('the only rows that stand without admin.view are the audit log, the reconciliation queue and the DSAR register', () => {
        // The layout shows a page whose row admits the caller, so a row without
        // admin.view opens that page on screen to whoever the row admits. Today
        // that is three pages, each by owner decision (the audit log 2026-10-29;
        // the reconciliation queue 2026-11-15, #5695; the DSAR register
        // 2026-11-29, #6033); a fourth is a decision too.
        const withoutAdminView = ROUTES.filter(
            (r) => !(ADMIN_PAGE_REQUIREMENTS[r].keys as readonly string[]).includes('admin.view'),
        );
        expect(withoutAdminView.sort()).toEqual(['/admin/audit-log', RECON, DSAR].sort());
    });
});

// #6033 — the Audits hub links the register by a shared predicate (a route
// directory is not a module another surface may import from). It must say
// exactly what the page gate says, for every built-in role, key held or not.
describe('mayOpenDsarRegister says what the DSAR page gate says', () => {
    const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'] as const;
    test.each(ROLES.flatMap((role) => [true, false].map((held) => [role, held] as const)))(
        '%s membership, view key %s',
        (role, held) => {
            const granted = { ...getPermissionsForRole(role as Role) };
            granted.admin = { ...granted.admin, compliance_dsar_view: held };
            const ctx = makeRequestContext(role, { membershipRole: role as Role, appPermissions: granted });
            expect(mayOpenDsarRegister(ctx)).toBe(admitsAdminPage(ctx, ADMIN_PAGE_REQUIREMENTS[DSAR]));
        },
    );

    test('it admits OWNER, ADMIN and AUDITOR holding the key, and nobody with no membership role', () => {
        const admittedRoles = ROLES.filter((role) => {
            const granted = { ...getPermissionsForRole(role as Role) };
            granted.admin = { ...granted.admin, compliance_dsar_view: true };
            return mayOpenDsarRegister({ membershipRole: role, appPermissions: granted });
        });
        expect([...admittedRoles].sort()).toEqual(['ADMIN', 'AUDITOR', 'OWNER']);
        expect(mayOpenDsarRegister({ membershipRole: null, appPermissions: getPermissionsForRole('OWNER') })).toBe(false);
        expect(mayOpenDsarRegister({ membershipRole: 'OWNER', appPermissions: null })).toBe(false);
    });
});
