import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { listBenefitEmployers } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../../_time/time-ui';
import { MandatesClient } from './MandatesClient';

export const dynamic = 'force-dynamic';

/** Who may file certificates at НОИ for an employer: the person annex 13 names (Inflect Business P24.2). */
export default async function ErpNoiMandatesPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, { book }] = await Promise.all([params, searchParams]);
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view || !access.medical) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.benefits.forbidden')} />;
    }
    const employers = await listBenefitEmployers(ctx);
    return (
        <MandatesClient
            employers={employers}
            initialBookId={(employers.find((e) => e.id === book) ?? employers[0])?.id ?? null}
            viewerId={ctx.userId}
            today={localDateOf(new Date(), HR_TIME_ZONE)}
        />
    );
}
