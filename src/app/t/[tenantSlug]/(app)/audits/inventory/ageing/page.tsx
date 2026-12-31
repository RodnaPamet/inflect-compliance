import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../load';
import { AgeingsClient } from './AgeingsClient';

export const dynamic = 'force-dynamic';

/** THE AGEINGS OF AN AUDIT (Infleqt Audit 7d). */
export default async function InventoryAgeingsPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <AgeingsClient tenantSlug={tenantSlug} initialAuditId={typeof sp.audit === 'string' && sp.audit ? sp.audit : undefined} />;
}
