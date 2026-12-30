import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../load';
import { NewAgeingClient } from './NewAgeingClient';

export const dynamic = 'force-dynamic';

/** WHAT AN AGEING IS MADE WITH (Infleqt Audit 7d). */
export default async function NewInventoryAgeingPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    const one = (name: string) => (typeof sp[name] === 'string' && sp[name] ? sp[name] : undefined);
    return <NewAgeingClient tenantSlug={tenantSlug} initialAuditId={one('audit')} initialListId={one('list')} />;
}
