import { getTranslations } from 'next-intl/server';

import { PageTreeView } from '@/components/pm/pages/PageTreeView';
import { pageTreePageContext } from '@/lib/pm/server/page-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM project's Pages: its page tree (Islestone module A24; Islestone's
 * `/projects/<key>/pages`, sub-phase 4.1a). An unknown or invisible project is
 * a 404.
 */
export default async function PmProjectPagesPage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const t = await getTranslations('modules.pm.pages');
    const { scope, children, affordances, trees, electricalDesign } = await pageTreePageContext(tenantSlug, decodeURIComponent(projectKey), t('workspaceTitle'));
    return <PageTreeView scope={scope} initialChildren={children} affordances={affordances} trees={trees} electricalDesign={electricalDesign} back={{ smart: true }} />;
}
