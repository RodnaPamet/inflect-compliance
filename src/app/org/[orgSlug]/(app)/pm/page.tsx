import { notFound } from 'next/navigation';
import { OrgModuleOverview } from '@/components/modules/OrgModuleOverview';
import { orgModulePageWorkspaces } from '@/lib/server/org-module-page.server';
import type { OrgModuleWorkspace } from '@/lib/server/org-modules.server';

export const dynamic = 'force-dynamic';

/** The organization's workspaces using PM (Islestone; module map, F1). */
export default async function OrgPMModulePage({ params }: { params: Promise<{ orgSlug: string }> }) {
    const { orgSlug } = await params;
    let workspaces: OrgModuleWorkspace[];
    try {
        workspaces = await orgModulePageWorkspaces(orgSlug, 'PM');
    } catch {
        notFound();
    }
    return <OrgModuleOverview module="PM" root="pm" workspaces={workspaces} />;
}
