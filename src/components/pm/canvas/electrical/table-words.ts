/**
 * How the string table and the bill of materials are worded (Islestone module
 * A34e; Islestone's `src/components/canvas/electrical/table-words.ts`, sub-phase
 * 4.6d, same licensor; its owner decision 408): their column headings,
 * an input, a fuse, a cable, a line's item and description. One module for the
 * side panel and the CSV the browser makes, so the two say the same, numbers in
 * the reader's language. Pure: the caller hands in its translator for
 * `modules.pm.electrical` (`useTranslations` in the browser, `getTranslations`
 * on the server) and its language.
 */
import { optionKey } from '@/lib/pm/electrical/equipment';
import { ELECTRICAL_FIELDS, type ElectricalFieldSpec, type ElectricalSymbolId } from '@/lib/pm/electrical/spec';
import {
    BILL_OF_MATERIALS_COLUMNS,
    STRING_TABLE_COLUMNS,
    type BillOfMaterialsWords,
    type StringTableCable,
    type StringTableWords,
} from '@/lib/pm/electrical/tables';

/** A translator rooted at `modules.pm.electrical` (next-intl's, in either world). */
export interface ElectricalTranslator {
    (key: string, values?: Record<string, string | number>): string;
    has(key: string): boolean;
}

/** The translator with the reader's own way of writing a number. */
export interface TableLanguage {
    t: ElectricalTranslator;
    number: (n: number) => string;
}
export function tableLanguage(t: ElectricalTranslator, locale: string): TableLanguage {
    const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    return { t, number: (n) => format.format(n) };
}

const join = (parts: ReadonlyArray<string | undefined | false>, sep = ' ') => parts.filter((p): p is string => typeof p === 'string' && p !== '').join(sep);

/** A value with its unit, or an option's name: what a rating line says. */
export function ratingText({ t, number }: TableLanguage, name: string, value: number | string): string {
    const spec = ELECTRICAL_FIELDS[name as keyof typeof ELECTRICAL_FIELDS] as ElectricalFieldSpec | undefined;
    const label = t.has(`fields.${name}`) ? t(`fields.${name}`) : name;
    if (spec?.kind === 'number' && typeof value === 'number') {
        const unit = spec.unit === 'count' || spec.unit === 'ratio' ? '' : t.has(`units.${spec.unit}`) ? t(`units.${spec.unit}`) : spec.unit;
        return `${label} ${join([number(value), unit])}`;
    }
    const key = `options.${name}.${optionKey(String(value))}`;
    return `${label} ${t.has(key) ? t(key) : String(value)}`;
}

function symbolName(t: ElectricalTranslator, symbol: ElectricalSymbolId): string {
    return t(`symbols.${symbol}`);
}

/** A cable as one phrase: its designation, type, cores × cross-section, material and length. */
export function cableText({ t, number }: TableLanguage, c: StringTableCable): string {
    const size = c.crossSectionMm2 ? `${c.cores !== undefined ? `${c.cores}×` : ''}${c.crossSectionMm2} ${t('units.mm2')}` : undefined;
    return join([c.designation, c.cableType, size, c.material, c.lengthM !== undefined ? `${number(c.lengthM)} ${t('units.m')}` : undefined]);
}

/** The string table's words. */
export function stringTableWords(language: TableLanguage): StringTableWords {
    const { t, number } = language;
    return {
        header: Object.fromEntries(STRING_TABLE_COLUMNS.map((c) => [c, t(`tables.strings.columns.${c}`)])) as StringTableWords['header'],
        input: (input) => {
            const n = /^mppt-(\d+)$/.exec(input.terminalId)?.[1];
            const which = n ? t('tables.strings.mppt', { n }) : t('tables.strings.pvInput');
            return join([input.designation || symbolName(t, input.symbol), which]);
        },
        fuse: (fuse) => join([fuse.designation, fuse.ratedCurrentA !== undefined ? `${number(fuse.ratedCurrentA)} ${t('units.A')}` : undefined]),
        cable: (cable) => cableText(language, cable),
        module: (row) => join([row.manufacturer, row.model]),
        layout: (layout) => t('tables.strings.layout', { name: layout.designation || t('tables.strings.unnamedLayout'), count: layout.modules }),
    };
}

/** The bill of materials' words. */
export function billOfMaterialsWords(language: TableLanguage): BillOfMaterialsWords {
    const { t } = language;
    return {
        header: Object.fromEntries(BILL_OF_MATERIALS_COLUMNS.map((c) => [c, t(`tables.bill.columns.${c}`)])) as BillOfMaterialsWords['header'],
        item: (line) => (line.kind === 'conductor' ? t('tables.bill.cable', { system: t(`options.system.${line.system}`) }) : symbolName(t, line.symbol)),
        description: (line) => {
            if (line.kind === 'conductor') {
                const size = line.crossSectionMm2 ? `${line.cores !== undefined ? `${line.cores}×` : ''}${line.crossSectionMm2} ${t('units.mm2')}` : undefined;
                return join([line.cableType, size, line.material]) || t('tables.bill.unspecified');
            }
            const product = join([line.manufacturer, line.model]);
            if (product) return product;
            return line.ratings.map((r) => ratingText(language, r.name, r.value)).join(', ') || t('tables.bill.unspecified');
        },
        unit: (line) => (line.kind === 'conductor' ? t('units.m') : t('tables.bill.pieces')),
        note: (line) =>
            line.kind === 'conductor'
                ? join([line.unmeasured > 0 ? t('tables.bill.unmeasured', { count: line.unmeasured }) : undefined], '; ')
                : join([line.uncounted > 0 ? t('tables.bill.uncounted', { count: line.uncounted }) : undefined], '; '),
    };
}
