import { PageVersionsView } from '@/components/pm/pages/versions/PageVersionsView';
import { pageVersionsPageContext } from '@/lib/pm/server/page-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM page's versions (Islestone module A27b; Islestone's
 * `/pages/<id>/versions`, sub-phase 4.1e): the list, a version's content, save,
 * restore and compare. A page the reader may not see is a 404.
 */
export default async function PmPageVersionsPage({ params }: { params: Promise<{ tenantSlug: string; pageId: string }> }) {
    const { tenantSlug, pageId } = await params;
    return <PageVersionsView key={pageId} initial={await pageVersionsPageContext(tenantSlug, pageId)} back={{ smart: true }} />;
}
