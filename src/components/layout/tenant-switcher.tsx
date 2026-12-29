'use client';

/**
 * Roadmap-14 PR-4 — `<TenantSwitcher>` — replaces the passive
 * `<TenantIdentityPill>` in the top-bar's right slot.
 *
 * The pre-R14 pill was a `<Link>` to `/tenants` (the post-sign-in
 * picker). Functional, but two clicks + a page navigation for a
 * verb the user runs constantly: "show me a different workspace".
 * R14-PR4 makes the verb inline — the trigger pill stays in place,
 * a click opens a popover listing every tenant the user belongs to,
 * the active one is marked, and the choice is one keystroke away.
 *
 * Data: memberships read from the NextAuth session JWT
 * (`session.user.memberships`), shape `{ slug, role, tenantId }`.
 * Lazy: no fetch on first paint; the data is already in the JWT
 * cookie by the time the switcher mounts. The JWT list is capped at
 * `MAX_JWT_MEMBERSHIPS` (auth.ts) so the cookie stays bounded — for
 * the rare user above the cap the switcher shows the capped subset,
 * and the "Manage workspaces" link routes to the `/tenants` picker,
 * which queries the COMPLETE list server-side.
 *
 * Visual: same pill geometry as the R2 `TenantIdentityPill` (small
 * radius, brand-subtle avatar, content-muted text → emphasis on
 * hover) plus a chevron-down to advertise the popover. The eye
 * reads "this is the same surface, now it does more."
 *
 * What this component does NOT do:
 *
 *   • Show tenant DISPLAY NAMES. The JWT only carries slugs (the
 *     `/tenants` picker page has the same limitation). Names would
 *     require a new API surface; out of scope for PR-4.
 *
 *   • Carry the organization chrome's pill. That is
 *     `<OrgWorkspaceSwitcher>`, which draws the same rows from
 *     `<WorkspaceSwitchList>` below.
 *
 *   • Live-search through memberships. The membership list is
 *     bounded by the JWT cap (`MAX_JWT_MEMBERSHIPS`); rendering all
 *     items + scroll is faster than a search-by-typing flow at
 *     that scale. The shared `<Combobox>` primitive auto-virtualizes
 *     past 50 items if a user ever exceeds — but PR-4 keeps the
 *     simpler list rendering for clarity.
 */

import { useCallback, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Check, ChevronsUpDown } from 'lucide-react';

import { Popover } from '@/components/ui/popover';
import { InitialsAvatar } from '@/components/ui/initials-avatar';
import { orgRoleLabel, tenantRoleLabel } from '@/lib/edition/roles';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { NAV_BAR_SLOT_PRESS } from './nav-bar';
import { HIT_AREA_CLASS } from '@/components/ui/hit-area';

// ─── The list ────────────────────────────────────────────────────────
//
// One list for the three places that offer it: this pill, the organization
// pill (`<OrgWorkspaceSwitcher>`) and, on a phone, the account menu. Both
// pills are hidden below `sm`, so without the account menu's copy a phone had
// no way to change workspace or reach an organization.
//
// Render it inside a `<Popover.Menu>`. Each section is a named
// `role="group"`, because a menu may own only items, groups and separators.
// The session carries only slugs, so a row shows its slug, and the current
// organization's name where the caller knows it.

export interface WorkspaceMembership {
    slug: string;
    role: string;
    tenantId: string;
    /** The workspace's edition when it is not the whole product: its roles carry the firm's names (1c). */
    edition?: 'AUDIT';
}

export interface OrganizationMembership {
    slug: string;
    role: string;
    organizationId: string;
    edition?: 'AUDIT';
}

/** Where the person is now. `name` is an organization's display name. */
export type ActiveContext =
    | { kind: 'tenant'; slug: string }
    | { kind: 'org'; slug: string; name?: string };

export interface WorkspaceSwitchListProps {
    memberships: WorkspaceMembership[];
    orgMemberships: OrganizationMembership[];
    /** Null while the route has not said where the person is: no row is marked. */
    active: ActiveContext | null;
    /** Close the menu the list is in. */
    onNavigate: () => void;
    /** Row test ids: `<org>-<slug>`, `<workspace>-<slug>` and `manage`. */
    testIds: { org: string; workspace: string; manage: string };
}

const MENU_ROW_CLASS =
    'flex w-full pointer-coarse:min-h-11 cursor-pointer select-none items-center justify-between gap-default rounded-md px-2.5 py-1.5 text-left text-sm text-content-default transition-colors duration-100 ease-out hover:bg-bg-muted hover:text-content-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]';

