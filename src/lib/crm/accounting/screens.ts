/**
 * What CRM's two accounting screens share (Inflect Business P07.2b): the
 * connections page in CRM's admin section and finance's links page. A route
 * directory is not a module another surface imports from, so the pieces both
 * need live here.
 *
 * Client-safe: closed lists, one wire type and pure functions, no imports.
 */

/** The server's providers and link kinds, spelled out; a unit test holds them to the server's. */
export const ACCOUNTING_PROVIDER_VALUES = ['FIXTURE', 'NULA'] as const;
export type AccountingProviderValue = (typeof ACCOUNTING_PROVIDER_VALUES)[number];
export const ACCOUNTING_LINK_KIND_VALUES = ['CUSTOMER', 'ITEM'] as const;
export type AccountingLinkKindValue = (typeof ACCOUNTING_LINK_KIND_VALUES)[number];

/** A server view as the routes answer it: every date as ISO text. */
export type Wire<T> = T extends Date
    ? string
    : T extends readonly (infer U)[]
      ? Wire<U>[]
      : T extends object
        ? { [K in keyof T]: Wire<T[K]> }
        : T;

/** A server view, read on the server, in the shape the browser gets from the API. */
export function toWire<T>(value: T): Wire<T> {
    return JSON.parse(JSON.stringify(value)) as Wire<T>;
}

/**
 * One command id per change the person asks for: kept when the same change
 * is sent again after a lost answer, so the server answers with the first
 * result. The server's shape: 8 to 200 letters, digits, `.`, `_`, `:` or `-`.
 */
export function newAccountingCommandId(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `acct-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `acct-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Read a link kind from the URL: customers unless it names items. */
export function linkKindOf(raw: string | null | undefined): AccountingLinkKindValue {
    return raw === 'ITEM' ? 'ITEM' : 'CUSTOMER';
}
