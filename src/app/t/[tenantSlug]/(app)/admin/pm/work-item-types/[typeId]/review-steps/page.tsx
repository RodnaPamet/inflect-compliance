/**
 * The PM module's settings → a work item type's review steps (Islestone module
 * A13d4; Islestone's `settings/work-item-types/[typeId]/review-steps/page.tsx`,
 * same licensor). Gated before anything is read: the module gate in the
 * section's layout, then `pm_admin.view` here. The writes the page offers are
 * the predicates the usecases assert (`workConfigAffordances`), asked here.
 */
import { workConfigAffordances } from '@/app-layer/policies/pm/work-config';
import { WorkItemTypeReviewStepsSettings } from '@/components/pm/settings/WorkItemTypeReviewStepsSettings';
import { gateAdminPage } from '../../../../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

export default async function Page({ params }: { params: Promise<{ tenantSlug: string; typeId: string }> }) {
    const gate = await gateAdminPage('/admin/pm/work-item-types/[typeId]/review-steps', params);
    if (!gate.allowed) return gate.forbidden;
    const { typeId } = await params;
    return <WorkItemTypeReviewStepsSettings typeId={typeId} affordances={workConfigAffordances(gate.ctx)} back={{ smart: true }} />;
}
