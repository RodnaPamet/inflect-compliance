/**
 * Client-safe shapes of Settings, Files (Islestone module A31a; Islestone's
 * `src/lib/files/types.ts`, sub-phase 4.4a, same licensor). Bytes are plain
 * numbers on the wire (10 GB fits a safe integer); the database holds them as
 * `bigint`.
 */

export interface FileSettingsData {
    /** The workspace's own limit, or `null` for the deployment's ceiling. */
    maxFileBytes: number | null;
    maxWorkspaceBytes: number | null;
    attachmentsOn: boolean;
    /** 0 while no row is saved (the write then sends no `If-Match`). */
    version: number;
    /** The deployment's ceilings, read now. */
    ceilings: { maxFileBytes: number; maxWorkspaceBytes: number };
    /** The limits in force: each the smaller of the workspace's and the ceiling. */
    effective: { maxFileBytes: number; maxWorkspaceBytes: number };
}

export interface FileUsageData {
    /** Bytes of every stored file, held ones included. */
    byteCount: number;
    /** Bytes reserved by uploads in flight. */
    reservedByteCount: number;
    /** The workspace's total in force. */
    maxWorkspaceBytes: number;
    /** Whether this deployment has a store; without one nothing can be uploaded. */
    storageConfigured: boolean;
    /** Whether this deployment names a scanner; without one a file is never marked clean. */
    scannerConfigured: boolean;
}
