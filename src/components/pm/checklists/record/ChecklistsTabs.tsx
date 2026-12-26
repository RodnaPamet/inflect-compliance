'use client';

/**
 * The checklists' two tabs (Islestone module A33c; Islestone's `ChecklistsTabs.tsx`,
 * its owner decisions 479 and 545, same licensor): Checklists and Records, on the
 * Checklists page and on a project's. Links, so each tab is its own page and address.
 */
import { useTranslations } from 'next-intl';

import { useTenantHref } from '@/lib/tenant-context-provider';

import { SectionTabs } from '../../SectionTabs';

export function ChecklistsTabs({ base }: { base: string }) {
    const t = useTranslations('modules.pm.checklists.tabs');
    const tenantHref = useTenantHref();
    const tabs = [
        { href: tenantHref(base), text: t('checklists') },
        { href: tenantHref(`${base}/records`), text: t('records') },
    ];
    return <SectionTabs label={t('label')} tabs={tabs} testId="pm-checklists-tabs" />;
}
