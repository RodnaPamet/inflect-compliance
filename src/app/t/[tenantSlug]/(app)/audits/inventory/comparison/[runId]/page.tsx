import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../load';
import { ComparisonClient } from './ComparisonClient';

export const dynamic = 'force-dynamic';

/** ONE COUNT BROUGHT TO ANOTHER DAY (Infleqt Audit 7e): each line at the list's day, and what the auditor makes of it. */
export default async function InventoryComparisonPage({ params, searchParams }: { params: Promise<{ tenantSlug: string; runId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug, runId }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    const one = (name: string) => (typeof sp[name] === 'string' && sp[name] ? sp[name] : undefined);
    return <ComparisonClient key={runId} tenantSlug={tenantSlug} runId={runId} initialShow={one('show')} initialItem={one('item')} />;
}
