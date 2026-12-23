/**
 * The PM module's settings → Project templates (Islestone module A7c3b;
 * decision 822). Gated before anything is read: the module gate in the
 * section's layout, then `pm_admin.view` here. The writes the page offers are
 * the predicates the usecases assert (`templateAffordances`), asked here.
 */
import { templateAffordances } from '@/app-layer/policies/pm/template';
import { ProjectTemplatesSettings } from '@/components/pm/settings/ProjectTemplatesSettings';
import { gateAdminPage } from '../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/pm/project-templates', params);
    if (!gate.allowed) return gate.forbidden;
    return <ProjectTemplatesSettings templates={templateAffordances(gate.ctx)} back={{ smart: true }} />;
}
