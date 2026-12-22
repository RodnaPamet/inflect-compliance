import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { readHrEmployers } from '@/app-layer/usecases/erp/hr/employers';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../_time/time-ui';
import { BenefitsClient } from './BenefitsClient';
import { BENEFIT_FILTER_KEYS } from './filter-defs';

export const dynamic = 'force-dynamic';

/**
 * Sick notes and benefit applications, and what НОИ still has to be told
 * about each (Inflect Business P24.2). The documents are read from the API,
 * by somebody who may read sickness details only.
 */
export default async function ErpBenefitsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, query] = await Promise.all([params, searchParams]);
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view || !access.medical) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.benefits.forbidden')} />;
    }
    const initialFilters: Record<string, string> = {};
    for (const key of BENEFIT_FILTER_KEYS) {
        const value = query[key];
        const first = Array.isArray(value) ? value[0] : value;
        if (first) initialFilters[key] = first;
    }
    // The employers are listed for the person who keeps the records; a reader sees every document unfiltered.
    const employers = access.manage ? (await readHrEmployers(ctx)).books.map(({ id, code, entityLabel }) => ({ id, code, name: entityLabel })) : [];
    return <BenefitsClient employers={employers} canRecord={access.manage} initialFilters={initialFilters} today={localDateOf(new Date(), HR_TIME_ZONE)} />;
}
