import { getTranslations } from 'next-intl/server';

import { getErpCorrectionApproval } from '@/app-layer/usecases/erp/correction-approval';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { gateAdminPage } from '../_lib/admin-page-gate';
import { CorrectionApprovalClient } from './CorrectionApprovalClient';
import { correctionApprovalOf } from './correction-approval-ui';

export const dynamic = 'force-dynamic';

/**
 * ERP's second approver: the first page of ERP's section of the admin console
 * (Inflect Business P16.H, U24). An administrator may ask, for good, that
 * ERP's own correction of something the external issuer already issued takes
 * two approvers. Gated here before the read (`admin.view` and
 * `erp_accounting.accounting_approve`, the key the route takes); the
 * section's layout has already asked the module gate.
 */
export default async function ErpCorrectionApprovalPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/erp', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const setting = correctionApprovalOf(await getErpCorrectionApproval(ctx));
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-erp-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('erp.settings.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('erp.settings.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('erp.settings.intro')}</p>
            </div>
            <CorrectionApprovalClient initial={setting} />
        </div>
    );
}
