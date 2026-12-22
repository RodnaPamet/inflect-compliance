/**
 * The PM module's settings → Projects (Islestone module A4b; decision 822).
 * Gated before anything is read: the module gate in the section's layout,
 * then `pm_admin.view` here. The writes the page offers are the
 * predicates the usecases assert (`workConfigAffordances`,
 * `templateAffordances`, `mayManageRates`, and `goalAffordances` for a project's initiative),
 * asked here.
 */
import { goalAffordances } from '@/app-layer/policies/pm/goal';
import { templateAffordances } from '@/app-layer/policies/pm/template';
import { mayManageRates } from '@/app-layer/policies/pm/time';
import { workConfigAffordances } from '@/app-layer/policies/pm/work-config';
import { ProjectsSettings } from '@/components/pm/settings/ProjectsSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/projects', params);
    if (!gate.allowed) return gate.forbidden;
    return (
        <ProjectsSettings
            affordances={workConfigAffordances(gate.ctx)}
            templates={templateAffordances(gate.ctx)}
            goals={goalAffordances(gate.ctx)}
            rates={mayManageRates(gate.ctx)}
            back={{ smart: true }}
        />
    );
}
