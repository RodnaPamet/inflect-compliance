import { getTranslations } from 'next-intl/server';

import { listCrmDepartedOwners } from '@/app-layer/usecases/crm/record-handover';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { RecordHandoverClient } from './RecordHandoverClient';

export const dynamic = 'force-dynamic';

/**
 * Hand over the private CRM records of somebody who left: a page of CRM's
 * section of the admin console (owner decision, 2027-01-01). Gated here
 * before the read (`admin.view` and `crm.team_manage`, the key the route
 * takes); the section's layout has already asked the module gate.
 */
export default async function CrmRecordHandoverPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/crm/record-handover', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const initial = await listCrmDepartedOwners(ctx);
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-record-handover-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.recordHandover.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.recordHandover.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.recordHandover.intro')}</p>
            </div>
            <RecordHandoverClient initial={initial} tenantSlug={tenantSlug} />
        </div>
    );
}
