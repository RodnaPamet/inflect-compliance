/**
 * THE BRAKE ON ERP SALES ISSUANCE (Inflect Business P16.1).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation (a test mocks this one module with a getter), as
 * `posting-brake.ts` is for the ledger.
 *
 * `false` stops issuance: no invoice or note is numbered and no document is
 * voided (409 `ERP_ISSUANCE_PAUSED`, nothing written). Every number already
 * given stays with its document, every document can still be read and
 * rendered, and a retry of an issuance already made answers with that
 * document. Once the cause is found, corrections are linked notes under the
 * approved policy. A reviewed one-line diff, never an environment variable or
 * a tenant setting.
 */
export const ERP_ISSUANCE_ACTIVE = true;

/**
 * Whether ERP may complete a sale whose settlement needs a fiscal receipt
 * (cash, card, cash collected by a courier: Наредба Н-18). ERP issues no
 * fiscal receipt and is not listed sales software, so these channels stay
 * off: such a sale is HELD, never issued. Turning this on is an owner
 * decision about a fiscal device integration, not a configuration change.
 */
export const ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE = false;
