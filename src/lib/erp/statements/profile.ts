/**
 * What a year's statements must hold, and who signs them (Inflect Business
 * P18.3). Pure.
 *
 * STATUS: NOT_REVIEWED. Which component a company of a given size may leave
 * out follows a first reading of the Accountancy Act and has not been checked
 * by an accountant. The rule here only refuses an omission that names a ground
 * the company's size or activity does not give it; the second person who
 * approves the profile decides whether the ground really applies.
 */
export const REPORTING_FRAMEWORKS = ['NAS', 'IFRS'] as const;
export type ReportingFramework = (typeof REPORTING_FRAMEWORKS)[number];
export const ENTITY_SIZES = ['MICRO', 'SMALL', 'MEDIUM', 'LARGE'] as const;
export type EntitySize = (typeof ENTITY_SIZES)[number];
export const ACTIVITY_STATUSES = ['ACTIVE', 'NO_ACTIVITY'] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];
export const GROUP_POSITIONS = ['NONE', 'PARENT', 'SUBSIDIARY'] as const;
export type GroupPosition = (typeof GROUP_POSITIONS)[number];

export const REPORTING_COMPONENTS = ['BALANCE_SHEET', 'INCOME_STATEMENT', 'CASH_FLOW', 'EQUITY_CHANGES', 'NOTES', 'ACTIVITY_REPORT', 'AUDIT_REPORT'] as const;
export type ReportingComponent = (typeof REPORTING_COMPONENTS)[number];
/** What Inflect does not make: a person writes it and names where it is. */
export const ATTACHED_COMPONENTS = ['NOTES', 'ACTIVITY_REPORT', 'AUDIT_REPORT'] as const;
export type AttachedComponent = (typeof ATTACHED_COMPONENTS)[number];

export const OMISSION_CODES = ['MICRO_ENTERPRISE', 'SMALL_ENTERPRISE', 'NO_ACTIVITY', 'AUDIT_NOT_REQUIRED'] as const;
export type OmissionCode = (typeof OMISSION_CODES)[number];

const MAY_OMIT: Readonly<Record<OmissionCode, readonly ReportingComponent[]>> = {
    MICRO_ENTERPRISE: ['CASH_FLOW', 'EQUITY_CHANGES', 'NOTES', 'ACTIVITY_REPORT'],
    SMALL_ENTERPRISE: ['CASH_FLOW', 'EQUITY_CHANGES', 'ACTIVITY_REPORT'],
    NO_ACTIVITY: ['CASH_FLOW', 'EQUITY_CHANGES', 'NOTES', 'ACTIVITY_REPORT'],
    AUDIT_NOT_REQUIRED: ['AUDIT_REPORT'],
};

export interface ProfileComponent {
    readonly component: ReportingComponent;
    readonly included: boolean;
    readonly omissionCode?: OmissionCode;
    /** Where the ground for leaving it out is recorded: a reference, never text. */
    readonly omissionBasis?: string;
}

export interface ProfileFacts {
    readonly entitySize: EntitySize;
    readonly auditRequired: boolean;
    readonly activityStatus: ActivityStatus;
    readonly components: readonly ProfileComponent[];
}

export type ProfileProblem = 'COMPONENTS_INCOMPLETE' | 'OMISSION_UNEXPLAINED' | 'OMISSION_NOT_ALLOWED' | 'AUDIT_REPORT_NEEDED';

/** The first thing wrong with a profile, or null. */
export function profileProblem(p: ProfileFacts): { readonly problem: ProfileProblem; readonly component?: string } | null {
    const named = p.components.map((c) => c.component);
    if (named.length !== REPORTING_COMPONENTS.length || REPORTING_COMPONENTS.some((c) => !named.includes(c))) return { problem: 'COMPONENTS_INCOMPLETE' };
    for (const c of p.components) {
        if (c.included) {
            if (c.omissionCode !== undefined || c.omissionBasis !== undefined) return { problem: 'OMISSION_UNEXPLAINED', component: c.component };
            continue;
        }
        if (c.component === 'AUDIT_REPORT' && p.auditRequired) return { problem: 'AUDIT_REPORT_NEEDED', component: c.component };
        if (!c.omissionCode || !c.omissionBasis) return { problem: 'OMISSION_UNEXPLAINED', component: c.component };
        const holds = c.omissionCode === 'MICRO_ENTERPRISE' ? p.entitySize === 'MICRO'
            : c.omissionCode === 'SMALL_ENTERPRISE' ? p.entitySize === 'SMALL'
                : c.omissionCode === 'NO_ACTIVITY' ? p.activityStatus === 'NO_ACTIVITY' : !p.auditRequired;
        if (!holds || !MAY_OMIT[c.omissionCode].includes(c.component)) return { problem: 'OMISSION_NOT_ALLOWED', component: c.component };
    }
    return null;
}

export const SIGNER_ROLES = ['PREPARER', 'MANAGER', 'AUDITOR'] as const;
export type SignerRole = (typeof SIGNER_ROLES)[number];

/** Who must sign: the person who prepared them, the manager, and the auditor where an audit is required. */
export function requiredSigners(auditRequired: boolean): readonly SignerRole[] {
    return auditRequired ? SIGNER_ROLES : ['PREPARER', 'MANAGER'];
}