const MENU_ROW_ACTIVE_CLASS = 'bg-bg-subtle text-content-emphasis';

const HEADING_CLASS = 'px-2.5 pt-1.5 pb-1 text-xs font-semibold uppercase tracking-widest text-content-subtle';

function SwitchRow({
    href,
    slug,
    label,
    roleLabel,
    isActive,
    onNavigate,
    testId,
}: {
    href: string;
    slug: string;
    label: string;
    roleLabel: string;
    isActive: boolean;
    onNavigate: () => void;
    testId: string;
}) {
    return (
        <Link
            href={href}
            onClick={onNavigate}
            role="menuitem"
            aria-current={isActive ? 'page' : undefined}
            data-testid={testId}
            className={`${MENU_ROW_CLASS} ${isActive ? MENU_ROW_ACTIVE_CLASS : ''}`}
        >
            <span className="flex items-center gap-compact min-w-0">
                <InitialsAvatar value={slug} mode="slug" />
                <span className="flex flex-col min-w-0">
                    <span className="break-words text-content-emphasis">{label}</span>
                    <span className="break-words text-xs text-content-subtle">{roleLabel}</span>
                </span>
            </span>
            {isActive && (
                <Check className="h-4 w-4 flex-shrink-0 text-[var(--brand-default)]" aria-hidden="true" />
            )}
        </Link>
    );
}

export function WorkspaceSwitchList({
    memberships,
    orgMemberships,
    active,
    onNavigate,
    testIds,
}: WorkspaceSwitchListProps) {
    const tList = useTranslations('common.ui');
    // Roles as words (#4842). A role this build has no word for is shown as stored.
    const tOrgRoles = useTranslations('orgRoles');
    const tRoles = useTranslations('roles');
    const id = useId();

    return (
        <>
            {/* On an organization page the section says so when it is empty; on a
                workspace page a person with no organization sees no section. */}
            {(orgMemberships.length > 0 || active?.kind === 'org') && (
                <>
                    <div role="group" aria-labelledby={`${id}-orgs`}>
                        <p id={`${id}-orgs`} className={HEADING_CLASS}>
                            {tList('switcherOrganizations')}
                        </p>
                        {orgMemberships.length === 0 ? (
                            <p className="px-2.5 py-3 text-xs text-content-muted">{tList('switcherNoOrganizations')}</p>
                        ) : (
                            orgMemberships.map((o) => {
                                const isActive = active?.kind === 'org' && active.slug === o.slug;
                                return (
                                    <SwitchRow
                                        key={o.slug}
                                        href={`/org/${o.slug}`}
                                        slug={o.slug}
                                        label={isActive && active.name ? active.name : o.slug}
                                        roleLabel={orgRoleLabel(tOrgRoles, o.edition ?? 'COMPLIANCE', o.role)}
                                        isActive={isActive}
                                        onNavigate={onNavigate}
                                        testId={`${testIds.org}-${o.slug}`}
                                    />
                                );
                            })
                        )}
                    </div>
                    <Popover.Separator />
                </>
            )}

            <div role="group" aria-labelledby={`${id}-workspaces`}>
                <p id={`${id}-workspaces`} className={HEADING_CLASS}>
                    {tList('switcherWorkspaces')}
                </p>
                {memberships.length === 0 ? (
                    <p className="px-2.5 py-3 text-xs text-content-muted">{tList('switcherNoWorkspaces')}</p>
                ) : (
                    memberships.map((m) => (
                        <SwitchRow
                            key={m.slug}
                            href={`/t/${m.slug}/dashboard`}
                            slug={m.slug}
                            label={m.slug}
                            roleLabel={tenantRoleLabel(tRoles, m.edition ?? 'COMPLIANCE', m.role)}
                            isActive={active?.kind === 'tenant' && active.slug === m.slug}
                            onNavigate={onNavigate}
                            testId={`${testIds.workspace}-${m.slug}`}
                        />
                    ))
                )}
            </div>

            <Popover.Separator />

            {/* The session's list is capped (`MAX_JWT_MEMBERSHIPS`); the picker
                reads the complete one from the database. */}
            <Link
                href="/tenants"
                onClick={onNavigate}
                role="menuitem"
                data-testid={testIds.manage}
                className={MENU_ROW_CLASS}
            >
                <span className="text-content-muted">{tList('switcherManageWorkspaces')}</span>
            </Link>
        </>
    );
}

