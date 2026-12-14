import { getTranslations } from 'next-intl/server';

import { getCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { QuoteSettingsClient } from './QuoteSettingsClient';
import { quoteSettingsOf } from './quote-settings-ui';

export const dynamic = 'force-dynamic';

/**
 * CRM's quote settings: a page of CRM's section of the admin console
 * (Inflect Business P06.3d, U24). A sales manager names the seller every
 * new quote revision is written with, the offer's default validity and tax
 * rate, and the approval limits. Gated here before the read (`admin.view`
 * and `crm.team_manage`, the key the settings route takes); the section's
 * layout has already asked the module gate.
 */
export default async function CrmQuoteSettingsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/quote-settings', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const settings = quoteSettingsOf(await getCrmQuoteSettings(ctx));
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-quote-settings-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.quoteSettings.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.quoteSettings.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.quoteSettings.intro')}</p>
            </div>
            <QuoteSettingsClient initial={settings} />
        </div>
    );
}
