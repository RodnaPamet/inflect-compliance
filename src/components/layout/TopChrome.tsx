'use client';

/**
 * TopChrome — Roadmap-2 PR-2 (PR-11 simplification, R14-PR1
 * primitive extraction).
 *
 * Thin consumer of the `<NavBar>` primitive. Reads page-scoped
 * data via two contexts and fills the structural slots:
 *
 *   • Left slot   — breadcrumbs (from `useCurrentBreadcrumbs`).
 *     R14-PR3 adds the brand mark before breadcrumbs.
 *     R14-PR9 adds the env badge between brand + breadcrumbs.
 *
 *   • Centre slot — empty.
 *     R14-PR6 originally filled this with the `<SearchAnchor>`
 *     pill; the searchbar-kill sweep retired it. The ⌘K palette
 *     stays globally accessible via the keyboard shortcut that
 *     `<CommandPaletteProvider>` registers. A phone has no keyboard,
 *     so below md the host puts a search icon in the right slot
 *     through `actions` (#5821) — beside the assistant icon (#5813).
 *
 *   • Right slot  — context identity pill (tenant or org name).
 *     R14-PR4 replaces this with the workspace switcher.
 *     R14-PR5 adds the user menu.
 *     R14-PR7 adds the notifications bell.
 *
 * The chrome is mounted once by `<AppShell>` and routes through
 * the variant-specific identity context. R14-PR4 evolved the
 * tenant variant from the passive R2 identity pill to a
 * `<TenantSwitcher>` popover; the org variant continues to mount
 * the passive `<OrgIdentityPill>` until a future PR extends. Each
 * affordance calls its own context hook (`useTenantContext` /
 * `useOrgContext`) unconditionally and never throws — AppShell's
 * `variant` prop picks the right one for the route.
 *
 * Mobile (<md): the chrome is hidden — the pre-existing mobile top
 * bar inside `<AppShell>` continues to handle nav-toggle + theme.
 * R14-PR12 unifies the two; until then the mobile bar is the
 * authoritative mobile surface.
 */
import type { ReactNode } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Popover } from '@/components/ui/popover';
import { ChartActivity2, CircleQuestion, CircleUser, LifeRing, ShieldCheck, ShieldKeyhole, UserArrowRight } from '@inflect/ui/components/ui/icons/glyphs';
import { Breadcrumbs } from '@/components/ui/breadcrumbs';
import { useMediaQuery } from '@/components/ui/hooks';
import { useCurrentBreadcrumbs } from './breadcrumbs-store';
// PR-2 — OrgIdentityPill retired in favour of OrgWorkspaceSwitcher
// (interactive popover); the passive pill stays exported from
// `./IdentityPill` for any other consumer that imports it directly
// but TopChrome no longer mounts it. Comment kept for grep-ability.
import { TenantSwitcher } from './tenant-switcher';
import { OrgWorkspaceSwitcher } from './org-workspace-switcher';
import { WorkspaceSwitchList, type ActiveContext } from './tenant-switcher';
import { UserMenu, USER_MENU_ROW_CLASS } from './user-menu';
import { NotificationsBell } from './notifications-bell';
import { EnvironmentBadge } from './environment-badge';
import type { AppShellVariant } from './AppShell';
import { NavBar, NavBarBrand, NavBarMobileMenu } from './nav-bar';

interface TopChromeProps {
    /**
     * The product's wordmark glyph and the brand link's accessible name,
     * supplied by the host. Absent, the bar is Inflect Compliance's (`IC`,
     * `nav.brandHomeNamed`). A host running another product passes its own,
     * so this shared file names no second product.
     */
    brand?: { initials: string; ariaLabel: string };
    /**
     * Where the account menu's Help row goes, supplied by the host. Absent,
     * the menu has no Help row. Infleqt Audit passes its guides (5b); the
     * address is the host's, so this shared file names no help site.
     */
    helpHref?: string;
    /** Where the menu's Contact support row goes, supplied by the host too. Absent, there is no such row. */
    supportHref?: string;
    /** Where the menu's Service status row goes: a page of its own, elsewhere. Absent, there is no such row. */
    statusHref?: string;
    /**
     * Sign-out, handed down rather than imported. T08 (#3003) took `signOut`
     * out of `<UserMenu>` so a vendoring product does not inherit a
     * next-auth dependency from a menu component; the chrome supplies the row,
     * and the shell — which already owns the auth call — supplies the action.
     */
    onLogout: () => void | Promise<void>;
    variant: AppShellVariant;
    /**
     * R14-PR12 — handler for the mobile-only menu button. Opens
     * the sidebar drawer. AppShell owns the drawer-open state and
     * passes the setter through.
     */
    onMobileMenuClick: () => void;
    /**
     * Icon buttons the HOST puts in the right slot, before the bell — on a
     * phone, the command-palette search and the assistant (#5813, #5821).
     *
     * A slot rather than imports because this file is shared UI recorded
     * GENERIC (`docs/_status/ui-core-classification.json`): the palette and
     * the assistant are product modules, and importing them here would make
     * the chrome carry a product. The tenant and org layouts supply the
     * nodes; each button owns its own gating and breakpoint.
     */
    actions?: ReactNode;
    /**
     * R14-hotfix — user data threaded from the server-side layout
     * (`session.user`). Replaces the `useSession()` calls that
     * R14-PR4 + PR-5 introduced (which violated the project's
     * no-SessionProvider convention).
     */
    user: {
        name?: string | null;
        email?: string | null;
        /** Profile-photo URL (OAuth image or the avatar serve route)
         *  — threaded into the user-menu avatar. Avatar roadmap P4. */
        image?: string | null;
        memberships?: Array<{
            slug: string;
            role: string;
            tenantId: string;
            /** The workspace's edition when it is not the whole product (Infleqt Audit 1c labels). */
            edition?: 'AUDIT';
        }>;
        /**
         * B4 — organization memberships threaded into the workspace
         * picker. When the user belongs to one or more orgs, the
         * switcher popover renders an "Organizations" section above
         * the workspaces list. Optional so callers in pre-B4 stacks
         * don't need to thread it.
         */
        orgMemberships?: Array<{
            slug: string;
            role: string;
            organizationId: string;
            edition?: 'AUDIT';
        }>;
    };
}

