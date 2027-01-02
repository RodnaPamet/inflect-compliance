import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { listBenefitEmployers } from '@/app-layer/usecases/erp/hr/benefits/mandates';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../../_time/time-ui';
import { PaperLogClient } from './PaperLogClient';

export const dynamic = 'force-dynamic';

/** Every sick note, application and declaration of a change an employer was handed in a year (Inflect Business P32.1). */
export default async function ErpBenefitPaperLogPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, { book, year }] = await Promise.all([params, searchParams]);
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view || !access.medical) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.benefits.forbidden')} />;
    }
    const employers = await listBenefitEmployers(ctx);
    const thisYear = Number(localDateOf(new Date(), HR_TIME_ZONE).slice(0, 4));
    const asked = Number(year);
    return (
        <PaperLogClient
            employers={employers}
            initialBookId={(employers.find((e) => e.id === book) ?? employers[0])?.id ?? null}
            initialYear={Number.isInteger(asked) && asked <= thisYear && asked > thisYear - 6 ? asked : thisYear}
            thisYear={thisYear}
        />
    );
}
