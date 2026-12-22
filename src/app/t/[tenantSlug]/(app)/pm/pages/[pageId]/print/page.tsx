import { BackAffordance } from '@/components/nav/BackAffordance';
import { ElectricalPackSections } from '@/components/pm/canvas/electrical/ElectricalPackSections';
import { ElectricalPrintSections } from '@/components/pm/canvas/electrical/ElectricalPrintSections';
import { PagePrintView } from '@/components/pm/pages/print/PagePrintView';
import { pagePrintContext } from '@/lib/pm/server/page-pages.server';

export const dynamic = 'force-dynamic';

/**
 * A PM page's print view (Islestone module A27c; Islestone's
 * `/pages/<id>/print`, sub-phase 4.1e; its owner decision 365). Opening it is
 * audited `PAGE_EXPORTED`. A page the reader may not see is a 404. An electrical
 * design is its drawing and tables (A34g; its sub-phase 4.6d), or with
 * `?view=pack` its documentation pack (A34h; its 4.6g).
 */
export default async function PmPagePrintPage({ params, searchParams }: { params: Promise<{ tenantSlug: string; pageId: string }>; searchParams: Promise<{ view?: string | string[] }> }) {
    const { tenantSlug, pageId } = await params;
    const { view } = await searchParams;
    const page = await pagePrintContext(tenantSlug, pageId, { pack: view === 'pack' });
    const drawing = page.electrical;
    const sections = drawing && { pageId: page.id, title: page.title, records: drawing.records };
    return (
        <>
            <BackAffordance />
            <PagePrintView page={page}>{sections && (drawing.pack ? <ElectricalPackSections {...sections} pack={drawing.pack} /> : <ElectricalPrintSections {...sections} />)}</PagePrintView>
        </>
    );
}
