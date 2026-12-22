import { getTranslations } from 'next-intl/server';

import { getErpBankApprovalSetting } from '@/app-layer/usecases/erp/bank-approval-setting';
import { getErpCorrectionApproval } from '@/app-layer/usecases/erp/correction-approval';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { gateAdminPage } from '../_lib/admin-page-gate';
import { BankMatchApprovalCard } from './BankMatchApprovalCard';
import { CorrectionApprovalClient } from './CorrectionApprovalClient';
import { correctionApprovalOf } from './correction-approval-ui';

export const dynamic = 'force-dynamic';

/**
 * ERP's approvals: the page of ERP's section of the admin console (Inflect
 * Business P16.H and P20, U24). An administrator may ask, for good, that
 * ERP's own correction of something the external issuer already issued takes
 * two approvers, and may let one person both prepare and approve a bank
 * match, which can be switched back. Gated here before the reads (`admin.view` and
 * `erp_accounting.accounting_approve`, the key the routes take); the
 * section's layout has already asked the module gate.
 */
export default async function ErpApprovalsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/erp', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const setting = correctionApprovalOf(await getErpCorrectionApproval(ctx));
    const { onePersonMayDecide, version } = await getErpBankApprovalSetting(ctx);
    const bankMatch = { onePersonMayDecide, version };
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
            <section className="space-y-default" aria-labelledby="erp-correction-approval-heading">
                <div className="space-y-tight">
                    <Heading level={2} id="erp-correction-approval-heading">
                        {t('erp.settings.correctionHeading')}
                    </Heading>
                    <p className="text-sm text-content-muted max-w-2xl">{t('erp.settings.correctionIntro')}</p>
                </div>
                <CorrectionApprovalClient initial={setting} />
            </section>
            <BankMatchApprovalCard initial={bankMatch} />
        </div>
    );
}
