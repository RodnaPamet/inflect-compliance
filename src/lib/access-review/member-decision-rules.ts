/**
 * What a MEMBER campaign may do to a membership, and the names it refuses by
 * (#3727, owner decisions of 2026-10-18).
 *
 * Closing a member campaign writes its REVOKE and MODIFY decisions to live
 * memberships under `access_reviews.close`, which an ADMIN holds. Before #3727
 * that made a campaign a side door around every OWNER-tier rule on the members
 * page: an ADMIN could create a campaign over themselves, MODIFY themselves to
 * OWNER and close it; demote or revoke an OWNER; or hand a member an existing
 * custom role with no `assertGrantWithinOwnAuthority`. So:
 *
 *   1. A campaign never promotes anyone to OWNER (`CAMPAIGN_MODIFY_ROLES`).
 *   2. Demoting or revoking an OWNER membership needs a closer holding
 *      `admin.owner_management`. The last-OWNER guard applies as well.
 *   3. A MODIFY sets a built-in role only, never a custom role.
 *   4. Changing an AI admin's role, or revoking one, needs a closer holding
 *      `admin.owner_management`, as it does on the members page, where only an
 *      OWNER moves a member out of that role (#4130) or deactivates one
 *      (#4118).
 *   6. A campaign never changes an External auditor's role (#6041): that
 *      membership is managed in its own pane (deploy 2), never moved into a
 *      product role. A REVOKE of one is allowed; a MODIFY is refused. The same
 *      holds for a Client (Infleqt Audit 2a), let in by the audit firm.
 *   7. A MODIFY gives nobody a permission that the person recording it, or the
 *      person closing the campaign, does not hold themselves: it puts a
 *      built-in role in force and clears a custom role, as the members page
 *      does (`assertMayGrantBuiltInRole`). A MODIFY that only takes access away
 *      is anybody's who may decide the row.
 *   5. Nobody decides the row whose subject is themselves — not the assigned
 *      reviewer, not an ADMIN, not an OWNER (#4130). A reviewer certifying
 *      their own access is the segregation-of-duties failure an access review
 *      exists to catch, so that row waits for somebody else: another OWNER or
 *      ADMIN, or the reviewer when the subject is an admin acting as backup.
 *      Connected-app and legacy campaigns hold this rule too, for an account
 *      known to be the decider's (`usecases/access-review-own-account.ts`).
 *
 * Each is refused at submission where the decision alone shows it (1, 3, 5 —
 * recording, and discarding, a verdict on one's own row — and 7), and at close for
 * every stored decision — an open campaign decided before the rule is
 * refused, never applied and never dropped.
 *
 * No server imports, so a client component can hold it.
 */
import { CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER } from '@/lib/custom-role-grant-refusal';

/** The named reasons, carried in `error.details.reason` and the refusal's audit row. */
export const MEMBER_DECISION_REFUSAL = {
    NEVER_PROMOTES_TO_OWNER: 'CAMPAIGN_NEVER_PROMOTES_TO_OWNER',
    MODIFY_SETS_NO_CUSTOM_ROLE: 'CAMPAIGN_MODIFY_SETS_NO_CUSTOM_ROLE',
    OWNER_SUBJECT_NEEDS_OWNER_CLOSER: 'OWNER_SUBJECT_NEEDS_OWNER_CLOSER',
    AI_ADMIN_SUBJECT_NEEDS_OWNER_CLOSER: 'AI_ADMIN_SUBJECT_NEEDS_OWNER_CLOSER',
    DECIDER_IS_SUBJECT: 'CAMPAIGN_SUBJECT_MAY_NOT_DECIDE_OWN_ACCESS',
    EXTERNAL_AUDITOR_HAS_ITS_OWN_PANE: 'EXTERNAL_AUDITOR_MEMBERSHIP_HAS_ITS_OWN_PANE',
    CLIENT_STAYS_CLIENT: 'CLIENT_MEMBERSHIP_STAYS_CLIENT',
    PROJECT_GUEST_STAYS_A_GUEST: 'PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST',
    MODIFY_EXCEEDS_HOLDER: CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER,
} as const;

export type MemberDecisionRefusal = (typeof MEMBER_DECISION_REFUSAL)[keyof typeof MEMBER_DECISION_REFUSAL];

export const MEMBER_DECISION_REFUSAL_MESSAGE: Readonly<Record<MemberDecisionRefusal, string>> = {
    CAMPAIGN_NEVER_PROMOTES_TO_OWNER:
        'A campaign never promotes anyone to OWNER: an OWNER assigns that role on the members page.',
    CAMPAIGN_MODIFY_SETS_NO_CUSTOM_ROLE:
        'A campaign MODIFY sets a built-in role only, never a custom role: custom roles are assigned on the members page.',
    OWNER_SUBJECT_NEEDS_OWNER_CLOSER:
        'Demoting or revoking an OWNER membership through a campaign is an OWNER’s change: only an OWNER can close this campaign.',
    AI_ADMIN_SUBJECT_NEEDS_OWNER_CLOSER:
        'Changing or revoking an AI admin’s access through a campaign is an OWNER’s change, as it is on the members page: only an OWNER can close this campaign.',
    EXTERNAL_AUDITOR_MEMBERSHIP_HAS_ITS_OWN_PANE:
        'An External auditor’s role is never changed by a campaign or on the members page: revoke the access instead.',
    CLIENT_MEMBERSHIP_STAYS_CLIENT:
        'A Client’s role is never changed by a campaign or on the members page: revoke the access instead.',
    PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST:
        'A project guest’s role is never changed by a campaign or on the members page: revoke the access instead.',
    CAMPAIGN_SUBJECT_MAY_NOT_DECIDE_OWN_ACCESS:
        'Nobody records, changes or discards the decision on their own access: somebody else — the campaign’s reviewer, or another OWNER or ADMIN — decides that row.',
    CUSTOM_ROLE_GRANT_EXCEEDS_HOLDER:
        'A campaign MODIFY gives nobody a permission the person recording or closing it does not hold themselves.',
};
