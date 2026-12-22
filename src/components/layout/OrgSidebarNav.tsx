'use client';

import { orgRoleLabel } from '@/lib/edition/roles';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
    Cube,
    FileContent,
    FolderBookmark,
    Gear,
    GridIcon,
    MarketingTarget,
    Menu3,
    OfficeBuilding,
    ShieldCheck,
    TriangleWarning,
    UserArrowRight,
    Users,
} from '@inflect/ui/components/ui/icons/glyphs';
import { useOrgContext, useOrgHref, useOrgPermissions } from '@/lib/org-context-provider';
import { editionAdmitsOrgPath } from '@/lib/edition/edition';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { cn } from '@inflect/ui/lib/cn';
import { OrgModuleSwitcher, orgModuleHref } from '@/components/modules/OrgModuleSwitcher';
import { heldGrantedModules, orgModuleOfPathname } from '@/lib/modules/gate';
import { useSidebarCollapsed } from './sidebar-collapse-context';
// PR-2 — port the org sidebar to the canonical Roadmap-12 nav
// primitives that the tenant sidebar already uses. The legacy
// `nav-link` CSS approach (an `<a>` + class string) loses the
// active-state band, hover gloss, and keyboard-focus polish the
// shared <NavItem> bakes in.
import { NavItem, type NavGlyph } from './nav-item';
import { NavSection } from './nav-section';

// ─── Nav configuration ───────────────────────────────────────────────
//
// Nav entries per Epic O-4 spec, in the order the spec lists them:
//   1. Portfolio Overview
//   2. All Tenants
//   3. Non-Performing Controls   ← drill-down
//   4. Critical Risks            ← drill-down
//   5. Overdue Evidence          ← drill-down
//   6. Members
//   7. Audit Log
// (The Settings entry was removed from the sidebar; the /settings
//  route itself is unchanged.)
//
// `requiresDrillDown` flags the three drill-down entries — they're
// hidden in the sidebar when the user lacks the permission (ORG_READER
// case). Server-side authorization remains the load-bearing gate; the
// hidden item is a UX cleanup, not a security control.

interface OrgNavItemDef {
    href: string;
    label: string;
    /** A lucide component or a local glyph — see the `NavGlyph` note on `NavItemProps.icon`. */
    icon: NavGlyph;
    requiresDrillDown?: boolean;
    requiresManageMembers?: boolean;
    requiresManageModules?: boolean;
}

interface OrgNavSectionDef {
    title?: string;
    items: OrgNavItemDef[];
}

