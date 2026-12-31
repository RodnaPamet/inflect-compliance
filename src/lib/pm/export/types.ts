/**
 * "Export everything" as its page and its routes say it (Islestone module 8.3a).
 * Client-safe.
 */
export type WorkspaceExportStatusName = 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'EXPIRED';

/**
 * Why an export was not made:
 *
 *   - `NOT_ALLOWED`: whoever asked for it left the workspace, or may no longer
 *     export it.
 *   - `GAVE_UP`: several runs in a row stored nothing, whatever stopped them.
 *   - `STOPPED`: it was not finished in two days, or the deployment closed exports.
 */
export type WorkspaceExportFailure = 'NOT_ALLOWED' | 'GAVE_UP' | 'STOPPED';

/** One file of an export. */
export interface WorkspaceExportPartData {
    number: number;
    byteCount: number;
}

export interface WorkspaceExportData {
    id: string;
    status: WorkspaceExportStatusName;
    /** Null for somebody who left. */
    requestedByName: string | null;
    requestedAt: string;
    finishedAt: string | null;
    /** Until when its files are kept, while they are there. */
    keptUntil: string | null;
    failure: WorkspaceExportFailure | null;
    /** The records in the parts made so far. */
    records: number;
    parts: WorkspaceExportPartData[];
}

export interface WorkspaceExportsData {
    exports: WorkspaceExportData[];
    /** Why none may be asked for now, and from when again where that is known. */
    wait: { reason: 'UNDER_WAY' | 'DAILY'; until: string | null } | null;
    /** For how many days an export's files are kept. */
    keptDays: number;
}
