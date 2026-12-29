/**
 * What somebody made that outlives their membership, in two lists (owner
 * decision 2026-12-29). Client-safe: the dialogs word these.
 *
 * STOPS with the membership: whatever acts for the person, or would open again
 * if they came back. GOES ON, with a warning: what serves the workspace, a
 * supplier or another system, and which a colleague replaces or stops.
 */
export const STOPPING_KINDS = [
    'API_KEY',
    'AUDIT_PACK_LINK',
    'INVITATION',
    'PEER_INVITATION',
    'QUOTE_LINK',
    'PUBLIC_LINK',
    'IMPORT_SOURCE',
] as const;
export type StoppingKind = (typeof STOPPING_KINDS)[number];

export const STAYING_KINDS = [
    'SCIM_TOKEN',
    'DEVICE_TOKEN',
    'SUPPLIER_LINK',
    'PEER_CREDENTIAL',
    'HOST_CONSUMER',
    'SCANNER_KEY',
    'PROBER_KEY',
    'APPROVER_KEY',
] as const;
export type StayingKind = (typeof STAYING_KINDS)[number];

export type LeaverAccessKind = StoppingKind | StayingKind;

/**
 * Refused already while their maker is no active member, so somebody who has
 * left has none that works. They are stopped so that they do not come back.
 */
export const DORMANT_WITHOUT_MAKER: ReadonlySet<LeaverAccessKind> = new Set(['PEER_INVITATION', 'QUOTE_LINK']);

/** How many names a dialog is given per kind; the rest are counted. */
export const NAMES_SHOWN = 5;

/** One kind of thing in a dialog: how many, and the names of the first few that have one. */
export interface LeaverAccessGroup<K extends LeaverAccessKind = LeaverAccessKind> {
    readonly kind: K;
    readonly count: number;
    readonly names: readonly string[];
}

/** What ending these memberships would do. */
export interface LeaverAccessPreview {
    /** The memberships it was read for that still exist. */
    readonly people: number;
    readonly stops: ReadonlyArray<LeaverAccessGroup<StoppingKind>>;
    readonly staying: ReadonlyArray<LeaverAccessGroup<StayingKind>>;
}

/** One thing somebody who has left still has here. */
export interface LeftBehindItem {
    readonly id: string;
    readonly kind: LeaverAccessKind;
    /** Null where the reader is not told what it is about (a module's own record). */
    readonly name: string | null;
    readonly madeBy: { readonly id: string; readonly name: string | null };
    readonly createdAt: string;
    readonly lastUsedAt: string | null;
    /** The record it hangs on, where stopping it needs that too (an audit pack). */
    readonly parentId: string | null;
    /** The reader may stop it here; otherwise it is stopped on its own page. */
    readonly canStop: boolean;
}

export interface LeftBehind {
    readonly items: readonly LeftBehindItem[];
    /** More than the list holds: the oldest are shown. */
    readonly truncated: boolean;
}
