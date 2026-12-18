import { getTranslations } from 'next-intl/server';

import { listCrmBookingSchedules } from '@/app-layer/usecases/crm/booking-schedules';
import { listCrmChannelConnections } from '@/app-layer/usecases/crm/channel-connections';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { toWire } from '@/lib/crm/accounting/screens';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { BookingSchedulesClient } from './BookingSchedulesClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's booking schedules: a page of CRM's section of the admin console
 * (Inflect Business P08.3c, U24). A sales manager sets, for a host on one of
 * the host's calendars, the hours a customer may be offered (in the host's
 * zone), the days closed, the meeting length, buffers, notice and horizon,
 * and how long a held time waits for the customer to confirm; pauses
 * booking; and archives a schedule. Gated here before the read (`admin.view`
 * and `crm.team_manage`, the key every schedule route takes); the section's
 * layout has already asked the module gate.
 */
export default async function CrmBookingSchedulesPage({
    params,
}: {
    params: Promise<{ tenantSlug: string }>;
}) {
    const gate = await gateAdminPage('/admin/crm/booking-schedules', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const [{ items }, { connections }] = await Promise.all([
        listCrmBookingSchedules(ctx, { includeInactive: true }),
        listCrmChannelConnections(ctx, { includeRevoked: false }),
    ]);
    const calendars = connections
        .filter((c) => c.kind === 'CALENDAR' && !c.revoked)
        .map((c) => ({ id: c.id, label: c.connectionLabel, assigneeUserIds: [...c.assigneeUserIds] }));
    const t = await getTranslations('modules');
    const ta = await getTranslations('admin');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-crm-booking-schedules-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: ta('title'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crm.settings.bookingSchedules.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('crm.settings.bookingSchedules.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.bookingSchedules.intro')}</p>
            </div>
            <BookingSchedulesClient initial={{ items: items.map((s) => toWire(s)) }} calendars={calendars} />
        </div>
    );
}
