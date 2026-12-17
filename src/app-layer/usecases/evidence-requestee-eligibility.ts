/**
 * Who may be asked to answer an evidence request (#6038; Infleqt Audit 2b and
 * 3d, owner decision 71).
 *
 *   • In Inflect Compliance, an ACTIVE member holding `evidence.upload`, as
 *     before.
 *   • In an audit firm's client workspace (the audit edition), an ACTIVE
 *     Client and nobody else: the client's people answer a request, and the
 *     firm's staff stand only on the requesting side.
 *
 * Read by the request write paths (`readEligibility` in
 * `audit-evidence-requests.ts`, the rule) and by the "Asked of" picker's roster
 * (`listAssignableUsers({ evidenceRequesteesOnly })`), so the picker offers
 * exactly the people a write accepts.
 */
import type { Role } from '@prisma/client';
import { permissionsForMembership } from '@/lib/permissions';
import type { ProductEdition } from '@/lib/edition/edition';

/** The membership columns the rule reads. */
export const REQUESTEE_ELIGIBILITY_SELECT = {
    role: true,
    customRole: { select: { permissionsJson: true, baseRole: true } },
} as const;

export interface RequesteeEligibilityMembership {
    role: Role;
    customRole: { permissionsJson: unknown; baseRole: Role } | null;
}

/** May this ACTIVE member be asked to answer a request in a workspace of `edition`? */
export function mayAnswerEvidenceRequest(membership: RequesteeEligibilityMembership, edition: ProductEdition): boolean {
    if (membership.role === 'CLIENT') return true;
    if (edition === 'AUDIT') return false;
    return permissionsForMembership(membership).evidence.upload === true;
}
