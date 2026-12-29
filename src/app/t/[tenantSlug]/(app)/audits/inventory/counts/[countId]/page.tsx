import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../load';
import { CountDetailClient } from './CountDetailClient';

export const dynamic = 'force-dynamic';

/** ONE TEST COUNT, at the desk (Infleqt Audit 7b): its lines beside the book, its places and memo, and how it was drawn. */
export default async function InventoryCountPage({ params, searchParams }: { params: Promise<{ tenantSlug: string; countId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug, countId }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <CountDetailClient tenantSlug={tenantSlug} countId={countId} initialTab={typeof sp.tab === 'string' ? sp.tab : undefined} />;
}