export function useOrgNavSections(): OrgNavSectionDef[] {
    const orgHref = useOrgHref();
    const perms = useOrgPermissions();
    const t = useTranslations('org');
    // The product the organization runs (Infleqt Audit 1a): an audit firm's
    // console is its clients, people, settings and audit log, and its
    // workspaces are called clients.
    const edition = useOrgContext().edition ?? 'COMPLIANCE';
    const audit = edition === 'AUDIT';

    const sections: OrgNavSectionDef[] = [
        {
            // Roadmap-2 PR-3 — quiet eyebrow on the primary org
            // group (mirrors "Manage" below + "Govern" on the
            // tenant sidebar). Gives the org sidebar the same
            // visual hierarchy the tenant sidebar carries.
            title: audit ? t('nav.firm') : t('nav.portfolio'),
            items: [
                { href: orgHref('/'), label: audit ? t('nav.firmDashboard') : t('nav.portfolioOverview'), icon: GridIcon },
                { href: orgHref('/tenants'), label: audit ? t('nav.clients') : t('nav.allTenants'), icon: OfficeBuilding },
                {
                    href: orgHref('/controls'),
                    label: t('nav.nonPerformingControls'),
                    icon: ShieldCheck,
                    requiresDrillDown: true,
                },
                {
                    href: orgHref('/risks'),
                    label: t('nav.criticalRisks'),
                    icon: TriangleWarning,
                    requiresDrillDown: true,
                },
                {
                    href: orgHref('/evidence'),
                    label: t('nav.overdueEvidence'),
                    icon: FolderBookmark,
                    requiresDrillDown: true,
                },
                {
                    // #4851 — the page was reachable only from the
                    // dashboard widget's "View all", so removing that widget
                    // left it with no way in. Every member reads it.
                    href: orgHref('/initiatives'),
                    label: t('nav.initiatives'),
                    icon: MarketingTarget,
                },
            ],
        },
        {
            title: t('nav.manage'),
            items: [
                {
                    href: orgHref('/members'),
                    label: t('nav.members'),
                    icon: Users,
                    requiresManageMembers: true,
                },
                {
                    // Inflect Business P12.3a — the organization's modules,
                    // plans and each workspace's module switches. The page, the
                    // plans read and every write take `canManageModules`; an
                    // audit firm's console never lists it (the edition filter
                    // below).
                    href: orgHref('/modules'),
                    label: t('nav.modules'),
                    icon: Cube,
                    requiresManageModules: true,
                },
                {
                    href: orgHref('/audit'),
                    label: t('nav.auditLog'),
                    icon: FileContent,
                    // Epic B — immutable per-org privilege ledger.
                    // Same gate as Members: ORG_ADMIN can review who
                    // was added/removed/role-changed and when.
                    requiresManageMembers: true,
                },
                {
                    // #4557 — the organization's agent switches, in the Manage
                    // group. Shown to EVERY member (#4850): the page is open to
                    // anyone who can see the portfolio and shows a Reader the
                    // switches read-only, so hiding the item only hid a page
                    // they may read. The write gate is the route's.
                    href: orgHref('/settings'),
                    label: t('nav.settings'),
                    icon: Gear,
                },
            ],
        },
    ];

    // Defense-in-depth client filter — fail-closed. The edition is the
    // server's to refuse (edge, `getOrgCtx`, the org layout); this only stops
    // the menu offering what would be refused.
    return sections
        .map((section) => ({
            ...section,
            items: section.items.filter((item) => {
                if (item.requiresDrillDown && !perms.canDrillDown) return false;
                if (item.requiresManageMembers && !perms.canManageMembers) return false;
                if (item.requiresManageModules && !perms.canManageModules) return false;
                return editionAdmitsOrgPath(edition, item.href);
            }),
        }))
        .filter((section) => section.items.length > 0);
}

// PR-2 — `OrgNavItem` / `OrgNavSection` retired in favour of the
// canonical `<NavItem>` / `<NavSection>` primitives (used by the
// tenant sidebar). The shared primitives carry the Roadmap-12
// active-state band, the R13 brand-gradient glow + shimmer, the
// liquid hover sweep, and the keyboard-focus polish — none of
// which the legacy `nav-link` CSS class provided.

// ─── Sidebar content (shared between desktop sidebar + mobile drawer) ─

interface OrgSidebarContentProps {
    user: { name?: string | null };
    onLogout: () => void;
    onNavClick?: () => void;
    /** Desktop only — when provided, renders the collapse/expand toggle. */
    onToggleCollapse?: () => void;
}

