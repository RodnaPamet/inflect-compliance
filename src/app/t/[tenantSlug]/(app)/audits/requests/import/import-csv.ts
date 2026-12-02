/**
 * Read an evidence-request CSV into the rows `POST …/evidence-requests/import`
 * takes (#6039, 10b). Pure, so the page and its tests share one reading.
 *
 * The columns are fixed English keys, read literally (a file reads the same in
 * every language), and match the export where the two overlap:
 *
 *   title, description, due_date, control_code, requester_emails, requestee_emails
 *
 * People are named by email, several in one cell separated by `;`. Only `title`
 * is required; a row without one is counted, not sent. Everything else a row
 * says is the server's to judge, row by row: an unknown person, a bad date or a
 * control code that matches nothing refuses that row and never the file.
 */
import { parseCsvRecords } from '@/lib/csv/parse-csv';

/** The columns the importer reads, in the order the template writes them. */
export const IMPORT_COLUMNS = [
    'title',
    'description',
    'due_date',
    'control_code',
    'requester_emails',
    'requestee_emails',
] as const;

/** At most this many rows in one import; the server refuses the whole file above it. */
export const IMPORT_MAX_ROWS = 500;

export interface ParsedRequestRow {
    title: string;
    description?: string;
    dueDate?: string;
    controlCode?: string;
    requesterEmails: string[];
    requesteeEmails: string[];
}

export interface ParsedRequestFile {
    rows: ParsedRequestRow[];
    /** Data rows with no title, left out of `rows`. */
    untitled: number;
    /** Header cells the importer does not read; shown so a misspelt column is not silently ignored. */
    unknownColumns: string[];
    /** The header has no `title` column, so nothing in the file can be imported. */
    missingTitleColumn: boolean;
}

function emails(cell: string | undefined): string[] {
    if (!cell) return [];
    return [...new Set(cell.split(';').map((e) => e.trim()).filter(Boolean))];
}

/** The header row, lowercased and trimmed, as `parseCsvRecords` reads it. */
function headerOf(text: string): string[] {
    const firstLine = text.replace(/^﻿/, '').split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
    return firstLine.split(',').map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase()).filter(Boolean);
}

export function parseRequestCsv(text: string): ParsedRequestFile {
    // A spreadsheet's UTF-8 export starts with a byte-order mark, which would
    // otherwise become part of the first column's name.
    const clean = text.replace(/^﻿/, '');
    const header = headerOf(clean);
    const known = new Set<string>(IMPORT_COLUMNS);
    const unknownColumns = header.filter((h) => !known.has(h));
    const missingTitleColumn = header.length > 0 && !header.includes('title');

    const records = parseCsvRecords(clean);
    let untitled = 0;
    const rows: ParsedRequestRow[] = [];
    for (const rec of records) {
        const title = rec.title ?? '';
        if (!title) {
            untitled += 1;
            continue;
        }
        const row: ParsedRequestRow = {
            title,
            requesterEmails: emails(rec.requester_emails),
            requesteeEmails: emails(rec.requestee_emails),
        };
        if (rec.description) row.description = rec.description;
        if (rec.due_date) row.dueDate = rec.due_date;
        if (rec.control_code) row.controlCode = rec.control_code;
        rows.push(row);
    }
    return { rows, untitled, unknownColumns, missingTitleColumn };
}

/** A one-row template, with the header the importer reads. */
export function importTemplateCsv(): string {
    return [
        IMPORT_COLUMNS.join(','),
        'Access review evidence,Last quarter\'s user access review and its sign-off,2026-12-31,A.5.18,,client@example.com',
    ].join('\n');
}
