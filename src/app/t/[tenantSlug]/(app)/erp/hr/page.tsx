import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { HR_FILTER_KEYS, hrViewOf } from './filter-defs';
import { HrRegisterClient } from './HrRegisterClient';

export const dynamic = 'force-dynamic';

/**
 * The employment register (Inflect Business P22). The server decides what the
 * reader may do; the lists themselves are read from the API.
 */
export default async function ErpHrPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.hr.forbidden')} />;
    }
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
    const initialFilters: Record<string, string> = {};
    for (const key of [...HR_FILTER_KEYS, 'q']) {
        const value = first(sp[key]);
        if (value) initialFilters[key] = value;
    }
    return <HrRegisterClient access={access} initialView={hrViewOf(first(sp.view))} initialFilters={initialFilters} />;
}
