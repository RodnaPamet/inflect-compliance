/**
 * PDF Report Types
 */
import type { ReportWording } from './wording';

export enum ReportType {
    AUDIT_READINESS = 'AUDIT_READINESS',
    RISK_REGISTER = 'RISK_REGISTER',
    GAP_ANALYSIS = 'GAP_ANALYSIS',
}

export type WatermarkMode = 'DRAFT' | 'FINAL' | 'NONE';

export interface ReportMeta {
    /**
     * The report's language and wording (#5996): every label the shared layout
     * prints comes from it. Built with `reportWording` in `./wording`.
     */
    wording: ReportWording;
    tenantName: string;
    reportTitle: string;
    reportSubtitle?: string;
    generatedAt: string;
    /** The IANA zone the document writes its times in, which it then has to name; UTC when absent. */
    timeZone?: string;
    framework?: string;
    watermark?: WatermarkMode;
    /** SHA-256 hash of report data (set after generation) */
    contentHash?: string;
    /**
     * The product a document names itself after, for one that is no compliance report:
     * a module's record or report, which is often made for a client (#6818). It says
     * nothing about being confidential, because nobody marked it so. Absent: a
     * compliance report, with the note and the footer it always had.
     */
    madeWith?: string;
}

export interface TableColumn {
    key: string;
    header: string;
    width: number;      // points
    align?: 'left' | 'center' | 'right';
}

export interface TableRenderOptions {
    headerBg?: string;
    headerColor?: string;
    altRowBg?: string;
    fontSize?: number;
    rowPadding?: number;
    startY?: number;
    /** Headings wrap within their column, and the header row grows to hold them; otherwise each is one line. */
    wrapHeader?: boolean;
    /** Lines between the columns too, for a table somebody writes in. */
    columnLines?: boolean;
}

export interface TotalsRow {
    /** Map of column key → display value for totals */
    values: Record<string, string>;
    /** Background color */
    bg?: string;
}

export interface GeneratePdfInput {
    type: ReportType;
    saveToFileRecord?: boolean;
    watermark?: WatermarkMode;
}

export interface SummaryMetric {
    label: string;
    value: string | number;
}

export interface DataSourceNote {
    source: string;
    description: string;
}
