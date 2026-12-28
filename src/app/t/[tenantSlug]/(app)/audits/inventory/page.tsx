import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { InventoryClient } from './InventoryClient';
import { mayOpenInventory } from './load';

export const dynamic = 'force-dynamic';

/** THE INVENTORY REGISTER OF AN AUDIT (Infleqt Audit 7a): the items of the client's stock list, and whether it agrees with the accounts. */
export default async function InventoryPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    const one = (name: string) => (typeof sp[name] === 'string' && sp[name] ? sp[name] : undefined);
    return <InventoryClient tenantSlug={tenantSlug} initialAuditId={one('audit')} initialListId={one('list')} initialItem={one('item')} initialOrder={one('order') === 'value' ? 'value' : 'code'} />;
}
