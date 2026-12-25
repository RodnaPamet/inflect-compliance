import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { mayReadErpTreasury } from '@/app-layer/usecases/erp/treasury-screens';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { HR_TIME_ZONE } from '../../_time/time-ui';
import { DeclarationClient } from './DeclarationClient';
import { declarationTabOf } from './tabs';

export const dynamic = 'force-dynamic';

/**
 * One declaration (Inflect Business P24). It names people and figures, so each
 * read is on record: the browser reads it once from the API, not the server too.
 */
export default async function ErpDeclarationPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string; declarationId: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug, declarationId } = await params;
    const { tab } = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.view || !access.payroll) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.payroll.forbidden')} />;
    }
    return (
        <DeclarationClient
            key={declarationId}
            declarationId={declarationId}
            viewer={{ treasury: mayReadErpTreasury(ctx) }}
            initialTab={declarationTabOf(typeof tab === 'string' ? tab : null)}
            today={localDateOf(new Date(), HR_TIME_ZONE)}
        />
    );
}
