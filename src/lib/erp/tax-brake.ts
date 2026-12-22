/**
 * THE BRAKE ON TAX PACKAGES (Inflect Business P17).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation (a test mocks this one module with a getter).
 *
 * `false` pauses preparing and approving: no package is generated, submitted
 * for approval or approved (409 `ERP_TAX_PAUSED`, nothing written). Everything
 * the recovery needs stays open: reading, withdrawing a draft, correcting a tax
 * decision, and recording what the authority answered about a package already
 * filed. A reviewed one-line diff, never an environment variable or a tenant
 * setting.
 *
 * There is no switch for sending, because nothing here can send: a package is
 * exported and a person files it in the authority's own portal.
 */
export const ERP_TAX_PACKAGES_ACTIVE = true;
