import { BackAffordance } from '@/components/nav/BackAffordance';
import { ElectricalPrintSections } from '@/components/pm/canvas/electrical/ElectricalPrintSections';
import { PagePrintView } from '@/components/pm/pages/print/PagePrintView';
import { pagePrintContext } from '@/lib/pm/server/page-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM page's print view (Islestone module A27c; Islestone's
 * `/pages/<id>/print`, sub-phase 4.1e; its owner decision 365). Opening it is
 * audited `PAGE_EXPORTED`. A page the reader may not see is a 404. An electrical
 * design is its drawing and tables (A34g; its sub-phase 4.6d).
 */
export default async function PmPagePrintPage({ params }: { params: Promise<{ tenantSlug: string; pageId: string }> }) {
    const { tenantSlug, pageId } = await params;
    const page = await pagePrintContext(tenantSlug, pageId);
    return (
        <>
            <BackAffordance />
            <PagePrintView page={page}>{page.electrical && <ElectricalPrintSections pageId={page.id} title={page.title} records={page.electrical.records} />}</PagePrintView>
        </>
    );
}
