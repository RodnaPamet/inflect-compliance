/**
 * The PM module's settings → Teams (Islestone module A4a; decision 822).
 * Gated before anything is read: the module gate in the section's layout,
 * then `pm_admin.view` here. The writes the page offers are the
 * predicates the usecases assert (`workConfigAffordances`), asked here.
 */
import { workConfigAffordances } from '@/app-layer/policies/pm/work-config';
import { TeamsSettings } from '@/components/pm/settings/TeamsSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/teams', params);
    if (!gate.allowed) return gate.forbidden;
    return <TeamsSettings affordances={workConfigAffordances(gate.ctx)} back={{ smart: true }} />;
}
