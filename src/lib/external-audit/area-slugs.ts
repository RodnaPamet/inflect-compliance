/**
 * The URL segment of each External auditor area (#6043), for the namespace's
 * routes and pages alike. Client-safe: no server imports.
 */
import { EXTERNAL_AUDIT_AREAS, type ExternalAuditAreaName } from './areas';

export const EXTERNAL_AUDIT_AREA_SLUG: Readonly<Record<ExternalAuditAreaName, string>> = {
    CONTROLS: 'controls',
    EVIDENCE: 'evidence',
    POLICIES: 'policies',
    RISKS: 'risks',
    ASSETS: 'assets',
    VENDORS: 'vendors',
    TESTS: 'tests',
    FINDINGS: 'findings',
    AUDITS: 'audits',
    AUDIT_PACKS: 'audit-packs',
};

/** The area a URL segment names, or `null`: an unknown segment is a 404. */
export function externalAuditAreaOfSlug(slug: string): ExternalAuditAreaName | null {
    return EXTERNAL_AUDIT_AREAS.find((a) => EXTERNAL_AUDIT_AREA_SLUG[a] === slug) ?? null;
}
