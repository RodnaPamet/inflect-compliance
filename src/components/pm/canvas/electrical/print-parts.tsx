/**
 * What an electrical design prints beside its drawing (Islestone module A34g;
 * Islestone's `src/components/canvas/electrical/ElectricalPrintSections.tsx`,
 * sub-phase 4.6d, same licensor; its owner decision 408): the title block, the
 * string table with its commissioning columns left to fill in, and the bill of
 * materials, worded as the side panel and the CSV are (`table-words.ts`), and the
 * plain table and section they are printed in. A printed page is no spreadsheet,
 * so a text is printed as it was typed.
 *
 * Plain functions of the translator and the tables: the print view draws them on
 * the server, as it does the documentation pack's (A34h). The tables are real `<table>`s, whose rows a printer breaks between
 * pages and whose headings it repeats; `DataTable` sizes itself by script.
 */
import type { ReactNode } from 'react';

import { TITLE_BLOCK_FIELDS } from '@/lib/pm/electrical/spec';
import {
    BILL_OF_MATERIALS_COLUMNS,
    billOfMaterialsExport,
    STRING_TABLE_COLUMNS,
    stringTableExport,
    type ElectricalTableCell,
    type ElectricalTables,
} from '@/lib/pm/electrical/tables';
import { Heading } from '@inflect/ui/components/ui/typography';

import { billOfMaterialsWords, stringTableWords, type TableLanguage } from './table-words';

const CELL = 'border border-border-subtle px-1.5 py-1 text-left align-top';
export const PRINT_NOTE = 'text-xs text-content-muted';
/** A sentence in a box above what it is about. */
export const PRINT_NOTICE = 'rounded-md border border-border-subtle bg-bg-subtle p-2 text-xs text-content-default';

export function PrintSection({ id, title, breakBefore = false, children }: { id: string; title: string; breakBefore?: boolean; children: ReactNode }) {
    return (
        <section aria-labelledby={id} className={`space-y-tight ${breakBefore ? 'print:break-before-page' : ''}`}>
            <Heading level={2} id={id} className="print:break-after-avoid">
                {title}
            </Heading>
            {children}
        </section>
    );
}

/** A table to print. `rowHeadings`: its first column names each row, and it has no headings above. */
export function PrintTable({ label, headers, rows, rowHeadings = false }: { label: string; headers?: readonly string[]; rows: ReadonlyArray<readonly string[]>; rowHeadings?: boolean }) {
    return (
        <div className="overflow-x-auto print:overflow-visible">
            <table aria-label={label} className={`border-collapse text-xs text-content-default ${rowHeadings ? '' : 'w-full'}`}>
                {headers && (
                    <thead>
                        <tr>
                            {headers.map((heading, i) => (
                                <th key={i} scope="col" className={`${CELL} align-bottom font-semibold`}>
                                    {heading}
                                </th>
                            ))}
                        </tr>
                    </thead>
                )}
                <tbody>
                    {rows.map((row, r) => (
                        <tr key={r} className="print:break-inside-avoid">
                            {row.map((cell, i) =>
                                rowHeadings && i === 0 ? (
                                    <th key={i} scope="row" className={`${CELL} font-semibold`}>
                                        {cell}
                                    </th>
                                ) : (
                                    <td key={i} className={CELL}>
                                        {cell}
                                    </td>
                                ),
                            )}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** An exported table's rows as a page says them: numbers in the reader's language. */
export function printedRows(rows: ReadonlyArray<readonly ElectricalTableCell[]>, { number }: TableLanguage): string[][] {
    return rows.map((row) => row.map((cell) => (cell.kind === 'empty' ? '' : cell.kind === 'number' ? number(cell.value) : cell.value)));
}

export function TitleBlockSection({ language: { t }, tables: { titleBlock } }: { language: TableLanguage; tables: ElectricalTables }) {
    const title = t('titleBlock.heading');
    return (
        <PrintSection id="electrical-print-title-block" title={title}>
            {titleBlock ? (
                <PrintTable label={title} rowHeadings rows={TITLE_BLOCK_FIELDS.map((field) => [t(`titleBlock.${field}`), titleBlock[field] ?? ''])} />
            ) : (
                <p className={PRINT_NOTE}>{t('print.withoutTitleBlock')}</p>
            )}
        </PrintSection>
    );
}

export function StringTableSection({ language, tables }: { language: TableLanguage; tables: ElectricalTables }) {
    const { t } = language;
    const title = t('tables.strings.heading');
    const table = stringTableExport(tables.stringTable, stringTableWords(language), { spreadsheet: false });
    return (
        <PrintSection id="electrical-print-strings" title={title} breakBefore>
            {table.rows.length > 0 ? (
                <PrintTable label={title} headers={STRING_TABLE_COLUMNS.map((_, i) => table.header[i] ?? '')} rows={printedRows(table.rows, language)} />
            ) : (
                <p className={PRINT_NOTE}>{t('tables.strings.empty')}</p>
            )}
        </PrintSection>
    );
}

export function BillOfMaterialsSection({ language, tables: { billOfMaterials }, title }: { language: TableLanguage; tables: ElectricalTables; title: string }) {
    const { t, number } = language;
    const table = billOfMaterialsExport(billOfMaterials, billOfMaterialsWords(language), { spreadsheet: false });
    return (
        <PrintSection id="electrical-print-bill" title={title}>
            {billOfMaterials.conductorMarginPct > 0 && <p className={PRINT_NOTE}>{t('print.marginApplied', { margin: number(billOfMaterials.conductorMarginPct) })}</p>}
            {table.rows.length > 0 ? (
                <PrintTable label={title} headers={BILL_OF_MATERIALS_COLUMNS.map((_, i) => table.header[i] ?? '')} rows={printedRows(table.rows, language)} />
            ) : (
                <p className={PRINT_NOTE}>{t('tables.bill.empty')}</p>
            )}
        </PrintSection>
    );
}
