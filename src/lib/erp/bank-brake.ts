/**
 * THE BRAKES ON BANK DATA (Inflect Business P20).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation, as `posting-brake.ts` is for the ledger. Each is a
 * reviewed one-line diff, never an environment variable or a tenant setting.
 */

/**
 * `false` stops every read of a bank feed (409 `ERP_BANK_FEEDS_PAUSED`):
 * nothing is asked of a provider. What was read stays, a file still imports,
 * and a feed can still be revoked or its cursor rolled back to a verified
 * checkpoint.
 */
export const ERP_BANK_FEEDS_ACTIVE = true;

/**
 * `false` stops automatic matching: no suggestion is worked out, and no agent
 * proposal is taken or put forward (409 `ERP_BANK_MATCHING_PAUSED`). A person
 * still matches by hand, and approving, rejecting and unmatching stay open.
 */
export const ERP_BANK_MATCHING_ACTIVE = true;
