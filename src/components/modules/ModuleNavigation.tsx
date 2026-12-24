'use client';

/**
 * The module switcher and a module's own rail (Inflect Business P01.2).
 *
 * The switcher is drawn only for a workspace that holds a granted module, so the
 * sidebar of every other workspace is exactly what it was. It lists the
 * workspace's own product (Compliance or Audit) and each module it holds, and
 * nothing else; each module link opens where the person last left that module
 * in this tab, filters and open record included.
 *
 * Inside a module, the sidebar shows that module's rail, read from its
 * manifest, in place of the product's sections.
 *
 * `SidebarNav` loads this module only for a workspace that holds a granted module
 * (`ModuleSidebar`, through `next/dynamic`), so no other workspace carries the
 * switcher, the rail, the manifests or their glyphs in its first load.
 *
 * Both are ordinary links, so a page guarding unsaved work with
 * `useUnsavedNavigationGuard` prompts before a switch exactly as it does for
 * any sidebar link. Module links never prefetch: a module page is fetched only
 * when the person opens it, never on a sidebar mount.
 */
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
    BadgeCheck,
    Book2,
    BoxArchive,
    BulletList,
    Calendar6,
    CalendarIcon,
    CirclePercentage,
    ChartLine,
    CircleUser,
    Cube,
    FileContent,
    GridIcon,
    InvoiceDollar,
    Lock,
    Magnifier,
    MarketingTarget,
    MoneyBills2,
    Msgs,
    Note,
    OfficeBuilding,
    PaperPlane,
    Receipt2,
    ShieldCheck,
    Shop,
    Shuffle,
    SquareCheck,
    SquareLayoutGrid5,
    Users,
} from '@inflect/ui/components/ui/icons/glyphs';
import { usePermissions, useTenantContext } from '@/lib/tenant-context-provider';
import { useEdition } from '@/lib/edition/use-edition';
import { brandNameFor } from '@/lib/edition/brand';
import { GRANTED_MODULES, moduleOfPathname, type GrantedModuleId } from '@/lib/modules/gate';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import type { ModuleId } from '@/lib/modules/manifest-types';
import { holdsDottedKey, moduleRail, railGroups, switcherEntries } from '@/lib/modules/navigation';
import { NavItem } from '@/components/layout/nav-item';
import type { NavGlyph } from '@/components/layout/nav-item';
import { NavSection } from '@/components/layout/nav-section';
import { forgetModule, readModuleLocation } from './module-storage';
import { useHeldModules } from './use-held-modules';

const MODULE_GLYPH: Record<ModuleId, NavGlyph> = {
    GRC: ShieldCheck,
    AUDIT: BadgeCheck,
    CRM: CircleUser,
    ERP: InvoiceDollar,
    PM: SquareCheck,
};

/** Rail glyphs by page path; a page with none gets the grid. */
const RAIL_GLYPH: Record<string, NavGlyph> = {
    crm: SquareLayoutGrid5,
    'crm/leads': MarketingTarget,
    'crm/accounts': OfficeBuilding,
    'crm/deals': MoneyBills2,
    'crm/orders': BoxArchive,
    'crm/tasks': BulletList,
    'crm/inbox': Msgs,
    'crm/bookings': Calendar6,
    'crm/search': Magnifier,
    erp: SquareLayoutGrid5,
    'erp/accounting': Receipt2,
    'erp/ledger': Book2,
    'erp/journals': BulletList,
    'erp/hr': Users,
    'erp/hr/attendance': Calendar6,
    'erp/hr/team': CalendarIcon,
    'erp/hr/benefits': Note,
    'erp/hr/payroll': MoneyBills2,
    'erp/hr/payroll/own': Receipt2,
    'erp/assets': Cube,
    'erp/stock-value': MoneyBills2,
    'erp/stock-reconciliation': BadgeCheck,
    'erp/tax': CirclePercentage,
    'erp/close': Lock,
    'erp/filings': Calendar6,
    'erp/financial-statements': FileContent,
    'erp/bank': MoneyBills2,
    'erp/payments': PaperPlane,
    'erp/cash': ChartLine,
    'erp/sales-orders': PaperPlane,
    'erp/inventory': BoxArchive,
    'erp/warehouse': SquareCheck,
    'erp/purchasing': Shop,
    'erp/cutover': Shuffle,
    pm: SquareLayoutGrid5,
};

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
                    const granted = (GRANTED_MODULES as readonly ModuleId[]).includes(entry.id);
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

/** One group of the rail: its heading, and its entries. */
export interface ModuleRailSection {
    title: string;
    items: ModuleRailItem[];
}

/**
 * The rail to draw in place of the product's sections: the module's own
 * pages when the path is under a module this workspace holds, else `null`.
 * Entries are grouped by the manifest's section headings (the module's name
 * heads the entries without one), and an entry naming a permission the person
 * does not hold is left out.
 */
export function useModuleRail(pathname: string): ModuleRailSection[] | null {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const permissions = usePermissions();
    const held = useHeldModules();
    const here = moduleOfPathname(pathname);
    if (here === null || !held.includes(here)) return null;
    const manifest = GRANTED_MODULE_MANIFESTS[here];
    const label = t as unknown as (key: string) => string;
    return railGroups(moduleRail(here), (key) => holdsDottedKey(permissions, key)).map((group) => ({
        title: group.sectionKey === null ? label(`names.${here}`) : label(group.sectionKey),
        items: group.items.map((item) => ({
            href: `/t/${tenantSlug}/${item.href}`,
            label: label(item.labelKey),
            icon: RAIL_GLYPH[item.href] ?? GridIcon,
            exact: item.href === manifest.home,
        })),
    }));
}

/**
 * The entry a page belongs to: the most specific one whose path holds it, so
 * a page nested under another entry's path marks one entry, never both.
 */
function railItemAt(rail: readonly ModuleRailSection[], pathname: string): string | null {
    let best: string | null = null;
    for (const { items } of rail) {
        for (const item of items) {
            const holds = pathname === item.href || (!item.exact && pathname.startsWith(`${item.href}/`));
            if (holds && (best === null || item.href.length > best.length)) best = item.href;
        }
    }
    return best;
}

interface ModuleSidebarProps {
    onNavClick?: () => void;
}

/**
 * What a workspace holding a module adds to its sidebar: the switcher, and
 * inside a held module that module's rail. The sidebar draws the product's own
 * sections itself everywhere else, so they never wait for this to load.
 */
export function ModuleSidebar({ onNavClick }: ModuleSidebarProps) {
    const pathname = usePathname() ?? '';
    const rail = useModuleRail(pathname);
    const current = rail ? railItemAt(rail, pathname) : null;
    return (
        <>
            <ModuleSwitcher onNavClick={onNavClick} />
            {rail?.map((section) => (
                <NavSection key={section.title} title={section.title}>
                    {section.items.map((item) => (
                        <NavItem
                            key={item.href}
                            href={item.href}
                            icon={item.icon}
                            label={item.label}
                            active={item.href === current}
                            onClick={onNavClick}
                            prefetch={false}
                        />
                    ))}
                </NavSection>
            ))}
        </>
    );
}
