import { getTranslations } from 'next-intl/server';
import { Sparkles, Shield, CreditCard, KeyRound, ShieldCheck, ShieldPlus, Users, UserCog, CloudCog, Plug, Palette, Grid3x3, Gauge, Bell, ScrollText, Globe, Laptop, GraduationCap, ClipboardList, ClipboardCheck, Lock, Columns3, NotebookText } from 'lucide-react';
import { Cube, Robot, UserFocus } from '@inflect/ui/components/ui/icons/glyphs';
import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button-variants';
import { cn } from '@inflect/ui/lib/cn';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import { PageHeader } from '@/components/layout/PageHeader';
import { Eyebrow } from '@/components/ui/typography';
import { gateAdminPage } from './_lib/admin-page-gate';
import { editionAdmitsTenantPath } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { policyReachesPage, readPolicyOf } from '@/lib/server/module-policy-surface.server';
import { getWorkspaceLanguage } from '@/app-layer/usecases/workspace-language';
import { WorkspaceLanguageToggle } from './WorkspaceLanguageToggle';
import { getFinancialYearEnd } from '@/app-layer/usecases/financial-year-end';
import { readNotesVault } from '@/app-layer/usecases/notes-vault';
import { FinancialYearEndSetting } from './FinancialYearEndSetting';
import { moduleAdminSections } from '@/lib/modules/admin-sections';
import { hasPermission, type PermissionKey } from '@/lib/security/permission-key';

export const dynamic = 'force-dynamic';

/**
 * Admin landing — pure pill-nav surface.
 *
 * R13-PR10 retired the embedded audit log tab and the policy
 * templates tab. Audit log now lives at its own page
 * (`/admin/audit-log`) reachable via the pill next to
 * Notifications. Policy templates were unused chrome and were
 * dropped entirely.
 *
 * Reads the workspace default language, the financial year end and whether there
 * is a notes vault, and only for a holder of `admin.manage`.
 * Gated here on `admin.view` like every admin server page
 * (`./_lib/admin-page-requirements.ts`): the client admin layout cannot keep a server page's props out of the payload, so a read added
 * to this page later must already be behind a server gate.
 */
