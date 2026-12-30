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

/** An open invitation to the organization itself: stopped with its administration (`org-members.ts`), and so only in that dialog. */
export type OrgStoppingKind = 'ORG_INVITATION';

/**
 * In the list of what leavers still have: first what the owner's decision 5 is
 * about, then what a colleague should replace, then the rest. Not in it: a peer
 * invitation and a quote link, which are refused already while their maker is no
 * active member. They are stopped so that they do not come back.
 */
export const LEFT_BEHIND_ORDER: readonly LeaverAccessKind[] = [
    'API_KEY',
    'AUDIT_PACK_LINK',
    'SCIM_TOKEN',
    'INVITATION',
    'PUBLIC_LINK',
    'IMPORT_SOURCE',
    'DEVICE_TOKEN',
    'SUPPLIER_LINK',
    'PEER_CREDENTIAL',
    'HOST_CONSUMER',
    'SCANNER_KEY',
    'PROBER_KEY',
    'APPROVER_KEY',
];

/** Meant to go on after whoever made them has left, so the list keeps them folded: nobody has to act on one. */
export const USUALLY_KEPT: ReadonlySet<LeaverAccessKind> = new Set(STAYING_KINDS.filter((k) => k !== 'SCIM_TOKEN'));

/** How many of a kind a dialog is given, those in use first; the rest are counted. */
export const LISTED_MAX = 100;

/** One thing in a dialog. */
export interface LeaverAccessItem {
    /** Null where the reader is not told what it is about. */
    readonly name: string | null;
    /** A key's first characters, which are how it is matched to the system that uses it. */
    readonly hint: string | null;
    /** Which workspace, where a dialog is about more than one. */
    readonly workspace: string | null;
    readonly lastUsedAt: string | null;
    /** A directory sync token made before its maker was recorded: it may be somebody else's. */
    readonly makerUnknown: boolean;
}

/** One kind of thing in a dialog: how many, and the first of them. */
export interface LeaverAccessGroup<K extends LeaverAccessKind | OrgStoppingKind = LeaverAccessKind | OrgStoppingKind> {
    readonly kind: K;
    readonly count: number;
    readonly items: readonly LeaverAccessItem[];
}

/** What ending these memberships would do. */
export interface LeaverAccessPreview {
    /** The memberships it was read for that this would end. */
    readonly people: number;
    /** People chosen whose membership the act will refuse to end: their things are not in this. */
    readonly skipped: number;
    readonly stops: ReadonlyArray<LeaverAccessGroup<StoppingKind | OrgStoppingKind>>;
    readonly staying: ReadonlyArray<LeaverAccessGroup<StayingKind>>;
}

/** One thing somebody who has left still has here. */
export interface LeftBehindItem {
    readonly id: string;
    readonly kind: LeaverAccessKind;
    /** Null where the reader is not told what it is about (a module's own record). */
    readonly name: string | null;
    /** A key's first characters. */
    readonly hint: string | null;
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
    /** More than the list holds, which is in the order of `LEFT_BEHIND_ORDER`. */
    readonly truncated: boolean;
}
