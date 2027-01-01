/**
 * THE BRAKES ON STOCK COSTING AND ITS EXPORT (Inflect Business P26).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation (a test mocks this one module with a getter), as
 * `stock-brake.ts` is for stock itself.
 *
 * `ERP_STOCK_COSTING_ACTIVE = false` pauses valuing stock, posting its value
 * to the ledger and every decision about a cost (409
 * `ERP_STOCK_COSTING_PAUSED`, nothing written). Goods still move, every value
 * still reads, and a month with stock not yet valued stays open, because the
 * month close reads the same entries.
 *
 * `ERP_STOCK_EXPORT_ACTIVE = false` pauses new exports, their building and
 * their approval (409 `ERP_STOCK_EXPORT_PAUSED`). An approved export may still
 * be withdrawn, and what was exported keeps its hash. A reviewed one-line
 * diff, never an environment variable or a tenant setting.
 */
export const ERP_STOCK_COSTING_ACTIVE = true;
export const ERP_STOCK_EXPORT_ACTIVE = true;
