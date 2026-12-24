import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { EmploymentClient } from './EmploymentClient';
import { employmentTabOf } from './tabs';

export const dynamic = 'force-dynamic';

/** One employment (Inflect Business P22). The record itself is read from the API, which decides what is in it. */
export default async function ErpEmploymentPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; employmentId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, employmentId } = await params;
    const { tab } = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.hr.forbidden')} />;
    }
    return <EmploymentClient key={employmentId} employmentId={employmentId} access={access} initialTab={employmentTabOf(typeof tab === 'string' ? tab : null)} />;
}
