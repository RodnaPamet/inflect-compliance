import { getTranslations } from 'next-intl/server';

import { listCrmRuleTemplatesForWorkspace } from '@/app-layer/usecases/crm/rule-template-apply';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { toWire } from '@/lib/crm/accounting/screens';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { RuleTemplatesClient } from './RuleTemplatesClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's rule templates in this workspace: a page of CRM's section of the admin
 * console (Inflect Business P11.3b2, U24). The organization's administrators
 * write the templates; here a sales manager previews what a version would do
 * to this workspace's rule, applies it, and rolls it back. A field this
 * workspace changed itself is kept. Gated here before the read (`admin.view`
 * and `crm.team_manage`, the key every template route takes); the section's
 * layout has already asked the module gate.
 */
export default async function CrmRuleTemplatesPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/rule-templates', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const { templates } = await listCrmRuleTemplatesForWorkspace(ctx);
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-rule-templates-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.templates.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.templates.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.templates.intro')}</p>
            </div>
            <RuleTemplatesClient initial={{ templates: templates.map((tpl) => toWire(tpl)) }} />
        </div>
    );
}
