import { notFound } from 'next/navigation';
import { OrgModuleOverview } from '@/components/modules/OrgModuleOverview';
import { orgModulePageWorkspaces } from '@/lib/server/org-module-page.server';
import type { OrgModuleWorkspace } from '@/lib/server/org-modules.server';

export const dynamic = 'force-dynamic';

/** The organization's workspaces using CRM (Inflect Business P01.4). */
export default async function OrgCRMModulePage({ params }: { params: Promise<{ orgSlug: string }> }) {
    const { orgSlug } = await params;
    let workspaces: OrgModuleWorkspace[];
    try {
        workspaces = await orgModulePageWorkspaces(orgSlug, 'CRM');
    } catch {
        notFound();
    }
    return <OrgModuleOverview module="CRM" root="crm" workspaces={workspaces} />;
}
