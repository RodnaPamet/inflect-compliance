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
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import { proposedTitle } from '@/lib/pm/canvas/work-items';
import { lineStyleOf } from '@/lib/pm/electrical/multi-line';
import { ELECTRICAL_FIELDS, type ElectricalFieldSpec, type ElectricalShapeProps, type ElectricalSymbolId } from '@/lib/pm/electrical/spec';
import {
    BILL_OF_MATERIALS_COLUMNS,
    STRING_TABLE_COLUMNS,
    type BillOfMaterialsLine,
    type BillOfMaterialsWords,
    type ElectricalTableCell,
    type StringTableCable,
    type StringTableRow,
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

/** What the drawing is called over a printed one: a single-line or a multi-line diagram, as its line style says. */
export function drawingHeading(t: ElectricalTranslator, records: readonly CanvasRecord[]): string {
    const lineStyle = lineStyleOf(records.find((r) => r.typeName === 'document')?.meta);
    return t(lineStyle === 'multiLine' ? 'print.multiLineDrawing' : 'print.drawing');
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
        // One with no name and no values yet is still a cable of the string: nothing at all would leave a stray separator.
        cable: (cable) => cableText(language, cable) || t('tables.bill.unspecified'),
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

/** An exported table's rows as a page says them: numbers in the reader's language. */
export function printedRows(rows: ReadonlyArray<readonly ElectricalTableCell[]>, { number }: TableLanguage): string[][] {
    return rows.map((row) => row.map((cell) => (cell.kind === 'empty' ? '' : cell.kind === 'number' ? number(cell.value) : cell.value)));
}

/** The title "Create work items" proposes for a symbol: install it, named by its designation and product. */
export function symbolItemTitle(t: ElectricalTranslator, props: ElectricalShapeProps): string {
    const product = join([props.manufacturer, props.model].map((v) => (typeof v === 'string' ? v : undefined)));
    return proposedTitle(t('tables.titles.symbol', { name: join([props.designation, symbolName(t, props.symbol)]), product: product && ` (${product})` }));
}

/** The title proposed for a string's row: mount and connect it. */
export function stringItemTitle(t: ElectricalTranslator, row: StringTableRow): string {
    const count = row.modulesInSeries === undefined ? undefined : (row.stringsInParallel ?? 1) * row.modulesInSeries;
    const modules = count === undefined ? '' : ` (${count} × ${join([row.manufacturer, row.model]) || symbolName(t, 'pv-module')})`;
    return proposedTitle(t('tables.titles.string', { name: row.designation || symbolName(t, row.symbol), modules }));
}

/** The title proposed for a line: supply it, its quantity and description. */
export function lineItemTitle(language: TableLanguage, line: BillOfMaterialsLine): string {
    const { t, number } = language;
    const words = billOfMaterialsWords(language);
    const quantity = line.kind === 'conductor' ? `${number(line.orderLengthM)} ${t('units.m')}` : number(line.quantity);
    return proposedTitle(t('tables.titles.line', { quantity, item: words.item(line), description: words.description(line) }));
}
