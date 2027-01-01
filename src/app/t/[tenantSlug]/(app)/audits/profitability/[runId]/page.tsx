import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../inventory/load';
import { MarginClient } from './MarginClient';

export const dynamic = 'force-dynamic';

/** ONE MARGIN (Infleqt Audit 8a): the whole, each period, each product group and the products with the largest revenue. */
export default async function MarginPage({ params }: { params: Promise<{ tenantSlug: string; runId: string }> }) {
    const { tenantSlug, runId } = await params;
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <MarginClient key={runId} tenantSlug={tenantSlug} runId={runId} />;
}
