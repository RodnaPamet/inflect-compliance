/**
 * The brake on PAID module checkout (Inflect Business P12.2d; owner decision
 * U07 is open, and its safe default reads "Use configurable sandbox plans.
 * Keep paid checkout disabled until terms are approved.").
 *
 * While false, no organization pays for a module in the product: the plans
 * an owner reads (`readModulePlansForOrganization`) say the paid checkout is
 * off, and the only plan an owner can take is a trial
 * (`startModuleTrialAsOwner`), which costs nothing. A subscription is bought
 * through the platform operator, as before.
 *
 * A plain constant in a module that imports nothing, so turning it on is a
 * reviewed one-line diff, made only with the paid checkout it would expose.
 * Never an environment variable or a tenant setting.
 */
export const MODULE_PAID_CHECKOUT_ACTIVE = false;
