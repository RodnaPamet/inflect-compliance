/**
 * The import's client-safe shapes (Islestone module A39a; Islestone's
 * `src/lib/import/types.ts`, sub-phase 5.5a, same licensor): what the routes
 * answer and Settings → Import reads. No server import. Jira's part is A39d's
 * (Islestone's sub-phase 5.5b), Linear's A40a's.
 */
import type { ImportCounts } from './counts';
import type { CsvColumnMapping, CsvMapping } from './csv-mapping';
import type { JiraCatalogue, JiraMapping } from './jira-mapping';
import type { LinearCatalogue, LinearMapping } from './linear-mapping';

export const WORK_IMPORT_STATUSES = ['MAPPING', 'CHECKING', 'CHECKED', 'IMPORTING', 'STOPPED', 'FAILED', 'COMPLETED', 'UNDOING', 'UNDONE', 'CANCELLED'] as const;
export type WorkImportStatusValue = (typeof WORK_IMPORT_STATUSES)[number];

/** The dry run's answer: "What the import will do" (decision 731). */
export interface ImportDryRunSummary {
    counts: ImportCounts;
    /** Planned refusals by code. */
    refused: Record<string, number>;
    /** Rows written without a parent their cell named, by why. */
    notes: Record<string, number>;
    /** Items whose source key is kept, and those that take a new number in its project. */
    keys: { kept: number; renumbered: number };
    /** Rows the file holds (staged). */
    rows: number;
    /** Open items missing a required field: the import does not start while any is (decision 738). */
    blocking: number;
    /** Values of the file the mapping can map: status, type and priority values found. */
    values: { statuses: string[]; types: string[]; priorities: string[] };
    /** The source's recorded changes the items would carry (Jira's and Linear's, decision 730). */
    changes?: number;
    /** The bytes of the attachments the import would bring. */
    attachmentBytes?: number;
    /**
     * What the source holds that this import does not bring, counted, whichever the
     * source is (f4): Jira's worklogs and reporters, Linear's reactions, a file's
     * estimates in a unit the team has not. The page words each it knows.
     */
    notImported?: Record<string, number>;
    /** The columns and custom fields left, with how many rows or issues hold a value there, most first (f4). */
    leftFields?: ImportLeftField[];
    /** The project this import makes is private, as the one an earlier import of the source made (8.4d): how many people are in it. */
    privateTo?: number;
}

/** A column left at "Do not import" (its place in the file, from 1), or a custom field an import does not read. */
export interface ImportLeftField {
    name: string | null;
    column: number | null;
    count: number;
}

export interface ImportOutcomeSummary {
    counts: ImportCounts;
    refused: Record<string, number>;
    /** Assignees and comment authors written as nobody because the member had left. */
    peopleGone: number;
    changes?: number;
}

/** A connected source as Settings lists it: never its credential, only the last four characters of its token (decision 722). */
export interface ImportSourceDto {
    id: string;
    kind: 'CSV' | 'JIRA' | 'LINEAR';
    site: string;
    label: string;
    credentialHint: string | null;
    /** The source refused the credential since it was given: connect it again. */
    refused: boolean;
    lastUsedAt: string | null;
    createdAt: string;
    connectedBy: { id: string; name: string | null } | null;
}

/** What an import's read says of the tracker it reads, whichever it is. */
export interface TrackerImportView {
    sourceId: string | null;
    /** The site was removed since: the import reads nothing more until it is connected again. */
    sourceRemoved: boolean;
    site: string;
    /** While the dry run reads the source: the issues read so far. */
    staging: { issues: number; done: boolean } | null;
}

/** A Jira import's own part of its read (A39d). */
export interface JiraImportView extends TrackerImportView {
    jql: string | null;
    catalogue: JiraCatalogue;
    mapping: JiraMapping | null;
}

/** A Linear import's own part of its read (A40a). */
export interface LinearImportView extends TrackerImportView {
    catalogue: LinearCatalogue;
    mapping: LinearMapping | null;
}

/** A change the source recorded on an item before its import (its Activity's "In Jira", "In Linear"). */
export interface ImportedChangeDto {
    id: string;
    occurredAt: string;
    who: string | null;
    field: string;
    from: string | null;
    to: string | null;
    sourceKind: 'CSV' | 'JIRA' | 'LINEAR' | null;
}

export interface ImportPersonDto {
    sourceUserId: string;
    /** The source's name or address as written. */
    name: string;
    /** The member the exact address matched (a suggestion until confirmed). */
    suggestedUserId: string | null;
    matchedUserId: string | null;
    basis: 'EMAIL' | 'CHOSEN' | 'NOBODY';
    decided: boolean;
}

/** The acts the reader may take on the import as it is. */
export interface WorkImportViewer {
    setMapping: boolean;
    setPeople: boolean;
    dryRun: boolean;
    import: boolean;
    stop: boolean;
    resume: boolean;
    cancel: boolean;
    undo: boolean;
    importAgain: boolean;
}

export interface CsvFileInfo {
    fileName: string;
    encoding: string;
    encodingCertain: boolean;
    delimiter: string;
    headers: string[];
    rowCount: number;
    bytes: number;
}

export interface WorkImportDto {
    id: string;
    sourceKind: 'CSV' | 'JIRA' | 'LINEAR';
    status: WorkImportStatusValue;
    version: number;
    createdAt: string;
    checkedAt: string | null;
    importStartedAt: string | null;
    completedAt: string | null;
    undoneAt: string | null;
    /** The last day "Undo import" is offered (30 days after completion, decision 733). */
    undoUntil: string | null;
    failureCode: string | null;
    file: CsvFileInfo | null;
    /** The first rows of the file, as read (the mapping's preview). */
    sample: string[][];
    /** Each column's distinct values, when it holds at most 50 (for the status, type and priority steps). */
    columnValues: Record<string, string[]>;
    suggested: CsvColumnMapping[];
    mapping: CsvMapping | null;
    dryRun: ImportDryRunSummary | null;
    outcome: ImportOutcomeSummary | null;
    progress: { done: number; total: number } | null;
    /** What an undo did, once it has run. */
    undo: { deleted: number; kept: number; projectDeleted: boolean } | null;
    startedBy: { id: string; name: string | null };
    actingUser: { id: string; name: string | null };
    previousImportId: string | null;
    /** The project the import wrote into, once known. */
    project: { id: string; keyPrefix: string; name: string; isPrivate: boolean } | null;
    /** What "Undo import" asks the person to type: the project's key prefix. */
    undoConfirmation: string | null;
    viewer: WorkImportViewer;
    /** A Jira import's site, filter, catalogue and mapping; null for any other. */
    jira: JiraImportView | null;
    /** A Linear import's workspace, catalogue and mapping; null for any other. */
    linear: LinearImportView | null;
}

export interface WorkImportListItem {
    id: string;
    sourceKind: 'CSV' | 'JIRA' | 'LINEAR';
    status: WorkImportStatusValue;
    fileName: string | null;
    jira: { site: string; projectKey: string } | null;
    /** A Linear import's workspace, and its team's key. */
    linear: { site: string; projectKey: string } | null;
    createdAt: string;
    completedAt: string | null;
    startedBy: { id: string; name: string | null };
    created: number;
    refused: number;
}

export interface ImportStagedRowDto {
    ordinal: number;
    line: number | null;
    title: string;
    outcome: string | null;
    code: string | null;
}
