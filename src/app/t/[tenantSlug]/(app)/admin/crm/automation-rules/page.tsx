import { getTranslations } from 'next-intl/server';

import { listCrmAutomationRules } from '@/app-layer/usecases/crm/automation-rules';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { toWire } from '@/lib/crm/accounting/screens';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { AutomationRulesClient } from './AutomationRulesClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's rules: a page of CRM's section of the admin console (Inflect Business
 * P11.3a2, U24). A sales manager makes an idle-deal rule (one follow-up task
 * on the shared task list after a deal has not moved for a number of days),
 * previews what it would do before turning it on, changes it (each change a
 * numbered revision), pauses it and archives it, and reads its runs and the
 * follow-ups it made. Gated here before the read (`admin.view` and
 * `crm.team_manage`, the key every rule route takes); the section's layout
 * has already asked the module gate.
 */
export default async function CrmAutomationRulesPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/automation-rules', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const [{ rules }, pipelines] = await Promise.all([
        listCrmAutomationRules(ctx, { includeArchived: true }),
        listCrmPipelines(ctx),
    ]);
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-automation-rules-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.automation.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.automation.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.automation.intro')}</p>
            </div>
            <AutomationRulesClient
                initial={{ rules: rules.map((r) => toWire(r)) }}
                pipelines={pipelines.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault }))}
            />
        </div>
    );
}
