import { getTranslations } from 'next-intl/server';

import { listCrmStockConnections } from '@/app-layer/usecases/crm/stock-connections';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { toWire } from '@/lib/crm/stock/screens';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { StockConnectionsClient } from './StockConnectionsClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's stock system: a page of CRM's section of the admin console (Inflect
 * Business P10.2b, U24). A sales manager connects the workspace's stock
 * system, renames it, stops using it or uses it again, and links CRM's
 * products to the stock system's items. CRM only reads the stock system: no
 * credential is asked for and nothing is written to it. Gated here before the
 * read (`admin.view` and `crm.team_manage`, the key every connection route
 * takes); the section's layout has already asked the module gate.
 */
export default async function CrmStockSettingsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/stock', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const { connections, offeredProviders } = await listCrmStockConnections(ctx);
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-stock-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.stock.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.stock.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.stock.intro')}</p>
            </div>
            <StockConnectionsClient initial={connections.map((c) => toWire(c))} offered={offeredProviders} />
        </div>
    );
}
