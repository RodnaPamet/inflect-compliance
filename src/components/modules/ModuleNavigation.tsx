'use client';

/**
 * The module switcher and a module's own rail (Inflect Business P01.2).
 *
 * The switcher is drawn only for a workspace that holds CRM or ERP, so the
 * sidebar of every other workspace is exactly what it was. It lists the
 * workspace's own product (Compliance or Audit) and each module it holds, and
 * nothing else; each module link opens where the person last left that module
 * in this tab, filters and open record included.
 *
 * Inside a module, the sidebar shows that module's rail, read from its
 * manifest, in place of the product's sections.
 *
 * Both are ordinary links, so a page guarding unsaved work with
 * `useUnsavedNavigationGuard` prompts before a switch exactly as it does for
 * any sidebar link. Module links never prefetch: a module page is fetched only
 * when the person opens it, never on a sidebar mount.
 */
import { useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
    BadgeCheck,
    CircleUser,
    GridIcon,
    InvoiceDollar,
    OfficeBuilding,
    Receipt2,
    ShieldCheck,
    SquareLayoutGrid5,
} from '@inflect/ui/components/ui/icons/glyphs';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useEdition } from '@/lib/edition/use-edition';
import { brandNameFor } from '@/lib/edition/brand';
import { GRANTED_MODULES, type GrantedModuleId } from '@/lib/modules/gate';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import type { ModuleId } from '@/lib/modules/manifest-types';
import {
    heldGrantedModules,
    moduleOfPathname,
    moduleRail,
    switcherEntries,
} from '@/lib/modules/navigation';
import { NavItem } from '@/components/layout/nav-item';
import type { NavGlyph } from '@/components/layout/nav-item';
import { NavSection } from '@/components/layout/nav-section';
import { forgetModule, readModuleLocation } from './module-storage';

const MODULE_GLYPH: Record<ModuleId, NavGlyph> = {
    GRC: ShieldCheck,
    AUDIT: BadgeCheck,
    CRM: CircleUser,
    ERP: InvoiceDollar,
};

/** Rail glyphs by page path; a page with none gets the grid. */
const RAIL_GLYPH: Record<string, NavGlyph> = {
    crm: SquareLayoutGrid5,
    'crm/accounts': OfficeBuilding,
    erp: SquareLayoutGrid5,
    'erp/accounting': Receipt2,
};

/** The granted modules this workspace holds, from the tenant context. */
export function useHeldModules(): GrantedModuleId[] {
    const { modules } = useTenantContext();
    const crm = modules.crm === true;
    const erp = modules.erp === true;
    return useMemo(() => heldGrantedModules({ crm, erp }), [crm, erp]);
}

interface ModuleSwitcherProps {
    onNavClick?: () => void;
}

export function ModuleSwitcher({ onNavClick }: ModuleSwitcherProps) {
    const t = useTranslations('modules');
    const pathname = usePathname() ?? '';
    const edition = useEdition();
    const { tenantSlug, userId } = useTenantContext();
    const held = useHeldModules();
    const here = moduleOfPathname(pathname);

    // Remembered locations are read after mount (storage is the browser's)
    // and again on every navigation, since leaving a module is what updates
    // its memory.
    const [remembered, setRemembered] = useState<Partial<Record<GrantedModuleId, string>>>({});
    useEffect(() => {
        const next: Partial<Record<GrantedModuleId, string>> = {};
        for (const m of GRANTED_MODULES) {
            if (!held.includes(m)) {
                // A module this workspace does not hold leaves nothing behind.
                forgetModule(tenantSlug, userId, m);
                continue;
            }
            const href = readModuleLocation(tenantSlug, userId, m);
            if (href) next[m] = href;
        }
        // eslint-disable-next-line react-hooks/set-state-in-effect -- storage is read after mount, by design
        setRemembered(next);
    }, [pathname, held, tenantSlug, userId]);

    const entries = switcherEntries(edition, held, (m) => remembered[m] ?? null);
    if (entries.length === 0) return null;

    const label = t as unknown as (key: string) => string;
    const nameOf = (id: ModuleId) => (id === 'AUDIT' ? brandNameFor('AUDIT') : label(`names.${id}`));

    return (
        <NavSection title={t('switcherTitle')} isFirst>
            <div role="list" aria-label={t('switcherLabel')} data-testid="module-switcher">
                {entries.map((entry) => {
                    const granted = entry.id === 'CRM' || entry.id === 'ERP';
                    const active = granted ? here === entry.id : here === null;
                    return (
                        <div role="listitem" key={entry.id}>
                            <NavItem
                                href={`/t/${tenantSlug}${entry.href}`}
                                icon={MODULE_GLYPH[entry.id]}
                                label={nameOf(entry.id)}
                                active={active}
                                onClick={onNavClick}
                                prefetch={granted ? false : undefined}
                            />
                        </div>
                    );
                })}
            </div>
        </NavSection>
    );
}

/** One rail entry, in the sidebar's own shape. */
export interface ModuleRailItem {
    href: string;
    label: string;
    icon: NavGlyph;
    /** The module's home is active only on itself, not on every page under it. */
    exact: boolean;
}

/**
 * The rail to draw in place of the product's sections: the module's own
 * pages when the path is under a module this workspace holds, else `null`.
 */
export function useModuleRail(pathname: string): { title: string; items: ModuleRailItem[] } | null {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const held = useHeldModules();
    const here = moduleOfPathname(pathname);
    if (here === null || !held.includes(here)) return null;
    const manifest = GRANTED_MODULE_MANIFESTS[here];
    const label = t as unknown as (key: string) => string;
    return {
        title: label(`names.${here}`),
        items: moduleRail(here).map((item) => ({
            href: `/t/${tenantSlug}/${item.href}`,
            label: label(item.labelKey),
            icon: RAIL_GLYPH[item.href] ?? GridIcon,
            exact: item.href === manifest.home,
        })),
    };
}
