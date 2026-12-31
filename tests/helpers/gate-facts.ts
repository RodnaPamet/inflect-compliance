/** Raw SQL, or a call, that changes something. */
const CHANGES = /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|COPY|ALTER|DROP|CREATE)\b|\$executeRaw|Unsafe\b/i;

/**
 * The one raw statement of `src/` that may name the tables of the gates' facts (role rows,
 * grants, opt-outs, subscriptions, the edition): it reads them all for one request, and the
 * guards that give each of those tables one writer let it pass for as long as its file holds
 * that one read and nothing that changes a row.
 */
export const isGateFactsRead = (source: { readonly rel: string; readonly code: string }): boolean =>
    source.rel === 'src/lib/server/gate-facts.server.ts' && source.code.split('$queryRaw').length === 2 && !CHANGES.test(source.code);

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
