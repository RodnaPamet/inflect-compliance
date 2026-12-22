/**
 * THE BRAKE ON ERP POSTING (Inflect Business P15.3).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation (a test mocks this one module with a getter), as
 * `routing-brake.ts` is for the routing intake.
 *
 * `false` pauses new posting: no draft is posted and no source document
 * posts a new effect (409 `ERP_POSTING_PAUSED`, nothing written). The
 * recovery acts stay open: drafting, discarding, reading every report and
 * trace, and answering a posting already made (a replay of the same command
 * or the same source key). Every report is read from the posted lines, so
 * there is no read model to rebuild: once the cause is found and the
 * committed mistakes are drafted as reversals, set it back to `true` and a
 * second person posts them. A reviewed one-line diff, never an environment
 * variable or a tenant setting.
 */
export const ERP_POSTING_ACTIVE = true;