// ─── The pill ────────────────────────────────────────────────────────

export interface TenantSwitcherProps {
    /**
     * Memberships threaded from the server-side layout (via
     * `<AppShell>` → `<TopChrome>` → here). Replaces the original
     * R14-PR4 `useSession()` call that violated the project's
     * no-SessionProvider convention.
     */
    memberships: WorkspaceMembership[];
    /**
     * Optional. When provided + non-empty, the popover renders a
     * second section labelled "Organizations" above the workspaces
     * list. Each row links to `/org/{slug}`. The trigger pill stays
     * tenant-named (the active context is always a tenant on a
     * tenant-scoped page); B7 will revisit when the layout
     * redesign introduces a dedicated org-context affordance.
     */
    orgMemberships?: OrganizationMembership[];
}

// ─── Recipe (extracted so PR-11 can compose the unified slot recipe) ──

/**
 * Pill recipe — preserves the R2 `<TenantIdentityPill>` shape so
 * the visual continuity is unbroken. The chevron is the only
 * visible difference between the R2 pill and the R14 switcher.
 */
const SWITCHER_PILL_CLASS =
    // R14-PR12 — `hidden sm:inline-flex` hides the workspace
    // switcher on the narrowest viewports (mobile portrait).
    // The unified chrome puts a lot of slots in the right-hand
    // region; on a 375px iPhone SE viewport the switcher would
    // crowd the bell + avatar. On those viewports the account
    // menu carries the same list (`TopChrome`).
    // Height matches the org-mode pill (<OrgWorkspaceSwitcher>): `py-1`
    // padding rather than a fixed `h-[22px]`, so the tenant + org switchers
    // are the same height across both shells.
    `relative hidden sm:inline-flex items-center gap-tight rounded-full border border-border-subtle bg-bg-default px-3 py-1 text-xs font-medium text-content-muted transition-colors hover:bg-bg-muted/50 hover:text-content-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${NAV_BAR_SLOT_PRESS} ${HIT_AREA_CLASS}`;

export function TenantSwitcher({
    memberships,
    orgMemberships,
}: TenantSwitcherProps) {
    const t = useTranslations('common.ui');
    const { tenantName, tenantSlug } = useTenantContext();
    const [open, setOpen] = useState(false);
    const close = useCallback(() => setOpen(false), []);

    return (
        <Popover
            openPopover={open}
            setOpenPopover={setOpen}
            align="end"
            side="bottom"
            sideOffset={6}
            popoverContentClassName="w-[240px] p-1"
            content={
                <Popover.Menu aria-label={t('switchContext')}>
                    <WorkspaceSwitchList
                        memberships={memberships}
                        orgMemberships={orgMemberships ?? []}
                        active={{ kind: 'tenant', slug: tenantSlug }}
                        onNavigate={close}
                        testIds={{
                            org: 'tenant-switcher-org',
                            workspace: 'tenant-switcher-row',
                            manage: 'tenant-switcher-manage',
                        }}
                    />
                </Popover.Menu>
            }
        >
            <button
                type="button"
                className={SWITCHER_PILL_CLASS}
                // 2.5.3: the visible text is the avatar initials FOLLOWED BY
                // the tenant name, so a label carrying only the name omits
                // what the reader sees first. `getInitials` is the same
                // function `InitialsAvatar` renders with, so the two cannot
                // drift apart into a name that merely looks right.
                // SECOND ATTEMPT. Interpolating the initials was not enough:
                // the avatar and the name are ADJACENT text nodes with no
                // whitespace between them, so axe's visible text curates to
                // "acacme corp" while any label written with a separator reads
                // "ac acme corp", and `acc.includes(visible)` fails on the
                // missing space. Reconstructing the exact concatenation would
                // hold only until somebody put a space in the markup.
                //
                // The name therefore comes from the content, which satisfies
                // the comparison by construction. Nothing a reader needs is
                // lost: `aria-haspopup="menu"` and `aria-expanded` already say
                // it opens a menu, and the current workspace is what a
                // switcher's name SHOULD be.
                aria-expanded={open}
                aria-haspopup="menu"
                data-testid="top-chrome-tenant-switcher"
            >
                <InitialsAvatar value={tenantSlug} mode="slug" />
                <span className="max-w-trunc-tight truncate">{tenantName}</span>
                <ChevronsUpDown
                    className="h-3 w-3 flex-shrink-0 text-content-subtle"
                    aria-hidden="true"
                />
            </button>
        </Popover>
    );
}
