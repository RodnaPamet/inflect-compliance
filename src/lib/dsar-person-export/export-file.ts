/**
 * The file of a one-person export (F4 step 7): a ZIP with one JSON file per
 * part of the product and a cover file that lists them with their SHA-256,
 * every table with its count, and what was not read and why.
 *
 * Built in memory from the collected sections, which are bounded by the
 * reader's row cap, so the file is bounded too. Nothing here stores, logs or
 * sends anything.
 *
 * @module lib/dsar-person-export/export-file
 */
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import type { CollectedSection, NotRead } from './collect';

export type ExportPart = 'PLATFORM' | 'CRM' | 'ERP' | 'PM';

export interface ExportSummaryTable {
    model: string;
    column: string;
    use: string;
    rows: number;
    truncated: boolean;
    sealedBy?: string;
}

/** What an export holds, by counts only: stored on its row and shown before release. */
export interface ExportSummary {
    parts: Partial<Record<ExportPart, { tables: ExportSummaryTable[]; notRead: NotRead[] }>>;
    /** File name in the ZIP to its SHA-256. */
    files: Record<string, string>;
    /** Rows across every table. */
    totalRows: number;
    /** Any table was cut at the reader's cap. */
    truncated: boolean;
    /** The accounts the export is about (its own, an employment's): none of them may release it. */
    subjectAccounts: string[];
}

export interface BuiltExport {
    bytes: Buffer;
    sha256: string;
    summary: ExportSummary;
    /** The restricted keys of the sealed tables that hold rows. */
    sealedBy: string[];
}

export interface ExportCover {
    tenantId: string;
    requestId: string;
    subjectKind: string;
    preparedAt: Date;
}

const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** JSON for a row: dates as ISO text, big numbers and decimals as text, bytes left out. */
function toJson(value: unknown): string {
    return JSON.stringify(
        value,
        (_key, v: unknown) => {
            if (typeof v === 'bigint') return v.toString();
            if (v instanceof Uint8Array) return undefined;
            if (v && typeof v === 'object' && 'toFixed' in v && typeof (v as { toString: unknown }).toString === 'function' && !(v instanceof Date)) {
                return (v as { toString(): string }).toString();
            }
            return v;
        },
        2,
    );
}

const FILE_OF: Readonly<Record<ExportPart, string>> = {
    PLATFORM: 'platform.json',
    CRM: 'crm.json',
    ERP: 'erp.json',
    PM: 'projects.json',
};

function coverText(cover: ExportCover, summary: ExportSummary): string {
    const lines = [
        'Everything this workspace holds about one person',
        '',
        `Workspace: ${cover.tenantId}`,
        `Request: ${cover.requestId} (${cover.subjectKind})`,
        `Prepared: ${cover.preparedAt.toISOString()}`,
        '',
        'Each part of the product is one JSON file. A table lists either the rows about the person,',
        'with their own fields, or the records that name them, with the role they are named in and',
        'the dates. Secrets and key material are never included.',
        '',
        'Files and their SHA-256:',
        ...Object.entries(summary.files).map(([name, hash]) => `  ${name}  ${hash}`),
        '',
    ];
    for (const [part, section] of Object.entries(summary.parts)) {
        if (!section) continue;
        lines.push(`${part}:`);
        for (const t of section.tables) {
            lines.push(`  ${t.model}.${t.column} (${t.use}): ${t.rows} row(s)${t.truncated ? ', MORE ROWS EXIST THAN WERE READ' : ''}`);
        }
        for (const n of section.notRead) {
            lines.push(`  not read: ${n.model}.${n.column}, ${n.reason}${n.note ? `: ${n.note}` : ''}`);
        }
        lines.push('');
    }
    if (summary.truncated) {
        lines.push('Some tables held more rows than one export reads. Ask the workspace for the rest.');
    }
    return `${lines.join('\n')}\n`;
}

/** Build the ZIP of the given parts. */
export async function buildPersonExportFile(
    cover: ExportCover,
    parts: Partial<Record<ExportPart, CollectedSection>>,
    subjectAccounts: readonly string[] = [],
): Promise<BuiltExport> {
    const zip = new JSZip();
    const summary: ExportSummary = { parts: {}, files: {}, totalRows: 0, truncated: false, subjectAccounts: [...subjectAccounts] };
    const sealedBy = new Set<string>();
    // A fixed date for every entry, so the same content makes the same bytes.
    const date = cover.preparedAt;
    for (const part of Object.keys(FILE_OF) as ExportPart[]) {
        const section = parts[part];
        if (!section) continue;
        const tables = section.tables.map((t) => ({
            model: t.model,
            column: t.column,
            use: t.use,
            rows: t.rows.length,
            truncated: t.truncated,
            ...(t.sealedBy ? { sealedBy: t.sealedBy } : {}),
        }));
        for (const t of section.tables) {
            summary.totalRows += t.rows.length;
            if (t.truncated) summary.truncated = true;
            if (t.sealedBy && t.rows.length > 0) sealedBy.add(t.sealedBy);
        }
        summary.parts[part] = { tables, notRead: section.notRead };
        const body = toJson({ part, tables: section.tables, notRead: section.notRead });
        summary.files[FILE_OF[part]] = sha256Hex(body);
        zip.file(FILE_OF[part], body, { date });
    }
    zip.file('README.txt', coverText(cover, summary), { date });
    const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return { bytes, sha256: sha256Hex(bytes), summary, sealedBy: [...sealedBy].sort() };
}
