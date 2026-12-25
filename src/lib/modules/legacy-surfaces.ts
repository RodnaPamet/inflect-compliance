/**
 * Which GRC page each GRC record kind and permission domain belongs to
 * (Inflect Business P02.1b, the shared surfaces).
 *
 * The Platform surfaces (tasks, the calendar, API keys, custom roles, the
 * proposal queue) name GRC things by KIND. A workspace whose organization is
 * in EXPLICIT module mode reaches no GRC page, so on those surfaces a kind is
 * offered, and accepted, exactly where its own page is reached. This file
 * says only which page that is; whether the page is reached is one question
 * with one source, the allowlists in `policy.ts`:
 *
 *   server   `policyReachesPage` and `assertReachesPages`
 *            (`src/lib/server/module-policy-surface.server.ts`)
 *   browser  `useOffersPage` (`use-offered-pages.tsx`), from the list the
 *            server computed
 *
 * So this is never a second list of what an explicit workspace may reach.
 * Pure and client-safe. `tests/unit/module-policy-surfaces.test.ts` holds it
 * complete: every permission domain, task link kind and proposal kind is here
 * or named there as a Platform or module one.
 */

/** A GRC record's kind, as task links and proposals spell it, to its page. */
export const LEGACY_RECORD_PAGE = {
    CONTROL: '/controls',
    FRAMEWORK_REQUIREMENT: '/frameworks',
    RISK: '/risks',
    ASSET: '/assets',
    POLICY: '/policies',
    EVIDENCE: '/evidence',
    AUDIT_PACK: '/audits',
    VENDOR: '/vendors',
    INCIDENT: '/incidents',
    FINDING: '/findings',
    PROCESS_MAP: '/processes',
} as const;

export type LegacyRecordKind = keyof typeof LEGACY_RECORD_PAGE;

/** The page of a GRC record kind, or `null` for a kind that is not GRC's (`FILE`, `MODULE`). */
export function pageOfRecordKind(kind: string): string | null {
    return Object.prototype.hasOwnProperty.call(LEGACY_RECORD_PAGE, kind)
        ? LEGACY_RECORD_PAGE[kind as LegacyRecordKind]
        : null;
}

/**
 * The task types that are about a GRC record, to that record's page. Every
 * other type (`TASK`, `IMPROVEMENT`) is any workspace's.
 */
export const LEGACY_TASK_TYPE_PAGE: Readonly<Record<string, string>> = {
    AUDIT_FINDING: '/findings',
    CONTROL_GAP: '/controls',
    INCIDENT: '/incidents',
};

/**
 * The task sources that raise a task about a GRC record, to that record's
 * page. `MANUAL` and `INTEGRATION` are any workspace's.
 */
export const LEGACY_TASK_SOURCE_PAGE: Readonly<Record<string, string>> = {
    // A control template's own tasks.
    TEMPLATE: '/controls',
    POLICY_REVIEW: '/policies',
    AUDIT: '/audits',
    EVIDENCE_EXPIRY: '/evidence',
    RISK_MONITOR: '/risks',
    GRANT_EXPIRY: '/access-reviews',
};

/**
 * The AI features that work on GRC, to the page each is used from. The
 * assistant works on a held module too, so its settings row stands also where
 * the server says a module brings it (`assistantReach`, Islestone module 6.4d).
 */
export const LEGACY_AI_FEATURE_PAGE: Readonly<Record<string, string>> = {
    assistant: '/dashboard',
    risk: '/risks',
    questionnaire: '/vendors',
};

/**
 * The integration providers whose connection does nothing but fill a GRC
 * register, to that register's page: their nightly jobs write evidence, a
 * directory roster for access reviews, or employees. A provider not named here
 * (a tool server, a peer, Microsoft Agent 365, the workspace's own Anthropic
 * workspace) is any workspace's.
 */
export const LEGACY_PROVIDER_PAGE: Readonly<Record<string, string>> = {
    'aws-posture': '/controls',
    'azure-posture': '/controls',
    'gcp-posture': '/controls',
    github: '/controls',
    servicenow: '/controls',
    sharepoint: '/evidence',
    okta: '/access-reviews',
    'google-workspace': '/access-reviews',
    'entra-id': '/access-reviews',
    'active-directory': '/access-reviews',
    'legacy-mcp': '/access-reviews',
    bamboohr: '/admin/personnel',
    workday: '/admin/personnel',
    orangehrm: '/admin/personnel',
    personnel: '/admin/personnel',
    device: '/admin/devices',
    training: '/admin/training',
};

/** Each GRC permission domain to the page its keys are for. */
export const LEGACY_PERMISSION_PAGE: Readonly<Record<string, string>> = {
    controls: '/controls',
    evidence: '/evidence',
    policies: '/policies',
    risks: '/risks',
    assets: '/assets',
    vendors: '/vendors',
    findings: '/findings',
    // Discussion on controls, evidence, findings and audit checklist items.
    // A task's comments are the task's own, under `tasks`.
    comments: '/controls',
    tests: '/tests',
    incidents: '/incidents',
    personnel: '/admin/personnel',
    access_reviews: '/access-reviews',
    // The legacy-access crosswalk, worked from the access reviews.
    identity_reconciliation: '/access-reviews',
    // Business continuity is edited on the process maps.
    continuity: '/processes',
    processes: '/processes',
    frameworks: '/frameworks',
    audits: '/audits',
    reports: '/reports',
};

/**
 * The values of a choice whose page is offered: `pages` names the page of the
 * values that have one, and a value it does not name is any workspace's.
 */
export function offeredValues<T extends string>(
    values: readonly T[],
    pages: Readonly<Record<string, string>>,
    offers: (page: string) => boolean,
): T[] {
    return values.filter((value) => !Object.prototype.hasOwnProperty.call(pages, value) || offers(pages[value]));
}

/** The page of a GRC permission domain, or `null` for a Platform or module domain. */
export function pageOfPermissionDomain(domain: string): string | null {
    return Object.prototype.hasOwnProperty.call(LEGACY_PERMISSION_PAGE, domain) ? LEGACY_PERMISSION_PAGE[domain] : null;
}
