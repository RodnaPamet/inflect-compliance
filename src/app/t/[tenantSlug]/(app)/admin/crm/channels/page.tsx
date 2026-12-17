import { getTranslations } from 'next-intl/server';

import { listCrmChannelConnections } from '@/app-layer/usecases/crm/channel-connections';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { toWire } from '@/lib/crm/accounting/screens';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { ChannelConnectionsClient } from './ChannelConnectionsClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's mailboxes and calendars: a page of CRM's section of the admin console
 * (Inflect Business P08.1b, U24). A sales manager connects a team mailbox or
 * a calendar, turns each kind of access on or off, names the people it is
 * shared with, checks the grant, pauses synchronisation and revokes the
 * connection. Gated here before the read (`admin.view` and
 * `crm.team_manage`, the key every channel route takes); the section's layout
 * has already asked the module gate.
 */
export default async function CrmChannelSettingsPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/channels', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const { connections, truncated } = await listCrmChannelConnections(ctx, { includeRevoked: true });
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-channels-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.channels.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.channels.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.channels.intro')}</p>
            </div>
            <ChannelConnectionsClient initial={{ connections: connections.map((c) => toWire(c)), truncated }} />
        </div>
    );
}
