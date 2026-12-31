import { getTranslations } from 'next-intl/server';

import { PageView } from '@/components/pm/pages/PageView';
import { pagePageContext } from '@/lib/pm/server/page-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM page (Islestone module A24; Islestone's `/pages/<id>`, sub-phase 4.1a),
 * at one address whatever tree it is in, so a move breaks no link. An unknown,
 * deleted or invisible page is a 404.
 */
export default async function PmPagePage({ params }: { params: Promise<{ tenantSlug: string; pageId: string }> }) {
    const { tenantSlug, pageId } = await params;
    const t = await getTranslations('modules.pm.pages');
    const { detail, trees, canvas, publicLink } = await pagePageContext(tenantSlug, pageId, t('workspaceTitle'));
    return <PageView key={detail.page.id} initialDetail={detail} trees={trees} canvas={canvas} publicLink={publicLink} back={{ smart: true }} />;
}
