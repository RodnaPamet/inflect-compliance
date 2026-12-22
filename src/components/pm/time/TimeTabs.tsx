'use client';

/**
 * The time pages' tabs (Islestone module A20c; Islestone's
 * `components/time/TimeTabs.tsx`, sub-phase 3.4c, same licensor): My time,
 * Timesheets for whoever approves weeks, and Time totals for whoever sees
 * others' time. Shown when there is more than one; each is asked on the server
 * (`timeAffordances`), never here.
 */
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

import type { TimeAffordances } from '@/lib/pm/time/timesheets';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';

const TABS = [
    { key: 'myTime', href: '/pm/time', needs: 'track' },
    { key: 'timesheets', href: '/pm/time/timesheets', needs: 'approve' },
    { key: 'totals', href: '/pm/time/totals', needs: 'view' },
] as const;

export function TimeTabs({ affordances }: { affordances: TimeAffordances }) {
    const tTabs = useTranslations('modules.pm.time.tabs');
    const tenantHref = useTenantHref();
    const pathname = usePathname();
    const tabs = TABS.filter((tab) => affordances[tab.needs]);
    if (tabs.length < 2) return null;
    return (
        <nav aria-label={tTabs('label')} className="flex flex-wrap gap-tight border-b border-border-subtle" data-testid="pm-time-tabs">
            {tabs.map((tab) => {
                const href = tenantHref(tab.href);
                const current = pathname === href;
                return (
                    <Link
                        key={tab.key}
                        href={href}
                        aria-current={current ? 'page' : undefined}
                        className={cn('border-b-2 px-3 py-2 text-sm', current ? 'border-[var(--brand-default)] font-medium text-content-emphasis' : 'border-transparent text-content-muted hover:text-content-emphasis')}
                    >
                        {tTabs(tab.key)}
                    </Link>
                );
            })}
        </nav>
    );
}