export default async function AdminPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin', params);
    if (!gate.allowed) return gate.forbidden;
    const { tenantSlug } = gate;

    const t = await getTranslations('admin');
    // The workspace default language: read and offered only to a holder of
    // `admin.manage`, the key its PUT takes, so nobody is shown a control the
    // server would refuse.
    const workspaceLanguage = gate.ctx.appPermissions?.admin?.manage
        ? await getWorkspaceLanguage(gate.ctx)
        : null;
    // The financial year end (#6017): the same key and the same rule.
    const financialYearEnd = gate.ctx.appPermissions?.admin?.manage
        ? await getFinancialYearEnd(gate.ctx)
        : null;
    // The notes vault: offered once search covers notes, and as long as there
    // is a vault to look after.
    const notesVault = gate.ctx.appPermissions?.admin?.manage
        ? await readNotesVault(gate.ctx)
        : null;
    const offersNotesVault = notesVault !== null && (notesVault.search.searchable || notesVault.vault !== null);

    const tenantHref = (path: string) => `/t/${tenantSlug}${path}`;

    const iconCls = 'w-3.5 h-3.5';
    const allSections: {
        title: string;
        pills: { href: string; id: string; icon: React.ReactNode; label: string }[];
    }[] = [
        {
            title: t('section.identity'),
            pills: [
                { href: '/admin/sso', id: 'sso-pill-btn', icon: <KeyRound className={iconCls} />, label: t('nav.sso') },
                { href: '/admin/scim', id: 'scim-pill-btn', icon: <CloudCog className={iconCls} />, label: t('nav.scim') },
                { href: '/admin/entra', id: 'entra-pill-btn', icon: <UserCog className={iconCls} />, label: t('nav.entra') },
            ],
        },
        {
            title: t('section.integrations'),
            pills: [
                { href: '/admin/integrations', id: 'integrations-pill-btn', icon: <Plug className={iconCls} />, label: t('nav.integrations') },
            ],
        },
        {
            title: t('section.people'),
            pills: [
                { href: '/admin/members', id: 'members-pill-btn', icon: <Users className={iconCls} />, label: t('nav.members') },
                { href: '/admin/rbac', id: 'rbac-pill-btn', icon: <Shield className={iconCls} />, label: t('nav.rbac') },
                { href: '/admin/roles', id: 'custom-roles-pill-btn', icon: <ShieldPlus className={iconCls} />, label: t('nav.roles') },
                { href: '/admin/external-auditors', id: 'external-auditors-pill-btn', icon: <UserFocus className={iconCls} />, label: t('nav.externalAuditors') },
                { href: '/admin/personnel', id: 'personnel-pill-btn', icon: <Users className={iconCls} />, label: t('nav.personnel') },
                { href: '/admin/devices', id: 'devices-pill-btn', icon: <Laptop className={iconCls} />, label: t('nav.devices') },
                { href: '/admin/training', id: 'training-pill-btn', icon: <GraduationCap className={iconCls} />, label: t('nav.training') },
            ],
        },
        {
            title: t('section.organization'),
            pills: [
                { href: '/admin/api-keys', id: 'api-keys-pill-btn', icon: <KeyRound className={iconCls} />, label: t('nav.apiKeys') },
                { href: '/admin/billing', id: 'billing-pill-btn', icon: <CreditCard className={iconCls} />, label: t('nav.billing') },
                { href: '/admin/notifications', id: 'notifications-pill-btn', icon: <Bell className={iconCls} />, label: t('nav.notifications') },
                // Optional product modules. Under `organization` rather than a
                // section of its own: what the workspace HAS sits with the other
                // workspace-shaped settings, and one module does not make a
                // category.
                // Owner-only: an Admin who clicked it met a forbidden page
                // (#4819), so the button is offered only where it opens.
                ...(gate.ctx.appPermissions?.admin?.tenant_lifecycle
                    ? [{ href: '/admin/modules', id: 'modules-pill-btn', icon: <Grid3x3 className={iconCls} />, label: t('nav.modules') }]
                    : []),
                // AI switches and agent engines. Beside modules rather than in
                // the security section: this decides what the workspace HAS,
                // like a module, and not who may reach it. The pill is visible
                // to any reader of the admin index. The switches behind it gate
                // on `admin.tenant_lifecycle` and say so, which names the one
                // role that can change them, and the agent-engines section is
                // readable by every admin, with its control for owners only.
                { href: '/admin/ai-features', id: 'ai-features-pill-btn', icon: <Sparkles className={iconCls} />, label: t('nav.aiFeatures') },
                ...(offersNotesVault
                    ? [{ href: '/admin/notes-vault', id: 'notes-vault-pill-btn', icon: <NotebookText className={iconCls} />, label: t('nav.notesVault') }]
                    : []),
            ],
        },
        {
            title: t('section.security'),
            pills: [
                { href: '/admin/security', id: 'security-pill-btn', icon: <ShieldCheck className={iconCls} />, label: t('nav.security') },
                { href: '/admin/trust-center', id: 'trust-center-pill-btn', icon: <Globe className={iconCls} />, label: t('nav.trustCenter') },
                { href: '/admin/audit-log', id: 'audit-log-pill-btn', icon: <ScrollText className={iconCls} />, label: t('auditLog') },
                // #4813: the sandbox runtime page had no way in; it takes
                // `admin.view`, as every pill on this page does.
                { href: '/admin/sandbox-runtime', id: 'sandbox-runtime-pill-btn', icon: <Cube className={iconCls} />, label: t('nav.sandboxRuntime') },
                // AGENTIC UI 1/4 (#2442): the agent register, the proposal
                // queue, activity, receipts and quarantine all moved out from
                // behind this pill to `/agents`, a sidebar destination. What
                // remains behind it is the MCP credential-binding panel, so
                // the pill now names that rather than the protocol.
                //
                // The label was a BARE LITERAL "MCP" — the only pill on this
                // page that was not a `t()` key, so the one pill whose label
                // could not be translated was also the one whose label was an
                // acronym. Both halves fixed here.
                //
                // …except the key it moved to was `nav.mcp` = "MCP credentials"
                // (#2566): the literal became translatable and stayed an
                // acronym. The key and the value now both name the panel. The
                // ROUTE and the element id keep `mcp` deliberately — a redirect
                // table, `agentic-route-inbound-links` and the e2e specs pin
                // them, and they are engineer-facing rather than read.
                { href: '/admin/mcp', id: 'mcp-pill-btn', icon: <Robot className={iconCls} />, label: t('nav.agentCredentials') },
            ],
        },
        {
            // Privacy is its own domain rather than a Security pill: the page
            // spans residency, retention, sub-processors and DSAR posture, and
            // grouping it under Security would bury the data-protection story
            // that a DPO or auditor comes looking for.
            title: t('section.privacyData'),
            pills: [
                { href: '/admin/privacy', id: 'privacy-pill-btn', icon: <Lock className={iconCls} />, label: t('nav.privacy') },
                { href: '/admin/dsar-requests', id: 'dsar-requests-pill-btn', icon: <ClipboardList className={iconCls} />, label: t('nav.dsarRequests') },
            ],
        },
        {
            title: t('section.risk'),
            pills: [
                { href: '/admin/risk-matrix', id: 'risk-matrix-pill-btn', icon: <Grid3x3 className={iconCls} />, label: t('nav.riskMatrix') },
                { href: '/admin/risk-appetite', id: 'risk-appetite-pill-btn', icon: <Gauge className={iconCls} />, label: t('nav.riskAppetite') },
            ],
        },
        {
            title: t('section.vendors'),
            pills: [
                { href: '/admin/vendor-templates', id: 'vendor-templates-pill-btn', icon: <ClipboardList className={iconCls} />, label: t('nav.vendorTemplates') },
                { href: '/admin/vendor-assessment-reviews', id: 'vendor-reviews-pill-btn', icon: <ClipboardCheck className={iconCls} />, label: t('nav.vendorReviews') },
            ],
        },
    ];

    // The workspace's product edition (Infleqt Audit 0c): a destination the
    // edition does not list is not offered, and a group left empty is not drawn.
    // An EXPLICIT module workspace is not offered the GRC sections either.
    const [edition, policy] = await Promise.all([
        readTenantEdition({ tenantId: gate.ctx.tenantId }),
        readPolicyOf(gate.ctx),
    ]);
    const editionSections = allSections
        .map((section) => ({
            ...section,
            pills: section.pills.filter(
                (pill) => editionAdmitsTenantPath(edition, tenantHref(pill.href)) && policyReachesPage(policy, pill.href),
            ),
        }))
        .filter((section) => section.pills.length > 0);

    // Each held module's section of the console (U24, P04.2c), titled with the
    // module's name: a link only where the workspace holds the module and the
    // person holds the key the section's routes take. A module path is
    // decided by the grant, not the edition, so these skip the filter above.
    const tm = await getTranslations('modules');
    const moduleSections = moduleAdminSections(gate.ctx.heldModules, (key) =>
        hasPermission(gate.ctx.appPermissions, key as PermissionKey),
    ).map((section) => ({
        title: tm(`names.${section.module}` as Parameters<typeof tm>[0]),
        pills: section.items.map((item) => ({
            href: `/${item.href}`,
            id: `${item.href.replace(/\//g, '-')}-pill-btn`,
            icon: <Columns3 className={iconCls} />,
            label: tm(item.labelKey as Parameters<typeof tm>[0]),
        })),
    }));
    const sections = [...editionSections, ...moduleSections];

    return (
        <div className="space-y-section animate-fadeIn">
            <PageHeader
                breadcrumbs={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('title') },
                ]}
                title={t('title')}
                actions={
                    // One box: the theme switch, and under it, for a holder
                    // of `admin.manage`, the workspace language (#5965). The
                    // id keeps `<PageActions>` from unwrapping it into two
                    // side-by-side items; below `sm` the header stacks it
                    // under the title, left-aligned.
                    <div
                        className="flex flex-col gap-tight rounded-lg border border-border-subtle bg-bg-default px-3 py-1.5"
                        id="admin-header-settings"
                    >
                        <div className="flex items-center gap-compact" id="admin-theme-section">
                            <Palette className="w-4 h-4 text-content-muted" />
                            <span className="text-sm text-content-muted">{t('nav.theme')}</span>
                            <ThemeToggle id="admin-theme-toggle" className="ml-auto" />
                        </div>
                        {workspaceLanguage && (
                            <WorkspaceLanguageToggle initialLocale={workspaceLanguage.defaultLocale} />
                        )}
                        {financialYearEnd && (
                            <FinancialYearEndSetting initial={financialYearEnd.financialYearEnd} />
                        )}
                    </div>
                }
            />

            {/* Navigation pills — grouped by admin domain (P3). */}
            {sections.map((section) => (
                <section key={section.title} className="space-y-default" aria-label={section.title}>
                    <Eyebrow>{section.title}</Eyebrow>
                    {/* Below `sm` a section is a list of full-width rows, one
                        destination per line: a cloud of up to six pills
                        wrapped onto three or four ragged lines on a phone
                        (#5924). From `sm` up the pills sit in a wrapping row. */}
                    <div className="flex flex-col gap-tight sm:flex-row sm:flex-wrap" data-testid="admin-hub-section-links">
                        {section.pills.map((pill) => (
                            <Link
                                key={pill.id}
                                href={tenantHref(pill.href)}
                                className={cn(buttonVariants({ variant: 'secondary' }), 'max-sm:w-full max-sm:justify-start')}
                                id={pill.id}
                            >
                                {pill.icon}
                                {pill.label}
                            </Link>
                        ))}
                    </div>
                </section>
            ))}
        </div>
    );
}