export function OrgSidebarContent({ user, onLogout, onNavClick, onToggleCollapse }: OrgSidebarContentProps) {
    const pathname = usePathname();
    const org = useOrgContext();
    const productSections = useOrgNavSections();
    const collapsed = useSidebarCollapsed();
    const tOrg = useTranslations('org');
    const tModules = useTranslations('modules');
    // The org role by its label (#5309).
    const tOrgRoles = useTranslations('orgRoles');

    // On a granted module's organization page (P01.4) the sidebar is that
    // module's: its workspaces. The header's switcher is the way back.
    const here = orgModuleOfPathname(pathname);
    const inModule = here !== null && heldGrantedModules(org.modules).includes(here) ? here : null;
    const sections: OrgNavSectionDef[] = inModule
        ? [
              {
                  title: (tModules as unknown as (key: string) => string)(`names.${inModule}`),
                  items: [
                      {
                          href: orgModuleHref(org.orgSlug, inModule),
                          label: tModules('org.nav.workspaces'),
                          icon: OfficeBuilding,
                      },
                  ],
              },
          ]
        : productSections;

    return (
        <div className="flex flex-col h-full">
            {/* Org branding doubles as the module switcher (P01.4; the top
                bar switches workspace). When collapsed, the switcher would
                overflow the rail — show the org initial; expand to switch. */}
            <div className="p-3 border-b border-border-subtle">
                {collapsed ? (
                    <div className="flex items-center justify-center">
                        <div className="w-8 h-8 rounded-lg bg-bg-muted flex items-center justify-center flex-shrink-0 text-sm font-bold text-content-emphasis">
                            {(org.orgName ?? 'O').charAt(0).toUpperCase()}
                        </div>
                    </div>
                ) : (
                    <OrgModuleSwitcher />
                )}
            </div>

            {/* Nav */}
            <nav className="flex-1 p-2 overflow-y-auto" aria-label={tOrg('nav.ariaLabel')}>
                {sections.map((section, idx) => (
                    <NavSection
                        key={idx}
                        title={section.title}
                        isFirst={idx === 0}
                    >
                        {section.items.map((item) => {
                            // Active when the current path is exactly the item's href
                            // OR a sub-path. Special-case "/" so the overview tab
                            // doesn't light up for every other nav item.
                            const isOverview = item.href === `/org/${org.orgSlug}/`;
                            const active = isOverview
                                ? pathname === item.href.replace(/\/$/, '') ||
                                  pathname === item.href
                                : pathname.startsWith(item.href);
                            return (
                                <NavItem
                                    key={item.href}
                                    href={item.href}
                                    icon={item.icon}
                                    label={item.label}
                                    active={active}
                                    onClick={onNavClick}
                                    // A module's page never prefetches (P01.2).
                                    prefetch={inModule ? false : undefined}
                                />
                            );
                        })}
                    </NavSection>
                ))}
            </nav>

            {/* Collapse / expand toggle (desktop only). */}
            {onToggleCollapse && (
                <div className="mx-2 mb-2">
                    <button
                        type="button"
                        onClick={onToggleCollapse}
                        aria-label={collapsed ? tOrg('nav.expandSidebar') : tOrg('nav.collapseSidebar')}
                        aria-pressed={collapsed}
                        data-testid="sidebar-collapse-toggle"
                        className={cn(
                            'flex w-full items-center rounded-lg border border-border-subtle bg-bg-default px-3 py-2 text-xs text-content-muted transition-colors hover:bg-bg-muted hover:text-content-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                            collapsed ? 'justify-center' : 'gap-tight',
                        )}
                    >
                        {/* ONE glyph for both states, matching the tenant sidebar.
                            Direction is not carried by the icon — it is
                            `aria-hidden`; the button's `aria-label`
                            (expand/collapse) and `aria-pressed` carry the state
                            for assistive tech. One glyph keeps this in step
                            with the sibling surface. */}
                        <Menu3 className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {!collapsed && <span className="flex-1 text-left">{tOrg('nav.collapse')}</span>}
                    </button>
                </div>
            )}

            {/* User. The theme toggle was removed in step with
                SidebarNav; theme is still toggleable from the
                command palette. Collapsed: identity text drops, sign-out
                becomes an icon button. */}
            <div className="p-3 border-t border-border-subtle">
                {!collapsed && (
                    <div className="mb-2 min-w-0">
                        <p className="text-xs font-medium text-content-default truncate">{user.name}</p>
                        <p className="text-xs text-content-muted truncate">{org.orgName}</p>
                        {/* GAP-CI-77: see SidebarNav for the same fix
                            rationale — brand orange on cream is below AA for
                            small text. */}
                        <p className="text-xs text-content-muted">
                            {orgRoleLabel(tOrgRoles, org.edition ?? 'COMPLIANCE', org.role)}
                        </p>
                    </div>
                )}
                {collapsed ? (
                    <Tooltip content={tOrg('common.signOut')} side="right">
                        <button
                            type="button"
                            onClick={onLogout}
                            aria-label={tOrg('common.signOut')}
                            data-testid="org-nav-logout"
                            className="icon-btn icon-btn-sm mx-auto flex"
                        >
                            <UserArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                    </Tooltip>
                ) : (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={onLogout}
                        className="w-full text-xs"
                        data-testid="org-nav-logout"
                    >
                        <UserArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                        {tOrg('common.signOut')}
                    </Button>
                )}
            </div>
        </div>
    );
}
