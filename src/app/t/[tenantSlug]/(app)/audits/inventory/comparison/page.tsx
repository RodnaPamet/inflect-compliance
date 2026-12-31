import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../load';
import { ComparisonsClient } from './ComparisonsClient';

export const dynamic = 'force-dynamic';

/** THE COUNTS OF AN AUDIT BROUGHT TO ANOTHER DAY (Infleqt Audit 7e). */
export default async function InventoryComparisonsPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <ComparisonsClient tenantSlug={tenantSlug} initialAuditId={typeof sp.audit === 'string' && sp.audit ? sp.audit : undefined} />;
}
