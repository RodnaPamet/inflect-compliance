'use client';

/**
 * The checklists' two tabs (Islestone module A33c; Islestone's `ChecklistsTabs.tsx`,
 * its owner decisions 479 and 545, same licensor): Checklists and Records, on the
 * Checklists page and on a project's. Links, so each tab is its own page and address.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { useTenantHref } from '@/lib/tenant-context-provider';

export function ChecklistsTabs({ base }: { base: string }) {
    const t = useTranslations('modules.pm.checklists.tabs');
    const tenantHref = useTenantHref();
    const pathname = usePathname();
    const tabs = [
        { key: 'checklists', href: tenantHref(base) },
        { key: 'records', href: tenantHref(`${base}/records`) },
    ] as const;
    return (
        <nav aria-label={t('label')} className="flex gap-tight border-b border-border-subtle" data-testid="pm-checklists-tabs">
            {tabs.map((tab) => {
                const current = pathname === tab.href;
                return (
                    <Link
                        key={tab.key}
                        href={tab.href}
                        aria-current={current ? 'page' : undefined}
                        className={
                            current
                                ? 'border-b-2 border-[var(--brand-default)] px-3 py-2 text-sm font-medium text-content-emphasis'
                                : 'border-b-2 border-transparent px-3 py-2 text-sm text-content-muted hover:text-content-emphasis'
                        }
                    >
                        {t(tab.key)}
                    </Link>
                );
            })}
        </nav>
    );
}
