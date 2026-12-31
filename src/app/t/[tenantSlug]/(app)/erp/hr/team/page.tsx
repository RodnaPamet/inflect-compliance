import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE, monthOf } from '../_time/time-ui';
import { TeamClient } from './TeamClient';

export const dynamic = 'force-dynamic';

/**
 * Leave (Inflect Business P22.3): the requests waiting for a manager, the
 * reader's own leave, and the days the team is away. It never says why
 * anybody is away.
 */
export default async function ErpTeamPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, query] = await Promise.all([params, searchParams]);
    const access = await readHrAccess(await getTenantCtx({ tenantSlug }));
    if (!access.team) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.hrTime.team.forbidden')} />;
    }
    const month = Array.isArray(query.month) ? query.month[0] : query.month;
    const today = localDateOf(new Date(), HR_TIME_ZONE);
    return <TeamClient today={today} initialMonth={monthOf(month, today)} />;
}
