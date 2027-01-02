/**
 * What each admin SERVER page requires of its caller before it reads anything.
 *
 * ═══ WHY THE ADMIN LAYOUT IS NOT ENOUGH ═══
 *
 * `admin/layout.tsx` is a CLIENT component. Its `<RequirePermission
 * resource="admin" action="view">` decides what the browser SHOWS, but by the
 * time it runs, every server-component child below it has already rendered on
 * the server and its props are already in the RSC payload. A server page that
 * reads data and leans on the layout therefore sends that data to every tenant
 * member who opens the URL, under an "Access denied" screen. The edge does not
 * stop a page request either: for a page, `checkAdminAccess` returning `'deny'`
 * falls through to the App Router (`src/middleware.ts`, section 3).
 *
 * A server check in the layout would not close it on its own either: a layout
 * is not re-rendered on client navigation between its children, so the check
 * has to hold at each page. This table is what each page holds, and
 * `gateAdminPage` (`./admin-page-gate.tsx`) is the only way a page applies it.
 * `tests/guardrails/admin-layout-guard.test.ts` fails CI for an admin server
 * page that reads before the gate, gates under another page's route, or is
 * missing from this table.
 *
 * ═══ HOW EACH ROW WAS CHOSEN ═══
 *
 * `admin.view` — the layout's own rule — is the floor, so nobody the screen
 * refuses receives the page's data. On top of it, the key the page's data is
 * read under elsewhere: the API route that serves the same rows, or the check
 * the page's usecase already makes (a coarse `tier` where that check is
 * `assertCanAdmin` / `assertCanAudit`), so the page renders the forbidden page
 * rather than an error when the read would refuse.
 *
 * Three rows stand without `admin.view`, each by owner decision, and each
 * admits AUDITOR beside the admin roles:
 *   - the audit log (2026-10-29): exactly what `listAuditLogs` asserts
 *     (`canAudit`: OWNER, ADMIN, AUDITOR);
 *   - the reconciliation queue (2026-11-15, #5695): its view key;
 *   - the DSAR register (2026-11-29, #6033): its view key.
 *
 * ═══ THE CLIENT LAYOUT READS THIS TABLE TOO ═══
 *
 * The layout shows a page when the caller holds `admin.view` OR the page's own
 * row here admits them (`adminPageRouteForPath`). Every other row includes
 * `admin.view`, so for those the second half adds nobody; for the three above
 * it is what lets an AUDITOR see the page the server already renders for
 * them. One table, so what the screen shows and what the server
 * sends cannot disagree about a page in it.
 *
 * For every built-in OWNER and ADMIN each row admits, so they see no change.
 *
 * ═══ THE MEMBERSHIP'S OWN ROLE, AS THE EDGE READS IT ═══
 *
 * Every row also requires the caller's own membership role — not a custom
 * role's base — to be one the edge admits to an admin path: OWNER or ADMIN
 * (`EDGE_ADMIN_ROLES`), and on the three rows above AUDITOR too. Without it a custom
 * role that grants `admin.view` to a Reader, Editor or Auditor membership
 * opened the admin pages while the edge refused almost every call they make
 * (owner decision 2026-10-30, #4581 B). An absent membership role admits
 * nobody, so an API-key context never opens a page.
 *
 * This module is pure — no session, no database, no React — so the role matrix
 * is unit-tested over it directly, and the client layout can import it.
 */
import type { Role } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { DSAR_REGISTER_PAGE_ROLES } from '@/lib/auth/dsar-register-access';
import { EDGE_ADMIN_ROLES } from '@/lib/auth/edge-admin-roles';
import { LAYERED_ADMIN_SECTION_ROLES } from '@/lib/modules/layered-admin-section';
import { hasPermission, type PermissionKey } from '@/lib/security/permission-key';

/** A coarse tier from `ctx.permissions`, for a read whose usecase asserts one. */
export type AdminPageTier = 'canAdmin' | 'canAudit';

