/**
 * Roles in the audit edition (Infleqt Audit 1c, owner decisions 34–36 in
 * `docs/infleqt-audit-roadmap.md`).
 *
 * A firm's people reuse the existing roles under the firm's own names:
 *
 *   organization   ORG_OWNER → Partner   ORG_ADMIN → Manager   ORG_READER → Auditor
 *   workspace      OWNER     → Partner   ADMIN     → Manager   AUDITOR    → Auditor
 *
 * and an audit workspace holds only those three product roles, plus the
 * External auditor, which has its own pane and its own writer. Editor, Reader
 * and AI admin are Inflect Compliance's: every writer of a membership role
 * asks `editionAdmitsTenantRole` before it writes one into an audit workspace.
 *
 * Pure and client-safe, like `./edition`: the pickers and the server read the
 * same list.
 */
import type { ProductEdition } from './edition';

/** The refusal code a writer gives for a role the workspace's edition does not hold. */
export const ROLE_NOT_IN_EDITION = 'ROLE_NOT_IN_EDITION' as const;

/** The tenant roles an audit-edition workspace holds. An ALLOWLIST: a new role is outside it. */
export const AUDIT_EDITION_TENANT_ROLES: readonly string[] = ['OWNER', 'ADMIN', 'AUDITOR', 'EXTERNAL_AUDITOR', 'CLIENT'];

/** Whether a workspace of this edition may hold a membership with this role. */
export function editionAdmitsTenantRole(edition: ProductEdition, role: string): boolean {
    return edition === 'COMPLIANCE' || AUDIT_EDITION_TENANT_ROLES.includes(role);
}

/** A picker's roles, narrowed to what the edition holds, in their given order. */
export function editionTenantRoleOptions<T extends string>(edition: ProductEdition, roles: readonly T[]): T[] {
    return roles.filter((role) => editionAdmitsTenantRole(edition, role));
}

/** The roles the audit edition names in the firm's own words. */
const AUDIT_TENANT_ROLE_LABELS: Readonly<Record<string, string>> = {
    OWNER: 'audit.OWNER',
    ADMIN: 'audit.ADMIN',
    AUDITOR: 'audit.AUDITOR',
};

const AUDIT_ORG_ROLE_LABELS: Readonly<Record<string, string>> = {
    ORG_OWNER: 'audit.ORG_OWNER',
    ORG_ADMIN: 'audit.ORG_ADMIN',
    ORG_READER: 'audit.ORG_READER',
};

/**
 * The message key, inside the `roles` namespace, that names a tenant role in
 * this edition. Every role the audit edition does not rename keeps its own key.
 */
export function tenantRoleLabelKey(edition: ProductEdition, role: string): string {
    return (edition === 'AUDIT' && AUDIT_TENANT_ROLE_LABELS[role]) || role;
}

/** The message key, inside the `orgRoles` namespace, that names an organization role in this edition. */
export function orgRoleLabelKey(edition: ProductEdition, role: string): string {
    return (edition === 'AUDIT' && AUDIT_ORG_ROLE_LABELS[role]) || role;
}

/** The slice of a next-intl translator the label functions use, client or server. */
export interface RoleLabelTranslator {
    (key: string): string;
    has?(key: string): boolean;
}

/**
 * A tenant role's display name in this edition, from the `roles` namespace;
 * the stored value when this build has no word for it.
 */
export function tenantRoleLabel(t: RoleLabelTranslator, edition: ProductEdition, role: string): string {
    const key = tenantRoleLabelKey(edition, role);
    return t.has?.(key) ? t(key) : role;
}

/** An organization role's display name in this edition, from the `orgRoles` namespace. */
export function orgRoleLabel(t: RoleLabelTranslator, edition: ProductEdition, role: string): string {
    const key = orgRoleLabelKey(edition, role);
    return t.has?.(key) ? t(key) : role;
}
