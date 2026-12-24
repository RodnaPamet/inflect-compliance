import { BackAffordance } from '@/components/nav/BackAffordance';
import { PagePrintView } from '@/components/pm/pages/print/PagePrintView';
import { pagePrintContext } from '@/lib/pm/server/page-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM page's print view (Islestone module A27c; Islestone's
 * `/pages/<id>/print`, sub-phase 4.1e; its owner decision 365). Opening it is
 * audited `PAGE_EXPORTED`. A page the reader may not see is a 404.
 */
export default async function PmPagePrintPage({ params }: { params: Promise<{ tenantSlug: string; pageId: string }> }) {
    const { tenantSlug, pageId } = await params;
    const page = await pagePrintContext(tenantSlug, pageId);
    return (
        <>
            <BackAffordance />
            <PagePrintView page={page} />
        </>
    );
}
