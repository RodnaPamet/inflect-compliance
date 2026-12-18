'use client';

/**
 * The organization sidebar's header: its identity, and the module switcher
 * (Inflect Business P01.4).
 *
 * It replaced the header's workspace switcher, which duplicated the top bar's
 * (`org-workspace-switcher.tsx`, the one place an organization page switches
 * workspace). An organization that holds a granted module (CRM, ERP) gets a
 * menu here: its own product's portfolio (`/org/<slug>`) and one entry per
 * module it holds, each opening that module's organization page
 * (`/org/<slug>/<root>`), which lists the workspaces using it. An
 * organization holding no module sees its name and nothing to open.
 *
 * Which modules the organization holds comes from its context
 * (`OrgContextValue.modules`, read on the server by `org-modules.server.ts`).
 * This file loads no manifest: the organization sidebar ships in every
 * route's first load (`AppShell`), and the answer is almost always "none".
 * A module entry never prefetches, as in a workspace's switcher.
 */
import { useCallback, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Check, ChevronsUpDown } from 'lucide-react';
import {
    BadgeCheck,
    CircleUser,
    InvoiceDollar,
    ShieldCheck,
    SquareCheck,
} from '@inflect/ui/components/ui/icons/glyphs';
import type { NavGlyph } from '@/components/layout/nav-item';
import { Popover } from '@/components/ui/popover';
import { formatInitials } from '@/lib/format-initials';
import { brandNameFor } from '@/lib/edition/brand';
import { useOrgContext } from '@/lib/org-context-provider';
import {
    GRANTED_MODULE_ROOTS,
    heldGrantedModules,
    orgModuleOfPathname,
    type GrantedModuleId,
    type GrantedModuleRoot,
} from '@/lib/modules/gate';

const MODULE_GLYPH: Record<GrantedModuleId, NavGlyph> = { CRM: CircleUser, ERP: InvoiceDollar, PM: SquareCheck };

const ROOT_OF = Object.fromEntries(
    (Object.keys(GRANTED_MODULE_ROOTS) as GrantedModuleRoot[]).map((root) => [GRANTED_MODULE_ROOTS[root], root]),
) as Record<GrantedModuleId, GrantedModuleRoot>;

/** The organization page a module opens on. */
export function orgModuleHref(orgSlug: string, module: GrantedModuleId): string {
    return `/org/${orgSlug}/${ROOT_OF[module]}`;
}

// Mirrors Popover.Item's look while rendering a real <Link>, so middle-click
// and keyboard navigation behave as links do.
const ROW_CLASS =
    'flex w-full cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm text-content-default ' +
    'transition-colors duration-100 ease-out hover:bg-bg-muted hover:text-content-emphasis ' +
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const ROW_SELECTED_CLASS = 'bg-bg-subtle text-content-emphasis';

export function OrgModuleSwitcher() {
    const org = useOrgContext();
    const pathname = usePathname() ?? '';
    const t = useTranslations('modules');
    const tOrg = useTranslations('org');
    const [open, setOpen] = useState(false);
    const close = useCallback(() => setOpen(false), []);

    const held = heldGrantedModules(org.modules);
    const here = orgModuleOfPathname(pathname);
    const activeModule = here !== null && held.includes(here) ? here : null;

    const label = t as unknown as (key: string) => string;
    const moduleName = (m: GrantedModuleId) => label(`names.${m}`);
    const audit = org.edition === 'AUDIT';
    const productName = audit ? brandNameFor('AUDIT') : t('names.GRC');
    const tagline = activeModule ? moduleName(activeModule) : tOrg('switcher.portfolioTagline');
    // A neutral '?' when the name is blank, so the avatar never looks broken.
    const avatarInitials = formatInitials(org.orgName) || '?';

    const identity = (
        <>
            <div
                className="w-8 h-8 rounded-lg bg-gradient-to-br from-[var(--brand-emphasis)] to-[var(--brand-default)] flex items-center justify-center flex-shrink-0"
                aria-hidden="true"
            >
                <span className="text-content-inverted text-sm font-bold" data-testid="org-switcher-avatar-initials">
                    {avatarInitials}
                </span>
            </div>
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-content-emphasis truncate">{org.orgName}</p>
                <p className="text-xs uppercase tracking-widest text-content-subtle" data-testid="org-module-switcher-tagline">
                    {tagline}
                </p>
            </div>
        </>
    );

    if (held.length === 0) {
        return (
            <div className="flex w-full items-center gap-tight px-2 py-1.5" data-testid="org-module-switcher-identity">
                {identity}
            </div>
        );
    }

    const ProductGlyph = audit ? BadgeCheck : ShieldCheck;

    return (
        <Popover
            openPopover={open}
            setOpenPopover={setOpen}
            align="start"
            side="bottom"
            sideOffset={6}
            popoverContentClassName="w-[260px] max-w-[calc(100vw-1rem)] p-1"
            content={
                <Popover.Menu aria-label={t('switcherLabel')}>
                    <p className="px-2.5 pt-1.5 pb-1 text-xs font-semibold uppercase tracking-widest text-content-subtle">
                        {t('switcherTitle')}
                    </p>
                    <Link
                        href={`/org/${org.orgSlug}`}
                        onClick={close}
                        role="menuitem"
                        data-testid="org-module-switcher-product"
                        className={activeModule === null ? `${ROW_CLASS} ${ROW_SELECTED_CLASS}` : ROW_CLASS}
                    >
                        <span className="inline-flex size-4 shrink-0 items-center justify-center text-content-muted">
                            <ProductGlyph className="size-3.5" aria-hidden="true" />
                        </span>
                        <span className="flex-1 break-words">{productName}</span>
                        {activeModule === null && <Check className="size-3.5 text-content-info" aria-hidden="true" />}
                    </Link>
                    {held.map((m) => {
                        const Glyph = MODULE_GLYPH[m];
                        const active = activeModule === m;
                        return (
                            <Link
                                key={m}
                                href={orgModuleHref(org.orgSlug, m)}
                                prefetch={false}
                                onClick={close}
                                role="menuitem"
                                data-testid={`org-module-switcher-${ROOT_OF[m]}`}
                                className={active ? `${ROW_CLASS} ${ROW_SELECTED_CLASS}` : ROW_CLASS}
                            >
                                <span className="inline-flex size-4 shrink-0 items-center justify-center text-content-muted">
                                    <Glyph className="size-3.5" aria-hidden="true" />
                                </span>
                                <span className="flex-1 break-words">{moduleName(m)}</span>
                                {active && <Check className="size-3.5 text-content-info" aria-hidden="true" />}
                            </Link>
                        );
                    })}
                </Popover.Menu>
            }
        >
            <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label={t('org.switcherTrigger', { org: org.orgName })}
                data-testid="org-module-switcher-trigger"
                className="flex w-full items-center gap-tight rounded-lg border border-transparent px-2 py-1.5 hover:bg-bg-muted hover:border-border-subtle transition-colors text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                {identity}
                <ChevronsUpDown className="size-4 text-content-subtle flex-shrink-0" aria-hidden="true" />
            </button>
        </Popover>
    );
}
