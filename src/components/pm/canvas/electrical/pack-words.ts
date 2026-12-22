/**
 * How an electrical design's documentation pack is worded (Islestone module A34h;
 * Islestone's `src/components/canvas/electrical/pack-words.ts`, sub-phase 4.6g,
 * same licensor; its owner decisions 408 and 593): the system data's lines, a
 * device's row and an underlay's. One module for the pack's print view, on the
 * server, and its PDF, in the worker, so the two say the same; both read the side
 * panel's own words for a value and a symbol. Pure.
 */
import { PACK_PDF_UNDERLAYS_MAX, PACK_PDF_UNDERLAYS_READ_TOTAL_MAX_BYTES, type ElectricalPack, type PackDevice, type PackUnderlayLine } from '@/lib/pm/electrical/pack';

import { ratingText, type TableLanguage } from './table-words';

const BYTES_PER_MB = 1024 * 1024;
const productOf = (d: { manufacturer?: string; model?: string }) => [d.manufacturer, d.model].filter((v) => v !== undefined).join(' ');

/** The system data's lines, each a name and a value: sums of the values typed, never a check. */
export function systemDataLines({ t, number }: TableLanguage, { system: s }: ElectricalPack): Array<[string, string]> {
    const absent = t('pack.system.absent');
    const counted = s.pvModules > 0 || s.pvModulesUncounted === 0 ? number(s.pvModules) : absent;
    const moduleType = (m: ElectricalPack['system']['moduleTypes'][number]) =>
        `${productOf(m)}${m.pmaxWp === undefined ? '' : ` (${number(m.pmaxWp)} ${t('units.Wp')})`}`.trim() || t('tables.bill.unspecified');
    const sum = (value: number | undefined, unit: string, partial: boolean) => (value === undefined ? t('tables.notComputed') : `${number(value)} ${unit}${partial ? ` ${t('pack.system.partial')}` : ''}`);
    return [
        [t('pack.system.modules'), s.pvModulesUncounted > 0 ? `${counted} (${t('pack.system.modulesUncounted', { count: s.pvModulesUncounted })})` : counted],
        [t('pack.system.moduleTypes'), s.moduleTypes.length === 0 ? absent : s.moduleTypes.map(moduleType).join('; ')],
        [t('pack.system.strings'), number(s.strings)],
        [t('pack.system.peakPower'), sum(s.dcPeakPowerWp === undefined ? undefined : s.dcPeakPowerWp / 1000, t('pack.system.kwp'), s.dcPeakPowerPartial)],
        [t('pack.system.inverters'), number(s.inverters)],
        [t('pack.system.inverterPower'), sum(s.inverterAcPowerKw, t('units.kW'), s.inverterAcPowerPartial)],
        [t('pack.system.batteries'), number(s.batteries)],
    ];
}

/** The device tables' columns, in order. */
export const PACK_DEVICE_COLUMNS = ['designation', 'item', 'product', 'location', 'values'] as const;

/** One device's row: its designation, its symbol's name, its product, its location and every other value it carries. */
export function deviceRow(language: TableLanguage, d: PackDevice): string[] {
    return [d.designation, language.t(`symbols.${d.symbol}`), productOf(d), d.location ?? '', d.values.map((v) => ratingText(language, v.name, v.value)).join(', ')];
}

/** The underlays table's columns, in order: its number in drawing order, its file, whether it is drawn. */
export const PACK_UNDERLAY_COLUMNS = ['number', 'name', 'state'] as const;

/** One underlay's row: its number, its file's name (or that it names none of the canvas's files), and whether it is drawn or why not. */
export function underlayRow({ t, number }: TableLanguage, index: number, line: PackUnderlayLine): string[] {
    const limits = line.state === 'overLimit' ? { max: PACK_PDF_UNDERLAYS_MAX, megabytes: PACK_PDF_UNDERLAYS_READ_TOTAL_MAX_BYTES / BYTES_PER_MB } : undefined;
    return [number(index + 1), line.name ?? t('pack.underlays.otherFile'), t(`pack.underlays.state.${line.state}`, limits)];
}

export const underlaysNotDrawn = (lines: readonly PackUnderlayLine[]): number => lines.filter((l) => l.state !== 'drawn').length;

/** What the pack does not hold, as its last section lists it. */
export function missingLines({ t }: TableLanguage, underlays: readonly PackUnderlayLine[]): string[] {
    const lines = (['mechanical', 'operation', 'tests', 'datasheets'] as const).map((part) => t(`pack.missing.${part}`));
    const notDrawn = underlaysNotDrawn(underlays);
    return notDrawn > 0 ? [...lines, t('pack.missing.underlays', { count: notDrawn })] : lines;
}
