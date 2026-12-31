import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { holdsErpKey } from '@/app-layer/usecases/erp/policy';
import { mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../../_time/time-ui';
import { PayRunClient } from './PayRunClient';
import { payRunTabOf } from './tabs';

export const dynamic = 'force-dynamic';

/** One pay run (Inflect Business P23). The figures are read from the API, which decides what is in them. */
export default async function ErpPayRunPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; runId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, runId } = await params;
    const { tab } = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view || !access.payroll) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.payroll.forbidden')} />;
    }
    return (
        <PayRunClient
            key={runId}
            runId={runId}
            viewer={{ bank: access.bank, treasury: mayReadErpTreasury(ctx), records: holdsErpKey(ctx, 'accounting_manage') }}
            initialTab={payRunTabOf(typeof tab === 'string' ? tab : null)}
            today={localDateOf(new Date(), HR_TIME_ZONE)}
        />
    );
}
