import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { OwnPayslipsClient } from './OwnPayslipsClient';

export const dynamic = 'force-dynamic';

/** A person's own approved payslips (Inflect Business P23.3). It shows nobody else's, whatever the reader may read elsewhere. */
export default async function ErpOwnPayslipsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    const access = await readHrAccess(ctx);
    if (!access.team) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.payroll.own.forbidden')} />;
    }
    return <OwnPayslipsClient />;
}
