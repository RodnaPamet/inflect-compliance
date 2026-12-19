import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { getOrgCtx } from '@/app-layer/context';
import { OrgModuleOverview } from '@/components/modules/OrgModuleOverview';
import { buttonVariants } from '@/components/ui/button-variants';
import { orgModuleWorkspaces, type OrgModuleWorkspace } from '@/lib/server/org-modules.server';

export const dynamic = 'force-dynamic';

/**
 * The organization's workspaces using CRM (Inflect Business P01.4), and, for
 * a portfolio viewer, the way to the organization's rule templates (P11.3b2).
 */
export default async function OrgCRMModulePage({ params }: { params: Promise<{ orgSlug: string }> }) {
    const { orgSlug } = await params;
    let workspaces: OrgModuleWorkspace[];
    let showTemplates: boolean;
    try {
        const ctx = await getOrgCtx({ orgSlug });
        workspaces = await orgModuleWorkspaces(ctx, 'CRM');
        showTemplates = ctx.permissions.canViewPortfolio;
    } catch {
        notFound();
    }
    const t = await getTranslations('modules');
    return (
        <OrgModuleOverview
            module="CRM"
            root="crm"
            workspaces={workspaces}
            actions={
                showTemplates ? (
                    <Link href={`/org/${orgSlug}/crm/templates`} className={buttonVariants({ variant: 'secondary' })} id="org-crm-rule-templates-link">
                        {t('crm.settings.templates.org.link')}
                    </Link>
                ) : undefined
            }
        />
    );
}
