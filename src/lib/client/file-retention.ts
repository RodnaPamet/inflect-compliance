/**
 * How long an audit firm keeps a client's files (Infleqt Audit, owner decision
 * 24): "Delete the client's files N years after they were uploaded", per
 * client workspace. No period, the default, deletes nothing.
 *
 * Pure and client-safe: no imports. The bounds are held equal to the CHECK
 * `TenantSecuritySettings_client_file_retention_years` by the unit test that
 * reads the migration.
 */

export const CLIENT_FILE_RETENTION_MIN_YEARS = 1;
export const CLIENT_FILE_RETENTION_MAX_YEARS = 15;

/** The periods offered, in years. */
export const CLIENT_FILE_RETENTION_YEARS: readonly number[] = Array.from(
    { length: CLIENT_FILE_RETENTION_MAX_YEARS - CLIENT_FILE_RETENTION_MIN_YEARS + 1 },
    (_, i) => CLIENT_FILE_RETENTION_MIN_YEARS + i,
);

function shiftYears(at: Date, years: number): Date {
    const out = new Date(at);
    out.setUTCFullYear(out.getUTCFullYear() + years);
    return out;
}

/** When a file uploaded at `uploadedAt` is due to go. */
export const clientFileDueAt = (uploadedAt: Date, years: number): Date => shiftYears(uploadedAt, years);

/** A file uploaded at or before this has passed the period. */
export const clientFileCutoff = (now: Date, years: number): Date => shiftYears(now, -years);

/** What is already past a period: what the next nightly run would act on. */
export interface ClientFilesPastDue {
    /** Files on requests that can no longer use them: deleted at the next run. */
    requestFiles: number;
    /** Files accepted into the evidence register and not yet lapsed: archived at the next run, deleted 365 days later. */
    evidenceFiles: number;
}

export const totalPastDue = (p: ClientFilesPastDue): number => p.requestFiles + p.evidenceFiles;
