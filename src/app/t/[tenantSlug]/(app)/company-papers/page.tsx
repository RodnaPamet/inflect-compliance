/**
 * The company papers (Inflect Business P38): what a company with employees in
 * Bulgaria keeps about its workplace, personal data and yearly checks, each an
 * ordinary task that comes back. Read under the task list's own key; the page is
 * the compliance product's, so a workspace without it never gets here.
 */
import { getTenantCtx } from '@/app-layer/context';
import { getCompanyPapers } from '@/app-layer/usecases/company-papers';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { CompanyPapersClient } from './CompanyPapersClient';

export const dynamic = 'force-dynamic';

export default async function CompanyPapersPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const ctx = await getTenantCtx({ tenantSlug });
    if (!ctx.permissions.canRead || !ctx.appPermissions.tasks.view) return <ForbiddenPage />;
    const initial = await getCompanyPapers(ctx);
    return <CompanyPapersClient initial={initial} currentUserId={ctx.userId} />;
}
