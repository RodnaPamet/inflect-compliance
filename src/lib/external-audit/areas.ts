/**
 * The areas an External auditor's grant names (#6042, auditor step 13).
 *
 * Client-safe on purpose (no imports): the admin pane (Step 15) and the
 * namespace's pages (Step 14) list them. The values mirror the database enum
 * `ExternalAuditArea`; `authority.ts` checks the two agree at compile time.
 */
export const EXTERNAL_AUDIT_AREAS = [
    'CONTROLS',
    'EVIDENCE',
    'POLICIES',
    'RISKS',
    'ASSETS',
    'VENDORS',
    'TESTS',
    'FINDINGS',
    'AUDITS',
    'AUDIT_PACKS',
] as const;

export type ExternalAuditAreaName = (typeof EXTERNAL_AUDIT_AREAS)[number];

/** DOWNLOAD means evidence files only (owner decision); a CHECK holds it too. */
export const DOWNLOADABLE_AREAS: ReadonlySet<ExternalAuditAreaName> = new Set(['EVIDENCE']);
