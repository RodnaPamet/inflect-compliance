/**
 * The PM module's settings → Guests (Islestone module 8.4g): whether projects of this
 * workspace may let in people of other companies. Gated before anything is read: the
 * module gate in the section's layout, then `pm_admin.view` here. Whether the deployment
 * has guests is asked here; whether the person may change it comes with the settings.
 */
import { GuestsSettings } from '@/components/pm/settings/GuestsSettings';
import { isPmGuestsOpen } from '@/lib/pm/guests/switch';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/guests', params);
    if (!gate.allowed) return gate.forbidden;
    return <GuestsSettings open={isPmGuestsOpen()} back={{ smart: true }} />;
}
