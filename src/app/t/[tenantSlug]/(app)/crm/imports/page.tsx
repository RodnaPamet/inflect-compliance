import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { listCrmImports } from '@/app-layer/usecases/crm/imports';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { IMPORT_PAGE_SIZE, importListPath, importListRowOf } from './import-ui';
import { ImportsClient } from './ImportsClient';

export const dynamic = 'force-dynamic';

/**
 * The CRM's imports (Inflect Business P03.3c), newest first. Reading them
 * takes `crm.import`, as every import route does; without it the page says
 * so rather than showing an empty list. The first page is read here through
 * the usecase the API uses, and the browser then asks the API for the same.
 */
export default async function CrmImportsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!holdsCrmKey(ctx, 'import')) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('crm.imports.forbidden')} />;
    }
    const page = await listCrmImports(ctx, { limit: IMPORT_PAGE_SIZE });
    return <ImportsClient initial={{ items: page.items.map(importListRowOf), nextCursor: page.nextCursor }} initialPath={importListPath()} />;
}
