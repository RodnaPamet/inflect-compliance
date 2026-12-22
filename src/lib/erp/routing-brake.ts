/**
 * THE BRAKE ON ERP ROUTING INTAKE (Inflect Business P14.H).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation (a test mocks this one module with a getter), as
 * `lib/tasks/reminder-brake.ts` is for its own switch.
 *
 * `false` freezes the intents: no new source is bound (409
 * `ERP_ROUTING_PAUSED`, and nothing is written). The recovery acts stay
 * open: reading, adding the authority revision that restores the last
 * effective issuer for the periods not yet touched, recording what the
 * external issuer answered and reviewing every held source. Once every
 * in-flight binding is reconciled, set it back to `true`; a source refused
 * meanwhile is sent again and binds once, with the issuer in force on its
 * day. A reviewed
 * one-line diff, never an environment variable or a tenant setting.
 */
export const ERP_ROUTING_INTAKE_ACTIVE = true;
