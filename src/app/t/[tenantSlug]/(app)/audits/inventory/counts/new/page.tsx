import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../load';
import { NewCountClient } from './NewCountClient';

export const dynamic = 'force-dynamic';

/** DRAW A TEST COUNT, or begin one without a list (Infleqt Audit 7b). */
export default async function NewInventoryCountPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    const one = (name: string) => (typeof sp[name] === 'string' && sp[name] ? sp[name] : undefined);
    return <NewCountClient tenantSlug={tenantSlug} initialAuditId={one('audit')} initialListId={one('list')} />;
}
