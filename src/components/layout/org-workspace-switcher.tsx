'use client';

/**
 * PR-2 — `<OrgWorkspaceSwitcher>` — context-switching control for
 * org pages.
 *
 * The tenant variant of the chrome already mounts
 * `<TenantSwitcher>` (a popover surfacing every workspace + every
 * organization the user belongs to). The org variant historically
 * mounted the PASSIVE `<OrgIdentityPill>` — a non-interactive
 * `<Link>` to `/tenants` (the unified picker page). That made
 * switching org → tenant a two-click navigation (click pill, then
 * pick destination) while switching tenant → org was a one-click
 * popover selection from inside the tenant chrome. The asymmetry
 * was visible and frustrating.
 *
 * This component restores symmetry. It mirrors `<TenantSwitcher>`
 * structurally:
 *
 *   • Same `<Popover>` shell + `<Popover.Menu>` interior
 *   • Same rows: both render `<WorkspaceSwitchList>`
 *
 * The only difference is the **active context** the trigger pill
 * shows: an org page surfaces the active org, while a tenant page
 * surfaces the active tenant. Both can switch to either context
 * with one click.
 *
 * No reads of `useTenantContext` — that hook is undefined on org
 * pages. The active org comes from `useOrgContext()`; tenants in
 * the popover are link targets only.
 */

import { useCallback, useState } from 'react';
import { ChevronsUpDown } from 'lucide-react';

import { Popover } from '@/components/ui/popover';
import { InitialsAvatar } from '@/components/ui/initials-avatar';
import { useOrgContext } from '@/lib/org-context-provider';
import { NAV_BAR_SLOT_PRESS } from './nav-bar';
import {
    WorkspaceSwitchList,
    type OrganizationMembership,
    type WorkspaceMembership,
} from './tenant-switcher';
import { HIT_AREA_CLASS } from '@/components/ui/hit-area';

import { useTranslations } from 'next-intl';
export interface OrgWorkspaceSwitcherProps {
    /**
     * Tenant memberships the popover surfaces under "Workspaces".
     * Threaded from `AppShell → TopChrome → here` (same path
     * `<TenantSwitcher>` uses).
     */
    memberships: WorkspaceMembership[];
    /**
     * Org memberships under "Organizations". The active org is
     * highlighted; clicking any other org switches the route.
     */
    orgMemberships: OrganizationMembership[];
}

// ─── Recipe — kept in lockstep with TenantSwitcher ───────────────

const SWITCHER_PILL_CLASS = `relative hidden sm:inline-flex items-center gap-tight rounded-full border border-border-subtle bg-bg-default px-3 py-1 text-xs font-medium text-content-muted transition-colors hover:bg-bg-muted/50 hover:text-content-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${NAV_BAR_SLOT_PRESS} ${HIT_AREA_CLASS}`;

export function OrgWorkspaceSwitcher({
    memberships,
    orgMemberships,
}: OrgWorkspaceSwitcherProps) {
    const t = useTranslations('common.ui');
    const { orgName, orgSlug } = useOrgContext();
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
                        orgMemberships={orgMemberships}
                        active={{ kind: 'org', slug: orgSlug, name: orgName }}
                        onNavigate={close}
                        testIds={{
                            org: 'org-workspace-switcher-org',
                            workspace: 'org-workspace-switcher-tenant',
                            manage: 'org-workspace-switcher-manage',
                        }}
                    />
                </Popover.Menu>
            }
        >
            <button
                type="button"
                className={SWITCHER_PILL_CLASS}
                aria-label={t('currentOrganization', { name: orgName })}
                aria-expanded={open}
                aria-haspopup="menu"
                data-testid="top-chrome-org-switcher"
            >
                <InitialsAvatar value={orgSlug} mode="slug" />
                <span className="max-w-trunc-tight truncate">{orgName}</span>
                <ChevronsUpDown
                    className="h-3 w-3 flex-shrink-0 text-content-subtle"
                    aria-hidden="true"
                />
            </button>
        </Popover>
    );
}
