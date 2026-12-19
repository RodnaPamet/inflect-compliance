/**
 * The brake on module plan changes (Inflect Business P12.1a; the phase's
 * recovery step "pause plan changes").
 *
 * While false, the one writer of module subscriptions
 * (`usecases/module-subscriptions.ts`) refuses every billing event with 409
 * `MODULE_PLAN_CHANGES_PAUSED` BEFORE it records anything, so a provider
 * delivers the event again once the brake is released and nothing is lost
 * or marked refused for good. Reading the subscriptions, and the access the
 * stored terms give, continue: pausing changes never moves anybody's access.
 *
 * A plain constant in a module that imports nothing, so setting it is a
 * reviewed one-line diff and a test can hold it with a getter mock. Never an
 * environment variable or a tenant setting.
 */
export const MODULE_PLAN_CHANGES_ACTIVE = true;
