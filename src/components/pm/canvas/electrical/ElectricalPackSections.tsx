/**
 * An electrical design's documentation pack, printed (Islestone module A34h;
 * Islestone's file of the same name, sub-phase 4.6g, same licensor; its owner
 * decisions 408 and 593): what the pack is and is not, the title block, the system
 * data, the drawing with its underlays, the string table with its commissioning
 * columns left to fill in, the equipment by section, the protective earth
 * conductors, the equipment list, the canvas's files and what the pack does not
 * hold. Read on the server from the stored records, and worded as the PDF is
 * (`pack-words.ts`). No check's result is printed.
 *
 * An underlay whose file has no checked preview copy to show is left out of the
 * drawing, so the browser never asks for it, and named under it.
 *
 * A server component: the drawing alone is the browser's, loaded on demand.
 */
import { getLocale, getTranslations } from 'next-intl/server';

import { formatBytes } from '@/lib/format-bytes';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { electricalPackOf, PACK_DEVICE_SECTION_IDS } from '@/lib/pm/electrical/pack';
import type { ElectricalPackPrintData } from '@/lib/pm/pages/types';
import { Heading } from '@inflect/ui/components/ui/typography';

import { ElectricalPrintDrawing } from './ElectricalPrintDrawing';
import { deviceRow, missingLines, PACK_DEVICE_COLUMNS, PACK_UNDERLAY_COLUMNS, systemDataLines, underlayRow } from './pack-words';
import { BillOfMaterialsSection, PRINT_NOTE, PRINT_NOTICE, PrintSection, PrintTable, StringTableSection, TitleBlockSection } from './print-parts';
import { cableText, drawingHeading, tableLanguage, type ElectricalTranslator } from './table-words';

export async function ElectricalPackSections({ pageId, title, records, pack: { datasheets, underlays } }: { pageId: string; title: string; records: readonly CanvasRecord[]; pack: ElectricalPackPrintData }) {
    const t = (await getTranslations('modules.pm.electrical')) as unknown as ElectricalTranslator;
    const locale = await getLocale();
    const language = tableLanguage(t, locale);
    const pack = electricalPackOf(records);
    const leftOut = new Set(underlays.filter((u) => u.state !== 'drawn').map((u) => u.shapeId));
    return (
        <div className="space-y-section">
            <div className="space-y-tight">
                <p className="text-sm font-semibold text-content-emphasis">{t('pack.heading')}</p>
                <p className={PRINT_NOTICE}>{t('pack.notice')}</p>
                <p className={PRINT_NOTICE}>{t('print.notice')}</p>
            </div>
            <TitleBlockSection language={language} tables={pack.tables} />
            <PrintSection id="electrical-pack-system" title={t('pack.sections.system')}>
                <PrintTable label={t('pack.sections.system')} rowHeadings rows={systemDataLines(language, pack)} />
            </PrintSection>
            <PrintSection id="electrical-print-drawing" title={drawingHeading(t, records)} breakBefore>
                <ElectricalPrintDrawing pageId={pageId} records={records.filter((r) => !leftOut.has(r.id))} label={title} />
                {underlays.length > 0 && (
                    <div className="space-y-tight">
                        <Heading level={3}>{t('pack.underlays.heading')}</Heading>
                        <p className={PRINT_NOTE}>{t('pack.underlays.intro')}</p>
                        <PrintTable label={t('pack.underlays.heading')} headers={PACK_UNDERLAY_COLUMNS.map((c) => t(`pack.underlays.columns.${c}`))} rows={underlays.map((u, i) => underlayRow(language, i, u))} />
                    </div>
                )}
            </PrintSection>
            <StringTableSection language={language} tables={pack.tables} />
            {PACK_DEVICE_SECTION_IDS.map((section) => {
                const name = t(`pack.sections.${section}`);
                const devices = pack.devices[section];
                return (
                    <PrintSection key={section} id={`electrical-pack-${section}`} title={name}>
                        {devices.length > 0 ? (
                            <PrintTable label={name} headers={PACK_DEVICE_COLUMNS.map((c) => t(`pack.devices.columns.${c}`))} rows={devices.map((d) => deviceRow(language, d))} />
                        ) : (
                            <p className={PRINT_NOTE}>{t('pack.devices.empty')}</p>
                        )}
                        {section === 'earthing' && (
                            <div className="space-y-tight">
                                <Heading level={3}>{t('pack.earthingConductors.heading')}</Heading>
                                {pack.earthingConductors.length > 0 ? (
                                    <PrintTable
                                        label={t('pack.earthingConductors.heading')}
                                        headers={[t('pack.devices.columns.designation'), t('pack.earthingConductors.cable')]}
                                        rows={pack.earthingConductors.map((c) => [c.designation, cableText(language, c)])}
                                    />
                                ) : (
                                    <p className={PRINT_NOTE}>{t('pack.earthingConductors.empty')}</p>
                                )}
                            </div>
                        )}
                    </PrintSection>
                );
            })}
            <BillOfMaterialsSection language={language} tables={pack.tables} title={t('pack.sections.equipment')} />
            <PrintSection id="electrical-pack-datasheets" title={t('pack.sections.datasheets')}>
                <p className={PRINT_NOTE}>{t('pack.datasheets.intro')}</p>
                {datasheets.length > 0 ? (
                    <PrintTable
                        label={t('pack.sections.datasheets')}
                        headers={(['name', 'size', 'state'] as const).map((c) => t(`pack.datasheets.columns.${c}`))}
                        rows={datasheets.map((d) => [d.name, formatBytes(d.bytes, locale), t(`pack.datasheets.state.${d.state}`)])}
                    />
                ) : (
                    <p className={PRINT_NOTE}>{t('pack.datasheets.empty')}</p>
                )}
            </PrintSection>
            <PrintSection id="electrical-pack-missing" title={t('pack.sections.missing')}>
                <ul className="list-disc space-y-tight pl-5 text-xs">
                    {missingLines(language, underlays).map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
            </PrintSection>
        </div>
    );
}
