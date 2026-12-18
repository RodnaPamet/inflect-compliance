import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { getCrmMarketingList } from '@/app-layer/usecases/crm/marketing-lists';
import { isCrmMarketer } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { NotFoundError } from '@/lib/errors/types';
import { ListDetailClient } from './ListDetailClient';

export const dynamic = 'force-dynamic';

/**
 * One marketing list (Inflect Business P09.1b): who would be reached now and
 * why the rest would not, the people on it, and its segments. A marketer's
 * page (`crm.campaigns_manage`, in person); the list is read through the
 * usecase its API uses, and every tab then reads the API.
 */
export default async function CrmMarketingListPage({ params }: { params: Promise<{ tenantSlug: string; listId: string }> }) {
    const { tenantSlug, listId } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!isCrmMarketer(ctx)) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.marketing.forbidden')} />;
    }
    let list;
    try {
        list = await getCrmMarketingList(ctx, listId);
    } catch (err) {
        if (err instanceof NotFoundError) notFound();
        throw err;
    }
    return <ListDetailClient initial={list} />;
}
