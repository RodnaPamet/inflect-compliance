import { getTranslations } from 'next-intl/server';

import { listCrmDeliveryNoteTemplates } from '@/app-layer/usecases/crm/delivery-note-templates';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { toWire } from '@/lib/crm/delivery-note/screens';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { DeliveryNoteTemplatesClient } from './DeliveryNoteTemplatesClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's delivery-note templates: a page of CRM's section of the admin console
 * (Inflect Business P10.3b, U24). A sales manager adds a template (its custom
 * fields, closing lines and what its lines show), adds a new version of one,
 * renames it, archives it, and opens a sample PDF of any version in either
 * language. A version is never changed: a note printed from it keeps it.
 * Gated here before the read (`admin.view` and `crm.team_manage`, the key
 * every template route takes); the section's layout has already asked the
 * module gate.
 */
export default async function CrmDeliveryNoteTemplatesPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/delivery-notes', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const { templates } = await listCrmDeliveryNoteTemplates(ctx);
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-delivery-notes-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.deliveryNotes.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.deliveryNotes.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.deliveryNotes.intro')}</p>
            </div>
            <DeliveryNoteTemplatesClient initial={{ templates: templates.map((tpl) => toWire(tpl)) }} />
        </div>
    );
}
