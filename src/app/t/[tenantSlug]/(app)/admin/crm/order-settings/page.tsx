import { getTranslations } from 'next-intl/server';

import { getCrmOrderSettings } from '@/app-layer/usecases/crm/orders';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { OrderSettingsClient } from './OrderSettingsClient';
import { orderSettingsOf } from './order-settings-ui';

export const dynamic = 'force-dynamic';

/**
 * CRM's order policy: a page of CRM's section of the admin console (Inflect
 * Business P10.1b, U24). A sales manager chooses whether an accepted quote
 * goes to finance directly or only through a confirmed sales order, after
 * reviewing the orders still open. Gated here before the read (`admin.view`
 * and `crm.team_manage`, the key the settings route takes); the section's
 * layout has already asked the module gate.
 */
export default async function CrmOrderSettingsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/order-settings', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const settings = orderSettingsOf(await getCrmOrderSettings(ctx));
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-order-settings-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.orderSettings.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.orderSettings.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.orderSettings.intro')}</p>
            </div>
            <OrderSettingsClient initial={settings} ordersHref={`/t/${tenantSlug}/crm/orders`} />
        </div>
    );
}
