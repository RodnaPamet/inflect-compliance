import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { assertCanReadSavedViews } from '@/app-layer/policies/pm/saved-view';
import { ViewsList } from '@/components/pm/views/ViewsList';
import { orNotFound } from '@/lib/pm/server/work-item-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Views (Islestone module A5c4; Islestone's `/views`): the
 * saved views the member can see, each opening its page with the view
 * applied. The API decides what each one sees; the page asks `pm_views.view`
 * on the server first, so a caller without it gets the 404 every other
 * refused page gives, not a list that fails to load.
 */
export default async function PmViewsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    await orNotFound(async () => assertCanReadSavedViews(await getTenantCtx({ tenantSlug })));
    const t = await getTranslations('modules.pm.nav');
    return <ViewsList title={t('views')} />;
}
