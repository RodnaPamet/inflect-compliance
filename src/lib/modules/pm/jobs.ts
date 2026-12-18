/**
 * The PM module's background jobs, as the executor registry runs them (module
 * map, F1). Empty until the module's first job (A2's purge and rebalance).
 * Every job added here is named `pm-…`, so the registry asks whether the
 * workspace still holds PM before it runs one, as it does for CRM's.
 */
export {};
