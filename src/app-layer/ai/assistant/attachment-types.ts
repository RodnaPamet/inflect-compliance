/**
 * The charts and files under an answer, as the browser gets them. Imports
 * nothing: the browser reads it.
 *
 * @module ai/assistant/attachment-types
 */

interface AttachmentSource {
    readonly title: string;
    /** The read tool the figures or rows are from. */
    readonly source: string;
    /** The workspace has more of these than were read, or may have. */
    readonly partial: boolean;
    /** The read was narrowed: these are the records matching a filter, not all of them. */
    readonly filtered: boolean;
}

export interface ChartPoint {
    /** `null` for records with nothing in the field they are grouped by. */
    readonly label: string | null;
    readonly value: number;
}

export type ChartKind = 'bar' | 'share' | 'line';
export type ChartPeriod = 'day' | 'week' | 'month';

export interface ChartAttachment extends AttachmentSource {
    readonly type: 'chart';
    readonly kind: ChartKind;
    /** In a chart over time each label is the first day of its period, `YYYY-MM-DD`. */
    readonly points: readonly ChartPoint[];
    /** Set for a chart over time. */
    readonly every?: ChartPeriod;
    /** Groups past the most a chart shows, added together. */
    readonly rest?: { readonly groups: number; readonly value: number };
    /** `count` of records, `sum` of a field, or `figures` the result itself holds. */
    readonly measure: 'count' | 'sum' | 'figures';
    /** How many records were counted; 0 for `figures`. */
    readonly records: number;
    /** Records left out because the date or the number they are read by is missing. */
    readonly without: number;
}

export type FileCell = string | number | null;

export interface FileAttachment extends AttachmentSource {
    readonly type: 'file';
    readonly columns: readonly string[];
    readonly rows: ReadonlyArray<readonly FileCell[]>;
}

export type AnswerAttachment = ChartAttachment | FileAttachment;
