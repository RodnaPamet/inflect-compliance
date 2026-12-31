/**
 * What `src/lib/server/gate-facts.server.ts` finds, for a suite that stands in for the
 * database: a workspace that holds no module, runs the whole product and enforces no single
 * sign-on, and a person without a module role. Say what is different.
 */
export const gateFactsRow = (over: Record<string, unknown> = {}) => ({
    moduleRoles: [],
    granted: [],
    optedOut: [],
    subscriptions: [],
    enforcesSso: false,
    edition: null,
    ...over,
});
