/**
 * The named reason of a refusal that passing the workspace's MFA challenge
 * lifts, so a page can offer the challenge. Imports nothing: the pages read it.
 */
export const MFA_CHALLENGE_REQUIRED = 'MFA_CHALLENGE_REQUIRED';

/** The named reason of refusing one's own last second factor where one is required. */
export const LAST_SECOND_FACTOR_STAYS = 'LAST_SECOND_FACTOR_STAYS';
