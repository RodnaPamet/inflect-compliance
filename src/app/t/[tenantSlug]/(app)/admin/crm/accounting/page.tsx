import { getTranslations } from 'next-intl/server';

import { listCrmAccountingConnections } from '@/app-layer/usecases/crm/accounting-connections';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { toWire } from '@/lib/crm/accounting/screens';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { AccountingConnectionsClient } from './AccountingConnectionsClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's accounting books: a page of CRM's section of the admin console
 * (Inflect Business P07.2b, U24). Finance adds a connection to a book, runs
 * its capability check, renames it, stops using it or uses it again, and
 * turns issuing on where the server allows it. No credential is asked for:
 * none exists to give. Gated here before the read (`admin.view` and
 * `crm.finance_review`, the key every connection route takes); the section's
 * layout has already asked the module gate.
 */
export default async function CrmAccountingSettingsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/accounting', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const { connections } = await listCrmAccountingConnections(ctx, { includeDisabled: true });
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-accounting-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.accounting.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.accounting.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.accounting.intro')}</p>
            </div>
            <AccountingConnectionsClient initial={connections.map((c) => toWire(c))} />
        </div>
    );
}
