import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../../load';
import { CountEnterClient } from './CountEnterClient';

export const dynamic = 'force-dynamic';

/** COUNTING IN THE STORE, on a phone, or typing from a signed sheet (Infleqt Audit 7b). Blind: nothing of the book is read. */
export default async function InventoryCountEnterPage({ params, searchParams }: { params: Promise<{ tenantSlug: string; countId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
    const [{ tenantSlug, countId }, sp] = await Promise.all([params, searchParams]);
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <CountEnterClient tenantSlug={tenantSlug} countId={countId} fromPaper={sp.from === 'paper'} find={typeof sp.find === 'string' ? sp.find : undefined} />;
}
