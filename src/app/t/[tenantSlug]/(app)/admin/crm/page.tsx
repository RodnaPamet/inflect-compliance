import { getTranslations } from 'next-intl/server';

import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { gateAdminPage } from '../_lib/admin-page-gate';
import { PipelineSettingsClient } from './PipelineSettingsClient';
import { pipelineSettingsOf } from './pipeline-settings-ui';

export const dynamic = 'force-dynamic';

/**
 * CRM pipeline stages: CRM's section of the admin console (Inflect Business
 * P04.2c, U24). A sales manager adds pipelines, and adds, orders, renames and
 * retires their stages; every change names the pipeline version it read, so
 * two managers working at once never overwrite each other silently.
 *
 * Gated here before the read (`admin.view` and `crm.team_manage`, the key
 * every settings route takes); the layout has already asked the module gate.
 */
export default async function CrmPipelineSettingsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const pipelines = (await listCrmPipelines(ctx)).map(pipelineSettingsOf);
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-settings-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.intro')}</p>
            </div>
            <PipelineSettingsClient initial={pipelines} />
        </div>
    );
}
