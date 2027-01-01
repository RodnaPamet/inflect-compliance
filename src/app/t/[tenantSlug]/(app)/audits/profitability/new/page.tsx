import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../inventory/load';
import { NewMarginClient } from './NewMarginClient';

export const dynamic = 'force-dynamic';

/** WHAT A MARGIN IS WORKED OUT FROM (Infleqt Audit 8a). */
export default async function NewMarginPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    const one = (name: string) => (typeof sp[name] === 'string' && sp[name] ? sp[name] : undefined);
    return <NewMarginClient tenantSlug={tenantSlug} initialAuditId={one('audit')} initialSalesId={one('sales')} />;
}
