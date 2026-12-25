/**
 * THE BRAKE ON ERP STOCK WRITES (Inflect Business P25.2a).
 *
 * A LEAF MODULE, on purpose: it imports nothing, so the recovery can be
 * rehearsed in isolation (a test mocks this one module with a getter), as
 * `posting-brake.ts` is for the ledger.
 *
 * `false` pauses every new stock movement in every warehouse: receiving,
 * reserving, releasing, dispatching, relocating, an activation's approval and
 * a correction's (409 `ERP_STOCK_WRITES_PAUSED`, nothing written). What was
 * already moved still answers its replay, every balance, movement and
 * reconciliation still reads, activations and corrections may still be
 * prepared or rejected, and a warehouse may still be handed back to its other
 * writer. To stop ONE warehouse, freeze it instead. A reviewed one-line diff,
 * never an environment variable or a tenant setting.
 */
export const ERP_STOCK_WRITES_ACTIVE = true;