/**
 * Sticky top chrome. Hidden on mobile to preserve vertical space —
 * the existing mobile top bar in `<AppShell>` is a load-bearing
 * surface there.
 *
 * R14-PR3 adds the animated brand mark before breadcrumbs in the
 * left slot. The mark's destination href is computed from the
 * variant + URL params: tenant → `/t/<slug>/dashboard`,
 * org → `/org/<slug>` (org root).
 */
export function TopChrome({ variant, user, onMobileMenuClick, onLogout, actions, brand, helpHref, supportHref, statusHref }: TopChromeProps) {
    const t = useTranslations('nav');
    const tSecurity = useTranslations('account.security');
    const tProfile = useTranslations('account.profile');
    const breadcrumbs = useCurrentBreadcrumbs();
    const params = useParams();
    // Below `sm` both switch pills are hidden, so the account menu lists the
    // organizations and workspaces there. `isMobile` is that same width.
    const { isMobile } = useMediaQuery();
    // R14-PR4 — tenant variant mounts <TenantSwitcher> (popover).
    // PR-2 — org variant now mounts <OrgWorkspaceSwitcher> — same
    // popover-driven UX with the active context surfaced on the
    // trigger. Pre-PR-2 the org variant only had a passive
    // identity pill linking to `/tenants`, which made org → tenant
    // switching a two-click navigation while tenant → org was
    // one-click. Switcher parity restores symmetric context-
    // switching.
    const renderIdentity = () =>
        variant === 'org' ? (
            <OrgWorkspaceSwitcher
                memberships={user.memberships ?? []}
                orgMemberships={user.orgMemberships ?? []}
            />
        ) : (
            <TenantSwitcher
                memberships={user.memberships ?? []}
                orgMemberships={user.orgMemberships ?? []}
            />
        );

    const activeContext: ActiveContext | null =
        variant === 'org'
            ? typeof params?.orgSlug === 'string'
                ? { kind: 'org', slug: params.orgSlug }
                : null
            : typeof params?.tenantSlug === 'string'
              ? { kind: 'tenant', slug: params.tenantSlug }
              : null;

    // The brand mark's destination is the current variant's root.
    // Tenant pages: dashboard is the canonical landing surface.
    // Org pages: the org's root index (no `/dashboard` route).
    // Fallback to `/` if params haven't resolved yet — first paint
    // in App Router can run before `useParams()` populates.
    const brandHref =
        variant === 'org'
            ? params?.orgSlug
                ? `/org/${params.orgSlug}`
                : '/'
            : params?.tenantSlug
              ? `/t/${params.tenantSlug}/dashboard`
              : '/';

    // MFA enrolment is per tenant (`UserMfaEnrollment` is keyed on user AND
    // tenant), so the row exists only where there is a tenant to enrol in.
    // The org variant has none, and `/account/security` above is tenant-less.
    const mfaHref =
        variant !== 'org' && typeof params?.tenantSlug === 'string'
            ? `/t/${params.tenantSlug}/security/mfa`
            : null;

    return (
        <NavBar
            left={
                <>
                    <NavBarMobileMenu
                        onClick={onMobileMenuClick}
                        ariaLabel={
                            variant === 'org'
                                ? t('openOrgNavigationMenu')
                                : t('openNavigationMenu')
                        }
                        dataTestId={
                            variant === 'org' ? 'org-nav-toggle' : 'nav-toggle'
                        }
                    />
                    <NavBarBrand href={brandHref} initials={brand?.initials ?? 'IC'} ariaLabel={brand?.ariaLabel} />
                    <EnvironmentBadge />
                    {/* Breadcrumbs hidden below md — the brand mark
                        + env badge + hamburger already crowd the
                        left slot on small viewports. Mobile users
                        navigate via the drawer + the brand-mark
                        click. */}
                    <span className="hidden md:inline-flex items-center">
                        {breadcrumbs.length > 0 ? (
                            <Breadcrumbs
                                items={breadcrumbs}
                                data-testid="top-chrome-breadcrumbs"
                            />
                        ) : (
                            // No breadcrumbs pushed yet — empty sentinel
                            // for layout stability so the chrome's
                            // height doesn't jump when a page resolves
                            // its breadcrumbs after first paint.
                            <span className="sr-only">{t('noBreadcrumbs')}</span>
                        )}
                    </span>
                </>
            }
            right={
                <>
                    {renderIdentity()}
                    {actions}
                    <NotificationsBell />
                    <UserMenu
                        displayName={user.name ?? null}
                        displayEmail={user.email ?? null}
                        displayImage={user.image ?? null}
                        // T08 (#3003) — the two rows that named this product.
                        // `UserMenu` keeps the identity header and the theme
                        // and language rows, which are built from shared
                        // primitives and name nothing; these two did, so they
                        // live with the product that owns the route and the
                        // auth library.
                        items={({ close }) => (
                            <>
                                {isMobile ? (
                                    <>
                                        <WorkspaceSwitchList
                                            memberships={user.memberships ?? []}
                                            orgMemberships={user.orgMemberships ?? []}
                                            active={activeContext}
                                            onNavigate={close}
                                            testIds={{
                                                org: 'user-menu-org',
                                                workspace: 'user-menu-workspace',
                                                manage: 'user-menu-manage-workspaces',
                                            }}
                                        />
                                        <Popover.Separator />
                                    </>
                                ) : null}
                                {/* The only way to change your name or photo.
                                    Tenant-less, like the security row, so it
                                    shows in both chromes. */}
                                <Link
                                    href="/account/profile"
                                    role="menuitem"
                                    id="user-menu-profile"
                                    onClick={close}
                                    className={USER_MENU_ROW_CLASS}
                                >
                                    <CircleUser
                                        className="h-4 w-4 flex-shrink-0"
                                        aria-hidden="true"
                                    />
                                    <span>{tProfile('profileTitle')}</span>
                                </Link>
                                <Link
                                    href="/account/security"
                                    role="menuitem"
                                    data-testid="user-menu-account-security"
                                    onClick={close}
                                    className={USER_MENU_ROW_CLASS}
                                >
                                    <ShieldCheck
                                        className="h-4 w-4 flex-shrink-0"
                                        aria-hidden="true"
                                    />
                                    <span>{tSecurity('securityTitle')}</span>
                                </Link>
                                {mfaHref ? (
                                    <Link
                                        href={mfaHref}
                                        role="menuitem"
                                        id="user-menu-mfa"
                                        onClick={close}
                                        className={USER_MENU_ROW_CLASS}
                                    >
                                        <ShieldKeyhole
                                            className="h-4 w-4 flex-shrink-0"
                                            aria-hidden="true"
                                        />
                                        <span>{t('multiFactorAuth')}</span>
                                    </Link>
                                ) : null}
                                {helpHref ? (
                                    <a
                                        href={helpHref}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        role="menuitem"
                                        id="user-menu-help"
                                        onClick={close}
                                        className={USER_MENU_ROW_CLASS}
                                    >
                                        <CircleQuestion
                                            className="h-4 w-4 flex-shrink-0"
                                            aria-hidden="true"
                                        />
                                        <span>{t('help')}</span>
                                    </a>
                                ) : null}
                                {supportHref ? (
                                    <a
                                        href={supportHref}
                                        role="menuitem"
                                        id="user-menu-support"
                                        onClick={close}
                                        className={USER_MENU_ROW_CLASS}
                                    >
                                        <LifeRing
                                            className="h-4 w-4 flex-shrink-0"
                                            aria-hidden="true"
                                        />
                                        <span>{t('contactSupport')}</span>
                                    </a>
                                ) : null}
                                {statusHref ? (
                                    <a
                                        href={statusHref}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        role="menuitem"
                                        id="user-menu-status"
                                        onClick={close}
                                        className={USER_MENU_ROW_CLASS}
                                    >
                                        <ChartActivity2
                                            className="h-4 w-4 flex-shrink-0"
                                            aria-hidden="true"
                                        />
                                        <span>{t('serviceStatus')}</span>
                                    </a>
                                ) : null}
                                <Popover.Separator />
                                <button
                                    type="button"
                                    onClick={() => {
                                        close();
                                        void onLogout();
                                    }}
                                    role="menuitem"
                                    data-testid="user-menu-sign-out"
                                    className={USER_MENU_ROW_CLASS}
                                >
                                    <UserArrowRight
                                        className="h-4 w-4 flex-shrink-0"
                                        aria-hidden="true"
                                    />
                                    <span>{t('signOut')}</span>
                                </button>
                            </>
                        )}
                    />
                </>
            }
        />
    );
}
