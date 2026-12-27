/**
 * The PM module's settings, AI use (Islestone module 8.1c): how much AI the module used
 * here, month by month. Gated before anything is read: the module gate in the section's
 * layout, then `pm_admin.view` here.
 */
import { AiUseSettings } from '@/components/pm/settings/AiUseSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/ai-use', params);
    if (!gate.allowed) return gate.forbidden;
    return <AiUseSettings back={{ smart: true }} />;
}
