import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../load';
import { ValuationClient } from './ValuationClient';

export const dynamic = 'force-dynamic';

/** ONE VALUATION (Infleqt Audit 7c): what was found, item by item, and what the auditor makes of it. */
export default async function InventoryValuationPage({ params, searchParams }: { params: Promise<{ tenantSlug: string; runId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug, runId }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    const one = (name: string) => (typeof sp[name] === 'string' && sp[name] ? sp[name] : undefined);
    return <ValuationClient key={runId} tenantSlug={tenantSlug} runId={runId} initialShow={one('show')} initialItem={one('item')} />;
}
