'use client';

/**
 * The time pages' tabs (Islestone module A20c; Islestone's
 * `components/time/TimeTabs.tsx`, sub-phase 3.4c, same licensor): My time,
 * Timesheets for whoever approves weeks, and Time totals for whoever sees
 * others' time. Shown when there is more than one; each is asked on the server
 * (`timeAffordances`), never here.
 */
import { useTranslations } from 'next-intl';

import type { TimeAffordances } from '@/lib/pm/time/timesheets';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { SectionTabs } from '../SectionTabs';

const TABS = [
    { key: 'myTime', href: '/pm/time', needs: 'track' },
    { key: 'timesheets', href: '/pm/time/timesheets', needs: 'approve' },
    { key: 'totals', href: '/pm/time/totals', needs: 'view' },
] as const;

export function TimeTabs({ affordances }: { affordances: TimeAffordances }) {
    const tTabs = useTranslations('modules.pm.time.tabs');
    const tenantHref = useTenantHref();
    const tabs = TABS.filter((tab) => affordances[tab.needs]);
    if (tabs.length < 2) return null;
    return <SectionTabs label={tTabs('label')} tabs={tabs.map((tab) => ({ href: tenantHref(tab.href), text: tTabs(tab.key) }))} testId="pm-time-tabs" />;
}
