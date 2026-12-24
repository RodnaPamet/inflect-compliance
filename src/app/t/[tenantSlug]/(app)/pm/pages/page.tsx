import { getTranslations } from 'next-intl/server';

import { PageTreeView } from '@/components/pm/pages/PageTreeView';
import { pageTreePageContext } from '@/lib/pm/server/page-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Workspace pages: the page tree that belongs to no project
 * (Islestone module A24; Islestone's `/pages`, sub-phase 4.1a).
 */
export default async function PmPagesPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const t = await getTranslations('modules.pm.pages');
    const { scope, children, affordances, trees, electricalDesign } = await pageTreePageContext(tenantSlug, null, t('workspaceTitle'));
    return <PageTreeView scope={scope} initialChildren={children} affordances={affordances} trees={trees} electricalDesign={electricalDesign} />;
}
