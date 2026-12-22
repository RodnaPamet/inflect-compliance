/**
 * The time export as an Excel workbook (Islestone module A20g; Islestone's
 * `src/lib/time/export-xlsx.ts`, same licensor; its owner decision 275): the
 * table the CSV is written from, as one sheet, through `write-excel-file`
 * 4.1.1 (MIT, as its one dependency `fflate` is), pinned as Islestone pins it.
 *
 *   - A text is a string cell, never a formula: the writer makes a formula only
 *     of `type: 'Formula'`, which nothing here passes. It carries the CSV's
 *     prefix all the same (`neutralizeCsvCell`), so a workbook saved back as CSV
 *     stays safe, as in Islestone.
 *   - Numbers and dates are typed: hours to two decimals, money to its
 *     currency's minor digits, days as `yyyy-mm-dd`.
 *
 * Server only: the writer's Node entry imports Node's modules.
 */
import writeXlsxFile from 'write-excel-file/node';
import type { Cell, Row } from 'write-excel-file/node';

import { neutralizeCsvCell } from '@/lib/csv/format-csv';

import type { TimeExportCell, TimeExportTable } from './export';

function cellOf(cell: TimeExportCell): Cell {
    switch (cell?.kind) {
        case undefined:
            return null;
        case 'text':
            return { value: neutralizeCsvCell(cell.value), type: String };
        case 'number':
            return { value: cell.value, type: Number, format: cell.decimals === 0 ? '0' : `0.${'0'.repeat(cell.decimals)}` };
        case 'date':
            return { value: new Date(`${cell.value}T00:00:00.000Z`), type: Date, format: 'yyyy-mm-dd' };
    }
}

/** The table as an `.xlsx` workbook of one sheet, its header in view. */
export async function timeExportWorkbook(table: TimeExportTable, sheet: string): Promise<Uint8Array<ArrayBuffer>> {
    const header: Row = table.header.map((h) => ({ value: neutralizeCsvCell(h), type: String, fontWeight: 'bold' }));
    const file = await writeXlsxFile([header, ...table.rows.map((r) => r.map(cellOf))], { sheet, stickyRowsCount: 1 }).toBuffer();
    return new Uint8Array(file);
}
