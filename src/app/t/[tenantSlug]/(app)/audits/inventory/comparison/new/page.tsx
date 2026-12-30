import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../load';
import { NewComparisonClient } from './NewComparisonClient';

export const dynamic = 'force-dynamic';

/** WHAT A COUNT IS BROUGHT TO ANOTHER DAY WITH (Infleqt Audit 7e). */
export default async function NewInventoryComparisonPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    const one = (name: string) => (typeof sp[name] === 'string' && sp[name] ? sp[name] : undefined);
    return <NewComparisonClient tenantSlug={tenantSlug} initialAuditId={one('audit')} initialCountId={one('count')} />;
}
