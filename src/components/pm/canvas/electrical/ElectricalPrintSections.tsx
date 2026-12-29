/**
 * An electrical design's print view (Islestone module A34g; Islestone's file of
 * the same name, sub-phase 4.6d, same licensor; its owner decision 408): what the
 * tables are, the title block, the drawing, the string table and the bill of
 * materials, each read on the server from the stored records by the functions the
 * side panel runs. No check's result is printed, so none is taken for a
 * verification (its decision 407).
 *
 * A server component: the drawing alone is the browser's, loaded on demand.
 */
import { getLocale, getTranslations } from 'next-intl/server';

import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { electricalTablesOf } from '@/lib/pm/electrical/tables';

import { ElectricalPrintDrawing } from './ElectricalPrintDrawing';
import { BillOfMaterialsSection, PRINT_NOTICE, PrintSection, StringTableSection, TitleBlockSection } from './print-parts';
import { drawingHeading, tableLanguage, type ElectricalTranslator } from './table-words';

export async function ElectricalPrintSections({ pageId, title, records }: { pageId: string; title: string; records: readonly CanvasRecord[] }) {
    const t = (await getTranslations('modules.pm.electrical')) as unknown as ElectricalTranslator;
    const language = tableLanguage(t, await getLocale());
    const tables = electricalTablesOf(records);
    return (
        <div className="space-y-section">
            <p className={PRINT_NOTICE}>{t('print.notice')}</p>
            <TitleBlockSection language={language} tables={tables} />
            <PrintSection id="electrical-print-drawing" title={drawingHeading(t, records)} breakBefore>
                <ElectricalPrintDrawing pageId={pageId} records={records} label={title} />
            </PrintSection>
            <StringTableSection language={language} tables={tables} />
            <BillOfMaterialsSection language={language} tables={tables} title={t('tables.bill.heading')} />
        </div>
    );
}