export interface AdminPageRequirement {
    /** Granular keys on `ctx.appPermissions`, every one of which must be held. */
    readonly keys: readonly PermissionKey[];
    /** A coarse tier on `ctx.permissions` that must also hold. */
    readonly tier?: AdminPageTier;
    /**
     * The membership roles admitted, read off `membershipRole`. Absent means
     * the edge's own admin roles (`EDGE_ADMIN_ROLES`: OWNER, ADMIN).
     */
    readonly roles?: readonly Role[];
}

/**
 * Keyed by the page's route under the tenant, written as the folder path
 * (`/admin/vendor-templates/[templateId]`), so the guardrail can derive each
 * page's own key from its file path and refuse a page that names another's.
 *
 * Redirect-only pages are not here: they read nothing and render nothing.
 */
export const ADMIN_PAGE_REQUIREMENTS = {
    // The landing page: navigation only, gated to match the layout.
    '/admin': { keys: ['admin.view'] },
    // `listAuditLogs` asserts `canAudit`; owner decision 2026-10-29 (above).
    // The page makes no admin API call, so AUDITOR is admitted beside the
    // edge's admin roles.
    '/admin/audit-log': { keys: [], tier: 'canAudit', roles: ['OWNER', 'ADMIN', 'AUDITOR'] },
    // The agent builder (Inflect Business P11.3c2b; U25): every builder route
    // takes `admin.agent_registry`, and the page reads the builder's list.
    '/admin/agent-builder': { keys: ['admin.view', 'admin.agent_registry'] },
    // BillingAccount + BillingEvent; `/billing/events` is `admin.manage`.
    '/admin/billing': { keys: ['admin.view', 'admin.manage'] },
    // `GET /devices` is `personnel.view`.
    '/admin/devices': { keys: ['admin.view', 'personnel.view'] },
    // `GET /admin/dsar-requests` and `listDsarRequests` are
    // `admin.compliance_dsar_view`. #6033, owner decision 2026-11-29: the view
    // key is enough to open the register, and AUDITOR is the one role below the
    // admin roles that holds it, so an auditor reads it as compliance evidence.
    // The edge admits an AUDITOR membership to a GET of the register's route
    // (`DSAR_VIEW_READ_PATHS`, `DSAR_VIEW_EDGE_ROLES`); its POST and PATCH are
    // `admin.compliance_dsar_manage`, which the page reads for its buttons. No
    // `admin.view`, as for the reconciliation queue below. The roles are read
    // from the shared predicate the Audits hub links by.
    '/admin/dsar-requests': {
        keys: ['admin.compliance_dsar_view'],
        roles: DSAR_REGISTER_PAGE_ROLES,
    },
    // CRM's section of the console (P04.2c): every pipeline stage settings
    // route takes `crm.team_manage`, which the module mask switches off where
    // the workspace does not hold CRM. The section's layout asks the module
    // gate before this.
    '/admin/crm': { keys: ['admin.view', 'crm.team_manage'] },
    // The product catalogue and the quote settings (P06.3d): every route
    // that changes either takes `crm.team_manage`, as the stage settings do.
    '/admin/crm/products': { keys: ['admin.view', 'crm.team_manage'] },
    '/admin/crm/quote-settings': { keys: ['admin.view', 'crm.team_manage'] },
    // The order policy (P10.1b): the settings route takes `crm.team_manage`.
    '/admin/crm/order-settings': { keys: ['admin.view', 'crm.team_manage'] },
    '/admin/crm/record-handover': { keys: ['admin.view', 'crm.team_manage'] },
    // The stock system (P10.2b): every stock connection route takes
    // `crm.team_manage`, held by a person and never a key.
    '/admin/crm/stock': { keys: ['admin.view', 'crm.team_manage'] },
    // The delivery-note templates (P10.3b): every template route takes
    // `crm.team_manage`, held by a person and never a key.
    '/admin/crm/delivery-notes': { keys: ['admin.view', 'crm.team_manage'] },
    // The accounting connections (P07.2b): every connection route takes
    // `crm.finance_review`, finance's key, held by a person and never a key.
    '/admin/crm/accounting': { keys: ['admin.view', 'crm.finance_review'] },
    // The mailbox and calendar connections (P08.1b): every connection route
    // takes `crm.team_manage`, held by a person and never a key.
    '/admin/crm/channels': { keys: ['admin.view', 'crm.team_manage'] },
    '/admin/crm/booking-schedules': { keys: ['admin.view', 'crm.team_manage'] },
    // CRM's idle-deal rules (P11.3a2): every rule route takes `crm.team_manage`, a person only.
    '/admin/crm/automation-rules': { keys: ['admin.view', 'crm.team_manage'] },
    '/admin/crm/rule-templates': { keys: ['admin.view', 'crm.team_manage'] },
    // The PM module's section (Islestone module A4a; decision 822): its own
    // Admins', who may hold any product role here, so the row admits every
    // product role and the module's `pm_admin.view` decides among them. The
    // section's layout asks the module gate before this; every write route
    // takes `pm_admin.manage`, and each page offers it only where held.
    '/admin/pm': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/teams': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/teams/[teamId]': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/work-item-types': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/work-item-types/[typeId]': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/work-item-types/[typeId]/review-steps': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/labels': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/projects': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/project-templates': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/intake': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/recipient-lists': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/calendar-sync': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/chat': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/time-tracking': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/working-calendars': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/working-calendars/[teamId]': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/workload': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/files': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/ai-use': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/firms': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/guests': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/public-links': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/webhooks': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/webhooks/[webhookId]': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/import': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/import/[importId]': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    // An export holds every project: the module's Owners alone (8.3a).
    '/admin/pm/export': { keys: ['pm.export'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/electrical-design': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    '/admin/pm/electrical-equipment': { keys: ['pm_admin.view'], roles: LAYERED_ADMIN_SECTION_ROLES },
    // ERP's second approver (P16.H): its route takes the approver's key, held by a person and never a key.
    '/admin/erp': { keys: ['admin.view', 'erp_accounting.accounting_approve'] },
    // `listAgentCredentials` asserts `canAdmin`.
    '/admin/mcp': { keys: ['admin.view'], tier: 'canAdmin' },
    // The legacy reconciliation queue (#5695, owner decisions 2026-11-15: the
    // view key is enough to open it, and AUDITOR is the one role below the
    // admin roles that holds it). Both its reads — `legacy-access/queue` and
    // `legacy-access/queue/latest-run` — take `identity_reconciliation.view`
    // and nothing more, and the edge admits an AUDITOR membership to a GET of
    // exactly those two (`RECONCILIATION_VIEW_READ_PATHS`,
    // `RECONCILIATION_VIEW_EDGE_ROLES`). The page reads nothing on the server.
    // No `admin.view`: that is the point of the decision. Deciding is a
    // separate key the page reads for its buttons.
    '/admin/integrations/[connectionId]/reconciliation': {
        keys: ['identity_reconciliation.view'],
        roles: ['OWNER', 'ADMIN', 'AUDITOR'],
    },
    // `GET /personnel` and `listEmployees` are `personnel.view`.
    '/admin/personnel': { keys: ['admin.view', 'personnel.view'] },
    // `readNotesVault` and every route of the notes vault take `admin.manage`.
    '/admin/notes-vault': { keys: ['admin.view', 'admin.manage'] },
    // `getPrivacyPosture` asserts `canAdmin`.
    '/admin/privacy': { keys: ['admin.view'], tier: 'canAdmin' },
    // Every membership with its email and role; `GET /admin/members` is `admin.members`.
    '/admin/rbac': { keys: ['admin.view', 'admin.members'] },
    // #6044: every External auditors API verb asks admin.members.
    '/admin/external-auditors': { keys: ['admin.view', 'admin.members'] },
    // The matrix config is read under `risks.view` (`GET /risk-matrix-config`).
    '/admin/risk-matrix': { keys: ['admin.view', 'risks.view'] },
    // The deploy's sandbox declaration; read-only, no narrower key exists.
    '/admin/sandbox-runtime': { keys: ['admin.view'] },
    // `GET /training` and `listTrainingAssignments` are `personnel.view`.
    '/admin/training': { keys: ['admin.view', 'personnel.view'] },
    // `GET /admin/trust-center` and `getTrustCenter` are `admin.manage`.
    '/admin/trust-center': { keys: ['admin.view', 'admin.manage'] },
    // The four vendor pages read nothing on the server (their client islands
    // fetch through gated routes); gated to match the layout, so a later read
    // added to one of them is already behind the gate.
    '/admin/vendor-assessment-reviews': { keys: ['admin.view'] },
    '/admin/vendor-assessment-reviews/[assessmentId]': { keys: ['admin.view'] },
    '/admin/vendor-templates': { keys: ['admin.view'] },
    '/admin/vendor-templates/[templateId]': { keys: ['admin.view'] },
} as const satisfies Record<string, AdminPageRequirement>;

export type AdminPageRoute = keyof typeof ADMIN_PAGE_REQUIREMENTS;

/**
 * Whether `ctx` meets `requirement`. Fails closed: a requirement naming neither
 * a key nor a tier would admit everybody, so it admits nobody, and an absent
 * membership role admits nobody.
 */
export function admitsAdminPage(
    ctx: Pick<RequestContext, 'permissions' | 'appPermissions' | 'membershipRole'>,
    requirement: AdminPageRequirement,
): boolean {
    if (requirement.keys.length === 0 && requirement.tier === undefined) return false;
    if (!admitsRole(ctx, requirement)) return false;
    if (requirement.tier !== undefined && ctx.permissions?.[requirement.tier] !== true) return false;
    const granted = ctx.appPermissions;
    if (!granted) return false;
    return requirement.keys.every((key) => hasPermission(granted, key));
}

/** Whether the caller's own membership role is one the page is for, whatever they hold. */
function admitsRole({ membershipRole }: Pick<RequestContext, 'membershipRole'>, { roles }: AdminPageRequirement): boolean {
    if (membershipRole == null) return false;
    return roles ? roles.includes(membershipRole) : EDGE_ADMIN_ROLES.has(membershipRole);
}

const ROUTE_PARAM = /^\[[^\]/]+\]$/;

/**
 * The row of `ADMIN_PAGE_REQUIREMENTS` naming the page at `pathname`
 * (`/t/acme/admin/vendor-templates/t-1` → `/admin/vendor-templates/[templateId]`),
 * or `null` when no row names it. For the client layout, which knows the
 * browser's path and not the page's folder.
 *
 * Fails towards `null`, which leaves the layout on its `admin.view` floor: a
 * path that is not exactly `/t/<slug>/admin/...` (one optional trailing
 * slash), or whose segment count or static segments match no row. A static row
 * wins over a dynamic one, and a `[param]` matches one non-empty segment.
 */
export function adminPageRouteForPath(pathname: string): AdminPageRoute | null {
    const match = /^\/t\/[^/]+(\/admin(?:\/[^?#]*)?)$/.exec(pathname);
    if (!match) return null;
    let under = match[1];
    if (under.length > '/admin'.length && under.endsWith('/')) under = under.slice(0, -1);
    if (Object.prototype.hasOwnProperty.call(ADMIN_PAGE_REQUIREMENTS, under)) {
        return under as AdminPageRoute;
    }
    const segments = under.split('/');
    for (const route of Object.keys(ADMIN_PAGE_REQUIREMENTS) as AdminPageRoute[]) {
        const pattern = route.split('/');
        if (pattern.length !== segments.length || !pattern.some((p) => ROUTE_PARAM.test(p))) continue;
        const fits = pattern.every((p, i) => (ROUTE_PARAM.test(p) ? segments[i] !== '' : p === segments[i]));
        if (fits) return route;
    }
    return null;
}
